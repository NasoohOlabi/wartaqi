use crate::{auth_browser, ledger::valid_uuid, roster_accounts, writes::Error};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Field {
    Whatsapp,
    PersonalPhone,
    FatherPhone,
    MotherPhone,
    OtherPhone,
}

impl Field {
    fn column(&self) -> &'static str {
        match self {
            Self::Whatsapp => "whatsapp",
            Self::PersonalPhone => "personal_phone",
            Self::FatherPhone => "father_phone",
            Self::MotherPhone => "mother_phone",
            Self::OtherPhone => "other_phone",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Assignment {
    course_id: String,
    student_id: String,
    field: Field,
    phone: String,
}

impl Assignment {
    fn parse(input: Value) -> Result<Self, Error> {
        let assignment: Self = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
        if !valid_uuid(&assignment.course_id)
            || !valid_uuid(&assignment.student_id)
            || !canonical_phone(&assignment.phone)
        {
            return Err(Error::Invalid);
        }
        Ok(assignment)
    }
}

pub(crate) fn canonical_phone(phone: &str) -> bool {
    auth_browser::phone(phone).as_deref() == Some(phone)
}

// The admin route acquires the auth-mutations lock before reading the current grant.
pub(crate) async fn assign(tx: &Transaction<'_>, input: Value) -> Result<Value, Error> {
    let Assignment {
        course_id,
        student_id,
        field,
        phone,
    } = Assignment::parse(input)?;

    // Match course closure and enrollment writes by locking the student before the course.
    let column = field.column();
    tx.query_opt(
        &format!(
            "SELECT id FROM students WHERE id = $1::text::uuid AND NULLIF({column}, '') IS NULL
             FOR NO KEY UPDATE"
        ),
        &[&student_id],
    )
    .await?
    .ok_or(Error::Conflict)?;
    tx.query_opt(
        "SELECT id FROM courses WHERE id = $1::text::uuid AND open FOR SHARE",
        &[&course_id],
    )
    .await?
    .ok_or(Error::Invalid)?;

    tx.execute(
        &format!("UPDATE students SET {column} = $2 WHERE id = $1::text::uuid"),
        &[&student_id, &phone],
    )
    .await?;
    if matches!(field, Field::Whatsapp) {
        roster_accounts::reconcile_student(tx, &student_id, None, true).await?;
    }
    Ok(json!({"saved": true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    const COURSE: &str = "11111111-1111-4111-8111-111111111111";
    const STUDENT: &str = "22222222-2222-4222-8222-222222222222";

    fn input(course: &str, student: &str, field: &str, phone: &str) -> Value {
        json!({"courseId": course, "studentId": student, "field": field, "phone": phone})
    }

    #[test]
    fn assignment_accepts_only_known_fields_and_canonical_numbers() {
        for field in [
            "whatsapp",
            "personalPhone",
            "fatherPhone",
            "motherPhone",
            "otherPhone",
        ] {
            assert!(Assignment::parse(input(COURSE, STUDENT, field, "+12025550129")).is_ok());
        }
        for phone in [
            "+02025550129",
            "+12025550129 ext 2",
            "+١٢٠٢٥٥٥٠١٢٩",
            "12025550129",
        ] {
            assert!(matches!(
                Assignment::parse(input(COURSE, STUDENT, "whatsapp", phone)),
                Err(Error::Invalid)
            ));
        }
        for (course, student, field) in [
            ("bad-id", STUDENT, "whatsapp"),
            (COURSE, "bad-id", "whatsapp"),
            (COURSE, STUDENT, "otherPhoneLabel"),
        ] {
            assert!(matches!(
                Assignment::parse(input(course, student, field, "+12025550129")),
                Err(Error::Invalid)
            ));
        }
    }

    #[tokio::test]
    async fn assignment_preserves_existing_fields_and_reconciles_only_primary() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        let connection = tokio::spawn(connection);
        let tx = client.transaction().await.unwrap();
        tx.query_one(
            "SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))",
            &[],
        )
        .await
        .unwrap();
        let course: String = tx
            .query_one("INSERT INTO courses (id, name, open) VALUES (gen_random_uuid(), 'Synthetic Community course', false) RETURNING id::text", &[])
            .await
            .unwrap()
            .get(0);
        let student: String = tx
            .query_one("INSERT INTO students (id, name, active, personal_phone) VALUES (gen_random_uuid(), 'Synthetic Community student', false, '') RETURNING id::text", &[])
            .await
            .unwrap()
            .get(0);
        let apply = |field, phone| input(&course, &student, field, phone);
        assert!(matches!(
            assign(&tx, apply("fatherPhone", "+12025550129")).await,
            Err(Error::Invalid)
        ));
        tx.execute(
            "UPDATE courses SET open = true WHERE id = $1::text::uuid",
            &[&course],
        )
        .await
        .unwrap();

        for (field, phone) in [
            ("personalPhone", "+12025550128"),
            ("fatherPhone", "+12025550129"),
            ("motherPhone", "+12025550130"),
            ("otherPhone", "+12025550131"),
        ] {
            assert_eq!(
                assign(&tx, apply(field, phone)).await.unwrap(),
                json!({"saved": true})
            );
        }
        assert!(matches!(
            assign(&tx, apply("fatherPhone", "+12025550132")).await,
            Err(Error::Conflict)
        ));
        assert!(
            tx.query_opt(
                "SELECT 1 FROM app_accounts WHERE student_id = $1::text::uuid",
                &[&student]
            )
            .await
            .unwrap()
            .is_none()
        );

        let primary = "+12025550133";
        assert_eq!(
            assign(&tx, apply("whatsapp", primary)).await.unwrap(),
            json!({"saved": true})
        );
        assert!(matches!(
            assign(&tx, apply("whatsapp", "+12025550134")).await,
            Err(Error::Conflict)
        ));
        let row = tx
            .query_one("SELECT s.whatsapp, s.personal_phone, s.father_phone, s.mother_phone, s.other_phone, s.active, a.verified_phone
                        FROM students s JOIN app_accounts a ON a.student_id = s.id WHERE s.id = $1::text::uuid", &[&student])
            .await
            .unwrap();
        for (index, phone) in [
            primary,
            "+12025550128",
            "+12025550129",
            "+12025550130",
            "+12025550131",
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(row.get::<_, &str>(index), phone);
        }
        assert!(!row.get::<_, bool>(5));
        assert_eq!(row.get::<_, &str>(6), primary);
        tx.rollback().await.unwrap();
        drop(client);
        connection.await.unwrap().unwrap();
    }
}
