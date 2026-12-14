use std::collections::BTreeMap;

use chrono::{SecondsFormat, Utc};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{Result, Tool};

use super::{Language, MAX_LABELS, bounded, has_private_input, matches, schema};

mod projection;
pub(super) use projection::safe_result;

#[cfg(test)]
mod tests;

pub(super) type Labels = BTreeMap<String, String>;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Name {
    GetAccount,
    GetProfile,
    GetMyAttendance,
    ListCourses,
    FindStudents,
    GetStudentDetails,
    GetCourseAttendanceView,
    GetCourseWorkflow,
    GetNotebook,
    GetAttendanceSummary,
    GetAdminBoard,
    GetNotebookHistory,
    ExportCourseReport,
    UpdateProfile,
    UpdateStudent,
    SyncAttendance,
    SyncStudent,
    AppendEvents,
    SaveStudent,
    CreateStudentInCourse,
    SaveCourse,
    SetCourseStatus,
    SetCourseThresholds,
    SaveEnrollment,
    SaveGrades,
    SaveGradeDecision,
    SetHandbookReceived,
}

impl Name {
    pub(super) fn wire(self) -> &'static str {
        match self {
            Self::GetAccount => "get_account",
            Self::GetProfile => "get_profile",
            Self::GetMyAttendance => "get_my_attendance",
            Self::ListCourses => "list_courses",
            Self::FindStudents => "find_students",
            Self::GetStudentDetails => "get_student_details",
            Self::GetCourseAttendanceView => "get_course_attendance_view",
            Self::GetCourseWorkflow => "get_course_workflow",
            Self::GetNotebook => "get_notebook",
            Self::GetAttendanceSummary => "get_attendance_summary",
            Self::GetAdminBoard => "get_admin_board",
            Self::GetNotebookHistory => "get_notebook_history",
            Self::ExportCourseReport => "export_course_report",
            Self::UpdateProfile => "update_profile",
            Self::UpdateStudent => "update_student",
            Self::SyncAttendance => "sync_attendance",
            Self::SyncStudent => "sync_student",
            Self::AppendEvents => "append_events",
            Self::SaveStudent => "save_student",
            Self::CreateStudentInCourse => "create_student_in_course",
            Self::SaveCourse => "save_course",
            Self::SetCourseStatus => "set_course_status",
            Self::SetCourseThresholds => "set_course_thresholds",
            Self::SaveEnrollment => "save_enrollment",
            Self::SaveGrades => "save_grades",
            Self::SaveGradeDecision => "save_grade_decision",
            Self::SetHandbookReceived => "set_handbook_received",
        }
    }

    pub(super) fn write(self) -> bool {
        match self {
            Self::GetAccount
            | Self::GetProfile
            | Self::GetMyAttendance
            | Self::ListCourses
            | Self::FindStudents
            | Self::GetStudentDetails
            | Self::GetCourseAttendanceView
            | Self::GetCourseWorkflow
            | Self::GetNotebook
            | Self::GetAttendanceSummary
            | Self::GetAdminBoard
            | Self::GetNotebookHistory
            | Self::ExportCourseReport => false,
            Self::UpdateProfile
            | Self::UpdateStudent
            | Self::SyncAttendance
            | Self::SyncStudent
            | Self::AppendEvents
            | Self::SaveStudent
            | Self::CreateStudentInCourse
            | Self::SaveCourse
            | Self::SetCourseStatus
            | Self::SetCourseThresholds
            | Self::SaveEnrollment
            | Self::SaveGrades
            | Self::SaveGradeDecision
            | Self::SetHandbookReceived => true,
        }
    }

    fn title(self, lang: Language) -> &'static str {
        match self {
            Self::UpdateProfile => lang.text("Update profile", "تعديل الملف الشخصي"),
            Self::UpdateStudent => lang.text("Update student", "تعديل الطالب"),
            Self::SyncAttendance => lang.text("Save attendance", "حفظ الحضور"),
            Self::SyncStudent => lang.text("Save student change", "حفظ تعديل الطالب"),
            Self::AppendEvents => lang.text("Save notebook entry", "حفظ سجل المتابعة"),
            Self::SaveStudent => lang.text("Save student", "حفظ الطالب"),
            Self::CreateStudentInCourse => {
                lang.text("Create student and enrollment", "إضافة طالب وتسجيله")
            }
            Self::SaveCourse => lang.text("Save course", "حفظ الدورة"),
            Self::SetCourseStatus => lang.text("Change course status", "تغيير حالة الدورة"),
            Self::SetCourseThresholds => lang.text("Change course thresholds", "تغيير حدود الدورة"),
            Self::SaveEnrollment => lang.text("Save enrollment", "حفظ التسجيل"),
            Self::SaveGrades => lang.text("Save grades", "حفظ الدرجات"),
            Self::SaveGradeDecision => lang.text("Save result decision", "حفظ قرار النتيجة"),
            Self::SetHandbookReceived => lang.text("Save handbook receipt", "حفظ استلام الدليل"),
            _ => "",
        }
    }
}

fn field(key: &str, lang: Language) -> &str {
    match key {
        "studentId" => lang.text("Student", "الطالب"),
        "courseId" => lang.text("Course", "الدورة"),
        "enrollmentId" => lang.text("Enrollment", "التسجيل"),
        "teacherId" => lang.text("Teacher", "المعلم"),
        "targetId" => lang.text("Entry to correct", "السجل المراد تصحيحه"),
        "id" => lang.text("Record", "السجل"),
        "name" => lang.text("Name", "الاسم"),
        "firstName" => lang.text("First name", "الاسم الأول"),
        "lastName" => lang.text("Last name", "الكنية"),
        "studentName" => lang.text("Student", "الطالب"),
        "courseName" => lang.text("Course", "الدورة"),
        "teacherName" => lang.text("Teacher", "المعلم"),
        "level" => lang.text("Level", "المستوى"),
        "group" => lang.text("Level", "المستوى"),
        "active" => lang.text("Active", "نشط"),
        "open" => lang.text("Open", "مفتوحة"),
        "date" => lang.text("Date", "التاريخ"),
        "status" => lang.text("Status", "الحالة"),
        "present" => lang.text("Present", "حاضر"),
        "absent" => lang.text("Absent", "غائب"),
        "excused" => lang.text("Excused", "معذور"),
        "unmarked" => lang.text("Unmarked", "غير مسجل"),
        "marked" => lang.text("Marked", "مسجل"),
        "total" => lang.text("Total", "المجموع"),
        "theory" => lang.text("Theory", "النظري"),
        "practical" => lang.text("Practical", "العملي"),
        "result" => lang.text("Result", "النتيجة"),
        "calculatedResult" => lang.text("Calculated result", "النتيجة المحسوبة"),
        "effectiveResult" => lang.text("Final result", "النتيجة النهائية"),
        "attendanceMinimum" => lang.text("Minimum attendance", "الحد الأدنى للحضور"),
        "practicalMinimum" => lang.text("Minimum practical", "الحد الأدنى للعملي"),
        "theoryMinimum" => lang.text("Minimum theory", "الحد الأدنى للنظري"),
        "handbookReceived" => lang.text("Handbook received", "استلم الدليل"),
        "text" => lang.text("Note", "الملاحظة"),
        "note" => lang.text("Reason", "السبب"),
        "notes" => lang.text("Notes", "الملاحظات"),
        "reason" => lang.text("Reason", "السبب"),
        "tags" => lang.text("Tags", "الوسوم"),
        "kind" => lang.text("Type", "النوع"),
        "attendance" => lang.text("Attendance", "الحضور"),
        "reversal" => lang.text("Correction", "تصحيح"),
        "whatsapp" => lang.text("WhatsApp", "واتساب"),
        "phone" => lang.text("Phone", "الهاتف"),
        "address" => lang.text("Address", "العنوان"),
        _ => key,
    }
}

pub(super) struct Allowed {
    pub(super) name: Name,
    pub(super) description: String,
    pub(super) schema: Value,
}

impl Allowed {
    pub(super) fn from_tool(mut tool: Tool) -> Option<Self> {
        let name: Name = serde_json::from_value(Value::String(tool.name)).ok()?;
        if tool.input_schema["type"] != "object" || !schema::supported(&tool.input_schema, 0) {
            return None;
        }
        if name.write() {
            schema::remove_property(&mut tool.input_schema, "whatsapp");
        }
        if name == Name::UpdateProfile
            && let Some(image) = tool
                .input_schema
                .pointer_mut("/properties/input/properties/image")
        {
            *image = json!({"type":"null", "description":"Pass null only to remove your profile image. Omit to keep the current image."});
        }
        if name == Name::ExportCourseReport
            && let Some(columns) = tool
                .input_schema
                .pointer_mut("/properties/columns/items/enum")
                .and_then(Value::as_array_mut)
        {
            columns.retain(|column| column.as_str().is_some_and(projection::report_column));
        }
        Some(Self {
            name,
            description: bounded(&tool.description, 500),
            schema: tool.input_schema,
        })
    }

    pub(super) fn validate(&self, args: &Value) -> Result<()> {
        if !args.is_object()
            || args.to_string().len() > 16_000
            || !schema::accepts(&self.schema, args)
        {
            return Err("invalid agent arguments".into());
        }
        if self.name.write() && (args.get("edit").is_some() || !safe_write(args, 0)) {
            return Err("protected agent fields".into());
        }
        let allowed = match self.name {
            Name::SyncAttendance => args["records"].as_array().is_some_and(|items| {
                items.iter().all(|record| {
                    record.get("editTime").is_none()
                        && record.get("expectedRevision").is_none()
                        && record["event"].get("editTime").is_none()
                })
            }),
            Name::SyncStudent => {
                args["operation"].get("editTime").is_none()
                    && args["operation"]["event"].get("editTime").is_none()
            }
            Name::SaveEnrollment => args["input"].get("level").is_none(),
            Name::CreateStudentInCourse => args["input"]["enrollment"].get("level").is_none(),
            Name::UpdateStudent => args
                .get("group")
                .is_none_or(|group| args["expected"].get("group") == Some(group)),
            Name::AppendEvents => args["events"].as_array().is_some_and(|events| {
                !events.is_empty()
                    && events.iter().all(|event| {
                        matches!(event["payload"]["kind"].as_str(), Some("note" | "reversal"))
                            && event.get("editTime").is_none()
                    })
            }),
            _ => true,
        };
        if !allowed {
            return Err("agent operation denied".into());
        }
        Ok(())
    }

    pub(super) fn model_definition(&self) -> Value {
        let mut parameters = self.schema.clone();
        if self.name.write() {
            schema::remove_property(&mut parameters, "edit");
        }
        match self.name {
            Name::AppendEvents => {
                if let Some(kinds) = parameters
                    .pointer_mut("/properties/events/items/properties/payload/oneOf")
                    .and_then(Value::as_array_mut)
                {
                    kinds.retain(|schema| {
                        matches!(
                            schema["properties"]["kind"]["const"].as_str(),
                            Some("note" | "reversal")
                        )
                    });
                }
                if let Some(event) = parameters.pointer_mut("/properties/events/items") {
                    hide_event_version(event);
                }
            }
            Name::SyncAttendance => {
                if let Some(record) = parameters
                    .pointer_mut("/properties/records/items/properties")
                    .and_then(Value::as_object_mut)
                {
                    record.remove("expectedRevision");
                    record.remove("editTime");
                    if let Some(event) = record.get_mut("event") {
                        hide_event_version(event);
                    }
                }
            }
            Name::SyncStudent => {
                if let Some(operations) = parameters
                    .pointer_mut("/properties/operation/oneOf")
                    .and_then(Value::as_array_mut)
                {
                    for operation in operations {
                        if operation["properties"]["kind"]["const"] == "note" {
                            if let Some(event) = operation.pointer_mut("/properties/event") {
                                hide_event_version(event);
                            }
                        } else {
                            hide_event_version(operation);
                        }
                    }
                }
            }
            Name::SaveEnrollment => schema::remove_property(&mut parameters, "level"),
            Name::CreateStudentInCourse => {
                if let Some(enrollment) =
                    parameters.pointer_mut("/properties/input/properties/enrollment")
                {
                    schema::remove_property(enrollment, "level");
                }
            }
            _ => {}
        }
        for (key, description) in enum_descriptions(self.name) {
            if let Some(property) = parameters
                .get_mut("properties")
                .and_then(|properties| properties.get_mut(*key))
            {
                property["description"] = json!(description);
            }
        }
        let description = match self.name {
            Name::ListCourses => {
                "List the courses currently available to this account. Resolve course names or a unique course number here before reading a session or exporting a course report. Ask for clarification when choices are ambiguous."
            }
            Name::GetCourseAttendanceView => {
                "Read projected session attendance for an authorized course and date. Use status for attendance and savedStatus for explicitly saved or unmarked rows. Use session for dated attendance, overview for recent sessions and overall counts, and chart for anonymous chart rows."
            }
            Name::GetMyAttendance => {
                "Read the signed-in student's own projected marks, including course names and dates. Use no arguments. Never use these records to answer for another student or an entire course."
            }
            Name::GetNotebook => {
                "Read the authorized notebook roster, courses, enrollments and sequence-ordered history. Use domain record IDs to link entries. Event history includes reversals and old marks; use get_attendance_summary for effective counts. Check coverage before claiming a complete listing."
            }
            Name::GetAttendanceSummary => {
                "Read effective attendance and notes across the authorized notebook. Reversed rows are excluded and legacy early/late marks count as present. attendanceTotals counts all effective marks. Check coverage for row-level questions and use a focused student or course read when needed."
            }
            Name::GetAdminBoard => {
                "Read the administrator's account directory, teachers, and full active/inactive student register without contact details or authentication identifiers. Use accountCounts for role and status counts, and roster IDs for student and teacher lookups."
            }
            Name::FindStudents => {
                "Search accessible students by name. Use an empty query to enumerate, status to select active or inactive students, and offset/limit for additional pages. A course filter includes active memberships only and returns the enrollment level."
            }
            Name::GetStudentDetails => {
                "Read an accessible student profile with name, general location, birth year, level, enrollments, effective attendance and tagged notes. With a course ID, attendance and selected level are scoped to that course. Notes are student-wide. Empty enrollment levels are intentional."
            }
            Name::GetCourseWorkflow => {
                "Read administrator course membership, grades, or result readiness. Use the name search and offset/limit for further pages. Grades include saved scores, calculated and effective results, and course thresholds. Readiness counts cover the full active course roster."
            }
            Name::GetNotebookHistory => {
                "Read administrator history newest first, including correction targets and whether entries were undone. Filter by course, student, entry kind or date range. Use offset/limit for further pages. Use courseId 'none' for unscoped attendance."
            }
            Name::ExportCourseReport => {
                "Read saved report rows for analysis or export an Excel workbook when the user explicitly requests a file. Interpret row values in column order. rowCount and numericColumns cover all matching rows. Check coverage before claiming row completeness. Use report filters for focused results."
            }
            Name::UpdateStudent => {
                "Draft a change to an active accessible student's name, general location or birth year. Read the student without a course filter, use the returned level as group and copy the current fields into expected. Keep group unchanged. The server preserves the saved phone."
            }
            Name::SyncStudent => {
                "Draft a tagged student note or change selected profile fields using their current expected values. For profile-v1, supply matching keys in expected and changes. Contact settings are private."
            }
            _ => &self.description,
        };
        json!({"type":"function", "function":{"name":self.name, "description":description, "parameters":parameters}})
    }
}

fn enum_descriptions(name: Name) -> &'static [(&'static str, &'static str)] {
    match name {
        Name::FindStudents => &[(
            "status",
            "all: full accessible register; active or inactive: exact roster status.",
        )],
        Name::GetCourseAttendanceView => &[
            (
                "view",
                "session: dated roster and saved event IDs; overview: recent follow-up and all-date totals; chart: anonymous rates and evidence.",
            ),
            (
                "courseId",
                "Course UUID from list_courses, or 'none' for historical unscoped attendance.",
            ),
        ],
        Name::GetCourseWorkflow => &[(
            "view",
            "membership: student enrollment and teacher assignment; grades: scores, attendance ratio and result; readiness: missing or failing requirements.",
        )],
        Name::GetNotebookHistory => &[(
            "kind",
            "student: roster entries; attendance: marks or clears; note: tagged notebook entries; reversal: corrections with targets.",
        )],
        Name::ExportCourseReport => &[
            (
                "report",
                "full: roster and course result; grades: scores and results; students: roster; attendance: one row per effective mark; participants: participant attendance and scores.",
            ),
            (
                "format",
                "rows: structured data for analysis; xlsx: workbook for a requested download.",
            ),
            (
                "coverage",
                "Grade coverage: all disables this filter; any means at least one score; both means two; theory or practical requires that score; none means neither score.",
            ),
            (
                "result",
                "Filter by effective course result: all, pass, fail or pending.",
            ),
            (
                "mark",
                "Attendance reports only. all, present, absent or excused.",
            ),
        ],
        _ => &[],
    }
}

fn hide_event_version(schema: &mut Value) {
    if let Some(fields) = schema["properties"].as_object_mut() {
        for key in ["id", "clientTime", "editTime"] {
            fields.remove(key);
        }
    }
    if let Some(fields) = schema["required"].as_array_mut() {
        fields.retain(|field| !matches!(field.as_str(), Some("id" | "clientTime" | "editTime")));
    }
}

fn safe_write(value: &Value, depth: usize) -> bool {
    depth <= 12
        && match value {
            Value::Array(items) => {
                items.len() <= 20 && items.iter().all(|item| safe_write(item, depth + 1))
            }
            Value::Object(items) => items.iter().all(|(key, item)| {
                !matches(
                    r"(?i)password|secret|token|credential|authorization|phoneconfirmed",
                    key,
                ) && safe_write(item, depth + 1)
            }),
            Value::String(value) => {
                value.chars().count() <= 2000
                    && single_line(value)
                    && (schema::uuid(value)
                        || chrono::DateTime::parse_from_rfc3339(value).is_ok()
                        || !has_private_input(value))
            }
            _ => true,
        }
}

pub(super) fn uuid() -> Result<String> {
    let mut bytes = [0; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "agent random generation failed")?;
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

pub(super) fn prepare(name: Name, mut args: Value) -> Result<Value> {
    fn stamp(event: &mut Value) -> Result<()> {
        let event = event.as_object_mut().ok_or("missing agent event")?;
        event.insert("id".into(), json!(uuid()?));
        event.insert(
            "clientTime".into(),
            json!(Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)),
        );
        event.remove("editTime");
        Ok(())
    }
    match name {
        Name::AppendEvents => {
            for event in args["events"]
                .as_array_mut()
                .ok_or("missing agent events")?
            {
                stamp(event)?;
            }
        }
        Name::SyncAttendance => {
            for record in args["records"]
                .as_array_mut()
                .ok_or("missing attendance records")?
            {
                let record = record.as_object_mut().ok_or("invalid attendance record")?;
                record.remove("editTime");
                record.remove("expectedRevision");
                stamp(record.get_mut("event").ok_or("missing attendance event")?)?;
            }
        }
        Name::SyncStudent => match args["operation"]["kind"].as_str() {
            Some("note") => stamp(&mut args["operation"]["event"])?,
            Some("contact" | "profile-v1") => stamp(&mut args["operation"])?,
            _ => return Err("invalid student operation".into()),
        },
        _ => {
            if let Some(object) = args.as_object_mut() {
                object.remove("edit");
            }
        }
    }
    Ok(args)
}

pub(super) fn prepare_proposal(
    question: &str,
    name: Name,
    args: Value,
    labels: &mut Labels,
) -> Result<Value> {
    fn display_name(input: &Value) -> Result<String> {
        let display = input["name"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| {
                [input["firstName"].as_str(), input["lastName"].as_str()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" ")
            });
        let display = display.trim();
        if display.is_empty()
            || display.encode_utf16().count() > 200
            || display.contains(char::is_control)
        {
            return Err("missing name for new agent record".into());
        }
        Ok(display.into())
    }

    fn replace_id(
        input: &mut Value,
        field: &str,
        label: String,
        labels: &mut Labels,
    ) -> Result<()> {
        let id = uuid()?;
        input
            .as_object_mut()
            .ok_or("missing agent record")?
            .insert(field.into(), json!(id));
        labels.insert(id, label);
        Ok(())
    }

    let mut args = prepare(name, args)?;
    let create = matches(
        r"(?i)\b(add|create|new)\b|أضف|اضف|أضِف|انشئ|أنشئ|جديد",
        question,
    );
    match name {
        Name::SaveCourse | Name::SaveStudent if create => {
            let field = if name == Name::SaveCourse {
                "id"
            } else {
                "studentId"
            };
            let input = args.get_mut("input").ok_or("missing agent record")?;
            if !input[field]
                .as_str()
                .is_some_and(|id| labels.contains_key(id))
            {
                let label = display_name(input)?;
                replace_id(input, field, label, labels)?;
            }
        }
        Name::CreateStudentInCourse if create => {
            let input = args.get_mut("input").ok_or("missing agent records")?;
            let course = input["enrollment"]["courseId"]
                .as_str()
                .and_then(|id| labels.get(id))
                .cloned()
                .ok_or("unresolved course")?;
            let student = input.get_mut("student").ok_or("missing agent record")?;
            let label = display_name(student)?;
            replace_id(student, "studentId", label.clone(), labels)?;
            replace_id(
                input
                    .get_mut("enrollment")
                    .ok_or("missing agent enrollment")?,
                "id",
                bounded(&format!("{label} · {course}"), 200),
                labels,
            )?;
        }
        Name::SaveEnrollment if matches(r"(?i)\benroll\b|سجّل|سجل|ضم", question) => {
            let input = args.get_mut("input").ok_or("missing agent enrollment")?;
            if input["active"] == true
                && !input["id"]
                    .as_str()
                    .is_some_and(|id| labels.contains_key(id))
            {
                let course = input["courseId"]
                    .as_str()
                    .and_then(|id| labels.get(id))
                    .ok_or("unresolved course")?;
                let student = input["studentId"]
                    .as_str()
                    .and_then(|id| labels.get(id))
                    .ok_or("unresolved student")?;
                let label = bounded(&format!("{student} · {course}"), 200);
                replace_id(input, "id", label, labels)?;
            }
        }
        Name::SaveGradeDecision => {
            let input = args["input"]
                .as_object_mut()
                .ok_or("missing agent result decision")?;
            input.insert("requestId".into(), json!(uuid()?));
        }
        _ => {}
    }
    Ok(args)
}

// A model-supplied value must not be able to insert or reorder review fields.
fn single_line(value: &str) -> bool {
    !value.chars().any(hidden_control)
}

fn hidden_control(ch: char) -> bool {
    ch.is_control()
        || matches!(
            ch,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
        )
}

pub(super) fn safe_label(value: &str) -> bool {
    !value.trim().is_empty()
        && value.encode_utf16().count() <= 200
        && single_line(value)
        && !has_private_input(value)
        && !matches(
            r"(?i)/(?:menu|cancel|linkaccount|sharephone|unlink|language)\b",
            value,
        )
}

pub(super) fn collect_labels(
    value: &Value,
    labels: &mut Labels,
    depth: usize,
    parent_course: &str,
) {
    if depth > 8 || labels.len() >= MAX_LABELS {
        return;
    }
    if let Some(items) = value.as_array() {
        for item in items {
            collect_labels(item, labels, depth + 1, parent_course);
        }
    }
    if let Some(items) = value.as_object() {
        let named_course = if value["courseId"].is_string()
            && value["enrollmentId"].is_string()
            && !value["studentId"].is_string()
        {
            value["name"].as_str()
        } else {
            None
        };
        let linked_course = value["courseId"]
            .as_str()
            .and_then(|id| labels.get(id))
            .cloned();
        let course = value["courseName"]
            .as_str()
            .or_else(|| value["course"]["name"].as_str())
            .or(named_course)
            .or(linked_course.as_deref())
            .unwrap_or(parent_course);
        let full_name = [value["firstName"].as_str(), value["lastName"].as_str()]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
        let linked_student = value["studentId"]
            .as_str()
            .and_then(|id| labels.get(id))
            .cloned();
        let name = [
            value["name"].as_str(),
            value["studentName"].as_str(),
            value["student"]["name"].as_str(),
            Some(&full_name),
            linked_student.as_deref(),
            value["courseName"].as_str(),
        ]
        .into_iter()
        .flatten()
        .find(|name| *name != "[redacted]" && safe_label(name));
        if let Some(name) = name {
            for key in ["id", "studentId", "enrollmentId", "courseId"] {
                if labels.len() >= MAX_LABELS {
                    break;
                }
                if key == "courseId" && course.is_empty() || key == "studentId" && name == course {
                    continue;
                }
                if let Some(id) = value[key].as_str().filter(|id| schema::uuid(id)) {
                    labels.entry(id.into()).or_insert_with(|| match key {
                        "courseId" => bounded(course, 200),
                        "enrollmentId" | "id"
                            if !course.is_empty()
                                && name != course
                                && value["studentId"].is_string() =>
                        {
                            bounded(&format!("{name} · {course}"), 200)
                        }
                        _ => bounded(name, 200),
                    });
                }
            }
            if labels.len() < MAX_LABELS
                && let Some(id) = value["enrollment"]["id"]
                    .as_str()
                    .filter(|id| schema::uuid(id))
            {
                labels.entry(id.into()).or_insert_with(|| {
                    if course.is_empty() {
                        name.into()
                    } else {
                        bounded(&format!("{name} · {course}"), 200)
                    }
                });
            }
        }
        if labels.len() < MAX_LABELS
            && let (Some(id), Some(name)) =
                (value["teacherId"].as_str(), value["teacherName"].as_str())
            && schema::uuid(id)
            && name != "[redacted]"
            && safe_label(name)
        {
            labels
                .entry(id.into())
                .or_insert_with(|| bounded(name, 200));
        }
        let payload = value.get("payload").unwrap_or(value);
        if labels.len() < MAX_LABELS
            && value["undone"] != true
            && let (Some(id), Some(kind), Some(date)) = (
                value["id"].as_str().or_else(|| value["eventId"].as_str()),
                payload["kind"].as_str(),
                payload["date"].as_str(),
            )
            && schema::uuid(id)
            && schema::date(date)
            && matches!(kind, "attendance" | "note")
        {
            let student = payload["studentId"].as_str().and_then(|id| labels.get(id));
            let label = bounded(
                &[Some(kind), student.map(String::as_str), Some(date)]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" · "),
                200,
            );
            labels.entry(id.into()).or_insert(label);
        }
        for key in ["courses", "students", "teachers"] {
            if let Some(item) = items.get(key) {
                collect_labels(item, labels, depth + 1, course);
            }
        }
        for (key, item) in items {
            if !matches!(key.as_str(), "courses" | "students" | "teachers" | "target")
                && (key != "event" || value["undone"] != true)
            {
                collect_labels(item, labels, depth + 1, course);
            }
        }
    }
}

fn display(key: &str, value: &Value, lang: Language) -> String {
    match value {
        Value::Null => lang.text("Blank", "فارغ").into(),
        Value::Bool(true) => lang.text("Yes", "نعم").into(),
        Value::Bool(false) => lang.text("No", "لا").into(),
        Value::String(value) if matches!(key, "status" | "kind") => field(value, lang).into(),
        Value::String(value) => value.clone(),
        _ => value.to_string(),
    }
}

pub(super) fn render_result(value: &Value, lang: Language) -> String {
    fn visit(value: &Value, key: &str, depth: usize, lines: &mut Vec<String>, lang: Language) {
        if depth > 8 || lines.len() >= 60 {
            return;
        }
        match value {
            Value::Array(items) => {
                for item in items {
                    visit(item, key, depth + 1, lines, lang);
                }
            }
            Value::Object(items) => {
                for (key, item) in items {
                    if key != "id" && !key.ends_with("Id") {
                        visit(item, key, depth + 1, lines, lang);
                    }
                }
            }
            Value::Null => {}
            _ if !key.is_empty() => lines.push(format!(
                "{}: {}",
                field(key, lang),
                display(key, value, lang)
            )),
            _ => {}
        }
    }
    let mut lines = Vec::new();
    visit(value, "", 0, &mut lines, lang);
    if lines.is_empty() {
        return lang
            .text("No results to display.", "لا توجد نتائج للعرض.")
            .into();
    }
    bounded(&lines.join("\n"), 3500)
}

pub(super) fn preview(name: Name, args: &Value, lang: Language, labels: &Labels) -> Result<String> {
    fn visit(
        value: &Value,
        key: &str,
        parent: &str,
        labels: &Labels,
        lines: &mut Vec<String>,
        lang: Language,
    ) -> Result<()> {
        if matches!(
            key,
            "expected"
                | "expectedEventId"
                | "expectedRevision"
                | "clientTime"
                | "requestId"
                | "edit"
        ) {
            return Ok(());
        }
        match value {
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    if items.len() > 1 {
                        lines.push(format!("{} {}", lang.text("Item", "عنصر"), index + 1));
                    }
                    visit(item, key, parent, labels, lines, lang)?;
                }
            }
            Value::Object(items) => {
                for (field, item) in items {
                    visit(item, field, key, labels, lines, lang)?;
                }
            }
            Value::String(id) if key == "studentId" && parent == "payload" && id.is_empty() => {
                lines.push(format!(
                    "{}: {}",
                    field(key, lang),
                    lang.text("General notebook", "دفتر المتابعة العام")
                ));
            }
            Value::String(id)
                if matches!(
                    key,
                    "studentId" | "courseId" | "enrollmentId" | "teacherId" | "targetId"
                ) || key == "id" && parent == "input" =>
            {
                let label = labels.get(id).ok_or("unresolved agent target")?;
                lines.push(format!("{}: {label}", field(key, lang)));
            }
            _ if key != "id" => lines.push(format!(
                "{}: {}",
                field(key, lang),
                display(key, value, lang)
            )),
            _ => {}
        }
        Ok(())
    }
    let title = name.title(lang);
    let mut lines = Vec::new();
    visit(args, "", "", labels, &mut lines, lang)?;
    if title.is_empty() || lines.is_empty() {
        return Err("agent write has no preview".into());
    }
    let mut text = format!(
        "{}: {title}\n{}",
        lang.text("Confirm", "تأكيد"),
        lines.join("\n")
    );
    if name == Name::SetCourseStatus && args["input"]["open"] != true && args["open"] != true {
        text.push_str(lang.text(
            "\nClosing the course may advance eligible students’ levels.",
            "\nقد يؤدي إغلاق الدورة إلى ترقية مستويات الطلاب المؤهلين.",
        ));
    }
    if text.encode_utf16().count() > 3500 {
        return Err("agent preview too large".into());
    }
    Ok(text)
}
