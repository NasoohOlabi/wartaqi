use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

use super::{MAX_OBSERVATION, MAX_OBSERVATIONS, MAX_READS, STOP, Session};
use crate::{Allowed, Backend, Context, Name, Reply, Result, Turn, attendance, schema, tools};

const MAX_WORKBOOK: usize = 8 * 1024 * 1024;

impl Session<'_> {
    pub(super) async fn read(
        &mut self,
        tool: &Allowed,
        args: Value,
        context: &mut Context,
        turn: &mut Turn<'_, impl Backend>,
    ) -> std::result::Result<Value, &'static str> {
        if self.read_count >= MAX_READS || self.observation_bytes >= MAX_OBSERVATIONS {
            return Err(
                "The read limit was reached. Use the evidence already collected and describe its coverage.",
            );
        }
        tool.validate(&args).map_err(
            |_| "Invalid arguments. Check the function schema and retry with supported filters.",
        )?;
        let workbook = tool.name == Name::ExportCourseReport && args["format"] == "xlsx";
        if workbook {
            if !self.file || self.write {
                return Err("A workbook requires an explicit download or XLSX request.");
            }
            if !args["courseId"]
                .as_str()
                .is_some_and(|id| self.workbook_courses.contains(id))
            {
                return Err("Look up the requested course before exporting a workbook.");
            }
        }
        self.read_count += 1;
        let raw = turn.read(tool, args.clone()).await
            .map_err(|_| "The requested record is unavailable. Check the target or adjust the supported filters.")?;
        if workbook {
            let bytes =
                workbook_bytes(&raw).map_err(|_| "A valid workbook could not be generated.")?;
            self.terminal = Some(Reply::Report(bytes));
            return Ok(json!(STOP));
        }
        let safe = verified_observation(tool.name, &args, &raw)
            .map_err(|_| "The returned record could not be verified against the request.")?;
        let bytes = safe.to_string().len();
        if bytes > MAX_OBSERVATION || self.observation_bytes + bytes > MAX_OBSERVATIONS {
            return Err(
                "The observation exceeds the remaining size limit. Narrow the lookup or use an aggregate if available.",
            );
        }
        if self.file {
            let courses = if tool.name == Name::ListCourses {
                raw.as_array().map(Vec::as_slice).unwrap_or_default()
            } else {
                std::slice::from_ref(&raw["course"])
            };
            self.workbook_courses
                .extend(courses.iter().filter_map(|course| {
                    course["id"]
                        .as_str()
                        .filter(|id| schema::uuid(id))
                        .map(str::to_owned)
                }));
        }
        if self.write
            && tool.name == Name::GetCourseAttendanceView
            && args.get("view").is_none_or(|view| view == "session")
        {
            self.attendance_sources.push(raw);
        }
        tools::collect_labels(&safe, &mut self.labels, 0, "");
        tools::collect_labels(&safe, &mut context.labels, 0, "");
        self.reads.insert(tool.name);
        self.observation_bytes += bytes;
        Ok(safe)
    }
}

fn verified_observation(name: Name, args: &Value, raw: &Value) -> Result<Value> {
    let valid = match name {
        Name::GetMyAttendance => return attendance::model_own_result(raw),
        Name::GetCourseAttendanceView => {
            attendance::verify_read(args, raw)?;
            true
        }
        Name::ListCourses => raw.as_array().is_some_and(|courses| {
            courses.len() <= 10_000
                && courses.iter().all(|course| {
                    course["id"].as_str().is_some_and(schema::uuid)
                        && course["name"].as_str().is_some_and(tools::safe_label)
                        && course["open"].is_boolean()
                })
        }),
        Name::FindStudents => raw["students"].is_array() && raw["total"].as_u64().is_some(),
        Name::GetStudentDetails => raw["student"]["studentId"] == args["studentId"],
        Name::GetCourseWorkflow => {
            raw["course"]["id"] == args["courseId"] && raw["rows"].is_array()
        }
        Name::GetNotebookHistory => raw["records"].is_array() && raw["total"].as_u64().is_some(),
        Name::ExportCourseReport => {
            raw["course"]["id"] == args["courseId"]
                && raw["rows"].is_array()
                && raw["columns"].is_array()
        }
        _ => true,
    };
    if !valid {
        return Err("agent result differs from requested source".into());
    }
    tools::safe_result(raw)
        .filter(|value| !value.as_object().is_some_and(serde_json::Map::is_empty))
        .ok_or_else(|| "invalid agent tool result".into())
}

fn workbook_bytes(raw: &Value) -> Result<Vec<u8>> {
    let blob = raw["blob"].as_str().ok_or("agent report requires a file")?;
    if blob.len() > MAX_WORKBOOK.div_ceil(3) * 4 {
        return Err("agent report is too large".into());
    }
    let bytes = STANDARD.decode(blob)?;
    if bytes.len() > MAX_WORKBOOK || !bytes.starts_with(b"PK\x03\x04") {
        return Err("agent report is not a workbook".into());
    }
    Ok(bytes)
}
