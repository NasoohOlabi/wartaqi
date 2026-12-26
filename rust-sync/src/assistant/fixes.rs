mod storage;

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Router,
    extract::{Request, State},
    http::{Method, StatusCode, header},
    response::Response,
    routing::any,
};
use deadpool_postgres::Pool;
use regex::Regex;
use ring::digest::{SHA256, digest};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use tokio::{sync::Semaphore, time::timeout};
use unicode_normalization::UnicodeNormalization;

use super::{
    HttpResult, browser_credentials, read_body, require_json, response, single, unavailable,
};
use crate::{ledger, session_identity};

pub(super) use storage::cleanup;

const BROWSER_PATH: &str = "/api/assistant/fixes";
const BRIDGE_PATH: &str = "/api/internal/assistant/fixes";
const REQUEST_TIME: Duration = Duration::from_secs(10);
const RATE_WINDOW: Duration = Duration::from_secs(60);
const MAX_RATE_ACCOUNTS: usize = 1024;

#[derive(Clone)]
struct Fixes {
    pool: Pool,
    origin: Arc<str>,
    secret: Arc<str>,
    browser_slots: Arc<Semaphore>,
    bridge_slots: Arc<Semaphore>,
    browser_rates: Arc<RateLimit>,
    bridge_rates: Arc<RateLimit>,
}

type RateLimit = Mutex<HashMap<String, VecDeque<Instant>>>;

pub(crate) fn router(pool: Pool, origin: &str, secret: Arc<str>) -> Router {
    Router::new()
        .route(BROWSER_PATH, any(browser))
        .route(BRIDGE_PATH, any(bridge))
        .with_state(Fixes {
            pool,
            origin: origin.into(),
            secret,
            browser_slots: Arc::new(Semaphore::new(2)),
            bridge_slots: Arc::new(Semaphore::new(2)),
            browser_rates: Arc::default(),
            bridge_rates: Arc::default(),
        })
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum BrowserInput {
    List {},
    Prepare { brief: String },
    Confirm { id: String },
    Cancel { id: String },
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum BridgeInput {
    Claim {},
    Authorize {
        id: String,
    },
    Finish {
        id: String,
        status: Outcome,
        #[serde(deserialize_with = "required_thread_id")]
        thread_id: Option<String>,
    },
}

fn required_thread_id<'de, D: Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    Option::deserialize(input)
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Started,
    Declined,
    Failed,
}

impl Outcome {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Started => "started",
            Self::Declined => "declined",
            Self::Failed => "failed",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ListedRequest {
    id: String,
    status: String,
    created_at: String,
    brief: String,
    thread_id: Option<String>,
}

#[derive(Serialize)]
struct Brief {
    id: String,
    brief: String,
}

async fn browser(State(app): State<Fixes>, request: Request) -> Response {
    response(
        timeout(REQUEST_TIME, handle_browser(&app, request))
            .await
            .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE)),
    )
}

async fn handle_browser(app: &Fixes, request: Request) -> HttpResult<Value> {
    let (owner, token) = browser_credentials(&app.origin, &app.secret, &request)?;
    let _slot = app
        .browser_slots
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let body = read_body(request, 16 * 1024).await?;
    let input = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut db = app.pool.get().await.map_err(unavailable)?;
    if session_identity::user_id(&**db, &token)
        .await
        .map_err(unavailable)?
        .as_deref()
        != Some(&owner)
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let tx = db.transaction().await.map_err(unavailable)?;
    let grant = storage::full_admin(&tx, &owner)
        .await?
        .ok_or(StatusCode::FORBIDDEN)?;
    let owner_hash = storage::lock_owner(&tx, &owner)
        .await?
        .ok_or(StatusCode::FORBIDDEN)?;
    let session_id = storage::browser_session(&tx, &owner, &token).await?;
    limit(&app.browser_rates, &owner, 60)?;

    let output = match input {
        BrowserInput::List {} => json!({"requests": storage::list(&tx, &owner).await?}),
        BrowserInput::Prepare { brief } => {
            if !valid_brief(&brief) {
                return Err(StatusCode::BAD_REQUEST);
            }
            json!(storage::prepare(&tx, &owner, &session_id, &grant, &owner_hash, brief).await?)
        }
        BrowserInput::Confirm { id } => {
            require_uuid(&id)?;
            storage::confirm(&tx, &owner, &session_id, &grant, &owner_hash, &id).await?;
            json!({"requests": storage::list(&tx, &owner).await?})
        }
        BrowserInput::Cancel { id } => {
            require_uuid(&id)?;
            storage::cancel(&tx, &owner, &id).await?;
            json!({"requests": storage::list(&tx, &owner).await?})
        }
    };
    tx.commit().await.map_err(unavailable)?;
    Ok(output)
}

async fn bridge(State(app): State<Fixes>, request: Request) -> Response {
    response(
        timeout(REQUEST_TIME, handle_bridge(&app, request))
            .await
            .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE)),
    )
}

async fn handle_bridge(app: &Fixes, request: Request) -> HttpResult<Value> {
    let headers = request.headers();
    if request.method() != Method::POST {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    if request.uri().query().is_some()
        || headers.contains_key("x-user-id")
        || [header::ORIGIN, header::REFERER, header::COOKIE]
            .iter()
            .any(|name| headers.contains_key(name))
        || headers
            .keys()
            .any(|name| name.as_str().starts_with("sec-fetch-"))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    require_json(headers)?;
    let token = single(headers, header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .filter(|value| {
            value.len() == 64
                && value
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let hash = digest(&SHA256, token.as_bytes());
    let _slot = app
        .bridge_slots
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let body = read_body(request, 1024).await?;
    let input = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    match &input {
        BridgeInput::Claim {} => {}
        BridgeInput::Authorize { id } => require_uuid(id)?,
        BridgeInput::Finish {
            id,
            status,
            thread_id,
        } => {
            require_uuid(id)?;
            if let Some(thread_id) = thread_id {
                require_uuid(thread_id.strip_prefix("mcp:").unwrap_or(thread_id))?;
            } else if *status == Outcome::Started {
                return Err(StatusCode::BAD_REQUEST);
            }
        }
    }
    let mut db = app.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let owner = storage::find_bridge(&tx, hash.as_ref()).await?;
    limit(&app.bridge_rates, &owner, 120)?;
    let output = match input {
        BridgeInput::Claim {} => {
            json!({"request": storage::claim(&tx, &owner, hash.as_ref()).await?})
        }
        BridgeInput::Authorize { id } => {
            storage::authorize(&tx, &owner, hash.as_ref(), &id).await?;
            json!({"ok": true})
        }
        BridgeInput::Finish {
            id,
            status,
            thread_id,
        } => {
            storage::finish(&tx, &owner, hash.as_ref(), &id, status, thread_id).await?;
            json!({"ok": true})
        }
    };
    tx.commit().await.map_err(unavailable)?;
    Ok(output)
}

fn require_uuid(value: &str) -> HttpResult<()> {
    if ledger::valid_uuid(value)
        && value != "00000000-0000-0000-0000-000000000000"
        && value != "ffffffff-ffff-ffff-ffff-ffffffffffff"
    {
        Ok(())
    } else {
        Err(StatusCode::BAD_REQUEST)
    }
}

fn limit(limits: &RateLimit, owner: &str, max: usize) -> HttpResult<()> {
    let mut limits = limits.lock().map_err(unavailable)?;
    let now = Instant::now();
    limits.retain(|_, times| {
        while times
            .front()
            .is_some_and(|time| now.duration_since(*time) >= RATE_WINDOW)
        {
            times.pop_front();
        }
        !times.is_empty()
    });
    if !limits.contains_key(owner) && limits.len() >= MAX_RATE_ACCOUNTS {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let times = limits.entry(owner.to_owned()).or_default();
    if times.len() >= max {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    times.push_back(now);
    Ok(())
}

fn valid_brief(brief: &str) -> bool {
    static FORMATTING: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\p{Cf}\p{Zl}\p{Zp}]").unwrap());
    static PRIVATE_BRIEF: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)",
            r"[a-z][a-z0-9+.-]*://|\b(?:mailto|tel|data|javascript|ftp):\S|\[[^\]\n]+\]\s*\(",
            r"|\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|org|net|edu|gov|mil|biz|dev|io|app|info|me|co|sy|uk|invalid|test|localhost|xn--[a-z0-9-]+)\b",
            r"|\b[0-9a-f]{48,}\b|\b[A-Z_]*(?:PASSWORD|PASSPHRASE|PASSCODE|SECRET|TOKEN|API_KEY|PRIVATE_KEY|DATABASE_URL)\s*[:=]\s*\S",
            r"|\b\p{Nd}{2,4}\.\p{Nd}{2,4}\.\p{Nd}{3,4}\b|\b\p{Nd}{3}[-.\x20]\p{Nd}{4}\b",
            r"|(?:\bphone(?:\s+number)?|\bmobile|\bwhatsapp|هاتف|جوال|واتساب|موبايل)\s*[:=]\s*\+?[\p{Nd}.()\x20-]{6,}",
            r"|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b",
        )).unwrap()
    });
    if brief.trim().chars().count() < 5
        || brief.chars().count() > 1000
        || brief.chars().any(|ch| ch != '\n' && ch.is_control())
        || FORMATTING.is_match(brief)
    {
        return false;
    }
    // Check compatibility forms too, while keeping the owner's exact text in the preview.
    let normalized: String = brief.nfkc().collect();
    !wartaq_agent::has_private_input(&normalized) && !PRIVATE_BRIEF.is_match(&normalized)
}

#[cfg(test)]
mod tests;
