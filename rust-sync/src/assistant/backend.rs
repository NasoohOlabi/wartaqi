use std::sync::{
    OnceLock,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

use axum::http::StatusCode;
use deadpool_postgres::Pool;
use serde_json::{Value, json};
use wartaq_agent::{Backend, Result, Tool};

use crate::{
    mcp_operations::{self, BrowserSession, Identity, Session},
    mcp_tools,
};

const MAX_TOOL_CALLS: usize = 16;
const MAX_TOOL_INPUT: usize = 32 * 1024;
const MAX_STRUCTURED_OUTPUT: usize = 64 * 1024 * 1024;
// Match the agent's 8 MiB decoded workbook limit.
const MAX_WORKBOOK: usize = (8usize * 1024 * 1024).div_ceil(3) * 4;

pub(super) struct Browser<'a> {
    pool: &'a Pool,
    origin: &'a str,
    identity: Identity<'a>,
    confirming: bool,
    unavailable: OnceLock<StatusCode>,
    write_attempted: AtomicBool,
    calls: AtomicUsize,
}

impl<'a> Browser<'a> {
    pub(super) fn new(
        pool: &'a Pool,
        origin: &'a str,
        session: &'a BrowserSession,
        confirming: bool,
    ) -> Self {
        Self {
            pool,
            origin,
            identity: Identity::Browser(session),
            confirming,
            unavailable: OnceLock::new(),
            write_attempted: AtomicBool::new(false),
            calls: AtomicUsize::new(0),
        }
    }

    async fn open(&self) -> super::HttpResult<Session> {
        if let Some(&status) = self.unavailable.get() {
            return Err(status);
        }
        let error = match mcp_operations::open(self.pool, self.identity).await {
            Ok(Some(session)) => return Ok(session),
            Ok(None) => StatusCode::UNAUTHORIZED,
            Err(_) => StatusCode::SERVICE_UNAVAILABLE,
        };
        // A failed lookup must stay retryable. The browser treats a 401 as revocation.
        Err(*self.unavailable.get_or_init(|| error))
    }

    pub(super) async fn revalidate(&self) -> super::HttpResult<()> {
        self.open().await.map(|_| ())
    }

    async fn preserve_student_phone(&self, args: &mut Value) -> Result<()> {
        let student_id = args["studentId"]
            .as_str()
            .filter(|id| crate::ledger::valid_uuid(id))
            .ok_or("Invalid assistant student")?;
        if !args["expected"].is_object() {
            return Err("Missing assistant student comparison".into());
        }
        let Identity::Browser(session) = self.identity else {
            return Err("Assistant access unavailable".into());
        };
        let mut db = self
            .pool
            .get()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        let tx = db
            .transaction()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        let grant = session
            .authorize(&tx)
            .await
            .map_err(|_| "Assistant access unavailable")?
            .filter(|grant| !grant.is_student() && grant.can_write())
            .ok_or("Assistant access unavailable")?;
        let row = tx
            .query_opt(
                "SELECT whatsapp FROM students WHERE active AND id = $1::text::uuid
                 AND ($2::boolean OR teacher_id = $3::text::uuid)",
                &[&student_id, &grant.is_admin(), &grant.id()],
            )
            .await
            .map_err(|_| "Assistant student lookup failed")?
            .ok_or("Invalid assistant student")?;
        let phone: Option<String> = row.get(0);
        tx.commit()
            .await
            .map_err(|_| "Assistant student lookup failed")?;
        // The MCP write still compares all expected fields under its own row lock.
        // A phone change after this lookup causes a conflict or denial.
        args["whatsapp"] = json!(phone);
        args["expected"]["whatsapp"] = json!(phone);
        Ok(())
    }
}

// Keep browser credentials and account administration outside the assistant catalog.
// The role-specific catalog and dispatcher still validate each exposed tool.
pub(super) fn method(name: &str) -> Option<&'static str> {
    match name {
        "get_account"
        | "get_profile"
        | "get_my_attendance"
        | "list_courses"
        | "find_students"
        | "get_student_details"
        | "get_course_attendance_view"
        | "get_course_workflow"
        | "get_notebook"
        | "get_attendance_summary"
        | "get_admin_board"
        | "get_notebook_history"
        | "export_course_report" => Some("GET"),
        "update_profile"
        | "update_student"
        | "sync_attendance"
        | "sync_student"
        | "append_events"
        | "save_student"
        | "create_student_in_course"
        | "save_course"
        | "set_course_status"
        | "set_course_thresholds"
        | "save_enrollment"
        | "save_grades"
        | "save_grade_decision"
        | "set_handbook_received" => Some("POST"),
        _ => None,
    }
}

impl Backend for Browser<'_> {
    fn current(&self) -> Result<()> {
        if self.unavailable.get().is_some() {
            return Err("Assistant access unavailable".into());
        }
        Ok(())
    }

    async fn catalog(&self) -> Result<Vec<Tool>> {
        let session = self
            .open()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        let mut tools = Vec::new();
        for item in mcp_tools::discovery(&session.access, session.year) {
            let name = item["name"].as_str().ok_or("Invalid tool catalog")?;
            if method(name).is_some() {
                tools.push(Tool {
                    name: name.into(),
                    description: item["description"]
                        .as_str()
                        .ok_or("Invalid tool catalog")?
                        .into(),
                    input_schema: item["inputSchema"].clone(),
                });
            }
        }
        Ok(tools)
    }

    async fn call(&self, name: &str, mut args: Value) -> Result<Value> {
        if self.calls.fetch_add(1, Ordering::Relaxed) >= MAX_TOOL_CALLS
            || serde_json::to_vec(&args)?.len() > MAX_TOOL_INPUT
        {
            return Err("Assistant tool limit reached".into());
        }
        let expected = method(name).ok_or("Assistant tool unavailable")?;
        if !safe_arguments(name, &args) {
            return Err("Protected assistant tool arguments".into());
        }
        let session = self
            .open()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        if expected == "POST"
            && (!self.confirming || self.write_attempted.swap(true, Ordering::Relaxed))
        {
            return Err("Assistant write unavailable".into());
        }
        if name == "update_student" {
            self.preserve_student_phone(&mut args).await?;
        }
        let operation = mcp_tools::operation(&session.access, name, &args, session.year)
            .map_err(|_| "Invalid assistant tool arguments")?;
        if operation.method != expected {
            return Err("Assistant tool unavailable".into());
        }
        let result =
            mcp_operations::call(self.pool, self.origin, None, self.identity, operation).await;
        self.revalidate()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        let workbook = name == "export_course_report" && args["format"] == "xlsx";
        Ok(assistant_result(
            name,
            &args,
            unwrap_result(result, workbook)?,
        ))
    }
}

fn safe_arguments(name: &str, args: &Value) -> bool {
    fn no_private_fields(value: &Value) -> bool {
        match value {
            Value::Object(object) => object.iter().all(|(key, value)| {
                !matches!(
                    key.as_str(),
                    "whatsapp"
                        | "expectedWhatsapp"
                        | "phone"
                        | "phoneConfirmed"
                        | "authUserId"
                        | "edit"
                        | "editTime"
                        | "expectedRevision"
                ) && no_private_fields(value)
            }),
            Value::Array(values) => values.iter().all(no_private_fields),
            _ => true,
        }
    }
    no_private_fields(args)
        && (name != "update_profile" || args["input"]["image"].is_null())
        && (name != "export_course_report"
            || args["columns"]
                .as_array()
                .is_none_or(|columns| columns.iter().all(|column| column != "whatsapp")))
}

fn assistant_result(name: &str, args: &Value, mut value: Value) -> Value {
    match name {
        "get_account" => {
            let account = &value["account"];
            json!({"account":{
                "name":account["name"], "role":account["role"], "canRead":account["canRead"],
                "canWrite":account["canWrite"], "expiresAt":account["expiresAt"]
            }})
        }
        "get_profile" => json!({"name":value["name"], "hasImage":value["image"].is_string()}),
        "update_profile" => {
            let mut profile = json!({"name":value["name"]});
            if value.get("image") == Some(&Value::Null) {
                profile["image"] = Value::Null;
            }
            profile
        }
        "sync_student" => {
            // Receipt validation checks the response shape, without needing the phone value.
            if let Some(phone) = value.get_mut("currentWhatsapp") {
                *phone = Value::Null;
            }
            if let Some(profile) = value.get_mut("profile").and_then(Value::as_object_mut) {
                profile.remove("whatsapp");
            }
            value
        }
        "save_student" | "create_student_in_course" => {
            let student = if name == "save_student" {
                &args["input"]
            } else {
                &args["input"]["student"]
            };
            let matches_id = |entry: &&Value| {
                entry["studentId"]
                    .as_str()
                    .zip(student["studentId"].as_str())
                    .is_some_and(|(saved, requested)| saved.eq_ignore_ascii_case(requested))
            };
            let students: Vec<_> = value["students"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(matches_id)
                .map(|entry| json!({"studentId":entry["studentId"]}))
                .collect();
            json!({"students":students})
        }
        _ => value,
    }
}

fn unwrap_result(mut result: Value, workbook: bool) -> Result<Value> {
    if result["isError"] == true {
        return Err("Assistant tool failed".into());
    }
    if let Some(value) = result
        .as_object_mut()
        .and_then(|result| result.remove("structuredContent"))
    {
        if serde_json::to_vec(&value)?.len() > MAX_STRUCTURED_OUTPUT {
            return Err("Assistant tool result exceeds size limit".into());
        }
        return Ok(value);
    }
    let items = result["content"]
        .as_array()
        .ok_or("Missing assistant tool result")?;
    for item in items {
        if workbook
            && item["type"] == "resource"
            && item["resource"]["mimeType"].as_str()
                == Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
            && let Some(blob) = item["resource"]["blob"].as_str()
        {
            return if blob.len() <= MAX_WORKBOOK {
                Ok(json!({ "blob": blob }))
            } else {
                Err("Assistant workbook exceeds size limit".into())
            };
        }
    }
    for item in items {
        if item["type"] == "text"
            && let Some(text) = item["text"].as_str()
        {
            if text.len() > MAX_STRUCTURED_OUTPUT {
                return Err("Assistant tool result exceeds size limit".into());
            }
            return Ok(serde_json::from_str(text)?);
        }
    }
    Err("Missing assistant tool result".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_tools::{Access, Role};

    fn access(role: Role) -> Access {
        Access {
            role,
            read_scope: true,
            write_scope: true,
            can_read: true,
            can_write: true,
            ready: true,
            invitation: true,
            user_id: "synthetic".into(),
            name: "Synthetic account".into(),
        }
    }

    #[test]
    fn browser_inventory_uses_role_filtered_real_mcp_discovery() {
        for role in [Role::Student, Role::Teacher, Role::Administrator] {
            let access = access(role);
            let catalog = mcp_tools::discovery(&access, 2026);
            let names: Vec<_> = catalog
                .iter()
                .filter_map(|tool| tool["name"].as_str().filter(|name| method(name).is_some()))
                .collect();
            let expected = match role {
                Role::Student => 4,
                Role::Teacher => 13,
                Role::Administrator => 26,
            };
            assert_eq!(names.len(), expected, "{names:?}");
            for name in ["get_notebook", "get_attendance_summary", "get_admin_board"] {
                let expected = role != Role::Student
                    && (name != "get_admin_board" || role == Role::Administrator);
                assert_eq!(names.contains(&name), expected);
                assert_eq!(
                    mcp_tools::operation(&access, name, &json!({}), 2026)
                        .ok()
                        .map(|op| op.method),
                    expected.then_some("GET"),
                );
            }
        }
        for name in [
            "complete_invitation_setup",
            "open_invitation_profile",
            "open_password_reset",
            "update_invitation_profile",
            "invite_accounts",
            "grant_account",
            "disable_account",
            "verify_account_phone",
            "reset_account_password",
        ] {
            assert_eq!(method(name), None);
        }
    }

    #[test]
    fn assistant_backend_rejects_contact_arguments_and_private_payloads() {
        assert!(!safe_arguments(
            "save_student",
            &json!({"input":{"whatsapp":null}})
        ));
        assert!(!safe_arguments(
            "update_student",
            &json!({"expected":{"whatsapp":null}})
        ));
        assert!(!safe_arguments(
            "update_student",
            &json!({"edit":{"time":"2026-12-01T10:00:00Z"}})
        ));
        assert!(!safe_arguments(
            "export_course_report",
            &json!({"columns":["whatsapp"]})
        ));
        assert!(safe_arguments(
            "export_course_report",
            &json!({"columns":["theory"]})
        ));
        assert!(!safe_arguments(
            "update_profile",
            &json!({"input":{"image":"data:image/png;base64,YQ=="}})
        ));
        let account = json!({"account":{"id":"private-id","name":"Example","role":"teacher","canRead":true,
                                       "temporaryPasswordLogin":{"phone":"0900000000"}}});
        let account = assistant_result("get_account", &json!({}), account);
        assert_eq!(account["account"]["role"], "teacher");
        assert!(!account.to_string().contains("private-id"));
        assert!(!account.to_string().contains("0900000000"));

        let blob = json!({"content":[{"type":"resource","resource":{
            "mimeType":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "blob":"synthetic-workbook"
        }}]});
        assert!(unwrap_result(blob.clone(), false).is_err());
        assert_eq!(
            unwrap_result(blob, true).unwrap()["blob"],
            "synthetic-workbook"
        );
        assert!(
            unwrap_result(
                json!({"content":[{"type":"text","text":"https://wartaq.example/private"}]}),
                false
            )
            .is_err()
        );
    }
}
