mod backend;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::any,
};
use base64::{Engine as _, engine::general_purpose};
use deadpool_postgres::Pool;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use tokio::{sync::Semaphore, time::timeout};
use wartaq_agent::{Agent, Context, Draft, Language, Reply};

use crate::{
    ledger, mcp_http,
    mcp_operations::{BrowserAccess, BrowserSession},
    session_identity,
};

const BODY_LIMIT: usize = 8 * 1024;
const MAX_ACTIVE_REQUESTS: usize = 12;
const REQUEST_TIME: Duration = Duration::from_secs(50);
const RATE_WINDOW: Duration = Duration::from_secs(60);
const MAX_REQUESTS_PER_ACCOUNT: usize = 16;
const MAX_ACCOUNTS: usize = 1024;
const MAX_CONVERSATIONS: usize = 256;
const MAX_CONVERSATIONS_PER_ACCOUNT: usize = 8;
const MAX_TURNS: usize = 24;
const CONVERSATION_IDLE: Duration = Duration::from_secs(15 * 60);
const APPROVAL_LIFETIME: Duration = Duration::from_secs(120);
const STATE_LIMIT: usize = 48 * 1024;
const TEXT_LIMIT: usize = 16 * 1024;
const REPORT_LIMIT: usize = 4 * 1024 * 1024;

#[derive(Clone)]
struct App {
    pool: Pool,
    origin: Arc<str>,
    secret: Arc<str>,
    agent: Arc<Agent>,
    requests: Arc<Semaphore>,
    memory: Arc<Mutex<Memory>>,
}

pub(crate) fn router(pool: Pool, origin: &str, secret: Arc<str>, agent: Agent) -> Router {
    Router::new()
        .route("/api/assistant", any(handle))
        .with_state(App {
            pool,
            origin: origin.into(),
            secret,
            agent: Arc::new(agent),
            requests: Arc::new(Semaphore::new(MAX_ACTIVE_REQUESTS)),
            memory: Arc::default(),
        })
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Input {
    Ask {
        language: Language,
        conversation_id: String,
        question: String,
    },
    Confirm {
        language: Language,
        conversation_id: String,
        approval_id: String,
    },
    Cancel {
        language: Language,
        conversation_id: String,
        approval_id: String,
    },
}

impl Input {
    fn conversation_id(&self) -> &str {
        match self {
            Self::Ask {
                conversation_id, ..
            }
            | Self::Confirm {
                conversation_id, ..
            }
            | Self::Cancel {
                conversation_id, ..
            } => conversation_id,
        }
    }

    fn valid(&self) -> bool {
        ledger::valid_uuid(self.conversation_id())
            && match self {
                Self::Ask { question, .. } => {
                    !question.trim().is_empty() && question.encode_utf16().count() <= 1000
                }
                Self::Confirm { approval_id, .. } | Self::Cancel { approval_id, .. } => {
                    approval_id.len() == 43
                        && approval_id
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
                }
            }
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum Output {
    Answer { text: String },
    Approval { text: String, approval_id: String },
    Report { base64: String },
}

#[derive(Clone, Eq, Hash, PartialEq)]
struct ConversationKey {
    session: String,
    account: String,
    conversation: String,
}

struct Approval {
    id: String,
    draft: Draft,
    expires: Instant,
}

struct Conversation {
    access: BrowserAccess,
    context: Context,
    approval: Option<Approval>,
    expires: Instant,
    turns: usize,
}

#[derive(Default)]
struct AccountLimit {
    requests: Vec<Instant>,
    active: bool,
}

#[derive(Default)]
struct Memory {
    conversations: HashMap<ConversationKey, Conversation>,
    limits: HashMap<String, AccountLimit>,
}

type HttpResult<T> = Result<T, StatusCode>;

struct Turn<'a> {
    memory: &'a Mutex<Memory>,
    key: ConversationKey,
}

impl<'a> Turn<'a> {
    fn start(
        memory: &'a Mutex<Memory>,
        identity: &BrowserSession,
        conversation: &str,
    ) -> HttpResult<Self> {
        let now = Instant::now();
        let mut state = memory.lock().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        state.conversations.retain(|_, entry| {
            if entry
                .approval
                .as_ref()
                .is_some_and(|approval| now >= approval.expires)
            {
                entry.approval = None;
            }
            now < entry.expires
        });
        state.limits.retain(|_, limit| {
            limit
                .requests
                .retain(|request| now.duration_since(*request) < RATE_WINDOW);
            limit.active || !limit.requests.is_empty()
        });
        if !state.limits.contains_key(&identity.user_id) && state.limits.len() >= MAX_ACCOUNTS {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        let limit = state.limits.entry(identity.user_id.clone()).or_default();
        if limit.active || limit.requests.len() >= MAX_REQUESTS_PER_ACCOUNT {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        limit.requests.push(now);
        limit.active = true;
        Ok(Self {
            memory,
            key: ConversationKey {
                session: identity.session_id.clone(),
                account: identity.user_id.clone(),
                conversation: conversation.to_ascii_lowercase(),
            },
        })
    }

    fn ask(&self, access: &BrowserAccess) -> HttpResult<Context> {
        let mut state = self
            .memory
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let conversations = &mut state.conversations;
        if conversations
            .get(&self.key)
            .is_some_and(|entry| &entry.access != access)
        {
            conversations.remove(&self.key);
        }
        if !conversations.contains_key(&self.key)
            && (conversations.len() >= MAX_CONVERSATIONS
                || conversations
                    .keys()
                    .filter(|key| key.account == self.key.account)
                    .count()
                    >= MAX_CONVERSATIONS_PER_ACCOUNT)
        {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        let now = Instant::now();
        let entry = conversations
            .entry(self.key.clone())
            .or_insert_with(|| Conversation {
                access: access.clone(),
                context: Context::default(),
                approval: None,
                expires: now + CONVERSATION_IDLE,
                turns: 0,
            });
        entry.approval = None;
        if entry.turns >= MAX_TURNS {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        entry.turns += 1;
        entry.expires = now + CONVERSATION_IDLE;
        Ok(entry.context.clone())
    }

    fn save(&self, context: Context, approval: Option<Approval>) -> HttpResult<()> {
        let mut state = self
            .memory
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let entry = state
            .conversations
            .get_mut(&self.key)
            .ok_or(StatusCode::CONFLICT)?;
        entry.context = context;
        entry.approval = approval;
        Ok(())
    }

    fn consume(&self, id: &str, access: &BrowserAccess) -> HttpResult<Draft> {
        let mut state = self
            .memory
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let entry = state
            .conversations
            .get_mut(&self.key)
            .ok_or(StatusCode::CONFLICT)?;
        if &entry.access != access {
            state.conversations.remove(&self.key);
            return Err(StatusCode::CONFLICT);
        }
        if entry
            .approval
            .as_ref()
            .is_none_or(|approval| Instant::now() >= approval.expires || approval.id != id)
        {
            return Err(StatusCode::CONFLICT);
        }
        // Consume while holding the registry lock and before making any asynchronous call.
        Ok(entry.approval.take().ok_or(StatusCode::CONFLICT)?.draft)
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.memory.lock()
            && let Some(limit) = state.limits.get_mut(&self.key.account)
        {
            limit.active = false;
        }
    }
}

fn single(
    headers: &HeaderMap,
    name: impl axum::http::header::AsHeaderName,
) -> Option<&HeaderValue> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?;
    values.next().is_none().then_some(value)
}

async fn handle(State(app): State<App>, request: Request) -> Response {
    let result = timeout(REQUEST_TIME, handle_request(&app, request))
        .await
        .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE));
    let mut response = match result {
        Ok(output) => Json(output).into_response(),
        Err(status) => {
            let mut response = (
                status,
                Json(serde_json::json!({"error":"Assistant request failed"})),
            )
                .into_response();
            if status == StatusCode::METHOD_NOT_ALLOWED {
                response
                    .headers_mut()
                    .insert(header::ALLOW, HeaderValue::from_static("POST"));
            }
            response
        }
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn handle_request(app: &App, request: Request) -> HttpResult<Output> {
    let headers = request.headers();
    if request.method() != Method::POST {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    if single(headers, header::ORIGIN).is_none_or(|value| value.as_bytes() != app.origin.as_bytes())
        || !mcp_http::same_site(&app.origin, &request)
        || (headers.contains_key("sec-fetch-site")
            && single(headers, "sec-fetch-site").is_none_or(|site| site != "same-origin"))
        || request.uri().query().is_some()
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let media = single(headers, header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim);
    if media.is_none_or(|value| !value.eq_ignore_ascii_case("application/json")) {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    let expected = single(headers, "x-user-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| ledger::valid_uuid(value))
        .ok_or(StatusCode::UNAUTHORIZED)?
        .to_owned();
    let token = session_identity::token(headers, &app.secret, app.origin.starts_with("https://"))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let _request_slot = app
        .requests
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let body = timeout(
        Duration::from_secs(5),
        to_bytes(request.into_body(), BODY_LIMIT),
    )
    .await
    .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
    .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    let input: Input = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    if !input.valid() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let identity = BrowserSession::authenticate(&app.pool, token, &expected)
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let turn = Turn::start(&app.memory, &identity, input.conversation_id())?;
    let confirming = matches!(input, Input::Confirm { .. });
    let backend = backend::Browser::new(&app.pool, &app.origin, &identity, confirming);
    let failed = |_| StatusCode::SERVICE_UNAVAILABLE;
    let output = match input {
        Input::Ask {
            question, language, ..
        } => {
            let mut context = turn.ask(&identity.access)?;
            let reply = app
                .agent
                .respond(&backend, question.trim(), language, &mut context)
                .await
                .map_err(failed)?;
            let (output, approval) = match reply {
                Reply::Answer(text) => (answer(text)?, None),
                Reply::Approval { text, draft } => {
                    if text.len() > TEXT_LIMIT || encoded_size(&draft)? > STATE_LIMIT {
                        return Err(StatusCode::SERVICE_UNAVAILABLE);
                    }
                    let mut random = [0; 32];
                    SystemRandom::new()
                        .fill(&mut random)
                        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
                    let id = general_purpose::URL_SAFE_NO_PAD.encode(random);
                    (
                        Output::Approval {
                            text,
                            approval_id: id.clone(),
                        },
                        Some(Approval {
                            id,
                            draft,
                            expires: Instant::now() + APPROVAL_LIFETIME,
                        }),
                    )
                }
                Reply::Report(bytes)
                    if bytes.len() <= REPORT_LIMIT && bytes.starts_with(b"PK\x03\x04") =>
                {
                    (
                        Output::Report {
                            base64: general_purpose::STANDARD.encode(bytes),
                        },
                        None,
                    )
                }
                Reply::Report(_) => return Err(StatusCode::SERVICE_UNAVAILABLE),
            };
            if encoded_size(&context)? > STATE_LIMIT {
                context = Context::default();
            }
            backend.revalidate().await?;
            turn.save(context, approval)?;
            return Ok(output);
        }
        Input::Confirm {
            approval_id,
            language,
            ..
        } => {
            let draft = turn.consume(&approval_id, &identity.access)?;
            answer(
                app.agent
                    .confirm(&backend, draft, language)
                    .await
                    .map_err(failed)?,
            )?
        }
        Input::Cancel {
            approval_id,
            language,
            ..
        } => {
            turn.consume(&approval_id, &identity.access)?;
            answer(language.text("Change cancelled.", "أُلغي التغيير.").into())?
        }
    };
    backend.revalidate().await?;
    Ok(output)
}

fn encoded_size(value: &impl Serialize) -> HttpResult<usize> {
    serde_json::to_vec(value)
        .map(|data| data.len())
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

fn answer(text: String) -> HttpResult<Output> {
    if text.len() > TEXT_LIMIT {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    Ok(Output::Answer { text })
}

#[cfg(test)]
mod tests;
