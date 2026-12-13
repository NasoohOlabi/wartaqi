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
const MAX_TOOL_OUTPUT: usize = 6 * 1024 * 1024;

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

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        if self.calls.fetch_add(1, Ordering::Relaxed) >= MAX_TOOL_CALLS
            || serde_json::to_vec(&args)?.len() > MAX_TOOL_INPUT
        {
            return Err("Assistant tool limit reached".into());
        }
        let expected = method(name).ok_or("Assistant tool unavailable")?;
        let session = self
            .open()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        let operation = mcp_tools::operation(&session.access, name, &args, session.year)
            .map_err(|_| "Invalid assistant tool arguments")?;
        if operation.method != expected
            || (expected == "POST"
                && (!self.confirming || self.write_attempted.swap(true, Ordering::Relaxed)))
        {
            return Err("Assistant write unavailable".into());
        }
        let result =
            mcp_operations::call(self.pool, self.origin, None, self.identity, operation).await;
        self.revalidate()
            .await
            .map_err(|_| "Assistant access unavailable")?;
        if serde_json::to_vec(&result)?.len() > MAX_TOOL_OUTPUT {
            return Err("Assistant tool result exceeds size limit".into());
        }
        let mut value = unwrap_result(result)?;
        if name == "get_account"
            && let Some(account) = value.get_mut("account").and_then(Value::as_object_mut)
        {
            account.remove("invitationProfile");
        }
        Ok(value)
    }
}

fn unwrap_result(result: Value) -> Result<Value> {
    if result["isError"] == true {
        return Err("Assistant tool failed".into());
    }
    if let Some(value) = result.get("structuredContent") {
        return Ok(value.clone());
    }
    let items = result["content"]
        .as_array()
        .ok_or("Missing assistant tool result")?;
    for item in items {
        if item["type"] == "resource"
            && item["resource"]["mimeType"].as_str()
                == Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
            && let Some(blob) = item["resource"]["blob"].as_str()
        {
            return Ok(json!({ "blob": blob }));
        }
    }
    for item in items {
        if item["type"] == "text"
            && let Some(text) = item["text"].as_str()
        {
            return Ok(serde_json::from_str(text).unwrap_or_else(|_| json!(text)));
        }
    }
    Err("Missing assistant tool result".into())
}
