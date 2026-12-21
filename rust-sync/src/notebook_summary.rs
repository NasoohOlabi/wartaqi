use crate::access::Grant;
use crate::ledger::{
    InvalidData, NOTEBOOK_EVENT_PAYLOAD, NotebookEvent, notebook_event, valid_uuid,
};
use futures_util::TryStreamExt;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use tokio_postgres::Transaction;

type Error = Box<dyn std::error::Error + Send + Sync>;

/// Exact surviving marks and note counts, without event identities or note contents.
/// Each marks row is [student index, enrollment index or null, marks].
/// Each mark is date index * 3 + status (present=0, absent=1, excused=2).
/// Notes rows are [student index, count]. Dictionaries and rows are sorted.
#[derive(Serialize)]
pub(crate) struct Summary {
    dates: Vec<String>,
    enrollments: Vec<String>,
    marks: Vec<(usize, Option<usize>, Vec<usize>)>,
    notes: Vec<(usize, u64)>,
    students: Vec<String>,
}

pub(crate) async fn summary(
    tx: &Transaction<'_>,
    grant: &Grant,
    course_id: Option<&str>,
    all_courses: bool,
) -> Result<Summary, Error> {
    if grant.is_student() || !grant.can_read() || course_id.is_some_and(|id| !valid_uuid(id)) {
        return Err(InvalidData.into());
    }
    let scope = if grant.is_admin() {
        "true"
    } else {
        "s.teacher_id = $1::text::uuid"
    };
    let sql = format!(
        r#"SELECT e.id::text AS id, e.actor::text AS actor,
        to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS client_time,
        to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
        {NOTEBOOK_EVENT_PAYLOAD}
        FROM events e JOIN students s ON s.id=e.student_id
        LEFT JOIN course_enrollments ce ON ce.id=e.enrollment_id
        WHERE $1::text IS NOT NULL AND {scope} AND
          (e.payload->>'kind' IN ('reversal', 'note') OR
           (e.payload->>'kind' = 'attendance' AND
            ($3 OR ($2::text IS NULL AND e.enrollment_id IS NULL) OR ce.course_id=$2::text::uuid)))
        ORDER BY e.sequence DESC"#
    );
    let teacher_id = grant.id();
    let rows = tx
        .query_raw(
            &sql,
            [
                &teacher_id as &(dyn tokio_postgres::types::ToSql + Sync),
                &course_id,
                &all_courses,
            ],
        )
        .await?;
    futures_util::pin_mut!(rows);
    let mut fold = Fold::default();
    while let Some(row) = rows.try_next().await? {
        fold.push(&notebook_event(&row)?);
    }
    Ok(fold.finish())
}

/// Store row identities and dates once and use row indices for each date's marks.
#[derive(Default)]
pub(crate) struct AttendanceByDate<T> {
    students: BTreeMap<String, BTreeMap<String, usize>>,
    row_count: usize,
    days: BTreeMap<String, HashMap<usize, T>>,
}

impl<T> AttendanceByDate<T> {
    // The first unreversed entry wins, including a clear.
    pub(crate) fn record_first(
        &mut self,
        student: &str,
        enrollment: Option<&str>,
        date: &str,
        value: T,
    ) -> bool {
        let rows = match self.students.get_mut(student) {
            Some(rows) => rows,
            None => self.students.entry(student.to_owned()).or_default(),
        };
        // An empty enrollment key represents an unscoped mark.
        let enrollment = enrollment.unwrap_or("");
        let index = match rows.get(enrollment) {
            Some(&index) => index,
            None => {
                let index = self.row_count;
                rows.insert(enrollment.to_owned(), index);
                self.row_count += 1;
                index
            }
        };
        let day = match self.days.get_mut(date) {
            Some(day) => day,
            None => self.days.entry(date.to_owned()).or_default(),
        };
        if let std::collections::hash_map::Entry::Vacant(slot) = day.entry(index) {
            slot.insert(value);
            true
        } else {
            false
        }
    }
}

#[derive(Default)]
struct Fold {
    reversed: HashSet<String>,
    attendance: AttendanceByDate<Option<u8>>,
    notes: BTreeMap<String, u64>,
}

impl Fold {
    // Reverse database sequence: only a later reversal can cancel a target.
    fn push(&mut self, event: &NotebookEvent<'_>) {
        if let NotebookEvent::Canonical(event) = event
            && event["payload"]["kind"] == "reversal"
        {
            self.reversed
                .insert(event["payload"]["targetId"].as_str().unwrap().to_owned());
            return;
        }
        if self.reversed.contains(event.id()) {
            return;
        }
        if let Some(mark) = event.attendance() {
            let status = match mark.status {
                Some("present" | "early" | "late") => Some(0),
                Some("absent") => Some(1),
                Some("excused") => Some(2),
                _ => None,
            };
            self.attendance
                .record_first(mark.student, mark.enrollment, mark.date, status);
        } else if let NotebookEvent::Canonical(event) = event
            && event["payload"]["kind"] == "note"
        {
            let student = event["payload"]["studentId"].as_str().unwrap();
            if !student.is_empty() {
                *self.notes.entry(student.to_owned()).or_default() += 1;
            }
        }
    }

    fn finish(self) -> Summary {
        let AttendanceByDate {
            students: mut rows,
            row_count,
            days,
        } = self.attendance;
        let mut dates = Vec::new();
        let mut codes = vec![Vec::new(); row_count];
        for (date, cells) in days {
            let mut used = false;
            for (row, status) in cells {
                if let Some(status) = status {
                    used = true;
                    codes[row].push(dates.len() * 3 + usize::from(status));
                }
            }
            if used {
                dates.push(date);
            }
        }
        rows.retain(|_, rows| {
            rows.retain(|_, index| !codes[*index].is_empty());
            !rows.is_empty()
        });
        let students: Vec<_> = rows
            .keys()
            .cloned()
            .chain(self.notes.keys().cloned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let enrollments: Vec<_> = rows
            .values()
            .flat_map(|rows| rows.keys())
            .filter(|id| !id.is_empty())
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        let student_indices: HashMap<_, _> = students
            .iter()
            .enumerate()
            .map(|(i, value)| (value, i))
            .collect();
        let enrollment_indices: HashMap<_, _> = enrollments
            .iter()
            .enumerate()
            .map(|(i, value)| (value, i))
            .collect();
        let mut marks = Vec::new();
        for (student, rows) in rows {
            for (enrollment, row) in rows {
                marks.push((
                    student_indices[&student],
                    enrollment_indices.get(&enrollment).copied(),
                    std::mem::take(&mut codes[row]),
                ));
            }
        }
        let notes: Vec<_> = self
            .notes
            .into_iter()
            .map(|(student, count)| (student_indices[&student], count))
            .collect();
        Summary {
            dates,
            enrollments,
            marks,
            notes,
            students,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sparse_rows_sort_by_identity_and_skip_cleared_dates() {
        let mut fold = Fold::default();
        for (student, enrollment, date, status) in [
            ("z", Some("a"), "2026-03-01", Some("excused")),
            ("a", Some("b"), "2026-03-03", Some("present")),
            ("x", Some("clear-only"), "2026-03-02", None),
            ("x", Some("clear-only"), "2026-03-02", Some("present")),
            ("a", None, "2026-03-01", Some("absent")),
            ("a", Some("b"), "2026-03-01", Some("early")),
            ("a", Some("b"), "2026-03-03", Some("absent")),
        ] {
            let mut payload = json!({
                "kind": "attendance", "studentId": student, "date": date, "status": status,
            });
            if let Some(enrollment) = enrollment {
                payload["enrollmentId"] = json!(enrollment);
            }
            fold.push(&NotebookEvent::Canonical(
                json!({"id": "mark", "payload": payload}),
            ));
        }
        fold.push(&NotebookEvent::Canonical(
            json!({"id":"note","payload":{"kind":"note","studentId":"note-only"}}),
        ));
        assert_eq!(
            serde_json::to_value(fold.finish()).unwrap(),
            json!({
                "dates": ["2026-03-01", "2026-03-03"],
                "enrollments": ["a", "b"],
                "students": ["a", "note-only", "z"],
                "marks": [[0, null, [1]], [0, 1, [0, 3]], [2, 0, [2]]],
                "notes": [[1, 1]],
            })
        );
    }
    #[test]
    fn folds_reversals_clears_notes_and_legacy_statuses() {
        let mut fold = Fold::default();
        for event in [
            json!({"id":"r1","payload":{"kind":"reversal","targetId":"clear"}}),
            json!({"id":"r2","payload":{"kind":"reversal","targetId":"note2"}}),
            json!({"id":"clear","payload":{"kind":"attendance","studentId":"s","enrollmentId":"e","date":"2026-01-01","status":null}}),
            json!({"id":"late","payload":{"kind":"attendance","studentId":"s","enrollmentId":"e","date":"2026-01-01","status":"late"}}),
            json!({"id":"clear2","payload":{"kind":"attendance","studentId":"s","date":"2026-01-02","status":null}}),
            json!({"id":"old","payload":{"kind":"attendance","studentId":"s","date":"2026-01-02","status":"absent"}}),
            json!({"id":"note2","payload":{"kind":"note","studentId":"s"}}),
            json!({"id":"note1","payload":{"kind":"note","studentId":"s"}}),
        ] {
            fold.push(&NotebookEvent::Canonical(event));
        }
        assert_eq!(
            serde_json::to_value(fold.finish()).unwrap(),
            json!({"dates":["2026-01-01"],"students":["s"],"enrollments":["e"],"marks":[[0,0,[0]]],"notes":[[0,1]]})
        );
    }
}
