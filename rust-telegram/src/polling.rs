use std::{
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use teloxide_core::{
    RequestError,
    types::{Update, UpdateKind},
};
use tokio::sync::watch;

use crate::{
    Telegram, decode_update,
    storage::{Storage, now},
    update_id,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const OFFSET_TTL_MS: i64 = 6 * 24 * 60 * 60 * 1_000;
const RETRY_DELAY: Duration = Duration::from_secs(3);
const MAX_HANDLER_FAILURES: u8 = 5;
const PENDING: &str = "poll:pending";
pub(crate) const ACTION_RECEIPT: &str = "poll:action";
pub(crate) const WRITE_RECEIPT: &str = "poll:write";
pub(crate) const LANGUAGE_RECEIPT: &str = "poll:language";

#[derive(Deserialize, Serialize)]
pub(crate) struct Pending {
    update: Value,
    failures: u8,
    received_at: i64,
    #[serde(default)]
    webhook: bool,
}

pub(crate) struct Journal<'a>(pub(crate) &'a Storage);

impl Journal<'_> {
    pub(crate) fn pending(&self) -> Result<Option<(i32, Pending)>> {
        let Some(value) = self.0.get(PENDING)? else {
            return Ok(None);
        };
        let pending: Pending = serde_json::from_value(value)?;
        let id = update_id(&pending.update).ok_or("invalid pending update ID")?;
        Ok(Some((id, pending)))
    }

    pub(crate) fn claim(&self, update: Value, received_at: i64, webhook: bool) -> Result<Pending> {
        let pending = Pending {
            update,
            failures: 0,
            received_at,
            webhook,
        };
        self.0.set(PENDING, &serde_json::to_value(&pending)?, 0)?;
        Ok(pending)
    }

    pub(crate) fn completed(&self, id: i32) -> Result<bool> {
        Ok(self.0.get(&completed_key(id))?.is_some())
    }

    pub(crate) async fn process<V, H, F, N, NF>(
        &self,
        id: i32,
        mut pending: Pending,
        validate: &mut V,
        handle: &mut H,
        notify_failure: &mut N,
    ) -> Result<()>
    where
        V: FnMut(&Update) -> bool,
        H: FnMut(Update) -> F,
        F: Future<Output = Result<()>>,
        N: FnMut(Update) -> NF,
        NF: Future<Output = ()>,
    {
        let update = decode_update(id, &pending.update);
        if matches!(update.kind, UpdateKind::Error(_))
            || pending.failures >= MAX_HANDLER_FAILURES
            || !validate(&update)
        {
            notify_failure(update).await;
        } else if let Err(error) = handle(update.clone()).await {
            pending.failures += 1;
            self.0.set(PENDING, &serde_json::to_value(&pending)?, 0)?;
            if pending.failures < MAX_HANDLER_FAILURES {
                return Err(error);
            }
            notify_failure(update).await;
        }
        let expires = pending.received_at + OFFSET_TTL_MS;
        let key = completed_key(id);
        let completed = json!(true);
        let offset = json!(id + 1);
        let mut receipts = vec![(key.as_str(), &completed, expires)];
        if !pending.webhook {
            receipts.push(("offset", &offset, expires));
        }
        self.0.replace(
            &[PENDING, ACTION_RECEIPT, WRITE_RECEIPT, LANGUAGE_RECEIPT],
            &receipts,
        )
    }
}

fn completed_key(id: i32) -> String {
    format!("update:done:{id}")
}

/// A poller journals one active update and commits its offset after handling.
/// Run only one poller against a given Telegram bot and state database.
pub struct Poller<'a> {
    telegram: &'a Telegram,
    storage: &'a Storage,
    ready: Arc<AtomicBool>,
    last_prune: Option<Instant>,
}

impl<'a> Poller<'a> {
    pub fn new(telegram: &'a Telegram, storage: &'a Storage) -> Self {
        Self {
            telegram,
            storage,
            ready: Arc::default(),
            last_prune: None,
        }
    }

    pub fn ready(&self) -> bool {
        self.ready.load(Ordering::Relaxed)
    }

    pub(crate) fn readiness(&self) -> Arc<AtomicBool> {
        self.ready.clone()
    }

    /// Resumes journaled work before fetching another provider batch.
    /// Rejected updates and exhausted handlers invoke `notify_failure`.
    pub async fn poll_once<V, H, F, N, NF>(
        &mut self,
        validate: &mut V,
        handle: &mut H,
        notify_failure: &mut N,
    ) -> Result<()>
    where
        V: FnMut(&Update) -> bool,
        H: FnMut(Update) -> F,
        F: Future<Output = Result<()>>,
        N: FnMut(Update) -> NF,
        NF: Future<Output = ()>,
    {
        let (_stop, mut shutdown) = watch::channel(false);
        self.poll_until_shutdown(&mut shutdown, validate, handle, notify_failure)
            .await
    }

    async fn poll_until_shutdown<V, H, F, N, NF>(
        &mut self,
        shutdown: &mut watch::Receiver<bool>,
        validate: &mut V,
        handle: &mut H,
        notify_failure: &mut N,
    ) -> Result<()>
    where
        V: FnMut(&Update) -> bool,
        H: FnMut(Update) -> F,
        F: Future<Output = Result<()>>,
        N: FnMut(Update) -> NF,
        NF: Future<Output = ()>,
    {
        let result = self
            .poll_batch(shutdown, validate, handle, notify_failure)
            .await;
        if result.is_err() {
            self.ready.store(false, Ordering::Relaxed);
        }
        result
    }

    async fn poll_batch<V, H, F, N, NF>(
        &mut self,
        shutdown: &mut watch::Receiver<bool>,
        validate: &mut V,
        handle: &mut H,
        notify_failure: &mut N,
    ) -> Result<()>
    where
        V: FnMut(&Update) -> bool,
        H: FnMut(Update) -> F,
        F: Future<Output = Result<()>>,
        N: FnMut(Update) -> NF,
        NF: Future<Output = ()>,
    {
        if self
            .last_prune
            .is_none_or(|last| last.elapsed() > Duration::from_secs(300))
        {
            self.storage.prune()?;
            self.last_prune = Some(Instant::now());
        }
        if *shutdown.borrow() || shutdown.has_changed().is_err() {
            return Ok(());
        }
        let journal = Journal(self.storage);
        if let Some((id, pending)) = journal.pending()? {
            return journal
                .process(id, pending, validate, handle, notify_failure)
                .await;
        }
        let mut offset = read_offset(self.storage)?;
        let updates = tokio::select! {
            biased;
            _ = shutdown.wait_for(|requested| *requested) => return Ok(()),
            updates = self.telegram.raw_updates(offset, self.ready()) => updates?,
        };
        self.ready.store(true, Ordering::Relaxed);
        let received_at = now()?;
        let mut updates: Vec<_> = updates
            .into_iter()
            .filter_map(|value| Some((update_id(&value)?, value)))
            .collect();
        updates.sort_by_key(|(id, _)| *id);
        for (id, value) in updates {
            // Let the service observe a shutdown even if the previous handler completed inline.
            tokio::task::yield_now().await;
            if *shutdown.borrow() || shutdown.has_changed().is_err() {
                break;
            }
            if id < offset {
                continue;
            }
            offset = id + 1;
            if journal.completed(id)? {
                self.storage
                    .set("offset", &json!(offset), received_at + OFFSET_TTL_MS)?;
            } else {
                let pending = journal.claim(value, received_at, false)?;
                journal
                    .process(id, pending, validate, handle, notify_failure)
                    .await?;
            }
        }
        Ok(())
    }

    /// Stops fetching and claiming updates on shutdown, leaving the active handler to finish.
    pub async fn run<V, H, F, N, NF>(
        &mut self,
        mut shutdown: watch::Receiver<bool>,
        mut validate: V,
        mut handle: H,
        mut notify_failure: N,
    ) where
        V: FnMut(&Update) -> bool,
        H: FnMut(Update) -> F,
        F: Future<Output = Result<()>>,
        N: FnMut(Update) -> NF,
        NF: Future<Output = ()>,
    {
        while !*shutdown.borrow() && shutdown.has_changed().is_ok() {
            if let Err(error) = self
                .poll_until_shutdown(
                    &mut shutdown,
                    &mut validate,
                    &mut handle,
                    &mut notify_failure,
                )
                .await
            {
                let delay = match error.downcast_ref::<RequestError>() {
                    Some(RequestError::RetryAfter(delay)) => delay.duration(),
                    _ => RETRY_DELAY,
                };
                tokio::select! {
                    _ = shutdown.wait_for(|requested| *requested) => break,
                    _ = tokio::time::sleep(delay) => {},
                }
            }
        }
        self.ready.store(false, Ordering::Relaxed);
    }
}

fn read_offset(storage: &Storage) -> Result<i32> {
    match storage.get("offset")? {
        None => Ok(0),
        Some(value) => Ok(value.as_i64().ok_or("invalid stored offset")?.try_into()?),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::Value;
    use std::{
        sync::{Arc, Mutex},
        time::{SystemTime, UNIX_EPOCH},
    };
    use tokio::sync::Notify;

    #[tokio::test]
    async fn polling_uses_provider_retry_after_and_the_default_delay() -> Result<()> {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let app = Router::new()
            .route(
                "/bottest/GetUpdates",
                post(|State(requests): State<Arc<Mutex<Vec<Instant>>>>| async move {
                    let mut requests = requests.lock().unwrap();
                    requests.push(Instant::now());
                    match requests.len() {
                        1 => (StatusCode::TOO_MANY_REQUESTS, Json(json!({
                            "ok": false, "error_code": 429, "description": "synthetic flood control",
                            "parameters": {"retry_after": 4}
                        }))),
                        2 => (StatusCode::CONFLICT, Json(json!({
                            "ok": false, "error_code": 409, "description": "synthetic polling conflict"
                        }))),
                        _ => (StatusCode::OK, Json(json!({"ok": true, "result": [
                            {"update_id": 42, "message": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "hello"}}
                        ]}))),
                    }
                }),
            )
            .with_state(requests.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram = Telegram::new("test", format!("http://{address}/").parse()?)?;
        let storage = Storage::open(":memory:", &STANDARD.encode([37; 32]))?;
        let mut poller = Poller::new(&telegram, &storage);
        let ready = poller.readiness();
        let (stop, shutdown) = watch::channel(false);
        tokio::time::timeout(
            Duration::from_secs(15),
            poller.run(
                shutdown,
                |_| true,
                |_| async {
                    assert!(ready.load(Ordering::Relaxed));
                    stop.send_replace(true);
                    Ok(())
                },
                |_| async {},
            ),
        )
        .await?;
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests[1].duration_since(requests[0]) >= Duration::from_secs(4));
        assert!(requests[2].duration_since(requests[1]) >= Duration::from_secs(3));
        assert!(!poller.ready());
        task.abort();
        Ok(())
    }

    #[tokio::test]
    async fn shutdown_finishes_the_active_update_without_starting_the_next() -> Result<()> {
        let app = Router::new().route("/bottest/GetUpdates", post(|| async {
            Json(json!({"ok": true, "result": [
                {"update_id": 42, "message": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "one"}},
                {"update_id": 43, "message": {"message_id": 8, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "two"}}
            ]}))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram = Telegram::new("test", format!("http://{address}/").parse()?)?;
        let storage = Storage::open(":memory:", &STANDARD.encode([37; 32]))?;
        let (stop, shutdown) = watch::channel(false);
        let started = Notify::new();
        let resume = Notify::new();
        let finished = AtomicBool::new(false);
        let mut poller = Poller::new(&telegram, &storage);
        let poll = poller.run(
            shutdown,
            |_| true,
            |update| {
                let (started, resume, finished) = (&started, &resume, &finished);
                async move {
                    assert_eq!(update.id.0, 42);
                    started.notify_one();
                    resume.notified().await;
                    finished.store(true, Ordering::Relaxed);
                    Ok(())
                }
            },
            |_| async {},
        );
        tokio::time::timeout(Duration::from_secs(5), async {
            let signal = async {
                started.notified().await;
                stop.send_replace(true);
                resume.notify_one();
            };
            tokio::join!(poll, signal);
        })
        .await?;
        assert!(finished.load(Ordering::Relaxed));
        assert_eq!(storage.get("offset")?, Some(json!(43)));
        assert!(storage.get(PENDING)?.is_none());
        assert!(!poller.ready());
        task.abort();
        Ok(())
    }

    #[tokio::test]
    async fn rejected_and_malformed_updates_are_acknowledged_once() -> Result<()> {
        let requests = Arc::new(Mutex::new(Vec::<Value>::new()));
        let app = Router::new().route("/bottest/GetUpdates", post(
            |State(requests): State<Arc<Mutex<Vec<Value>>>>, Json(body): Json<Value>| async move {
                requests.lock().unwrap().push(body);
                Json(json!({"ok": true, "result": [
                    {"update_id": 42, "message": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "hello"}},
                    {"update_id": "invalid", "message": null},
                    {"update_id": 43, "message": null}
                ]}))
            }
        )).with_state(requests.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram = Telegram::new("test", format!("http://{address}/").parse()?)?;
        let storage = Storage::open(":memory:", &STANDARD.encode([37; 32]))?;
        let mut poller = Poller::new(&telegram, &storage);
        let failures = Arc::new(Mutex::new(Vec::new()));
        let mut validate = |_: &Update| false;
        let mut handle = |_: Update| async { Err("unexpected handler".into()) };
        let mut notify = {
            let failures = failures.clone();
            move |update: Update| {
                failures.lock().unwrap().push(update.id.0);
                async {}
            }
        };
        poller
            .poll_once(&mut validate, &mut handle, &mut notify)
            .await?;
        poller
            .poll_once(&mut validate, &mut handle, &mut notify)
            .await?;
        assert_eq!(*failures.lock().unwrap(), vec![42, 43]);
        assert_eq!(storage.get("offset")?, Some(json!(44)));
        assert_eq!(requests.lock().unwrap()[1]["offset"], 44);
        task.abort();
        Ok(())
    }

    #[tokio::test]
    async fn journal_failure_stops_batch_before_handling_and_clears_readiness() -> Result<()> {
        let app = Router::new().route("/bottest/GetUpdates", post(|| async {
            Json(json!({"ok": true, "result": [
                {"update_id": 42, "message": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "one"}},
                {"update_id": 43, "message": {"message_id": 8, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "two"}}
            ]}))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram = Telegram::new("test", format!("http://{address}/").parse()?)?;
        let path = std::env::temp_dir().join(format!(
            "wartaq-poll-failure-{}-{}.sqlite",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        ));
        let storage = Storage::open(&path, &STANDARD.encode([37; 32]))?;
        let db = rusqlite::Connection::open(&path)?;
        db.execute_batch("CREATE TRIGGER reject_journal BEFORE INSERT ON state WHEN NEW.key = 'poll:pending' BEGIN SELECT RAISE(FAIL, 'synthetic'); END;")?;
        let mut poller = Poller::new(&telegram, &storage);
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut validate = |_: &Update| true;
        let mut handle = {
            let calls = calls.clone();
            move |update: Update| {
                calls.lock().unwrap().push(update.id.0);
                async { Ok(()) }
            }
        };
        let mut notify = |_: Update| async {};
        assert!(
            poller
                .poll_once(&mut validate, &mut handle, &mut notify)
                .await
                .is_err()
        );
        assert!(!poller.ready());
        assert_eq!(storage.get("offset")?, None);
        assert!(calls.lock().unwrap().is_empty());
        db.execute_batch("DROP TRIGGER reject_journal")?;
        poller
            .poll_once(&mut validate, &mut handle, &mut notify)
            .await?;
        assert!(poller.ready());
        assert_eq!(*calls.lock().unwrap(), vec![42, 43]);
        assert_eq!(storage.get("offset")?, Some(json!(44)));
        task.abort();
        drop(poller);
        drop(db);
        drop(storage);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[tokio::test]
    async fn repeated_handler_errors_notify_and_release_the_queue() -> Result<()> {
        let app = Router::new().route("/bottest/GetUpdates", post(|| async {
            Json(json!({"ok": true, "result": [
                {"update_id": 42, "message": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "one"}},
                {"update_id": 43, "message": {"message_id": 8, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "two"}}
            ]}))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram = Telegram::new("test", format!("http://{address}/").parse()?)?;
        let storage = Storage::open(":memory:", &STANDARD.encode([37; 32]))?;
        let mut poller = Poller::new(&telegram, &storage);
        let mut validate = |_: &Update| true;
        let mut calls = Vec::new();
        let mut handle = |update: Update| {
            calls.push(update.id.0);
            async move {
                if update.id.0 == 42 {
                    return Err("synthetic handler failure".into());
                }
                Ok(())
            }
        };
        let mut failures = Vec::new();
        let mut notify = |update: Update| {
            failures.push(update.id.0);
            async {}
        };
        for _ in 1..MAX_HANDLER_FAILURES {
            assert!(
                poller
                    .poll_once(&mut validate, &mut handle, &mut notify)
                    .await
                    .is_err()
            );
            assert_eq!(storage.get("offset")?, None);
        }
        poller
            .poll_once(&mut validate, &mut handle, &mut notify)
            .await?;
        assert_eq!(storage.get("offset")?, Some(json!(43)));
        poller
            .poll_once(&mut validate, &mut handle, &mut notify)
            .await?;
        assert_eq!(
            calls,
            [vec![42; usize::from(MAX_HANDLER_FAILURES)], vec![43]].concat()
        );
        assert_eq!(failures, [42]);
        assert_eq!(storage.get("offset")?, Some(json!(44)));
        task.abort();
        Ok(())
    }

    #[tokio::test]
    async fn restarts_failed_update_from_sqlite_before_fetching_again() -> Result<()> {
        let requests = Arc::new(Mutex::new(Vec::<Value>::new()));
        let app = Router::new().route("/bottest/GetUpdates", post(
            |State(requests): State<Arc<Mutex<Vec<Value>>>>, Json(body): Json<Value>| async move {
                requests.lock().unwrap().push(body);
                Json(json!({"ok": true, "result": [{"update_id": 42, "message": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "hello"}}]}))
            }
        )).with_state(requests.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram = Telegram::new("test", format!("http://{address}/").parse()?)?;
        let path = std::env::temp_dir().join(format!(
            "wartaq-poll-{}-{}.sqlite",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        ));
        let key = STANDARD.encode([37; 32]);
        let calls = Arc::new(Mutex::new(Vec::new()));
        let failures = Arc::new(Mutex::new(Vec::new()));
        let mut validate = |_: &Update| true;
        let mut handler = {
            let calls = calls.clone();
            move |update: Update| {
                let mut calls = calls.lock().unwrap();
                calls.push(update.id.0);
                let first = calls.len() == 1;
                async move {
                    if first {
                        Err("synthetic handler failure".into())
                    } else {
                        Ok(())
                    }
                }
            }
        };
        let mut notify = {
            let failures = failures.clone();
            move |update: Update| {
                failures.lock().unwrap().push(update.id.0);
                async {}
            }
        };
        {
            let storage = Storage::open(&path, &key)?;
            let mut poller = Poller::new(&telegram, &storage);
            assert!(
                poller
                    .poll_once(&mut validate, &mut handler, &mut notify)
                    .await
                    .is_err()
            );
            assert!(!poller.ready());
            assert_eq!(storage.get("offset")?, None);
            assert!(storage.get(PENDING)?.is_some());
        }
        {
            let storage = Storage::open(&path, &key)?;
            let mut restarted = Poller::new(&telegram, &storage);
            restarted
                .poll_once(&mut validate, &mut handler, &mut notify)
                .await?;
            assert_eq!(requests.lock().unwrap().len(), 1);
            assert_eq!(storage.get("offset")?, Some(json!(43)));
            assert!(storage.get(PENDING)?.is_none());
            restarted
                .poll_once(&mut validate, &mut handler, &mut notify)
                .await?;
        }
        assert_eq!(*calls.lock().unwrap(), vec![42, 42]);
        assert!(failures.lock().unwrap().is_empty());
        let sent = requests.lock().unwrap();
        assert_eq!(sent[0]["offset"], 0);
        assert_eq!(sent[1]["offset"], 43);
        assert_eq!(sent[1]["timeout"], 1);
        task.abort();
        std::fs::remove_file(path)?;
        Ok(())
    }
}
