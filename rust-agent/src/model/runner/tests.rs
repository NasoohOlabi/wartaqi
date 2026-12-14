use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use axum::{Json, Router, extract::State, routing::post};
use tokio::{net::TcpListener, task::JoinHandle};

use super::*;
use crate::{Tool, openai::OpenAi};

const COURSE: &str = "10000000-0000-4000-8000-000000000001";

struct Records {
    calls: Mutex<Vec<(String, Value)>>,
    revoke_after_read: bool,
    narrowed: AtomicBool,
}

impl Records {
    fn new(revoke_after_read: bool) -> Self {
        Self {
            calls: Mutex::default(),
            revoke_after_read,
            narrowed: AtomicBool::new(false),
        }
    }
}

impl Backend for Records {
    fn current(&self) -> Result<()> {
        Ok(())
    }

    async fn catalog(&self) -> Result<Vec<Tool>> {
        let catalog: Value = serde_json::from_str(include_str!(
            "../../../../rust-sync/src/mcp_tool_catalog.json"
        ))?;
        if self.narrowed.load(Ordering::Relaxed) {
            return Ok(vec![serde_json::from_value(
                catalog["list_courses"].clone(),
            )?]);
        }
        [
            "list_courses",
            "get_course_attendance_view",
            "get_course_workflow",
            "export_course_report",
            "save_course",
        ]
        .into_iter()
        .map(|name| Ok(serde_json::from_value(catalog[name].clone())?))
        .collect()
    }

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        self.calls.lock().unwrap().push((name.into(), args.clone()));
        if self.revoke_after_read {
            self.narrowed.store(true, Ordering::Relaxed);
        }
        let course = json!({"id":COURSE,"name":"Demo Course","open":true});
        match name {
            "list_courses" => Ok(json!([course])),
            "get_course_attendance_view" => Ok(json!({
                "course":course,
                "date":args["date"],
                "session":[{"name":"Demo Salma", "status":"present","savedStatus":"present"}],
            })),
            "get_course_workflow" => Ok(json!({
                "course":course, "rows":[{"name":"Demo Salma","theory":82,"practical":91}],
            })),
            "export_course_report" if args["format"] == "xlsx" => {
                Ok(json!({"blob":"UEsDBGZpeHR1cmU="}))
            }
            _ => panic!("unexpected backend dispatch"),
        }
    }
}

#[derive(Clone, Copy)]
enum Transport {
    Chat,
    Responses,
}

enum Step {
    Sessions,
    Call(&'static str, Value),
    Answer(&'static str),
}

struct Fixture {
    transport: Transport,
    script: VecDeque<Step>,
    requests: Vec<Value>,
}

async fn provider(
    State(fixture): State<Arc<Mutex<Fixture>>>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let mut fixture = fixture.lock().unwrap();
    fixture.requests.push(body);
    let call_id = format!("call_{}", fixture.requests.len());
    let step = fixture
        .script
        .pop_front()
        .expect("unexpected provider request");
    let usage = json!({"input_tokens":10,"output_tokens":5,"total_tokens":15});
    Json(match (fixture.transport, step) {
        (Transport::Chat, Step::Sessions) => {
            let calls = ["2026-12-10","2026-12-11"].map(|date|json!({
                "id":"local_id","type":"function","function":{"name":"get_course_attendance_view",
                "arguments":json!({"courseId": COURSE, "date":date}).to_string()}
            }));
            json!({"choices":[{"message":{"role":"assistant","tool_calls":calls}}]})
        }
        (Transport::Responses, Step::Sessions) => unreachable!(),
        (Transport::Chat, Step::Call(name, args)) => json!({
            "choices":[{"message":{
                "role":"assistant", "tool_calls":[{"id":"local_id","type":"function",
                    "function":{"name":name,"arguments":args.to_string()}}],
            }}],
            "usage":usage,
        }),
        (Transport::Chat, Step::Answer(text)) => json!({
            "choices":[{"message":{"role":"assistant","content":text,"tool_calls":null}}],
            "usage":usage,
        }),
        (Transport::Responses, Step::Call(name, args)) => json!({
            "status":"completed", "usage":usage, "output":[
                {"type":"reasoning","id":format!("rs_{call_id}"),"encrypted_content":format!("opaque_{call_id}"),"summary":[]},
                {"type":"function_call","id":format!("fc_{call_id}"),"call_id":call_id,"name":name,"arguments":args.to_string()},
            ],
        }),
        (Transport::Responses, Step::Answer(text)) => json!({
            "status":"completed", "usage":usage, "output":[
                {"type":"message","role":"assistant","status":"completed","content":[
                    {"type":"output_text","text":text},
                ]},
            ],
        }),
    })
}

async fn fixture(
    transport: Transport,
    script: impl Into<VecDeque<Step>>,
) -> Result<(Model, Arc<Mutex<Fixture>>, JoinHandle<()>)> {
    let fixture = Arc::new(Mutex::new(Fixture {
        transport,
        script: script.into(),
        requests: Vec::new(),
    }));
    let router = Router::new()
        .route("/v1/chat/completions", post(provider))
        .route("/v1/responses", post(provider))
        .with_state(fixture.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let origin = format!("http://{}", listener.local_addr()?);
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let model = match transport {
        Transport::Chat => Model::configured(&origin, "fixture".into(), "fixture".into())?.unwrap(),
        Transport::Responses => Model::OpenAi(OpenAi::for_test(format!("{origin}/v1/responses"))),
    };
    Ok((model, fixture, server))
}

const NATURAL_ANSWER: &str = "سلمى حضرت الجمعة وعلامتها النظرية 82.";

#[tokio::test]
async fn both_transports_run_discovery_repair_and_multiple_current_reads() -> Result<()> {
    for transport in [Transport::Chat, Transport::Responses] {
        let (model, fixture, server) = fixture(
            transport,
            [
                Step::Call("list_courses", json!({})),
                Step::Call(
                    "get_course_attendance_view",
                    json!({"courseId": COURSE, "date":"Friday"}),
                ),
                Step::Call(
                    "get_course_attendance_view",
                    json!({"courseId": COURSE, "date":"2026-12-11"}),
                ),
                Step::Call("get_course_workflow", json!({"courseId": COURSE})),
                Step::Answer(NATURAL_ANSWER),
            ],
        )
        .await?;
        let backend = Records::new(false);
        let mut turn = Turn::new(&backend);
        let catalog = turn.catalog().await?;
        let available = catalog.iter().collect::<Vec<_>>();
        let mut context = Context::default();
        let reply = model
            .answer(
                "شوفلي وضع سلمى يوم الجمعة بالدورة وشو علامتها النظرية",
                NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
                Language::Ar,
                &mut context,
                &available,
                &mut turn,
                true,
            )
            .await
            .expect("grounded reply");
        server.abort();
        assert!(matches!(&reply, Reply::Answer(text) if text == NATURAL_ANSWER));
        let calls = backend.calls.lock().unwrap();
        assert_eq!(
            calls
                .iter()
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>(),
            [
                "list_courses",
                "get_course_attendance_view",
                "get_course_workflow"
            ]
        );
        assert_eq!(calls[1].1["date"], "2026-12-11");
        let observation = turn.observation.finish(&reply);
        assert_eq!(observation.tokens, Some(75));
        let fixture = fixture.lock().unwrap();
        assert_eq!(fixture.requests.len(), 5);
        let request = &fixture.requests[4];
        assert!(request["tools"].to_string().contains("get_course_workflow"));
        assert!(!request["tools"].to_string().contains("save_course"));
        if matches!(transport, Transport::Responses) {
            assert_eq!(observation.requests, 5);
            assert_eq!(observation.metered_requests, 5);
            assert_eq!(request["store"], false);
            assert_eq!(request["parallel_tool_calls"], false);
            let input = request["input"].as_array().unwrap();
            for (index, items) in input[2..].chunks_exact(3).enumerate() {
                let id = format!("call_{}", index + 1);
                assert_eq!(items[0]["encrypted_content"], format!("opaque_{id}"));
                assert_eq!(items[1]["call_id"], id);
                assert_eq!(items[2]["call_id"], id);
                assert_eq!(items[2]["type"], "function_call_output");
            }
            assert_eq!(input.len(), 14);
            assert!(
                input[7]["output"]
                    .as_str()
                    .unwrap()
                    .contains("Invalid arguments")
            );
        }
    }
    Ok(())
}

#[tokio::test]
async fn inline_report_requires_current_record_data_and_stops_after_success() -> Result<()> {
    let report =
        json!({"text":"Demo scores","html":"<article><p>Demo Salma scored 82.</p></article>"});
    let (model, fixture, server) = fixture(
        Transport::Responses,
        [
            Step::Call("list_courses", json!({})),
            Step::Call(REPORT_TOOL, report.clone()),
            Step::Call("get_course_workflow", json!({"courseId":COURSE})),
            Step::Call(REPORT_TOOL, json!({"text":"Demo","html":"<img src=x>"})),
            Step::Call(REPORT_TOOL, report),
        ],
    )
    .await?;
    let backend = Records::new(false);
    let mut turn = Turn::new(&backend);
    let catalog = turn.catalog().await?;
    let available = catalog.iter().collect::<Vec<_>>();
    let reply = model
        .answer(
            "Create an HTML report of the grades",
            NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
            Language::En,
            &mut Context::default(),
            &available,
            &mut turn,
            true,
        )
        .await;
    server.abort();
    assert!(matches!(reply, Some(Reply::InlineReport { html, .. }) if html.contains("Demo Salma")));
    assert_eq!(backend.calls.lock().unwrap().len(), 2);
    let fixture = fixture.lock().unwrap();
    assert_eq!(fixture.requests.len(), 5);
    for request in &fixture.requests {
        assert!(request["tools"].to_string().contains(REPORT_TOOL));
        assert!(!request["tools"].to_string().contains("save_course"));
    }
    assert!(
        fixture.requests[2]["input"]
            .to_string()
            .contains("Read the authorized records")
    );
    assert!(
        fixture.requests[4]["input"]
            .to_string()
            .contains("Invalid report")
    );
    Ok(())
}

#[tokio::test]
async fn discovery_only_answer_is_repaired_for_an_attendance_request() -> Result<()> {
    let (model, fixture, server) = fixture(
        Transport::Responses,
        [
            Step::Call("list_courses", json!({})),
            Step::Answer("Demo Course is open."),
            Step::Call(
                "get_course_attendance_view",
                json!({"courseId": COURSE, "date":"2026-12-11"}),
            ),
            Step::Answer("Demo Salma attended."),
        ],
    )
    .await?;
    let backend = Records::new(false);
    let mut turn = Turn::new(&backend);
    let catalog = turn.catalog().await?;
    let today = NaiveDate::from_ymd_opt(2026, 12, 12).unwrap();
    let question = "Which students attended yesterday?";
    let mut context = Context::default();
    turn.observation.request(question, today, &context);
    let reply = model
        .answer(
            question,
            today,
            Language::En,
            &mut context,
            &catalog.iter().collect::<Vec<_>>(),
            &mut turn,
            true,
        )
        .await;
    server.abort();
    assert!(matches!(reply, Some(Reply::Answer(answer)) if answer == "Demo Salma attended."));
    assert_eq!(fixture.lock().unwrap().requests.len(), 4);
    assert_eq!(backend.calls.lock().unwrap().len(), 2);
    Ok(())
}

#[tokio::test]
async fn report_request_repairs_a_plain_answer_without_repeating_reads() -> Result<()> {
    let (model, fixture, server) = fixture(
        Transport::Responses,
        [
            Step::Call(
                "get_course_attendance_view",
                json!({"courseId": COURSE, "date":"2026-12-11"}),
            ),
            Step::Answer("One student attended."),
            Step::Call(
                REPORT_TOOL,
                json!({"text":"One student attended.","html":"<p>Present <strong>1</strong></p>"}),
            ),
        ],
    )
    .await?;
    let backend = Records::new(false);
    let mut turn = Turn::new(&backend);
    let catalog = turn.catalog().await?;
    let reply = model
        .answer(
            "Show an HTML attendance report for December 11",
            NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
            Language::En,
            &mut Context::default(),
            &catalog.iter().collect::<Vec<_>>(),
            &mut turn,
            true,
        )
        .await;
    server.abort();
    assert!(matches!(reply, Some(Reply::InlineReport { .. })));
    assert_eq!(backend.calls.lock().unwrap().len(), 1);
    let fixture = fixture.lock().unwrap();
    assert_eq!(fixture.requests.len(), 3);
    assert!(
        fixture.requests[1]["input"]
            .to_string()
            .contains("effectiveCounts")
    );
    Ok(())
}

#[tokio::test]
async fn role_narrowing_blocks_observation_replay_to_the_provider() -> Result<()> {
    let (model, fixture, server) = fixture(
        Transport::Chat,
        [Step::Call(
            "get_course_workflow",
            json!({"courseId":COURSE}),
        )],
    )
    .await?;
    let backend = Records::new(true);
    let mut turn = Turn::new(&backend);
    let catalog = turn.catalog().await?;
    let available = catalog.iter().collect::<Vec<_>>();
    let reply = model
        .answer(
            "How are the grades looking?",
            NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
            Language::En,
            &mut Context::default(),
            &available,
            &mut turn,
            false,
        )
        .await;
    server.abort();
    assert!(matches!(reply, Some(Reply::Answer(answer)) if answer == denied(Language::En)));
    let fixture = fixture.lock().unwrap();
    assert_eq!(fixture.requests.len(), 1);
    assert!(
        !fixture.requests[0]["tools"]
            .to_string()
            .contains(REPORT_TOOL)
    );
    Ok(())
}

#[tokio::test]
async fn approval_and_workbook_finish_without_another_provider_call() -> Result<()> {
    let today = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
    for (question, name, args) in [
        (
            "Rename Demo Course to Demo Sunrise",
            "save_course",
            json!({
                "input": {"id":COURSE, "name":"Demo Sunrise"},
            }),
        ),
        (
            "Download an Excel workbook for Demo Course",
            "export_course_report",
            json!({
                "courseId": COURSE, "format": "xlsx",
            }),
        ),
    ] {
        let (model, fixture, server) = fixture(
            Transport::Responses,
            [
                Step::Call("list_courses", json!({})),
                Step::Call(name, args),
            ],
        )
        .await?;
        let backend = Records::new(false);
        let mut turn = Turn::new(&backend);
        let catalog = turn.catalog().await?;
        let available = catalog.iter().collect::<Vec<_>>();
        let reply = model
            .answer(
                question,
                today,
                Language::En,
                &mut Context::default(),
                &available,
                &mut turn,
                true,
            )
            .await;
        server.abort();
        let calls = backend.calls.lock().unwrap();
        if name == "save_course" {
            assert!(
                matches!(reply, Some(Reply::Approval { draft, .. }) if draft.name == Name::SaveCourse)
            );
            assert_eq!(calls.len(), 1);
        } else {
            assert!(matches!(reply, Some(Reply::Report(bytes)) if bytes == b"PK\x03\x04fixture"));
            assert_eq!(calls[1].0, "export_course_report");
        }
        let fixture = fixture.lock().unwrap();
        assert_eq!(fixture.requests.len(), 2);
        assert!(
            !fixture.requests[0]["tools"]
                .to_string()
                .contains(REPORT_TOOL)
        );
    }
    Ok(())
}

#[tokio::test]
async fn openai_repair_keeps_encrypted_tool_history_without_the_unsupported_answer() -> Result<()> {
    let (model, fixture, server) = fixture(
        Transport::Responses,
        [
            Step::Call("list_courses", json!({})),
            Step::Answer("An unsupported numeric assertion: 100%."),
            Step::Call("get_course_workflow", json!({"courseId": COURSE})),
            Step::Answer("Demo Salma scored 82 in theory."),
        ],
    )
    .await?;
    let backend = Records::new(false);
    let mut turn = Turn::new(&backend);
    let catalog = turn.catalog().await?;
    let available = catalog.iter().collect::<Vec<_>>();
    let question = "How are the grades looking in Demo Course?";
    let today = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
    let mut context = Context::default();
    turn.observation.request(question, today, &context);
    let reply = model
        .answer(
            question,
            today,
            Language::En,
            &mut context,
            &available,
            &mut turn,
            false,
        )
        .await;
    server.abort();
    assert!(
        matches!(reply, Some(Reply::Answer(answer)) if answer == "Demo Salma scored 82 in theory.")
    );
    let fixture = fixture.lock().unwrap();
    assert_eq!(fixture.requests.len(), 4);
    let last = fixture.requests.last().unwrap();
    assert_eq!(last["input"][2]["encrypted_content"], "opaque_call_1");
    assert_eq!(last["input"][3]["call_id"], "call_1");
    assert_eq!(last["input"][4]["call_id"], "call_1");
    assert_eq!(last["input"][5]["content"], REPAIR);
    assert_eq!(last["input"][6]["encrypted_content"], "opaque_call_3");
    assert_eq!(last["input"][7]["call_id"], "call_3");
    assert_eq!(last["input"][8]["call_id"], "call_3");
    assert!(
        !last["input"]
            .to_string()
            .contains("unsupported numeric assertion")
    );
    Ok(())
}

#[tokio::test]
async fn local_comparison_accepts_both_reads_in_one_step() -> Result<()> {
    let (model, fixture, server) = fixture(
        Transport::Chat,
        [
            Step::Sessions,
            Step::Call(
                REPORT_TOOL,
                json!({"text":"Two days", "html":"<p>Demo Salma attended both days.</p>"}),
            ),
        ],
    )
    .await?;
    let backend = Records::new(false);
    let mut turn = Turn::new(&backend);
    let catalog = turn.catalog().await?;
    let reply = model
        .answer(
            "Compare attendance on Dec 10 and 11 in a report",
            NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
            Language::En,
            &mut Context::default(),
            &catalog.iter().collect::<Vec<_>>(),
            &mut turn,
            true,
        )
        .await;
    server.abort();
    assert!(matches!(reply, Some(Reply::InlineReport { .. })));
    assert_eq!(backend.calls.lock().unwrap().len(), 2);
    let guard = fixture.lock().unwrap();
    let messages = guard.requests[1]["messages"].as_array().unwrap();
    let calls = &messages[messages.len() - 3]["tool_calls"];
    assert_ne!(calls[0]["id"], calls[1]["id"]);
    for (i, result) in messages[messages.len() - 2..].iter().enumerate() {
        assert_eq!(calls[i]["id"], result["tool_call_id"]);
    }
    Ok(())
}
