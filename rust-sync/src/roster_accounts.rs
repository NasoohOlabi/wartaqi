use serde::Deserialize;
use serde_json::Value;
use tokio_postgres::Transaction;

use crate::{auth_browser, ledger, staff_reads, writes::Error};

async fn reconcile(
    tx: &Transaction<'_>,
    role: &str,
    roster_id: &str,
    previous_phone: Option<&str>,
    phone_edited: bool,
) -> Result<(), Error> {
    tx.query_one(
        "SELECT wartaq_reconcile_roster_accounts(
            $1, ARRAY[$2::text::uuid], ARRAY[wartaq_roster_phone($3)],
            CASE WHEN $4 THEN ARRAY[$2::text::uuid] ELSE ARRAY[]::uuid[] END
        )",
        &[&role, &roster_id, &previous_phone, &phone_edited],
    )
    .await?;
    Ok(())
}

pub(crate) async fn reconcile_student(
    tx: &Transaction<'_>,
    student_id: &str,
    previous_phone: Option<&str>,
    phone_edited: bool,
) -> Result<(), Error> {
    reconcile(tx, "student", student_id, previous_phone, phone_edited).await
}

pub(crate) async fn set_student_phone(
    tx: &Transaction<'_>,
    student_id: &str,
    phone: &str,
) -> Result<(), Error> {
    let row = tx
        .query_opt(
            "SELECT whatsapp FROM students WHERE id = $1::text::uuid AND active FOR UPDATE",
            &[&student_id],
        )
        .await?
        .ok_or(Error::Invalid)?;
    let previous_phone: Option<&str> = row.get(0);
    if previous_phone != Some(phone) {
        tx.execute(
            "UPDATE students SET whatsapp = $2 WHERE id = $1::text::uuid",
            &[&student_id, &phone],
        )
        .await?;
    }
    reconcile_student(tx, student_id, previous_phone, true).await
}

pub(crate) async fn set_teacher_phone(
    tx: &Transaction<'_>,
    teacher_id: &str,
    phone: &str,
) -> Result<(), Error> {
    let row = tx
        .query_opt(
            "SELECT t.roster_phone, a.verified_phone FROM teachers t
             LEFT JOIN app_accounts a ON a.teacher_id = t.id
             WHERE t.id = $1::text::uuid AND t.active
               AND (t.expires_at IS NULL OR t.expires_at > now())
               AND (a.role = 'teacher' OR (a.role IS NULL AND t.roster_managed)) FOR UPDATE OF t",
            &[&teacher_id],
        )
        .await?
        .ok_or(Error::Invalid)?;
    let previous_phone = row
        .get::<_, Option<&str>>(0)
        .or_else(|| row.get::<_, Option<&str>>(1));
    tx.execute(
        "UPDATE teachers SET roster_phone = $2, roster_managed = true WHERE id = $1::text::uuid",
        &[&teacher_id, &phone],
    )
    .await?;
    reconcile(tx, "teacher", teacher_id, previous_phone, true).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TeacherCreate {
    teacher_id: String,
    name: String,
    phone: Option<String>,
    phone_confirmed: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TeacherPhone {
    teacher_id: String,
    phone: String,
    phone_confirmed: bool,
}

fn confirmed_phone(phone: &str, confirmed: bool) -> Result<String, Error> {
    if !confirmed {
        return Err(Error::Invalid);
    }
    auth_browser::phone(phone).ok_or(Error::Invalid)
}

pub(crate) async fn apply_teacher(
    tx: &Transaction<'_>,
    path: &str,
    input: Value,
) -> Result<Value, Error> {
    match path {
        "/api/admin/teachers/create" => {
            let body: TeacherCreate = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
            let id = &body.teacher_id;
            let name = ledger::js_trim(&body.name);
            if !ledger::valid_uuid(id) || !(1..=100).contains(&name.encode_utf16().count()) {
                return Err(Error::Invalid);
            }
            let phone = body
                .phone
                .as_deref()
                .map(|value| confirmed_phone(value, body.phone_confirmed == Some(true)))
                .transpose()?;
            let created = tx
                .execute(
                    "INSERT INTO teachers (id, auth_user_id, name, access_mode, roster_phone, roster_managed)
                     VALUES ($1::text::uuid, gen_random_uuid()::text, $2, 'read_write', $3, true)
                     ON CONFLICT (id) DO NOTHING",
                    &[&id, &name, &phone],
                )
                .await?;
            if created == 0
                && tx
                    .query_opt(
                        "SELECT id FROM teachers WHERE id = $1::text::uuid AND roster_managed
                     AND name = $2 AND roster_phone IS NOT DISTINCT FROM $3",
                        &[&id, &name, &phone],
                    )
                    .await?
                    .is_none()
            {
                return Err(Error::Conflict);
            }
            reconcile(tx, "teacher", id, None, false).await?;
        }
        "/api/admin/teachers/phone" => {
            let body: TeacherPhone = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
            if !ledger::valid_uuid(&body.teacher_id) {
                return Err(Error::Invalid);
            }
            let phone = confirmed_phone(&body.phone, body.phone_confirmed)?;
            set_teacher_phone(tx, &body.teacher_id, &phone).await?;
        }
        _ => return Err(Error::NotFound),
    }
    staff_reads::admin_board(tx).await.map_err(Error::Other)
}

#[cfg(test)]
mod tests;
