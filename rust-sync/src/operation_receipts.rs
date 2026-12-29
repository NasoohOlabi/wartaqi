use sanad_core::sync;
use tokio_postgres::Transaction;

use crate::writes::Error;

pub(crate) async fn lock_and_find(
    tx: &Transaction<'_>,
    request: &str,
) -> Result<Option<String>, Error> {
    sync::lock_uuid_receipt(tx, "grade-sync", request).await?;
    Ok(sync::find_receipt(
        tx,
        "SELECT fingerprint FROM grade_sync_receipts WHERE request_id = $1::text::uuid",
        request,
    )
    .await?)
}

pub(crate) async fn insert(
    tx: &Transaction<'_>,
    request: &str,
    fingerprint: &str,
) -> Result<(), Error> {
    sync::insert_receipt(
        tx,
        "INSERT INTO grade_sync_receipts (request_id, fingerprint) VALUES ($1::text::uuid, $2)",
        request,
        fingerprint,
    )
    .await?;
    Ok(())
}
