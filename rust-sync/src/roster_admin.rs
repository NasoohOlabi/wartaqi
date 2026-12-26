use crate::{
    ledger::{js_trim, valid_uuid},
    student_identity,
    writes::Error,
};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

fn strict(value: &Value, keys: &[&str]) -> Result<(), Error> {
    let object = value.as_object().ok_or(Error::Invalid)?;
    if object.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn uuid<'a>(value: &'a Value, key: &str) -> Result<&'a str, Error> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| valid_uuid(s))
        .ok_or(Error::Invalid)
}
fn string<'a>(value: &'a Value, key: &str, min: usize, max: usize) -> Result<&'a str, Error> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(js_trim)
        .filter(|s| (min..=max).contains(&s.encode_utf16().count()))
        .ok_or(Error::Invalid)
}
fn optional_string<'a>(value: &'a Value, key: &str, max: usize) -> Result<Option<&'a str>, Error> {
    match value.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => Ok(Some(string(value, key, 0, max)?).filter(|s| !s.is_empty())),
    }
}

pub(crate) const CONTACT_PHONE_FIELDS: [(&str, usize); 5] = [
    ("personalPhone", 40),
    ("fatherPhone", 40),
    ("motherPhone", 40),
    ("otherPhone", 40),
    ("otherPhoneLabel", 60),
];

fn contact_phone_patch(student: &Value) -> Result<Value, Error> {
    let mut patch = serde_json::Map::new();
    for (field, max) in CONTACT_PHONE_FIELDS {
        if student.get(field).is_some() {
            patch.insert(
                field.to_owned(),
                json!(optional_string(student, field, max)?),
            );
        }
    }
    Ok(Value::Object(patch))
}

pub(crate) async fn apply(tx: &Transaction<'_>, path: &str, body: Value) -> Result<Value, Error> {
    let combined = path == "/api/admin/students/enroll";
    if combined {
        strict(&body, &["student", "enrollment", "enrollments"])?;
    }
    let student = if combined {
        body.get("student").ok_or(Error::Invalid)?
    } else {
        &body
    };
    let split = student.get("name").is_none();
    let mut keys = vec![
        "studentId",
        "teacherId",
        "group",
        "active",
        "whatsapp",
        "location",
        "birthYear",
        "fatherName",
    ];
    if split {
        keys.extend(["firstName", "lastName"]);
    } else {
        keys.push("name");
    }
    if !combined {
        keys.push("expectedGroup");
    }
    keys.extend(CONTACT_PHONE_FIELDS.map(|(field, _)| field));
    strict(student, &keys)?;
    let contacts = contact_phone_patch(student)?;
    let expected_group = match student.get("expectedGroup") {
        None => None,
        Some(Value::String(value)) => Some(value.as_str()),
        Some(_) => return Err(Error::Invalid),
    };
    let id = uuid(student, "studentId")?;
    let teacher = match student.get("teacherId") {
        Some(Value::Null) => None,
        Some(Value::String(s)) if valid_uuid(s) => Some(s.as_str()),
        _ => return Err(Error::Invalid),
    };
    let group = string(student, "group", 0, 100)?;
    // Older clients may still send the retired roster flag.
    if student
        .get("active")
        .is_some_and(|value| !value.is_boolean())
    {
        return Err(Error::Invalid);
    }
    let (name, first, last) = if split {
        let first = string(student, "firstName", 1, 200)?;
        let last = string(student, "lastName", 0, 200)?;
        let name = if last.is_empty() {
            first.to_owned()
        } else {
            format!("{first} {last}")
        };
        if name.encode_utf16().count() > 200 {
            return Err(Error::Invalid);
        }
        (name, Some(first), Some(last))
    } else {
        (string(student, "name", 1, 200)?.to_owned(), None, None)
    };
    let whatsapp = optional_string(student, "whatsapp", 40)?;
    let location = optional_string(student, "location", 200)?;
    let father = optional_string(student, "fatherName", 200)?;
    let year = student_identity::birth_year(tx, student.get("birthYear")).await?;
    let values = if combined {
        match (body.get("enrollment"), body.get("enrollments")) {
            (Some(value), None) => vec![value.clone()],
            (None, Some(Value::Array(values))) if !values.is_empty() => values.clone(),
            _ => return Err(Error::Invalid),
        }
    } else {
        Vec::new()
    };
    let mut enrollments = Vec::with_capacity(values.len());
    let mut ids = std::collections::HashSet::new();
    let mut courses = std::collections::HashSet::new();
    for mut value in values {
        strict(&value, &["id", "courseId", "teacherId", "level"])?;
        let course = uuid(&value, "courseId")?.to_ascii_lowercase();
        let enrollment_id = uuid(&value, "id")?.to_ascii_lowercase();
        if !courses.insert(course.clone()) || !ids.insert(enrollment_id.clone()) {
            return Err(Error::Invalid);
        }
        value["courseId"] = json!(course);
        value["id"] = json!(enrollment_id);
        enrollments.push((course, value));
    }
    enrollments.sort_by(|a, b| a.0.cmp(&b.0));
    for (course, _) in &enrollments {
        tx.query_one(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            &[course],
        )
        .await?;
    }
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&id],
    )
    .await?;
    let current = tx
        .query_opt(
            "SELECT teacher_id::text, group_name, whatsapp FROM students WHERE id = $1::text::uuid FOR UPDATE",
            &[&id],
        )
        .await?;
    if let Some(expected) = expected_group {
        let Some(row) = current.as_ref() else {
            return Err(Error::Invalid);
        };
        let stored_group: String = row.get(1);
        if stored_group != expected {
            return Err(Error::Conflict);
        }
    }
    if let Some(teacher) = teacher {
        let old = current
            .as_ref()
            .and_then(|row| row.get::<_, Option<String>>(0));
        if old.as_deref() != Some(teacher) && tx.query_opt("SELECT t.id FROM teachers t JOIN app_accounts a ON a.teacher_id = t.id WHERE t.id = $1::text::uuid AND a.role = 'teacher' AND a.active AND (a.expires_at IS NULL OR a.expires_at > now()) AND t.active AND (t.expires_at IS NULL OR t.expires_at > now()) FOR SHARE OF t, a", &[&teacher]).await?.is_none() { return Err(Error::Invalid) }
    }
    if current.is_none() {
        student_identity::validate_creation(tx, &name, first, last, father, year).await?;
    }
    let has_whatsapp = student.get("whatsapp").is_some();
    let has_location = student.get("location").is_some();
    let has_year = student.get("birthYear").is_some();
    let correct_group = expected_group.is_some();
    let has_father = student.get("fatherName").is_some();
    let previous_phone = current
        .as_ref()
        .and_then(|row| row.get::<_, Option<&str>>(2));
    tx.execute(
        "INSERT INTO students (id, teacher_id, name, group_name, first_name, last_name, whatsapp, location, birth_year, father_name,
                               personal_phone, father_phone, mother_phone, other_phone, other_phone_label)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4, $5, $6, $7, $8, $9, $14,
                 $16::jsonb ->> 'personalPhone', $16 ->> 'fatherPhone', $16 ->> 'motherPhone', $16 ->> 'otherPhone', $16 ->> 'otherPhoneLabel')
         ON CONFLICT (id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, name = EXCLUDED.name,
           group_name = CASE WHEN $13 THEN EXCLUDED.group_name ELSE students.group_name END,
           first_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.first_name ELSE EXCLUDED.first_name END,
           last_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.last_name ELSE EXCLUDED.last_name END,
           whatsapp = CASE WHEN $10 THEN EXCLUDED.whatsapp ELSE students.whatsapp END,
           location = CASE WHEN $11 THEN EXCLUDED.location ELSE students.location END,
           birth_year = CASE WHEN $12 THEN EXCLUDED.birth_year ELSE students.birth_year END,
           father_name = CASE WHEN $15 THEN EXCLUDED.father_name ELSE students.father_name END,
           personal_phone = CASE WHEN $16 ? 'personalPhone' THEN EXCLUDED.personal_phone ELSE students.personal_phone END,
           father_phone = CASE WHEN $16 ? 'fatherPhone' THEN EXCLUDED.father_phone ELSE students.father_phone END,
           mother_phone = CASE WHEN $16 ? 'motherPhone' THEN EXCLUDED.mother_phone ELSE students.mother_phone END,
           other_phone = CASE WHEN $16 ? 'otherPhone' THEN EXCLUDED.other_phone ELSE students.other_phone END,
           other_phone_label = CASE WHEN $16 ? 'otherPhoneLabel' THEN EXCLUDED.other_phone_label ELSE students.other_phone_label END",
        &[&id, &teacher, &name, &group, &first, &last, &whatsapp, &location, &year, &has_whatsapp, &has_location, &has_year, &correct_group, &father, &has_father, &contacts],
    ).await?;
    crate::roster_accounts::reconcile_student(
        tx,
        id,
        previous_phone,
        has_whatsapp && whatsapp != previous_phone,
    )
    .await?;
    for (_, membership) in &mut enrollments {
        membership["studentId"] = json!(id);
        membership["active"] = json!(true);
        crate::catalog::apply(
            tx,
            "/api/admin/enrollments/membership",
            membership.clone(),
            false,
        )
        .await?;
    }
    crate::staff_reads::admin_board(tx)
        .await
        .map_err(Error::Other)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn student_contact_phone_patch_distinguishes_omission_from_clear() {
        let patch = contact_phone_patch(&json!({
            "personalPhone": "  0900000001  ",
            "fatherPhone": " ",
            "otherPhoneLabel": null
        }))
        .unwrap();
        assert_eq!(
            patch,
            json!({"personalPhone":"0900000001","fatherPhone":null,"otherPhoneLabel":null})
        );
        assert!(contact_phone_patch(&json!({"motherPhone": "x".repeat(41)})).is_err());
        assert!(contact_phone_patch(&json!({"otherPhoneLabel": 42})).is_err());
    }

    #[tokio::test]
    async fn student_contact_phones_keep_omitted_columns_and_respect_staff_scope() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let tx = client.transaction().await.unwrap();
        let row = tx
            .query_one(
                "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,3))",
                &[],
            )
            .await
            .unwrap();
        let ids: Vec<String> = row.get(0);
        let [teacher, assigned, unassigned]: &[String; 3] = ids.as_slice().try_into().unwrap();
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
            "INSERT INTO students (id, name, teacher_id, whatsapp, mother_phone)
             VALUES ($1::text::uuid, 'Fixture assigned', $2::text::uuid, '0900000000', '0900000003'),
                    ($3::text::uuid, 'Fixture unassigned', NULL, NULL, '0900000006')",
            &[assigned, teacher, unassigned],
        )
        .await
        .unwrap();

        let mut input = json!({
            "studentId":assigned,"teacherId":teacher,"name":"Fixture assigned","group":"",
            "personalPhone":" 0900000001 ","fatherPhone":"0900000002","otherPhone":"0900000004",
            "otherPhoneLabel":"Home"
        });
        apply(&tx, "/api/admin/students", input.clone())
            .await
            .unwrap();
        for field in ["personalPhone", "fatherPhone"] {
            input.as_object_mut().unwrap().remove(field);
        }
        input["otherPhone"] = Value::Null;
        input["otherPhoneLabel"] = Value::Null;
        let board = apply(&tx, "/api/admin/students", input).await.unwrap();
        let records = board["students"].as_array().unwrap();
        let saved = records
            .iter()
            .find(|row| row["studentId"] == *assigned)
            .unwrap();
        assert_eq!(saved["whatsapp"], "0900000000");
        assert_eq!(saved["personalPhone"], "0900000001");
        assert_eq!(saved["fatherPhone"], "0900000002");
        assert_eq!(saved["motherPhone"], "0900000003");
        assert!(saved.get("otherPhone").is_none());
        assert!(saved.get("otherPhoneLabel").is_none());

        let grant = crate::access::load(&tx, teacher).await.unwrap().unwrap();
        let snapshot = crate::staff_reads::snapshot(&tx, &grant).await.unwrap();
        let records = snapshot["students"].as_array().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["studentId"], *assigned);
        assert_eq!(records[0]["motherPhone"], "0900000003");
        let tool_snapshot = crate::staff_reads::tool_snapshot(&tx, &grant)
            .await
            .unwrap();
        assert!(tool_snapshot["students"][0].get("motherPhone").is_none());
        tx.rollback().await.unwrap();
    }
}
