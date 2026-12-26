use axum::http::StatusCode;
use deadpool_postgres::Client;
use tokio_postgres::Transaction;

use super::{Brief, HttpResult, ListedRequest, Outcome, unavailable};
use crate::access::{self, Grant};

pub(super) async fn full_admin(tx: &Transaction<'_>, owner: &str) -> HttpResult<Option<Grant>> {
    Ok(access::load(tx, owner)
        .await
        .map_err(unavailable)?
        .filter(|grant| {
            grant.is_admin()
                && grant.can_read()
                && grant.can_write()
                && !grant.requires_setup()
                && !grant.temporary_password()
        }))
}

pub(super) async fn browser_session(
    tx: &Transaction<'_>,
    owner: &str,
    token: &str,
) -> HttpResult<String> {
    tx.query_opt(
        r#"SELECT s.id::text FROM neon_auth.session s JOIN neon_auth."user" u ON u.id = s."userId"
           WHERE s.token = $2 AND s."userId" = $1::text::uuid AND s."expiresAt" > clock_timestamp()
           FOR SHARE OF s"#,
        &[&owner, &token],
    )
    .await
    .map_err(unavailable)?
    .map(|row| row.get(0))
    .ok_or(StatusCode::UNAUTHORIZED)
}

pub(super) async fn lock_owner(tx: &Transaction<'_>, owner: &str) -> HttpResult<Option<Vec<u8>>> {
    Ok(tx.query_opt(
        "SELECT bridge_hash FROM public.assistant_fix_owners WHERE owner_user_id = $1 FOR SHARE",
        &[&owner],
    ).await.map_err(unavailable)?.map(|row| row.get(0)))
}

pub(super) async fn find_bridge(tx: &Transaction<'_>, hash: &[u8]) -> HttpResult<String> {
    tx.query_opt(
        "SELECT owner_user_id FROM public.assistant_fix_owners WHERE bridge_hash = $1",
        &[&hash],
    )
    .await
    .map_err(unavailable)?
    .map(|row| row.get(0))
    .ok_or(StatusCode::UNAUTHORIZED)
}

async fn revalidate_bridge(tx: &Transaction<'_>, owner: &str, hash: &[u8]) -> HttpResult<()> {
    if lock_owner(tx, owner).await?.as_deref() != Some(hash) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

pub(super) async fn list(tx: &Transaction<'_>, owner: &str) -> HttpResult<Vec<ListedRequest>> {
    Ok(tx.query(
        r#"SELECT id::text, CASE
             WHEN status = 'queued' AND confirmed_at <= statement_timestamp() - interval '24 hours' THEN 'expired'
             WHEN status = 'claimed' AND COALESCE(authorized_at, claimed_at) <= statement_timestamp() - interval '10 minutes' THEN 'expired'
             ELSE status END AS status,
           to_char(confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
           brief, thread_id
           FROM public.assistant_fix_requests
           WHERE owner_user_id = $1 AND confirmed_at IS NOT NULL
             AND prepared_at > statement_timestamp() - interval '7 days'
           ORDER BY confirmed_at DESC, id DESC LIMIT 10"#,
        &[&owner],
    ).await.map_err(unavailable)?.into_iter().map(|row| ListedRequest {
        id: row.get("id"),
        status: row.get("status"),
        created_at: row.get("created_at"),
        brief: row.get("brief"),
        thread_id: row.get("thread_id"),
    }).collect())
}

pub(super) async fn prepare(
    tx: &Transaction<'_>,
    owner: &str,
    session_id: &str,
    grant: &Grant,
    hash: &[u8],
    brief: String,
) -> HttpResult<Brief> {
    // The application-account row locked by full_admin serializes this limit across replicas.
    let id = tx
        .query_opt(
            "INSERT INTO public.assistant_fix_requests
           (owner_user_id, session_id, grant_id, grant_expiry, bridge_hash, brief)
         SELECT $1, $2::text::uuid, $3::text::uuid, $4, $5, $6
         WHERE (SELECT count(*) FROM public.assistant_fix_requests WHERE owner_user_id = $1
           AND prepared_at > statement_timestamp() - interval '1 minute') < 6
         RETURNING id::text",
            &[
                &owner,
                &session_id,
                &grant.id(),
                &grant.expires_at(),
                &hash,
                &brief,
            ],
        )
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::TOO_MANY_REQUESTS)?
        .get(0);
    Ok(Brief { id, brief })
}

pub(super) async fn confirm(
    tx: &Transaction<'_>,
    owner: &str,
    session_id: &str,
    grant: &Grant,
    hash: &[u8],
    id: &str,
) -> HttpResult<()> {
    expire_stale_queue(tx, owner, hash).await?;
    let updated = tx.execute(
        "UPDATE public.assistant_fix_requests SET status = 'queued', confirmed_at = statement_timestamp()
         WHERE id = $1::text::uuid AND owner_user_id = $2 AND session_id = $3::text::uuid
           AND grant_id = $4::text::uuid AND grant_expiry IS NOT DISTINCT FROM $5::text
           AND bridge_hash = $6 AND status = 'prepared'
           AND prepared_at > statement_timestamp() - interval '5 minutes'
           AND (SELECT count(*) FROM public.assistant_fix_requests
                WHERE owner_user_id = $2 AND status = 'queued') < 3",
        &[&id, &owner, &session_id, &grant.id(), &grant.expires_at(), &hash],
    ).await.map_err(unavailable)?;
    require_change(updated)
}

pub(super) async fn cancel(tx: &Transaction<'_>, owner: &str, id: &str) -> HttpResult<()> {
    let updated = tx
        .execute(
            "UPDATE public.assistant_fix_requests SET status = 'cancelled'
         WHERE id = $1::text::uuid AND owner_user_id = $2 AND status = 'queued'
           AND confirmed_at > statement_timestamp() - interval '24 hours'",
            &[&id, &owner],
        )
        .await
        .map_err(unavailable)?;
    require_change(updated)
}

async fn expire_stale_queue(tx: &Transaction<'_>, owner: &str, hash: &[u8]) -> HttpResult<()> {
    tx.execute(
        "UPDATE public.assistant_fix_requests SET status = 'expired'
         WHERE owner_user_id = $1 AND status = 'queued'
           AND (bridge_hash <> $2 OR confirmed_at <= statement_timestamp() - interval '24 hours')",
        &[&owner, &hash],
    )
    .await
    .map_err(unavailable)?;
    Ok(())
}

pub(super) async fn claim(
    tx: &Transaction<'_>,
    owner: &str,
    hash: &[u8],
) -> HttpResult<Option<Brief>> {
    // Browser writers acquire the application grant before the allowlist and request rows too.
    let grant = full_admin(tx, owner).await?;
    revalidate_bridge(tx, owner, hash).await?;
    expire_stale_queue(tx, owner, hash).await?;
    let Some(grant) = grant else {
        tx.execute(
            "UPDATE public.assistant_fix_requests SET status = 'expired'
             WHERE owner_user_id = $1 AND status = 'queued'",
            &[&owner],
        )
        .await
        .map_err(unavailable)?;
        return Ok(None);
    };

    let queued = tx
        .query(
            "SELECT id::text FROM public.assistant_fix_requests
         WHERE owner_user_id = $1 AND status = 'queued' ORDER BY confirmed_at, id LIMIT 3",
            &[&owner],
        )
        .await
        .map_err(unavailable)?;
    let claim_if_live = format!(
        "UPDATE public.assistant_fix_requests r SET status = 'claimed', claimed_at = statement_timestamp()
         WHERE r.id = $1::text::uuid AND r.owner_user_id = $2 AND r.status = 'queued'
           AND r.confirmed_at > clock_timestamp() - interval '24 hours' AND {LIVE_REQUEST_AUTHORIZATION}
         RETURNING r.brief"
    );
    for row in queued {
        let id: String = row.get(0);
        let claimed = tx
            .query_opt(
                &claim_if_live,
                &[&id, &owner, &hash, &grant.id(), &grant.expires_at()],
            )
            .await
            .map_err(unavailable)?;
        if let Some(claimed) = claimed {
            // Only the transaction that changes the row can return its brief.
            return Ok(Some(Brief {
                id,
                brief: claimed.get(0),
            }));
        }
        tx.execute(
            "UPDATE public.assistant_fix_requests SET status = 'expired'
             WHERE id = $1::text::uuid AND owner_user_id = $2 AND status = 'queued'",
            &[&id, &owner],
        )
        .await
        .map_err(unavailable)?;
    }
    Ok(None)
}

const LIVE_REQUEST_AUTHORIZATION: &str = r#"
    r.bridge_hash = $3 AND r.grant_id = $4::text::uuid AND r.grant_expiry IS NOT DISTINCT FROM $5::text
    AND (r.grant_expiry IS NULL OR r.grant_expiry::timestamptz > clock_timestamp())
    AND EXISTS (
        SELECT 1 FROM neon_auth.session s JOIN neon_auth."user" u ON u.id = s."userId"
        WHERE s.id = r.session_id AND s."userId" = r.owner_user_id::uuid
          AND s."expiresAt" > clock_timestamp() FOR SHARE OF s
    )"#;

pub(super) async fn authorize(
    tx: &Transaction<'_>,
    owner: &str,
    hash: &[u8],
    id: &str,
) -> HttpResult<()> {
    let grant = full_admin(tx, owner).await?;
    revalidate_bridge(tx, owner, hash).await?;
    let grant = grant.ok_or(StatusCode::FORBIDDEN)?;
    let updated = tx.execute(
        &format!(
            "UPDATE public.assistant_fix_requests r SET authorized_at = statement_timestamp()
             WHERE r.id = $1::text::uuid AND r.owner_user_id = $2 AND r.status = 'claimed'
               AND r.authorized_at IS NULL AND r.claimed_at > clock_timestamp() - interval '10 minutes'
               AND {LIVE_REQUEST_AUTHORIZATION}"
        ),
        &[&id, &owner, &hash, &grant.id(), &grant.expires_at()],
    ).await.map_err(unavailable)?;
    require_change(updated)
}

pub(super) async fn finish(
    tx: &Transaction<'_>,
    owner: &str,
    hash: &[u8],
    id: &str,
    status: Outcome,
    thread_id: Option<String>,
) -> HttpResult<()> {
    revalidate_bridge(tx, owner, hash).await?;
    // An exact finish retry is safe after an uncertain response. A different outcome cannot replace it.
    let updated = tx
        .execute(
            "UPDATE public.assistant_fix_requests SET status = $4, thread_id = $5
         WHERE id = $1::text::uuid AND owner_user_id = $2 AND bridge_hash = $3
           AND prepared_at > statement_timestamp() - interval '7 days'
           AND (status = $4 AND thread_id IS NOT DISTINCT FROM $5 OR (
             status = 'claimed' AND ($4 <> 'started' OR authorized_at IS NOT NULL)
             AND COALESCE(authorized_at, claimed_at) > clock_timestamp() - interval '10 minutes'
           ))",
            &[&id, &owner, &hash, &status.as_str(), &thread_id],
        )
        .await
        .map_err(unavailable)?;
    require_change(updated)
}

fn require_change(rows: u64) -> HttpResult<()> {
    if rows == 1 {
        Ok(())
    } else {
        Err(StatusCode::CONFLICT)
    }
}

pub(in crate::assistant) async fn cleanup(db: &Client) {
    let _ = db.execute(
        "DELETE FROM public.assistant_fix_requests WHERE id IN (
           SELECT id FROM public.assistant_fix_requests
           WHERE prepared_at <= statement_timestamp() - interval '7 days'
              OR (status = 'prepared' AND prepared_at <= statement_timestamp() - interval '5 minutes')
           ORDER BY prepared_at LIMIT 500 FOR UPDATE SKIP LOCKED
         )",
        &[],
    ).await;
    let _ = db
        .execute(
            "UPDATE public.assistant_fix_requests SET status = 'expired' WHERE id IN (
           SELECT id FROM public.assistant_fix_requests
           WHERE status = 'queued' AND confirmed_at <= statement_timestamp() - interval '24 hours'
           ORDER BY confirmed_at LIMIT 500 FOR UPDATE SKIP LOCKED
         )",
            &[],
        )
        .await;
    let _ = db.execute(
        "UPDATE public.assistant_fix_requests SET status = 'expired' WHERE id IN (
           SELECT id FROM public.assistant_fix_requests WHERE status = 'claimed'
             AND COALESCE(authorized_at, claimed_at) <= statement_timestamp() - interval '10 minutes'
           ORDER BY COALESCE(authorized_at, claimed_at) LIMIT 500 FOR UPDATE SKIP LOCKED
         )",
        &[],
    ).await;
}
