use serde::Deserialize;
use serde_json::Value;
use tokio_postgres::Transaction;

use crate::{auth_browser, ledger, staff_reads, writes::Error};

pub(crate) const TEACHER_PATHS: &[&str] = &[
    "/api/admin/teachers/create",
    "/api/admin/teachers/phone",
    "/api/admin/teachers/save",
];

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
            "SELECT whatsapp FROM students WHERE id = $1::text::uuid FOR UPDATE",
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
    phone: Option<&str>,
) -> Result<(), Error> {
    lock_teacher_account(tx, teacher_id).await?;
    let row = tx
        .query_opt(
            "SELECT t.roster_phone, a.verified_phone FROM teachers t
             LEFT JOIN app_accounts a ON a.teacher_id = t.id
             WHERE t.id = $1::text::uuid
               AND ($2::text IS NULL OR (t.active AND (t.expires_at IS NULL OR t.expires_at > now())))
               AND (a.role = 'teacher' OR a.role IS NULL) FOR UPDATE OF t",
            &[&teacher_id, &phone],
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

async fn lock_teacher_account(tx: &Transaction<'_>, id: &str) -> Result<(), Error> {
    if let Some(row) = tx
        .query_opt(
            "SELECT role FROM app_accounts WHERE teacher_id = $1::text::uuid FOR UPDATE",
            &[&id],
        )
        .await?
        && row.get::<_, &str>(0) != "teacher"
    {
        return Err(Error::Forbidden);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(
    deny_unknown_fields,
    tag = "role",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum LinkedAccount {
    Student {
        student_id: String,
        phone: String,
        phone_confirmed: bool,
    },
    Teacher {
        teacher_id: String,
        phone: String,
        phone_confirmed: bool,
    },
}

async fn ensure_phone_available(
    tx: &Transaction<'_>,
    role: &str,
    id: &str,
    phone: &str,
) -> Result<(), Error> {
    let occupied: bool = tx
        .query_one(
            "SELECT EXISTS (SELECT 1 FROM app_accounts WHERE verified_phone = $3
                        AND (role, COALESCE(student_id, teacher_id)) <> ($1, $2::text::uuid))
             OR EXISTS (SELECT 1 FROM students WHERE wartaq_roster_phone(whatsapp) = $3
                        AND ($1 <> 'student' OR id <> $2::text::uuid))
             OR EXISTS (SELECT 1 FROM teachers WHERE roster_managed AND active
                        AND (expires_at IS NULL OR expires_at > now())
                        AND wartaq_roster_phone(roster_phone) = $3
                        AND ($1 <> 'teacher' OR id <> $2::text::uuid))",
            &[&role, &id, &phone],
        )
        .await?
        .get(0);
    if occupied {
        return Err(Error::Conflict);
    }
    Ok(())
}

async fn prepare_teacher_identity(tx: &Transaction<'_>, id: &str) -> Result<(), Error> {
    let teacher = tx
        .query_opt(
            "SELECT auth_user_id FROM teachers WHERE id = $1::text::uuid AND active
           AND (expires_at IS NULL OR expires_at > now()) FOR UPDATE",
            &[&id],
        )
        .await?
        .ok_or(Error::Invalid)?;
    let auth_id: &str = teacher.get(0);
    if tx
        .query_opt(
            "SELECT 1 FROM app_accounts WHERE auth_user_id = $1",
            &[&auth_id],
        )
        .await?
        .is_some()
    {
        return Err(Error::Conflict);
    }
    let has_identity = tx
        .query_opt(
            r#"SELECT 1 FROM neon_auth."user" WHERE id::text = $1 FOR KEY SHARE"#,
            &[&auth_id],
        )
        .await?
        .is_some();
    if has_identity {
        tx.execute(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id, expires_at)
             SELECT auth_user_id, 'teacher', id, expires_at FROM teachers WHERE id = $1::text::uuid",
            &[&id],
        ).await?;
        tx.execute(
            r#"INSERT INTO neon_auth.account ("accountId", "providerId", "userId")
               SELECT $1, 'credential', $1::text::uuid WHERE NOT EXISTS (
                 SELECT FROM neon_auth.account WHERE "userId" = $1::text::uuid
                   AND "providerId" = 'credential' AND "accountId" = $1)"#,
            &[&auth_id],
        )
        .await?;
        crate::admin_accounts::revoke_access(tx, auth_id, true).await?;
    } else {
        tx.execute(
            "UPDATE teachers SET auth_user_id = gen_random_uuid()::text WHERE id = $1::text::uuid",
            &[&id],
        )
        .await?;
    }
    Ok(())
}

pub(crate) async fn create_linked(tx: &Transaction<'_>, input: Value) -> Result<(), Error> {
    let body: LinkedAccount = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    let (role, id, phone, confirmed) = match &body {
        LinkedAccount::Student {
            student_id,
            phone,
            phone_confirmed,
        } => ("student", student_id, phone, *phone_confirmed),
        LinkedAccount::Teacher {
            teacher_id,
            phone,
            phone_confirmed,
        } => ("teacher", teacher_id, phone, *phone_confirmed),
    };
    if !ledger::valid_uuid(id) {
        return Err(Error::Invalid);
    }
    let phone = confirmed_phone(phone, confirmed)?;
    if let Some(row) = tx.query_opt(
        r#"SELECT a.role, a.verified_phone,
                  a.active AND (a.expires_at IS NULL OR a.expires_at > now())
                  AND (t.id IS NULL OR (t.active AND (t.expires_at IS NULL OR t.expires_at > now())))
                  AND EXISTS (SELECT FROM neon_auth."user" u WHERE u.id::text = a.auth_user_id)
           FROM app_accounts a LEFT JOIN teachers t ON t.id = a.teacher_id
           WHERE ($1 = 'student' AND a.student_id = $2::text::uuid)
              OR ($1 = 'teacher' AND a.teacher_id = $2::text::uuid)"#,
        &[&role, &id],
    ).await? {
        if row.get::<_, &str>(0) != role {
            return Err(Error::Forbidden);
        }
        return if row.get::<_, bool>(2) && row.get::<_, Option<&str>>(1) == Some(phone.as_str()) {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    }
    ensure_phone_available(tx, role, id, &phone).await?;
    match body {
        LinkedAccount::Student { .. } => set_student_phone(tx, id, &phone).await?,
        LinkedAccount::Teacher { .. } => {
            prepare_teacher_identity(tx, id).await?;
            set_teacher_phone(tx, id, Some(&phone)).await?;
        }
    }
    let linked = tx.query_opt(
        "SELECT 1 FROM app_accounts WHERE role = $1 AND COALESCE(student_id, teacher_id) = $2::text::uuid
           AND verified_phone = $3",
        &[&role, &id, &phone],
    ).await?;
    linked.map(|_| ()).ok_or(Error::Conflict)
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TeacherSave {
    id: String,
    name: String,
    phone: Option<String>,
    phone_confirmed: Option<bool>,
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
            set_teacher_phone(tx, &body.teacher_id, Some(&phone)).await?;
        }
        "/api/admin/teachers/save" => {
            let update_phone = input.get("phone").is_some();
            let has_confirmation = input.get("phoneConfirmed").is_some();
            let body: TeacherSave = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
            let name = ledger::js_trim(&body.name);
            if !ledger::valid_uuid(&body.id)
                || !(1..=100).contains(&name.encode_utf16().count())
                || has_confirmation != body.phone.is_some()
            {
                return Err(Error::Invalid);
            }
            let phone = body
                .phone
                .as_deref()
                .map(|value| confirmed_phone(value, body.phone_confirmed == Some(true)))
                .transpose()?;
            lock_teacher_account(tx, &body.id).await?;
            let changed = tx
                .execute(
                    "UPDATE teachers SET name = $2 WHERE id = $1::text::uuid",
                    &[&body.id, &name],
                )
                .await?;
            if changed == 0 {
                return Err(Error::Invalid);
            }
            if update_phone {
                if let Some(phone) = phone.as_deref() {
                    ensure_phone_available(tx, "teacher", &body.id, phone).await?;
                }
                set_teacher_phone(tx, &body.id, phone.as_deref()).await?;
            }
        }
        _ => return Err(Error::NotFound),
    }
    staff_reads::admin_board(tx).await.map_err(Error::Other)
}

#[cfg(test)]
mod tests;
