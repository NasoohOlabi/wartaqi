use super::*;

const STUDENT: &str = "10000000-0000-4000-8000-000000000001";
const COURSE: &str = "10000000-0000-4000-8000-000000000002";
const ACCOUNT: &str = "10000000-0000-4000-8000-000000000003";
const ENROLLMENT: &str = "10000000-0000-4000-8000-000000000004";
const EVENT: &str = "10000000-0000-4000-8000-000000000005";

fn catalog() -> BTreeMap<String, Tool> {
    serde_json::from_str(include_str!("../../../rust-sync/src/mcp_tool_catalog.json")).unwrap()
}

#[test]
fn all_regular_tools_in_the_real_catalog_have_supported_schemas() {
    const PRIVATE: &[&str] = &[
        "complete_invitation_setup",
        "disable_account",
        "grant_account",
        "invite_accounts",
        "open_invitation_profile",
        "open_password_reset",
        "reset_account_password",
        "update_invitation_profile",
        "verify_account_phone",
    ];
    let tools = catalog();
    assert_eq!(tools.len() - PRIVATE.len(), 27);
    for (name, tool) in tools {
        let allowed = Allowed::from_tool(tool);
        if PRIVATE.contains(&name.as_str()) {
            assert!(allowed.is_none(), "{name}");
            continue;
        }
        let allowed = allowed.unwrap_or_else(|| panic!("missing real schema for {name}"));
        assert_eq!(allowed.name.wire(), name);
        let definition = allowed.model_definition();
        assert_eq!(definition["function"]["name"], name);
        assert!(
            schema::supported(&definition["function"]["parameters"], 0),
            "{name}"
        );
    }
}

#[test]
fn real_schemas_preserve_validations_and_hide_private_parameters() {
    let mut tools = catalog();
    for read in ["get_notebook", "get_attendance_summary", "get_admin_board"] {
        let allowed = Allowed::from_tool(tools.remove(read).unwrap()).unwrap();
        assert!(!allowed.name.write());
        assert!(allowed.validate(&json!({})).is_ok());
        assert!(allowed.validate(&json!({"accountId": ACCOUNT})).is_err());
    }
    let update = Allowed::from_tool(tools.remove("update_student").unwrap()).unwrap();
    let mut draft = json!({
        "studentId":STUDENT, "firstName":"New", "lastName":"Name", "group":"A",
        "location":null, "birthYear":2000,
        "expected":{"firstName":"Old","lastName":"Name","group":"A","location":null,"birthYear":2000}
    });
    assert!(update.validate(&draft).is_ok());
    draft["expected"]["group"] = json!("B");
    assert!(update.validate(&draft).is_err());
    draft["expected"]["group"] = json!("A");
    draft["whatsapp"] = Value::Null;
    assert!(update.validate(&draft).is_err());
    assert!(!update.model_definition().to_string().contains("whatsapp"));

    let export = Allowed::from_tool(tools.remove("export_course_report").unwrap()).unwrap();
    assert!(
        export
            .validate(
                &json!({"courseId": COURSE, "report":"grades", "columns":["theory","result"]})
            )
            .is_ok()
    );
    assert!(
        export
            .validate(&json!({"courseId": COURSE, "columns":["whatsapp"]}))
            .is_err()
    );
    assert!(
        export
            .validate(&json!({"courseId": COURSE, "from":"2026-02-30"}))
            .is_err()
    );
    let history = Allowed::from_tool(tools.remove("get_notebook_history").unwrap()).unwrap();
    assert!(
        history
            .validate(&json!({"courseId": "none", "kind":"note", "limit": 100}))
            .is_ok()
    );
    assert!(
        history
            .validate(&json!({"courseId": "none", "limit": 101}))
            .is_err()
    );
}

#[test]
fn notebook_projection_retains_effective_rows_and_removes_private_fields() {
    let result = safe_result(&json!({
        "teacher":{"id":ACCOUNT,"role":"administrator","name":"Admin"},
        "students":[{"studentId":STUDENT,"group":"","whatsapp":"0900000000","birthYear":2000}],
        "courses":[{"id":COURSE,"attendanceMinimum":70,"theoryMinimum":80}],
        "enrollments":[{"id":ENROLLMENT,"courseId":COURSE,"studentId":STUDENT,"notes":"Steady improvement",
                        "gradeDecisions":[{"result":"pass","note":"Reviewed","actor":ACCOUNT}]}],
        "attendance":[{"event":{"id":EVENT,"payload":{"status":"early"}},
                       "value":{"status":"present","date":"2026-12-01","studentId":STUDENT}},
                      {"event":null,"value":{"status":"absent","date":"2026-12-01"}}],
        "notes":[{"event":{"id":EVENT},"value":{"kind":"note","studentId":STUDENT,"date":"2026-12-01",
                   "text":"Progress\nMissed one assignment","tags":["review","homework"]}}],
        "unauthorizedNested":{"id":ACCOUNT},
        "summaryUrl":"https://wartaq.example/private"
    })).unwrap();
    assert_eq!(result["students"][0]["group"], "");
    assert_eq!(result["students"][0]["birthYear"], 2000);
    assert_eq!(result["courses"][0]["attendanceMinimum"], 70);
    assert_eq!(
        result["enrollments"][0]["gradeDecisions"][0]["note"],
        "Reviewed"
    );
    assert_eq!(result["attendance"][0]["event"]["id"], EVENT);
    assert_eq!(result["attendance"][1]["event"], Value::Null);
    assert_eq!(
        result["attendanceTotals"],
        json!({"present":1,"absent":1,"excused":0,"total":2})
    );
    assert_eq!(
        result["notes"][0]["value"]["tags"],
        json!(["review", "homework"])
    );
    assert_eq!(
        result["notes"][0]["value"]["text"],
        "Progress Missed one assignment"
    );
    assert_eq!(result["noteCount"], 1);
    let encoded = result.to_string();
    for private in [
        ACCOUNT,
        "whatsapp",
        "0900000000",
        "https:",
        "unauthorizedNested",
    ] {
        assert!(!encoded.contains(private), "{private}");
    }
}

#[test]
fn admin_board_preserves_counts_but_never_authentication_identifiers() {
    let result = safe_result(&json!({
        "accounts":[{"id":ACCOUNT,"authUserId":ACCOUNT,"name":"Ada","profileName":"Ada",
                     "role":"teacher","active":true,"expiresAt":"2027-01-01T12:00:00.000Z",
                     "verifiedPhone":"0900000000","studentId":STUDENT}],
        "students":[{"studentId":STUDENT,"active":false,"location":"Damascus"}],
        "pendingTeachers":[{"id":ENROLLMENT,"name":"Pending","phone":"0900000000"}]
    }))
    .unwrap();
    assert_eq!(
        result["accounts"][0]["expiresAt"],
        "2027-01-01T12:00:00.000Z"
    );
    assert_eq!(result["students"][0]["studentId"], STUDENT);
    assert_eq!(result["accounts"][0]["name"], "Ada");
    assert_eq!(result["accountCounts"]["byRole"]["teacher"]["active"], 1);
    let encoded = result.to_string();
    for private in [ACCOUNT, "0900000000", "verifiedPhone"] {
        assert!(!encoded.contains(private), "{private}");
    }
}

#[test]
fn report_rows_preserve_column_alignment_and_readable_coverage() {
    let row = json!(["Example", "0900000000", 92, "", "Pass"]);
    let result = safe_result(&json!({
        "course":{"id":COURSE, "name":"Seminar", "open":true},
        "columns":["firstName","whatsapp","theory","level","result"],
        "rows":vec![row; 2000]
    }))
    .unwrap();
    assert_eq!(
        result["columns"],
        json!(["firstName", "theory", "level", "result"])
    );
    let rows = result["rows"].as_array().unwrap();
    assert_eq!(rows[0], json!(["Example", 92, "", "Pass"]));
    assert!(rows.len() > 100);
    assert_eq!(result["rowCount"], 2000);
    assert_eq!(result["numericColumns"]["theory"]["count"], 2000);
    assert_eq!(
        result["numericColumns"]["theory"]["mean"].as_f64(),
        Some(92.0)
    );
    assert_eq!(
        result["coverage"]["rows"],
        json!({"total":2000,"returned":rows.len()})
    );
    assert!(!result.to_string().contains("0900000000"));
    assert!(result.to_string().len() < 32 * 1024);
}

#[test]
fn session_rows_do_not_reveal_incidental_note_fields() {
    let injected = json!({"kind":"note","studentId":STUDENT,
                          "date":"2026-12-01","text":"PRIVATE_NOTE","tags":["PRIVATE_NOTE"]});
    let result = safe_result(&json!({
        "course":{"id":COURSE,"name":"Seminar","open":true},
        "date":"2026-12-01", "sessionCounts":{"marked":1,"unmarked":0},
        "session":[{"studentId":STUDENT,"name":"Example","status":"present","savedStatus":"present",
                    "note":"PRIVATE_NOTE","notes":[injected],"payload":injected,"text":"PRIVATE_NOTE"}],
        "notes":[injected]
    })).unwrap();
    assert_eq!(result["session"][0]["studentId"], STUDENT);
    assert_eq!(result["session"][0]["status"], "present");
    assert!(!result.to_string().contains("PRIVATE_NOTE"));
    assert!(result.get("noteCount").is_none());
}

#[test]
fn coverage_continues_pages_without_skipping_omitted_rows() {
    let record = json!({
        "event":{"id":EVENT,"payload":{"kind":"note","studentId":STUDENT,"date":"2026-12-01","text":"d".repeat(900)}},
        "target":{"id":EVENT,"payload":{"kind":"note","studentId":STUDENT,"date":"2026-12-01","text":"d".repeat(900)}},
        "undone":true
    });
    let result =
        safe_result(&json!({"total":1000,"offset":100,"records":vec![record; 100]})).unwrap();
    let returned = result["records"].as_array().unwrap().len();
    assert!((1..100).contains(&returned));
    assert_eq!(result["coverage"]["records"]["nextOffset"], 100 + returned);
    let course = json!({"id": COURSE, "name":"Seminar", "open":true});
    assert!(safe_result(&json!([course.clone()])).unwrap().is_array());
    let list = safe_result(&json!(vec![course; 2000])).unwrap();
    assert_eq!(list["coverage"]["courses"]["total"], 2000);
    assert!(list["courses"].as_array().unwrap().len() > 30);
}
