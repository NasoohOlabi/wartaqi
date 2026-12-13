use axum::{body::Body, http};
use serde_json::{Value, json};
use tower::ServiceExt;
use wartaq_agent::Backend;

use super::*;
use crate::{api, auth_get_session};

const ORIGIN: &str = "http://assistant.test";
const HOST: &str = "assistant.test";
const SECRET: &str = "synthetic-secret-for-assistant-test-fixture";
const CONVERSATION: &str = "9a7f24ea-533d-43e9-86f0-c692483e1527";
const OTHER_CONVERSATION: &str = "9a7f24ea-533d-43e9-86f0-c692483e1528";

fn app(url: &str) -> (Pool, Router) {
    let api = api::create(url, ORIGIN, Arc::from(SECRET), None).unwrap();
    let pool = api.pool().clone();
    let route = router(
        pool.clone(),
        ORIGIN,
        Arc::from(SECRET),
        Agent::without_model(),
    );
    (pool, route)
}

fn cookie(token: &str) -> String {
    auth_get_session::signed_cookie("session_token", token, SECRET, false, false)
        .split(';')
        .next()
        .unwrap()
        .into()
}

fn request(body: &Value, token: &str, user: &str) -> Request {
    Request::post("/api/assistant")
        .header(header::HOST, HOST)
        .header(header::ORIGIN, ORIGIN)
        .header(header::CONTENT_TYPE, "application/json")
        .header("sec-fetch-site", "same-origin")
        .header("x-user-id", user)
        .header(header::COOKIE, cookie(token))
        .body(Body::from(body.to_string()))
        .unwrap()
}

async fn send(route: &Router, request: Request, status: StatusCode) -> Value {
    let response = route.clone().oneshot(request).await.unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let actual = response.status();
    let bytes = to_bytes(response.into_body(), 6 * 1024 * 1024)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(actual, status, "{body}");
    if !status.is_success() {
        assert_eq!(body, json!({"error":"Assistant request failed"}));
    }
    body
}

fn ask(question: &str) -> Value {
    json!({"action":"ask","language":"en","conversationId":CONVERSATION,"question":question})
}

#[tokio::test]
async fn rejects_cross_origin_missing_credentials_and_unexpected_arguments_before_database_lookup()
{
    let (_, route) = app("postgres://postgres@127.0.0.1:1/unreachable");
    let body = ask("Which Wartaq account am I using?");
    for (name, value) in [
        (header::ORIGIN, None),
        (header::ORIGIN, Some("http://another.example")),
        (header::HOST, Some("another.example")),
        (
            http::HeaderName::from_static("sec-fetch-site"),
            Some("cross-site"),
        ),
    ] {
        let mut req = request(&body, "fixture", CONVERSATION);
        match value {
            Some(value) => {
                req.headers_mut()
                    .insert(name, HeaderValue::from_static(value));
            }
            None => {
                req.headers_mut().remove(name);
            }
        }
        send(&route, req, StatusCode::FORBIDDEN).await;
    }
    let mut req = request(&body, "fixture", CONVERSATION);
    req.headers_mut()
        .append(header::ORIGIN, HeaderValue::from_static(ORIGIN));
    send(&route, req, StatusCode::FORBIDDEN).await;
    let mut req = request(&body, "fixture", CONVERSATION);
    req.headers_mut().remove(header::COOKIE);
    req.headers_mut().insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer fixture"),
    );
    send(&route, req, StatusCode::UNAUTHORIZED).await;
    let mut req = request(&body, "fixture", CONVERSATION);
    *req.method_mut() = Method::GET;
    send(&route, req, StatusCode::METHOD_NOT_ALLOWED).await;
    let mut req = request(&body, "fixture", CONVERSATION);
    req.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain"));
    send(&route, req, StatusCode::UNSUPPORTED_MEDIA_TYPE).await;
    let mut supplied_tool = body;
    supplied_tool["tool"] = json!("reset_account_password");
    send(
        &route,
        request(&supplied_tool, "fixture", CONVERSATION),
        StatusCode::BAD_REQUEST,
    )
    .await;
    send(
        &route,
        request(&ask(&"a".repeat(1001)), "fixture", CONVERSATION),
        StatusCode::BAD_REQUEST,
    )
    .await;
}

#[tokio::test]
async fn migrated_database_scopes_approvals_to_the_session_and_dispatches_once() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (pool, route) = app(&url);
    let db = pool.get().await.unwrap();
    let ids: Vec<String> = db
        .query(
            "SELECT gen_random_uuid()::text FROM generate_series(1, 6)",
            &[],
        )
        .await
        .unwrap()
        .into_iter()
        .map(|row| row.get(0))
        .collect();
    let [
        teacher,
        student_user,
        student,
        course,
        enrollment,
        second_token,
    ] = ids.as_slice()
    else {
        panic!("missing fixture identifiers");
    };
    for (user, name) in [
        (teacher, "Assistant Teacher"),
        (student_user, "Assistant Learner"),
    ] {
        db.execute(
            r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, $2, $3)"#,
            &[user, &name, &format!("{user}@example.test")],
        )
        .await
        .unwrap();
        db.execute(
            r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
            &[user],
        ).await.unwrap();
    }
    db.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $2, now() + interval '1 hour')"#,
        &[teacher, second_token],
    ).await.unwrap();
    db.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Assistant Teacher', 'read_write')",
        &[teacher],
    ).await.unwrap();
    db.execute(
        "INSERT INTO students (id, name, teacher_id, group_name) VALUES ($1::text::uuid, 'Assistant Learner', $2::text::uuid, 'Fixture')",
        &[student, teacher],
    ).await.unwrap();
    db.execute(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'teacher', $1::text::uuid)",
        &[teacher],
    ).await.unwrap();
    db.execute(
        "INSERT INTO app_accounts (auth_user_id, role, student_id) VALUES ($1, 'student', $2::text::uuid)",
        &[student_user, student],
    ).await.unwrap();
    db.execute(
        "INSERT INTO courses (id, name) VALUES ($1::text::uuid, 'Assistant Alpha')",
        &[course],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO course_enrollments (id, course_id, student_id) VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid)",
        &[enrollment, course, student],
    ).await.unwrap();

    let proposal = ask("Mark Assistant Learner present in Assistant Alpha on 2026-12-01");
    let wrong = send(
        &route,
        request(&proposal, teacher, student_user),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    assert!(wrong.get("approvalId").is_none());
    let session = BrowserSession::authenticate(&pool, teacher.clone(), teacher)
        .await
        .unwrap()
        .unwrap();
    let backend = super::backend::Browser::new(&pool, ORIGIN, &session, false);
    let tools = backend.catalog().await.unwrap();
    assert!(tools.iter().any(|tool| tool.name == "sync_attendance"));
    assert!(
        !tools
            .iter()
            .any(|tool| tool.name == "reset_account_password")
    );
    assert!(
        backend
            .call("reset_account_password", json!({}))
            .await
            .is_err()
    );
    assert!(
        backend
            .call(
                "update_profile",
                json!({"input":{"name":"Unexpected change"}})
            )
            .await
            .is_err()
    );
    let student_session = BrowserSession::authenticate(&pool, student_user.clone(), student_user)
        .await
        .unwrap()
        .unwrap();
    let student_backend = super::backend::Browser::new(&pool, ORIGIN, &student_session, false);
    assert!(
        student_backend
            .call("get_my_attendance", json!({}))
            .await
            .is_ok()
    );
    assert!(
        student_backend
            .call("find_students", json!({}))
            .await
            .is_err()
    );

    let mut public = request(&proposal, teacher, teacher);
    *public.uri_mut() = "/mcp".parse().unwrap();
    assert_eq!(
        mcp_http::public(&pool, ORIGIN, Some(SECRET), public)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    db.execute(
        "UPDATE app_accounts SET password_is_temporary = true WHERE auth_user_id = $1",
        &[teacher],
    )
    .await
    .unwrap();
    send(
        &route,
        request(&proposal, teacher, teacher),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    db.execute(
        "UPDATE app_accounts SET password_is_temporary = false WHERE auth_user_id = $1",
        &[teacher],
    )
    .await
    .unwrap();

    let approval = || send(&route, request(&proposal, teacher, teacher), StatusCode::OK);
    let pending = approval().await;
    assert_eq!(pending["kind"], "approval", "{pending}");
    let id = pending["approvalId"].as_str().unwrap();
    assert_eq!(
        general_purpose::URL_SAFE_NO_PAD.decode(id).unwrap().len(),
        32
    );
    let confirm = |action: &str, conversation_id: &str, id: &str| json!({"action":action,"language":"en","conversationId":conversation_id,"approvalId":id});
    let correct = confirm("confirm", CONVERSATION, id);
    send(
        &route,
        request(&correct, second_token, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    send(
        &route,
        request(&correct, student_user, student_user),
        StatusCode::CONFLICT,
    )
    .await;
    send(
        &route,
        request(
            &confirm("confirm", OTHER_CONVERSATION, id),
            teacher,
            teacher,
        ),
        StatusCode::CONFLICT,
    )
    .await;
    let event_count = || async {
        db.query_one(
            "SELECT count(*) FROM events WHERE enrollment_id = $1::text::uuid",
            &[enrollment],
        )
        .await
        .unwrap()
        .get::<_, i64>(0)
    };
    assert_eq!(event_count().await, 0);

    let replacement = approval().await;
    let replacement_id = replacement["approvalId"].as_str().unwrap();
    assert_ne!(replacement_id, id);
    send(
        &route,
        request(&correct, teacher, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    send(
        &route,
        request(
            &confirm("cancel", CONVERSATION, replacement_id),
            teacher,
            teacher,
        ),
        StatusCode::OK,
    )
    .await;
    send(
        &route,
        request(
            &confirm("confirm", CONVERSATION, replacement_id),
            teacher,
            teacher,
        ),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(event_count().await, 0);

    let approved = approval().await;
    let confirm_once = confirm(
        "confirm",
        CONVERSATION,
        approved["approvalId"].as_str().unwrap(),
    );
    let saved = send(
        &route,
        request(&confirm_once, teacher, teacher),
        StatusCode::OK,
    )
    .await;
    assert_eq!(saved["kind"], "answer");
    assert_eq!(event_count().await, 1, "{saved}");
    send(
        &route,
        request(&confirm_once, teacher, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(event_count().await, 1);

    let question = "Mark Assistant Learner absent in Assistant Alpha on 2026-12-01";
    let Reply::Approval { draft, .. } = Agent::without_model()
        .respond(&backend, question, Language::En, &mut Context::default())
        .await
        .unwrap()
    else {
        panic!("attendance change should generate a draft");
    };
    let memory = Mutex::new(Memory::default());
    {
        let turn = Turn::start(&memory, &session, CONVERSATION).unwrap();
        assert!(matches!(
            Turn::start(&memory, &session, OTHER_CONVERSATION),
            Err(StatusCode::TOO_MANY_REQUESTS)
        ));
        let context = turn.ask(&session.access).unwrap();
        turn.save(
            context,
            Some(Approval {
                id: "expired".into(),
                draft,
                expires: Instant::now(),
            }),
        )
        .unwrap();
        assert!(matches!(
            turn.consume("expired", &session.access),
            Err(StatusCode::CONFLICT)
        ));
    }
    let request_change = send(
        &route,
        request(&ask(question), teacher, teacher),
        StatusCode::OK,
    )
    .await;
    let stale = confirm(
        "confirm",
        CONVERSATION,
        request_change["approvalId"].as_str().unwrap(),
    );
    db.execute(
        "UPDATE students SET teacher_id = NULL WHERE id = $1::text::uuid",
        &[student],
    )
    .await
    .unwrap();
    assert_eq!(backend.revalidate().await, Err(StatusCode::UNAUTHORIZED));
    send(
        &route,
        request(&stale, teacher, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(event_count().await, 1);
    db.execute("DELETE FROM neon_auth.session WHERE token = $1", &[teacher])
        .await
        .unwrap();
    for body in [
        &proposal,
        &ask("Hello"),
        &stale,
        &confirm("cancel", CONVERSATION, id),
    ] {
        send(
            &route,
            request(body, teacher, teacher),
            StatusCode::UNAUTHORIZED,
        )
        .await;
    }
    assert_eq!(event_count().await, 1);

    db.execute(
        "UPDATE app_accounts SET role = 'administrator' WHERE auth_user_id = $1",
        &[teacher],
    )
    .await
    .unwrap();
    let admin = BrowserSession::authenticate(&pool, second_token.clone(), teacher)
        .await
        .unwrap()
        .unwrap();
    let admin_backend = super::backend::Browser::new(&pool, ORIGIN, &admin, true);
    let admin_tools = admin_backend.catalog().await.unwrap();
    assert!(
        admin_tools
            .iter()
            .any(|tool| tool.name == "export_course_report")
    );
    assert!(
        !admin_tools
            .iter()
            .any(|tool| tool.name == "reset_account_password")
    );
    assert!(
        admin_backend
            .call(
                "reset_account_password",
                json!({
                    "input":{"authUserId":student_user}
                })
            )
            .await
            .is_err()
    );
    let report = admin_backend
        .call(
            "export_course_report",
            json!({
                "courseId":course,"report":"attendance","format":"xlsx","language":"en"
            }),
        )
        .await
        .unwrap();
    let workbook = general_purpose::STANDARD
        .decode(report["blob"].as_str().unwrap())
        .unwrap();
    assert!(workbook.starts_with(b"PK\x03\x04"));

    // Both discovery and final revalidation must distinguish an outage from revocation.
    // The existing fixture connection remains available for cleanup.
    pool.close();
    assert!(admin_backend.catalog().await.is_err());
    assert_eq!(
        admin_backend.revalidate().await,
        Err(StatusCode::SERVICE_UNAVAILABLE)
    );

    db.execute(
        "DELETE FROM events WHERE enrollment_id = $1::text::uuid",
        &[enrollment],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM course_enrollments WHERE id = $1::text::uuid",
        &[enrollment],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM courses WHERE id = $1::text::uuid", &[course])
        .await
        .unwrap();
    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id IN ($1, $2)",
        &[teacher, student_user],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM students WHERE id = $1::text::uuid", &[student])
        .await
        .unwrap();
    db.execute("DELETE FROM teachers WHERE id = $1::text::uuid", &[teacher])
        .await
        .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id IN ($1::text::uuid, $2::text::uuid)"#,
        &[teacher, student_user],
    )
    .await
    .unwrap();
}
