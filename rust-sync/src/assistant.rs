mod backend;
mod chats;
pub(crate) mod fixes;
mod quality;
mod settings;

pub(crate) use settings::telegram as telegram_settings;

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
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore},
    time::timeout,
};
use wartaq_agent::{Agent, Draft, HTML_LIMIT, Language, Reply, has_private_input};

use crate::{
    ledger, mcp_http,
    mcp_operations::{BrowserAccess, BrowserSession},
    session_identity,
};

const BODY_LIMIT: usize = 8 * 1024;
const MAX_ACTIVE_REQUESTS: usize = 12;
const MAX_ACTIVE_MANAGEMENT: usize = 8;
// Confirmations reserve one connection to serialize chat mutations. They may
// also need a second connection for normal Wartaq operations (pool size five).
const MAX_ACTIVE_DECISIONS: usize = 2;
const REQUEST_TIME: Duration = Duration::from_secs(50);
const RATE_WINDOW: Duration = Duration::from_secs(60);
const MAX_REQUESTS_PER_ACCOUNT: usize = 16;
const MAX_MANAGEMENT_PER_ACCOUNT: usize = 60;
const MAX_ACCOUNTS: usize = 1024;
const MAX_APPROVALS: usize = 256;
const APPROVAL_LIFETIME: Duration = Duration::from_secs(120);
const STATE_LIMIT: usize = 48 * 1024;
const TEXT_LIMIT: usize = 16 * 1024;
const REPORT_LIMIT: usize = 4 * 1024 * 1024;
const SETTINGS_PATH: &str = "/api/assistant/settings";

#[derive(Clone)]
struct App {
    pool: Pool,
    origin: Arc<str>,
    secret: Arc<str>,
    agent: Arc<Agent>,
    build: Option<Arc<str>>,
    requests: Arc<Semaphore>,
    management: Arc<Semaphore>,
    decisions: Arc<Semaphore>,
    approval_slots: Arc<Semaphore>,
    memory: Arc<Mutex<Memory>>,
    management_rates: Arc<Mutex<HashMap<String, Vec<Instant>>>>,
}

pub(crate) fn router(
    pool: Pool,
    origin: &str,
    secret: Arc<str>,
    agent: Agent,
    build: Option<Arc<str>>,
) -> Router {
    Router::new()
        .route("/api/assistant", any(handle))
        .route("/api/assistant/chats", any(handle))
        .route("/api/assistant/quality", any(handle))
        .route(SETTINGS_PATH, any(handle))
        .with_state(App {
            pool,
            origin: origin.into(),
            secret,
            agent: Arc::new(agent),
            build,
            requests: Arc::new(Semaphore::new(MAX_ACTIVE_REQUESTS)),
            management: Arc::new(Semaphore::new(MAX_ACTIVE_MANAGEMENT)),
            decisions: Arc::new(Semaphore::new(MAX_ACTIVE_DECISIONS)),
            approval_slots: Arc::new(Semaphore::new(MAX_APPROVALS)),
            memory: Arc::default(),
            management_rates: Arc::default(),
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
        #[serde(default, deserialize_with = "present_revision")]
        revision: Option<i32>,
    },
    Confirm {
        language: Language,
        conversation_id: String,
        approval_id: String,
        #[serde(default, deserialize_with = "present_revision")]
        revision: Option<i32>,
    },
    Cancel {
        language: Language,
        conversation_id: String,
        approval_id: String,
        #[serde(default, deserialize_with = "present_revision")]
        revision: Option<i32>,
    },
}

fn present_revision<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<i32>, D::Error> {
    i32::deserialize(input).map(Some)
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
                Self::Ask {
                    question, revision, ..
                } => {
                    wartaq_agent::valid_question(question)
                        && revision.is_none_or(|revision| revision >= 0)
                }
                Self::Confirm {
                    approval_id,
                    revision,
                    ..
                }
                | Self::Cancel {
                    approval_id,
                    revision,
                    ..
                } => {
                    revision.is_none_or(|revision| revision > 0)
                        && approval_id.len() == 43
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
    Answer {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        html: Option<String>,
    },
    Approval {
        text: String,
        approval_id: String,
    },
    Report {
        base64: String,
    },
}

#[derive(Serialize)]
struct TurnOutput {
    #[serde(flatten)]
    output: Output,
    #[serde(skip_serializing_if = "Option::is_none")]
    chat: Option<chats::Summary>,
    #[serde(rename = "feedbackId", skip_serializing_if = "Option::is_none")]
    feedback_id: Option<String>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum ApiOutput {
    Turn(TurnOutput),
    Chats(chats::Output),
    Quality(quality::Output),
    Settings(settings::Output),
}

#[derive(Clone, Eq, Hash, PartialEq)]
struct ConversationKey {
    session: String,
    account: String,
    conversation: String,
}

struct Approval {
    language: Language,
    id: String,
    draft: Draft,
    expires: Instant,
    access: BrowserAccess,
    position: chats::Position,
    _slot: OwnedSemaphorePermit,
}

#[derive(Default)]
struct AccountLimit {
    requests: Vec<Instant>,
    active: bool,
}

#[derive(Default)]
struct Memory {
    approvals: HashMap<ConversationKey, Approval>,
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
        state.approvals.retain(|_, approval| now < approval.expires);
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

    fn invalidate(&self) -> HttpResult<()> {
        let mut state = self
            .memory
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        state.approvals.retain(|key, _| {
            key.account != self.key.account || key.conversation != self.key.conversation
        });
        Ok(())
    }

    fn save(&self, approval: Approval) -> HttpResult<()> {
        let mut state = self
            .memory
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        state.approvals.insert(self.key.clone(), approval);
        Ok(())
    }

    fn consume(
        &self,
        id: &str,
        access: &BrowserAccess,
        position: chats::Position,
    ) -> HttpResult<(Draft, Language)> {
        let mut state = self
            .memory
            .lock()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        let entry = state.approvals.get(&self.key).ok_or(StatusCode::CONFLICT)?;
        if &entry.access != access || entry.position != position || Instant::now() >= entry.expires
        {
            state.approvals.remove(&self.key);
            return Err(StatusCode::CONFLICT);
        }
        if entry.id != id {
            return Err(StatusCode::CONFLICT);
        }
        // Consume under the registry lock before dispatch.
        let approval = state
            .approvals
            .remove(&self.key)
            .ok_or(StatusCode::CONFLICT)?;
        Ok((approval.draft, approval.language))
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
    response(
        timeout(REQUEST_TIME, handle_request(&app, request))
            .await
            .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE)),
    )
}

fn response<T: Serialize>(result: HttpResult<T>) -> Response {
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

async fn handle_request(app: &App, request: Request) -> HttpResult<ApiOutput> {
    let (expected, token) = browser_credentials(&app.origin, &app.secret, &request)?;
    let path = request.uri().path();
    let quality = path == "/api/assistant/quality";
    let settings = path == SETTINGS_PATH;
    let management = quality || settings || path == "/api/assistant/chats";
    let semaphore = if management {
        &app.management
    } else {
        &app.requests
    };
    let _request_slot = semaphore
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let body = read_body(request, BODY_LIMIT).await?;
    if settings {
        let input = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
        let identity = authenticate(app, token, &expected).await?;
        limit_management(app, &identity.user_id)?;
        let mut db = app.pool.get().await.map_err(unavailable)?;
        let tx = db.transaction().await.map_err(unavailable)?;
        let output = settings::manage(&tx, &identity, app.agent.openai_selection(), input).await?;
        tx.commit().await.map_err(unavailable)?;
        return Ok(ApiOutput::Settings(output));
    }
    if quality {
        let input: quality::Input =
            serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
        if !input.valid() {
            return Err(StatusCode::BAD_REQUEST);
        }
        let identity = authenticate(app, token, &expected).await?;
        limit_management(app, &identity.user_id)?;
        let mut db = app.pool.get().await.map_err(unavailable)?;
        let tx = db.transaction().await.map_err(unavailable)?;
        let output = quality::manage(&tx, &identity, input).await?;
        tx.commit().await.map_err(unavailable)?;
        return Ok(ApiOutput::Quality(output));
    }
    if management {
        let input: chats::Input =
            serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
        if !input.valid() {
            return Err(StatusCode::BAD_REQUEST);
        }
        let identity = authenticate(app, token, &expected).await?;
        limit_management(app, &identity.user_id)?;
        let mut db = app.pool.get().await.map_err(unavailable)?;
        let mut tx = db.transaction().await.map_err(unavailable)?;
        let output = chats::manage(&mut tx, &identity, input).await?;
        tx.commit().await.map_err(unavailable)?;
        return Ok(ApiOutput::Chats(output));
    }
    let input: Input = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    if !input.valid() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let identity = authenticate(app, token, &expected).await?;
    handle_turn(app, &identity, input)
        .await
        .map(ApiOutput::Turn)
}

fn browser_credentials(
    origin: &str,
    secret: &str,
    request: &Request,
) -> HttpResult<(String, String)> {
    let headers = request.headers();
    if request.method() != Method::POST {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    if single(headers, header::ORIGIN).is_none_or(|value| value.as_bytes() != origin.as_bytes())
        || !mcp_http::same_site(origin, request)
        || (headers.contains_key("sec-fetch-site")
            && single(headers, "sec-fetch-site").is_none_or(|site| site != "same-origin"))
        || request.uri().query().is_some()
    {
        return Err(StatusCode::FORBIDDEN);
    }
    require_json(headers)?;
    let expected = single(headers, "x-user-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| ledger::valid_uuid(value))
        .ok_or(StatusCode::UNAUTHORIZED)?
        .to_owned();
    let token = session_identity::token(headers, secret, origin.starts_with("https://"))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    Ok((expected, token))
}

fn require_json(headers: &HeaderMap) -> HttpResult<()> {
    let media = single(headers, header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim);
    if media.is_none_or(|value| !value.eq_ignore_ascii_case("application/json")) {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    Ok(())
}

async fn read_body(request: Request, limit: usize) -> HttpResult<axum::body::Bytes> {
    timeout(Duration::from_secs(5), to_bytes(request.into_body(), limit))
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)
}

async fn authenticate(app: &App, token: String, expected: &str) -> HttpResult<BrowserSession> {
    BrowserSession::authenticate(&app.pool, token, expected)
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::UNAUTHORIZED)
}

fn limit_management(app: &App, account: &str) -> HttpResult<()> {
    let now = Instant::now();
    let mut rates = app.management_rates.lock().map_err(unavailable)?;
    rates.retain(|_, requests| {
        requests.retain(|time| now.duration_since(*time) < RATE_WINDOW);
        !requests.is_empty()
    });
    if !rates.contains_key(account) && rates.len() >= MAX_ACCOUNTS {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let requests = rates.entry(account.to_owned()).or_default();
    if requests.len() >= MAX_MANAGEMENT_PER_ACCOUNT {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    requests.push(now);
    Ok(())
}

async fn handle_turn(app: &App, identity: &BrowserSession, input: Input) -> HttpResult<TurnOutput> {
    let turn = Turn::start(&app.memory, identity, input.conversation_id())?;
    let chat = chats::Chat::new(identity, input.conversation_id());
    let chat_id = input.conversation_id().to_owned();
    let confirming = matches!(input, Input::Confirm { .. });
    let backend = backend::Browser::new(&app.pool, &app.origin, identity, confirming);
    match input {
        Input::Ask {
            conversation_id,
            question,
            language,
            revision,
            ..
        } => {
            let question = question.trim();
            let reference = wartaq_agent::student_reference(question, &app.origin);
            let question = reference.as_deref().unwrap_or(question);
            let private = has_private_input(question);
            let (position, mut context) = {
                let mut db = app.pool.get().await.map_err(unavailable)?;
                let tx = db.transaction().await.map_err(unavailable)?;
                let started = chat.start(&tx, revision, private).await?;
                tx.commit().await.map_err(unavailable)?;
                started
            };
            turn.invalidate()?;
            let selected_agent = settings::for_ask(&app.pool, &app.agent).await;
            let agent = selected_agent.as_ref().unwrap_or(&app.agent);
            let wartaq_agent::TurnOutcome {
                reply,
                observation,
                language,
            } = agent
                .turn(&backend, question, language, &mut context)
                .await
                .map_err(unavailable)?;
            // Usage belongs to the provider attempt, even if the chat cannot be saved.
            settings::record_site(&app.pool, &observation).await;
            backend.revalidate().await?;
            let (output, message, pending) = prepare_reply(&app.approval_slots, language, reply)?;
            let saved = (!private).then(|| {
                (
                    [
                        chats::Message::display(chats::Kind::Question, question, language),
                        message,
                    ],
                    &context,
                )
            });
            let mut db = app.pool.get().await.map_err(unavailable)?;
            let mut tx = db.transaction().await.map_err(unavailable)?;
            let saved = chat.finish_ask(&tx, position, saved).await?;
            let feedback_id = if let Some(saved) = &saved {
                quality::observe(
                    &mut tx,
                    identity,
                    &conversation_id,
                    saved.message_index,
                    language,
                    observation,
                    app.build.as_deref(),
                )
                .await
            } else {
                None
            };
            tx.commit().await.map_err(unavailable)?;
            let chat = if let Some(saved) = saved {
                if let Some((id, draft, slot)) = pending {
                    turn.save(Approval {
                        language,
                        id,
                        draft,
                        expires: Instant::now() + APPROVAL_LIFETIME,
                        access: identity.access.clone(),
                        position: saved.position,
                        _slot: slot,
                    })?;
                }
                Some(saved.summary)
            } else {
                None
            };
            Ok(TurnOutput {
                output,
                chat,
                feedback_id,
            })
        }
        Input::Confirm {
            approval_id,
            language: _ui_language,
            revision,
            ..
        }
        | Input::Cancel {
            approval_id,
            language: _ui_language,
            revision,
            ..
        } => {
            let _slot = app
                .decisions
                .try_acquire()
                .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
            let mut db = app.pool.get().await.map_err(unavailable)?;
            let mut tx = db.transaction().await.map_err(unavailable)?;
            let position = chat.begin_decision(&tx, revision).await.map_err(|status| {
                if revision.is_none() && status == StatusCode::NOT_FOUND {
                    StatusCode::CONFLICT
                } else {
                    status
                }
            })?;
            let (draft, language) = turn.consume(&approval_id, &identity.access, position)?;
            let text = if confirming {
                app.agent
                    .confirm(&backend, draft, language)
                    .await
                    .map_err(unavailable)?
            } else {
                language.text("Change cancelled.", "أُلغي التغيير.").into()
            };
            backend.revalidate().await?;
            let message = chats::Message::display(chats::Kind::Answer, &text, language);
            let summary = chat.finish_decision(&tx, position, message).await?;
            let feedback_id = quality::decision_feedback(&mut tx, &chat_id).await;
            tx.commit().await.map_err(unavailable)?;
            Ok(TurnOutput {
                output: Output::Answer { text, html: None },
                chat: Some(summary),
                feedback_id,
            })
        }
    }
}

pub(crate) const CLEANUP_INTERVAL: Duration = Duration::from_secs(15 * 60);

pub(crate) async fn cleanup(pool: &Pool) {
    if let Ok(db) = pool.get().await {
        let _ = db.execute(quality::EXPIRE_SQL, &[]).await;
        let _ = settings::expire(&**db).await;
        fixes::cleanup(&db).await;
    }
}

pub(crate) async fn expire(pool: Pool) {
    let mut timer = tokio::time::interval(CLEANUP_INTERVAL);
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        timer.tick().await;
        cleanup(&pool).await;
    }
}

type Pending = (String, Draft, OwnedSemaphorePermit);

fn prepare_reply(
    approval_slots: &Arc<Semaphore>,
    language: Language,
    reply: Reply,
) -> HttpResult<(Output, chats::Message, Option<Pending>)> {
    use chats::{Kind, Message};

    match reply {
        Reply::Guidance { site, .. } => {
            prepare_reply(approval_slots, language, Reply::Answer(site.into()))
        }
        Reply::Answer(text) if text.len() <= TEXT_LIMIT => {
            let message = Message::display(Kind::Answer, &text, language);
            Ok((Output::Answer { text, html: None }, message, None))
        }
        Reply::Widget { text, html }
            if text.len() <= TEXT_LIMIT
                && html.len() <= HTML_LIMIT
                && !has_private_input(&text) =>
        {
            let message = Message::widget(&text, &html, language);
            Ok((
                Output::Answer {
                    text,
                    html: Some(html),
                },
                message,
                None,
            ))
        }
        Reply::Approval { text, draft }
            if text.len() <= TEXT_LIMIT
                && serde_json::to_vec(&draft).map_err(unavailable)?.len() <= STATE_LIMIT =>
        {
            let slot = approval_slots
                .clone()
                .try_acquire_owned()
                .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
            let mut random = [0; 32];
            SystemRandom::new().fill(&mut random).map_err(unavailable)?;
            let id = general_purpose::URL_SAFE_NO_PAD.encode(random);
            let message = Message::display(Kind::Proposal, &text, language);
            Ok((
                Output::Approval {
                    text,
                    approval_id: id.clone(),
                },
                message,
                Some((id, draft, slot)),
            ))
        }
        Reply::Report(bytes) if bytes.len() <= REPORT_LIMIT && bytes.starts_with(b"PK\x03\x04") => {
            let message = Message::display(
                Kind::Report,
                language.text("Workbook generated.", "تم إنشاء ملف التقرير."),
                language,
            );
            Ok((
                Output::Report {
                    base64: general_purpose::STANDARD.encode(bytes),
                },
                message,
                None,
            ))
        }
        _ => Err(StatusCode::SERVICE_UNAVAILABLE),
    }
}

fn unavailable(_: impl std::fmt::Debug) -> StatusCode {
    StatusCode::SERVICE_UNAVAILABLE
}

#[cfg(test)]
mod tests;
