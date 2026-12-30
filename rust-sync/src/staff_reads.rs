use crate::access::Grant;
use crate::ledger::{
    InvalidData, NOTEBOOK_EVENT_PAYLOAD, VISIBLE_LEDGER_EVENT, decode_event, iso_datetime, js_trim,
    valid_uuid, write_notebook_event,
};
use crate::roster_admin::CONTACT_PHONE_FIELDS;
use futures_util::TryStreamExt;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{BufWriter, Write};
use tokio_postgres::{Row, Transaction};

type Error = Box<dyn std::error::Error + Send + Sync>;

const CONTACT_PHONE_JSON: &str = " || jsonb_strip_nulls(jsonb_build_object(
    'personalPhone',s.personal_phone,'fatherPhone',s.father_phone,'motherPhone',s.mother_phone,
    'otherPhone',s.other_phone,'otherPhoneLabel',s.other_phone_label))";

pub(crate) fn redact_contact_phones(snapshot: &mut Value) {
    if let Some(students) = snapshot.get_mut("students").and_then(Value::as_array_mut) {
        for student in students.iter_mut().filter_map(Value::as_object_mut) {
            for (field, _) in CONTACT_PHONE_FIELDS {
                student.remove(field);
            }
        }
    }
}

pub(crate) struct NotebookSlice {
    pub(crate) events: Vec<Value>,
    pub(crate) focus: NotebookFocus,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum NotebookFocus {
    Session {
        recorded_enrollment_ids: Vec<String>,
    },
    Summary {
        summary: crate::notebook_summary::Summary,
    },
    Register {
        summary: crate::notebook_summary::Summary,
    },
    Student {
        session_dates: BTreeMap<String, Vec<String>>,
    },
    Catalog,
    History {
        next_before: Option<String>,
        reversed_ids: Vec<String>,
    },
}

fn object(row: &Row) -> Value {
    row.get(0)
}

pub(crate) async fn notebook(
    tx: &Transaction<'_>,
    grant: &Grant,
    gzip: bool,
    slice: Option<NotebookSlice>,
) -> Result<Vec<u8>, Error> {
    if gzip {
        let encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(7));
        let mut out = BufWriter::with_capacity(64 * 1024, encoder);
        encode_snapshot(tx, grant, slice, &mut out).await?;
        Ok(out.into_inner()?.finish()?)
    } else {
        let mut out = Vec::new();
        encode_snapshot(tx, grant, slice, &mut out).await?;
        Ok(out)
    }
}

pub(crate) async fn snapshot(tx: &Transaction<'_>, grant: &Grant) -> Result<Value, Error> {
    collect_snapshot(tx, grant, SnapshotUse::Write, None).await
}

pub(crate) async fn append_scope(
    tx: &Transaction<'_>,
    grant: &Grant,
    event_ids: &[&str],
) -> Result<Value, Error> {
    // Keep the roster lock order used by the legacy full-snapshot response.
    // Only submitted IDs and correction targets can affect append validation.
    collect_snapshot(tx, grant, SnapshotUse::Write, Some(event_ids)).await
}

// MCP read transactions use REPEATABLE READ. Locking every course and
// enrollment would abort the whole report if an unrelated edit committed.
pub(crate) async fn tool_snapshot(tx: &Transaction<'_>, grant: &Grant) -> Result<Value, Error> {
    collect_snapshot(tx, grant, SnapshotUse::Tool, None).await
}

/// Internal snapshot for the configured Sheets course. Retain withdrawn memberships
/// so their surviving marks can still establish course session dates.
pub(crate) async fn course_attendance_snapshot(
    tx: &Transaction<'_>,
    course: &str,
) -> Result<Value, Error> {
    let Some(row) = tx
        .query_opt(
            "SELECT name FROM courses WHERE id = $1::text::uuid",
            &[&course],
        )
        .await?
    else {
        return Err(InvalidData.into());
    };
    let name: &str = row.try_get(0)?;
    let mut students = Vec::new();
    let mut enrollments = Vec::new();
    read_rows(
        tx,
        "SELECT ce.id::text, s.id::text, ce.active, COALESCE(s.first_name, s.name), COALESCE(s.last_name, '')
         FROM course_enrollments ce JOIN students s ON s.id = ce.student_id
         WHERE ce.course_id = $1::text::uuid ORDER BY ce.id",
        &[&course],
        |row| {
            let student: &str = row.try_get(1)?;
            students.push(json!({"studentId": student,
                "firstName": js_trim(row.try_get(3)?), "lastName": js_trim(row.try_get(4)?)}));
            enrollments.push(json!({"id": row.try_get::<_, &str>(0)?, "studentId": student,
                "courseId": course, "active": row.try_get::<_, bool>(2)?}));
            Ok(())
        },
    )
    .await?;
    let mut events = Vec::new();
    read_rows(
        tx,
        r#"WITH course_marks AS (
            SELECT e.* FROM course_enrollments ce
            JOIN events e ON e.student_id = ce.student_id AND e.enrollment_id = ce.id
            WHERE ce.course_id = $1::text::uuid AND e.payload->>'kind' = 'attendance'
        )
        SELECT e.id::text AS id, e.actor::text AS actor,
            to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS client_time,
            to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
            wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload
        FROM (
            SELECT * FROM course_marks
            UNION ALL
            SELECT r.* FROM events r JOIN course_marks target ON r.payload->>'targetId' = target.id::text
            WHERE r.payload->>'kind' = 'reversal'
        ) e ORDER BY e.sequence"#,
        &[&course],
        |row| {
            events.push(decode_event(row)?);
            Ok(())
        },
    )
    .await?;
    Ok(json!({"courses": [{"id": course, "name": js_trim(name)}],
        "students": students, "enrollments": enrollments, "events": events}))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SnapshotUse {
    Stream,
    Tool,
    Write,
}

async fn collect_snapshot(
    tx: &Transaction<'_>,
    grant: &Grant,
    usage: SnapshotUse,
    event_ids: Option<&[&str]>,
) -> Result<Value, Error> {
    let mut snapshot = json!({"teacher":grant.view()});
    let teacher_id = grant.id();
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = if grant.is_admin() {
        &[]
    } else {
        &[&teacher_id]
    };
    for (name, shape, sql) in snapshot_queries(grant, usage, event_ids.is_some()) {
        let query_params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = match (shape, &event_ids)
        {
            (Shape::Event, Some(ids)) if grant.is_admin() => &[ids],
            (Shape::Event, Some(ids)) => &[&teacher_id, ids],
            _ => params,
        };
        let mut values = Vec::new();
        read_rows(tx, &sql, query_params, |row| {
            values.push(snapshot_value(row, shape)?);
            Ok(())
        })
        .await?;
        snapshot[name] = Value::Array(values);
    }
    // Internal write validation does not require session dates from outside the roster.
    if event_ids.is_none() {
        let dates = crate::notebook_student::outside_roster_session_dates(tx, grant).await?;
        if !dates.is_empty() {
            snapshot["peerSessionDates"] = json!(dates);
        }
    }
    Ok(snapshot)
}

#[derive(Clone, Copy)]
enum Shape {
    Student,
    Event,
    Enrollment,
    Course,
}

async fn read_rows(
    tx: &Transaction<'_>,
    sql: &str,
    params: &[&(dyn tokio_postgres::types::ToSql + Sync)],
    mut read: impl FnMut(&Row) -> Result<(), Error> + Send,
) -> Result<(), Error> {
    let rows = tx.query_raw(sql, params.iter().copied()).await?;
    futures_util::pin_mut!(rows);
    while let Some(row) = rows.try_next().await? {
        read(&row)?;
    }
    Ok(())
}

fn snapshot_value(row: &Row, shape: Shape) -> Result<Value, Error> {
    if matches!(shape, Shape::Event) {
        return decode_event(row);
    }
    let mut value = object(row);
    match shape {
        Shape::Student => snapshot_shapes(std::slice::from_mut(&mut value), &mut [], &mut [])?,
        Shape::Course => snapshot_shapes(&mut [], std::slice::from_mut(&mut value), &mut [])?,
        Shape::Enrollment => snapshot_shapes(&mut [], &mut [], std::slice::from_mut(&mut value))?,
        Shape::Event => unreachable!(),
    }
    Ok(value)
}

async fn encode_snapshot(
    tx: &Transaction<'_>,
    grant: &Grant,
    slice: Option<NotebookSlice>,
    out: &mut (impl Write + Send),
) -> Result<(), Error> {
    out.write_all(b"{\"teacher\":")?;
    serde_json::to_writer(&mut *out, &grant.view())?;
    let teacher_id = grant.id();
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = if grant.is_admin() {
        &[]
    } else {
        &[&teacher_id]
    };
    for (name, shape, sql) in snapshot_queries(grant, SnapshotUse::Stream, false) {
        write!(out, ",\"{name}\":[")?;
        if let (Shape::Event, Some(slice)) = (shape, &slice) {
            for (index, event) in slice.events.iter().enumerate() {
                if index > 0 {
                    out.write_all(b",")?;
                }
                serde_json::to_writer(&mut *out, event)?;
            }
            out.write_all(b"]")?;
            continue;
        }
        let mut first = true;
        read_rows(tx, &sql, params, |row| {
            if !first {
                out.write_all(b",")?;
            }
            first = false;
            if matches!(shape, Shape::Event) {
                write_notebook_event(row, &mut *out)?;
            } else {
                serde_json::to_writer(&mut *out, &snapshot_value(row, shape)?)?;
            }
            Ok(())
        })
        .await?;
        out.write_all(b"]")?;
    }
    if let Some(slice) = slice {
        out.write_all(b",\"focus\":")?;
        serde_json::to_writer(&mut *out, &slice.focus)?;
    }
    let peer_dates = crate::notebook_student::outside_roster_session_dates(tx, grant).await?;
    if !peer_dates.is_empty() {
        out.write_all(b",\"peerSessionDates\":")?;
        serde_json::to_writer(&mut *out, &peer_dates)?;
    }
    out.write_all(b"}")?;
    Ok(())
}

fn snapshot_queries(
    grant: &Grant,
    usage: SnapshotUse,
    restrict_events: bool,
) -> [(&'static str, Shape, String); 4] {
    let admin = grant.is_admin();
    let lock = usage == SnapshotUse::Write;
    // Teacher access depends on the current assignment on each student row.
    let lock_students = lock || (usage == SnapshotUse::Tool && !admin);
    let scope = if admin {
        "true"
    } else {
        "s.teacher_id = $1::text::uuid"
    };
    let contacts = if usage == SnapshotUse::Tool {
        ""
    } else {
        CONTACT_PHONE_JSON
    };
    let students = format!(
        "SELECT jsonb_build_object('kind','student','studentId',s.id::text,'name',s.name,'group',s.group_name,'active',true,'firstName',COALESCE(s.first_name,s.name),'lastName',COALESCE(s.last_name,''),'whatsapp',s.whatsapp,'location',s.location,'birthYear',s.birth_year,'fatherName',s.father_name){contacts} FROM students s WHERE {scope} ORDER BY s.name,s.id{}",
        if lock_students { " FOR SHARE" } else { "" }
    );
    let event_payload = if usage == SnapshotUse::Stream {
        NOTEBOOK_EVENT_PAYLOAD
    } else {
        "wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload"
    };
    let event_filter = match (restrict_events, admin) {
        (true, true) => " AND e.id = ANY($1::text[]::uuid[])",
        (true, false) => " AND e.id = ANY($2::text[]::uuid[])",
        (false, _) => "",
    };
    let events = format!(
        "SELECT e.id::text AS id, e.actor::text AS actor, to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS client_time, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS received_at, {event_payload} FROM events e JOIN students s ON s.id=e.student_id WHERE {scope} AND {VISIBLE_LEDGER_EVENT}{event_filter} ORDER BY e.sequence"
    );
    let enrollments = format!(
        "SELECT jsonb_build_object('id',ce.id::text,'courseId',ce.course_id::text,'studentId',ce.student_id::text,'level',ce.level,'practical',{},'theory',{},'notes',{},'active',ce.active,'handbookReceived',ce.handbook_received,'teacherId',ce.teacher_id::text,'teacherName',(SELECT name FROM teachers WHERE id=ce.teacher_id),'gradeDecisions',{}) FROM course_enrollments ce JOIN students s ON s.id=ce.student_id WHERE {scope} ORDER BY ce.id{}",
        if admin {
            "ce.practical::float8"
        } else {
            "NULL::float8"
        },
        if admin {
            "ce.theory::float8"
        } else {
            "NULL::float8"
        },
        if admin { "ce.notes" } else { "''::text" },
        if admin {
            "ce.grade_decisions"
        } else {
            "'[]'::jsonb"
        },
        if lock { " FOR SHARE OF ce" } else { "" }
    );
    let course_sql = if admin {
        "SELECT jsonb_build_object('id',id::text,'name',name,'open',open,'attendanceMinimum',attendance_minimum::float8,'practicalMinimum',practical_minimum::float8,'theoryMinimum',theory_minimum::float8) FROM courses ORDER BY btrim(name) COLLATE \"en-US-x-icu\", id FOR SHARE"
    } else {
        "SELECT jsonb_build_object('id',c.id::text,'name',c.name,'open',c.open,'attendanceMinimum',70,'practicalMinimum',80,'theoryMinimum',80) FROM courses c WHERE EXISTS (SELECT 1 FROM course_enrollments ce JOIN students s ON s.id=ce.student_id WHERE ce.course_id=c.id AND s.teacher_id=$1::text::uuid) ORDER BY btrim(c.name) COLLATE \"en-US-x-icu\", c.id FOR SHARE OF c"
    };
    let course_sql = if lock {
        course_sql.to_owned()
    } else {
        course_sql
            .replace(" FOR SHARE OF c", "")
            .replace(" FOR SHARE", "")
    };
    [
        ("students", Shape::Student, students),
        ("events", Shape::Event, events),
        ("enrollments", Shape::Enrollment, enrollments),
        ("courses", Shape::Course, course_sql),
    ]
}

pub(crate) async fn admin_board(tx: &Transaction<'_>) -> Result<Value, Error> {
    let mut accounts = tx.query("SELECT jsonb_build_object('authUserId',u.id::text,'profileName',u.name,'name',COALESCE(t.name,s.name,u.name,''),'verifiedPhone',a.verified_phone,'role',a.role,'active',COALESCE(a.active,false),'expiresAt',CASE WHEN a.expires_at IS NULL THEN NULL ELSE to_char(a.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') END,'teacherId',a.teacher_id::text,'studentId',a.student_id::text) FROM neon_auth.\"user\" u LEFT JOIN app_accounts a ON a.auth_user_id=u.id::text LEFT JOIN teachers t ON t.id=a.teacher_id LEFT JOIN students s ON s.id=a.student_id ORDER BY u.id", &[]).await?.iter().map(object).collect::<Vec<_>>();
    let mut teachers = tx.query("SELECT jsonb_build_object('teacherId',t.id::text,'name',t.name,'active',COALESCE((t.active AND a.role='teacher' AND a.active AND (t.expires_at IS NULL OR t.expires_at>now()) AND (a.expires_at IS NULL OR a.expires_at>now())),false)) FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id=t.id WHERE a.role='teacher' OR EXISTS (SELECT 1 FROM students s WHERE s.teacher_id=t.id) ORDER BY t.name,t.id", &[]).await?.iter().map(object).collect::<Vec<_>>();
    let mut students = tx.query(&format!("SELECT jsonb_build_object('studentId',id::text,'name',name,'firstName',COALESCE(first_name,name),'lastName',COALESCE(last_name,''),'group',group_name,'active',true,'teacherId',teacher_id::text,'whatsapp',whatsapp,'location',location,'birthYear',birth_year,'fatherName',father_name){CONTACT_PHONE_JSON} FROM students s ORDER BY name,id"), &[]).await?.iter().map(object).collect::<Vec<_>>();
    let teacher_directory = tx
        .query(
            r#"SELECT jsonb_build_object('teacherId', t.id::text, 'name', t.name,
                    'phone', COALESCE(t.roster_phone, a.verified_phone), 'authUserId', u.id::text,
                    'active', t.active AND (t.expires_at IS NULL OR t.expires_at > now()))
               FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id = t.id
               LEFT JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
               WHERE a.role IS DISTINCT FROM 'administrator' ORDER BY t.name, t.id"#,
            &[],
        )
        .await?
        .iter()
        .map(object)
        .collect::<Vec<_>>();
    let pending_teachers = tx
        .query(
            "SELECT jsonb_build_object('id',t.id::text,'name',t.name,'phone',t.roster_phone)
         FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id = t.id
         WHERE t.roster_managed AND t.active AND (t.expires_at IS NULL OR t.expires_at > now())
           AND (a.auth_user_id IS NULL OR (a.role = 'teacher' AND a.active
             AND (a.expires_at IS NULL OR a.expires_at > now()) AND a.verified_phone IS NULL))
         ORDER BY t.name,t.id",
            &[],
        )
        .await?
        .iter()
        .map(object)
        .collect::<Vec<_>>();
    admin_shapes(&mut accounts, &mut teachers, &mut students)?;
    Ok(
        json!({"accounts":accounts,"teachers":teachers,"teacherDirectory":teacher_directory,"students":students,"pendingTeachers":pending_teachers}),
    )
}

fn invalid() -> Error {
    InvalidData.into()
}
fn string(value: &mut Value, key: &str, min: usize, max: usize, trim: bool) -> Result<(), Error> {
    let v = value.get_mut(key).ok_or_else(invalid)?;
    let s = v.as_str().ok_or_else(invalid)?;
    let s = if trim { js_trim(s) } else { s };
    if !(min..=max).contains(&s.encode_utf16().count()) {
        return Err(invalid());
    }
    *v = Value::String(s.to_owned());
    Ok(())
}
fn uuid(value: &Value, key: &str, nullable: bool) -> Result<(), Error> {
    let v = value.get(key).ok_or_else(invalid)?;
    if nullable && v.is_null() {
        return Ok(());
    }
    let s = v.as_str().ok_or_else(invalid)?;
    if !valid_uuid(s) {
        return Err(invalid());
    }
    Ok(())
}
fn boolean(value: &Value, key: &str) -> Result<(), Error> {
    if value.get(key).and_then(Value::as_bool).is_some() {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn nullable_string(value: &mut Value, key: &str, max: usize, trim: bool) -> Result<(), Error> {
    if value.get(key).is_some_and(Value::is_null) {
        Ok(())
    } else {
        string(value, key, 0, max, trim)
    }
}
fn nullable_int(value: &Value, key: &str) -> Result<(), Error> {
    let v = value.get(key).ok_or_else(invalid)?;
    if v.is_null() || v.as_i64().is_some() {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn normalize_contact_phones(student: &mut Value) -> Result<(), Error> {
    for (field, max) in CONTACT_PHONE_FIELDS {
        if student.get(field).is_some() {
            string(student, field, 0, max, true)?;
            if student[field] == "" {
                student.as_object_mut().ok_or_else(invalid)?.remove(field);
            }
        }
    }
    Ok(())
}
fn percent(value: &Value, key: &str, nullable: bool) -> Result<(), Error> {
    let v = value.get(key).ok_or_else(invalid)?;
    if (nullable && v.is_null()) || v.as_f64().is_some_and(|n| (0.0..=100.0).contains(&n)) {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn snapshot_shapes(
    students: &mut [Value],
    courses: &mut [Value],
    enrollments: &mut [Value],
) -> Result<(), Error> {
    for s in students {
        uuid(s, "studentId", false)?;
        string(s, "name", 1, 200, true)?;
        string(s, "group", 0, 100, true)?;
        boolean(s, "active")?;
        string(s, "firstName", 1, 200, true)?;
        string(s, "lastName", 0, 200, true)?;
        nullable_string(s, "whatsapp", 40, true)?;
        nullable_string(s, "location", usize::MAX, false)?;
        nullable_int(s, "birthYear")?;
        nullable_string(s, "fatherName", usize::MAX, false)?;
        normalize_contact_phones(s)?;
    }
    for c in courses {
        uuid(c, "id", false)?;
        string(c, "name", 1, 200, true)?;
        boolean(c, "open")?;
        for k in ["attendanceMinimum", "practicalMinimum", "theoryMinimum"] {
            percent(c, k, false)?;
        }
    }
    for e in enrollments {
        for k in ["id", "courseId", "studentId"] {
            uuid(e, k, false)?;
        }
        uuid(e, "teacherId", true)?;
        nullable_string(e, "teacherName", usize::MAX, false)?;
        string(e, "level", 0, 200, true)?;
        percent(e, "practical", true)?;
        percent(e, "theory", true)?;
        boolean(e, "active")?;
        boolean(e, "handbookReceived")?;
        string(e, "notes", 0, usize::MAX, false)?;
        let decisions = e
            .get_mut("gradeDecisions")
            .and_then(Value::as_array_mut)
            .ok_or_else(invalid)?;
        for d in decisions {
            uuid(d, "requestId", false)?;
            string(d, "note", 1, 2000, true)?;
            string(d, "actor", 1, usize::MAX, false)?;
            if !matches!(
                d.get("result").and_then(Value::as_str),
                Some("pass" | "fail" | "calculated")
            ) || !d
                .get("at")
                .and_then(Value::as_str)
                .is_some_and(iso_datetime)
            {
                return Err(invalid());
            }
            if d.as_object().is_none_or(|o| {
                o.len() != 5
                    || o.keys().any(|k| {
                        !["requestId", "result", "note", "actor", "at"].contains(&k.as_str())
                    })
            }) {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

fn admin_shapes(
    accounts: &mut [Value],
    teachers: &mut [Value],
    students: &mut [Value],
) -> Result<(), Error> {
    for a in accounts {
        string(a, "authUserId", 1, 256, false)?;
        string(a, "name", 0, usize::MAX, false)?;
        string(a, "profileName", 0, usize::MAX, false)?;
        nullable_string(a, "verifiedPhone", usize::MAX, false)?;
        boolean(a, "active")?;
        uuid(a, "teacherId", true)?;
        uuid(a, "studentId", true)?;
        if !a["role"].is_null()
            && !matches!(
                a["role"].as_str(),
                Some("administrator" | "teacher" | "student")
            )
        {
            return Err(invalid());
        }
        nullable_string(a, "expiresAt", usize::MAX, false)?;
    }
    for t in teachers {
        uuid(t, "teacherId", false)?;
        string(t, "name", 0, usize::MAX, false)?;
        boolean(t, "active")?;
    }
    for s in students {
        uuid(s, "studentId", false)?;
        uuid(s, "teacherId", true)?;
        for k in ["name", "firstName", "lastName", "group"] {
            string(s, k, 0, usize::MAX, false)?;
        }
        boolean(s, "active")?;
        nullable_string(s, "whatsapp", usize::MAX, false)?;
        nullable_string(s, "location", usize::MAX, false)?;
        nullable_int(s, "birthYear")?;
        nullable_string(s, "fatherName", usize::MAX, false)?;
        normalize_contact_phones(s)?;
    }
    Ok(())
}
