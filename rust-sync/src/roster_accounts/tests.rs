use std::sync::Arc;

use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use serde_json::{Value, json};
use tokio_postgres::NoTls;
use tower::ServiceExt;

use crate::{api, auth_get_session};

async fn json_body(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn profile_endpoints_link_existing_records_and_preserve_access_boundaries() {
    const ORIGIN: &str = "https://wartaq.test";
    const SECRET: &str = "synthetic roster profile test secret";
    const LINK: &str = "/api/admin/accounts/create-linked";
    const SAVE: &str = "/api/admin/teachers/save";
    const ISSUE: &str = "/api/admin/accounts/create-sign-in-link";
    const SIGN_IN: &str = "/api/auth/sign-in/invitation";
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let api = api::create(&url, ORIGIN, Arc::from(SECRET), None).unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let fixture = tx
        .query_one(
            "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text,
                gen_random_uuid()::text, '+199' || lpad(floor(random() * 10000000)::text, 7, '0')",
            &[],
        )
        .await
        .unwrap();
    let admin: &str = fixture.get(0);
    let student: &str = fixture.get(1);
    let teacher: &str = fixture.get(2);
    let pending: &str = fixture.get(3);
    let phone_prefix: &str = fixture.get(4);
    let student_phone = format!("{phone_prefix}1");
    let teacher_phone = format!("{phone_prefix}2");
    let pending_phone = format!("{phone_prefix}3");
    tx.execute(
        r#"INSERT INTO neon_auth."user" (id, name, email) VALUES
           ($1::text::uuid, 'Fixture admin', $1 || '@example.test'),
           ($2::text::uuid, 'Fixture teacher', $2 || '@example.test')"#,
        &[&admin, &teacher],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode, roster_managed) VALUES
         ($1::text::uuid, $1, 'Fixture admin', 'read_write', false),
         ($2::text::uuid, $2, 'Fixture teacher', 'read_write', false),
         ($3::text::uuid, 'pending:' || $3, 'Pending teacher', 'read_write', true)",
        &[&admin, &teacher, &pending],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO students (id, name, whatsapp, active, teacher_id) VALUES
         ($1::text::uuid, 'Fixture student', $2, false, $3::text::uuid)",
        &[&student, &student_phone, &teacher],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id)
         VALUES ($1, 'administrator', $1::text::uuid)",
        &[&admin],
    )
    .await
    .unwrap();
    tx.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES
           ($1::text::uuid, $1, now() + interval '1 hour'),
           ($2::text::uuid, $2, now() + interval '1 hour')"#,
        &[&admin, &teacher],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();

    let app = api.router();
    let post = |path: &str, session: Option<(&str, &str)>, payload: Value| {
        let mut request = Request::post(path)
            .header(header::ORIGIN, ORIGIN)
            .header(header::CONTENT_TYPE, "application/json");
        if let Some((id, cookie)) = session {
            request = request
                .header("x-user-id", id)
                .header(header::COOKIE, cookie);
        }
        app.clone()
            .oneshot(request.body(Body::from(payload.to_string())).unwrap())
    };
    let cookie = auth_get_session::signed_cookie("session_token", admin, SECRET, true, true);
    let administrator = Some((admin, cookie.split(';').next().unwrap()));
    let student_input = json!({
        "role":"student", "studentId":student, "phone":student_phone, "phoneConfirmed":true
    });
    let (a, b) = tokio::join!(
        post(LINK, administrator, student_input.clone()),
        post(LINK, administrator, student_input.clone())
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!((a.status(), b.status()), (StatusCode::OK, StatusCode::OK));
    let linked_student = |board: Value| {
        let account = board["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|account| account["studentId"] == student)
            .unwrap();
        assert_eq!(account["verifiedPhone"], student_phone);
        account["authUserId"].as_str().unwrap().to_owned()
    };
    let student_auth = linked_student(json_body(a).await);
    assert_eq!(linked_student(json_body(b).await), student_auth);
    let response = post(
        LINK,
        administrator,
        json!({"role":"teacher", "teacherId":teacher,
        "phone":student_phone, "phoneConfirmed":true}),
    )
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);

    for (id, phone) in [(teacher, &teacher_phone), (pending, &pending_phone)] {
        let response = post(
            LINK,
            administrator,
            json!({"role":"teacher", "teacherId":id,
            "phone":phone, "phoneConfirmed":true}),
        )
        .await
        .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }
    let renewed = post(
        SAVE,
        administrator,
        json!({"id":teacher,"name":"Renamed teacher"}),
    )
    .await
    .unwrap();
    assert_eq!(renewed.status(), StatusCode::OK);
    let board = json_body(renewed).await;
    let directory = board["teacherDirectory"].as_array().unwrap();
    assert!(directory.iter().all(|entry| entry["teacherId"] != admin));
    assert!(
        directory.contains(&json!({"teacherId":teacher,"name":"Renamed teacher",
        "phone":teacher_phone,"authUserId":teacher,"active":true}))
    );
    let pending_auth = directory
        .iter()
        .find(|entry| entry["teacherId"] == pending)
        .unwrap()["authUserId"]
        .as_str()
        .unwrap();
    assert!(
        db.query_opt(
            r#"SELECT 1 FROM neon_auth.session WHERE "userId"::text = $1"#,
            &[&teacher]
        )
        .await
        .unwrap()
        .is_none()
    );
    let response = post(ISSUE, administrator, json!({"authUserId":student_auth}))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let signed_in = post(SIGN_IN, None, json_body(response).await)
        .await
        .unwrap();
    assert_eq!(signed_in.status(), StatusCode::OK);
    let student_cookie = signed_in.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let recipient = Some((student_auth.as_str(), student_cookie));
    assert_eq!(
        post(LINK, recipient, student_input).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post(SAVE, recipient, json!({"id":teacher,"name":"Unauthorized"}))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );

    for (payload, status) in [
        (
            json!({"id":admin,"name":"Unauthorized"}),
            StatusCode::FORBIDDEN,
        ),
        (
            json!({"id":teacher,"name":"Unconfirmed","phone":pending_phone}),
            StatusCode::BAD_REQUEST,
        ),
        (
            json!({"id":teacher,"name":"Conflicting","phone":pending_phone,"phoneConfirmed":true}),
            StatusCode::CONFLICT,
        ),
    ] {
        assert_eq!(
            post(SAVE, administrator, payload).await.unwrap().status(),
            status
        );
    }
    let invitation = post(ISSUE, administrator, json!({"authUserId":teacher}))
        .await
        .unwrap();
    assert_eq!(invitation.status(), StatusCode::OK);
    let cleared = post(
        SAVE,
        administrator,
        json!({"id":teacher,"name":"Renamed teacher","phone":null}),
    )
    .await
    .unwrap();
    assert_eq!(cleared.status(), StatusCode::OK);
    assert_eq!(
        post(SIGN_IN, None, json_body(invitation).await)
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let cleared = json_body(cleared).await;
    assert!(cleared["teacherDirectory"].as_array().unwrap().contains(&json!({
        "teacherId":teacher,"name":"Renamed teacher","phone":null,"authUserId":teacher,"active":true
    })));

    let tx = db.transaction().await.unwrap();
    let identities = vec![admin, student_auth.as_str(), teacher, pending_auth];
    tx.execute(
        "DELETE FROM app_accounts WHERE auth_user_id = ANY($1)",
        &[&identities],
    )
    .await
    .unwrap();
    tx.execute("DELETE FROM students WHERE id::text = $1", &[&student])
        .await
        .unwrap();
    tx.execute(
        "DELETE FROM teachers WHERE id::text = ANY($1)",
        &[&vec![admin, teacher, pending]],
    )
    .await
    .unwrap();
    tx.execute(
        r#"DELETE FROM neon_auth."user" WHERE id::text = ANY($1)"#,
        &[&identities],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn roster_numbers_preserve_identity_across_cross_role_conflicts() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut client, connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    let connection = tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    tx.batch_execute(
        r#"DO $$
        DECLARE
          learner uuid := gen_random_uuid();
          teacher uuid := gen_random_uuid();
          legacy_student uuid := gen_random_uuid();
          course uuid := gen_random_uuid();
          enrollment uuid := gen_random_uuid();
          teacher_identity uuid := gen_random_uuid();
          learner_identity text;
          learner_phone text := '+155521' || lpad(floor(random() * 100000)::text, 5, '0');
          teacher_phone text := '+155522' || lpad(floor(random() * 100000)::text, 5, '0');
          original_code text := 'wartaq:invitation-link:' || teacher_identity::text;
        BEGIN
          PERFORM pg_advisory_xact_lock(hashtextextended('auth-mutations', 0));
          INSERT INTO students (id, name, whatsapp, active) VALUES
            (learner, 'Synthetic student', learner_phone, false),
            (legacy_student, 'Legacy synthetic student', '+155523' || lpad(floor(random() * 100000)::text, 5, '0'), false);
          PERFORM wartaq_reconcile_roster_accounts('student', ARRAY[legacy_student]);
          IF EXISTS (SELECT FROM app_accounts WHERE student_id = legacy_student)
            THEN RAISE EXCEPTION 'A roster edit without a phone edit provisioned a student'; END IF;
          INSERT INTO teachers (id, name, auth_user_id, access_mode, roster_managed)
            VALUES (teacher, 'Synthetic teacher', teacher_identity::text, 'read_write', true);
          PERFORM wartaq_reconcile_roster_accounts('student', ARRAY[learner], ARRAY[]::text[], ARRAY[learner]);
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher]);

          SELECT auth_user_id INTO STRICT learner_identity FROM app_accounts
            WHERE student_id = learner AND verified_phone = learner_phone;
          IF EXISTS (SELECT FROM neon_auth."user" WHERE id = teacher_identity)
            THEN RAISE EXCEPTION 'Missing teacher phone provisioned an identity'; END IF;

          UPDATE teachers SET roster_phone = learner_phone WHERE id = teacher;
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher]);
          IF EXISTS (SELECT FROM app_accounts WHERE verified_phone = learner_phone)
            OR EXISTS (SELECT FROM neon_auth."user" WHERE id = teacher_identity)
            THEN RAISE EXCEPTION 'Cross-role shared phone allowed sign-in'; END IF;

          UPDATE teachers SET roster_phone = teacher_phone WHERE id = teacher;
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher], ARRAY[learner_phone], ARRAY[teacher]);
          IF NOT EXISTS (SELECT FROM app_accounts WHERE student_id = learner
              AND auth_user_id = learner_identity AND verified_phone = learner_phone)
            OR NOT EXISTS (SELECT FROM app_accounts WHERE teacher_id = teacher
              AND auth_user_id = teacher_identity::text AND verified_phone = teacher_phone)
            THEN RAISE EXCEPTION 'Resolving a shared phone lost or failed to provision an identity'; END IF;

          INSERT INTO courses (id, name) VALUES (course, 'Synthetic course');
          INSERT INTO course_enrollments (id, course_id, student_id, teacher_id)
            VALUES (enrollment, course, learner, teacher);
          UPDATE students SET teacher_id = teacher WHERE id = learner;
          IF NOT EXISTS (SELECT FROM wartaq_message_rooms(learner_identity, course, teacher::text))
            OR NOT EXISTS (SELECT FROM wartaq_message_rooms(teacher_identity::text, course, teacher::text))
            OR NOT EXISTS (SELECT FROM wartaq_direct_message_peers(learner_identity, teacher_identity, NULL))
            THEN RAISE EXCEPTION 'The legacy roster flag blocked messaging'; END IF;

          UPDATE course_enrollments SET active = false WHERE id = enrollment;
          IF EXISTS (SELECT FROM wartaq_message_rooms(learner_identity, course, teacher::text))
            OR EXISTS (SELECT FROM wartaq_message_rooms(teacher_identity::text, course, teacher::text))
            OR NOT EXISTS (SELECT FROM wartaq_direct_message_peers(learner_identity, teacher_identity, NULL))
            THEN RAISE EXCEPTION 'Course withdrawal affected messaging outside the course'; END IF;

          UPDATE app_accounts SET active = false WHERE auth_user_id = learner_identity;
          IF EXISTS (SELECT FROM wartaq_direct_message_peers(learner_identity, teacher_identity, NULL))
            THEN RAISE EXCEPTION 'A withdrawn grant retained direct messaging access'; END IF;

          UPDATE neon_auth.account SET password = 'synthetic-hash-placeholder' WHERE "userId" = teacher_identity;
          INSERT INTO neon_auth.session ("userId", "expiresAt", token)
            VALUES (teacher_identity, now() + interval '1 day', teacher_identity::text);
          INSERT INTO neon_auth.verification (identifier, value, "expiresAt")
            VALUES (original_code, teacher_identity::text || ':binding', now() + interval '1 day');
          UPDATE teachers SET roster_phone = learner_phone WHERE id = teacher;
          PERFORM wartaq_reconcile_roster_accounts('teacher', ARRAY[teacher], ARRAY[teacher_phone], ARRAY[teacher]);
          IF EXISTS (SELECT FROM neon_auth.session WHERE "userId" = teacher_identity)
            OR EXISTS (SELECT FROM neon_auth.verification WHERE identifier = original_code)
            THEN RAISE EXCEPTION 'A session or unspent sign-in link survived a username change'; END IF;
          IF NOT EXISTS (SELECT FROM neon_auth.account WHERE "userId" = teacher_identity
              AND password = 'synthetic-hash-placeholder')
            THEN RAISE EXCEPTION 'Changing the username lost the device password'; END IF;
        END
        $$;"#,
    )
    .await
    .unwrap();
    tx.rollback().await.unwrap();
    drop(client);
    connection.await.unwrap().unwrap();
}
