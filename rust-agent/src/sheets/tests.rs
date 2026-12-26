use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
};

use super::*;
use crate::{
    Agent, Backend, Confirmation, Context, Language, Name, Reply, Tool, attendance_matrix_tool,
};

const COURSE: &str = "10000000-0000-4000-8000-000000000001";
const DAY: &str = "2026-11-18";
const OTHER: &str = "2026-11-19";
const LAST: &str = "2026-11-20";

struct Source {
    admin: AtomicBool,
    revised: AtomicBool,
}

impl Backend for Source {
    fn current(&self) -> Result<()> {
        Ok(())
    }

    async fn catalog(&self) -> Result<Vec<Tool>> {
        let catalog: Value =
            serde_json::from_str(include_str!("../../../rust-sync/src/mcp_tool_catalog.json"))?;
        let mut tools = vec![serde_json::from_value(catalog["list_courses"].clone())?];
        if self.admin.load(Ordering::SeqCst) {
            tools.push(attendance_matrix_tool());
        }
        Ok(tools)
    }

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        match Name::parse(name) {
            Some(Name::ListCourses) => {
                Ok(json!([{"id":COURSE,"name":"Fixture Course","open":true}]))
            }
            Some(Name::GetCourseAttendanceMatrix) if self.admin.load(Ordering::SeqCst) => {
                assert_eq!(args["courseId"], COURSE);
                let version = if self.revised.load(Ordering::SeqCst) {
                    "new"
                } else {
                    "old"
                };
                Ok(
                    json!({"courseId": COURSE, "name":"Fixture Course", "positiveValue":"present",
                        "valueOptions":["present","absent","excused"],"columns":[DAY,OTHER,LAST],"rows":[
                        {"key":"Test  One", "values":[["present",version],["present","two"],["present","three"]]},
                        {"key":"Test Two", "values":[["absent","four"],null,["excused","five"]]},
                        {"key":"Test Dup", "values":[["present","six"],null,null]},
                        {"key":"Test Exc", "values":[["present","seven"],null,null]},
                    ]}),
                )
            }
            _ => Err("fixture access denied".into()),
        }
    }
}

fn strings(value: &str) -> Value {
    json!({"userEnteredValue":{"stringValue":value},"effectiveValue":{"stringValue":value}})
}

fn check(value: bool) -> Value {
    json!({"userEnteredValue":{"boolValue":value},"effectiveValue":{"boolValue":value},
        "dataValidation":{"condition":{"type":"BOOLEAN"},"strict":true}})
}

fn provider_grid() -> Value {
    let serial = NaiveDate::parse_from_str(DAY, "%Y-%m-%d")
        .unwrap()
        .signed_duration_since(NaiveDate::from_ymd_opt(1899, 12, 30).unwrap())
        .num_days();
    json!({"spreadsheetId":"FixtureWorkbook","properties":{"title":"Private Fixture"},
    "sheets":[{"properties":{"sheetId":7,"title":"Fixture Grid","sheetType":"GRID",
        "gridProperties":{"rowCount":50,"columnCount":20}},
        "data":[{"rowData":[
            {"values":[strings("Given"),strings("Family"),
                {"effectiveValue":{"numberValue":serial},"effectiveFormat":{"numberFormat":{"type":"DATE"}}},
                strings(OTHER),strings(OTHER),strings(LAST)]},
            {"values":[strings("Test"),strings("Two"),check(true),check(false),check(true),check(false)]},
            {"values":[strings(" Test  "),strings("One"),check(false),check(false),check(false),
                {"userEnteredValue":{"formulaValue":"=FALSE"},"effectiveValue":{"boolValue":false},"dataValidation":{"condition":{"type":"BOOLEAN"}}}]},
            {"values":[strings("Test"), strings("Dup"),check(false)]},
            {"values":[strings("Test"), strings("Dup"),check(false)]},
            {"values":[strings("Test"), strings("Exc"),check(false)]}
        ]}]},
        {"properties":{"sheetId":8,"title":"Fixture Review","sheetType":"GRID",
            "gridProperties":{"rowCount":50,"columnCount":4}},
            "data":[{"rowData":[{"values":[strings("name"),strings("date")]},
                {"values":[strings("Test Exc"),strings(DAY)]}]}]}
    ]})
}

#[derive(Clone)]
struct Fixture {
    grid: Arc<Mutex<Value>>,
    writes: Arc<Mutex<Vec<Value>>>,
    operations: Arc<Mutex<Vec<&'static str>>>,
    reorder_after_write: Arc<AtomicBool>,
    public_key: Vec<u8>,
}

async fn token_fixture(State(state): State<Fixture>, body: String) -> Json<Value> {
    let form: std::collections::BTreeMap<_, _> =
        url::form_urlencoded::parse(body.as_bytes()).collect();
    assert_eq!(form["grant_type"], JWT_GRANT);
    let (claims, signature) = form["assertion"].rsplit_once('.').unwrap();
    let (header, payload) = claims.split_once('.').unwrap();
    let decode =
        |part| serde_json::from_slice::<Value>(&URL_SAFE_NO_PAD.decode(part).unwrap()).unwrap();
    assert_eq!(
        decode(header),
        json!({"alg":"RS256","kid":"1234","typ":"JWT"})
    );
    let payload = decode(payload);
    assert_eq!(payload["aud"], TOKEN_URL);
    assert_eq!(payload["iss"], "synthetic@fixture.iam.gserviceaccount.com");
    assert_eq!(payload["scope"], SHEETS_SCOPE);
    assert_eq!(
        payload["exp"].as_i64().unwrap() - payload["iat"].as_i64().unwrap(),
        300
    );
    assert!(payload.get("sub").is_none());
    ring::signature::UnparsedPublicKey::new(
        &ring::signature::RSA_PKCS1_2048_8192_SHA256,
        state.public_key,
    )
    .verify(
        claims.as_bytes(),
        &URL_SAFE_NO_PAD.decode(signature).unwrap(),
    )
    .unwrap();
    Json(json!({"access_token":"fixture_token","token_type":"Bearer"}))
}

async fn read_fixture(
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
    State(state): State<Fixture>,
    headers: HeaderMap,
    Json(args): Json<Value>,
) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture_token");
    let mut depth = 0;
    for ch in query["fields"].chars() {
        match ch {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => continue,
        }
        assert!(
            depth >= 0,
            "unexpected closing parenthesis in Sheets fields"
        );
    }
    assert_eq!(depth, 0, "unclosed Sheets field selection");
    assert_eq!(
        args["dataFilters"],
        json!([{"gridRange":{"sheetId":7}},{"gridRange":{"sheetId":8}}])
    );
    state.operations.lock().unwrap().push("read");
    Json(state.grid.lock().unwrap().clone())
}

async fn write_fixture(
    State(state): State<Fixture>,
    headers: HeaderMap,
    Json(args): Json<Value>,
) -> StatusCode {
    assert_eq!(headers["authorization"], "Bearer fixture_token");
    state.operations.lock().unwrap().push("write");
    let mut grid = state.grid.lock().unwrap();
    let rows = grid["sheets"][0]["data"][0]["rowData"]
        .as_array_mut()
        .unwrap();
    for request in args["requests"].as_array().unwrap() {
        let start = &request["updateCells"]["start"];
        let row = start["rowIndex"].as_u64().unwrap() as usize;
        let column = start["columnIndex"].as_u64().unwrap() as usize;
        assert_eq!(
            *request,
            json!({"updateCells":{
                "start":{"sheetId":7,"rowIndex":row,"columnIndex":column},
                "rows":[{"values":[{"userEnteredValue":{"boolValue":true}}]}],
                "fields":"userEnteredValue"
            }})
        );
        assert_eq!(rows[row]["values"][column], check(false));
        rows[row]["values"][column] = check(true);
    }
    if state.reorder_after_write.load(Ordering::SeqCst) {
        rows.swap(1, 2);
    }
    state.writes.lock().unwrap().push(args);
    StatusCode::BAD_GATEWAY
}

async fn model_fixture(Json(request): Json<Value>) -> Json<Value> {
    let tools = request["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 4);
    assert!(
        !tools
            .iter()
            .any(|tool| tool["name"] == "apply_boolean_matrix")
    );
    let input = request["input"].as_array().unwrap();
    assert!(
        input
            .iter()
            .any(|item| item["content"].to_string().contains("app-to-Sheets"))
    );
    let step = input
        .iter()
        .filter(|item| item["type"] == "function_call_output")
        .count();
    let (name, args) = match step {
        0 => ("list_courses", json!({})),
        1 => ("get_course_attendance_matrix", json!({"courseId":COURSE})),
        2 => {
            assert!(!input.last().unwrap().to_string().contains("Test  One"));
            ("read_boolean_worksheet", json!({}))
        }
        3 => {
            assert!(!input.last().unwrap().to_string().contains("Test Two"));
            (
                "preview_boolean_matrix",
                json!({"checkedValue":"present","propose":true}),
            )
        }
        _ => panic!("unexpected model step"),
    };
    Json(
        json!({"status":"completed","output":[{"type":"function_call","call_id":format!("call_{step}"),"name":name,"arguments":args.to_string()}]}),
    )
}

async fn fixture() -> Result<(
    Sheets,
    Fixture,
    std::net::SocketAddr,
    tokio::task::JoinHandle<()>,
)> {
    let generated = std::process::Command::new("node")
        .args(["-e", "process.stdout.write(require('node:crypto').generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}))"])
        .output()?;
    assert!(generated.status.success());
    let credentials = Credentials::from_json(
        &json!({
            "type":"service_account", "client_email":"synthetic@fixture.iam.gserviceaccount.com",
            "private_key_id":"1234",
            "private_key":String::from_utf8(generated.stdout)?
        })
        .to_string(),
    )?;
    let fixture = Fixture {
        grid: Arc::new(Mutex::new(provider_grid())),
        writes: Arc::new(Mutex::new(Vec::new())),
        operations: Arc::new(Mutex::new(Vec::new())),
        reorder_after_write: Arc::new(AtomicBool::new(false)),
        public_key: credentials.key.public().as_ref().to_vec(),
    };
    let router = Router::new()
        .route("/token", post(token_fixture))
        .route(
            "/v4/spreadsheets/FixtureWorkbook:getByDataFilter",
            post(read_fixture),
        )
        .route(
            "/v4/spreadsheets/FixtureWorkbook:batchUpdate",
            post(write_fixture),
        )
        .route("/v1/responses", post(model_fixture))
        .with_state(fixture.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let address = listener.local_addr()?;
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let config = serde_json::from_value(json!({
        "spreadsheetId":"FixtureWorkbook","sheetId":7,"courseId":COURSE,
        "headerRow":1,"nameColumns":[1,2],"exceptions":[],"reviewSheetId":8
    }))?;
    let sheets = Sheets::new(
        config,
        credentials,
        format!("http://{address}/token").parse()?,
        format!("http://{address}/v4/spreadsheets/").parse()?,
    )?;
    Ok((sheets, fixture, address, task))
}

#[tokio::test]
async fn comparison_confirmation_and_live_readback() -> Result<()> {
    let (sheets, fixture, address, server) = fixture().await?;
    let mut agent = Agent::with_openai_fixture(address, "synthetic")?;
    agent.sheets = Some(Arc::new(sheets));
    let source = Source {
        admin: true.into(),
        revised: false.into(),
    };
    let outcome = agent
        .turn(
            &source,
            "Compare all attendance with Google Sheets for Fixture Course",
            Language::En,
            &mut Context::default(),
        )
        .await?;
    let Reply::Answer(text) = outcome.reply else {
        panic!("comparison must not offer approval")
    };
    assert!(text.contains("1 boxes to check"), "{text}");
    assert!(text.contains("1 existing checks to keep"), "{text}");
    assert!(text.contains("1 protected or excepted cells"), "{text}");
    assert!(text.contains("1 unmatched dates"), "{text}");
    let outcome = agent
        .turn(
            &source,
            "زامن الحضور مع الشيت لدورة Fixture Course",
            Language::Ar,
            &mut Context::default(),
        )
        .await?;
    let Reply::Approval { draft, text } = outcome.reply else {
        panic!("expected Arabic preview")
    };
    assert!(
        text.contains("أكّد") && text.contains("Fixture Grid"),
        "{text}"
    );
    assert!(fixture.writes.lock().unwrap().is_empty());

    source.admin.store(false, Ordering::SeqCst);
    assert!(matches!(
        agent
            .confirm_with_receipt(&source, draft.clone(), || panic!("scope revoked"))
            .await?,
        Confirmation::Unavailable
    ));
    source.admin.store(true, Ordering::SeqCst);

    source.revised.store(true, Ordering::SeqCst);
    assert!(matches!(
        agent
            .confirm_with_receipt(&source, draft.clone(), || Ok(()))
            .await?,
        Confirmation::Conflict { .. }
    ));
    source.revised.store(false, Ordering::SeqCst);

    fixture.grid.lock().unwrap()["sheets"][1]["data"][0]["rowData"]
        .as_array_mut()
        .unwrap()
        .push(json!({"values":[strings("Test One"),strings(DAY)]}));
    assert!(matches!(
        agent
            .confirm_with_receipt(&source, draft.clone(), || Ok(()))
            .await?,
        Confirmation::Conflict { .. }
    ));
    *fixture.grid.lock().unwrap() = provider_grid();
    assert!(fixture.writes.lock().unwrap().is_empty());
    assert!(
        agent
            .confirm_with_receipt(&source, draft.clone(), || Err("consumed".into()))
            .await
            .is_err()
    );
    assert!(fixture.writes.lock().unwrap().is_empty());

    let result = agent
        .confirm_with_receipt(&source, draft.clone(), || Ok(()))
        .await?;
    assert!(
        matches!(
            result,
            Confirmation::SheetReadback {
                expected: 1,
                verified: 1,
                ..
            }
        ),
        "{}",
        result.text(Language::En)
    );
    assert_eq!(fixture.writes.lock().unwrap().len(), 1);
    assert!(matches!(
        agent
            .confirm_with_receipt(&source, draft, || Ok(()))
            .await?,
        Confirmation::Conflict { .. }
    ));
    let outcome = agent
        .turn(
            &source,
            "Sync attendance with Google Sheets for Fixture Course",
            Language::En,
            &mut Context::default(),
        )
        .await?;
    assert!(matches!(outcome.reply, Reply::Answer(text) if text.contains("0 boxes to check")));
    server.abort();
    Ok(())
}

async fn saved_attendance() -> Result<Value> {
    Source {
        admin: true.into(),
        revised: false.into(),
    }
    .call("get_course_attendance_matrix", json!({"courseId":COURSE}))
    .await
}

#[tokio::test]
async fn automatic_sync_checks_present_and_reads_back_without_chat() -> Result<()> {
    let (sheets, fixture, _, server) = fixture().await?;
    let sync = AttendanceSheetSync { sheets };
    let matrix = saved_attendance().await?;
    assert_eq!(sync.course_id(), COURSE);
    assert_eq!(sync.sync(matrix.clone()).await?, 1);
    // The failed acknowledgement must not cause another write. The next sync
    // sees the saved checkbox and leaves the worksheet alone.
    assert_eq!(sync.sync(matrix).await?, 0);
    assert_eq!(
        *fixture.operations.lock().unwrap(),
        ["read", "write", "read", "read"]
    );
    let mut expected = provider_grid();
    expected["sheets"][0]["data"][0]["rowData"][2]["values"][2] = check(true);
    assert_eq!(*fixture.grid.lock().unwrap(), expected);
    server.abort();
    Ok(())
}

#[tokio::test]
async fn automatic_sync_rejects_malformed_or_wrong_course_inputs() -> Result<()> {
    let (sheets, fixture, _, server) = fixture().await?;
    let sync = AttendanceSheetSync { sheets };
    for (field, value) in [
        ("rows", json!("private source detail")),
        ("courseId", json!("10000000-0000-4000-8000-000000000002")),
        ("positiveValue", json!("absent")),
    ] {
        let mut matrix = saved_attendance().await?;
        matrix[field] = value;
        assert_eq!(
            sync.sync(matrix).await.unwrap_err(),
            "Invalid attendance source matrix"
        );
    }
    assert!(fixture.operations.lock().unwrap().is_empty());
    server.abort();
    Ok(())
}

#[tokio::test]
async fn automatic_sync_requires_readback_at_the_same_row_and_date() -> Result<()> {
    let (sheets, fixture, _, server) = fixture().await?;
    let sync = AttendanceSheetSync { sheets };
    fixture.reorder_after_write.store(true, Ordering::SeqCst);
    assert_eq!(
        sync.sync(saved_attendance().await?).await.unwrap_err(),
        "Attendance Sheets update could not be verified"
    );
    assert_eq!(
        *fixture.operations.lock().unwrap(),
        ["read", "write", "read"]
    );
    server.abort();
    Ok(())
}

#[tokio::test]
async fn automatic_sync_replans_the_remaining_changes_each_pass() -> Result<()> {
    let (sheets, fixture, _, server) = fixture().await?;
    let sync = AttendanceSheetSync { sheets };
    let mut matrix = saved_attendance().await?;
    matrix["columns"] = json!([DAY, OTHER]);
    let mut source_rows = Vec::new();
    let mut worksheet_rows = vec![json!({"values":[strings("Given"),strings("Family"),
        strings(DAY),strings(OTHER)]})];
    for index in 0..501 {
        let family = index.to_string();
        source_rows.push(json!({"key":format!("Fixture {family}"),
                "values":[["present","one"],["present","two"]]}));
        worksheet_rows.push(
            json!({"values":[strings("Fixture"),strings(&family),check(false),check(false)]}),
        );
    }
    matrix["rows"] = json!(source_rows);
    {
        let mut grid = fixture.grid.lock().unwrap();
        grid["sheets"][0]["properties"]["gridProperties"]["rowCount"] = json!(502);
        grid["sheets"][0]["data"][0]["rowData"] = json!(worksheet_rows);
    }
    assert_eq!(sync.sync(matrix.clone()).await?, 1_000);
    assert_eq!(sync.sync(matrix.clone()).await?, 2);
    assert_eq!(sync.sync(matrix).await?, 0);
    assert_eq!(
        *fixture.operations.lock().unwrap(),
        ["read", "write", "read", "read", "write", "read", "read"]
    );
    server.abort();
    Ok(())
}
