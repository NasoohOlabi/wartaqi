use std::{env, future::Future, time::Duration};

use deadpool_postgres::Pool;
use serde_json::json;
use tokio::{sync::watch, time};
use tokio_postgres::IsolationLevel;
use wartaq_agent::AttendanceSheetSync;

use crate::{mcp_notebook, staff_reads};

const INTERVAL: Duration = Duration::from_secs(5 * 60);
const PASS_TIMEOUT: Duration = Duration::from_secs(60);
const RETRY_DELAY: Duration = Duration::from_secs(15);
const LOCK_RETRY_DELAY: Duration = Duration::from_secs(75);
const TRY_LOCK: &str = "SELECT pg_try_advisory_xact_lock(hashtextextended('wartaq-attendance-sheets-reconciliation', 0))";

pub(crate) fn configured() -> Option<AttendanceSheetSync> {
    if env::var("WARTAQ_SHEETS_AUTO_SYNC").as_deref() != Ok("true") {
        return None;
    }
    match AttendanceSheetSync::from_env() {
        Ok(Some(sync)) => Some(sync),
        _ => {
            eprintln!("Automatic attendance Sheets configuration unavailable");
            None
        }
    }
}

pub(crate) async fn run(
    pool: Pool,
    sync: AttendanceSheetSync,
    requests: Option<watch::Receiver<()>>,
) {
    if let Some(requests) = requests {
        let (pool, sync) = (&pool, &sync);
        run_on_request(requests, move || run_pass(pool, sync)).await;
    } else {
        let mut ticks = time::interval(INTERVAL);
        ticks.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            let _ = run_pass(&pool, &sync).await;
        }
    }
}

async fn run_on_request<F: Future<Output = Option<Duration>>>(
    mut requests: watch::Receiver<()>,
    mut run_pass: impl FnMut() -> F,
) {
    loop {
        let next = time::Instant::now() + INTERVAL;
        // Consume activity before the pass so requests that finish during it queue another one.
        requests.borrow_and_update();
        if let Some(delay) = run_pass().await {
            time::sleep(delay).await;
            requests.borrow_and_update();
            let _ = run_pass().await;
        }
        if requests.changed().await.is_err() {
            return;
        }
        time::sleep_until(next).await;
    }
}

/// Returns the delay before an optional serverless retry.
async fn run_pass(pool: &Pool, sync: &AttendanceSheetSync) -> Option<Duration> {
    match time::timeout(PASS_TIMEOUT, reconcile(pool, sync)).await {
        Ok(Ok(Some(changes))) => {
            println!("Automatic attendance Sheets reconciliation complete changes={changes}");
            None
        }
        // Give the other replica time to finish. Its snapshot could have preceded
        // the request that queued this pass.
        Ok(Ok(None)) => Some(LOCK_RETRY_DELAY),
        Ok(Err(stage)) => {
            eprintln!("Automatic attendance Sheets reconciliation failed at {stage}");
            Some(RETRY_DELAY)
        }
        Err(_) => {
            eprintln!("Automatic attendance Sheets reconciliation timed out");
            Some(RETRY_DELAY)
        }
    }
}

async fn reconcile(pool: &Pool, sync: &AttendanceSheetSync) -> Result<Option<usize>, &'static str> {
    let mut db = pool.get().await.map_err(|_| "database checkout")?;
    let tx = db
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await
        .map_err(|_| "database transaction")?;
    // The local setting bounds the server-side lock lifetime even if this process disconnects.
    tx.batch_execute("SET LOCAL idle_in_transaction_session_timeout = '75s'")
        .await
        .map_err(|_| "database transaction")?;
    let locked: bool = tx
        .query_one(TRY_LOCK, &[])
        .await
        .map_err(|_| "advisory lock")?
        .get(0);
    if !locked {
        return Ok(None);
    }
    let course = sync.course_id();
    let snapshot = staff_reads::course_attendance_snapshot(&tx, course)
        .await
        .map_err(|_| "attendance snapshot")?;
    let matrix = mcp_notebook::attendance_matrix(&snapshot, &json!({"courseId": course}))
        .map_err(|_| "attendance matrix")?;
    drop(snapshot);
    // Keep the transaction-scoped lock through the external write and readback.
    // Dropping the transaction on error, timeout or shutdown queues a rollback.
    let changes = sync.sync(matrix).await.map_err(|_| "Sheets sync")?;
    tx.commit().await.map_err(|_| "database commit")?;
    Ok(Some(changes))
}

#[cfg(test)]
mod tests;
