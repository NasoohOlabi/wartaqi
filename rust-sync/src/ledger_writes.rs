use std::collections::HashSet;

use crate::{access::Grant, writes::Error};
use sanad_core::{
    sync::{self, ProjectionKind},
    wire,
};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

fn allowed(p: &Value, snap: &Value) -> bool {
    let students = snap["students"].as_array().unwrap();
    let events = snap["events"].as_array().unwrap();
    let assigned = |id: &Value| students.iter().any(|s| s["studentId"] == *id);
    match p["kind"].as_str() {
        Some("note") => assigned(&p["studentId"]),
        Some("attendance") => {
            assigned(&p["studentId"])
                && p.get("enrollmentId").is_some()
                && snap["enrollments"].as_array().unwrap().iter().any(|e| {
                    e["id"] == p["enrollmentId"]
                        && e["studentId"] == p["studentId"]
                        && e["active"] == true
                        && snap["courses"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|c| c["id"] == e["courseId"] && c["open"] == true)
                })
        }
        Some("reversal") => events.iter().any(|e| {
            e["id"] == p["targetId"]
                && matches!(e["payload"]["kind"].as_str(), Some("attendance" | "note"))
                && assigned(&e["payload"]["studentId"])
        }),
        _ => false,
    }
}
fn version(events: &[Value], p: &Value) -> Value {
    // The query returns unique event IDs in database sequence order.
    let live = sync::uncorrected_events(events.iter().map(|event| {
        let payload = &event["payload"];
        let kind = if payload["kind"] == "reversal" {
            ProjectionKind::Correction(payload.get("targetId"))
        } else {
            ProjectionKind::Event
        };
        (&event["id"], kind, event)
    }));
    let latest = live.into_iter().rev().find(|event| {
        let payload = &event["payload"];
        payload["kind"] == "attendance"
            && payload["studentId"] == p["studentId"]
            && payload.get("enrollmentId") == p.get("enrollmentId")
            && payload["date"] == p["date"]
    });
    latest.map_or(Value::Null, |event| {
        let status = &event["payload"]["status"];
        let status = if status == "early" || status == "late" {
            json!("present")
        } else {
            status.clone()
        };
        json!({"eventId": event["id"], "status": status})
    })
}
async fn sync_scope(
    tx: &Transaction<'_>,
    grant: &Grant,
    parsed: &[Value],
) -> Result<HashSet<(String, String)>, Error> {
    let students: Vec<&str> = parsed
        .iter()
        .map(|e| e["payload"]["studentId"].as_str().unwrap())
        .collect();
    let enrollments: Vec<&str> = parsed
        .iter()
        .map(|e| e["payload"]["enrollmentId"].as_str().unwrap())
        .collect();
    let teacher = grant.id();
    let admin = grant.is_admin();
    // Match the snapshot lock order: students, enrollments, then courses.
    tx.query("SELECT id FROM students WHERE id = ANY($1::text[]::uuid[]) AND ($2 OR teacher_id=$3::text::uuid) ORDER BY name,id FOR SHARE", &[&students, &admin, &teacher]).await?;
    let rows = tx.query("SELECT ce.id::text, ce.student_id::text, ce.course_id::text, ce.active FROM course_enrollments ce JOIN students s ON s.id=ce.student_id WHERE ce.id = ANY($1::text[]::uuid[]) AND s.id = ANY($2::text[]::uuid[]) AND ($3 OR s.teacher_id=$4::text::uuid) ORDER BY ce.id FOR SHARE OF ce", &[&enrollments, &students, &admin, &teacher]).await?;
    let courses: Vec<String> = rows.iter().map(|r| r.get(2)).collect();
    let open: HashSet<String> = tx.query("SELECT id::text, open FROM courses WHERE id = ANY($1::text[]::uuid[]) ORDER BY btrim(name) COLLATE \"en-US-x-icu\", id FOR SHARE", &[&courses]).await?.iter().filter(|r| r.get::<_, bool>(1)).map(|r| r.get(0)).collect();
    Ok(rows
        .iter()
        .filter(|r| r.get::<_, bool>(3) && open.contains(&r.get::<_, String>(2)))
        .map(|r| (r.get(1), r.get(0)))
        .collect())
}

async fn sync_version(tx: &Transaction<'_>, p: &Value) -> Result<Value, Error> {
    let student = p["studentId"].as_str().unwrap();
    let enrollment = p["enrollmentId"].as_str().unwrap();
    let date = p["date"].as_str().unwrap();
    let rows = tx.query("WITH candidates AS (SELECT id FROM events WHERE student_id=$1::text::uuid AND enrollment_id=$2::text::uuid AND payload->>'kind'='attendance' AND payload->>'date'=$3) SELECT e.id::text AS id, e.actor::text AS actor, to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS client_time, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS received_at, wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id) AS payload FROM events e WHERE e.student_id=$1::text::uuid AND (e.id IN (SELECT id FROM candidates) OR (e.payload->>'kind'='reversal' AND e.payload->>'targetId' IN (SELECT id::text FROM candidates))) ORDER BY e.sequence", &[&student, &enrollment, &date]).await?;
    let events = rows
        .iter()
        .map(crate::ledger::decode_event)
        .collect::<Result<Vec<_>, _>>()
        .map_err(Error::Other)?;
    Ok(version(&events, p))
}
pub(crate) async fn insert(
    tx: &Transaction<'_>,
    grant: &Grant,
    event: &Value,
    student: &Value,
    batch: bool,
    edit_time: Option<&str>,
) -> Result<u64, Error> {
    let id = event["id"].as_str().unwrap();
    let teacher = grant.id();
    let student_id = student["studentId"].as_str().ok_or(Error::Forbidden)?;
    let time = event["clientTime"].as_str().unwrap();
    let payload = &event["payload"];
    let name = grant.name();
    let enrollment = if student["kind"] == "attendance" {
        student.get("enrollmentId").and_then(Value::as_str)
    } else {
        None
    };
    let conflict = if batch {
        " ON CONFLICT (id) DO NOTHING"
    } else {
        ""
    };
    let sql = format!(
        "INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id, edit_time) VALUES ($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,$5::text::timestamptz,$6,$7::text::uuid,$8::text::timestamptz){conflict}"
    );
    Ok(tx
        .execute(
            &sql,
            &[
                &id,
                &teacher,
                &student_id,
                &name,
                &time,
                &payload,
                &enrollment,
                &edit_time,
            ],
        )
        .await?)
}

pub(crate) async fn same_event(
    tx: &Transaction<'_>,
    grant: &Grant,
    event: &Value,
    student: &Value,
    actor_check: bool,
    edit_time: Option<&str>,
) -> Result<bool, Error> {
    let id = event["id"].as_str().ok_or(Error::Invalid)?;
    let teacher = grant.id();
    let student_id = student["studentId"].as_str().ok_or(Error::Forbidden)?;
    let time = event["clientTime"].as_str().ok_or(Error::Invalid)?;
    let payload = &event["payload"];
    let name = grant.name();
    let same = tx.query_opt("SELECT 1 FROM events WHERE id=$1::text::uuid AND teacher_id=$2::text::uuid AND student_id=$3::text::uuid AND client_time=$4::text::timestamptz AND wartaq_event_payload(payload, payload_packed, student_id, enrollment_id)=$5 AND (NOT $6::boolean OR actor=$7) AND (($6::boolean AND edit_time IS NULL) OR edit_time IS NOT DISTINCT FROM $8::text::timestamptz)", &[&id,&teacher,&student_id,&time,&payload,&actor_check,&name,&edit_time]).await?;
    Ok(same.is_some())
}
pub(crate) async fn stale_edit(
    tx: &Transaction<'_>,
    event: &Value,
    student: &Value,
    edit_time: &str,
) -> Result<bool, Error> {
    let id = event["id"].as_str().unwrap();
    let student_id = student["studentId"].as_str().unwrap();
    let enrollment = student.get("enrollmentId").and_then(Value::as_str);
    let date = student["date"].as_str().unwrap();
    Ok(tx.query_one("SELECT $1::text::timestamptz > clock_timestamp() + interval '5 minutes' OR EXISTS (SELECT 1 FROM events e LEFT JOIN events target ON e.payload->>'kind' = 'reversal' AND target.id::text = e.payload->>'targetId' WHERE e.student_id = $2::text::uuid AND e.enrollment_id IS NOT DISTINCT FROM $3::text::uuid AND COALESCE(target.payload, e.payload)->>'kind' = 'attendance' AND COALESCE(target.payload, e.payload)->>'date' = $4 AND (COALESCE(e.edit_time, e.received_at), e.id) >= ($1::text::timestamptz, $5::text::uuid))", &[&edit_time, &student_id, &enrollment, &date, &id]).await?.get(0))
}
pub(crate) async fn correct(
    tx: &Transaction<'_>,
    grant: &Grant,
    input: Value,
) -> Result<Value, Error> {
    if !grant.is_admin() || !grant.can_read() || !grant.can_write() {
        return Err(Error::Forbidden);
    }
    let records = input["events"].as_array().ok_or(Error::Invalid)?;
    if !(1..=500).contains(&records.len()) {
        return Err(Error::Invalid);
    }
    let mut parsed = Vec::with_capacity(records.len());
    for record in records {
        let event = crate::ledger::decode_input(record).map_err(|_| Error::Invalid)?;
        if event["payload"]["kind"] != "reversal" {
            return Err(Error::Invalid);
        }
        if event["actor"] != grant.name() {
            return Err(Error::Forbidden);
        }
        parsed.push(event);
    }
    tx.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended('attendance-ledger', 0))",
        &[],
    )
    .await?;
    let targets: Vec<&str> = parsed
        .iter()
        .map(|e| e["payload"]["targetId"].as_str().unwrap())
        .collect();
    // Lock target students in the same order as the notebook snapshot.
    tx.query("SELECT s.id FROM students s WHERE EXISTS (SELECT 1 FROM events e WHERE e.id::text=ANY($1) AND (e.student_id=s.id OR wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id)->>'studentId'=s.id::text)) ORDER BY s.name,s.id FOR SHARE", &[&targets]).await?;
    let rows = tx.query("SELECT e.id::text AS id, e.actor::text AS actor, to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS client_time, to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS received_at, wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id) AS payload, EXISTS (SELECT 1 FROM students assigned WHERE assigned.id::text=wartaq_event_payload(e.payload,e.payload_packed,e.student_id,e.enrollment_id)->>'studentId') AS student_exists FROM events e JOIN students s ON s.id=e.student_id WHERE e.id::text=ANY($1)", &[&targets]).await?;
    let mut targets_by_id = std::collections::HashMap::new();
    for row in &rows {
        let event = crate::ledger::decode_event(row).map_err(Error::Other)?;
        targets_by_id.insert(
            event["id"].as_str().unwrap().to_owned(),
            (
                event["payload"].clone(),
                row.get::<_, bool>("student_exists"),
            ),
        );
    }
    for event in &parsed {
        let id = event["id"].as_str().unwrap();
        let target_id = event["payload"]["targetId"].as_str().unwrap();
        let (target, student_exists) = targets_by_id.get(target_id).ok_or(Error::Forbidden)?;
        if !matches!(target["kind"].as_str(), Some("attendance" | "note")) {
            return Err(Error::Forbidden);
        }
        let edit_time = event.get("editTime").and_then(Value::as_str);
        if let Some(existing) = tx
            .query_opt("SELECT actor FROM events WHERE id=$1::text::uuid", &[&id])
            .await?
        {
            if existing.get::<_, String>(0) != grant.name()
                || !same_event(tx, grant, event, target, false, edit_time).await?
            {
                return Err(Error::Conflict);
            }
            continue;
        }
        if !student_exists {
            return Err(Error::Forbidden);
        }
        if target["kind"] == "attendance"
            && let Some(time) = edit_time
            && stale_edit(tx, event, target, time).await?
        {
            return Err(Error::Conflict);
        }
        if insert(tx, grant, event, target, true, edit_time).await? == 0
            && !same_event(tx, grant, event, target, false, edit_time).await?
        {
            return Err(Error::Conflict);
        }
    }
    Ok(json!({"saved": parsed.len()}))
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    path: &str,
    subject: &str,
    grant: &Grant,
    input: Value,
) -> Result<Value, Error> {
    let sync = path == "/api/attendance/sync";
    let records = input[if sync { "records" } else { "events" }]
        .as_array()
        .ok_or(Error::Invalid)?;
    if !(1..=500).contains(&records.len()) {
        return Err(Error::Invalid);
    }
    let mut parsed = Vec::new();
    for record in records {
        let event = crate::ledger::decode_input(if sync { &record["event"] } else { record })
            .map_err(|_| Error::Invalid)?;
        if sync {
            let p = &event["payload"];
            if record
                .get("editTime")
                .is_some_and(|v| !v.as_str().is_some_and(wire::iso_datetime))
            {
                return Err(Error::Invalid);
            }
            if p["kind"] != "attendance"
                || p.get("enrollmentId").is_none()
                || matches!(p["status"].as_str(), Some("early" | "late"))
                || !(record.get("expectedEventId").is_some_and(|v| {
                    v.is_null() || v.as_str().is_some_and(crate::ledger::valid_uuid)
                }))
                || record
                    .get("expectedRevision")
                    .is_some_and(|v| v != "unknown")
            {
                return Err(Error::Invalid);
            }
        }
        parsed.push(event);
    }
    if sync
        && input["accountId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(Error::Invalid)?
            != subject
    {
        return Err(Error::Forbidden);
    }
    if sync {
        // Corrections and legacy writers still take the exclusive ledger lock.
        // Concurrent syncs serialize only overlapping marks or duplicate event IDs.
        tx.execute(
            "SELECT pg_advisory_xact_lock_shared(hashtextextended('attendance-ledger', 0))",
            &[],
        )
        .await?;
        let mut keys = Vec::with_capacity(parsed.len() * 2);
        for event in &parsed {
            let p = &event["payload"];
            keys.push(format!(
                "event:{}",
                event["id"].as_str().unwrap().to_ascii_lowercase()
            ));
            keys.push(format!(
                "mark:{}:{}",
                p["enrollmentId"].as_str().unwrap().to_ascii_lowercase(),
                p["date"].as_str().unwrap()
            ));
        }
        // Acquire the actual lock IDs in a common order, even for reversed batches.
        sync::lock_ordered_keys(tx, &keys, 1).await?;
        let scope = sync_scope(tx, grant, &parsed).await?;
        let mut outcomes = Vec::new();
        for (event, record) in parsed.iter().zip(records) {
            let p = &event["payload"];
            let edit_time = record.get("editTime").and_then(Value::as_str);
            if !scope.contains(&(
                p["studentId"].as_str().unwrap().to_owned(),
                p["enrollmentId"].as_str().unwrap().to_owned(),
            )) {
                outcomes.push(json!({"id":event["id"],"kind":"forbidden","current":null}));
                continue;
            }
            let current = sync_version(tx, p).await?;
            let id = event["id"].as_str().unwrap();
            let exists = tx
                .query_opt("SELECT 1 FROM events WHERE id=$1::text::uuid", &[&id])
                .await?
                .is_some();
            if exists {
                let same = same_event(tx, grant, event, p, false, edit_time).await?;
                outcomes.push(json!({"id":id,"kind":if same {"saved"} else {"id_conflict"},"current":current}));
                continue;
            }
            let stale = if record["expectedRevision"] == "unknown" {
                !current.is_null()
            } else {
                current.get("eventId").unwrap_or(&Value::Null) != &record["expectedEventId"]
            };
            if let Some(time) = edit_time
                && stale_edit(tx, event, p, time).await?
            {
                outcomes.push(json!({"id":id,"kind":"conflict","current":current}));
                continue;
            }
            if edit_time.is_none()
                && stale
                && current.get("status").unwrap_or(&Value::Null) != &p["status"]
            {
                outcomes.push(json!({"id":id,"kind":"conflict","current":current}));
                continue;
            }
            insert(tx, grant, event, p, false, edit_time).await?;
            outcomes.push(
                json!({"id":id,"kind":"saved","current":{"eventId":id,"status":p["status"]}}),
            );
        }
        return Ok(json!({"outcomes":outcomes}));
    }
    tx.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended('attendance-ledger', 0))",
        &[],
    )
    .await?;
    if parsed.iter().any(|event| event["actor"] != grant.name()) {
        return Err(Error::Forbidden);
    }
    let event_ids: Vec<_> = parsed
        .iter()
        .flat_map(|event| {
            std::iter::once(event["id"].as_str().unwrap())
                .chain(event["payload"]["targetId"].as_str())
        })
        .collect();
    let snap = crate::staff_reads::append_scope(tx, grant, &event_ids)
        .await
        .map_err(Error::Other)?;
    for event in &parsed {
        if !snap["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == event["id"])
            && !allowed(&event["payload"], &snap)
        {
            return Err(Error::Forbidden);
        }
    }
    for event in &parsed {
        let p = &event["payload"];
        let student = if p["kind"] == "reversal" {
            &snap["events"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["id"] == p["targetId"])
                .ok_or(Error::Forbidden)?["payload"]
        } else {
            p
        };
        let edit_time = event.get("editTime").and_then(Value::as_str);
        let exists = snap["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == event["id"]);
        if !exists
            && student["kind"] == "attendance"
            && let Some(time) = edit_time
            && stale_edit(tx, event, student, time).await?
        {
            return Err(Error::Conflict);
        }
        if insert(tx, grant, event, student, true, edit_time).await? == 0
            && !same_event(tx, grant, event, student, true, edit_time).await?
        {
            return Err(Error::Conflict);
        }
    }
    if grant.can_read() {
        crate::staff_reads::snapshot(tx, grant)
            .await
            .map_err(Error::Other)
    } else {
        Ok(json!({"saved":parsed.len()}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn legacy_append_loads_only_requested_events_and_preserves_scoped_snapshot() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let tx = client.transaction().await.unwrap();
        let fixture = tx
            .query_one(
                "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,7))",
                &[],
            )
            .await
            .unwrap();
        let ids: Vec<String> = fixture.get(0);
        let [
            teacher,
            assigned,
            unassigned,
            visible,
            requested,
            hidden,
            reversal,
        ]: &[String; 7] = ids.as_slice().try_into().unwrap();
        tx.execute(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode)
             VALUES ($1::text::uuid, $1, 'Fixture teacher', 'read_write')",
            &[teacher],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id)
             VALUES ($1, 'teacher', $1::text::uuid)",
            &[teacher],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO students (id, name, teacher_id)
             VALUES ($1::text::uuid, 'Fixture assigned', $2::text::uuid),
                    ($3::text::uuid, 'Fixture unassigned', NULL)",
            &[assigned, teacher, unassigned],
        )
        .await
        .unwrap();
        for (id, student) in [
            (visible, assigned),
            (requested, assigned),
            (hidden, unassigned),
        ] {
            let note = json!({
                "kind": "note", "studentId": student, "date": "2026-03-01",
                "text": "Fixture note", "tags": ["test"],
            });
            tx.execute(
                "INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload)
                 VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, 'Fixture teacher', now(), $4)",
                &[id, teacher, student, &note],
            ).await.unwrap();
        }
        let grant = crate::access::load(&tx, teacher).await.unwrap().unwrap();
        let matched = crate::staff_reads::append_scope(&tx, &grant, &[requested, hidden])
            .await
            .unwrap();
        assert_eq!(matched["events"].as_array().unwrap().len(), 1);
        assert_eq!(matched["events"][0]["id"], *requested);

        let correction = |target: &str| {
            json!({"events": [{
                "id": reversal,
                "actor": "Fixture teacher",
                "clientTime": "2026-03-01T10:00:00Z",
                "receivedAt": "",
                "payload": {"kind":"reversal","targetId":target,"reason":"Fixture correction"},
            }]})
        };
        assert!(matches!(
            apply(&tx, "/api/events", teacher, &grant, correction(hidden)).await,
            Err(Error::Forbidden),
        ));
        for _ in 0..2 {
            let response = apply(&tx, "/api/events", teacher, &grant, correction(requested))
                .await
                .unwrap();
            let ids: Vec<_> = response["events"]
                .as_array()
                .unwrap()
                .iter()
                .map(|event| event["id"].as_str().unwrap())
                .collect();
            assert_eq!(
                ids,
                [visible.as_str(), requested.as_str(), reversal.as_str()]
            );
        }
        tx.rollback().await.unwrap();
    }

    #[test]
    fn attendance_version_uses_sequence_and_projects_legacy_status_after_reversal() {
        let payload = json!({"kind":"attendance","studentId":"s","enrollmentId":"c","date":"2026-01-12","status":"late"});
        let mark = |id, time, status| {
            let mut mark = payload.clone();
            mark["status"] = json!(status);
            json!({"id":id, "clientTime":time, "payload":mark})
        };
        let correction = |id: &str, target: &str| json!({"id":id,"payload":{"kind":"reversal","targetId":target}});
        let early = mark("early", "2026-01-12T19:00:00Z", "late");
        let late = mark("late", "2026-01-12T01:00:00Z", "absent");
        let forward = correction("forward", "early");
        assert_eq!(
            version(&[forward.clone(), early.clone(), late.clone()], &payload),
            json!({"eventId":"late","status":"absent"})
        );
        let events = [
            forward,
            early,
            late,
            correction("undo", "late"),
            correction("undo-correction", "undo"),
        ];
        assert_eq!(
            version(&events, &payload),
            json!({"eventId":"early","status":"present"})
        );
    }
}
