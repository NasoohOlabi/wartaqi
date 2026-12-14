use serde_json::Value;
use tokio_postgres::Transaction;

use crate::{ledger::js_trim, writes::Error};

#[derive(Debug)]
pub(crate) enum Conflict {
    FatherNameRequired,
    BirthYearRequired,
    Duplicate,
}

impl Conflict {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::FatherNameRequired => "student_father_name_required",
            Self::BirthYearRequired => "student_birth_year_required",
            Self::Duplicate => "student_duplicate",
        }
    }
}

pub(crate) fn father_name(value: Option<&str>) -> Result<Option<&str>, Error> {
    let value = value.map(js_trim).filter(|name| !name.is_empty());
    if value.is_some_and(|name| name.encode_utf16().count() > 200) {
        return Err(Error::Invalid);
    }
    Ok(value)
}

pub(crate) async fn birth_year(
    tx: &Transaction<'_>,
    value: Option<&Value>,
) -> Result<Option<i32>, Error> {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return Ok(None);
    };
    let year = value.as_i64().ok_or(Error::Invalid)?;
    let current: i32 = tx
        .query_one("SELECT EXTRACT(YEAR FROM now())::int", &[])
        .await?
        .get(0);
    if !(1900..=i64::from(current)).contains(&year) {
        return Err(Error::Invalid);
    }
    Ok(Some(year as i32))
}

// Every creation route holds auth-mutations in a READ COMMITTED transaction.
pub(crate) async fn validate_creation(
    tx: &Transaction<'_>,
    name: &str,
    first: Option<&str>,
    last: Option<&str>,
    father: Option<&str>,
    year: Option<i32>,
) -> Result<(), Error> {
    let row = tx
        .query_one(
            "SELECT public.wartaq_student_identity_conflict($1, $2, $3, $4, $5)",
            &[&name, &first, &last, &father, &year],
        )
        .await?;
    let code: Option<&str> = row.get(0);
    match code {
        None => Ok(()),
        Some(code) => {
            let conflict = [
                Conflict::FatherNameRequired,
                Conflict::BirthYearRequired,
                Conflict::Duplicate,
            ]
            .into_iter()
            .find(|conflict| conflict.code() == code)
            .ok_or_else(|| Error::Other("Unknown student identity conflict".into()))?;
            Err(Error::StudentIdentity(conflict))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{admin_accounts, roster_admin};
    use serde_json::json;

    #[tokio::test]
    async fn roster_and_invites_check_student_identity() {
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
                "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
                &[],
            )
            .await
            .unwrap();
        let id: &str = row.get(0);
        let request: &str = row.get(1);
        let subject: &str = row.get(2);
        let last = &id[..8];
        let legacy = format!("Synthetic Name {last}");
        let invite_path = "/api/admin/accounts/invite";
        admin_accounts::lock_auth(&tx, invite_path).await.unwrap();
        tx.execute(
            "INSERT INTO students (id, name, active) VALUES (gen_random_uuid(), $1, false)",
            &[&legacy],
        )
        .await
        .unwrap();
        let mut student = json!({
            "studentId": id, "firstName": "synthetic\u{00a0} name", "lastName": last,
            "group": "", "active": true, "teacherId": null
        });
        let roster_path = "/api/admin/students";
        assert!(matches!(
            roster_admin::apply(&tx, roster_path, student.clone()).await,
            Err(Error::StudentIdentity(Conflict::FatherNameRequired))
        ));
        student["fatherName"] = json!(" Synthetic Father ");
        student["birthYear"] = json!(2010);
        for _ in 0..2 {
            let board = roster_admin::apply(&tx, roster_path, student.clone())
                .await
                .unwrap();
            let saved = board["students"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["studentId"] == id)
                .unwrap();
            assert_eq!(saved["fatherName"], "Synthetic Father");
        }
        let invite = json!({
            "requestId": request,
            "people": [{"firstName": "Synthetic Name", "lastName": last,
                        "fatherName": "synthetic  father", "birthYear": 2010,
                        "role": "student", "phone": "+12025550180", "phoneConfirmed": true}]
        });
        assert!(matches!(
            admin_accounts::apply(
                &tx,
                invite_path,
                subject,
                invite,
                admin_accounts::InvitationDelivery::Browser("fixture"),
            )
            .await,
            Err(Error::StudentIdentity(Conflict::Duplicate))
        ));
        tx.rollback().await.unwrap();
    }
}
