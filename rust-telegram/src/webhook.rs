use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{FromRequest, Request, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use ring::hmac;
use serde_json::Value;
use tokio::sync::{Mutex, watch};

use super::Worker;
use crate::{auth::Result, polling::Journal, storage::now, update_id};

const SECRET_HEADER: &str = "x-telegram-bot-api-secret-token";

pub(super) struct Webhook {
    key: hmac::Key,
    expected: hmac::Tag,
    active: Arc<Mutex<Option<Instant>>>,
}

impl Webhook {
    pub(super) fn new(secret: &str) -> Result<Self> {
        if !(1..=256).contains(&secret.len())
            || !secret
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        {
            return Err("invalid TELEGRAM_WEBHOOK_SECRET".into());
        }
        let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
        let expected = hmac::sign(&key, secret.as_bytes());
        Ok(Self {
            key,
            expected,
            active: Arc::default(),
        })
    }

    fn authenticated(&self, headers: &HeaderMap) -> bool {
        let mut values = headers.get_all(SECRET_HEADER).iter();
        values.next().is_some_and(|value| {
            values.next().is_none()
                && hmac::verify(&self.key, value.as_bytes(), self.expected.as_ref()).is_ok()
        })
    }

    pub(super) fn router(self: &Arc<Self>, worker: Worker, ready: Arc<AtomicBool>) -> Router {
        Router::new()
            .route("/telegram/webhook", post(delivery))
            .with_state(WebhookState {
                worker,
                webhook: self.clone(),
                ready,
            })
    }

    pub(super) async fn drain_on_shutdown(&self, mut shutdown: watch::Receiver<bool>) {
        let _ = shutdown.wait_for(|requested| *requested).await;
        // The Telegram connection could have closed while its dispatch was still running.
        let _active = self.active.lock().await;
    }
}

#[derive(Clone)]
struct WebhookState {
    worker: Worker,
    webhook: Arc<Webhook>,
    ready: Arc<AtomicBool>,
}

async fn delivery(State(state): State<WebhookState>, request: Request) -> StatusCode {
    if !state.webhook.authenticated(request.headers()) {
        return StatusCode::UNAUTHORIZED;
    }
    let Json(update) = match Json::<Value>::from_request(request, &()).await {
        Ok(update) => update,
        Err(error) => return error.status(),
    };
    let Some(id) = update_id(&update) else {
        return StatusCode::BAD_REQUEST;
    };
    let Ok(mut active) = state.webhook.active.clone().try_lock_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE;
    };
    // Let claimed work finish even if Telegram times out before the response.
    let result = tokio::spawn(async move {
        if active.is_none_or(|last| last.elapsed() > Duration::from_secs(300)) {
            state.worker.auth.store.prune()?;
            *active = Some(Instant::now());
        }
        state.dispatch(id, update).await
    })
    .await;
    match result {
        Ok(Ok(())) => StatusCode::OK,
        _ => StatusCode::SERVICE_UNAVAILABLE,
    }
}

impl WebhookState {
    async fn dispatch(&self, id: i32, update: Value) -> Result<()> {
        let journal = Journal(&self.worker.auth.store);
        if journal.completed(id)? {
            return Ok(());
        }
        if !self.ready.load(Ordering::Relaxed) {
            return Err("Telegram worker is stopping".into());
        }
        let mut handle = |update| self.worker.handle(update);
        let mut notify = |update| self.worker.notify_failure(update);
        if let Some((pending_id, pending)) = journal.pending()? {
            journal
                .process(pending_id, pending, &mut |_| true, &mut handle, &mut notify)
                .await?;
            if pending_id == id {
                return Ok(());
            }
        }
        if !self.ready.load(Ordering::Relaxed) {
            return Err("Telegram worker is stopping".into());
        }
        let pending = journal.claim(update, now()?, true)?;
        journal
            .process(id, pending, &mut |_| true, &mut handle, &mut notify)
            .await
    }
}
