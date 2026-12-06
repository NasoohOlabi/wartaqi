use std::sync::Arc;

use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::*;
use crate::{api, auth_get_session};

async fn body(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn sign_in_link_creates_a_browser_session_once_and_allows_optional_password() {
    const ORIGIN: &str = "https://wartaq.test";
    const SECRET: &str = "synthetic-secret-for-magic-link-fixture";
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let api = api::create(&url, ORIGIN, Arc::from(SECRET), None).unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let fixture = tx
        .query_one(
            r#"SELECT gen_random_uuid()::text, gen_random_uuid()::text,
               '+199' || substring(translate(gen_random_uuid()::text, '-abcdef', '0123456') from 1 for 9)"#,
            &[],
        )
        .await
        .unwrap();
    let admin: &str = fixture.get(0);
    let recipient: &str = fixture.get(1);
    let phone: &str = fixture.get(2);
    tx.batch_execute("SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))")
        .await
        .unwrap();
    tx.execute(
        r#"INSERT INTO neon_auth."user" (id, name, email)
           VALUES ($1::text::uuid, 'Fixture admin', $1 || '@example.test'),
                  ($2::text::uuid, 'Fixture student', $2 || '@example.test')"#,
        &[&admin, &recipient],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode)
         VALUES ($1::text::uuid, $1, 'Fixture admin', 'read_write')",
        &[&admin],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO students (id, name) VALUES ($1::text::uuid, 'Fixture student')",
        &[&recipient],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id, student_id, verified_phone)
         VALUES ($1, 'administrator', $1::text::uuid, NULL, NULL),
                ($2, 'student', NULL, $2::text::uuid, $3)",
        &[&admin, &recipient, &phone],
    )
    .await
    .unwrap();
    tx.execute(
        r#"INSERT INTO neon_auth.account ("accountId", "providerId", "userId")
           VALUES ($1, 'credential', $1::text::uuid)"#,
        &[&recipient],
    )
    .await
    .unwrap();
    tx.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
           VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
        &[&admin],
    )
    .await
    .unwrap();
    let superseded = issue(&tx, recipient).await.unwrap();
    tx.commit().await.unwrap();

    let app = api.router();
    let admin_cookie = auth_get_session::signed_cookie("session_token", admin, SECRET, true, true);
    let admin_cookie = admin_cookie.split(';').next().unwrap();
    let post = |path: &str, origin: &str, identity: Option<(&str, &str)>, payload: Value| {
        let mut builder = Request::post(path)
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json");
        if let Some((user, cookie)) = identity {
            builder = builder
                .header("x-user-id", user)
                .header(header::COOKIE, cookie);
        }
        app.clone()
            .oneshot(builder.body(Body::from(payload.to_string())).unwrap())
    };
    let sign_in = "/api/auth/sign-in/invitation";
    let create = "/api/admin/accounts/create-sign-in-link";
    let set = "/api/auth/set-password";
    let response = post(
        create,
        ORIGIN,
        Some((admin, admin_cookie)),
        json!({"authUserId":recipient}),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let invite = body(response).await;
    let code = invite["code"].as_str().unwrap();
    assert!(valid(code));
    assert_ne!(code, superseded);
    let stored = db
        .query_one(
            r#"SELECT identifier, value FROM neon_auth.verification
               WHERE identifier = $1 AND "expiresAt" > statement_timestamp() + interval '6 days'"#,
            &[&identifier(code)],
        )
        .await
        .unwrap();
    assert_ne!(stored.get::<_, &str>(0), code);
    assert!(!stored.get::<_, &str>(1).contains(code));
    assert_eq!(
        post(sign_in, ORIGIN, None, json!({"code":superseded}))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        post(sign_in, "https://foreign.test", None, json!({"code":code}))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    let (a, b) = tokio::join!(
        post(sign_in, ORIGIN, None, json!({"code":code})),
        post(sign_in, ORIGIN, None, json!({"code":code}))
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    let (accepted, consumed) = if a.status().is_success() {
        (a, b)
    } else {
        (b, a)
    };
    assert_eq!(accepted.status(), StatusCode::OK);
    assert_eq!(consumed.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(accepted.headers()[header::CACHE_CONTROL], "no-store");
    let cookie = accepted.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.contains("HttpOnly") && cookie.contains("Secure"));
    let cookie = cookie.split(';').next().unwrap().to_owned();
    let signed_in = body(accepted).await;
    assert_eq!(signed_in["user"]["id"], recipient);
    assert!(signed_in.get("token").is_none());
    assert_eq!(
        post(
            create,
            ORIGIN,
            Some((recipient, &cookie)),
            json!({"authUserId":admin})
        )
        .await
        .unwrap()
        .status(),
        StatusCode::FORBIDDEN
    );
    let password = "Synthetic-first-password";
    assert_eq!(
        post(
            set,
            ORIGIN,
            Some((admin, &cookie)),
            json!({"newPassword":password})
        )
        .await
        .unwrap()
        .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        post(
            set,
            ORIGIN,
            Some((recipient, &cookie)),
            json!({"newPassword":password})
        )
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );
    assert_eq!(
        post(
            set,
            ORIGIN,
            Some((recipient, &cookie)),
            json!({"newPassword":"Synthetic-replacement"})
        )
        .await
        .unwrap()
        .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        post(
            "/api/auth/sign-in/phone",
            ORIGIN,
            None,
            json!({"phone":phone,"password":password})
        )
        .await
        .unwrap()
        .status(),
        StatusCode::OK
    );
    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id IN ($1, $2)",
        &[&admin, &recipient],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM students WHERE id = $1::text::uuid",
        &[&recipient],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM teachers WHERE id = $1::text::uuid", &[&admin])
        .await
        .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id IN ($1::text::uuid, $2::text::uuid)"#,
        &[&admin, &recipient],
    )
    .await
    .unwrap();
}
