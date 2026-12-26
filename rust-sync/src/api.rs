use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
    time::Duration,
};

use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
    routing::{any, get},
};
use deadpool_postgres::{Manager, Pool, QueueMode, Runtime};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::sync::OnceCell;
use tokio_postgres::NoTls;

use crate::{
    access, admin_accounts, auth_browser, auth_get_session, auth_invitation_profile, auth_profile,
    catalog, grade_sync, ledger, ledger_writes, notebook_focus, notebook_history, notebook_student,
    notebook_summary, roster_accounts, roster_admin, session_identity, staff_reads, student_writes,
    telegram_conversations, telegram_student, writes::Error,
};

const WRITE_PATHS: &[&str] = &[
    "/api/events",
    "/api/events/correct",
    "/api/attendance/sync",
    crate::attendance_enrollment::PATH,
    "/api/student/update",
    "/api/student/sync",
    "/api/admin/courses",
    "/api/admin/courses/settings",
    "/api/admin/courses/status",
    "/api/admin/students",
    "/api/admin/students/enroll",
    "/api/admin/whatsapp",
    "/api/admin/whatsapp/contact",
    "/api/admin/google-contact",
    "/api/admin/teachers/create",
    "/api/admin/teachers/phone",
    "/api/admin/enrollments",
    "/api/admin/enrollments/decision",
    "/api/admin/enrollments/handbook",
    "/api/admin/enrollments/grades",
    "/api/admin/enrollments/membership",
    "/api/admin/enrollments/save",
    "/api/admin/enrollments/assignment",
];
const REPLAY_PATH: &str = "/api/diagnostics/replay";
const RETIRED_DIAGNOSTICS_PATH: &str = "/api/diagnostics";
const JOURNEYS_PATH: &str = "/api/diagnostics/journeys";
const DIAGNOSTIC_EVENTS_PATH: &str = "/api/diagnostics/events";
const TELEGRAM_INGEST_PATH: &str = "/api/telegram/conversations";
const TELEGRAM_CONVERSATIONS_PATH: &str = "/api/diagnostics/telegram/conversations";
const TELEGRAM_TURNS_PATH: &str = "/api/diagnostics/telegram/turns";

#[derive(Eq, Hash, PartialEq)]
struct NotebookReadKey {
    subject: String,
    target: String,
    validator: String,
    gzip: bool,
}

type NotebookRead = OnceCell<Bytes>;
type NotebookReads = Mutex<HashMap<NotebookReadKey, Weak<NotebookRead>>>;

#[derive(Clone)]
pub(crate) struct Api {
    pool: Pool,
    origin: HeaderValue,
    secret: Arc<str>,
    secure: bool,
    telegram_worker_secret: Option<Arc<str>>,
    notebook_reads: Arc<NotebookReads>,
}

pub(crate) fn create(
    database_url: &str,
    origin: &str,
    secret: Arc<str>,
    telegram_worker_secret: Option<String>,
) -> Result<Api, Box<dyn std::error::Error>> {
    if secret.encode_utf16().count() < 32 {
        return Err("BETTER_AUTH_SECRET must contain at least 32 characters".into());
    }
    let mut db: tokio_postgres::Config = database_url.parse()?;
    if crate::serverless::enabled() {
        db.keepalives(false);
    }
    db.connect_timeout(Duration::from_secs(10))
        .application_name("wartaq-rust-api")
        .options("-c statement_timeout=15000");
    let pool = Pool::builder(Manager::new(db, NoTls))
        .max_size(5)
        // Prefer a warm connection so occasional reads let the others expire.
        .queue_mode(QueueMode::Lifo)
        .wait_timeout(Some(Duration::from_secs(10)))
        .runtime(Runtime::Tokio1)
        .build()?;
    Ok(Api {
        pool,
        origin: origin.parse()?,
        secret,
        secure: origin.starts_with("https://"),
        telegram_worker_secret: telegram_worker_secret.map(Into::into),
        notebook_reads: Arc::default(),
    })
}

impl Api {
    fn notebook_read(&self, key: NotebookReadKey) -> Arc<NotebookRead> {
        let mut reads = self.notebook_reads.lock().expect("notebook read registry");
        reads.retain(|_, read| read.strong_count() > 0);
        if let Some(read) = reads.get(&key).and_then(Weak::upgrade) {
            return read;
        }
        let read = Arc::new(OnceCell::new());
        reads.insert(key, Arc::downgrade(&read));
        read
    }

    pub(crate) fn pool(&self) -> &Pool {
        &self.pool
    }

    pub(crate) fn router(&self) -> Router {
        let mut router = Router::new()
            .route("/api/me", any(handle))
            .route("/api/notebook", any(handle))
            .route("/api/student/attendance", any(handle))
            .route("/api/admin", any(handle))
            .route(REPLAY_PATH, any(handle))
            .route(RETIRED_DIAGNOSTICS_PATH, any(handle))
            .route(JOURNEYS_PATH, any(handle))
            .route(DIAGNOSTIC_EVENTS_PATH, any(handle))
            .route(TELEGRAM_CONVERSATIONS_PATH, any(handle))
            .route(TELEGRAM_TURNS_PATH, any(handle))
            .route("/api/telegram/student", any(telegram_student_request))
            .route(TELEGRAM_INGEST_PATH, any(telegram_ingest))
            .route(
                "/api/telegram/assistant-settings",
                any(telegram_assistant_settings),
            )
            .route("/api/auth/get-session", get(current_session));
        for path in WRITE_PATHS.iter().chain(admin_accounts::PATHS) {
            router = router.route(path, any(handle));
        }
        router
            .with_state(self.clone())
            .merge(auth_browser::router(
                self.pool.clone(),
                self.origin.clone(),
                self.secret.clone(),
                self.secure,
            ))
            .merge(auth_profile::router(
                self.pool.clone(),
                self.origin.clone(),
                self.secret.clone(),
                self.secure,
            ))
            .merge(auth_invitation_profile::router(
                self.pool.clone(),
                self.origin.clone(),
                self.secret.clone(),
                self.secure,
            ))
    }

    pub(crate) async fn authorize_socket(&self, headers: &HeaderMap, expected: &str) -> bool {
        let Some(token) = session_identity::token(headers, &self.secret, self.secure) else {
            return false;
        };
        let Ok(mut client) = self.pool.get().await else {
            return false;
        };
        if !matches!(
            session_identity::user_id(&**client, &token).await,
            Ok(Some(user_id)) if user_id == expected
        ) {
            return false;
        }
        let Ok(tx) = client.transaction().await else {
            return false;
        };
        let Ok(Some(_grant)) = access::load(&tx, expected).await else {
            return false;
        };
        tx.commit().await.is_ok()
    }
}

async fn current_session(State(state): State<Api>, request: Request) -> Response {
    let disable_refresh =
        url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes())
            .any(|(key, value)| key == "disableRefresh" && !value.is_empty());
    match state.pool.get().await {
        Ok(client) => {
            auth_get_session::get_session(
                &client,
                request.headers(),
                &state.secret,
                state.secure,
                disable_refresh,
            )
            .await
        }
        Err(_) => auth_get_session::unavailable(),
    }
}

#[derive(Clone, Copy)]
enum Route {
    Me,
    Notebook,
    StudentAttendance,
    Admin,
    Write,
    Diagnostics,
}

async fn handle(State(state): State<Api>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path();
    let headers = &parts.headers;
    let method = &parts.method;
    let from = headers
        .get(header::ORIGIN)
        .filter(|value| !value.is_empty());
    if *method != Method::GET && *method != Method::HEAD && from != Some(&state.origin) {
        return error(StatusCode::FORBIDDEN, "Forbidden");
    }
    if from.is_some_and(|value| value != state.origin) {
        return error(StatusCode::FORBIDDEN, "Forbidden");
    }
    if matches!(path, RETIRED_DIAGNOSTICS_PATH | REPLAY_PATH) {
        let status = if *method == Method::POST {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::NOT_FOUND
        };
        let message = if path == REPLAY_PATH {
            "Session replay retired"
        } else {
            "Website diagnostics retired"
        };
        return error(status, message);
    }
    if matches!(path, JOURNEYS_PATH | DIAGNOSTIC_EVENTS_PATH) {
        return error(StatusCode::NOT_FOUND, "Not found");
    }
    if matches!(path, TELEGRAM_CONVERSATIONS_PATH | TELEGRAM_TURNS_PATH) {
        return match authorized(&state, &parts, Route::Diagnostics, body).await {
            Ok(response) => response,
            Err(Error::Forbidden) => write_error(Error::Forbidden),
            Err(Error::Invalid | Error::TooLarge) => write_error(Error::Invalid),
            Err(_) => error(StatusCode::SERVICE_UNAVAILABLE, "Diagnostics unavailable"),
        };
    }
    let mut response = if *method == Method::OPTIONS {
        (
            StatusCode::NO_CONTENT,
            [
                (header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, OPTIONS"),
                (
                    header::ACCESS_CONTROL_ALLOW_HEADERS,
                    "Authorization, Content-Type",
                ),
                (header::CACHE_CONTROL, "no-store"),
            ],
        )
            .into_response()
    } else {
        let route = match path {
            "/api/me" => Route::Me,
            "/api/notebook" => Route::Notebook,
            "/api/student/attendance" => Route::StudentAttendance,
            "/api/admin" => Route::Admin,
            path if WRITE_PATHS.contains(&path) || admin_accounts::PATHS.contains(&path) => {
                Route::Write
            }
            _ => return error(StatusCode::NOT_FOUND, "Not found"),
        };
        let required = if matches!(route, Route::Write) {
            Method::POST
        } else {
            Method::GET
        };
        if *method != required {
            error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed")
        } else {
            match authorized(&state, &parts, route, body).await {
                Ok(response) => response,
                Err(problem) => write_error(problem),
            }
        }
    };
    if from.is_some() {
        response
            .headers_mut()
            .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, state.origin);
        response
            .headers_mut()
            .append(header::VARY, HeaderValue::from_static("Origin"));
    }
    response
}

async fn telegram_ingest(State(state): State<Api>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    if let Err(status) = telegram_conversations::check_ingest(
        &parts.method,
        &parts.headers,
        state.telegram_worker_secret.as_deref(),
    ) {
        let message = match status {
            StatusCode::UNAUTHORIZED => "Unauthorized",
            StatusCode::METHOD_NOT_ALLOWED => "Method not allowed",
            _ => "Invalid request",
        };
        return error(status, message);
    }
    let Ok(bytes) = bounded_body(body, 65_536).await else {
        return error(StatusCode::BAD_REQUEST, "Invalid request");
    };
    if let Ok(client) = state.pool.get().await
        && let Ok(response) = telegram_conversations::ingest(&**client, &bytes).await
    {
        return response;
    }
    error(StatusCode::SERVICE_UNAVAILABLE, "Unavailable")
}

async fn telegram_student_request(State(state): State<Api>, request: Request) -> Response {
    telegram_student::handle(
        &state.pool,
        request,
        state.telegram_worker_secret.as_deref(),
    )
    .await
}

async fn telegram_assistant_settings(State(state): State<Api>, request: Request) -> Response {
    crate::assistant::telegram_settings(
        &state.pool,
        state.telegram_worker_secret.as_deref(),
        request,
    )
    .await
}

pub(crate) fn error(status: StatusCode, message: &str) -> Response {
    json_reply(status, json!({ "error": message }))
}

pub(crate) fn json_reply(status: StatusCode, value: Value) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json;charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Json(value),
    )
        .into_response()
}

fn write_error(problem: Error) -> Response {
    let (status, message) = match problem {
        Error::Invalid => (StatusCode::BAD_REQUEST, "Invalid request"),
        Error::Forbidden => (StatusCode::FORBIDDEN, "Forbidden"),
        Error::Conflict => (StatusCode::CONFLICT, "Conflict"),
        Error::StudentIdentity(conflict) => (StatusCode::CONFLICT, conflict.code()),
        Error::NotFound => (StatusCode::NOT_FOUND, "Server error"),
        Error::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "Request too large"),
        Error::Other(problem) if problem.is::<ledger::InvalidData>() => {
            (StatusCode::BAD_REQUEST, "Invalid request")
        }
        Error::Other(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Server error"),
    };
    error(status, message)
}

pub(crate) async fn bounded_body(body: Body, limit: usize) -> Result<Vec<u8>, Error> {
    let mut chunks = body.into_data_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|error| Error::Other(error.into()))?;
        if chunk.len() > limit - bytes.len() {
            return Err(Error::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn read_body(body: Body) -> Result<Value, Error> {
    let bytes = bounded_body(body, 2 * 1024 * 1024).await?;
    serde_json::from_str(&String::from_utf8_lossy(&bytes)).map_err(|_| Error::Invalid)
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    let mut gzip = None;
    let mut wildcard = None;
    for value in headers.get_all(header::ACCEPT_ENCODING) {
        let Ok(value) = value.to_str() else { continue };
        for item in value.split(',') {
            let mut parts = item.trim().split(';');
            let encoding = parts.next().unwrap_or("").trim();
            let mut quality = 1.0_f32;
            for parameter in parts {
                let Some((name, value)) = parameter.trim().split_once('=') else {
                    quality = 0.0;
                    break;
                };
                if !name.trim().eq_ignore_ascii_case("q") {
                    quality = 0.0;
                    break;
                }
                quality = value
                    .trim()
                    .parse::<f32>()
                    .ok()
                    .filter(|v| (0.0..=1.0).contains(v))
                    .unwrap_or(0.0);
            }
            if encoding.eq_ignore_ascii_case("gzip") {
                gzip = Some(quality);
            } else if encoding == "*" {
                wildcard = Some(quality);
            }
        }
    }
    gzip.or(wildcard).unwrap_or(0.0) > 0.0
}

async fn notebook_slice(
    tx: &tokio_postgres::Transaction<'_>,
    grant: &access::Grant,
    query: &str,
) -> Result<Option<staff_reads::NotebookSlice>, Error> {
    use staff_reads::NotebookFocus;
    let mut view = None;
    let mut date = None;
    let mut course = None;
    let mut student = None;
    let mut before = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match name.as_ref() {
            "focusView" if view.is_none() => view = Some(value),
            "focusDate" if date.is_none() && ledger::date(&value) => date = Some(value),
            "focusCourse" if course.is_none() && ledger::valid_uuid(&value) => course = Some(value),
            "focusStudent" if student.is_none() && ledger::valid_uuid(&value) => {
                student = Some(value)
            }
            "focusBefore" if before.is_none() => {
                before = Some(
                    value
                        .parse::<i64>()
                        .ok()
                        .filter(|cursor| *cursor > 0)
                        .ok_or(Error::Invalid)?,
                )
            }
            "focusView" | "focusDate" | "focusCourse" | "focusStudent" | "focusBefore" => {
                return Err(Error::Invalid);
            }
            _ => {}
        }
    }
    let Some(view) = view else {
        return if date.is_none() && course.is_none() && student.is_none() && before.is_none() {
            Ok(None)
        } else {
            Err(Error::Invalid)
        };
    };
    enum Scope<'a> {
        Session(&'a str, Option<&'a str>),
        Summary(Option<&'a str>, bool),
        Student(&'a str),
        Catalog,
        History(Option<&'a str>, Option<&'a str>, Option<i64>),
    }
    let scope = match (
        view.as_ref(),
        date.as_deref(),
        course.as_deref(),
        student.as_deref(),
        before,
    ) {
        ("session", Some(date), course, None, None) => Scope::Session(date, course),
        ("summary", None, course, None, None) => Scope::Summary(course, false),
        ("register", None, None, None, None) => Scope::Summary(None, true),
        ("student", None, None, Some(student), None) => Scope::Student(student),
        ("catalog", None, None, None, None) => Scope::Catalog,
        ("history", None, course, student, before) => Scope::History(course, student, before),
        _ => return Err(Error::Invalid),
    };
    if !grant.is_admin()
        || !tx
            .query_one(
                "SELECT EXISTS (SELECT 1 FROM events OFFSET 8000 LIMIT 1)",
                &[],
            )
            .await?
            .get::<_, bool>(0)
    {
        return Ok(None);
    }
    let (events, focus) = match scope {
        Scope::Session(date, course) => {
            let focused = notebook_focus::events(tx, grant, date, course)
                .await
                .map_err(Error::Other)?;
            (
                focused.events,
                NotebookFocus::Session {
                    recorded_enrollment_ids: focused.recorded_enrollment_ids,
                },
            )
        }
        Scope::Summary(course, all_courses) => {
            let summary = notebook_summary::summary(tx, grant, course, all_courses)
                .await
                .map_err(Error::Other)?;
            let focus = if all_courses {
                NotebookFocus::Register { summary }
            } else {
                NotebookFocus::Summary { summary }
            };
            (Vec::new(), focus)
        }
        Scope::Student(student) => {
            let events = notebook_student::events(tx, grant, student)
                .await
                .map_err(Error::Other)?;
            let session_dates = notebook_student::peer_session_dates(tx, student).await?;
            (events, NotebookFocus::Student { session_dates })
        }
        Scope::Catalog => (Vec::new(), NotebookFocus::Catalog),
        Scope::History(course, student, before) => {
            let page = notebook_history::history(tx, grant, course, student, before)
                .await
                .map_err(Error::Other)?;
            (
                page.events,
                NotebookFocus::History {
                    reversed_ids: page.reversed_ids,
                    next_before: page.next_before,
                },
            )
        }
    };
    Ok(Some(staff_reads::NotebookSlice { events, focus }))
}

async fn authorized(
    state: &Api,
    parts: &Parts,
    route: Route,
    body: Body,
) -> Result<Response, Error> {
    let headers = &parts.headers;
    let path = parts.uri.path();
    let unauthorized = || {
        let message = if matches!(route, Route::Diagnostics) {
            "Forbidden"
        } else {
            "Unauthorized"
        };
        error(StatusCode::UNAUTHORIZED, message)
    };
    let Some(expected) = headers
        .get("x-user-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
    else {
        return Ok(error(StatusCode::UNAUTHORIZED, "Unauthorized"));
    };
    let Some(token) = session_identity::token(headers, &state.secret, state.secure) else {
        return Ok(unauthorized());
    };
    // Keep an incomplete upload out of the database pool. Check the session and grant
    // before returning any body error, as with a complete upload.
    let input = if matches!(route, Route::Write) {
        read_body(body).await
    } else {
        Ok(Value::Null)
    };
    let Ok(mut client) = state.pool.get().await else {
        return Ok(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Session unavailable",
        ));
    };
    let subject = match session_identity::user_id(&**client, &token).await {
        Ok(Some(user_id)) if user_id == expected => user_id,
        Ok(_) => return Ok(unauthorized()),
        Err(_) => {
            return Ok(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Session unavailable",
            ));
        }
    };
    let conditional_read = matches!(
        route,
        Route::Me | Route::Notebook | Route::Admin | Route::StudentAttendance
    );
    let tx = if conditional_read {
        client
            .build_transaction()
            .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
            .read_only(true)
            .start()
            .await?
    } else {
        client.transaction().await?
    };
    let roster_write = matches!(
        path,
        "/api/admin/students"
            | "/api/admin/students/enroll"
            | "/api/admin/whatsapp/contact"
            | "/api/admin/teachers/create"
            | "/api/admin/teachers/phone"
    );
    if admin_accounts::PATHS.contains(&path) {
        admin_accounts::lock_auth(&tx, path).await?;
    } else if roster_write {
        tx.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))",
            &[],
        )
        .await?;
    }
    if (admin_accounts::PATHS.contains(&path) || roster_write)
        && session_identity::user_id(&*tx, &token).await?.as_deref() != Some(&subject)
    {
        return Ok(error(StatusCode::UNAUTHORIZED, "Unauthorized"));
    }
    let edit = if headers.contains_key("x-edit-time") || headers.contains_key("x-edit-id") {
        let field = |name| {
            headers
                .get(name)
                .and_then(|h| h.to_str().ok())
                .ok_or(Error::Invalid)
        };
        let time = field("x-edit-time")?;
        let id = field("x-edit-id")?;
        if !ledger::iso_datetime(time) || !ledger::valid_uuid(id) {
            return Err(Error::Invalid);
        }
        if tx
            .query_one(
                "SELECT $1::text::timestamptz > clock_timestamp() + interval '5 minutes'",
                &[&time],
            )
            .await?
            .get::<_, bool>(0)
        {
            return Err(Error::Conflict);
        }
        tx.query_one("SELECT set_config('wartaq.edit_time', $1, true), set_config('wartaq.edit_id', $2, true)", &[&time, &id]).await?;
        Some((time, id))
    } else {
        None
    };
    let Some(grant) = access::load_with_lock(&tx, &subject, !conditional_read).await? else {
        return Ok(error(StatusCode::FORBIDDEN, "Forbidden"));
    };
    let allowed = match route {
        Route::Notebook => !grant.is_student() && grant.can_read(),
        Route::Admin => grant.is_admin() && grant.can_read() && grant.can_write(),
        Route::StudentAttendance => grant.student_name_and_group().is_some(),
        _ => false,
    };
    let target = parts
        .uri
        .path_and_query()
        .map_or(path, |target| target.as_str());
    let validator = if conditional_read && allowed {
        // The database-wide snapshot covers classmates' marks and enrollment changes.
        // Admin's teacher-active projection also changes when a grant expires without a write.
        let row = tx.query_one("SELECT md5('wartaq-private-read-v4:' || $1 || ':' || $2 || ':' || pg_postmaster_start_time()::text || ':' || pg_current_snapshot()::text || ':' || CASE WHEN $3 = '/api/admin' THEN COALESCE((SELECT string_agg(t.id::text || ':' || COALESCE((t.active AND a.role='teacher' AND a.active AND (t.expires_at IS NULL OR t.expires_at>now()) AND (a.expires_at IS NULL OR a.expires_at>now())),false)::text, ',' ORDER BY t.id) FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id=t.id), '') ELSE '' END)", &[&subject, &target, &path]).await?;
        let tag = format!("W/\"{}\"", row.get::<_, String>(0));
        if headers
            .get(header::IF_NONE_MATCH)
            .and_then(|v| v.to_str().ok())
            == Some(tag.as_str())
        {
            tx.commit().await?;
            return Ok((
                StatusCode::NOT_MODIFIED,
                [
                    (header::CACHE_CONTROL, "private, no-store"),
                    (header::ETAG, tag.as_str()),
                    (header::VARY, "accept-encoding"),
                ],
            )
                .into_response());
        }
        Some(tag)
    } else {
        None
    };
    let response: Value = match route {
        Route::Me => grant.browser_me(),
        Route::Diagnostics => {
            if !grant.is_admin() {
                return Err(Error::Forbidden);
            }
            tx.commit().await?;
            return Ok(telegram_conversations::read(&**client, &parts.method, &parts.uri).await?);
        }
        Route::Notebook if !grant.is_student() && grant.can_read() => {
            let gzip = accepts_gzip(headers);
            let encode = || async {
                let slice = notebook_slice(&tx, &grant, parts.uri.query().unwrap_or("")).await?;
                staff_reads::notebook(&tx, &grant, gzip, slice)
                    .await
                    .map(Bytes::from)
                    .map_err(Error::Other)
            };
            // Only overlapping requests with the same authorized snapshot and representation share work.
            let bytes = if let Some(tag) = &validator {
                let read = state.notebook_read(NotebookReadKey {
                    subject: subject.clone(),
                    target: target.into(),
                    validator: tag.clone(),
                    gzip,
                });
                read.get_or_try_init(encode).await?.clone()
            } else {
                encode().await?
            };
            tx.commit().await?;
            let mut response = Response::new(Body::from(bytes));
            let headers = response.headers_mut();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json;charset=utf-8"),
            );
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
            headers.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
            if gzip {
                headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
            }
            if let Some(tag) = validator {
                headers.insert(
                    header::ETAG,
                    HeaderValue::from_str(&tag).map_err(|error| Error::Other(error.into()))?,
                );
            }
            return Ok(response);
        }
        Route::Admin if grant.is_admin() && grant.can_read() && grant.can_write() => {
            staff_reads::admin_board(&tx).await.map_err(Error::Other)?
        }
        Route::StudentAttendance => {
            let Some((name, group)) = grant.student_name_and_group() else {
                return Err(Error::Forbidden);
            };
            ledger::student_attendance(&tx, grant.id(), name, group)
                .await
                .map_err(Error::Other)?
        }
        Route::Write if path.starts_with("/api/admin/") => {
            if !grant.is_admin() || !grant.can_read() || !grant.can_write() {
                return Err(Error::Forbidden);
            }
            let input = input?;
            if matches!(
                path,
                "/api/admin/whatsapp" | "/api/admin/whatsapp/contact" | "/api/admin/google-contact"
            ) {
                if grant.requires_setup() || grant.temporary_password() {
                    return Err(Error::Forbidden);
                }
                if parts.uri.query().is_some() {
                    return Err(Error::Invalid);
                }
            }
            if path == "/api/admin/google-contact" {
                let (contact, name) = crate::google_contacts::prepare(&tx, input).await?;
                tx.commit().await?;
                drop(client);
                let result = crate::google_contacts::create(contact, name)
                    .await
                    .unwrap_or_else(|| json!({"saved":false}));
                return Ok(json_reply(StatusCode::OK, result));
            } else if path == "/api/admin/whatsapp/contact" {
                crate::whatsapp_contact::assign(&tx, input).await?
            } else if path == "/api/admin/whatsapp" {
                crate::whatsapp::apply(&tx, &subject, input).await?
            } else if path == crate::attendance_enrollment::PATH {
                crate::attendance_enrollment::save(&tx, &grant, input).await?
            } else if admin_accounts::PATHS.contains(&path) {
                admin_accounts::apply(
                    &tx,
                    path,
                    &subject,
                    input,
                    admin_accounts::InvitationDelivery::Browser(&state.secret),
                )
                .await?
            } else if matches!(path, "/api/admin/students" | "/api/admin/students/enroll") {
                roster_admin::apply(&tx, path, input).await?
            } else if matches!(
                path,
                "/api/admin/teachers/create" | "/api/admin/teachers/phone"
            ) {
                roster_accounts::apply_teacher(&tx, path, input).await?
            } else if path == "/api/admin/enrollments/grades" {
                if let Some(response) = grade_sync::apply(&tx, &subject, &grant, &input).await? {
                    response
                } else {
                    catalog::save(&tx, path, &subject, input, edit).await?
                }
            } else {
                catalog::save(&tx, path, &subject, input, edit).await?
            }
        }
        Route::Write
            if !grant.is_student()
                && grant.can_write()
                && (!matches!(path, "/api/attendance/sync" | "/api/student/sync")
                    || grant.can_read()) =>
        {
            let input = input?;
            match path {
                "/api/events/correct" => ledger_writes::correct(&tx, &grant, input).await?,
                "/api/student/update" => {
                    student_writes::apply(&tx, path, &subject, &grant, input).await?
                }
                "/api/student/sync" => {
                    let result = match input["operation"]["kind"].as_str() {
                        Some("note") => {
                            student_writes::sync_note(&tx, &subject, &grant, &input).await?
                        }
                        Some("contact") => {
                            student_writes::sync_contact(&tx, &subject, &grant, &input).await?
                        }
                        Some("profile-v1") => {
                            student_writes::sync_profile(&tx, &subject, &grant, &input).await?
                        }
                        _ => return Err(Error::Invalid),
                    };
                    result.ok_or(Error::Invalid)?
                }
                _ => ledger_writes::apply(&tx, path, &subject, &grant, input).await?,
            }
        }
        _ => return Err(Error::Forbidden),
    };
    tx.commit().await?;
    let mut response = json_reply(StatusCode::OK, response);
    if let Some(tag) = validator {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        response
            .headers_mut()
            .insert(header::VARY, HeaderValue::from_static("accept-encoding"));
        response.headers_mut().insert(
            header::ETAG,
            HeaderValue::from_str(&tag).map_err(|error| Error::Other(error.into()))?,
        );
    }
    Ok(response)
}

#[cfg(test)]
mod snapshot_encoding_tests {
    use super::*;

    #[test]
    fn gzip_negotiation_respects_explicit_refusal_and_wildcard() {
        let mut headers = HeaderMap::new();
        assert!(!accepts_gzip(&headers));
        headers.insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("br, gzip;q=0.5"),
        );
        assert!(accepts_gzip(&headers));
        headers.insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("*;q=1, gzip;q=0"),
        );
        assert!(!accepts_gzip(&headers));
        headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("*;q=0.5"));
        assert!(accepts_gzip(&headers));
    }
}

#[cfg(test)]
mod write_body_tests {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use ring::hmac;
    use std::convert::Infallible;
    use tokio::{sync::oneshot, time::timeout};
    use tower::ServiceExt;

    #[tokio::test]
    async fn paused_upload_does_not_hold_database_connection_or_grant() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let origin = "http://wartaq.test";
        let secret = "synthetic-secret-for-upload-fixture";
        let state = create(&url, origin, Arc::from(secret), None).unwrap();
        let db = state.pool.get().await.unwrap();
        let fixture = db
            .query_one(
                "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
                &[],
            )
            .await
            .unwrap();
        let admin: String = fixture.get(0);
        let slow_id: String = fixture.get(1);
        let fast_id: String = fixture.get(2);
        db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Fixture admin', $2)"#, &[&admin, &format!("{admin}@example.test")]).await.unwrap();
        db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#, &[&admin]).await.unwrap();
        db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Fixture admin', 'read_write')", &[&admin]).await.unwrap();
        db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'administrator', $1::text::uuid)", &[&admin]).await.unwrap();
        drop(db);

        let signature = STANDARD.encode(hmac::sign(
            &hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()),
            admin.as_bytes(),
        ));
        let cookie = format!("better-auth.session_token={admin}.{signature}");
        let post = |user: &str, body: Body| {
            Request::builder()
                .method(Method::POST)
                .uri("/api/admin/courses")
                .header(header::ORIGIN, origin)
                .header(header::COOKIE, &cookie)
                .header("x-user-id", user)
                .body(body)
                .unwrap()
        };
        let app = state.router();
        let slow_payload = json!({"id":slow_id,"name":"Slow fixture course"}).to_string();
        let (upload_started, started) = oneshot::channel();
        let (release_upload, release) = oneshot::channel();
        let body = Body::from_stream(futures_util::stream::once(async move {
            upload_started.send(()).unwrap();
            release.await.unwrap();
            Ok::<_, Infallible>(Bytes::from(slow_payload))
        }));
        let slow_write = tokio::spawn(app.clone().oneshot(post(&admin, body)));
        let wait = Duration::from_secs(5);
        timeout(wait, started).await.unwrap().unwrap();
        let pool = state.pool.status();
        assert_eq!(pool.size, pool.available);
        let fast_payload = json!({"id":fast_id,"name":"Fast fixture course"}).to_string();
        let fast = timeout(
            wait,
            app.clone().oneshot(post(&admin, Body::from(fast_payload))),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(fast.status(), StatusCode::OK);
        release_upload.send(()).unwrap();
        assert_eq!(
            timeout(wait, slow_write)
                .await
                .unwrap()
                .unwrap()
                .unwrap()
                .status(),
            StatusCode::OK,
        );

        for (user, body, status) in [
            ("mismatched-user", Body::from("["), StatusCode::UNAUTHORIZED),
            (admin.as_str(), Body::from("["), StatusCode::BAD_REQUEST),
            (
                admin.as_str(),
                Body::from(vec![b' '; 2 * 1024 * 1024 + 1]),
                StatusCode::PAYLOAD_TOO_LARGE,
            ),
        ] {
            assert_eq!(
                app.clone()
                    .oneshot(post(user, body))
                    .await
                    .unwrap()
                    .status(),
                status
            );
        }
        let db = state.pool.get().await.unwrap();
        db.execute(
            "UPDATE app_accounts SET active = false WHERE auth_user_id = $1",
            &[&admin],
        )
        .await
        .unwrap();
        assert_eq!(
            app.oneshot(post(&admin, Body::from("[")))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            db.execute(
                "DELETE FROM courses WHERE id::text = ANY($1)",
                &[&vec![slow_id, fast_id]]
            )
            .await
            .unwrap(),
            2
        );
        db.execute(
            "DELETE FROM app_accounts WHERE auth_user_id = $1",
            &[&admin],
        )
        .await
        .unwrap();
        db.execute("DELETE FROM teachers WHERE id = $1::text::uuid", &[&admin])
            .await
            .unwrap();
        db.execute(
            r#"DELETE FROM neon_auth."user" WHERE id = $1::text::uuid"#,
            &[&admin],
        )
        .await
        .unwrap();
    }
}
