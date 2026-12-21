use axum::{
    Json,
    extract::Path,
    routing::{get, post},
};
use serde_json::Value;
use std::{collections::VecDeque, sync::Mutex};

use super::*;

#[derive(Default)]
struct Fixtures {
    updates: Mutex<VecDeque<Value>>,
    calls: Mutex<Vec<(String, Value)>>,
    origin: Mutex<String>,
    mark: Mutex<Option<Value>>,
    course_name: Mutex<Option<String>>,
    fail_poll: AtomicBool,
    stall_callback_ack: AtomicBool,
    stall_notebook: AtomicBool,
    stall_edit: AtomicBool,
    fail_edit: AtomicBool,
    release_failed_edit: tokio::sync::Notify,
    stall_save_course: AtomicBool,
    agent_catalog: AtomicBool,
    student_roster_only: AtomicBool,
    revoked_grant: AtomicBool,
    empty_catalog: AtomicBool,
    access_outage: AtomicBool,
    stall_access: AtomicBool,
    release_access: tokio::sync::Notify,
    stall_model: AtomicBool,
    release_model: tokio::sync::Notify,
}

const SECRET: &str = "synthetic-secret-that-is-over-32-characters";
const STUDENT: &str = "88888888-8888-4888-8888-888888888888";
const COURSE: &str = "99999999-9999-4999-8999-999999999999";
const ENROLLMENT: &str = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";

impl Fixtures {
    fn record(&self, method: &str, body: Value) {
        self.calls.lock().unwrap().push((method.into(), body));
    }
    fn count(&self, method: &str) -> usize {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|(key, _)| key == method)
            .count()
    }
    fn last(&self, method: &str) -> Value {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|(key, _)| key == method)
            .unwrap()
            .1
            .clone()
    }
    fn update(&self, value: Value) {
        self.updates.lock().unwrap().push_back(value);
    }
}

async fn telegram(
    Path(method): Path<String>,
    State(mock): State<Arc<Fixtures>>,
    Json(body): Json<Value>,
) -> Response {
    mock.record(&method, body.clone());
    if method == "EditMessageText" && mock.stall_edit.swap(false, Ordering::Relaxed) {
        std::future::pending::<()>().await;
    }
    if method == "EditMessageText" && mock.fail_edit.swap(false, Ordering::Relaxed) {
        mock.release_failed_edit.notified().await;
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok": false, "error_code": 502, "description": "synthetic edit failure"})),
        )
            .into_response();
    }
    let result = match method.as_str() {
        "GetUpdates" => {
            if mock.fail_poll.load(Ordering::Relaxed) {
                return (StatusCode::BAD_GATEWAY, Json(json!({"ok": false, "error_code": 502, "description": "synthetic polling failure"}))).into_response();
            }
            json!(mock.updates.lock().unwrap().drain(..).collect::<Vec<_>>())
        }
        "AnswerCallbackQuery" => {
            if mock.stall_callback_ack.load(Ordering::Relaxed) {
                std::future::pending::<()>().await;
            }
            json!(true)
        }
        "SendMessage" | "EditMessageText" => json!({
            "message_id": body["message_id"].as_i64().unwrap_or(mock.count("SendMessage") as i64),
            "date": 1, "chat": {"id": body["chat_id"], "type": "private"}, "text": body["text"],
        }),
        "EditMessageReplyMarkup" => json!({
            "message_id": body["message_id"], "date": 1,
            "chat": {"id": body["chat_id"], "type": "private"},
        }),
        _ => panic!("unexpected Telegram method {method}"),
    };
    Json(json!({"ok": true, "result": result})).into_response()
}

async fn student(
    State(mock): State<Arc<Fixtures>>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
    let action = body["action"].as_str().unwrap();
    mock.record(action, body.clone());
    let value = match action {
        "login-phone" => {
            assert_eq!(body["phone"], "+963912345678");
            json!({"token": "synthetic-student", "role": "student"})
        }
        "assistant-access" => {
            assert_eq!(body["token"], "synthetic-student");
            if mock.stall_access.swap(false, Ordering::Relaxed) {
                mock.release_access.notified().await;
            }
            if mock.access_outage.load(Ordering::Relaxed) {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            if mock.revoked_grant.load(Ordering::Relaxed) {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            json!({"ok": !mock.student_roster_only.load(Ordering::Relaxed)})
        }
        "attendance" => {
            assert_eq!(body["token"], "synthetic-student");
            if mock.revoked_grant.load(Ordering::Relaxed) {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            json!({
                "student": {"studentId": STUDENT, "name": "Synthetic Student", "group": ""},
                "attendance": [{"date": "2026-11-23", "course":"Synthetic Course", "status":"excused"}],
            })
        }
        "unlink" => json!({"ok": true}),
        _ => panic!("unexpected phone request"),
    };
    Json(value).into_response()
}

async fn mcp(
    State(mock): State<Arc<Fixtures>>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let teacher = headers.contains_key("x-telegram-grant");
    if teacher {
        assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
        assert_eq!(headers["x-telegram-grant"], "synthetic-teacher");
    } else {
        assert_eq!(headers["authorization"], "Bearer synthetic-access");
    }
    if mock.revoked_grant.load(Ordering::Relaxed) {
        mock.record("revoked-mcp", Value::Null);
        return StatusCode::FORBIDDEN.into_response();
    }
    let result = match body["method"].as_str().unwrap() {
        "tools/list" => {
            if mock.empty_catalog.load(Ordering::Relaxed) {
                return Json(json!({"jsonrpc":"2.0","id":body["id"],"result":{"tools":[]}}))
                    .into_response();
            }
            let mut names = vec!["get_account", "get_notebook", "sync_attendance"];
            if !teacher {
                names.extend(["get_admin_board", "save_course"]);
            }
            if mock.agent_catalog.load(Ordering::Relaxed) {
                names.extend(["list_courses", "get_course_attendance_view"]);
                let catalog: Value =
                    serde_json::from_str(include_str!("../../rust-sync/src/mcp_tool_catalog.json"))
                        .unwrap();
                json!({"tools": names.iter().map(|name| &catalog[*name]).collect::<Vec<_>>()})
            } else {
                json!({ "tools": names.into_iter().map(|name| json!({"name": name})).collect::<Vec<_>>() })
            }
        }
        "tools/call" => {
            let name = body["params"]["name"].as_str().unwrap();
            let args = &body["params"]["arguments"];
            mock.record(name, args.clone());
            if name == "get_notebook" && mock.stall_notebook.swap(false, Ordering::Relaxed) {
                std::future::pending::<()>().await;
            }
            let result = match name {
                "get_account" => json!({"account":{"name":"Synthetic Teacher"}}),
                "get_notebook" => json!({
                    "courses":[{"id":COURSE,"name":mock.course_name.lock().unwrap().as_deref().unwrap_or("Synthetic Course"),"open":true}],
                    "students":[{"studentId":STUDENT,"name":"Synthetic Student \u{0645}\u{062d}\u{0645}\u{062f}","active":true,"group":""}],
                    "enrollments":[{"id":ENROLLMENT,"studentId":STUDENT,"courseId":COURSE,"active":true}],
                    "events": mock.mark.lock().unwrap().iter().collect::<Vec<_>>(),
                }),
                "save_course" => {
                    assert!(!teacher);
                    assert_eq!(args["input"]["id"], COURSE);
                    *mock.course_name.lock().unwrap() =
                        Some(args["input"]["name"].as_str().unwrap().to_owned());
                    if mock.stall_save_course.swap(false, Ordering::Relaxed) {
                        std::future::pending::<()>().await;
                    }
                    json!({"ok": true})
                }
                "list_courses" => json!([{"id":COURSE,"name":"Synthetic Course","open":true}]),
                "get_course_attendance_view" => {
                    assert_eq!(args["courseId"], COURSE);
                    let mark = mock.mark.lock().unwrap();
                    json!({
                        "course":{"id":COURSE,"name":"Synthetic Course","open":true},
                        "date":args["date"], "session":[{
                            "studentId":STUDENT,"enrollmentId":ENROLLMENT,"name":"Synthetic Student",
                            "eventId":mark.as_ref().map_or(Value::Null, |entry| entry["id"].clone()),
                            "status":mark.as_ref().map_or("unmarked", |entry| entry["payload"]["status"].as_str().unwrap()),
                        }],
                    })
                }
                "sync_attendance" => {
                    let record = &args["records"][0];
                    assert_eq!(record["event"]["payload"]["studentId"], STUDENT);
                    assert_eq!(record["event"]["payload"]["enrollmentId"], ENROLLMENT);
                    let mut mark = mock.mark.lock().unwrap();
                    let mut kind = "conflict";
                    if record["expectedEventId"]
                        == mark
                            .as_ref()
                            .filter(|entry| {
                                entry["payload"]["date"] == record["event"]["payload"]["date"]
                            })
                            .map_or(Value::Null, |entry| entry["id"].clone())
                    {
                        *mark = Some(record["event"].clone());
                        kind = "saved";
                    }
                    json!({"outcomes":[{"id": record["event"]["id"],"kind":kind}]})
                }
                _ => panic!("unexpected MCP call {name}"),
            };
            json!({"structuredContent": result})
        }
        _ => panic!("unexpected MCP method"),
    };
    Json(json!({"jsonrpc":"2.0","id":body["id"],"result":result})).into_response()
}

async fn model(State(mock): State<Arc<Fixtures>>, Json(body): Json<Value>) -> Json<Value> {
    mock.record("model", body.clone());
    if mock.stall_model.swap(false, Ordering::Relaxed) {
        mock.release_model.notified().await;
    }
    let input = body["input"].as_array().unwrap().last().unwrap();
    let call = |name: &str, args: Value| {
        Json(json!({"status":"completed","output":[{
            "type":"function_call","call_id":"fixture","name":name,"arguments":args.to_string()
        }]}))
    };
    if input["content"] == "Hello" {
        return call("show_guidance", json!({"topic":"greeting"}));
    }
    if input["content"] == "Show my attendance" {
        let tools = body["tools"].as_array().unwrap();
        assert!(tools.iter().any(|tool| tool["name"] == "get_my_attendance"));
        assert!(
            !tools
                .iter()
                .any(|tool| tool["name"] == "get_student_details")
        );
        return call("get_my_attendance", json!({}));
    }
    let text = if input["type"] == "function_call_output" {
        let data: Value = serde_json::from_str(input["output"].as_str().unwrap()).unwrap();
        format!("Excused: {}", data["totals"]["excused"])
    } else {
        "Synthetic model reply".to_owned()
    };
    Json(json!({"status":"completed","output":[{
        "type":"message","role":"assistant","status":"completed","content":[{
            "type":"output_text","text":text
        }]
    }]}))
}

async fn transcript(
    State(mock): State<Arc<Fixtures>>,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> StatusCode {
    assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
    mock.record("transcript", body);
    StatusCode::CREATED
}

fn private(id: u64) -> Value {
    json!({"id":id,"type":"private"})
}

fn sender(id: u64) -> Value {
    json!({"id":id,"is_bot":false,"first_name":"Synthetic"})
}

fn message(update: i32, who: u64, text: &str) -> Value {
    json!({"update_id":update,"message":{"message_id":update,"date":1,"chat":private(who),"from":sender(who),"text":text}})
}

fn contact(update: i32, who: u64, owner: u64, reply: Value) -> Value {
    json!({"update_id":update,"message":{"message_id":update,"date":1,"chat":private(who),"from":sender(who),
        "contact":{"first_name":"Synthetic","user_id":owner,"phone_number":"963912345678"},
        "reply_to_message":{"message_id":reply,"date":1,"chat":private(who)}}})
}

fn press(update: i32, who: u64, sent: i32, handle: &str) -> Value {
    json!({"update_id":update,"callback_query":{"id":format!("callback-{update}"),"from":sender(who),"chat_instance":"synthetic","data":handle,
        "message":{"message_id":sent,"date":1,"chat":private(who)}}})
}

fn handle(body: Value, label: &str) -> String {
    body["reply_markup"]["inline_keyboard"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|row| row.as_array().unwrap())
        .find(|button| button["text"] == label)
        .unwrap()["callback_data"]
        .as_str()
        .unwrap()
        .into()
}

async fn poll(worker: &Worker, poller: &mut Poller<'_>) -> Result<()> {
    poller
        .poll_once(
            &mut |_| true,
            &mut |update| worker.handle(update),
            &mut |update| worker.notify_failure(update),
        )
        .await
}

const WEBHOOK_SECRET: &str = "synthetic-webhook-secret_for-tests";
const WEBHOOK_HEADER: &str = "X-Telegram-Bot-Api-Secret-Token";

#[tokio::test]
async fn webhook_authenticates_and_starts_without_polling() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let api = Router::new()
        .route("/bottest/{method}", post(telegram))
        .with_state(mock.clone());
    let (telegram, telegram_task) = spawn(api).await?;
    let mut worker = test_worker(&telegram, &telegram)?;
    let ready = Arc::new(AtomicBool::new(true));
    let (disabled, disabled_task) = spawn(worker.router(ready)).await?;
    let client = reqwest::Client::new();
    assert_eq!(
        client
            .post(disabled.join("/telegram/webhook")?)
            .header(WEBHOOK_HEADER, WEBHOOK_SECRET)
            .send()
            .await?
            .status(),
        404
    );
    disabled_task.abort();

    for invalid in ["", "invalid value", "invalid!"] {
        assert!(Webhook::new(invalid).is_err());
    }
    worker.webhook = Some(Arc::new(Webhook::new(WEBHOOK_SECRET)?));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let origin: Url = format!("http://{}", listener.local_addr()?).parse()?;
    let worker_task = tokio::spawn(worker.run(listener));
    assert_eq!(
        client.get(origin.join("/health")?).send().await?.status(),
        200
    );
    assert_eq!(
        client.get(origin.join("/callback")?).send().await?.status(),
        400
    );
    let endpoint = origin.join("/telegram/webhook")?;
    assert_eq!(client.get(endpoint.clone()).send().await?.status(), 405);
    for request in [
        client.post(endpoint.clone()),
        client
            .post(endpoint.clone())
            .header(WEBHOOK_HEADER, "wrong"),
        client
            .post(endpoint.clone())
            .header(WEBHOOK_HEADER, WEBHOOK_SECRET)
            .header(WEBHOOK_HEADER, WEBHOOK_SECRET),
    ] {
        assert_eq!(request.send().await?.status(), 401);
    }
    let post = || {
        client
            .post(endpoint.clone())
            .header(WEBHOOK_HEADER, WEBHOOK_SECRET)
    };
    assert_eq!(
        post()
            .header(header::CONTENT_TYPE, "application/json")
            .body("{")
            .send()
            .await?
            .status(),
        400
    );
    assert_eq!(post().json(&json!({})).send().await?.status(), 400);
    for id in [42, 42, 41] {
        assert_eq!(
            post()
                .json(&message(id, 9, "/sharephone"))
                .send()
                .await?
                .status(),
            200
        );
    }
    assert_eq!(
        post()
            .json(&json!({"update_id": 43, "message": null}))
            .send()
            .await?
            .status(),
        200
    );
    assert_eq!(mock.count("SendMessage"), 2);
    assert_eq!(mock.count("GetUpdates"), 0);
    worker_task.abort();
    telegram_task.abort();
    Ok(())
}

#[tokio::test]
async fn webhook_recovers_a_committed_attendance_callback_across_restart() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, telegram_task) = spawn(server.with_state(mock.clone())).await?;
    let dir = std::env::temp_dir().join(format!("wartaq-webhook-{}", nonce::<12>()?));
    std::fs::create_dir(&dir)?;
    let path = dir.join("bot.sqlite");
    let start_worker = || {
        let store = Storage::open(&path, &STANDARD.encode([71; 32]))?;
        let mut worker = worker_with_storage(&url, &url, store)?;
        worker.webhook = Some(Arc::new(Webhook::new(WEBHOOK_SECRET)?));
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(worker)
    };
    let worker = start_worker()?;
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    worker
        .show(
            PrivateChat {
                id: ChatId(9),
                user: 9,
            },
            Action::new("nb.roll")
                .arg("courseId", COURSE)
                .arg("date", "2026-11-23"),
            Some("Synthetic Student"),
            None,
        )
        .await?;
    let choice = handle(
        mock.last("SendMessage"),
        "Synthetic Student \u{0645}\u{062d}\u{0645}\u{062f}",
    );
    let callback = press(42, 9, 1, &choice);
    let ready = Arc::new(AtomicBool::new(true));
    let (http, http_task) = spawn(worker.router(ready.clone())).await?;
    let client = reqwest::Client::new();
    let post = |http: &Url| {
        client
            .post(http.join("/telegram/webhook").unwrap())
            .header(WEBHOOK_HEADER, WEBHOOK_SECRET)
    };
    mock.fail_edit.store(true, Ordering::Relaxed);
    let delivery = post(&http).json(&callback).send();
    tokio::pin!(delivery);
    tokio::select! {
        result = &mut delivery => panic!("delivery finished before the concurrent retry: {result:?}"),
        result = wait_for_calls(&mock, "EditMessageText", 1) => result?,
    }
    assert_eq!(post(&http).json(&callback).send().await?.status(), 503);
    mock.release_failed_edit.notify_one();
    assert_eq!(delivery.await?.status(), 503);
    assert_eq!(mock.count("sync_attendance"), 1);
    assert!(worker.auth.store.get(ACTION_RECEIPT)?.is_some());
    assert_eq!(worker.auth.store.get("offset")?, None);
    http_task.abort();
    let _ = http_task.await;
    drop(worker);

    let worker = start_worker()?;
    let (http, http_task) = spawn(worker.router(ready)).await?;
    // A different delivery resumes the stored callback before handling its own update.
    let unsupported = json!({"update_id": 43, "message": null});
    assert_eq!(post(&http).json(&unsupported).send().await?.status(), 200);
    assert_eq!(post(&http).json(&callback).send().await?.status(), 200);
    assert_eq!(mock.count("AnswerCallbackQuery"), 2);
    assert_eq!(mock.count("sync_attendance"), 1);
    assert_eq!(worker.auth.store.get("offset")?, None);
    assert!(worker.auth.store.get(ACTION_RECEIPT)?.is_none());
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Attendance saved")
    );

    http_task.abort();
    let _ = http_task.await;
    mock.update(callback);
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    poll(&worker, &mut poller).await?;
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(43)));
    assert_eq!(mock.count("AnswerCallbackQuery"), 2);
    assert_eq!(mock.count("sync_attendance"), 1);
    drop(worker);
    std::fs::remove_file(path)?;
    std::fs::remove_dir(dir)?;
    telegram_task.abort();
    Ok(())
}

#[tokio::test]
async fn attendance_recovers_before_dispatch_and_after_commit() -> Result<()> {
    for after_commit in [false, true] {
        let mock = Arc::new(Fixtures::default());
        let server = Router::new()
            .route("/bottest/{method}", post(telegram))
            .route("/api/telegram/teacher-mcp", post(mcp));
        let (url, task) = spawn(server.with_state(mock.clone())).await?;
        let worker = test_worker(&url, &url)?;
        worker
            .auth
            .store
            .set("teacher:9", &json!("synthetic-teacher"), 0)?;
        worker
            .show(
                PrivateChat {
                    id: ChatId(9),
                    user: 9,
                },
                Action::new("nb.roll")
                    .arg("courseId", COURSE)
                    .arg("date", "2026-11-23"),
                Some("Synthetic Student"),
                None,
            )
            .await?;
        let choice = handle(
            mock.last("SendMessage"),
            "Synthetic Student \u{0645}\u{062d}\u{0645}\u{062f}",
        );
        mock.update(press(42, 9, 1, &choice));
        let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
        let (stall, method) = if after_commit {
            (&mock.stall_edit, "EditMessageText")
        } else {
            (&mock.stall_notebook, "get_notebook")
        };
        stall.store(true, Ordering::Relaxed);
        let calls = mock.count(method) + 1;
        tokio::select! {
            result = poll(&worker, &mut poller) => panic!("update finished before simulated crash: {result:?}"),
            result = wait_for_calls(&mock, method, calls) => result?,
        }
        assert_eq!(worker.auth.store.get("offset")?, None);
        assert_eq!(mock.count("sync_attendance"), usize::from(after_commit));
        assert!(
            worker
                .auth
                .store
                .get(&format!("button:{choice}"))?
                .is_none()
        );
        assert!(worker.auth.store.get(ACTION_RECEIPT)?.is_some());

        let mut restarted = Poller::new(&worker.telegram, &worker.auth.store);
        poll(&worker, &mut restarted).await?;
        assert_eq!(mock.count("GetUpdates"), 1);
        assert_eq!(mock.count("sync_attendance"), 1);
        assert!(
            mock.last("EditMessageText")["text"]
                .as_str()
                .unwrap()
                .contains("Attendance saved")
        );
        assert_eq!(worker.auth.store.get("offset")?, Some(json!(43)));
        assert!(worker.auth.store.get(ACTION_RECEIPT)?.is_none());
        task.abort();
    }
    Ok(())
}

#[tokio::test]
async fn stalled_callback_ack_does_not_prevent_attendance_or_the_next_chat() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    worker
        .show(
            PrivateChat {
                id: ChatId(9),
                user: 9,
            },
            Action::new("nb.roll")
                .arg("courseId", COURSE)
                .arg("date", "2026-11-23"),
            Some("Synthetic Student"),
            None,
        )
        .await?;
    let choice = handle(
        mock.last("SendMessage"),
        "Synthetic Student \u{0645}\u{062d}\u{0645}\u{062f}",
    );
    mock.stall_callback_ack.store(true, Ordering::Relaxed);
    mock.update(press(1, 9, 1, &choice));
    mock.update(message(2, 10, "/help"));
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    tokio::time::timeout(Duration::from_secs(6), poll(&worker, &mut poller)).await??;
    settle_assistant(&worker, 10).await?;
    assert_eq!(mock.count("AnswerCallbackQuery"), 1);
    assert_eq!(mock.count("sync_attendance"), 1);
    assert_eq!(
        mock.last("sync_attendance")["records"][0]["event"]["payload"]["status"],
        "present"
    );
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Attendance saved")
    );
    assert_eq!(mock.last("SendMessage")["chat_id"], 10);
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(3)));
    task.abort();
    Ok(())
}

#[tokio::test]
async fn poller_enforces_phone_ownership_and_attendance_replay() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/student", post(student))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, server_task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    let (http, http_task) = spawn(worker.router(poller.readiness())).await?;
    let client = reqwest::Client::new();
    assert_eq!(
        client.get(http.join("/health")?).send().await?.status(),
        503
    );
    let mut malformed = message(1, 8, "/sharephone");
    malformed["update_id"] = json!("invalid");
    mock.update(malformed);
    mock.update(message(1, 1, "/sharephone"));
    poll(&worker, &mut poller).await?;
    assert_eq!(
        client.get(http.join("/health")?).send().await?.status(),
        200
    );
    let first = mock.count("SendMessage");
    assert_eq!(first, 1);
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(2)));
    assert!(worker.auth.store.get("phone:8")?.is_none());
    assert_eq!(
        mock.last("SendMessage")["reply_markup"]["keyboard"][0][0]["request_contact"],
        true
    );
    mock.update(contact(2, 1, 2, json!(first)));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("login-phone"), 0);
    let second = mock.count("SendMessage");
    mock.update(contact(3, 1, 1, json!(second)));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("login-phone"), 1);
    assert_eq!(mock.count("attendance"), 1);
    let sent = mock.last("SendMessage");
    assert!(sent.get("protect_content").is_none());
    assert!(
        sent["text"]
            .as_str()
            .unwrap()
            .contains("2026-11-23 · Synthetic Course · excused")
    );
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(4)));
    let mut group = message(4, 1, "/menu");
    group["message"]["chat"]["type"] = json!("group");
    mock.update(group);
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("attendance"), 1);
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    mock.update(message(5, 9, "/menu"));
    poll(&worker, &mut poller).await?;
    let menu_id = mock.count("SendMessage") as i32;
    let attendance = handle(mock.last("SendMessage"), "Take attendance");
    mock.update(press(6, 9, menu_id, &attendance));
    poll(&worker, &mut poller).await?;
    mock.update(message(7, 9, "Synthetc"));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 0);
    let course_message = mock.count("SendMessage") as i32;
    let course = handle(mock.last("SendMessage"), "Synthetic Course");
    mock.update(press(8, 9, course_message, &course));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 0);
    let mark = handle(
        mock.last("EditMessageText"),
        "Synthetic Student \u{0645}\u{062d}\u{0645}\u{062f}",
    );
    mock.update(press(9, 9, course_message + 1, &mark));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 0);
    mock.update(press(10, 9, course_message, &mark));
    mock.update(press(11, 9, course_message, &mark));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 1);
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Attendance saved: Synthetic Student")
    );
    let confirmation = mock.last("EditMessageText");
    let confirmation_text = confirmation["text"].as_str().unwrap();
    let saved = mock.last("sync_attendance");
    let saved_date = saved["records"][0]["event"]["payload"]["date"]
        .as_str()
        .unwrap();
    assert!(confirmation_text.contains("Synthetic Course"));
    assert!(confirmation_text.contains(saved_date));
    assert!(confirmation_text.contains("Present"));
    let labels: Vec<_> = confirmation["reply_markup"]["inline_keyboard"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|row| row.as_array().unwrap())
        .map(|button| button["text"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["Absent", "Excused", "Clear", "Cancel"]);
    for (update, label, expected) in [
        (12, "Absent", json!("absent")),
        (13, "Excused", json!("excused")),
        (14, "Clear", Value::Null),
    ] {
        let correction = handle(mock.last("EditMessageText"), label);
        mock.update(press(update, 9, course_message, &correction));
        poll(&worker, &mut poller).await?;
        assert_eq!(
            mock.mark.lock().unwrap().as_ref().unwrap()["payload"]["status"],
            expected
        );
    }
    let clear = handle(mock.last("EditMessageText"), "Clear");
    mock.update(press(15, 9, course_message, &clear));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 4);
    mock.update(message(16, 9, "Student"));
    poll(&worker, &mut poller).await?;
    let result_message = mock.count("SendMessage") as i32;
    let stale = handle(
        mock.last("SendMessage"),
        "Synthetic Student \u{0645}\u{062d}\u{0645}\u{062f}",
    );
    mock.mark.lock().unwrap().as_mut().unwrap()["id"] =
        json!("00000000-0000-4000-8000-000000000999");
    mock.update(press(17, 9, result_message, &stale));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 4);
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("changed")
    );
    mock.update(message(18, 9, "Student"));
    poll(&worker, &mut poller).await?;
    let next_message = mock.count("SendMessage") as i32;
    let change_date = handle(mock.last("SendMessage"), "Change date");
    mock.update(press(19, 9, next_message, &change_date));
    poll(&worker, &mut poller).await?;
    mock.update(message(20, 9, "2026-10-10"));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("2026-10-10")
    );
    mock.update(message(21, 9, "\u{0645}\u{062d}\u{0645}\u{062f}"));
    poll(&worker, &mut poller).await?;
    let result_message = mock.count("SendMessage") as i32;
    let again = handle(
        mock.last("SendMessage"),
        "Synthetic Student \u{0645}\u{062d}\u{0645}\u{062f}",
    );
    mock.update(press(22, 9, result_message, &again));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 5);
    assert_eq!(
        mock.last("sync_attendance")["records"][0]["event"]["payload"]["date"],
        "2026-10-10"
    );
    let cancel = handle(mock.last("EditMessageText"), "Cancel");
    mock.update(press(23, 9, result_message, &cancel));
    poll(&worker, &mut poller).await?;
    assert!(
        mock.last("EditMessageText")["text"]
            .as_str()
            .unwrap()
            .contains("Welcome")
    );
    assert_eq!(worker.auth.store.get("offset")?, Some(json!(24)));
    mock.fail_poll.store(true, Ordering::Relaxed);
    assert!(poll(&worker, &mut poller).await.is_err());
    assert_eq!(
        client.get(http.join("/health")?).send().await?.status(),
        503
    );
    server_task.abort();
    http_task.abort();
    Ok(())
}

async fn provider(State(mock): State<Arc<Fixtures>>) -> Json<Value> {
    let origin = mock.origin.lock().unwrap().clone();
    Json(
        json!({"issuer": format!("{origin}/api/auth"), "authorization_endpoint":format!("{origin}/api/auth/authorize"),
        "token_endpoint":format!("{origin}/api/auth/token"), "registration_endpoint":format!("{origin}/api/auth/register")}),
    )
}

#[tokio::test]
async fn browser_callback_checks_pkce_and_binds_code_to_originating_chat() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new().route("/bottest/{method}", post(telegram))
        .route("/mcp", post(mcp))
        .route("/.well-known/oauth-protected-resource/mcp", get(|State(mock): State<Arc<Fixtures>>| async move {
            let origin = mock.origin.lock().unwrap().clone();
            Json(json!({"resource":format!("{origin}/mcp"), "authorization_servers":[format!("{origin}/api/auth")]}))
        }))
        .route("/.well-known/oauth-authorization-server/api/auth", get(provider))
        .route("/api/auth/register", post(|State(mock): State<Arc<Fixtures>>, Json(body): Json<Value>| async move {
            mock.record("register", body);
            Json(json!({"client_id":"synthetic-client"}))
        }))
        .route("/api/auth/token", post(|State(mock): State<Arc<Fixtures>>, axum::Form(form): axum::Form<HashMap<String,String>>| async move {
            assert_eq!(form["code"], "synthetic-browser-code");
            assert_eq!(form["client_id"], "synthetic-client");
            assert_eq!(form["grant_type"], "authorization_code");
            mock.record("token", json!(form));
            Json(json!({"access_token":"synthetic-access","refresh_token":"synthetic-refresh","expires_in":3600}))
        }));
    let (url, server_task) = spawn(server.with_state(mock.clone())).await?;
    *mock.origin.lock().unwrap() = url.origin().ascii_serialization();
    let worker = test_worker(&url, &url)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    let (http, http_task) = spawn(worker.router(poller.readiness())).await?;
    mock.update(message(1, 1, "/linkaccount"));
    mock.update(message(2, 1, "/linkaccount"));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("register"), 1);
    let login: Url = mock.last("SendMessage")["reply_markup"]["inline_keyboard"][0][0]["url"]
        .as_str()
        .unwrap()
        .parse()?;
    let params: HashMap<_, _> = login.query_pairs().into_owned().collect();
    assert_eq!(params["code_challenge_method"], "S256");
    assert_eq!(params["resource"], url.join("/mcp")?.as_str());
    let mut callback = http.join("/callback")?;
    callback
        .query_pairs_mut()
        .append_pair("state", &params["state"])
        .append_pair("code", "synthetic-browser-code");
    let client = reqwest::Client::new();
    let response = client.get(callback.clone()).send().await?;
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert!(
        response.headers()["content-security-policy"]
            .to_str()?
            .contains("frame-ancestors 'none'")
    );
    let markup = response.text().await?;
    let code = markup
        .split_once("<strong>")
        .unwrap()
        .1
        .split_once("</strong>")
        .unwrap()
        .0;
    assert_eq!(code.len(), 8);
    let verifier = mock.last("token")["code_verifier"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        params["code_challenge"],
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(digest::digest(&digest::SHA256, verifier.as_bytes()))
    );
    assert_eq!(client.get(callback).send().await?.status(), 400);
    assert_eq!(mock.count("token"), 1);
    mock.update(message(3, 2, code));
    poll(&worker, &mut poller).await?;
    assert!(worker.auth.store.get("credentials:2")?.is_none());
    mock.update(message(4, 1, code));
    poll(&worker, &mut poller).await?;
    assert!(worker.auth.store.get("credentials:1")?.is_some());
    assert_eq!(mock.count("get_account"), 1);
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .starts_with("Welcome, Synthetic Teacher")
    );
    server_task.abort();
    http_task.abort();
    Ok(())
}

#[tokio::test]
async fn course_rename_requires_current_record_and_single_confirmation() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/mcp", post(mcp));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    worker.auth.store.set(
        "credentials:7",
        &json!({
            "access_token": "synthetic-access", "refresh_token": "synthetic-refresh",
            "client": "synthetic-client", "expires": now()? + 3600_000,
        }),
        0,
    )?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    let mut updates = 0;
    for (name, rename, concurrent, crash_after_dispatch) in [
        (
            "Synthetic Course",
            "First Proposed Name",
            Some("Newer Course Name"),
            false,
        ),
        ("Newer Course Name", "Confirmed Course Name", None, true),
    ] {
        updates += 1;
        mock.update(message(updates, 7, "/menu"));
        poll(&worker, &mut poller).await?;
        let id = mock.count("SendMessage") as i32;
        let courses = handle(mock.last("SendMessage"), "Courses");
        updates += 1;
        mock.update(press(updates, 7, id, &courses));
        poll(&worker, &mut poller).await?;
        let course = handle(mock.last("EditMessageText"), name);
        updates += 1;
        mock.update(press(updates, 7, id, &course));
        poll(&worker, &mut poller).await?;
        let rename_button = handle(mock.last("EditMessageText"), "Rename");
        updates += 1;
        mock.update(press(updates, 7, id, &rename_button));
        poll(&worker, &mut poller).await?;
        updates += 1;
        mock.update(message(updates, 7, rename));
        poll(&worker, &mut poller).await?;
        let confirm_id = mock.count("SendMessage") as i32;
        let proposal = mock.last("SendMessage");
        assert!(proposal["text"].as_str().unwrap().contains(rename));
        assert_eq!(mock.count("save_course"), 0);
        let confirm = handle(proposal, "Confirm");
        if let Some(concurrent) = concurrent {
            *mock.course_name.lock().unwrap() = Some(concurrent.into());
        }
        updates += 1;
        mock.update(press(updates, 7, confirm_id, &confirm));
        if crash_after_dispatch {
            mock.stall_save_course.store(true, Ordering::Relaxed);
            tokio::select! {
                result = poll(&worker, &mut poller) => panic!("write finished before simulated crash: {result:?}"),
                result = wait_for_calls(&mock, "save_course", 1) => result?,
            }
            assert_eq!(worker.auth.store.get("offset")?, Some(json!(updates)));
            assert!(worker.auth.store.get(WRITE_RECEIPT)?.is_some());
            poller = Poller::new(&worker.telegram, &worker.auth.store);
            poll(&worker, &mut poller).await?;
            assert!(
                mock.last("SendMessage")["text"]
                    .as_str()
                    .unwrap()
                    .contains("Check the result")
            );
            assert!(worker.auth.store.get(WRITE_RECEIPT)?.is_none());
            assert_eq!(worker.auth.store.get("offset")?, Some(json!(updates + 1)));
        } else {
            poll(&worker, &mut poller).await?;
        }
        if concurrent.is_some() {
            assert_eq!(mock.count("save_course"), 0);
            assert!(
                mock.last("EditMessageText")["text"]
                    .as_str()
                    .unwrap()
                    .contains("The record changed")
            );
        } else {
            assert_eq!(mock.count("save_course"), 1);
            assert_eq!(mock.course_name.lock().unwrap().as_deref(), Some(rename));
        }
        updates += 1;
        mock.update(press(updates, 7, confirm_id, &confirm));
        poll(&worker, &mut poller).await?;
        assert_eq!(mock.count("save_course"), usize::from(concurrent.is_none()));
    }
    task.abort();
    Ok(())
}

#[tokio::test]
async fn refreshed_grant_cannot_be_replayed_or_restore_unlinked_account() -> Result<()> {
    use tokio::sync::Notify;
    let mock = Arc::new(Fixtures::default());
    let started = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let token = {
        let started = started.clone();
        let release = release.clone();
        |State(mock): State<Arc<Fixtures>>,
         axum::Form(form): axum::Form<HashMap<String, String>>| async move {
            assert_eq!(form["grant_type"], "refresh_token");
            assert_eq!(form["refresh_token"], "synthetic-refresh");
            mock.record("refresh", json!(form));
            started.notify_one();
            release.notified().await;
            Json(
                json!({"access_token":"synthetic-rotated", "refresh_token":"synthetic-next", "expires_in":3600}),
            )
        }
    };
    let server = Router::new()
        .route("/.well-known/oauth-protected-resource/mcp", get(|State(mock): State<Arc<Fixtures>>| async move {
            let origin = mock.origin.lock().unwrap().clone();
            Json(json!({"resource":format!("{origin}/mcp"), "authorization_servers":[format!("{origin}/api/auth")]}))
        }))
        .route("/.well-known/oauth-authorization-server/api/auth", get(provider))
        .route("/api/auth/token", post(token));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    *mock.origin.lock().unwrap() = url.origin().ascii_serialization();
    let worker = test_worker(&url, &url)?;
    worker.auth.store.set(
        "credentials:1",
        &json!({
            "access_token": "synthetic-access", "refresh_token": "synthetic-refresh",
            "client": "synthetic-client", "expires": now()? - 1,
        }),
        0,
    )?;
    let auth = worker.auth.clone();
    let request = tokio::spawn(async move { auth.access("1").await });
    tokio::time::timeout(std::time::Duration::from_secs(2), started.notified()).await?;
    assert!(worker.auth.access("1").await?.is_none());
    assert_eq!(mock.count("refresh"), 1);
    worker.auth.unlink("1").await?;
    release.notify_one();
    assert!(request.await??.is_none());
    assert!(worker.auth.store.get("credentials:1")?.is_none());
    assert!(worker.auth.store.get("oauth-refresh:1")?.is_none());
    task.abort();
    Ok(())
}

#[tokio::test]
async fn help_mode_discloses_capture_and_redacts_transcripts_even_without_model() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/student", post(student))
        .route("/api/telegram/conversations", post(transcript));
    let (url, server_task) = spawn(server.with_state(mock.clone())).await?;
    let worker = test_worker(&url, &url)?;
    worker
        .auth
        .store
        .set("student:1", &json!("synthetic-student"), 0)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(1, 1, "/help"));
    poll(&worker, &mut poller).await?;
    settle_assistant(&worker, 1).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("for three days")
    );
    assert_eq!(mock.count("transcript"), 0);
    let mut forwarded = message(2, 1, "How do I sign in?");
    forwarded["message"]["forward_date"] = json!(1);
    mock.update(forwarded);
    poll(&worker, &mut poller).await?;
    settle_assistant(&worker, 1).await?;
    assert!(
        mock.last("SendMessage")["text"]
            .as_str()
            .unwrap()
            .contains("Leave out personal information.")
    );
    assert_eq!(mock.count("transcript"), 0);
    mock.update(message(3, 1, "Will q@synthetic.example help me sign in?"));
    poll(&worker, &mut poller).await?;
    settle_assistant(&worker, 1).await?;
    assert_eq!(mock.count("transcript"), 0);
    mock.update(message(4, 1, "How do I sign in?"));
    poll(&worker, &mut poller).await?;
    settle_assistant(&worker, 1).await?;
    let transcript = mock.last("transcript");
    assert_eq!(transcript["outcome"], "unconfigured");
    assert_eq!(transcript["delivery"], "sent");
    assert_eq!(transcript["question"], "How do I sign in?");
    assert_eq!(transcript["conversationId"].as_str().unwrap().len(), 64);
    assert!(
        transcript["reply"]
            .as_str()
            .unwrap()
            .contains("The assistant is unavailable.")
    );
    server_task.abort();
    Ok(())
}

#[tokio::test]
async fn assistant_feedback_is_bound_durable_and_replaceable() -> Result<()> {
    use super::feedback::Rating;

    let mock = Arc::new(Fixtures::default());
    let (worker, task) = assistant_worker(mock.clone(), true).await?;
    for chat in [1, 2] {
        worker
            .auth
            .store
            .set(&format!("student:{chat}"), &json!("synthetic-student"), 0)?;
    }
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(1, 1, "Show my attendance"));
    poll(&worker, &mut poller).await?;
    settle_assistant(&worker, 1).await?;
    let initial = mock.last("SendMessage");
    assert_eq!(initial["text"], "Excused: 1");
    let up = handle(initial.clone(), "👍");
    let down = handle(initial, "👎");
    let rating =
        || -> Result<Option<Rating>> { Ok(worker.delivered_answer(&down)?.unwrap().rating) };
    assert!(rating()?.is_none());
    assert_eq!(mock.count("model"), 2);

    let mut other_sender = press(2, 2, 1, &down);
    other_sender["callback_query"]["message"]["chat"] = private(1);
    for update in [other_sender, press(3, 2, 1, &down), press(4, 1, 2, &down)] {
        mock.update(update);
        poll(&worker, &mut poller).await?;
    }
    assert!(rating()?.is_none());
    assert_eq!(mock.count("EditMessageReplyMarkup"), 0);

    mock.revoked_grant.store(true, Ordering::Relaxed);
    mock.update(press(5, 1, 1, &down));
    poll(&worker, &mut poller).await?;
    assert!(rating()?.is_none());
    assert_eq!(mock.count("EditMessageReplyMarkup"), 0);
    mock.revoked_grant.store(false, Ordering::Relaxed);

    let first = press(6, 1, 1, &down);
    mock.update(first.clone());
    poll(&worker, &mut poller).await?;
    assert_eq!(rating()?, Some(Rating::Down));
    assert_eq!(handle(mock.last("EditMessageReplyMarkup"), "👎 ✓"), down);

    // Even on direct redispatch, an older or replayed update cannot toggle
    // a persisted rating.
    worker.handle(crate::decode_update(6, &first)).await?;
    worker
        .handle(crate::decode_update(5, &press(5, 1, 1, &up)))
        .await?;
    assert_eq!(rating()?, Some(Rating::Down));
    assert_eq!(mock.count("EditMessageReplyMarkup"), 1);
    mock.update(press(7, 1, 1, &up));
    poll(&worker, &mut poller).await?;
    assert_eq!(rating()?, Some(Rating::Up));
    assert_eq!(handle(mock.last("EditMessageReplyMarkup"), "👍 ✓"), up);
    mock.update(press(8, 1, 1, &up));
    poll(&worker, &mut poller).await?;
    assert!(rating()?.is_none());
    assert_eq!(handle(mock.last("EditMessageReplyMarkup"), "👍"), up);

    worker.auth.store.delete("student:1")?;
    mock.update(press(9, 1, 1, &down));
    poll(&worker, &mut poller).await?;
    assert!(rating()?.is_none());
    assert_eq!(mock.count("EditMessageReplyMarkup"), 3);
    assert_eq!(mock.count("SendMessage"), 1);
    assert_eq!(mock.count("transcript"), 0);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn assistant_denies_unlinked_expired_and_revoked_chats_before_any_reply_or_inference()
-> Result<()> {
    for shared_agent in [false, true] {
        let mock = Arc::new(Fixtures::default());
        mock.agent_catalog.store(true, Ordering::Relaxed);
        let (worker, task) = assistant_worker(mock.clone(), shared_agent).await?;
        let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
        worker.auth.store.set("lang:1", &json!("ar"), 0)?;
        worker
            .auth
            .store
            .set("student:2", &json!("synthetic-student"), 0)?;
        worker
            .auth
            .store
            .set("native-agent-context:2", &json!({}), 0)?;
        worker.auth.store.set("agent-context:2", &json!({}), 0)?;
        worker
            .auth
            .store
            .set("teacher:3", &json!("synthetic-teacher"), 0)?;
        worker.auth.store.set(
            "credentials:4",
            &json!({
                "access_token":"synthetic-access", "refresh_token":"synthetic-refresh",
                "client":"synthetic-client", "expires":now()? + 3_600_000,
            }),
            0,
        )?;
        worker
            .auth
            .store
            .set("student:5", &json!("synthetic-student"), now()? - 1)?;
        mock.revoked_grant.store(true, Ordering::Relaxed);
        for (index, chat, text) in [
            (1, 1, "/help"),
            (2, 1, "مرحبا"),
            (3, 2, "Hello"),
            (4, 2, "What should I review this week?"),
            (5, 3, "/help"),
            (6, 4, "Hello"),
            (7, 5, "What should I review this week?"),
        ] {
            mock.update(message(index, chat, text));
            poll(&worker, &mut poller).await?;
            settle_assistant(&worker, chat as i64).await?;
            let response = mock.last("SendMessage");
            assert_eq!(response["chat_id"], chat);
            assert!(
                response["text"]
                    .as_str()
                    .unwrap()
                    .starts_with(if chat == 1 {
                        "سجّل الدخول إلى وارتق"
                    } else {
                        "Sign in to Wartaq"
                    })
            );
            assert!(
                worker
                    .auth
                    .store
                    .get(&format!("native-agent-context:{chat}"))?
                    .is_none()
            );
            assert!(
                worker
                    .auth
                    .store
                    .get(&format!("agent-context:{chat}"))?
                    .is_none()
            );
        }
        assert_eq!(mock.count("SendMessage"), 7);
        assert_eq!(mock.count("assistant-access"), 2);
        assert_eq!(mock.count("revoked-mcp"), 2);
        assert_eq!(mock.count("attendance"), 0);
        assert_eq!(mock.count("model"), 0);
        assert_eq!(mock.count("transcript"), 0);

        mock.revoked_grant.store(false, Ordering::Relaxed);
        mock.student_roster_only.store(true, Ordering::Relaxed);
        mock.update(message(8, 2, "/help"));
        poll(&worker, &mut poller).await?;
        settle_assistant(&worker, 2).await?;
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .starts_with("Sign in to Wartaq")
        );
        mock.update(message(9, 2, "/menu"));
        poll(&worker, &mut poller).await?;
        assert_eq!(mock.count("attendance"), 1);
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .contains("Synthetic Student")
        );
        mock.student_roster_only.store(false, Ordering::Relaxed);

        let mut group = message(10, 2, "Hello");
        group["message"]["chat"] = json!({"id":-120,"type":"group","title":"Synthetic"});
        let mut mismatched = message(11, 2, "Hello");
        mismatched["message"]["chat"] = private(1);
        mock.update(group);
        mock.update(mismatched);
        poll(&worker, &mut poller).await?;
        assert_eq!(mock.count("SendMessage"), 9);
        assert_eq!(mock.count("assistant-access"), 3);

        mock.update(message(12, 2, "/help"));
        poll(&worker, &mut poller).await?;
        settle_assistant(&worker, 2).await?;
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .contains(if shared_agent {
                    "Type your question"
                } else {
                    "Type a question"
                })
        );
        assert_eq!(mock.count("assistant-access"), 4);
        assert_eq!(mock.count("model"), 0);
        assert_eq!(mock.count("transcript"), 0);
        if shared_agent {
            mock.update(message(13, 2, "Hello"));
            poll(&worker, &mut poller).await?;
            settle_assistant(&worker, 2).await?;
            assert!(
                mock.last("SendMessage")["text"]
                    .as_str()
                    .unwrap()
                    .contains("Wartaq")
            );
            assert_eq!(mock.count("assistant-access"), 6);
            assert_eq!(mock.count("model"), 1);
            let before = mock.calls.lock().unwrap().len();
            mock.update(message(14, 2, "Show my attendance"));
            poll(&worker, &mut poller).await?;
            settle_assistant(&worker, 2).await?;
            assert!(
                mock.last("SendMessage")["text"]
                    .as_str()
                    .unwrap()
                    .contains("Excused: 1")
            );
            assert_eq!(mock.count("attendance"), 2);
            // Check access before inference, before returning data to the
            // provider and before delivery to the student.
            assert_eq!(mock.count("model"), 3);
            assert_eq!(
                mock.calls.lock().unwrap()[before..]
                    .iter()
                    .map(|(name, _)| name.as_str())
                    .filter(|name| *name != "GetUpdates")
                    .collect::<Vec<_>>(),
                [
                    "assistant-access",
                    "model",
                    "attendance",
                    "assistant-access",
                    "model",
                    "assistant-access",
                    "SendMessage"
                ]
            );
        } else {
            mock.update(message(13, 2, "What should I review this week?"));
            poll(&worker, &mut poller).await?;
            settle_assistant(&worker, 2).await?;
            assert!(
                mock.last("SendMessage")["text"]
                    .as_str()
                    .unwrap()
                    .starts_with("The assistant is unavailable.")
            );
            assert_eq!(mock.count("model"), 0);
            assert_eq!(mock.count("transcript"), 1);
        }
        task.abort();
    }
    Ok(())
}

#[tokio::test]
async fn assistant_discards_in_flight_answers_after_revocation_and_other_chats_can_sign_in()
-> Result<()> {
    for shared_agent in [false, true] {
        let mock = Arc::new(Fixtures::default());
        mock.stall_access.store(true, Ordering::Relaxed);
        mock.stall_model.store(shared_agent, Ordering::Relaxed);
        let (worker, task) = assistant_worker(mock.clone(), shared_agent).await?;
        worker
            .auth
            .store
            .set("student:1", &json!("synthetic-student"), 0)?;
        let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
        mock.update(message(1, 1, "What should I review this week?"));
        tokio::time::timeout(Duration::from_secs(2), poll(&worker, &mut poller)).await??;
        wait_for_calls(&mock, "assistant-access", 1).await?;
        assert_eq!(mock.count("model"), 0);
        mock.update(message(2, 2, "/start"));
        poll(&worker, &mut poller).await?;
        assert_eq!(mock.last("SendMessage")["chat_id"], 2);
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .contains("Type your phone number")
        );
        if !shared_agent {
            mock.stall_access.store(true, Ordering::Relaxed);
        }
        mock.release_access.notify_one();
        if shared_agent {
            wait_for_calls(&mock, "model", 1).await?;
        } else {
            wait_for_calls(&mock, "assistant-access", 2).await?;
        }
        mock.update(message(3, 1, "Hello"));
        poll(&worker, &mut poller).await?;
        wait_for_calls(&mock, "SendMessage", 2).await?;
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .contains("busy")
        );

        mock.revoked_grant.store(true, Ordering::Relaxed);
        if shared_agent {
            mock.release_model.notify_one();
        } else {
            mock.release_access.notify_one();
        }
        settle_assistant(&worker, 1).await?;
        assert_eq!(mock.last("SendMessage")["chat_id"], 1);
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .starts_with("Sign in to Wartaq")
        );
        assert_eq!(mock.count("SendMessage"), 3);
        assert_eq!(mock.count("model"), usize::from(shared_agent));
        assert_eq!(mock.count("transcript"), 0);
        assert!(worker.auth.store.get("native-agent-context:1")?.is_none());
        task.abort();
    }
    Ok(())
}

#[tokio::test]
async fn help_mode_rejects_empty_catalog_and_waits_for_sign_in_without_hiding_outages() -> Result<()>
{
    let mock = Arc::new(Fixtures::default());
    let (worker, task) = assistant_worker(mock.clone(), false).await?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    worker
        .auth
        .store
        .set("teacher:1", &json!("synthetic-teacher"), 0)?;
    worker
        .auth
        .store
        .set("student:2", &json!("synthetic-student"), 0)?;
    worker
        .auth
        .store
        .set("student:3", &json!("synthetic-student"), 0)?;
    worker
        .auth
        .store
        .set("oauth-active:3", &json!("in-flight-state"), 0)?;
    worker
        .auth
        .store
        .set("student:4", &json!("synthetic-student"), 0)?;
    worker.auth.store.set("link:4", &json!(true), 0)?;
    mock.empty_catalog.store(true, Ordering::Relaxed);
    mock.access_outage.store(true, Ordering::Relaxed);
    for (chat, expected) in [
        (1, "Sign in to Wartaq"),
        (2, "The assistant is unavailable"),
        (3, "Finish signing in"),
        (4, "Finish signing in"),
    ] {
        mock.update(message(chat as i32, chat, "/help"));
        poll(&worker, &mut poller).await?;
        settle_assistant(&worker, chat as i64).await?;
        assert!(
            mock.last("SendMessage")["text"]
                .as_str()
                .unwrap()
                .starts_with(expected)
        );
    }
    assert_eq!(mock.count("assistant-access"), 1);
    assert_eq!(mock.count("model"), 0);
    assert_eq!(mock.count("transcript"), 0);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn signed_out_questions_open_the_existing_sign_in_flow() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    let (worker, task) = assistant_worker(mock.clone(), true).await?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    for (id, message_text) in [(1, "/help"), (2, "Who attended yesterday?")] {
        mock.update(message(id, 9, message_text));
        poll(&worker, &mut poller).await?;
        let reply = mock.last("SendMessage");
        let text = reply["text"].as_str().unwrap();
        assert!(text.contains("/linkaccount") && text.contains("/sharephone"));
        assert!(worker.auth.store.get("assistant-epoch:9")?.is_none());
    }
    assert_eq!(mock.count("model"), 0);
    assert_eq!(mock.count("assistant-access"), 0);
    task.abort();
    Ok(())
}

#[tokio::test]
async fn worker_binds_detached_agent_approval_to_message_and_mutates_once() -> Result<()> {
    let mock = Arc::new(Fixtures::default());
    mock.agent_catalog.store(true, Ordering::Relaxed);
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/teacher-mcp", post(mcp));
    let (url, task) = spawn(server.with_state(mock.clone())).await?;
    let mut worker = test_worker(&url, &url)?;
    worker.agent = Some(Arc::new(Agent::without_model()));
    worker
        .auth
        .store
        .set("teacher:9", &json!("synthetic-teacher"), 0)?;
    let mut poller = Poller::new(&worker.telegram, &worker.auth.store);
    mock.update(message(
        1,
        9,
        "Mark Synthetic Student present in Synthetic Course on 2026-11-23.",
    ));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 1).await?;
    let sent = mock.last("SendMessage");
    assert!(sent["text"].as_str().unwrap().contains("Synthetic Student"));
    let confirm = handle(sent, "Confirm");
    assert_eq!(mock.count("sync_attendance"), 0);
    mock.update(press(2, 9, 2, &confirm));
    poll(&worker, &mut poller).await?;
    assert_eq!(mock.count("sync_attendance"), 0);
    mock.update(press(3, 9, 1, &confirm));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 3).await?;
    assert_eq!(mock.count("sync_attendance"), 1);
    assert_eq!(
        mock.mark.lock().unwrap().as_ref().unwrap()["payload"]["date"],
        "2026-11-23"
    );
    mock.update(press(4, 9, 1, &confirm));
    poll(&worker, &mut poller).await?;
    wait_for_calls(&mock, "SendMessage", 4).await?;
    assert_eq!(mock.count("sync_attendance"), 1);
    task.abort();
    Ok(())
}

async fn wait_for_calls(mock: &Fixtures, method: &str, count: usize) -> Result<()> {
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        while mock.count(method) < count {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await?;
    Ok(())
}

async fn settle_assistant(worker: &Worker, chat: i64) -> Result<()> {
    tokio::time::timeout(Duration::from_secs(2), async {
        while worker.active_questions.claim(chat)?.is_none() {
            tokio::task::yield_now().await;
        }
        Ok(())
    })
    .await?
}

async fn assistant_worker(
    mock: Arc<Fixtures>,
    shared_agent: bool,
) -> Result<(Worker, tokio::task::JoinHandle<()>)> {
    let server = Router::new()
        .route("/bottest/{method}", post(telegram))
        .route("/api/telegram/student", post(student))
        .route("/api/telegram/teacher-mcp", post(mcp))
        .route("/mcp", post(mcp))
        .route("/api/telegram/conversations", post(transcript))
        .route("/v1/responses", post(model));
    let (url, task) = spawn(server.with_state(mock)).await?;
    let mut worker = test_worker(&url, &url)?;
    if shared_agent {
        worker.agent = Some(Arc::new(Agent::with_fixture(
            url.socket_addrs(|| None)?[0],
        )?));
    }
    Ok((worker, task))
}

fn test_worker(telegram: &Url, origin: &Url) -> Result<Worker> {
    let store = Storage::open(":memory:", &STANDARD.encode([71; 32]))?;
    worker_with_storage(telegram, origin, store)
}

fn worker_with_storage(telegram: &Url, origin: &Url, store: Storage) -> Result<Worker> {
    let auth = Auth::new(
        Arc::new(store),
        origin.clone(),
        origin.clone(),
        Some(SECRET.into()),
    )?;
    Ok(Worker {
        telegram: Telegram::new("test", telegram.clone())?,
        auth: Arc::new(auth),
        agent: None,
        webhook: None,
        active_questions: Arc::default(),
        busy_notices: Arc::default(),
    })
}

async fn spawn(router: Router) -> Result<(Url, tokio::task::JoinHandle<()>)> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let origin = format!("http://{}/", listener.local_addr()?).parse()?;
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Ok((origin, server))
}
