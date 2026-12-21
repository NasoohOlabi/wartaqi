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
    strict(student, &keys)?;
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
        "INSERT INTO students (id, teacher_id, name, group_name, first_name, last_name, whatsapp, location, birth_year, father_name)
         VALUES ($1::text::uuid, $2::text::uuid, $3, $4, $5, $6, $7, $8, $9, $14)
         ON CONFLICT (id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, name = EXCLUDED.name,
           group_name = CASE WHEN $13 THEN EXCLUDED.group_name ELSE students.group_name END,
           first_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.first_name ELSE EXCLUDED.first_name END,
           last_name = CASE WHEN EXCLUDED.first_name IS NULL AND students.name = EXCLUDED.name THEN students.last_name ELSE EXCLUDED.last_name END,
           whatsapp = CASE WHEN $10 THEN EXCLUDED.whatsapp ELSE students.whatsapp END,
           location = CASE WHEN $11 THEN EXCLUDED.location ELSE students.location END,
           birth_year = CASE WHEN $12 THEN EXCLUDED.birth_year ELSE students.birth_year END,
           father_name = CASE WHEN $15 THEN EXCLUDED.father_name ELSE students.father_name END",
        &[&id, &teacher, &name, &group, &first, &last, &whatsapp, &location, &year, &has_whatsapp, &has_location, &has_year, &correct_group, &father, &has_father],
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
