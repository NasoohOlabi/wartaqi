use ring::rand::{SecureRandom, SystemRandom};
use serde_json::Value;

use crate::{auth_invite_link, credentials, device_sessions};

pub(crate) enum SignInOutcome {
    InvalidCredentials,
    DeviceLimitReached,
    SignedIn(Session),
}

pub(crate) struct Session {
    pub token: String,
    pub user: Value,
    pub user_id: String,
    pub name: String,
    pub phone: String,
    pub created_at_ms: i64,
    pub expires_http: String,
}

#[derive(Debug)]
pub(crate) enum SignInError {
    Database,
    Random,
    Worker,
}

impl From<tokio_postgres::Error> for SignInError {
    fn from(_: tokio_postgres::Error) -> Self {
        Self::Database
    }
}

pub(crate) fn session_token() -> Result<String, SignInError> {
    const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let random = SystemRandom::new();
    let mut token = String::with_capacity(32);
    while token.len() < 32 {
        let mut bytes = [0; 64];
        random.fill(&mut bytes).map_err(|_| SignInError::Random)?;
        for byte in bytes {
            if byte < 248 {
                token.push(ALPHABET[(byte % 62) as usize] as char);
                if token.len() == 32 {
                    break;
                }
            }
        }
    }
    Ok(token)
}

async fn lock_auth(tx: &tokio_postgres::Transaction<'_>) -> Result<(), SignInError> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))",
        &[],
    )
    .await?;
    Ok(())
}

// The transaction shares the auth-mutations lock with password changes and resets.
pub(crate) async fn sign_in(
    db: &mut tokio_postgres::Client,
    phone: &str,
    password: &str,
    remember: bool,
    ip_address: &str,
    user_agent: &str,
    held_accounts: &[device_sessions::Account],
) -> Result<SignInOutcome, SignInError> {
    let tx = db.transaction().await?;
    lock_auth(&tx).await?;
    let row = eligible_account(&tx, phone, false).await?;
    // Perform the same expensive derivation when no eligible credential exists.
    const DUMMY: &str = "195481588d82f3a3f1c05d7546f5fddf:2b0f4f9a0f46e3a7ec5cf693db034684e395b98a0eac74c88d0c6aaa6e9f4b168677cd6c09aff9e2cc6863c3ac68d3f08c9a3b80e9da2ee4219deabdd21cc0a6";
    let stored = row.as_ref().and_then(|r| r.get::<_, Option<String>>(1));
    let hash = stored.as_deref().unwrap_or(DUMMY).to_owned();
    let password = password.to_owned();
    let valid = tokio::task::spawn_blocking(move || credentials::verify_password(&password, &hash))
        .await
        .map_err(|_| SignInError::Worker)?;
    let outcome = match row.filter(|_| valid && stored.is_some()) {
        Some(row) => {
            issue_session(&tx, row, remember, ip_address, user_agent, held_accounts).await?
        }
        None => SignInOutcome::InvalidCredentials,
    };
    tx.commit().await?;
    Ok(outcome)
}

pub(crate) async fn redeem_invitation(
    db: &mut tokio_postgres::Client,
    code: &str,
    ip_address: &str,
    user_agent: &str,
    held_accounts: &[device_sessions::Account],
) -> Result<SignInOutcome, SignInError> {
    let tx = db.transaction().await?;
    lock_auth(&tx).await?;
    let key = auth_invite_link::identifier(code);
    let Some(receipt) = tx
        .query_opt(
            r#"SELECT value FROM neon_auth.verification
           WHERE identifier = $1 AND "expiresAt" > statement_timestamp() FOR UPDATE"#,
            &[&key],
        )
        .await?
    else {
        return Ok(SignInOutcome::InvalidCredentials);
    };
    let binding: &str = receipt.get(0);
    let Some((user_id, _)) = binding.split_once(':') else {
        return Ok(SignInOutcome::InvalidCredentials);
    };
    if auth_invite_link::binding(&tx, user_id).await?.as_deref() != Some(binding) {
        return Ok(SignInOutcome::InvalidCredentials);
    }
    let Some(row) = eligible_account(&tx, user_id, true).await? else {
        return Ok(SignInOutcome::InvalidCredentials);
    };
    let outcome = issue_session(&tx, row, true, ip_address, user_agent, held_accounts).await?;
    if matches!(outcome, SignInOutcome::SignedIn(_)) {
        tx.execute(
            "DELETE FROM neon_auth.verification WHERE identifier = $1",
            &[&key],
        )
        .await?;
    }
    tx.commit().await?;
    Ok(outcome)
}

async fn eligible_account(
    tx: &tokio_postgres::Transaction<'_>,
    lookup: &str,
    by_user: bool,
) -> Result<Option<tokio_postgres::Row>, SignInError> {
    Ok(tx.query_opt(r#"
        SELECT u.id::text, c.password, jsonb_build_object(
          'id', u.id::text, 'name', u.name, 'email', u.email, 'emailVerified', u."emailVerified", 'image', u.image,
          'createdAt', to_char(u."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'updatedAt', to_char(u."updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
          u.name, a.verified_phone
        FROM app_accounts a JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
        LEFT JOIN LATERAL (SELECT password FROM neon_auth.account
          WHERE "userId" = u.id AND "providerId" = 'credential' AND "accountId" = u.id::text LIMIT 1) c ON true
        WHERE ((NOT $2::boolean AND a.verified_phone = $1) OR ($2 AND a.auth_user_id = $1))
          AND a.verified_phone IS NOT NULL AND a.active AND (a.expires_at IS NULL OR a.expires_at > now())
          AND ((a.role = 'student' AND EXISTS (SELECT 1 FROM students s WHERE s.id = a.student_id AND s.active))
            OR (a.role IN ('teacher', 'administrator') AND EXISTS (SELECT 1 FROM teachers t
              WHERE t.id = a.teacher_id AND t.active AND (t.expires_at IS NULL OR t.expires_at > now()))))
        LIMIT 1
    "#, &[&lookup, &by_user]).await?)
}

async fn issue_session(
    tx: &tokio_postgres::Transaction<'_>,
    row: tokio_postgres::Row,
    remember: bool,
    ip_address: &str,
    user_agent: &str,
    held_accounts: &[device_sessions::Account],
) -> Result<SignInOutcome, SignInError> {
    let user_id: String = row.get(0);
    let other_accounts = held_accounts
        .iter()
        .filter(|account| account.user_id != user_id);
    if other_accounts.count() >= device_sessions::SLOT_COUNT {
        return Ok(SignInOutcome::DeviceLimitReached);
    }
    let user: Value = row.get(2);
    let token = session_token()?;
    let lifetime: i32 = if remember { 604800 } else { 86400 };
    let session = tx.query_one(r#"
        INSERT INTO neon_auth.session (id, "userId", token, "expiresAt", "createdAt", "updatedAt", "ipAddress", "userAgent")
        VALUES (gen_random_uuid(), $1::text::uuid, $2, date_trunc('milliseconds', statement_timestamp()) + $3::int * interval '1 second',
          date_trunc('milliseconds', statement_timestamp()), date_trunc('milliseconds', statement_timestamp()), $4, $5)
        RETURNING (extract(epoch FROM "createdAt") * 1000)::bigint,
          to_char("expiresAt" AT TIME ZONE 'UTC', 'Dy, DD Mon YYYY HH24:MI:SS "GMT"')
    "#, &[&user_id, &token, &lifetime, &ip_address, &user_agent]).await?;
    Ok(SignInOutcome::SignedIn(Session {
        token,
        user,
        user_id,
        name: row.get(3),
        phone: row.get(4),
        created_at_ms: session.get(0),
        expires_http: session.get(1),
    }))
}

#[cfg(test)]
mod tests {
    use super::session_token;
    #[test]
    fn token_has_better_auth_format_and_is_fresh() {
        let first = session_token().unwrap();
        let second = session_token().unwrap();
        assert_eq!(first.len(), 32);
        assert!(first.bytes().all(|byte| byte.is_ascii_alphanumeric()));
        assert_ne!(first, second);
    }
}
