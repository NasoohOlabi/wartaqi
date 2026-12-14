use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use super::{bounded, has_private_input, hidden_control, matches, schema};

// Leave space for metadata added by the model caller.
const RESULT_BYTES: usize = 30 * 1024;
const COVERAGE_BYTES: usize = 160;
const MAX_DEPTH: usize = 12;

const SCALARS: &[&str] = &[
    "name",
    "studentName",
    "courseName",
    "teacherName",
    "profileName",
    "authorName",
    "firstName",
    "lastName",
    "group",
    "level",
    "rosterLevel",
    "defaultLevel",
    "location",
    "birthYear",
    "active",
    "open",
    "membershipActive",
    "status",
    "savedStatus",
    "kind",
    "role",
    "canRead",
    "canWrite",
    "view",
    "total",
    "offset",
    "limit",
    "present",
    "absent",
    "excused",
    "unmarked",
    "marked",
    "rate",
    "ratio",
    "result",
    "calculatedResult",
    "effectiveResult",
    "theory",
    "practical",
    "attendanceMinimum",
    "practicalMinimum",
    "theoryMinimum",
    "handbookReceived",
    "missingTheory",
    "missingPractical",
    "missingAttendance",
    "lowTheory",
    "lowPractical",
    "missingScores",
    "eligibleWithSavedData",
    "undone",
    "absences",
    "label",
    "evidence",
    "saved",
    "hasImage",
];
const IDS: &[&str] = &[
    "id",
    "studentId",
    "courseId",
    "enrollmentId",
    "eventId",
    "targetId",
    "teacherId",
];
const OBJECTS: &[&str] = &[
    "course",
    "account",
    "profile",
    "student",
    "teacher",
    "enrollment",
    "sessionCounts",
    "attendance",
    "event",
    "payload",
    "value",
    "target",
    "readiness",
    "gradesClose",
];
const COLLECTIONS: &[&str] = &[
    "students",
    "courses",
    "teachers",
    "accounts",
    "pendingTeachers",
    "enrollments",
    "events",
    "attendance",
    "notes",
    "session",
    "rows",
    "records",
    "outcomes",
    "followUp",
    "totals",
    "breakdown",
    "chart",
    "gradeDecisions",
    "tags",
    "recentDates",
    "marks",
];
const REPORT_COLUMNS: &[&str] = &[
    "firstName",
    "lastName",
    "level",
    "enrolled",
    "theory",
    "practical",
    "present",
    "absent",
    "excused",
    "total",
    "ratio",
    "result",
    "rosterLevel",
    "studentActive",
    "teacher",
    "handbook",
    "location",
    "birthYear",
    "date",
    "mark",
];

pub(super) fn report_column(key: &str) -> bool {
    REPORT_COLUMNS.contains(&key)
}

fn text(value: &str) -> Value {
    let clean: String = value
        .chars()
        .filter_map(|ch| {
            if matches!(ch, '\r' | '\n' | '\t') {
                Some(' ')
            } else {
                (!hidden_control(ch)).then_some(ch)
            }
        })
        .collect();
    if has_private_input(&clean)
        || matches(
            r"(?i)\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|\b[a-z][a-z\d+.-]*://|\bdata:[^\s]+",
            &clean,
        )
    {
        return json!("[redacted]");
    }
    let prefix = bounded(&clean, 400);
    if prefix.len() < clean.len() {
        json!(format!("{prefix}…"))
    } else {
        json!(clean)
    }
}

fn scalar(value: &Value, key: &str) -> Option<Value> {
    match value {
        Value::String(value) if IDS.contains(&key) => schema::uuid(value).then(|| json!(value)),
        Value::String(value) if key == "date" => schema::date(value).then(|| json!(value)),
        Value::String(value) if matches!(key, "expiresAt" | "at") => {
            chrono::DateTime::parse_from_rfc3339(value)
                .is_ok()
                .then(|| json!(value))
        }
        Value::String(value) => Some(text(value)),
        Value::Number(_) | Value::Bool(_) | Value::Null
            if !IDS.contains(&key) || value.is_null() =>
        {
            Some(value.clone())
        }
        _ => None,
    }
}

fn object_fields(raw: &Map<String, Value>, context: &str, depth: usize) -> Map<String, Value> {
    let mut result = Map::new();
    let account = account_context(context);
    for (key, value) in raw {
        let key = key.as_str();
        if account
            && !matches!(
                key,
                "name" | "profileName" | "active" | "role" | "canRead" | "canWrite" | "expiresAt"
            )
        {
            continue;
        }
        let projected = if !value.is_array()
            && (SCALARS.contains(&key)
                || IDS.contains(&key)
                || note_field(raw, context, key)
                || matches!(key, "date" | "expiresAt" | "at"))
        {
            scalar(value, key)
        } else if OBJECTS.contains(&key) && object_allowed(context, key) {
            match value {
                Value::Null => Some(Value::Null),
                Value::String(name) if key == "course" => Some(text(name)),
                Value::Object(object)
                    if key == "event" && matches!(context, "attendance" | "notes") =>
                {
                    object
                        .get("id")
                        .and_then(|id| scalar(id, "id"))
                        .map(|id| json!({"id":id}))
                }
                Value::Object(object) if depth < MAX_DEPTH => {
                    let context = match (context, key) {
                        ("attendance", "value") => "attendanceMark",
                        _ => key,
                    };
                    Some(Value::Object(project_object(
                        object,
                        context,
                        depth + 1,
                        RESULT_BYTES,
                    )))
                }
                _ => None,
            }
        } else {
            None
        };
        if let Some(value) = projected {
            result.insert(key.into(), value);
        }
    }
    result
}

fn object_allowed(context: &str, key: &str) -> bool {
    match key {
        "payload" => matches!(context, "event" | "target" | "events"),
        "event" => matches!(context, "records" | "attendance" | "notes"),
        "target" => context == "records",
        "value" => matches!(context, "attendance" | "notes"),
        _ => !attendance_row(context),
    }
}

fn note_field(raw: &Map<String, Value>, context: &str, key: &str) -> bool {
    match (context, key) {
        ("payload" | "value" | "notes", "text" | "tags") => {
            raw.get("kind").is_some_and(|kind| kind == "note")
                && raw
                    .get("date")
                    .and_then(Value::as_str)
                    .is_some_and(schema::date)
                && raw.get("studentId").is_some_and(Value::is_string)
        }
        ("payload", "reason") => raw.get("kind").is_some_and(|kind| kind == "reversal"),
        ("gradeDecisions", "note") | ("enrollment" | "enrollments", "notes") => true,
        ("totals", "notes") => raw.get("notes").is_some_and(Value::is_u64),
        _ => false,
    }
}

fn attendance_row(context: &str) -> bool {
    matches!(
        context,
        "session" | "followUp" | "totals" | "breakdown" | "chart"
    )
}

fn collection_allowed(raw: &Map<String, Value>, context: &str, key: &str) -> bool {
    match key {
        "notes" => {
            context.is_empty()
                && raw.contains_key("courses")
                && (raw.contains_key("student") || raw.contains_key("enrollments"))
        }
        "gradeDecisions" => matches!(context, "enrollment" | "enrollments"),
        "tags" => note_field(raw, context, key),
        "marks" => context == "followUp",
        _ => !attendance_row(context),
    }
}

fn account_context(context: &str) -> bool {
    matches!(context, "account" | "accounts" | "teacher")
}

fn project_object(
    raw: &Map<String, Value>,
    context: &str,
    depth: usize,
    budget: usize,
) -> Map<String, Value> {
    let mut result = object_fields(raw, context, depth);
    if depth >= MAX_DEPTH || account_context(context) {
        return result;
    }
    let report = raw.get("columns").and_then(Value::as_array).map(|columns| {
        columns
            .iter()
            .enumerate()
            .filter_map(|(index, column)| {
                let column = column.as_str()?;
                report_column(column).then_some((index, column))
            })
            .collect::<Vec<_>>()
    });
    if let Some(columns) = &report {
        result.insert(
            "columns".into(),
            json!(columns.iter().map(|(_, key)| key).collect::<Vec<_>>()),
        );
        if let Some(rows) = raw.get("rows").and_then(Value::as_array) {
            result.insert("rowCount".into(), json!(rows.len()));
            let statistics = report_statistics(columns, rows);
            if !statistics.is_empty() {
                result.insert("numericColumns".into(), Value::Object(statistics));
            }
        }
    }
    if depth == 0 {
        add_totals(raw, &mut result);
    }
    let arrays: Vec<_> = COLLECTIONS
        .iter()
        .filter(|&&key| collection_allowed(raw, context, key))
        .filter_map(|&key| Some((key, raw.get(key)?.as_array()?)))
        .collect();
    let mut remaining =
        budget.saturating_sub(encoded_len(&result) + 32 + COVERAGE_BYTES * arrays.len());
    let mut coverage = Map::new();
    // Reserve room for every collection. Small collections leave more of the budget
    // available for the others.
    let mut arrays = arrays;
    arrays.sort_by_key(|(_, items)| items.len());
    let section_count = arrays.len();
    for (index, (key, items)) in arrays.into_iter().enumerate() {
        let section_budget = remaining / (section_count - index);
        let (values, size) = project_list(
            items,
            key,
            depth + 1,
            section_budget,
            (key == "rows").then_some(report.as_deref()).flatten(),
        );
        remaining -= size.min(remaining);
        let offset = raw.get("offset").and_then(Value::as_u64);
        let paged = offset.is_some() && matches!(key, "students" | "rows" | "records");
        let total = if paged {
            raw.get("total")
                .and_then(Value::as_u64)
                .unwrap_or(items.len() as u64)
        } else {
            items.len() as u64
        };
        let next = offset
            .unwrap_or_default()
            .saturating_add(values.len() as u64);
        if items.len() != values.len() || (paged && next < total) {
            let mut section = json!({"total":total, "returned":values.len()});
            if matches!(key, "events" | "gradeDecisions") {
                section["selection"] = json!("most recent");
            }
            if paged {
                section["offset"] = json!(offset);
                if !values.is_empty() && next < total {
                    section["nextOffset"] = json!(next);
                }
            }
            coverage.insert(key.into(), section);
        }
        result.insert(key.into(), Value::Array(values));
    }
    if !coverage.is_empty() {
        result.insert("coverage".into(), Value::Object(coverage));
    }
    result
}

fn report_statistics(columns: &[(usize, &str)], rows: &[Value]) -> Map<String, Value> {
    columns.iter().filter_map(|&(index, key)| {
        if !matches!(key, "theory" | "practical" | "ratio" | "present" | "absent" | "excused" | "total") {
            return None;
        }
        let mut values = rows.iter().filter_map(|row| row.get(index)?.as_f64());
        let first = values.next()?;
        let (count, sum, min, max) = values.fold(
            (1, first, first, first),
            |(count, sum, min, max), value| (count + 1, sum + value, min.min(value), max.max(value)),
        );
        Some((key.into(), json!({"count":count, "mean":sum / f64::from(count), "min":min, "max":max, "sum":sum})))
    }).collect()
}

fn encoded_len(value: &impl serde::Serialize) -> usize {
    serde_json::to_vec(value).map_or(usize::MAX, |encoded| encoded.len())
}

fn project_list(
    items: &[Value],
    key: &str,
    depth: usize,
    budget: usize,
    columns: Option<&[(usize, &str)]>,
) -> (Vec<Value>, usize) {
    let mut bytes = 2;
    let mut output = Vec::new();
    let recent = matches!(key, "events" | "gradeDecisions");
    let mut items = items.iter();
    while let Some(item) = if recent {
        items.next_back()
    } else {
        items.next()
    } {
        let row = if let Some(columns) = columns {
            let Some(cells) = item.as_array() else { break };
            Value::Array(
                columns
                    .iter()
                    .map(|&(index, key)| {
                        cells
                            .get(index)
                            .and_then(|cell| scalar(cell, key))
                            .unwrap_or(Value::Null)
                    })
                    .collect(),
            )
        } else {
            match item {
                Value::Object(object) => {
                    Value::Object(project_object(object, key, depth, budget.min(4096)))
                }
                Value::String(_) if matches!(key, "tags" | "recentDates" | "marks") => {
                    scalar(item, if key == "recentDates" { "date" } else { key })
                        .unwrap_or(Value::Null)
                }
                Value::Null if key == "marks" => Value::Null,
                _ => break,
            }
        };
        let size = encoded_len(&row) + 1;
        if bytes + size > budget {
            break;
        }
        bytes += size;
        output.push(row);
    }
    if recent {
        // Keep server order, with the most recent records available in a bounded window.
        output.reverse();
    }
    (output, bytes)
}

fn add_totals(raw: &Map<String, Value>, result: &mut Map<String, Value>) {
    // Compute before trimming the row list. An unsaved mark on a recorded
    // date counts as absent, while sessionCounts describes the saved marks.
    if let Some(rows) = raw.get("session").and_then(Value::as_array) {
        let count = |status: &str| rows.iter().filter(|row| row["status"] == status).count();
        result.insert(
            "effectiveCounts".into(),
            json!({"total": rows.len(), "present": count("present"), "absent": count("absent"),
                "excused": count("excused"), "unmarked": count("unmarked")}),
        );
    }
    if let Some(rows) = raw.get("attendance").and_then(Value::as_array) {
        let [mut present, mut absent, mut excused] = [0_u64; 3];
        for row in rows {
            let mark = row.get("value").unwrap_or(row);
            match mark["status"].as_str() {
                Some("present") => present += 1,
                Some("absent") => absent += 1,
                Some("excused") => excused += 1,
                _ => {}
            }
        }
        result.insert(
            "attendanceTotals".into(),
            json!({"present":present, "absent":absent, "excused":excused, "total":present + absent + excused}),
        );
    }
    if collection_allowed(raw, "", "notes")
        && let Some(notes) = raw.get("notes").and_then(Value::as_array)
    {
        result.insert("noteCount".into(), json!(notes.len()));
    }
    if let Some(students) = raw.get("students").and_then(Value::as_array)
        && !raw.contains_key("offset")
    {
        let active = students
            .iter()
            .filter(|student| student["active"] == true)
            .count();
        result.insert(
            "studentCounts".into(),
            json!({"total":students.len(), "active":active, "inactive":students.len() - active}),
        );
    }
    if let Some(accounts) = raw.get("accounts").and_then(Value::as_array) {
        let mut roles = BTreeMap::<_, [usize; 3]>::new();
        for account in accounts {
            let role = match account["role"].as_str() {
                Some(role @ ("administrator" | "teacher" | "student")) => role,
                _ => "unassigned",
            };
            let counts = roles.entry(role).or_default();
            counts[0] += 1;
            counts[if account["active"] == true { 1 } else { 2 }] += 1;
        }
        let counts: Map<_, _> = roles
            .into_iter()
            .map(|(role, [total, active, inactive])| {
                (
                    role.into(),
                    json!({"total":total, "active":active, "inactive":inactive}),
                )
            })
            .collect();
        result.insert(
            "accountCounts".into(),
            json!({"total":accounts.len(), "byRole":counts}),
        );
    }
}

pub(crate) fn safe_result(raw: &Value) -> Option<Value> {
    let projected = match raw {
        Value::Object(object) => Value::Object(project_object(object, "", 0, RESULT_BYTES)),
        Value::Array(items) => {
            let (courses, _) = project_list(items, "courses", 1, RESULT_BYTES - 256, None);
            if courses.len() == items.len() {
                Value::Array(courses)
            } else {
                json!({"coverage":{"courses":{"total":items.len(),"returned":courses.len()}},"courses":courses})
            }
        }
        _ => return None,
    };
    (encoded_len(&projected) <= RESULT_BYTES).then_some(projected)
}
