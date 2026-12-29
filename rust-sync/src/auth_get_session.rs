use axum::{
    Json,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use sanad_core::auth::{cookie, session};
use serde_json::{Value, json};

use crate::session_identity;

pub(crate) fn cookie_name(secure: bool, suffix: &str) -> String {
    cookie::better_auth_name(suffix, secure)
}

pub(crate) fn marker(headers: &HeaderMap, secret: &str, secure: bool) -> bool {
    cookie::verified_marker(headers, secret.as_bytes(), secure)
}

fn response(status: StatusCode, body: Value, cookies: &[String]) -> Response {
    let mut response = (status, Json(body)).into_response();
    response.headers_mut().extend(session::no_store_headers());
    for cookie in cookies {
        if let Ok(value) = HeaderValue::from_str(cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
    response
}

pub(crate) fn expired_cookies(secure: bool) -> Vec<String> {
    ["session_token", "session_data", "dont_remember"]
        .iter()
        .map(|name| {
            cookie::expired(&cookie_name(secure, name), secure)
                .expect("Better Auth cookie names are valid")
        })
        .collect()
}

pub(crate) fn unavailable() -> Response {
    response(
        StatusCode::SERVICE_UNAVAILABLE,
        json!({"code":"FAILED_TO_GET_SESSION","message":"Failed to get session"}),
        &[],
    )
}

fn renewed_cookie(token: &str, secret: &str, secure: bool) -> String {
    signed_cookie("session_token", token, secret, secure, true)
}

pub(crate) fn signed_cookie(
    suffix: &str,
    token: &str,
    secret: &str,
    secure: bool,
    remember: bool,
) -> String {
    cookie::signed(
        &cookie_name(secure, suffix),
        token,
        secret.as_bytes(),
        secure,
        remember.then_some((session::LIFETIME_MS / 1000) as u64),
    )
    .expect("signing requires a configured secret and a nonempty session value")
}

const MILLIS_PER_DAY: i64 = 86_400_000;
const RENEW_WINDOW_DAYS: i32 = (session::RENEW_WINDOW_MS / MILLIS_PER_DAY) as i32;
const LIFETIME_DAYS: i32 = (session::LIFETIME_MS / MILLIS_PER_DAY) as i32;

// Uses PostgreSQL to format timestamps as JavaScript Date.toJSON() does.
const SESSION: &str = r#"
SELECT jsonb_build_object(
  'session', jsonb_build_object('id', s.id::text, 'expiresAt', to_char(s."expiresAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'token', s.token, 'createdAt', to_char(s."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt', to_char(s."updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'ipAddress', s."ipAddress", 'userAgent', s."userAgent", 'userId', s."userId"::text),
  'user', jsonb_build_object('id', u.id::text, 'name', u.name, 'email', u.email, 'emailVerified', u."emailVerified", 'image', u.image,
    'createdAt', to_char(u."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt', to_char(u."updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),
  s."expiresAt" < statement_timestamp(), s."expiresAt" - $2::int * interval '1 day' <= statement_timestamp()
FROM neon_auth.session s JOIN neon_auth."user" u ON u.id = s."userId" WHERE s.token = $1
"#;

pub(crate) async fn get_session(
    db: &tokio_postgres::Client,
    headers: &HeaderMap,
    secret: &str,
    secure: bool,
    disable_refresh: bool,
) -> Response {
    let Some(token) = session_identity::token(headers, secret, secure) else {
        return response(StatusCode::OK, Value::Null, &[]);
    };
    match get_session_inner(db, headers, secret, secure, disable_refresh, &token).await {
        Ok(result) => result,
        Err(_) => unavailable(),
    }
}

async fn get_session_inner(
    db: &impl tokio_postgres::GenericClient,
    headers: &HeaderMap,
    secret: &str,
    secure: bool,
    disable_refresh: bool,
    token: &str,
) -> Result<Response, tokio_postgres::Error> {
    let Some(row) = db.query_opt(SESSION, &[&token, &RENEW_WINDOW_DAYS]).await? else {
        return Ok(response(
            StatusCode::OK,
            Value::Null,
            &expired_cookies(secure),
        ));
    };
    if row.get::<_, bool>(1) {
        db.execute(
            r#"DELETE FROM neon_auth.session WHERE token = $1 AND "expiresAt" < statement_timestamp()"#,
            &[&token],
        )
        .await?;
        return Ok(response(
            StatusCode::OK,
            Value::Null,
            &expired_cookies(secure),
        ));
    }
    if row.get::<_, bool>(2) && !disable_refresh && !marker(headers, secret, secure) {
        let updated = db
            .execute(
                r#"UPDATE neon_auth.session
                   SET "expiresAt" = date_trunc('milliseconds', statement_timestamp()) + $2::int * interval '1 day',
                       "updatedAt" = date_trunc('milliseconds', statement_timestamp())
                   WHERE token = $1 AND "expiresAt" >= statement_timestamp()"#,
                &[&token, &LIFETIME_DAYS],
            )
            .await?;
        if updated == 0 {
            return Ok(response(
                StatusCode::UNAUTHORIZED,
                json!({"code":"FAILED_TO_GET_SESSION","message":"Failed to get session"}),
                &expired_cookies(secure),
            ));
        }
        if let Some(row) = db.query_opt(SESSION, &[&token, &RENEW_WINDOW_DAYS]).await? {
            return Ok(response(
                StatusCode::OK,
                row.get(0),
                &[renewed_cookie(token, secret, secure)],
            ));
        }
        return Ok(response(
            StatusCode::UNAUTHORIZED,
            json!({"code":"FAILED_TO_GET_SESSION","message":"Failed to get session"}),
            &expired_cookies(secure),
        ));
    }
    Ok(response(StatusCode::OK, row.get(0), &[]))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn better_auth_cookie_attributes_and_clears_match_the_browser_contract() {
        let secret = "synthetic-secret-for-session-fixture";
        let persistent = signed_cookie("session_token", "fixture-token", secret, true, true);
        assert!(persistent.starts_with("__Secure-better-auth.session_token=fixture-token."));
        assert!(persistent.ends_with("; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax; Secure"));
        let session_only = signed_cookie("session_token", "fixture-token", secret, false, false);
        assert!(session_only.starts_with("better-auth.session_token=fixture-token."));
        assert_eq!(
            session_only.split_once(';').unwrap().1,
            " Path=/; HttpOnly; SameSite=Lax"
        );
        assert_eq!(
            expired_cookies(true),
            ["session_token", "session_data", "dont_remember"].map(|suffix| format!(
                "__Secure-better-auth.{suffix}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax; Secure"
            ))
        );
        let session_response = response(StatusCode::UNAUTHORIZED, Value::Null, &[]);
        assert_eq!(
            session_response.headers()[header::CACHE_CONTROL],
            "no-store"
        );
        assert_eq!(session_response.headers()[header::PRAGMA], "no-cache");
    }

    #[test]
    fn signed_cookie_round_trips_and_marker_is_verified() {
        let secret = "synthetic-secret-for-session-fixture";
        let cookie = renewed_cookie("fixture-token", secret, false);
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            HeaderValue::from_str(cookie.split(';').next().unwrap()).unwrap(),
        );
        assert_eq!(
            session_identity::token(&headers, secret, false).as_deref(),
            Some("fixture-token")
        );
        assert!(!marker(&headers, secret, false));
        let marker_cookie =
            renewed_cookie("true", secret, false).replace("session_token", "dont_remember");
        headers.insert(
            header::COOKIE,
            HeaderValue::from_str(marker_cookie.split(';').next().unwrap()).unwrap(),
        );
        assert!(marker(&headers, secret, false));
        assert!(!marker(&headers, "wrong", false));
    }
    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn database_renews_remembered_sessions_and_clears_expired_sessions() {
        const SECRET: &str = "synthetic-secret-for-session-fixture";
        let url = std::env::var("TEST_RAILWAY_DATABASE_URL")
            .expect("set TEST_RAILWAY_DATABASE_URL to a migrated disposable database");
        let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(connection);
        let db = client.transaction().await.unwrap();
        let token = crate::auth_sign_in::session_token().unwrap();
        let email = format!("session-test-{token}@example.test");
        db.execute(
            r#"WITH fixture_user AS (
                 INSERT INTO neon_auth."user" (id, name, email)
                 VALUES (gen_random_uuid(), 'Synthetic session test', $2)
                 RETURNING id
               )
               INSERT INTO neon_auth.session (id, "userId", token, "expiresAt")
               SELECT gen_random_uuid(), id, $1, statement_timestamp() + interval '6 days'
               FROM fixture_user"#,
            &[&token, &email],
        )
        .await
        .unwrap();

        let mut headers = HeaderMap::new();
        let marker = signed_cookie("dont_remember", "true", SECRET, true, false);
        headers.insert(
            header::COOKIE,
            HeaderValue::from_str(marker.split_once(';').unwrap().0).unwrap(),
        );
        let session_only = get_session_inner(&db, &headers, SECRET, true, false, &token)
            .await
            .unwrap();
        assert_eq!(session_only.status(), StatusCode::OK);
        assert!(session_only.headers().get(header::SET_COOKIE).is_none());
        headers.clear();
        let refresh_disabled = get_session_inner(&db, &headers, SECRET, true, true, &token)
            .await
            .unwrap();
        assert_eq!(refresh_disabled.status(), StatusCode::OK);
        assert!(refresh_disabled.headers().get(header::SET_COOKIE).is_none());

        let renewed = get_session_inner(&db, &headers, SECRET, true, false, &token)
            .await
            .unwrap();
        assert_eq!(renewed.status(), StatusCode::OK);
        assert_eq!(
            renewed.headers()[header::SET_COOKIE].to_str().unwrap(),
            renewed_cookie(&token, SECRET, true)
        );
        assert!(
            db.query_one(
                r#"SELECT "expiresAt" = "updatedAt" + interval '7 days'
                   FROM neon_auth.session WHERE token = $1"#,
                &[&token],
            )
            .await
            .unwrap()
            .get::<_, bool>(0)
        );

        db.execute(
            r#"UPDATE neon_auth.session SET "expiresAt" = statement_timestamp() - interval '1 minute'
               WHERE token = $1"#,
            &[&token],
        )
        .await
        .unwrap();
        let expired = get_session_inner(&db, &headers, SECRET, true, false, &token)
            .await
            .unwrap();
        assert_eq!(expired.status(), StatusCode::OK);
        assert_eq!(
            expired.headers().get_all(header::SET_COOKIE).iter().count(),
            3
        );
        assert!(
            db.query_opt(
                "SELECT 1 FROM neon_auth.session WHERE token = $1",
                &[&token]
            )
            .await
            .unwrap()
            .is_none()
        );
        db.rollback().await.unwrap();
    }
}
