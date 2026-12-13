use crate::access::Grant;
use crate::ledger::{InvalidData, VISIBLE_LEDGER_EVENT, date, decode_event, valid_uuid};
use futures_util::TryStreamExt;
use serde_json::Value;
use std::collections::BTreeMap;
use tokio_postgres::Transaction;

type Error = Box<dyn std::error::Error + Send + Sync>;

pub(crate) type SessionDates = BTreeMap<String, Vec<String>>;

/// Dates established by classmates for one student's active enrollments.
pub(crate) async fn peer_session_dates(
    tx: &Transaction<'_>,
    student_id: &str,
) -> Result<SessionDates, tokio_postgres::Error> {
    session_dates(
        tx,
        student_id,
        "s.id = $1::text::uuid",
        "s.id <> $1::text::uuid",
    )
    .await
}

/// Dates established outside the teacher's notebook, keyed by eligible local enrollments.
pub(crate) async fn outside_roster_session_dates(
    tx: &Transaction<'_>,
    grant: &Grant,
) -> Result<SessionDates, tokio_postgres::Error> {
    if grant.is_admin() || grant.is_student() || !grant.can_read() {
        return Ok(SessionDates::new());
    }
    session_dates(
        tx,
        grant.id(),
        "s.teacher_id = $1::text::uuid",
        "(s.teacher_id IS DISTINCT FROM $1::text::uuid OR NOT s.active)",
    )
    .await
}

async fn session_dates(
    tx: &Transaction<'_>,
    id: &str,
    recipient_scope: &str,
    peer_scope: &str,
) -> Result<SessionDates, tokio_postgres::Error> {
    // A surviving clear wins the sequence fold and cannot establish a course date.
    // Both storage layouts keep date and status in the payload and link the enrollment.
    let sql = format!(
        "WITH recipients AS MATERIALIZED (
           SELECT ce.id, ce.course_id FROM course_enrollments ce JOIN students s ON s.id=ce.student_id
           WHERE ce.active AND s.active AND {recipient_scope}
         ), latest AS (
           SELECT DISTINCT ON (ce.id, e.payload->>'date')
             ce.course_id, e.payload->>'date' AS day, e.payload->>'status' AS status
           FROM (SELECT DISTINCT course_id FROM recipients) courses
           JOIN course_enrollments ce ON ce.course_id=courses.course_id
           JOIN students s ON s.id=ce.student_id
           JOIN events e ON e.enrollment_id=ce.id AND e.student_id=ce.student_id
           WHERE {peer_scope} AND e.payload->>'kind'='attendance'
             AND (e.payload_packed OR e.payload->>'studentId'=e.student_id::text)
             AND NOT EXISTS (
               SELECT 1 FROM events r WHERE r.student_id=e.student_id
                 AND r.payload->>'kind'='reversal' AND r.payload->>'targetId'=e.id::text
                 AND r.sequence > e.sequence
             )
           ORDER BY ce.id, e.payload->>'date', e.sequence DESC
         ), session_days AS (
           SELECT DISTINCT course_id, day FROM latest
           WHERE status IN ('present','absent','excused','early','late')
         )
         SELECT recipients.id::text, session_days.day
         FROM recipients JOIN session_days USING (course_id)
         ORDER BY 1, 2"
    );
    let mut dates = SessionDates::new();
    for row in tx.query(&sql, &[&id]).await? {
        let day: Option<String> = row.try_get(1)?;
        if let Some(day) = day.filter(|value| date(value)) {
            dates.entry(row.try_get(0)?).or_default().push(day);
        }
    }
    Ok(dates)
}

/// Complete visible ledger for one student; roster and assignments come from the snapshot.
pub(crate) async fn events(
    tx: &Transaction<'_>,
    grant: &Grant,
    student_id: &str,
) -> Result<Vec<Value>, Error> {
    if grant.is_student() || !grant.can_read() || !valid_uuid(student_id) {
        return Err(InvalidData.into());
    }
    let scope = if grant.is_admin() {
        "true"
    } else {
        "s.active AND s.teacher_id = $2::text::uuid"
    };
    let sql = format!(
        r#"SELECT e.id::text AS id, e.actor::text AS actor,
        to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS client_time,
        to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
        wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload
        FROM events e JOIN students s ON s.id=e.student_id
        WHERE e.student_id=$1::text::uuid AND $2::text IS NOT NULL AND {scope}
          AND {VISIBLE_LEDGER_EVENT}
        ORDER BY e.sequence"#
    );
    let statement = tx.prepare(&sql).await?;
    let teacher_id = grant.id();
    let rows = tx.query_raw(&statement, [student_id, teacher_id]).await?;
    futures_util::pin_mut!(rows);
    let mut events = Vec::new();
    while let Some(row) = rows.try_next().await? {
        events.push(decode_event(&row)?);
    }
    Ok(events)
}
