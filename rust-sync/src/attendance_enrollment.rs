use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{access::Grant, ledger, ledger_writes, writes::Error};

pub(crate) const PATH: &str = "/api/admin/attendance/enroll-present";

fn fields(value: &Value, keys: &[&str]) -> Result<(), Error> {
    match value.as_object() {
        Some(object)
            if object.len() == keys.len() && keys.iter().all(|key| object.contains_key(*key)) =>
        {
            Ok(())
        }
        _ => Err(Error::Invalid),
    }
}

fn field<'a>(value: &'a Value, key: &str, valid: fn(&str) -> bool) -> Result<&'a str, Error> {
    value[key]
        .as_str()
        .filter(|value| valid(value))
        .ok_or(Error::Invalid)
}

pub(crate) async fn save(tx: &Transaction<'_>, grant: &Grant, body: Value) -> Result<Value, Error> {
    fields(&body, &["courseId", "studentId", "attendance"])?;
    let course = field(&body, "courseId", ledger::valid_uuid)?.to_ascii_lowercase();
    let student = field(&body, "studentId", ledger::valid_uuid)?.to_ascii_lowercase();
    let attendance = &body["attendance"];
    fields(attendance, &["id", "date", "clientTime"])?;
    let id = field(attendance, "id", ledger::valid_uuid)?.to_ascii_lowercase();
    let date = field(attendance, "date", ledger::date)?;
    let time = field(attendance, "clientTime", ledger::iso_datetime)?;
    let event_for = |enrollment: &str| {
        json!({
            "id": id, "clientTime": time,
            "payload": {
                "kind": "attendance", "studentId": student, "enrollmentId": enrollment,
                "date": date, "status": "present",
            },
        })
    };

    // Take the ledger and event locks before the roster locks, as attendance sync does.
    // Sync holds a student share lock while appending, so an exclusive student lock
    // also serializes marks for the enrollment while its membership changes.
    tx.execute(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('attendance-ledger', 0))",
        &[],
    )
    .await?;
    tx.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended('event:' || $1, 1))",
        &[&id],
    )
    .await?;
    tx.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&course],
    )
    .await?;
    let roster = tx
        .query_opt(
            "SELECT active, group_name FROM students WHERE id=$1::text::uuid FOR UPDATE",
            &[&student],
        )
        .await?
        .ok_or(Error::Conflict)?;
    let membership = tx.query_opt(
        "SELECT id::text, active FROM course_enrollments WHERE course_id=$1::text::uuid AND student_id=$2::text::uuid FOR UPDATE",
        &[&course, &student],
    ).await?;
    let existing_event = tx
        .query_opt("SELECT 1 FROM events WHERE id=$1::text::uuid", &[&id])
        .await?
        .is_some();
    if existing_event {
        let enrollment = membership
            .as_ref()
            .ok_or(Error::Conflict)?
            .get::<_, &str>(0);
        let event = event_for(enrollment);
        if ledger_writes::same_event(tx, grant, &event, &event["payload"], false, Some(time))
            .await?
        {
            return Ok(json!({"saved": true}));
        }
        return Err(Error::Conflict);
    }
    if !roster.get::<_, bool>(0) || membership.as_ref().is_some_and(|row| row.get::<_, bool>(1)) {
        return Err(Error::Conflict);
    }
    tx.query_opt(
        "SELECT id FROM courses WHERE id=$1::text::uuid AND open FOR SHARE",
        &[&course],
    )
    .await?
    .ok_or(Error::Conflict)?;
    tx.execute(
        "SELECT set_config('wartaq.edit_time', $1, true), set_config('wartaq.edit_id', $2, true)",
        &[&time, &id],
    )
    .await?;
    let level: &str = roster.get(1);
    let enrollment: String = tx.query_opt(
        "INSERT INTO course_enrollments (id, course_id, student_id, level, active)
         VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid, $3, true)
         ON CONFLICT (course_id, student_id) DO UPDATE SET active=true WHERE NOT course_enrollments.active
         RETURNING id::text",
        &[&course, &student, &ledger::js_trim(level)],
    ).await?.ok_or(Error::Conflict)?.get(0);
    let event = event_for(&enrollment);
    let payload = &event["payload"];
    if ledger_writes::stale_edit(tx, &event, payload, time).await? {
        return Err(Error::Conflict);
    }
    ledger_writes::insert(tx, grant, &event, payload, false, Some(time)).await?;
    Ok(json!({"saved": true}))
}
