use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Extension, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use deadpool_postgres::Pool;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    sync::watch,
    time::{Instant, sleep, timeout},
};
use tokio_postgres::{IsolationLevel, Transaction};

use super::{App, Auth, ledger, uuid};

mod managed;
mod outreach;

const BODY_LIMIT: usize = 32 * 1024;
const BODY_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/api/messages/whatsapp", post(outreach::handle))
        .merge(managed::routes())
        .layer(middleware::from_fn(private_response))
}

pub(in crate::messages) fn start_dispatch(pool: Pool, shutdown: watch::Receiver<()>) {
    managed::start_dispatch(pool, shutdown);
}

async fn private_response(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    response
}

#[derive(Debug)]
enum Problem {
    Invalid,
    Unauthorized,
    Forbidden,
    Conflict,
    TooLarge,
    RequestTimeout,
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
            Self::RequestTimeout => (StatusCode::REQUEST_TIMEOUT, "Request timed out"),
            Self::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "Messaging unavailable"),
        };
        (status, Json(json!({ "error": error }))).into_response()
    }
}

impl From<super::Problem> for Problem {
    fn from(error: super::Problem) -> Self {
        match error {
            super::Problem::Invalid => Self::Invalid,
            super::Problem::Unauthorized => Self::Unauthorized,
            super::Problem::Forbidden => Self::Forbidden,
            super::Problem::Conflict => Self::Conflict,
            super::Problem::TooLarge => Self::TooLarge,
            super::Problem::Unavailable => Self::Unavailable,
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

fn single_header(headers: &HeaderMap, name: impl header::AsHeaderName) -> Option<&HeaderValue> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?;
    values.next().is_none().then_some(value)
}

fn browser_request(app: &App, request: &Request) -> Result<Auth, Problem> {
    let headers = request.headers();
    if single_header(headers, header::ORIGIN) != Some(&app.origin)
        || (headers.contains_key("sec-fetch-site")
            && single_header(headers, "sec-fetch-site").is_none_or(|site| site != "same-origin"))
    {
        return Err(Problem::Forbidden);
    }
    if !single_header(headers, "x-user-id")
        .and_then(|value| value.to_str().ok())
        .is_some_and(ledger::valid_uuid)
    {
        return Err(Problem::Unauthorized);
    }
    let auth = Auth::from_headers(app, headers, true)?;
    if request.uri().query().is_some()
        || single_header(headers, header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_none_or(|value| value.split(';').next() != Some("application/json"))
    {
        return Err(Problem::Invalid);
    }
    Ok(auth)
}

async fn staff(tx: &Transaction<'_>, auth: &Auth) -> Result<(bool, String), Problem> {
    auth.check_session(tx).await?;
    let row = tx
        .query_opt(
            "SELECT role, teacher_id::text FROM public.wa_staff() WHERE subject = $1::text::uuid",
            &[&auth.subject],
        )
        .await?
        .ok_or(Problem::Forbidden)?;
    Ok((row.get::<_, &str>(0) == "administrator", row.get(1)))
}

async fn lock_authorization(tx: &Transaction<'_>) -> Result<(), Problem> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('auth-mutations', 0))",
        &[],
    )
    .await?;
    Ok(())
}
