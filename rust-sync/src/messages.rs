use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Query, Request, State, rejection::QueryRejection},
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

#[path = "direct_messages.rs"]
mod direct;
#[path = "message_media.rs"]
mod media;
#[path = "message_polls.rs"]
mod polls;

const PAGE_SIZE: usize = 50;
const WAIT: Duration = Duration::from_secs(20);
const BODY_LIMIT: usize = 16 * 1024;
const MESSAGE_COLUMNS: &str = "id::text, sequence, course_id::text, group_id, author_subject,
  body, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS created_at";
pub(crate) const CURRENT_SENDER_NAME: &str = r#"COALESCE((SELECT NULLIF(u.name, '') FROM neon_auth."user" u
  WHERE u.id = CASE WHEN pg_input_is_valid(course_messages.author_subject, 'uuid')
    THEN course_messages.author_subject::uuid END), sender_name) AS sender_name"#;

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

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum RoomChange {
    Course(Room),
    Direct(direct::Pair),
}

impl RoomChange {
    pub(crate) fn direct_notification(payload: &str) -> Option<direct::Pair> {
        direct::Pair::from_notification(payload)
    }
}

// Some(room) wakes its readers. None wakes every room on listener recovery or a grant change.
pub(crate) type Hints = broadcast::Sender<Option<RoomChange>>;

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
        .route("/api/messages/members", get(members))
        .route("/api/messages/history", get(history))
        .route("/api/messages/send", post(send))
        .merge(direct::routes())
        .route("/api/messages/vote", post(polls::vote))
        .route("/api/messages/poll-voters", get(polls::voters))
        .route(
            "/api/messages/media",
            post(media::upload).layer(DefaultBodyLimit::max(media::MAX_UPLOAD_BODY)),
        )
        .route(
            "/api/messages/media/{id}",
            get(media::download).head(media::download),
        )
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
            Error::NotFound | Error::StudentIdentity(_) | Error::Other(_) => Self::Unavailable,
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

    async fn account_grant(&self, tx: &Transaction<'_>) -> Result<access::Grant, Problem> {
        access::load_with_lock(tx, &self.subject, false)
            .await?
            .ok_or(Problem::Forbidden)
    }

    async fn grant(&self, tx: &Transaction<'_>) -> Result<access::Grant, Problem> {
        let grant = self.account_grant(tx).await?;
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
        "SELECT r.course_id::text, r.course_name, r.group_id, r.group_name, r.can_post, c.open,
           CASE WHEN r.group_id <> 'announcements' THEN (
             SELECT count(*) FROM public.course_enrollments e
             JOIN public.students s ON s.id = e.student_id AND s.active
             WHERE e.course_id = r.course_id AND e.active
               AND e.teacher_id IS NOT DISTINCT FROM NULLIF(r.group_id, 'unassigned')::uuid
           ) END AS active_student_count
         FROM public.wartaq_message_rooms($1) r JOIN public.courses c ON c.id = r.course_id
         ORDER BY r.course_name, r.course_id, (r.group_id <> 'announcements'), r.group_name NULLS LAST, r.group_id",
        &[&auth.subject],
    ).await?.into_iter().map(|row| json!({
        "courseId": row.get::<_, String>(0), "courseName": row.get::<_, String>(1),
        "groupId": row.get::<_, String>(2), "groupName": row.get::<_, Option<String>>(3),
        "canPost": row.get::<_, bool>(4), "courseOpen": row.get::<_, bool>(5),
        "activeStudentCount": row.get::<_, Option<i64>>("active_student_count"),
    })).collect::<Vec<_>>();
    tx.commit().await?;
    Ok(reply(json!({ "rooms": rooms })))
}

async fn members(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<Room>, QueryRejection>,
) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(room) = query.map_err(|_| Problem::Invalid)?;
    let room = room.normalized()?;
    if room.group_id == "announcements" {
        return Err(Problem::Forbidden);
    }
    let mut client = app.pool.get().await?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    auth.check_session(&tx).await?;
    room_access(&tx, &auth.subject, &room).await?;
    let names = tx
        .query(
            "SELECT s.name FROM public.course_enrollments e
             JOIN public.students s ON s.id = e.student_id AND s.active
             WHERE e.course_id = $1::text::uuid AND e.active
               AND e.teacher_id IS NOT DISTINCT FROM NULLIF($2, 'unassigned')::uuid
             ORDER BY s.name, s.id",
            &[&room.course_id, &room.group_id],
        )
        .await?
        .into_iter()
        .map(|row| row.get::<_, String>(0))
        .collect::<Vec<_>>();
    tx.commit().await?;
    Ok(reply(json!({ "members": names })))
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

async fn lock_course(tx: &Transaction<'_>, room: &Room) -> Result<(), Problem> {
    // Sharing the catalog's course lock orders posting and voting against reassignment and closure.
    tx.query_one(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))",
        &[&room.course_id],
    )
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    course_id: String,
    group_id: String,
    before: Option<i64>,
    after: Option<i64>,
    wait: Option<u8>,
    polls: Option<String>,
}

#[derive(Clone, Copy)]
enum Cursor {
    Latest,
    Before(i64),
    After(i64),
}

impl Cursor {
    fn parse(
        before: Option<i64>,
        after: Option<i64>,
        wait: Option<u8>,
    ) -> Result<(Self, bool), Problem> {
        match (before, after, wait) {
            (None, None, None) => Ok((Self::Latest, false)),
            (Some(sequence), None, None) if sequence > 0 => Ok((Self::Before(sequence), false)),
            (None, Some(sequence), wait @ (None | Some(1))) if sequence >= 0 => {
                Ok((Self::After(sequence), wait.is_some()))
            }
            _ => Err(Problem::Invalid),
        }
    }

    fn query(self) -> (&'static str, &'static str, Option<i64>) {
        match self {
            Self::Latest => ("$3::bigint IS NULL", "DESC", None),
            Self::Before(sequence) => ("sequence < $3", "DESC", Some(sequence)),
            Self::After(sequence) => ("sequence > $3", "ASC", Some(sequence)),
        }
    }
}

struct Page {
    messages: Vec<Value>,
    has_more: bool,
    poll_updates: Vec<Value>,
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

async fn read_page(
    app: &App,
    auth: &Auth,
    room: &Room,
    cursor: Cursor,
    tracked: &[String],
    wait_if_empty: bool,
) -> Result<Page, Problem> {
    let mut client = app.pool.get().await?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    auth.check_session(&tx).await?;
    room_access(&tx, &auth.subject, room).await?;
    let (boundary, sort, sequence) = cursor.query();
    let query = format!(
        "SELECT {MESSAGE_COLUMNS}, {CURRENT_SENDER_NAME}, poll IS NOT NULL AS has_poll, {}
         FROM public.course_messages WHERE course_id = $1::text::uuid
         AND group_id = $2 AND {boundary} ORDER BY sequence {sort} LIMIT $4",
        media::ATTACHMENT_SQL,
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
    let has_more = rows.len() > PAGE_SIZE;
    let rows = &rows[..rows.len().min(PAGE_SIZE)];
    let tracked = if wait_if_empty && rows.is_empty() {
        &[]
    } else {
        tracked
    };
    let mut poll_ids = tracked.to_vec();
    poll_ids.extend(rows.iter().filter_map(|row| {
        row.get::<_, bool>("has_poll")
            .then(|| row.get::<_, String>("id"))
    }));
    poll_ids.sort_unstable();
    poll_ids.dedup();
    let views = polls::views(&tx, &auth.subject, room, &poll_ids).await?;
    tx.commit().await?;
    let poll_updates = tracked
        .iter()
        .filter_map(|id| views.get(id).map(|poll| json!({ "id": id, "poll": poll })))
        .collect();
    let mut messages: Vec<_> = rows
        .iter()
        .map(|row| {
            let mut result = message(row, &auth.subject);
            if let Some(poll) = views.get(row.get::<_, &str>("id")) {
                result["poll"] = poll.clone();
            }
            if let Some(attachment) = row.get::<_, Option<Value>>("attachment") {
                result["attachment"] = attachment;
            }
            result
        })
        .collect();
    if !matches!(cursor, Cursor::After(_)) {
        messages.reverse();
    }
    Ok(Page {
        messages,
        has_more,
        poll_updates,
    })
}

async fn wait_for_room(
    receiver: &mut broadcast::Receiver<Option<RoomChange>>,
    room: &RoomChange,
    shutdown: &mut watch::Receiver<()>,
) -> Result<(), Problem> {
    let wake = async {
        loop {
            match receiver.recv().await {
                Ok(Some(changed)) if changed != *room => continue,
                _ => break,
            }
        }
    };
    tokio::select! {
        _ = tokio::time::timeout(WAIT, wake) => Ok(()),
        _ = shutdown.changed() => Err(Problem::Unavailable),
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
    let (cursor, wait) = Cursor::parse(query.before, query.after, query.wait)?;
    let tracked = query.polls.as_deref().map(polls::tracked_ids).transpose()?;
    let ids = tracked.as_deref().unwrap_or_default();
    // Subscribe before reading so a commit between the first query and the wait still wakes us.
    let mut receiver = wait.then(|| app.hints.subscribe());
    let mut page = read_page(&app, &auth, &room, cursor, ids, wait).await?;
    if let Some(receiver) = &mut receiver
        && page.messages.is_empty()
    {
        wait_for_room(
            receiver,
            &RoomChange::Course(room.clone()),
            &mut app.shutdown,
        )
        .await?;
        // The wait holds no pool slot or grant. A move, sign-out or expiry can revoke this request.
        page = read_page(&app, &auth, &room, cursor, ids, false).await?;
    }
    let mut result = json!({ "messages": page.messages, "hasMore": page.has_more });
    if tracked.is_some() {
        result["pollUpdates"] = json!(page.poll_updates);
    }
    Ok(reply(result))
}

#[derive(Deserialize)]
struct SendMessage {
    #[serde(flatten)]
    room: Room,
    id: String,
    body: String,
    poll: Option<polls::Poll>,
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
    poll: Option<&Value>,
    attachment: Option<&media::Upload>,
) -> Result<Option<Value>, Problem> {
    let query = format!(
        "SELECT {MESSAGE_COLUMNS}, {CURRENT_SENDER_NAME}, poll, {}
         FROM public.course_messages WHERE id = $1::text::uuid",
        media::ATTACHMENT_SQL,
    );
    let Some(row) = tx.query_opt(&query, &[&id]).await? else {
        return Ok(None);
    };
    let stored_attachment: Option<Value> = row.get("attachment");
    if row.get::<_, String>("author_subject") != auth.subject
        || row.get::<_, String>("course_id") != room.course_id
        || row.get::<_, String>("group_id") != room.group_id
        || row.get::<_, String>("body") != body
        || row.get::<_, Option<Value>>("poll").as_ref() != poll
        || stored_attachment.is_some() != attachment.is_some()
    {
        return Err(Problem::Conflict);
    }
    let mut result = message(&row, &auth.subject);
    if let Some(upload) = attachment {
        if !media::matches(tx, id, upload).await? {
            return Err(Problem::Conflict);
        }
        result["attachment"] = json!(stored_attachment);
    }
    if poll.is_some() {
        result["poll"] = poll_view(tx, auth, room, id).await?;
    }
    Ok(Some(result))
}

async fn poll_view(
    tx: &Transaction<'_>,
    auth: &Auth,
    room: &Room,
    id: &str,
) -> Result<Value, Problem> {
    let mut views = polls::views(tx, &auth.subject, room, &[id.to_ascii_lowercase()]).await?;
    views
        .pop_first()
        .map(|(_, view)| view)
        .ok_or(Problem::Unavailable)
}

async fn append(
    app: &App,
    auth: &Auth,
    room: &Room,
    id: &str,
    body: &str,
    poll: Option<&Value>,
    attachment: Option<&media::Upload>,
) -> Result<Value, Problem> {
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    auth.check_session(&tx).await?;
    if !room_access(&tx, &auth.subject, room).await? {
        let value = retry(&tx, auth, room, id, body, poll, attachment)
            .await?
            .ok_or(Problem::Forbidden)?;
        tx.commit().await?;
        if let Some(push) = &app.push {
            push.wake();
        }
        return Ok(value);
    }

    lock_course(&tx, room).await?;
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
    if !room_access(&tx, &auth.subject, room).await? {
        return Err(Problem::Forbidden);
    }

    let insert = format!(
        r#"INSERT INTO public.course_messages(id, course_id, group_id, author_subject, sender_name, body, poll)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4,
           COALESCE((SELECT NULLIF(name, '') FROM neon_auth."user" WHERE id = $4::text::uuid), $5), $6, $7)
         ON CONFLICT (id) DO NOTHING RETURNING {MESSAGE_COLUMNS}, sender_name"#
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
                &poll,
            ],
        )
        .await?;
    let (value, check_queue) = if let Some(row) = saved {
        let mut result = message(&row, &auth.subject);
        if let Some(upload) = attachment {
            media::insert(&tx, id, &auth.subject, upload).await?;
            result["attachment"] = media::view(upload);
        }
        if poll.is_some() {
            result["poll"] = poll_view(&tx, auth, room, id).await?;
        }
        let queued = app.push.is_some() && message_push::enqueue(&tx, id).await? > 0;
        (result, queued)
    } else {
        (
            retry(&tx, auth, room, id, body, poll, attachment)
                .await?
                .ok_or(Problem::Conflict)?,
            true,
        )
    };
    tx.commit().await?;
    if check_queue && let Some(push) = &app.push {
        push.wake();
    }
    Ok(value)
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
    let poll = request
        .poll
        .map(|poll| serde_json::to_value(poll.clean()?).map_err(|_| Problem::Unavailable))
        .transpose()?;
    let value = append(&app, &auth, &room, &id, body, poll.as_ref(), None).await?;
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
