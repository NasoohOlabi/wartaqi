use tokio_postgres::Transaction;

use crate::writes::Error;

// Keep the lock namespace used by existing grade writers and canonicalize UUID casing.
pub(crate) const LOCK: &str =
    "SELECT pg_advisory_xact_lock(hashtextextended('grade-sync:' || ($1::text::uuid)::text, 0))";

pub(crate) async fn lock_and_find(
    tx: &Transaction<'_>,
    request: &str,
) -> Result<Option<String>, Error> {
    tx.query_one(LOCK, &[&request]).await?;
    Ok(tx
        .query_opt(
            "SELECT fingerprint FROM grade_sync_receipts WHERE request_id = $1::text::uuid",
            &[&request],
        )
        .await?
        .map(|row| row.get(0)))
}

pub(crate) async fn insert(
    tx: &Transaction<'_>,
    request: &str,
    fingerprint: &str,
) -> Result<(), Error> {
    tx.execute(
        "INSERT INTO grade_sync_receipts (request_id, fingerprint) VALUES ($1::text::uuid, $2)",
        &[&request, &fingerprint],
    )
    .await?;
    Ok(())
}
