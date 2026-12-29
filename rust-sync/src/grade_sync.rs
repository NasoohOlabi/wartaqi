use crate::{access::Grant, operation_receipts, writes::Error};
use sanad_core::{
    sync::{self, FieldDecision, ReceiptDecision},
    wire,
};
use serde_json::{Value, json};

const GRADE_FIELDS: [&str; 3] = ["practical", "theory", "notes"];

fn keys(v: &Value, names: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.keys().all(|k| names.contains(&k.as_str())))
}
fn grant(v: &Value) -> bool {
    keys(v, &["id", "expiresAt"])
        && v["id"].as_str().is_some_and(crate::ledger::valid_uuid)
        && (v.get("expiresAt").is_some_and(Value::is_null)
            || v["expiresAt"].as_str().is_some_and(wire::iso_datetime))
}
fn operation(v: &Value) -> bool {
    if !keys(
        v,
        &["kind", "requestId", "editTime", "id", "grant", "fields"],
    ) || v["kind"] != "grade-edit"
        || !v["requestId"]
            .as_str()
            .is_some_and(crate::ledger::valid_uuid)
        || !v["id"].as_str().is_some_and(crate::ledger::valid_uuid)
        || v.get("editTime")
            .is_some_and(|t| !t.as_str().is_some_and(wire::iso_datetime))
        || !grant(&v["grant"])
    {
        return false;
    }
    let f = &v["fields"];
    if !keys(f, &GRADE_FIELDS) || f.as_object().is_none_or(|o| o.is_empty()) {
        return false;
    }
    GRADE_FIELDS.iter().all(|name| {
        f.get(name).is_none_or(|c| {
            keys(c, &["previous", "next"])
                && ["previous", "next"].iter().all(|k| {
                    c.get(k).is_some_and(|x| {
                        if *name == "notes" {
                            x.is_string()
                        } else {
                            x.is_null() || x.as_f64().is_some_and(|n| (0.0..=100.0).contains(&n))
                        }
                    })
                })
        })
    })
}
fn fingerprint_input(subject: &str, op: &Value) -> Option<String> {
    wire::edit_fingerprint_input(subject, op, &GRADE_FIELDS)
}

fn grade_field_decision(name: &str, current: &Value, change: &Value) -> FieldDecision {
    let previous = &change["previous"];
    let next = &change["next"];
    if name == "notes" {
        sync::field_decision(current, previous, next)
    } else {
        sync::field_decision(&current.as_f64(), &previous.as_f64(), &next.as_f64())
    }
}

pub(crate) async fn apply(
    tx: &tokio_postgres::Transaction<'_>,
    subject: &str,
    access: &Grant,
    input: &Value,
) -> Result<Option<Value>, Error> {
    let (op, submitted) = if operation(input) {
        (input, &input["grant"])
    } else if keys(input, &["kind", "operation", "grant"])
        && input["kind"] == "recover-grade-edit"
        && operation(&input["operation"])
        && grant(&input["grant"])
    {
        (&input["operation"], &input["grant"])
    } else {
        return Ok(None);
    };
    let edit_time = op.get("editTime").and_then(Value::as_str);
    let request = op["requestId"].as_str().unwrap();
    if let Some(time) = edit_time {
        let future: bool = tx
            .query_one(
                "SELECT $1::text::timestamptz > clock_timestamp() + interval '5 minutes'",
                &[&time],
            )
            .await?
            .get(0);
        if future {
            return Err(Error::Conflict);
        }
        tx.query_one("SELECT set_config('wartaq.edit_time', $1, true), set_config('wartaq.edit_id', $2, true)", &[&time, &request]).await?;
    }
    if !sync::recovered_grant_matches(
        &op["grant"]["id"].as_str(),
        &submitted["id"].as_str(),
        submitted["expiresAt"].as_str().as_ref(),
        &Some(access.id()),
        access.expires_at().as_ref(),
    ) {
        return Ok(Some(json!({"status":"blocked"})));
    }
    let id = op["id"].as_str().unwrap();
    let serialized = fingerprint_input(subject, op).ok_or(Error::Invalid)?;
    let fingerprint = wire::receipt_fingerprint(&serialized);
    let existing = operation_receipts::lock_and_find(tx, request).await?;
    match sync::receipt_decision(existing.as_ref(), &fingerprint) {
        ReceiptDecision::Replay => return Ok(Some(json!({"status":"accepted"}))),
        ReceiptDecision::Conflict => return Ok(Some(json!({"status":"blocked"}))),
        ReceiptDecision::New => {}
    }
    let Some(row) = tx.query_opt("SELECT practical::float8, theory::float8, notes, COALESCE((edit_time, edit_id) >= ($2::text::timestamptz, $3::text::uuid), false) FROM course_enrollments WHERE id = $1::text::uuid FOR UPDATE", &[&id, &edit_time, &request]).await? else { return Ok(Some(json!({"status":"blocked"}))) };
    let practical: Option<f64> = row.get(0);
    let theory: Option<f64> = row.get(1);
    let notes: String = row.get(2);
    let current = json!({"practical": practical, "theory": theory, "notes": notes});
    if edit_time.is_some() && row.get::<_, bool>(3) {
        return Ok(Some(json!({"status":"conflict", "current":current})));
    }
    let mut next = current.clone();
    let mut changed = false;
    for name in GRADE_FIELDS {
        if let Some(change) = op["fields"].get(name) {
            match grade_field_decision(name, &current[name], change) {
                FieldDecision::Conflict if edit_time.is_none() => {
                    return Ok(Some(json!({"status":"conflict", "current":current})));
                }
                FieldDecision::AlreadyApplied => {}
                FieldDecision::Apply | FieldDecision::Conflict => {
                    next[name] = change["next"].clone();
                    changed = true;
                }
            }
        }
    }
    if changed || edit_time.is_some() {
        let score = |name| {
            next.get(name)
                .filter(|v| !v.is_null())
                .and_then(wire::encoded_scalar)
        };
        let p = score("practical");
        let t = score("theory");
        let n = next["notes"].as_str().unwrap();
        tx.execute("UPDATE course_enrollments SET practical = $2::text::numeric, theory = $3::text::numeric, notes = $4 WHERE id = $1::text::uuid", &[&id, &p, &t, &n]).await?;
    }
    operation_receipts::insert(tx, request, &fingerprint).await?;
    Ok(Some(json!({"status":"accepted"})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn receipt_lock_serializes_uuid_case_variants() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let (mut first, first_connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        let (mut second, second_connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move { first_connection.await.unwrap() });
        tokio::spawn(async move { second_connection.await.unwrap() });
        let first = first.transaction().await.unwrap();
        let second = second.transaction().await.unwrap();
        let lower = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let upper = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
        operation_receipts::lock_and_find(&first, upper)
            .await
            .unwrap();
        let try_lock = "SELECT pg_try_advisory_xact_lock(hashtextextended('grade-sync:' || ($1::text::uuid)::text, 0))";
        assert!(
            !second
                .query_one(try_lock, &[&lower])
                .await
                .unwrap()
                .get::<_, bool>(0)
        );
        first.commit().await.unwrap();
        assert!(
            second
                .query_one(try_lock, &[&lower])
                .await
                .unwrap()
                .get::<_, bool>(0)
        );
        second.rollback().await.unwrap();
    }

    #[test]
    fn timestamped_fingerprint_matches_parsed_typescript_operation() {
        let mut op = json!({
            "kind": "grade-edit", "requestId": "00000000-0000-4000-8000-000000000001",
            "editTime": "2026-11-27T12:00:00.000Z", "id": "00000000-0000-4000-8000-000000000002",
            "grant": {"id": "00000000-0000-4000-8000-000000000003", "expiresAt": null},
            "fields": {"notes": {"previous": "old", "next": "new"}, "practical": {"previous": 1, "next": 2}}
        });
        assert!(operation(&op));
        assert_eq!(
            fingerprint_input("subject", &op).unwrap(),
            "[\"subject\",{\"kind\":\"grade-edit\",\"requestId\":\"00000000-0000-4000-8000-000000000001\",\"editTime\":\"2026-11-27T12:00:00.000Z\",\"id\":\"00000000-0000-4000-8000-000000000002\",\"grant\":{\"id\":\"00000000-0000-4000-8000-000000000003\",\"expiresAt\":null},\"fields\":{\"practical\":{\"previous\":1,\"next\":2},\"notes\":{\"previous\":\"old\",\"next\":\"new\"}}}]"
        );
        op["editTime"] = Value::Null;
        assert!(!operation(&op));
    }

    #[test]
    fn legacy_grade_fingerprint_preserves_wire_numbers_strings_and_uuid_spelling() {
        let op = json!({
            "kind": "grade-edit",
            "requestId": "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
            "id": "00000000-0000-4000-8000-000000000002",
            "grant": {
                "id": "00000000-0000-4000-8000-000000000003",
                "expiresAt": "2026-11-27T12:00:00.012300Z"
            },
            "fields": {
                "notes": {"previous": "old\n\u{1f408}", "next": "new"},
                "theory": {"previous": null, "next": 99.75},
                "practical": {"previous": -0.0, "next": 1e-7}
            }
        });
        assert!(operation(&op));
        let input = fingerprint_input("subject", &op).unwrap();
        assert_eq!(
            wire::receipt_fingerprint(&input),
            "9c400a5791f2e8a1f0a9bb1458165da620744fd80c044c0f93fca64566111213"
        );

        let mut year_zero = op.clone();
        year_zero["grant"]["expiresAt"] = json!("0000-01-01T00:00:00Z");
        assert!(!operation(&year_zero));

        let change = &op["fields"]["practical"];
        assert_eq!(
            grade_field_decision("practical", &json!(0), change),
            FieldDecision::Apply
        );
        assert_eq!(
            grade_field_decision("practical", &json!(1e-7), change),
            FieldDecision::AlreadyApplied
        );
        assert_eq!(
            grade_field_decision("practical", &Value::Null, change),
            FieldDecision::Conflict
        );
    }
}
