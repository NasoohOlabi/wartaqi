use super::*;
use axum::routing::post;

const QUESTION: &str = "بدي حضور Assistant Learner";
const FOLLOWUP: &str = "Show the date in a compact HTML card.";

// Use the IDs returned by real, authorized MCP reads. The fixture never gets
// database access and cannot answer the follow-up from the previous report.
async fn provider(Json(request): Json<Value>) -> Json<Value> {
    assert_eq!(request["store"], false);
    let input = request["input"].as_array().unwrap();
    let question = input
        .iter()
        .rev()
        .find(|item| item["role"] == "user")
        .unwrap();
    let followup = question["content"] == FOLLOWUP;
    if followup {
        assert!(request["input"].to_string().contains(QUESTION));
    }
    let outputs: Vec<Value> = input
        .iter()
        .filter(|item| item["type"] == "function_call_output")
        .map(|item| serde_json::from_str(item["output"].as_str().unwrap()).unwrap())
        .collect();
    let (name, args) = match outputs.as_slice() {
        [] => {
            // Only the user's prior question can carry over, not its marks or HTML.
            let history = input.iter().filter(|item| item["role"] != "system");
            for item in history {
                let text = item["content"].as_str().unwrap();
                assert!(!text.contains("2026-12-01") && !text.contains("<article"));
            }
            ("find_students", json!({"query":"Assistant Learner"}))
        }
        [directory] => {
            let student = &directory["students"][0];
            assert_eq!(student["courses"][0]["name"], "Assistant Alpha");
            (
                "get_student_details",
                json!({
                    "studentId":student["studentId"], "courseId": student["courses"][0]["courseId"]
                }),
            )
        }
        [_, details] => {
            assert_eq!(details["attendanceSummary"]["present"], 1);
            assert_eq!(details["attendance"][0]["date"], "2026-12-01");
            if followup {
                (
                    "render_html",
                    json!({
                        "summary":"Present on 2026-12-01",
                        "html":"<article><strong>2026-12-01</strong><script>untrusted()</script></article>"
                    }),
                )
            } else {
                ("render_student_attendance", json!({}))
            }
        }
        _ => panic!("unexpected report step"),
    };
    Json(json!({"status":"completed","output":[{
        "type":"function_call","call_id":format!("call_{}",outputs.len()),
        "name":name,"arguments":args.to_string()
    }]}))
}

pub(super) async fn round_trip(pool: &Pool, teacher: &str, second_token: &str, learner: &str) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let agent = Agent::with_openai_fixture(listener.local_addr().unwrap(), "fixture").unwrap();
    let fixture = Router::new().route("/v1/responses", post(provider));
    let server = tokio::spawn(async move { axum::serve(listener, fixture).await.unwrap() });
    let route = router(pool.clone(), ORIGIN, Arc::from(SECRET), agent, None);
    let db = pool.get().await.unwrap();
    let id: String = db
        .query_one("SELECT gen_random_uuid()::text", &[])
        .await
        .unwrap()
        .get(0);
    let open = || json!({"action":"open","conversationId":id});
    for (revision, question) in [QUESTION, FOLLOWUP].into_iter().enumerate() {
        let mut ask = ask_for(&id, question);
        ask["revision"] = json!(revision);
        let answer = send(&route, request(&ask, teacher, teacher), StatusCode::OK).await;
        assert_eq!(answer["kind"], "answer");
        let text = answer["text"].as_str().unwrap();
        let html = answer["html"].as_str().expect("missing inline report");
        assert!(text.contains("2026-12-01") && !text.contains('<'));
        assert!(!answer["chat"]["preview"].as_str().unwrap().contains('<'));
        assert!(answer.get("approvalId").is_none());
        assert!(ledger::valid_uuid(answer["feedbackId"].as_str().unwrap()));
        if revision == 0 {
            for value in ["Assistant Learner", "Assistant Alpha", "2026-12-01", "حاضر"] {
                assert!(html.contains(value));
            }
        } else {
            assert_eq!(html, "<article><strong>2026-12-01</strong></article>");
        }
        let opened = history(&route, open(), second_token, teacher, StatusCode::OK).await;
        let messages = &opened["messages"];
        assert!(messages[revision * 2].get("html").is_none());
        let saved = &messages[revision * 2 + 1];
        for field in ["kind", "text", "html", "feedbackId"] {
            assert_eq!(saved[field], answer[field]);
        }
    }
    server.abort();
    history(&route, open(), learner, learner, StatusCode::NOT_FOUND).await;
    let context: Value = db
        .query_one(
            "SELECT context FROM assistant_chats WHERE id = $1::text::uuid",
            &[&id],
        )
        .await
        .unwrap()
        .get(0);
    assert!(!context.to_string().contains("<article"));
    let observations = db.query(
        "SELECT version, tools, features FROM assistant_quality_events WHERE chat_id = $1::text::uuid", &[&id],
    ).await.unwrap();
    assert_eq!(observations.len(), 2);
    for row in observations {
        assert_eq!(row.get::<_, String>(0), "wartaq_agent_v4");
        assert_eq!(
            row.get::<_, Vec<String>>(1),
            ["find_students", "get_student_details"]
        );
        assert!(
            row.get::<_, Vec<String>>(2)
                .iter()
                .any(|label| label == "report")
        );
    }
    history(
        &route,
        json!({"action":"delete","conversationId":id,"revision":2}),
        teacher,
        teacher,
        StatusCode::OK,
    )
    .await;
}
