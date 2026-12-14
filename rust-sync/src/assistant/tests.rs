use axum::{body::Body, http};
use serde_json::{Value, json};
use tower::ServiceExt;
use wartaq_agent::{Backend, Context, Tool};

use super::*;
use crate::{api, auth_get_session};

mod quality;
mod settings;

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
        None,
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
    request_at("/api/assistant", body, token, user)
}

fn request_at(path: &str, body: &Value, token: &str, user: &str) -> Request {
    Request::post(path)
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
    ask_for(CONVERSATION, question)
}

fn ask_for(id: &str, question: &str) -> Value {
    json!({"action":"ask","language":"en","conversationId":id,"question":question})
}

async fn history(
    route: &Router,
    body: Value,
    token: &str,
    user: &str,
    status: StatusCode,
) -> Value {
    send(
        route,
        request_at("/api/assistant/chats", &body, token, user),
        status,
    )
    .await
}

fn read_names(tools: &[Tool]) -> Vec<&str> {
    let mut names: Vec<_> = tools
        .iter()
        .filter(|tool| super::backend::method(&tool.name) == Some("GET"))
        .map(|tool| tool.name.as_str())
        .collect();
    names.sort_unstable();
    names
}

#[test]
fn inline_report_sizes_are_checked_in_utf8_bytes() {
    let slots = Arc::new(Semaphore::new(1));
    let prepare =
        |text, html| prepare_reply(&slots, Language::En, Reply::InlineReport { text, html });
    let text = "é".repeat(REPORT_SUMMARY_LIMIT / 2);
    let html = format!("<p>{}a</p>", "é".repeat((REPORT_HTML_LIMIT - 7) / 2));
    assert_eq!(text.len(), REPORT_SUMMARY_LIMIT);
    assert_eq!(html.len(), REPORT_HTML_LIMIT);
    let (output, _, pending) = prepare(text.clone(), html.clone()).unwrap();
    assert!(pending.is_none());
    assert_eq!(
        serde_json::to_value(output).unwrap(),
        json!({
            "kind": "answer", "text": text, "html": html
        })
    );
    for (summary, fragment) in [
        (format!("{text}a"), html.clone()),
        (text.clone(), format!("{html}a")),
        (text, "<p>\0</p>".into()),
    ] {
        assert!(matches!(
            prepare(summary, fragment),
            Err(StatusCode::SERVICE_UNAVAILABLE)
        ));
    }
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
    for body in [
        json!({"action":"list","messages":[]}),
        json!({"action":"delete","conversationId":CONVERSATION,"revision":0}),
        json!({"action":"rename","conversationId":CONVERSATION,"revision":1,"title":"Password: synthetic-fixture"}),
    ] {
        history(
            &route,
            body,
            "fixture",
            CONVERSATION,
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    let mut manage = request_at(
        "/api/assistant/chats",
        &json!({"action":"list"}),
        "fixture",
        CONVERSATION,
    );
    manage.headers_mut().remove(header::ORIGIN);
    send(&route, manage, StatusCode::FORBIDDEN).await;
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
            "SELECT gen_random_uuid()::text FROM generate_series(1, 10)",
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
        conversation,
        secondary_chat,
        second_student,
        inline_chat,
    ] = ids.as_slice()
    else {
        panic!("missing fixture identifiers");
    };
    let ask = |question: &str| ask_for(conversation, question);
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
    assert_eq!(
        read_names(&tools),
        [
            "find_students",
            "get_account",
            "get_attendance_summary",
            "get_course_attendance_view",
            "get_notebook",
            "get_profile",
            "get_student_details",
            "list_courses",
        ]
    );
    for name in ["get_notebook", "get_attendance_summary"] {
        let result = backend.call(name, json!({})).await.unwrap();
        let students = result["students"].as_array().unwrap();
        assert_eq!(students.len(), 1, "{name}");
        assert_eq!(students[0]["studentId"], **student);
    }
    assert!(backend.call("get_admin_board", json!({})).await.is_err());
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
    assert_eq!(
        read_names(&student_backend.catalog().await.unwrap()),
        ["get_account", "get_my_attendance", "get_profile"],
    );
    assert!(
        student_backend
            .call("get_my_attendance", json!({}))
            .await
            .is_ok()
    );
    for name in [
        "find_students",
        "get_notebook",
        "get_attendance_summary",
        "get_admin_board",
    ] {
        assert!(student_backend.call(name, json!({})).await.is_err());
    }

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
    let mut first = proposal.clone();
    first["revision"] = json!(0);
    let pending = send(&route, request(&first, teacher, teacher), StatusCode::OK).await;
    assert_eq!(pending["kind"], "approval", "{pending}");
    assert_eq!(pending["chat"]["revision"], 1);
    assert_eq!(pending["chat"]["title"], proposal["question"]);
    let id = pending["approvalId"].as_str().unwrap();
    assert_eq!(
        general_purpose::URL_SAFE_NO_PAD.decode(id).unwrap().len(),
        32
    );
    let confirm = |action: &str, conversation_id: &str, id: &str| json!({"action":action,"language":"en","conversationId":conversation_id,"approvalId":id});
    let correct = confirm("confirm", conversation, id);
    let restarted = router(
        pool.clone(),
        ORIGIN,
        Arc::from(SECRET),
        Agent::without_model(),
        None,
    );
    let open = || json!({"action":"open","conversationId":conversation});
    let list = || json!({"action":"list"});
    let opened = history(&restarted, open(), second_token, teacher, StatusCode::OK).await;
    assert_eq!(opened["chat"], pending["chat"]);
    assert_eq!(opened["messages"][0]["kind"], "question");
    assert_eq!(opened["messages"][1]["kind"], "proposal");
    assert_eq!(opened["messages"][1]["feedbackId"], pending["feedbackId"]);
    assert!(ledger::valid_uuid(pending["feedbackId"].as_str().unwrap()));
    assert!(ledger::iso_datetime(
        opened["messages"][0]["at"].as_str().unwrap()
    ));
    assert!(!opened.to_string().contains(id));
    assert!(opened["messages"][1].get("approvalId").is_none());
    assert!(opened.get("context").is_none());
    let other = history(
        &restarted,
        list(),
        student_user,
        student_user,
        StatusCode::OK,
    )
    .await;
    assert_eq!(other["chats"], json!([]));
    history(
        &restarted,
        open(),
        student_user,
        student_user,
        StatusCode::NOT_FOUND,
    )
    .await;
    send(
        &restarted,
        request(&first, student_user, student_user),
        StatusCode::NOT_FOUND,
    )
    .await;
    send(
        &restarted,
        request(&correct, teacher, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    let context_before: Value = db
        .query_one(
            "SELECT context FROM assistant_chats WHERE id = $1::text::uuid",
            &[conversation],
        )
        .await
        .unwrap()
        .get(0);
    assert!(
        context_before["turns"]
            .as_array()
            .is_some_and(|turns| !turns.is_empty())
    );
    assert!(!context_before.to_string().contains(id));
    let mut resumed_db = pool.get().await.unwrap();
    let resumed_tx = resumed_db.transaction().await.unwrap();
    let resumed_identity = BrowserSession::authenticate(&pool, second_token.clone(), teacher)
        .await
        .unwrap()
        .unwrap();
    let (_, resumed) = chats::Chat::new(&resumed_identity, conversation)
        .start(&resumed_tx, Some(1), false)
        .await
        .unwrap();
    assert_eq!(serde_json::to_value(resumed).unwrap(), context_before);
    resumed_tx.rollback().await.unwrap();
    drop(resumed_db);

    let mut private = ask("My password is synthetic-fixture");
    private["revision"] = json!(1);
    let private_answer = send(
        &restarted,
        request(&private, second_token, teacher),
        StatusCode::OK,
    )
    .await;
    assert_eq!(private_answer["kind"], "answer");
    assert!(private_answer.get("chat").is_none());
    assert!(private_answer.get("feedbackId").is_none());
    let after_private = history(&restarted, open(), teacher, teacher, StatusCode::OK).await;
    assert_eq!(after_private, opened);
    let after_context: Value = db
        .query_one(
            "SELECT context FROM assistant_chats WHERE id = $1::text::uuid",
            &[conversation],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(after_context, context_before);
    send(
        &route,
        request(&correct, teacher, teacher),
        StatusCode::CONFLICT,
    )
    .await;

    let mut private_new = ask_for(secondary_chat, "My password is synthetic-fixture");
    private_new["revision"] = json!(0);
    let reply = send(
        &restarted,
        request(&private_new, second_token, teacher),
        StatusCode::OK,
    )
    .await;
    assert!(reply.get("chat").is_none());
    history(
        &restarted,
        json!({"action":"open","conversationId":secondary_chat}),
        teacher,
        teacher,
        StatusCode::NOT_FOUND,
    )
    .await;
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
            &confirm("cancel", conversation, replacement_id),
            teacher,
            teacher,
        ),
        StatusCode::OK,
    )
    .await;
    send(
        &route,
        request(
            &confirm("confirm", conversation, replacement_id),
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
        conversation,
        approved["approvalId"].as_str().unwrap(),
    );
    let saved = send(
        &route,
        request(&confirm_once, teacher, teacher),
        StatusCode::OK,
    )
    .await;
    assert_eq!(saved["kind"], "answer");
    assert!(saved.get("feedbackId").is_none());
    assert_eq!(
        saved["chat"]["revision"].as_i64().unwrap(),
        approved["chat"]["revision"].as_i64().unwrap() + 1,
    );
    assert_eq!(event_count().await, 1, "{saved}");
    send(
        &route,
        request(&confirm_once, teacher, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(event_count().await, 1);

    let mut report_question = ask_for(
        inline_chat,
        "give me a small HTML report of attendance for Assistant Alpha on 2026-12-01",
    );
    report_question["revision"] = json!(0);
    let inline = send(
        &route,
        request(&report_question, teacher, teacher),
        StatusCode::OK,
    )
    .await;
    assert_eq!(inline["kind"], "answer");
    let html = inline["html"]
        .as_str()
        .unwrap_or_else(|| panic!("missing fallback report: {inline}"));
    assert!(
        html.contains("<table>") && html.contains("Assistant Learner"),
        "{html}"
    );
    assert!(
        html.contains("2026-12-01") && html.contains("Present"),
        "{html}"
    );
    let summary = inline["text"].as_str().unwrap();
    assert!(!summary.contains('<'));
    assert!(summary.len() <= REPORT_SUMMARY_LIMIT && html.len() <= REPORT_HTML_LIMIT);
    assert!(inline.get("approvalId").is_none());
    assert_eq!(event_count().await, 1);
    let feedback_id = inline["feedbackId"].as_str().expect("report feedback ID");
    assert!(ledger::valid_uuid(feedback_id));
    let open_inline = || json!({"action":"open","conversationId":inline_chat});
    let reopened = history(
        &restarted,
        open_inline(),
        second_token,
        teacher,
        StatusCode::OK,
    )
    .await;
    assert_eq!(reopened["chat"], inline["chat"]);
    assert_eq!(reopened["messages"][1]["kind"], "answer");
    assert_eq!(reopened["messages"][1]["text"], inline["text"]);
    assert_eq!(reopened["messages"][1]["html"], inline["html"]);
    assert_eq!(reopened["messages"][1]["feedbackId"], feedback_id);
    assert!(reopened["messages"][1].get("approvalId").is_none());
    let preview = summary.split_whitespace().collect::<Vec<_>>().join(" ");
    assert_eq!(
        reopened["chat"]["preview"],
        preview.chars().take(160).collect::<String>()
    );
    let listed = history(&restarted, list(), second_token, teacher, StatusCode::OK).await;
    assert_eq!(listed["chats"][0], reopened["chat"]);
    let (context, diagnostics): (Value, Value) = {
        let row = db
            .query_one(
                "SELECT c.context, to_jsonb(q) FROM assistant_chats c
             JOIN assistant_quality_events q ON q.chat_id = c.id WHERE c.id = $1::text::uuid",
                &[inline_chat],
            )
            .await
            .unwrap();
        (row.get(0), row.get(1))
    };
    assert!(!context.to_string().contains("<article>"));
    assert_eq!(diagnostics["provider"], "none");
    let diagnostics = diagnostics.to_string();
    assert!(!diagnostics.contains("<article>") && !diagnostics.contains("Assistant Alpha"));
    let rating = json!({"action":"rate","feedbackId":feedback_id,"rating":"up"});
    send(
        &restarted,
        request_at("/api/assistant/quality", &rating, second_token, teacher),
        StatusCode::OK,
    )
    .await;
    let rated = history(
        &restarted,
        open_inline(),
        second_token,
        teacher,
        StatusCode::OK,
    )
    .await;
    assert_eq!(rated["messages"][1]["rating"], "up");
    history(
        &restarted,
        open_inline(),
        student_user,
        student_user,
        StatusCode::NOT_FOUND,
    )
    .await;
    send(
        &restarted,
        request(&report_question, second_token, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    db.execute(
        "UPDATE app_accounts SET expires_at = now() - interval '1 minute' WHERE auth_user_id = $1",
        &[teacher],
    )
    .await
    .unwrap();
    history(
        &restarted,
        open_inline(),
        second_token,
        teacher,
        StatusCode::UNAUTHORIZED,
    )
    .await;
    db.execute(
        "UPDATE app_accounts SET expires_at = NULL WHERE auth_user_id = $1",
        &[teacher],
    )
    .await
    .unwrap();

    let question = "Mark Assistant Learner absent in Assistant Alpha on 2026-12-01";
    let Reply::Approval { draft, .. } = Agent::without_model()
        .respond(&backend, question, Language::En, &mut Context::default())
        .await
        .unwrap()
    else {
        panic!("attendance change should generate a draft");
    };
    let memory = Mutex::new(Memory::default());
    let mut staging_db = pool.get().await.unwrap();
    let staging_tx = staging_db.transaction().await.unwrap();
    let position = chats::Chat::new(&session, conversation)
        .begin_decision(&staging_tx, None)
        .await
        .unwrap();
    staging_tx.rollback().await.unwrap();
    drop(staging_db);
    {
        let turn = Turn::start(&memory, &session, conversation).unwrap();
        assert!(matches!(
            Turn::start(&memory, &session, OTHER_CONVERSATION),
            Err(StatusCode::TOO_MANY_REQUESTS)
        ));
        turn.save(Approval {
            id: "expired".into(),
            draft,
            expires: Instant::now(),
            access: session.access.clone(),
            position,
            _slot: Arc::new(Semaphore::new(1)).try_acquire_owned().unwrap(),
        })
        .unwrap();
        assert!(matches!(
            turn.consume("expired", &session.access, position),
            Err(StatusCode::CONFLICT)
        ));
    }

    db.execute(
        "INSERT INTO students (id, name, teacher_id, group_name)
         VALUES ($1::text::uuid, 'Second Assistant Learner', $2::text::uuid, 'Fixture')",
        &[second_student, teacher],
    )
    .await
    .unwrap();
    history(&restarted, open(), second_token, teacher, StatusCode::OK).await;
    let mut second_ask = ask_for(secondary_chat, "Hello");
    second_ask["revision"] = json!(0);
    let second = send(
        &restarted,
        request(&second_ask, second_token, teacher),
        StatusCode::OK,
    )
    .await;
    assert_eq!(second["chat"]["revision"], 1);
    let listed = history(&restarted, list(), second_token, teacher, StatusCode::OK).await;
    assert_eq!(listed["chats"][0]["id"], **secondary_chat);
    let pinned = history(
        &restarted,
        json!({"action":"pin","conversationId":conversation,"revision":saved["chat"]["revision"],"pinned":true}),
        second_token, teacher, StatusCode::OK,
    ).await;
    assert_eq!(pinned["chat"]["updatedAt"], saved["chat"]["updatedAt"]);
    assert_eq!(
        history(&restarted, list(), second_token, teacher, StatusCode::OK).await["chats"][0]["id"],
        **conversation
    );
    let renamed = history(
        &restarted,
        json!({"action":"rename","conversationId":secondary_chat,"revision":1,"title":" New title "}),
        second_token, teacher, StatusCode::OK,
    ).await;
    assert_eq!(renamed["chat"]["title"], "New title");
    assert_eq!(renamed["chat"]["updatedAt"], second["chat"]["updatedAt"]);
    history(
        &restarted,
        json!({"action":"archive","conversationId":secondary_chat,"revision":1,"archived":true}),
        second_token,
        teacher,
        StatusCode::CONFLICT,
    )
    .await;
    let archived = history(
        &restarted,
        json!({"action":"archive","conversationId":secondary_chat,"revision":2,"archived":true}),
        second_token,
        teacher,
        StatusCode::OK,
    )
    .await;
    assert_eq!(archived["chat"]["archived"], true);
    assert!(
        history(&restarted, list(), second_token, teacher, StatusCode::OK).await["chats"]
            .as_array()
            .unwrap()
            .iter()
            .any(|chat| chat["id"] == **secondary_chat && chat["archived"] == true)
    );
    second_ask["revision"] = json!(3);
    send(
        &restarted,
        request(&second_ask, second_token, teacher),
        StatusCode::CONFLICT,
    )
    .await;
    let restored = history(
        &restarted,
        json!({"action":"archive","conversationId":secondary_chat,"revision":3,"archived":false}),
        second_token,
        teacher,
        StatusCode::OK,
    )
    .await;
    assert_eq!(restored["chat"]["archived"], false);
    db.execute(
        "UPDATE students SET teacher_id = NULL WHERE id = $1::text::uuid",
        &[second_student],
    )
    .await
    .unwrap();
    history(&restarted, open(), second_token, teacher, StatusCode::OK).await;
    history(
        &restarted,
        json!({"action":"open","conversationId":secondary_chat}),
        second_token,
        teacher,
        StatusCode::NOT_FOUND,
    )
    .await;
    db.execute(
        "UPDATE students SET teacher_id = $2::text::uuid WHERE id = $1::text::uuid",
        &[second_student, teacher],
    )
    .await
    .unwrap();
    let wider_identity = BrowserSession::authenticate(&pool, second_token.clone(), teacher)
        .await
        .unwrap()
        .unwrap();
    let mut stale_db = pool.get().await.unwrap();
    let starting = stale_db.transaction().await.unwrap();
    let resumable = chats::Chat::new(&wider_identity, secondary_chat);
    let (stale_position, stale_context) = resumable.start(&starting, Some(4), false).await.unwrap();
    starting.commit().await.unwrap();
    let deleted = history(
        &restarted,
        json!({"action":"delete","conversationId":secondary_chat,"revision":4}),
        second_token,
        teacher,
        StatusCode::OK,
    )
    .await;
    assert_eq!(deleted, json!({"deleted":true}));
    let finishing = stale_db.transaction().await.unwrap();
    let messages = [
        chats::Message::display(chats::Kind::Question, "Hello", Language::En),
        chats::Message::display(chats::Kind::Answer, "Hi", Language::En),
    ];
    assert!(matches!(
        resumable
            .finish_ask(&finishing, stale_position, Some((messages, &stale_context)))
            .await,
        Err(StatusCode::NOT_FOUND)
    ));
    finishing.rollback().await.unwrap();
    drop(stale_db);
    for revision in [json!(0), json!(4)] {
        second_ask["revision"] = revision;
        send(
            &restarted,
            request(&second_ask, second_token, teacher),
            StatusCode::NOT_FOUND,
        )
        .await;
    }
    second_ask.as_object_mut().unwrap().remove("revision");
    send(
        &restarted,
        request(&second_ask, second_token, teacher),
        StatusCode::NOT_FOUND,
    )
    .await;
    let deleted_contents: bool = db
        .query_one(
            "SELECT access_fingerprint IS NULL AND cardinality(teacher_scope) = 0 AND
         title = '' AND preview = '' AND context IS NULL AND messages = '[]'::jsonb
         FROM assistant_chats WHERE id = $1::text::uuid",
            &[secondary_chat],
        )
        .await
        .unwrap()
        .get(0);
    assert!(deleted_contents);
    db.execute(
        "DELETE FROM students WHERE id = $1::text::uuid",
        &[second_student],
    )
    .await
    .unwrap();

    let request_change = send(
        &route,
        request(&ask(question), teacher, teacher),
        StatusCode::OK,
    )
    .await;
    let stale = confirm(
        "confirm",
        conversation,
        request_change["approvalId"].as_str().unwrap(),
    );
    db.execute(
        "UPDATE students SET teacher_id = NULL WHERE id = $1::text::uuid",
        &[student],
    )
    .await
    .unwrap();
    assert_eq!(backend.revalidate().await, Err(StatusCode::UNAUTHORIZED));
    history(
        &restarted,
        open_inline(),
        second_token,
        teacher,
        StatusCode::NOT_FOUND,
    )
    .await;
    history(
        &restarted,
        open(),
        second_token,
        teacher,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(
        history(&restarted, list(), second_token, teacher, StatusCode::OK).await["chats"],
        json!([])
    );
    let mut explicit_stale = stale.clone();
    explicit_stale["revision"] = request_change["chat"]["revision"].clone();
    send(
        &route,
        request(&explicit_stale, teacher, teacher),
        StatusCode::NOT_FOUND,
    )
    .await;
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
        &confirm("cancel", conversation, id),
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
    assert_eq!(
        read_names(&admin_tools),
        [
            "export_course_report",
            "find_students",
            "get_account",
            "get_admin_board",
            "get_attendance_summary",
            "get_course_attendance_view",
            "get_course_workflow",
            "get_notebook",
            "get_notebook_history",
            "get_profile",
            "get_student_details",
            "list_courses",
        ]
    );
    for name in ["get_notebook", "get_attendance_summary", "get_admin_board"] {
        let result = admin_backend.call(name, json!({})).await.unwrap();
        assert!(result["students"].is_array(), "{name}");
    }
    for name in [
        "disable_account",
        "grant_account",
        "invite_accounts",
        "open_password_reset",
        "reset_account_password",
        "verify_account_phone",
    ] {
        assert!(!admin_tools.iter().any(|tool| tool.name == name), "{name}");
        assert!(admin_backend.call(name, json!({})).await.is_err(), "{name}");
    }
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
    let (delivery, display, pending) = prepare_reply(
        &Arc::new(Semaphore::new(1)),
        Language::En,
        Reply::Report(workbook),
    )
    .unwrap();
    assert!(pending.is_none());
    let Output::Report { base64 } = delivery else {
        panic!("missing workbook response")
    };
    assert_eq!(base64, report["blob"]);
    let report_id: String = db
        .query_one("SELECT gen_random_uuid()::text", &[])
        .await
        .unwrap()
        .get(0);
    let mut report_db = pool.get().await.unwrap();
    let report_tx = report_db.transaction().await.unwrap();
    let report_messages = [
        chats::Message::display(
            chats::Kind::Question,
            "Export course attendance",
            Language::En,
        ),
        display,
    ];
    chats::Chat::new(&admin, &report_id)
        .finish_ask(
            &report_tx,
            None,
            Some((report_messages, &Context::default())),
        )
        .await
        .unwrap();
    report_tx.commit().await.unwrap();
    drop(report_db);
    let report_open = || json!({"action":"open","conversationId":report_id});
    let history_report = history(
        &restarted,
        report_open(),
        second_token,
        teacher,
        StatusCode::OK,
    )
    .await;
    assert_eq!(history_report["messages"][1]["kind"], "report");
    assert_eq!(history_report["messages"][1]["text"], "Workbook generated.");
    assert!(history_report["messages"][1].get("base64").is_none());
    assert!(!history_report.to_string().contains(&base64));
    db.execute(
        "UPDATE teachers SET access_mode = 'read_only' WHERE id = $1::text::uuid",
        &[teacher],
    )
    .await
    .unwrap();
    history(
        &restarted,
        report_open(),
        second_token,
        teacher,
        StatusCode::NOT_FOUND,
    )
    .await;
    db.execute(
        "UPDATE teachers SET access_mode = 'read_write' WHERE id = $1::text::uuid",
        &[teacher],
    )
    .await
    .unwrap();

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
        "DELETE FROM app_accounts WHERE auth_user_id = $1",
        &[teacher],
    )
    .await
    .unwrap();
    let kept_chats: i64 = db
        .query_one(
            "SELECT count(*) FROM assistant_chats WHERE owner_account_id = $1",
            &[teacher],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(kept_chats, 0);
    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id = $1",
        &[student_user],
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

#[tokio::test]
async fn migrated_history_survives_switching_chats_and_rate_limits_without_eviction() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (pool, route) = app(&url);
    let db = pool.get().await.unwrap();
    let ids: Vec<String> = db
        .query(
            "SELECT gen_random_uuid()::text FROM generate_series(1, 14)",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    let (user, student, first_chat) = (&ids[0], &ids[1], &ids[2]);
    db.execute(
        r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Fixture Learner', $2)"#,
        &[user, &format!("{user}@example.test")],
    ).await.unwrap();
    db.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
           VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
        &[user],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO students (id, name) VALUES ($1::text::uuid, 'Fixture Learner')",
        &[student],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO app_accounts (auth_user_id, role, student_id) VALUES ($1, 'student', $2::text::uuid)",
        &[user, student],
    ).await.unwrap();

    for id in &ids[2..11] {
        let mut question = ask_for(id, "Hello");
        question["revision"] = json!(0);
        send(&route, request(&question, user, user), StatusCode::OK).await;
    }
    let open = || json!({"action":"open","conversationId":first_chat});
    let list = || json!({"action":"list"});
    let listed = history(&route, list(), user, user, StatusCode::OK).await;
    assert_eq!(listed["chats"].as_array().unwrap().len(), 9);
    let mut revision = 1;
    let mut follow = ask_for(first_chat, "Hello");
    for requests in [7, 16, 3] {
        let resumed = if requests == 7 {
            route.clone()
        } else {
            router(
                pool.clone(),
                ORIGIN,
                Arc::from(SECRET),
                Agent::without_model(),
                None,
            )
        };
        for _ in 0..requests {
            follow["revision"] = json!(revision);
            let reply = send(&resumed, request(&follow, user, user), StatusCode::OK).await;
            revision += 1;
            assert_eq!(reply["chat"]["revision"], revision);
        }
        let persisted = history(&resumed, open(), user, user, StatusCode::OK).await;
        assert_eq!(
            persisted["messages"].as_array().unwrap().len(),
            2 * revision as usize
        );
    }
    follow["revision"] = json!(revision);
    send(
        &route,
        request(&follow, user, user),
        StatusCode::TOO_MANY_REQUESTS,
    )
    .await;
    assert_eq!(
        history(&route, open(), user, user, StatusCode::OK).await["chat"]["revision"],
        27
    );

    db.execute(
        "INSERT INTO assistant_chats
           (id, owner_user_id, owner_account_id, access_fingerprint, title, context)
         SELECT gen_random_uuid(), owner_user_id, owner_account_id, access_fingerprint, 'Fixture', context
         FROM assistant_chats CROSS JOIN generate_series(1, 118) WHERE id = $1::text::uuid",
        &[first_chat],
    ).await.unwrap();
    let resumed = router(
        pool.clone(),
        ORIGIN,
        Arc::from(SECRET),
        Agent::without_model(),
        None,
    );
    // Two replicas race to use the same last slot for different conversations.
    let another = router(
        pool.clone(),
        ORIGIN,
        Arc::from(SECRET),
        Agent::without_model(),
        None,
    );
    let (a, b) = tokio::join!(
        resumed
            .clone()
            .oneshot(request(&ask_for(&ids[12], "Hello"), user, user)),
        another.oneshot(request(&ask_for(&ids[13], "Hello"), user, user))
    );
    let mut statuses = [a.unwrap().status(), b.unwrap().status()];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::TOO_MANY_REQUESTS]);
    let mut overflow = ask_for(&ids[11], "Hello");
    overflow["revision"] = json!(0);
    send(
        &resumed,
        request(&overflow, user, user),
        StatusCode::TOO_MANY_REQUESTS,
    )
    .await;
    assert_eq!(
        history(&resumed, list(), user, user, StatusCode::OK).await["chats"]
            .as_array()
            .unwrap()
            .len(),
        128
    );

    // Put the transcript exactly at its preflight limit, then persist an ask
    // that maximizes both UTF-8 question bytes and report JSONB escaping.
    db.execute(
        "WITH message AS (SELECT jsonb_build_object(
             'kind','answer','text','','at','2026-12-01T00:00:00.000Z'
         ) AS empty)
         UPDATE assistant_chats SET messages = jsonb_build_array(jsonb_set(
             empty, '{text}', to_jsonb(repeat('x', 1048576 - $2 - octet_length(jsonb_build_array(empty)::text)))
         )) FROM message WHERE id = $1::text::uuid",
        &[first_chat, &chats::TURN_STORAGE_RESERVE],
    ).await.unwrap();
    let identity = BrowserSession::authenticate(&pool, user.clone(), user)
        .await
        .unwrap()
        .unwrap();
    let chat = chats::Chat::new(&identity, first_chat);
    {
        let mut writer = pool.get().await.unwrap();
        let tx = writer.transaction().await.unwrap();
        let (position, context) = chat.start(&tx, Some(revision), false).await.unwrap();
        let (_, report, _) = prepare_reply(
            &Arc::new(Semaphore::new(1)),
            Language::En,
            Reply::InlineReport {
                text: "\"".repeat(REPORT_SUMMARY_LIMIT),
                html: format!("<p>{}</p>", "\"".repeat(REPORT_HTML_LIMIT - 7)),
            },
        )
        .unwrap();
        let question =
            chats::Message::display(chats::Kind::Question, &"界".repeat(1000), Language::En);
        chat.finish_ask(&tx, position, Some(([question, report], &context)))
            .await
            .unwrap()
            .unwrap();
        tx.commit().await.unwrap();
    }
    revision += 1;
    follow["revision"] = json!(revision);
    send(
        &resumed,
        request(&follow, user, user),
        StatusCode::TOO_MANY_REQUESTS,
    )
    .await;
    let mut private = ask_for(first_chat, "My password is synthetic-fixture");
    private["revision"] = json!(revision);
    let private = send(&resumed, request(&private, user, user), StatusCode::OK).await;
    assert!(private.get("html").is_none());
    assert!(private.get("chat").is_none());
    let transcript_revision: i32 = db
        .query_one(
            "SELECT revision FROM assistant_chats WHERE id = $1::text::uuid",
            &[first_chat],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(transcript_revision, revision);

    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id = $1::text::uuid"#,
        &[user],
    )
    .await
    .unwrap();
    let remaining: i64 = db
        .query_one(
            "SELECT count(*) FROM assistant_chats WHERE owner_account_id = $1",
            &[user],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(remaining, 0);
    db.execute("DELETE FROM app_accounts WHERE auth_user_id = $1", &[user])
        .await
        .unwrap();
    db.execute("DELETE FROM students WHERE id = $1::text::uuid", &[student])
        .await
        .unwrap();
}
