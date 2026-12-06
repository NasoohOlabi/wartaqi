use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::Body,
    extract::{Query, Request, State, rejection::QueryRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use deadpool_postgres::Pool;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};
use tokio_postgres::{IsolationLevel, Row, Transaction};

use crate::{access, api, ledger, message_push, session_identity, writes::Error};

const PAGE_SIZE: usize = 50;
const WAIT: Duration = Duration::from_secs(20);
const BODY_LIMIT: usize = 16 * 1024;
const MESSAGE_COLUMNS: &str = "id::text, sequence, course_id::text, group_id, author_subject,
  sender_name, body, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS created_at";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Room {
    course_id: String,
    group_id: String,
}

impl Room {
    fn normalized(mut self) -> Result<Self, Problem> {
        if !ledger::valid_uuid(&self.course_id)
            || !(matches!(self.group_id.as_str(), "announcements" | "unassigned")
                || ledger::valid_uuid(&self.group_id))
        {
            return Err(Problem::Invalid);
        }
        self.course_id.make_ascii_lowercase();
        self.group_id.make_ascii_lowercase();
        Ok(self)
    }

    pub(crate) fn from_notification(payload: &str) -> Option<Self> {
        let (course_id, group_id) = payload.split_once(':')?;
        Self {
            course_id: course_id.to_owned(),
            group_id: group_id.to_owned(),
        }
        .normalized()
        .ok()
    }
}

// Some(room) wakes its readers. None wakes every room on listener recovery or a grant change.
pub(crate) type Hints = broadcast::Sender<Option<Room>>;

#[derive(Clone)]
struct App {
    pool: Pool,
    origin: HeaderValue,
    secret: Arc<str>,
    secure: bool,
    hints: Hints,
    shutdown: watch::Receiver<()>,
    push: Option<message_push::Push>,
}

pub(crate) fn router(
    pool: Pool,
    origin: HeaderValue,
    secret: Arc<str>,
    secure: bool,
    hints: Hints,
    shutdown: watch::Receiver<()>,
    push: Option<message_push::Push>,
) -> Router {
    Router::new()
        .route("/api/messages/rooms", get(rooms))
        .route("/api/messages/history", get(history))
        .route("/api/messages/send", post(send))
        .route("/api/messages/push", get(push_key).post(update_push))
        .with_state(App {
            pool,
            origin,
            secret,
            secure,
            hints,
            shutdown,
            push,
        })
}

#[derive(Debug)]
enum Problem {
    Invalid,
    Unauthorized,
    Forbidden,
    Conflict,
    TooLarge,
    Unavailable,
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let (status, error) = match self {
            Self::Invalid => (StatusCode::BAD_REQUEST, "Invalid request"),
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "Unauthorized"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "Forbidden"),
            Self::Conflict => (StatusCode::CONFLICT, "Conflict"),
            Self::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "Request too large"),
            Self::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "Messaging unavailable"),
        };
        (status, NO_STORE, Json(json!({ "error": error }))).into_response()
    }
}

impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        match error {
            Error::Invalid => Self::Invalid,
            Error::Forbidden => Self::Forbidden,
            Error::Conflict => Self::Conflict,
            Error::TooLarge => Self::TooLarge,
            Error::NotFound | Error::Other(_) => Self::Unavailable,
        }
    }
}

impl From<tokio_postgres::Error> for Problem {
    fn from(_: tokio_postgres::Error) -> Self {
        Self::Unavailable
    }
}

impl From<deadpool_postgres::PoolError> for Problem {
    fn from(_: deadpool_postgres::PoolError) -> Self {
        Self::Unavailable
    }
}

const NO_STORE: [(axum::http::HeaderName, &str); 1] =
    [(header::CACHE_CONTROL, "private, no-store")];

fn reply(data: Value) -> Response {
    (NO_STORE, Json(data)).into_response()
}

struct Auth {
    subject: String,
    token: String,
}

impl Auth {
    fn from_headers(app: &App, headers: &HeaderMap, write: bool) -> Result<Self, Problem> {
        let from = headers.get(header::ORIGIN);
        if (write && from != Some(&app.origin)) || from.is_some_and(|from| from != &app.origin) {
            return Err(Problem::Forbidden);
        }
        let subject = headers
            .get("x-user-id")
            .and_then(|value| value.to_str().ok())
            .filter(|value| (1..=128).contains(&value.len()))
            .ok_or(Problem::Unauthorized)?
            .to_owned();
        let token = session_identity::token(headers, &app.secret, app.secure)
            .ok_or(Problem::Unauthorized)?;
        Ok(Self { subject, token })
    }

    async fn check_session(&self, tx: &Transaction<'_>) -> Result<(), Problem> {
        if session_identity::user_id(tx, &self.token).await?.as_deref() != Some(&self.subject) {
            return Err(Problem::Unauthorized);
        }
        Ok(())
    }

    async fn grant(&self, tx: &Transaction<'_>) -> Result<access::Grant, Problem> {
        let grant = access::load_with_lock(tx, &self.subject, false)
            .await?
            .ok_or(Problem::Forbidden)?;
        if grant.temporary_password() {
            return Err(Problem::Forbidden);
        }
        Ok(grant)
    }
}

async fn rooms(State(app): State<App>, headers: HeaderMap) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let mut client = app.pool.get().await?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    auth.check_session(&tx).await?;
    auth.grant(&tx).await?;
    let rooms = tx.query(
        "SELECT course_id::text, course_name, group_id, group_name, can_post
         FROM public.wartaq_message_rooms($1)
         ORDER BY course_name, course_id, (group_id <> 'announcements'), group_name NULLS LAST, group_id",
        &[&auth.subject],
    ).await?.into_iter().map(|row| json!({
        "courseId": row.get::<_, String>(0), "courseName": row.get::<_, String>(1),
        "groupId": row.get::<_, String>(2), "groupName": row.get::<_, Option<String>>(3),
        "canPost": row.get::<_, bool>(4),
    })).collect::<Vec<_>>();
    tx.commit().await?;
    Ok(reply(json!({ "rooms": rooms })))
}

async fn room_access(tx: &Transaction<'_>, subject: &str, room: &Room) -> Result<bool, Problem> {
    tx.query_opt(
        "SELECT can_post FROM public.wartaq_message_rooms($1, $2::text::uuid, $3)",
        &[&subject, &room.course_id, &room.group_id],
    )
    .await?
    .map(|row| row.get(0))
    .ok_or(Problem::Forbidden)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    course_id: String,
    group_id: String,
    before: Option<i64>,
    after: Option<i64>,
    wait: Option<u8>,
}

#[derive(Clone, Copy)]
enum Cursor {
    Latest,
    Before(i64),
    After(i64),
}

struct Page {
    messages: Vec<Value>,
    has_more: bool,
}

fn message(row: &Row, subject: &str) -> Value {
    json!({
        "id": row.get::<_, String>("id"),
        "sequence": row.get::<_, i64>("sequence"),
        "body": row.get::<_, String>("body"),
        "senderName": row.get::<_, String>("sender_name"),
        "mine": row.get::<_, String>("author_subject") == subject,
        "createdAt": row.get::<_, String>("created_at"),
    })
}

async fn read_page(app: &App, auth: &Auth, room: &Room, cursor: Cursor) -> Result<Page, Problem> {
    let mut client = app.pool.get().await?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    auth.check_session(&tx).await?;
    room_access(&tx, &auth.subject, room).await?;
    let (boundary, sort, sequence) = match cursor {
        Cursor::Latest => ("$3::bigint IS NULL", "DESC", None),
        Cursor::Before(sequence) => ("sequence < $3", "DESC", Some(sequence)),
        Cursor::After(sequence) => ("sequence > $3", "ASC", Some(sequence)),
    };
    let query = format!(
        "SELECT {MESSAGE_COLUMNS} FROM public.course_messages WHERE course_id = $1::text::uuid
         AND group_id = $2 AND {boundary} ORDER BY sequence {sort} LIMIT $4"
    );
    let rows = tx
        .query(
            &query,
            &[
                &room.course_id,
                &room.group_id,
                &sequence,
                &((PAGE_SIZE + 1) as i64),
            ],
        )
        .await?;
    tx.commit().await?;
    let has_more = rows.len() > PAGE_SIZE;
    let mut messages: Vec<_> = rows
        .iter()
        .take(PAGE_SIZE)
        .map(|row| message(row, &auth.subject))
        .collect();
    if !matches!(cursor, Cursor::After(_)) {
        messages.reverse();
    }
    Ok(Page { messages, has_more })
}

async fn wait_for_room(receiver: &mut broadcast::Receiver<Option<Room>>, room: &Room) {
    loop {
        match receiver.recv().await {
            Ok(Some(changed)) if changed != *room => continue,
            _ => break,
        }
    }
}

async fn history(
    State(mut app): State<App>,
    headers: HeaderMap,
    query: Result<Query<History>, QueryRejection>,
) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(query) = query.map_err(|_| Problem::Invalid)?;
    let room = Room {
        course_id: query.course_id,
        group_id: query.group_id,
    }
    .normalized()?;
    let (cursor, wait) = match (query.before, query.after, query.wait) {
        (None, None, None) => (Cursor::Latest, false),
        (Some(sequence), None, None) if sequence > 0 => (Cursor::Before(sequence), false),
        (None, Some(sequence), wait @ (None | Some(1))) if sequence >= 0 => {
            (Cursor::After(sequence), wait.is_some())
        }
        _ => return Err(Problem::Invalid),
    };
    // Subscribe before reading so a commit between the first query and the wait still wakes us.
    let mut receiver = wait.then(|| app.hints.subscribe());
    let mut page = read_page(&app, &auth, &room, cursor).await?;
    if let Some(receiver) = &mut receiver
        && page.messages.is_empty()
    {
        tokio::select! {
            _ = tokio::time::timeout(WAIT, wait_for_room(receiver, &room)) => {},
            _ = app.shutdown.changed() => return Err(Problem::Unavailable),
        }
        // The wait holds no pool slot or grant. A move, sign-out or expiry can revoke this request.
        page = read_page(&app, &auth, &room, cursor).await?;
    }
    Ok(reply(
        json!({ "messages": page.messages, "hasMore": page.has_more }),
    ))
}

#[derive(Deserialize)]
struct SendMessage {
    #[serde(flatten)]
    room: Room,
    id: String,
    body: String,
}

async fn input<T: serde::de::DeserializeOwned>(body: Body) -> Result<T, Problem> {
    let bytes = api::bounded_body(body, BODY_LIMIT).await?;
    serde_json::from_slice(&bytes).map_err(|_| Problem::Invalid)
}

async fn retry(
    tx: &Transaction<'_>,
    auth: &Auth,
    room: &Room,
    id: &str,
    body: &str,
) -> Result<Option<Value>, Problem> {
    let query =
        format!("SELECT {MESSAGE_COLUMNS} FROM public.course_messages WHERE id = $1::text::uuid");
    let Some(row) = tx.query_opt(&query, &[&id]).await? else {
        return Ok(None);
    };
    if row.get::<_, String>("author_subject") != auth.subject
        || row.get::<_, String>("course_id") != room.course_id
        || row.get::<_, String>("group_id") != room.group_id
        || row.get::<_, String>("body") != body
    {
        return Err(Problem::Conflict);
    }
    Ok(Some(message(&row, &auth.subject)))
}

async fn send(State(app): State<App>, request: Request) -> Result<Response, Problem> {
    let (parts, body) = request.into_parts();
    let auth = Auth::from_headers(&app, &parts.headers, true)?;
    let request: SendMessage = input(body).await?;
    let room = request.room.normalized()?;
    let id = request.id;
    let body = ledger::js_trim(&request.body);
    if !ledger::valid_uuid(&id)
        || !(1..=2000).contains(&body.chars().count())
        || body.contains('\0')
    {
        return Err(Problem::Invalid);
    }

    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    auth.check_session(&tx).await?;
    if !room_access(&tx, &auth.subject, &room).await? {
        let message = retry(&tx, &auth, &room, &id, body)
            .await?
            .ok_or(Problem::Forbidden)?;
        tx.commit().await?;
        return Ok(reply(json!({ "message": message })));
    }

    // Sharing the catalog's course lock orders posting against reassignment and closure.
    tx.query_one(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))",
        &[&room.course_id],
    )
    .await?;
    tx.execute(
        "INSERT INTO public.course_message_rooms(course_id, group_id) VALUES ($1::text::uuid, $2)
         ON CONFLICT DO NOTHING",
        &[&room.course_id, &room.group_id],
    )
    .await?;
    // Hold the room until commit so higher sequence numbers cannot become visible first.
    tx.query_one(
        "SELECT 1 FROM public.course_message_rooms WHERE course_id = $1::text::uuid AND group_id = $2 FOR UPDATE",
        &[&room.course_id, &room.group_id],
    ).await?;
    auth.check_session(&tx).await?;
    let grant = auth.grant(&tx).await?;
    if !room_access(&tx, &auth.subject, &room).await? {
        return Err(Problem::Forbidden);
    }

    let insert = format!(
        "INSERT INTO public.course_messages(id, course_id, group_id, author_subject, sender_name, body)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING
         RETURNING {MESSAGE_COLUMNS}"
    );
    let saved = tx
        .query_opt(
            &insert,
            &[
                &id,
                &room.course_id,
                &room.group_id,
                &auth.subject,
                &grant.name(),
                &body,
            ],
        )
        .await?;
    let value = if let Some(row) = saved {
        if app.push.is_some() {
            message_push::enqueue(&tx, &id).await?;
        }
        message(&row, &auth.subject)
    } else {
        retry(&tx, &auth, &room, &id, body)
            .await?
            .ok_or(Problem::Conflict)?
    };
    tx.commit().await?;
    Ok(reply(json!({ "message": value })))
}

async fn push_key(State(app): State<App>, headers: HeaderMap) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let mut client = app.pool.get().await?;
    let tx = client.build_transaction().read_only(true).start().await?;
    auth.check_session(&tx).await?;
    auth.grant(&tx).await?;
    tx.commit().await?;
    Ok(reply(
        json!({ "publicKey": app.push.as_ref().map(message_push::Push::public_key) }),
    ))
}

async fn update_push(State(app): State<App>, request: Request) -> Result<Response, Problem> {
    let (parts, body) = request.into_parts();
    let auth = Auth::from_headers(&app, &parts.headers, true)?;
    let input = input(body).await?;
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    auth.check_session(&tx).await?;
    auth.grant(&tx).await?;
    let result =
        message_push::update(&tx, &auth.token, &auth.subject, input, app.push.is_some()).await?;
    tx.commit().await?;
    Ok(reply(result))
}
