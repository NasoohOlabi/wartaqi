use crate::{ledger::valid_uuid, writes::Error};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[cfg(test)]
#[tokio::test]
async fn whatsapp_switch_isolates_sessions() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    tx.batch_execute("CREATE TEMP TABLE whatsapp_bridge (LIKE public.whatsapp_bridge INCLUDING ALL); INSERT INTO whatsapp_bridge(singleton) VALUES(true)").await.unwrap();
    let command = |action: &str, generation: i32| json!({"action":action,"courseId":"11111111-1111-4111-8111-111111111111","generation":generation});
    let directory = apply(&tx, "operator", command("directory", 0))
        .await
        .unwrap();
    assert!(directory["students"].is_array());
    assert!(directory["groups"].is_array());
    let pairing = apply(&tx, "operator", command("pair", 0)).await.unwrap();
    assert_eq!(pairing["generation"], 1);
    tx.execute(
        "UPDATE whatsapp_bridge SET qr='secret',snapshot='{}',mapping='{\"g\":\"all\"}'",
        &[],
    )
    .await
    .unwrap();
    assert!(apply(&tx, "other", command("status", 1)).await.unwrap()["qr"].is_null());
    assert!(matches!(
        apply(&tx, "other", command("disconnect", 1)).await,
        Err(Error::Forbidden)
    ));
    let cleared = apply(&tx, "operator", command("disconnect", 1))
        .await
        .unwrap();
    assert!(cleared["snapshot"].is_null() && cleared["qr"].is_null());
    assert_eq!(cleared["mapping"]["g"], "all");
    assert!(matches!(
        apply(&tx, "operator", command("pair", 1)).await,
        Err(Error::Conflict)
    ));
    let mut request = command("pair-code", 2);
    request["phone"] = json!("09");
    assert!(matches!(
        apply(&tx, "operator", request.clone()).await,
        Err(Error::Invalid)
    ));
    request["phone"] = json!("12025550123");
    let state = apply(&tx, "operator", request).await.unwrap();
    assert_eq!(state["generation"], 3);
    assert!(!state.to_string().contains("12025550123"));
    tx.execute("UPDATE whatsapp_bridge SET pairing_code='TEST1234',pairing_until=now()+interval '60 seconds'",&[]).await.unwrap();
    assert_eq!(
        apply(&tx, "operator", command("status", 3)).await.unwrap()["pairCode"],
        "TEST1234"
    );
    assert!(apply(&tx, "other", command("status", 3)).await.unwrap()["pairCode"].is_null());
    tx.execute("UPDATE whatsapp_bridge SET pairing_until=now()", &[])
        .await
        .unwrap();
    assert!(apply(&tx, "operator", command("status", 3)).await.unwrap()["pairCode"].is_null());
    assert_eq!(
        apply(&tx, "operator", command("status", 3)).await.unwrap()["mapping"]["g"],
        "all",
    );
    tx.execute(
        "UPDATE whatsapp_bridge SET linked_id='previous community'",
        &[],
    )
    .await
    .unwrap();
    assert_eq!(
        apply(&tx, "operator", command("disconnect", 3))
            .await
            .unwrap()["phase"],
        "off",
    );
    let cleared = tx
        .query_one(
            "SELECT course_id::text, linked_id FROM whatsapp_bridge",
            &[],
        )
        .await
        .unwrap();
    assert!(cleared.get::<_, Option<String>>(0).is_none());
    assert!(cleared.get::<_, Option<String>>(1).is_none());
    let other_course = |action: &str| json!({"action":action,"courseId":"22222222-2222-4222-8222-222222222222","generation":4});
    assert_eq!(
        apply(&tx, "other", other_course("status")).await.unwrap()["mapping"],
        json!({}),
    );
    let switched = apply(&tx, "other", other_course("pair")).await.unwrap();
    assert_eq!(switched["generation"], 5);
    assert_eq!(switched["mapping"], json!({}));
    assert_eq!(
        apply(&tx, "operator", command("status", 5)).await.unwrap()["phase"],
        "other",
    );
}

#[cfg(test)]
#[tokio::test]
async fn whatsapp_directory_retains_the_full_register() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    let student: String = tx
        .query_one(
            "INSERT INTO students (id, name, group_name, active, father_phone)
             VALUES (gen_random_uuid(), 'Synthetic Community student', '', false, '+12025550144')
             RETURNING id::text",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let directory = apply(
        &tx,
        "operator",
        json!({"action":"directory","courseId":"11111111-1111-4111-8111-111111111111"}),
    )
    .await
    .unwrap();
    let row = directory["students"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["studentId"] == student)
        .unwrap();
    assert_eq!(row["fatherPhone"], "+12025550144");
    assert_eq!(row["enrolled"], false);
    assert_eq!(row["groupName"], "");
    assert!(row["groupId"].is_null());
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Command {
    course_id: String,
    action: String,
    group: Option<String>,
    roster: Option<String>,
    generation: Option<i32>,
    phone: Option<String>,
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    subject: &str,
    input: Value,
) -> Result<Value, Error> {
    let Command {
        course_id,
        action,
        group,
        roster,
        generation,
        phone,
    } = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    if !valid_uuid(&course_id) {
        return Err(Error::Invalid);
    }
    if action == "directory" {
        let account = crate::google_contacts::account();
        return Ok(tx
            .query_one(
                r#"
                SELECT jsonb_build_object(
                    'students', coalesce(jsonb_agg(jsonb_build_object(
                        'studentId', s.id, 'name', s.name,
                        'fatherName', s.father_name, 'birthYear', s.birth_year,
                        'groupName', coalesce(t.name, ''), 'whatsapp', s.whatsapp,
                        'personalPhone', s.personal_phone, 'fatherPhone', s.father_phone,
                        'motherPhone', s.mother_phone, 'otherPhone', s.other_phone,
                        'enrollmentId', e.id, 'enrolled', coalesce(e.active, false),
                        'groupId', e.teacher_id
                    ) ORDER BY s.name, s.id), '[]'::jsonb),
                    'groups', (
                        SELECT coalesce(jsonb_agg(jsonb_build_object('id', teacher.id, 'name', teacher.name)
                            ORDER BY teacher.name, teacher.id), '[]'::jsonb)
                        FROM teachers teacher
                        WHERE teacher.active AND (teacher.expires_at IS NULL OR teacher.expires_at > now())
                          AND EXISTS (
                              SELECT FROM app_accounts a WHERE a.teacher_id = teacher.id
                                AND a.role = 'teacher' AND a.active
                                AND (a.expires_at IS NULL OR a.expires_at > now())
                          )
                    ),
                    'account', $2::text
                )
                FROM students s
                LEFT JOIN course_enrollments e ON e.student_id = s.id AND e.course_id = $1::text::uuid
                LEFT JOIN teachers t ON t.id = e.teacher_id
                "#,
                &[&course_id, &account],
            )
            .await?
            .get(0));
    }
    let row=tx.query_one("SELECT course_id::text,operator_id,generation,phase,command,snapshot,requested_at < now()-interval '5 minutes', coalesce(refreshed_at > now()-interval '12 hours',false) FROM whatsapp_bridge WHERE singleton FOR UPDATE",&[]).await?;
    let bound = row.get::<_, Option<String>>(0);
    if bound.as_ref().is_some_and(|id| id != &course_id) {
        return Ok(json!({"phase":"other"}));
    }
    let owner = row.get::<_, Option<String>>(1);
    let phase = row.get::<_, String>(3);
    let busy = row.get::<_, Option<String>>(4).is_some()
        && !row.get::<_, Option<bool>>(6).unwrap_or(false);
    if action != "status" {
        if generation != Some(row.get(2)) {
            return Err(Error::Conflict);
        }
        if owner.as_deref().is_some_and(|id| id != subject) {
            return Err(Error::Forbidden);
        }
        match action.as_str() {
            "disconnect" => {
                // Keep the mapping privately for a reconnect to this course only.
                tx.execute(
                    "UPDATE whatsapp_bridge SET generation=generation+1,phase='off',command=NULL,
                     qr=NULL,pairing_phone=NULL,pairing_code=NULL,pairing_until=NULL,snapshot=NULL,
                     refreshed_at=NULL,operator_id=NULL,linked_id=NULL,course_id=NULL,
                     mapping=CASE WHEN course_id IS NULL THEN mapping
                         ELSE mapping || jsonb_build_object('_course',course_id) END WHERE singleton",
                    &[],
                ).await?;
            }
            "pair" | "pair-code" if phase == "off" && !busy => {
                match (&phone, action.as_str()) {
                    (Some(number), "pair-code")
                        if (7..=15).contains(&number.len())
                            && !number.starts_with('0')
                            && number.bytes().all(|b| b.is_ascii_digit()) => {}
                    (None, "pair") => {}
                    _ => return Err(Error::Invalid),
                }
                tx.execute(
                    "UPDATE whatsapp_bridge SET generation=generation+1,course_id=$1::text::uuid,
                     operator_id=$2,phase='pending',command=$3,pairing_phone=$4,requested_at=now(),
                     mapping=CASE WHEN mapping->>'_course'=$1 THEN mapping-'_course' ELSE '{}'::jsonb END
                     WHERE singleton",
                    &[&course_id,&subject,&action,&phone],
                ).await?;
            }
            "sync" if !busy && (phase == "ready" || phase == "error") && !row.get::<_, bool>(7) => {
                tx.execute("UPDATE whatsapp_bridge SET command='sync',requested_at=now(),phase='pending' WHERE singleton",&[]).await?;
            }
            "map" | "invite" if !busy && (phase == "ready" || phase == "error") => {
                let id = group.ok_or(Error::Invalid)?;
                let snapshot = row.get::<_, Option<Value>>(5).ok_or(Error::Invalid)?;
                let entry = snapshot["groups"]
                    .as_array()
                    .and_then(|groups| groups.iter().find(|g| g["id"] == id))
                    .ok_or(Error::Invalid)?;
                if action == "invite" {
                    if entry["code"].is_string() || !row.get::<_, bool>(7) {
                        return Err(Error::Conflict);
                    }
                    tx.execute("UPDATE whatsapp_bridge SET command=$1,requested_at=now(),phase='pending' WHERE singleton",&[&format!("invite:{id}")]).await?;
                } else {
                    let value = roster.ok_or(Error::Invalid)?;
                    if value != "all" && !valid_uuid(&value) {
                        return Err(Error::Invalid);
                    }
                    tx.execute("UPDATE whatsapp_bridge SET mapping=mapping || jsonb_build_object($1::text,$2::text) WHERE singleton",&[&id,&value]).await?;
                }
            }
            _ => return Err(Error::Conflict),
        }
    }
    Ok(tx.query_one("SELECT jsonb_build_object(
        'phase',CASE WHEN phase='pending' AND requested_at < now()-interval '5 minutes' THEN 'expired' ELSE phase END,
        'generation',generation,'owner',operator_id IS NULL OR operator_id=$1,
        'qr',CASE WHEN operator_id=$1 AND requested_at>now()-interval '3 minutes' THEN qr END,
        'pairCode',CASE WHEN operator_id=$1 AND command='pair-code' AND pairing_until>now() THEN pairing_code END,
        'snapshot',snapshot,
        'mapping',CASE WHEN course_id=$2::text::uuid OR mapping->>'_course'=$2
            THEN mapping-'_course' ELSE '{}'::jsonb END,'updated',refreshed_at,
        'fresh',coalesce(refreshed_at>now()-interval '12 hours',false))
        FROM whatsapp_bridge WHERE singleton",&[&subject,&course_id]).await?.get(0))
}
