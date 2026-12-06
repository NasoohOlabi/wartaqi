use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use tokio_postgres::Transaction;

use crate::{access, writes::Error};

#[cfg(test)]
mod tests;

const PREFIX: &str = "wartaq:invitation-link:";

pub(crate) fn valid(code: &str) -> bool {
    code.len() == 43
        && URL_SAFE_NO_PAD
            .decode(code)
            .is_ok_and(|bytes| bytes.len() == 32)
}

pub(crate) fn identifier(code: &str) -> String {
    let hash = digest::digest(&digest::SHA256, code.as_bytes());
    format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(hash.as_ref()))
}

// Only account records with live roster access and a sign-in phone can receive links.
pub(crate) async fn binding(
    tx: &Transaction<'_>,
    subject: &str,
) -> Result<Option<String>, tokio_postgres::Error> {
    let Some(grant) = access::load(tx, subject).await? else {
        return Ok(None);
    };
    if grant.is_admin() {
        return Ok(None);
    }
    let row = tx
        .query_opt(
            r#"SELECT a.verified_phone, a.role FROM app_accounts a
               JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
               WHERE a.auth_user_id = $1 AND a.verified_phone IS NOT NULL"#,
            &[&subject],
        )
        .await?;
    Ok(row.map(|row| {
        let phone: &str = row.get(0);
        let role: &str = row.get(1);
        format!("{subject}:{phone}:{role}:{}", grant.id())
    }))
}

pub(crate) async fn revoke(
    tx: &Transaction<'_>,
    subject: &str,
) -> Result<(), tokio_postgres::Error> {
    tx.execute(
        "DELETE FROM neon_auth.verification
         WHERE starts_with(identifier, $1) AND starts_with(value, $2)",
        &[&PREFIX, &format!("{subject}:")],
    )
    .await?;
    Ok(())
}

pub(crate) async fn issue(tx: &Transaction<'_>, subject: &str) -> Result<String, Error> {
    let binding = binding(tx, subject).await?.ok_or(Error::Invalid)?;
    let mut random = [0; 32];
    SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| Error::Other("Invitation code generation failed".into()))?;
    let code = URL_SAFE_NO_PAD.encode(random);
    revoke(tx, subject).await?;
    tx.execute(
        r#"DELETE FROM neon_auth.verification
           WHERE starts_with(identifier, $1) AND "expiresAt" <= statement_timestamp()"#,
        &[&PREFIX],
    )
    .await?;
    tx.execute(
        r#"INSERT INTO neon_auth.verification (identifier, value, "expiresAt")
           VALUES ($1, $2, statement_timestamp() + interval '7 days')"#,
        &[&identifier(&code), &binding],
    )
    .await?;
    Ok(code)
}
