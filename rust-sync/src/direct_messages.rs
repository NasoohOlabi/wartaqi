use super::{
    App, Auth, Cursor, PAGE_SIZE, Problem, RoomChange, cursor_query, input, message, reply,
    wait_for_room,
};
use crate::{access, ledger};
use axum::{
    Router,
    extract::{Query, Request, State, rejection::QueryRejection},
    http::HeaderMap,
    response::Response,
    routing::{get, post},
};
use sanad_core::messaging::{DirectSend, message_body, message_id};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::{IsolationLevel, Row, Transaction};

#[path = "direct_messages/whatsapp.rs"]
mod whatsapp;
pub(super) use whatsapp::start_dispatch as whatsapp_dispatch;

const MESSAGE_COLUMNS: &str = "id::text, sequence, author_subject::text, body,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS created_at";
const CURRENT_SENDER_NAME: &str = r#"COALESCE((SELECT NULLIF(u.name, '') FROM neon_auth."user" u
  WHERE u.id = direct_messages.author_subject), sender_name) AS sender_name"#;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .merge(whatsapp::routes())
        .route("/api/messages/direct/rooms", get(rooms))
        .route("/api/messages/direct/contacts", get(contacts))
        .route("/api/messages/direct/target", get(target))
        .route("/api/messages/direct/room", get(room))
        .route("/api/messages/direct/history", get(history))
        .route("/api/messages/direct/send", post(send))
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Pair {
    first: String,
    second: String,
}

impl Pair {
    pub(super) fn from_notification(payload: &str) -> Option<Self> {
        let (first, second) = payload.split_once(':')?;
        if first == second || !ledger::valid_uuid(first) || !ledger::valid_uuid(second) {
            return None;
        }
        Some(Self {
            first: first.to_owned(),
            second: second.to_owned(),
        })
    }

    pub(crate) fn subjects(&self) -> [&str; 2] {
        [&self.first, &self.second]
    }
}

struct Peer {
    id: String,
    name: String,
    pair: Pair,
}

impl Peer {
    fn from_row(row: Row) -> Self {
        Self {
            id: row.get(0),
            name: row.get(1),
            pair: Pair {
                first: row.get(2),
                second: row.get(3),
            },
        }
    }

    fn view(&self) -> Value {
        json!({ "peerId": self.id, "peerName": self.name, "canPost": true })
    }
}

fn uuid(value: String) -> Result<String, Problem> {
    if !ledger::valid_uuid(&value) {
        return Err(Problem::Invalid);
    }
    message_id(&value).map_err(Problem::from)
}

async fn snapshot(
    client: &mut deadpool_postgres::Client,
) -> Result<deadpool_postgres::Transaction<'_>, Problem> {
    Ok(client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?)
}

async fn grant(auth: &Auth, tx: &Transaction<'_>) -> Result<access::Grant, Problem> {
    auth.check_session(tx).await?;
    let grant = auth.account_grant(tx).await?;
    if (grant.temporary_password() && (grant.is_admin() || grant.is_student()))
        || !(grant.is_student() || (grant.can_read() && grant.can_write()))
    {
        return Err(Problem::Forbidden);
    }
    Ok(grant)
}

async fn rooms(State(app): State<App>, headers: HeaderMap) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    grant(&auth, &tx).await?;
    let rows = tx
        .query(
            "SELECT p.peer_id::text, p.peer_name, p.staff_subject::text, p.student_subject::text
             FROM public.wartaq_direct_message_peers($1) p
             JOIN LATERAL (
                 SELECT m.sequence FROM public.direct_messages m
                 WHERE m.staff_subject = p.staff_subject AND m.student_subject = p.student_subject
                 ORDER BY m.sequence DESC LIMIT 1
             ) latest ON true
             ORDER BY latest.sequence DESC",
            &[&auth.subject],
        )
        .await?;
    tx.commit().await?;
    let rooms = rows
        .into_iter()
        .map(|row| Peer::from_row(row).view())
        .collect::<Vec<_>>();
    Ok(reply(json!({ "rooms": rooms })))
}

async fn contacts(State(app): State<App>, headers: HeaderMap) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    let grant = grant(&auth, &tx).await?;
    if grant.is_student() {
        return Err(Problem::Forbidden);
    }
    let rows = tx
        .query(
            "SELECT p.peer_id::text, p.peer_name, peer.role
             FROM public.wartaq_direct_message_peers($1) p
             JOIN public.app_accounts peer ON peer.auth_user_id = p.peer_id::text
             WHERE peer.role IN ('teacher', 'student')
             ORDER BY p.peer_name, p.peer_id",
            &[&auth.subject],
        )
        .await?;
    tx.commit().await?;
    let rooms = rows
        .iter()
        .map(|row| {
            json!({
                "peerId": row.get::<_, &str>(0),
                "peerName": row.get::<_, &str>(1),
                "peerRole": row.get::<_, &str>(2),
                "canPost": true
            })
        })
        .collect::<Vec<_>>();
    Ok(reply(json!({ "rooms": rooms })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    student_id: String,
}

async fn target(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<Target>, QueryRejection>,
) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(query) = query.map_err(|_| Problem::Invalid)?;
    let student = uuid(query.student_id)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    let grant = grant(&auth, &tx).await?;
    if grant.is_student() || grant.temporary_password() {
        return Err(Problem::Forbidden);
    }
    let peer = tx
        .query_opt(
            "SELECT peer_id::text, peer_name, staff_subject::text, student_subject::text
             FROM public.wartaq_direct_message_peers($1, NULL, $2::text::uuid)",
            &[&auth.subject, &student],
        )
        .await?
        .map(Peer::from_row);
    tx.commit().await?;
    Ok(reply(json!({ "room": peer.map(|peer| peer.view()) })))
}

async fn require_peer(
    tx: &Transaction<'_>,
    auth: &Auth,
    peer_id: &str,
    can_start: bool,
) -> Result<Peer, Problem> {
    tx.query_opt(
        "SELECT p.peer_id::text, p.peer_name, p.staff_subject::text, p.student_subject::text
         FROM public.wartaq_direct_message_peers($1, $2::text::uuid) p
         WHERE $3::boolean OR EXISTS (
             SELECT 1 FROM public.direct_messages m
             WHERE m.staff_subject = p.staff_subject AND m.student_subject = p.student_subject
         )",
        &[&auth.subject, &peer_id, &can_start],
    )
    .await?
    .map(Peer::from_row)
    .ok_or(Problem::Forbidden)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoomQuery {
    peer_id: String,
}

async fn room(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<RoomQuery>, QueryRejection>,
) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(query) = query.map_err(|_| Problem::Invalid)?;
    let peer_id = uuid(query.peer_id)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    let grant = grant(&auth, &tx).await?;
    let peer = require_peer(&tx, &auth, &peer_id, !grant.is_student()).await?;
    tx.commit().await?;
    Ok(reply(json!({ "room": peer.view() })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    peer_id: String,
    before: Option<i64>,
    after: Option<i64>,
    wait: Option<u8>,
}

struct DirectPage {
    pair: Pair,
    messages: Vec<Value>,
    has_more: bool,
}

async fn read_page(
    app: &App,
    auth: &Auth,
    peer_id: &str,
    cursor: Cursor,
) -> Result<DirectPage, Problem> {
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    let grant = grant(auth, &tx).await?;
    let pair = require_peer(&tx, auth, peer_id, !grant.is_student())
        .await?
        .pair;
    let (boundary, sort, sequence) = cursor_query(cursor);
    let [first, second] = pair.subjects();
    let query = format!(
        "SELECT {MESSAGE_COLUMNS}, {CURRENT_SENDER_NAME} FROM public.direct_messages
         WHERE staff_subject = $1::text::uuid AND student_subject = $2::text::uuid
         AND {boundary} ORDER BY sequence {sort} LIMIT $4"
    );
    let rows = tx
        .query(
            &query,
            &[&first, &second, &sequence, &((PAGE_SIZE + 1) as i64)],
        )
        .await?;
    tx.commit().await?;
    let page = cursor.page(rows.iter());
    Ok(DirectPage {
        pair,
        messages: page
            .messages
            .into_iter()
            .map(|row| message(row, &auth.subject))
            .collect(),
        has_more: page.has_more,
    })
}

async fn history(
    State(mut app): State<App>,
    headers: HeaderMap,
    query: Result<Query<History>, QueryRejection>,
) -> Result<Response, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(query) = query.map_err(|_| Problem::Invalid)?;
    let peer_id = uuid(query.peer_id)?;
    let (cursor, wait) = Cursor::parse(query.before, query.after, query.wait)?;
    // Subscribe before the first read to capture a write committed just before waiting.
    let mut receiver = wait.then(|| app.hints.subscribe());
    let mut page = read_page(&app, &auth, &peer_id, cursor).await?;
    if let Some(receiver) = &mut receiver
        && page.messages.is_empty()
    {
        wait_for_room(receiver, &RoomChange::Direct(page.pair), &mut app.shutdown).await?;
        page = read_page(&app, &auth, &peer_id, cursor).await?;
    }
    Ok(reply(
        json!({ "messages": page.messages, "hasMore": page.has_more }),
    ))
}

async fn send(State(app): State<App>, request: Request) -> Result<Response, Problem> {
    let (parts, body) = request.into_parts();
    let auth = Auth::from_headers(&app, &parts.headers, true)?;
    let request: DirectSend = input(body).await?;
    let peer_id = uuid(request.peer_id)?;
    let id = uuid(request.id)?;
    let body = message_body(&request.body, false)?;
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    auth.check_session(&tx).await?;
    let mut subjects = [auth.subject.as_str(), peer_id.as_str()];
    subjects.sort_unstable();
    let key = format!("direct-message:{}:{}", subjects[0], subjects[1]);
    // Allocate sequences under a transaction lock so incremental readers see commits in order.
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&key],
    )
    .await?;
    // Roster and account edits take this lock exclusively before changing chat eligibility.
    tx.query_one(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('auth-mutations', 0))",
        &[],
    )
    .await?;
    let grant = grant(&auth, &tx).await?;
    let pair = require_peer(&tx, &auth, &peer_id, !grant.is_student())
        .await?
        .pair;
    let [first, second] = pair.subjects();
    let insert = format!(
        r#"INSERT INTO public.direct_messages (id, staff_subject, student_subject, author_subject, sender_name, body)
         VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
           COALESCE((SELECT NULLIF(name, '') FROM neon_auth."user" WHERE id = $4::text::uuid), $5), $6)
         ON CONFLICT (id) DO NOTHING RETURNING {MESSAGE_COLUMNS}, sender_name"#
    );
    let row = tx
        .query_opt(
            &insert,
            &[&id, &first, &second, &auth.subject, &grant.name(), &body],
        )
        .await?;
    let row = match row {
        Some(row) => row,
        None => {
            let retry = format!(
                "SELECT {MESSAGE_COLUMNS}, {CURRENT_SENDER_NAME} FROM public.direct_messages
                 WHERE id = $1::text::uuid
                 AND staff_subject = $2::text::uuid AND student_subject = $3::text::uuid
                 AND author_subject = $4::text::uuid AND body = $5"
            );
            tx.query_opt(&retry, &[&id, &first, &second, &auth.subject, &body])
                .await?
                .ok_or(Problem::Conflict)?
        }
    };
    tx.commit().await?;
    Ok(reply(json!({ "message": message(&row, &auth.subject) })))
}

#[cfg(test)]
#[test]
fn direct_notification_keeps_database_participant_order() {
    let staff = "f0000000-0000-4000-8000-000000000001";
    let student = "10000000-0000-4000-8000-000000000001";
    let pair = Pair::from_notification(&format!("{staff}:{student}")).unwrap();
    assert_eq!(pair.subjects(), [staff, student]);
    assert!(Pair::from_notification(&format!("{staff}:{staff}")).is_none());
}
