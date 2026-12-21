use std::sync::{Arc, Mutex};

use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
};
use base64::{Engine, engine::general_purpose::STANDARD};

use crate::storage::Storage;

use super::*;

const CHAT: &str = "101";
const WORKER_EPOCH: &str = "synthetic-worker";
const COURSE: &str = "10000000-0000-4000-8000-000000000001";
const STUDENT: &str = "10000000-0000-4000-8000-000000000002";
const ENROLLMENT: &str = "10000000-0000-4000-8000-000000000003";
const OLD_EVENT: &str = "10000000-0000-4000-8000-000000000004";
const DATE: &str = "2026-11-23";
const STUDENT_QUESTION: &str = "بدي حضور Demo Lina";

#[test]
fn quality_event_has_only_the_shared_observation_fields() -> Result<()> {
    let event = serde_json::to_value(QualityEvent::new(Observation {
        provider: "none".into(),
        model: "none".into(),
        version: "wartaq_agent_v1".into(),
        tools: vec!["list_courses".into()],
        signal: "ok".into(),
        intent: "courses".into(),
        tokens: None,
        elapsed_ms: 10,
        route: "deterministic".into(),
        features: vec!["language_en".into()],
        requests: 2,
        metered_requests: 1,
        input_tokens: 10,
        output_tokens: 5,
        cached_tokens: 0,
        cache_tracked_tokens: 0,
        reasoning_tokens: 3,
    }))?;
    assert_eq!(
        event,
        json!({
            "message": "wartaq_assistant_quality",
            "channel": "telegram",
            "provider": "none",
            "model": "none",
            "version": "wartaq_agent_v1",
            "tools": ["list_courses"],
            "signal": "ok",
            "intent": "courses",
            "tokens": null,
            "elapsed_ms": 10,
            "route": "deterministic",
            "features": ["language_en"]
        })
    );
    Ok(())
}

#[derive(Clone, Copy, Default)]
enum ServerOutcome {
    #[default]
    Saved,
    Conflict,
    Lost,
}

#[derive(Default)]
struct Fake {
    requests: Vec<(String, Value)>,
    writes: Vec<Value>,
    denied: bool,
    outcome: ServerOutcome,
}

fn catalog() -> Value {
    serde_json::from_str(include_str!("../../../rust-sync/src/mcp_tool_catalog.json")).unwrap()
}

async fn turn(agent: &Agent, auth: &Auth, question: &str) -> Result<Screen> {
    let verified = AssistantAccess::verify(auth, CHAT).await?;
    agent
        .respond(auth, CHAT, question, Language::En, WORKER_EPOCH, verified)
        .await
        .map(|(screen, _)| screen)
}

fn selected(name: &str, args: Value, step: usize) -> Json<Value> {
    Json(json!({"status":"completed","output":[{
        "type":"function_call", "call_id":format!("call_{step}"),
        "name":name, "arguments":args.to_string()
    }]}))
}

async fn fake_model(State(fake): State<Arc<Mutex<Fake>>>, Json(request): Json<Value>) -> Response {
    let mut fake = fake.lock().unwrap();
    let messages = request["input"].as_array().unwrap();
    let last = messages.last().unwrap();
    fake.requests.push(("model".into(), request.clone()));
    let tools = request["tools"].as_array().unwrap();
    assert!(
        !tools
            .iter()
            .any(|tool| tool["name"] == "reset_account_password")
    );
    assert!(!request.to_string().contains("private@example.invalid"));
    assert!(!request.to_string().contains("PRIVATE_NOTE"));
    let question = messages
        .iter()
        .rev()
        .find(|item| item["role"] == "user")
        .unwrap();
    if last["role"] == "user" {
        if last["content"] == "How do I take attendance?" {
            return selected(
                "show_guidance",
                json!({"topic":"attendance"}),
                messages.len(),
            )
            .into_response();
        }
        if last["content"] == STUDENT_QUESTION {
            return selected(
                "find_students",
                json!({"query":"Demo Lina"}),
                messages.len(),
            )
            .into_response();
        }
        return selected("list_courses", json!({}), messages.len()).into_response();
    }
    let data: Value = serde_json::from_str(last["output"].as_str().unwrap()).unwrap();
    if data["students"].is_array() {
        let student = &data["students"][0];
        return selected(
            "get_student_details",
            json!({
                "studentId":student["studentId"], "courseId":student["courses"][0]["courseId"]
            }),
            messages.len(),
        )
        .into_response();
    }
    if data["attendanceSummary"].is_object() {
        return selected("render_student_attendance", json!({}), messages.len()).into_response();
    }
    if data.is_array() {
        if question["content"] == "Download the Demo Recitation course report as XLSX" {
            return selected(
                "export_course_report",
                json!({"courseId": COURSE, "format":"xlsx"}),
                messages.len(),
            )
            .into_response();
        }
        let date = if question["content"].as_str().unwrap().starts_with("طيب") {
            "2026-11-24"
        } else {
            DATE
        };
        return selected(
            "get_course_attendance_view",
            json!({"courseId": COURSE, "date": date, "view":"session"}),
            messages.len(),
        )
        .into_response();
    }
    if tools.iter().any(|tool| tool["name"] == "sync_attendance") && data["session"].is_array() {
        let row = &data["session"][0];
        return selected(
            "sync_attendance",
            json!({"records":[{
                "event":{"payload":{"kind":"attendance","studentId":row["studentId"],
                    "enrollmentId":row["enrollmentId"],"date":data["date"],"status":"present"}},
                "expectedEventId":row["eventId"]
            }]}),
            messages.len(),
        )
        .into_response();
    }
    assert!(data["session"].is_array());
    assert!(tools.iter().any(|tool| tool["name"] == "render_session"));
    selected("render_session", json!({"view":"absent"}), messages.len()).into_response()
}

async fn fake_mcp(State(fake): State<Arc<Mutex<Fake>>>, Json(request): Json<Value>) -> Response {
    let mut fake = fake.lock().unwrap();
    let args = &request["params"]["arguments"];
    let name = request["params"]["name"].as_str().unwrap_or("catalog");
    fake.requests.push((name.into(), args.clone()));
    let result = if request["method"] == "tools/list" {
        let catalog = catalog();
        let mut names = vec![
            "list_courses",
            "find_students",
            "get_student_details",
            "get_course_attendance_view",
            "export_course_report",
            "reset_account_password",
        ];
        if !fake.denied {
            names.push("sync_attendance");
        }
        json!({"tools": names.iter().map(|name| &catalog[*name]).collect::<Vec<_>>()})
    } else {
        let content = match name {
            "list_courses" => {
                json!([{"id":COURSE,"name":"Demo Recitation","open":true,"email":"private@example.invalid"}])
            }
            "find_students" => json!({"total":1,"offset":0,"students":[{
                "studentId":STUDENT,"name":"Demo Lina","active":true,"courses":[{
                    "courseId":COURSE,"name":"Demo Recitation","active":true,"open":true,"enrollmentId":ENROLLMENT
                }]
            }]}),
            "get_student_details" => {
                assert_eq!(args["studentId"], STUDENT);
                assert_eq!(args["courseId"], COURSE);
                let summary = json!({"total":1,"present":0,"absent":1,"excused":0,"rate":0});
                json!({
                    "student":{"studentId":STUDENT,"name":"Demo Lina","email":"private@example.invalid"},
                    "courses":[{"courseId":COURSE,"name":"Demo Recitation","active":true,"open":true,
                        "enrollmentId":ENROLLMENT,"attendanceSummary":summary}],
                    "attendance":[{"date":DATE,"courseId":COURSE,"courseName":"Demo Recitation","inferred":true,"status":"absent"}],
                    "attendanceSummary":summary,"notes":[{"text":"PRIVATE_NOTE"}]
                })
            }
            "get_course_attendance_view" => json!({
                "course":{"id":COURSE,"name":"Demo Recitation","open":true},
                "date":args["date"],
                "session":[{"studentId":STUDENT,"enrollmentId":ENROLLMENT,"eventId":OLD_EVENT,"name":"Demo Lina","status":"absent","note":"PRIVATE_NOTE"}],
            }),
            "export_course_report" => {
                json!({"blob": STANDARD.encode(b"PK\x03\x04synthetic-workbook")})
            }
            "sync_attendance" => {
                fake.writes.push(args.clone());
                let records = args["records"].as_array().unwrap();
                assert_eq!(records.len(), 1);
                assert_eq!(records[0]["expectedEventId"], OLD_EVENT);
                let id = records[0]["event"]["id"].as_str().unwrap();
                assert!(
                    regex::Regex::new(r"^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$")
                        .unwrap()
                        .is_match(id)
                );
                match fake.outcome {
                    ServerOutcome::Lost => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
                    ServerOutcome::Conflict => {
                        json!({"outcomes":[{"id": records[0]["event"]["id"], "kind":"conflict", "current":null}]})
                    }
                    ServerOutcome::Saved => {
                        json!({"outcomes":[{"id": records[0]["event"]["id"], "kind":"saved", "current":null}]})
                    }
                }
            }
            _ => panic!("unexpected synthetic tool"),
        };
        json!({"structuredContent":content})
    };
    Json(json!({"jsonrpc":"2.0","id":request["id"],"result":result})).into_response()
}

async fn fake_student(
    State(fake): State<Arc<Mutex<Fake>>>,
    Json(request): Json<Value>,
) -> Json<Value> {
    assert_eq!(request["token"], "synthetic-student-grant");
    let action = request["action"].as_str().unwrap();
    fake.lock()
        .unwrap()
        .requests
        .push((action.into(), Value::Null));
    if action == "assistant-access" {
        return Json(json!({"ok":true}));
    }
    assert_eq!(action, "attendance");
    Json(
        json!({"student":{"name":"Demo Lina"},"attendance":[{"course":"Demo Recitation","date":DATE,"status":"excused"}]}),
    )
}

async fn server() -> Result<(Auth, Agent, Arc<Mutex<Fake>>, tokio::task::JoinHandle<()>)> {
    let fake = Arc::new(Mutex::new(Fake::default()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    let origin: url::Url = format!("http://{address}").parse()?;
    let app = Router::new()
        .route("/api/telegram/teacher-mcp", post(fake_mcp))
        .route("/api/telegram/student", post(fake_student))
        .route("/v1/responses", post(fake_model))
        .with_state(fake.clone());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let auth = Auth::new(
        Arc::new(Storage::open(":memory:", &STANDARD.encode([38; 32]))?),
        origin.clone(),
        origin.clone(),
        Some("synthetic-worker-secret".into()),
    )?;
    auth.store
        .set("teacher:101", &json!("synthetic-teacher-grant"), 0)?;
    auth.store
        .set("assistant-epoch:101", &json!(WORKER_EPOCH), 0)?;
    let agent = Agent::with_fixture(address)?;
    Ok((auth, agent, fake, task))
}

fn approval(screen: &Screen, position: usize) -> &Action {
    match &screen.rows[0][position] {
        Button::Choice(_, action) => action,
        _ => panic!("expected approval choice"),
    }
}

#[tokio::test]
async fn dated_followups_reread_current_scope_and_preserve_context_for_the_model() -> Result<()> {
    let (auth, agent, fake, server) = server().await?;
    let first = turn(
        &agent,
        &auth,
        "Who was absent from Demo Recitation on 2026-11-23?",
    )
    .await?;
    assert!(first.text.contains(DATE));
    assert!(first.text.contains("Demo Lina: Absent"));
    assert!(first.text.contains("Absent: 1"));
    let second = turn(&agent, &auth, "طيب ويوم ٢٠٢٦-١١-٢٤؟").await?;
    assert!(second.text.contains("2026-11-24"));
    assert!(second.text.contains("Demo Lina: غائب"));
    {
        let calls = &fake.lock().unwrap().requests;
        assert_eq!(
            calls
                .iter()
                .filter(|(name, _)| name != "catalog" && name != "model")
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>(),
            [
                "list_courses",
                "get_course_attendance_view",
                "list_courses",
                "get_course_attendance_view"
            ]
        );
    }
    // The next turn can refer to earlier questions without replaying the rows.
    turn(
        &agent,
        &auth,
        "Download the Demo Recitation course report as XLSX",
    )
    .await?;
    let calls = &fake.lock().unwrap().requests;
    assert!(
        calls
            .iter()
            .filter(|(name, _)| name == "model")
            .any(|(_, body)| {
                let input = body["input"].to_string();
                input.contains("Who was absent")
                    && input.contains("طيب ويوم")
                    && input.contains("as XLSX")
                    && !input.contains(OLD_EVENT)
            })
    );
    server.abort();
    Ok(())
}

#[tokio::test]
async fn student_report_delivers_only_plain_text_and_preserves_feedback() -> Result<()> {
    let (auth, agent, fake, server) = server().await?;
    let access = AssistantAccess::verify(&auth, CHAT).await?;
    let (answer, feedback) = agent
        .respond(
            &auth,
            CHAT,
            STUDENT_QUESTION,
            Language::En,
            WORKER_EPOCH,
            access,
        )
        .await?;
    server.abort();
    assert!(feedback.is_some());
    assert!(answer.document.is_none() && answer.rows.is_empty());
    for label in ["Demo Lina", "Demo Recitation", DATE, "غائب"] {
        assert!(answer.text.contains(label), "missing {label}");
    }
    for private in [
        STUDENT,
        ENROLLMENT,
        COURSE,
        "PRIVATE_NOTE",
        "private@example.invalid",
        "<",
    ] {
        assert!(!answer.text.contains(private));
    }
    let context = auth
        .get::<Value>(&key("context", CHAT))?
        .unwrap()
        .to_string();
    assert!(!context.contains("<article") && !context.contains(DATE));
    let fake = fake.lock().unwrap();
    assert!(fake.writes.is_empty());
    let calls: Vec<_> = fake
        .requests
        .iter()
        .map(|(name, _)| name.as_str())
        .filter(|name| *name != "catalog")
        .collect();
    assert_eq!(
        calls,
        [
            "model",
            "find_students",
            "model",
            "get_student_details",
            "model"
        ]
    );
    Ok(())
}

#[tokio::test]
async fn attendance_approval_survives_reload_and_consumes_exact_draft_once() -> Result<()> {
    let (auth, agent, fake, server) = server().await?;
    let request = "Mark Demo Lina present in Demo Recitation on 2026-11-23.";
    let review = turn(&agent, &auth, request).await?;
    assert!(
        review.text.contains("Demo Lina")
            && review.text.contains(DATE)
            && review.text.contains("Present")
    );
    let pending: Pending = auth.get(&key("pending", CHAT))?.unwrap();
    assert!(fake.lock().unwrap().writes.is_empty());
    let handler = Agent::without_model();
    let other = handler
        .confirm(&auth, "102", approval(&review, 0), Language::En)
        .await?;
    assert!(other.text.contains("expired"));
    let saved = handler
        .confirm(&auth, CHAT, approval(&review, 0), Language::En)
        .await?;
    assert!(saved.text.contains("Request submitted"), "{}", saved.text);
    let replay = handler
        .confirm(&auth, CHAT, approval(&review, 0), Language::En)
        .await?;
    assert!(replay.text.contains("expired"));
    assert_eq!(
        fake.lock().unwrap().writes.as_slice(),
        &[serde_json::to_value(pending.draft)?["args"].clone()]
    );

    let review = turn(&agent, &auth, request).await?;
    fake.lock().unwrap().outcome = ServerOutcome::Conflict;
    let result = handler
        .confirm(&auth, CHAT, approval(&review, 0), Language::En)
        .await?;
    assert!(result.text.contains("Attendance changed"));

    let review = turn(&agent, &auth, request).await?;
    fake.lock().unwrap().outcome = ServerOutcome::Lost;
    let result = handler
        .confirm(&auth, CHAT, approval(&review, 0), Language::En)
        .await?;
    let replay = handler
        .confirm(&auth, CHAT, approval(&review, 0), Language::En)
        .await?;
    assert_eq!(result.text, replay.text);
    assert!(replay.text.contains("outcome is unknown"));

    let review = turn(&agent, &auth, request).await?;
    let cancelled = handler
        .cancel(&auth, CHAT, approval(&review, 1), Language::En)
        .await?;
    assert!(cancelled.text.contains("Cancelled"));
    let replay = handler
        .confirm(&auth, CHAT, approval(&review, 0), Language::En)
        .await?;
    assert!(replay.text.contains("expired"));

    let review = turn(
        &agent,
        &auth,
        "سجل Demo Lina حاضرة في Demo Recitation بتاريخ 2026-11-23.",
    )
    .await?;
    assert!(review.text.contains("حاضر"));
    fake.lock().unwrap().denied = true;
    let denied = handler
        .confirm(&auth, CHAT, approval(&review, 0), Language::En)
        .await?;
    assert!(denied.text.contains("متاح"));
    assert_eq!(fake.lock().unwrap().writes.len(), 3);
    server.abort();
    Ok(())
}

#[tokio::test]
async fn student_tool_scope_and_report_delivery_keep_documents_and_grants_private() -> Result<()> {
    let (auth, agent, fake, server) = server().await?;
    let report = turn(
        &agent,
        &auth,
        "Download the Demo Recitation course report as XLSX",
    )
    .await?;
    let (name, bytes) = report.document.unwrap();
    assert_eq!(name, "course-report.xlsx");
    assert_eq!(bytes, b"PK\x03\x04synthetic-workbook");
    assert!(!fake.lock().unwrap().requests.iter().any(|(name, args)| {
        name == "model" && args.to_string().contains("synthetic-workbook")
    }));

    fake.lock().unwrap().requests.clear();
    auth.store
        .set("student:101", &json!("synthetic-student-grant"), 0)?;
    let show = turn(&Agent::without_model(), &auth, "Show my attendance").await?;
    assert!(show.text.contains("Excused: 1"));
    assert_eq!(
        fake.lock()
            .unwrap()
            .requests
            .iter()
            .map(|(name, _)| name.as_str())
            .collect::<Vec<_>>(),
        vec!["assistant-access", "attendance", "assistant-access"]
    );
    server.abort();
    Ok(())
}

#[tokio::test]
async fn legacy_approvals_bind_the_original_message_and_keep_uncertain_receipts() -> Result<()> {
    let (auth, agent, fake, server) = server().await?;
    let old_handle = "abcdefghijklmnopqrstuvwx";
    let callback = format!("agent:c:{old_handle}");
    let original = json!({"records":[{
        "event":{"id":"10000000-0000-4000-8000-000000000005","clientTime":"2026-11-23T12:00:00.000Z",
            "payload":{"kind":"attendance","studentId":STUDENT,"enrollmentId":ENROLLMENT,"date":DATE,"status":"present"}},
        "expectedEventId":OLD_EVENT
    }]});
    let grant = fingerprint(&auth.current_access(CHAT)?.unwrap());
    auth.store.set(
        &legacy_key("epoch", CHAT),
        &json!("legacy-epoch"),
        now()? + CONTEXT_TTL,
    )?;
    auth.store.set(&legacy_key("pending", CHAT), &json!({
        "handle":old_handle,"chat":CHAT,"user":101,"message":7,"grant":grant,"epoch":"legacy-epoch",
        "tool":"sync_attendance","args":original,"lang":"en"
    }), now()? + APPROVAL_TTL)?;
    auth.store.set(&legacy_key("context", CHAT), &json!({
        "grant":grant,"context":{"turns":[{"question":"Legacy question about Demo Recitation"}],"labels":{COURSE:"Demo Recitation"}}
    }), now()? + CONTEXT_TTL)?;
    let saved = serde_json::to_value(load_context(&auth, CHAT, &grant)?)?;
    assert_eq!(
        saved["turns"],
        json!(["Legacy question about Demo Recitation"])
    );
    let other = serde_json::to_value(load_context(&auth, CHAT, "other")?)?;
    assert_eq!(other["turns"], json!([]));
    let wrong = agent
        .legacy_callback(&auth, CHAT, 101, 8, &callback, Language::En)
        .await?;
    assert!(wrong.text.contains("expired"));
    assert!(fake.lock().unwrap().writes.is_empty());
    fake.lock().unwrap().outcome = ServerOutcome::Lost;
    let uncertain = agent
        .legacy_callback(&auth, CHAT, 101, 7, &callback, Language::En)
        .await?;
    let replay = agent
        .legacy_callback(&auth, CHAT, 101, 7, &callback, Language::En)
        .await?;
    assert!(uncertain.text.contains("outcome is unknown"));
    assert_eq!(replay.text, uncertain.text);
    assert_eq!(fake.lock().unwrap().writes.as_slice(), &[original]);
    server.abort();
    Ok(())
}

#[tokio::test]
async fn telegram_renders_navigation_and_uses_shared_private_input_reply() -> Result<()> {
    let (auth, agent, fake, server) = server().await?;
    let help = turn(&agent, &auth, "How do I take attendance?").await?;
    assert!(help.text.contains("/menu"));
    let private = turn(&agent, &auth, "password: synthetic").await?;
    assert!(private.text.contains("leave out any private links"));
    let calls = &fake.lock().unwrap().requests;
    assert_eq!(calls.iter().filter(|(name, _)| name == "model").count(), 1);
    assert!(
        calls
            .iter()
            .all(|(name, _)| name == "catalog" || name == "model")
    );
    assert!(
        calls
            .iter()
            .all(|(_, arg)| !arg.to_string().contains("password: synthetic"))
    );
    server.abort();
    Ok(())
}
