use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::{api, auth_get_session};

#[tokio::test]
async fn catalog_replay_acknowledges_commits_and_rejects_stale_or_divergent_edits() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let origin = "http://wartaq.test";
    let secret = "synthetic-secret-for-catalog-replay-fixture";
    let state = api::create(&url, origin, Arc::from(secret), None).unwrap();
    let db = state.pool().get().await.unwrap();
    let ids: Vec<String> = db
        .query(
            "SELECT gen_random_uuid()::text FROM generate_series(1, 15)",
            &[],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    let admin = &ids[0];
    let course = &ids[1];
    let student = &ids[2];
    let other_student = &ids[3];
    let enrollment = &ids[4];
    let other_enrollment = &ids[5];
    let edits = &ids[6..];
    db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Fixture admin', $2)"#, &[admin, &format!("{admin}@example.test")]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#, &[admin]).await.unwrap();
    db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Fixture admin', 'read_write')", &[admin]).await.unwrap();
    db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'administrator', $1::text::uuid)", &[admin]).await.unwrap();
    db.execute("INSERT INTO students (id, name, group_name) VALUES ($1::text::uuid, 'First student', '1'), ($2::text::uuid, 'Second student', '1')", &[student, other_student]).await.unwrap();
    let signed = auth_get_session::signed_cookie("session_token", admin, secret, false, false);
    let cookie = signed.split(';').next().unwrap();
    let app = state.router();
    let post = |path: &str, body: &Value, day: u32, edit: usize| {
        let request = Request::post(path)
            .header(header::ORIGIN, origin)
            .header(header::COOKIE, cookie)
            .header("x-user-id", admin)
            .header("x-edit-time", format!("2026-01-{day:02}T00:00:00Z"))
            .header("x-edit-id", &edits[edit])
            .body(Body::from(body.to_string()))
            .unwrap();
        app.clone().oneshot(request)
    };
    let courses = "/api/admin/courses";
    let memberships = "/api/admin/enrollments/membership";
    let assignments = "/api/admin/enrollments/assignment";
    let create = json!({"id":course,"name":"Original course"});
    let add = json!({"id":enrollment,"studentId":student,"courseId":course,"active":true});
    let add_other =
        json!({"id":other_enrollment,"studentId":other_student,"courseId":course,"active":true});
    let ok = StatusCode::OK;
    let conflict = StatusCode::CONFLICT;
    let (first, duplicate) =
        tokio::join!(post(courses, &create, 1, 0), post(courses, &create, 1, 0));
    assert_eq!(first.unwrap().status(), ok);
    assert_eq!(duplicate.unwrap().status(), ok);

    // Seed a completed edit using the previous wire shape and SQL digest.
    let seeded = json!({"id":course,"name":"Prior save"});
    let seeded_input = json!([
        "catalog-edit-v1",
        admin,
        courses,
        "2026-01-01T00:00:00Z",
        &seeded
    ])
    .to_string();
    db.execute(
        "INSERT INTO grade_sync_receipts (request_id,fingerprint)
         VALUES ($1::text::uuid,encode(sha256(convert_to($2,'UTF8')),'hex'))",
        &[&edits[8], &seeded_input],
    )
    .await
    .unwrap();
    assert_eq!(post(courses, &seeded, 1, 8).await.unwrap().status(), ok);
    assert_eq!(
        post(courses, &seeded, 2, 8).await.unwrap().status(),
        conflict
    );
    let unchanged: String = db
        .query_one(
            "SELECT name FROM courses WHERE id = $1::text::uuid",
            &[course],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(unchanged, "Original course");
    assert_eq!(post(memberships, &add, 2, 1).await.unwrap().status(), ok);
    assert_eq!(post(memberships, &add, 2, 1).await.unwrap().status(), ok);
    assert_eq!(
        post(memberships, &add_other, 2, 2).await.unwrap().status(),
        ok
    );

    let batch = json!({"kind":"group","courseId":course,"ids":[enrollment,other_enrollment],"teacherId":admin});
    let mut invalid_batch = batch.clone();
    invalid_batch["ids"][1] = json!(student);
    assert_eq!(
        post(assignments, &invalid_batch, 3, 3)
            .await
            .unwrap()
            .status(),
        conflict
    );
    let query = "SELECT active, teacher_id::text, edit_id::text FROM course_enrollments WHERE id = $1::text::uuid";
    let row = db.query_one(query, &[enrollment]).await.unwrap();
    assert_eq!(row.get::<_, Option<String>>(1), None);
    assert_eq!(row.get::<_, &str>(2), edits[1]);

    assert_eq!(post(assignments, &batch, 3, 3).await.unwrap().status(), ok);
    assert_eq!(post(assignments, &batch, 3, 3).await.unwrap().status(), ok);
    let mut divergent = batch.clone();
    divergent["teacherId"] = Value::Null;
    assert_eq!(
        post(assignments, &divergent, 3, 3).await.unwrap().status(),
        conflict
    );
    assert_eq!(
        post(assignments, &batch, 4, 3).await.unwrap().status(),
        conflict
    );
    let level =
        json!({"kind":"level","courseId":course,"id":enrollment,"level":"1","originalLevel":"1"});
    assert_eq!(
        post(assignments, &level, 2, 4).await.unwrap().status(),
        conflict
    );

    let mut withdraw = add.clone();
    withdraw["active"] = json!(false);
    assert_eq!(
        post(memberships, &withdraw, 5, 5).await.unwrap().status(),
        ok
    );
    assert_eq!(post(memberships, &add, 2, 1).await.unwrap().status(), ok);
    assert_eq!(post(assignments, &batch, 3, 3).await.unwrap().status(), ok);
    assert_eq!(
        post(memberships, &add, 4, 6).await.unwrap().status(),
        conflict
    );
    let row = db.query_one(query, &[enrollment]).await.unwrap();
    assert!(!row.get::<_, bool>(0));
    assert_eq!(row.get::<_, &str>(1), admin);
    assert_eq!(row.get::<_, &str>(2), edits[5]);

    let status_path = "/api/admin/courses/status";
    let close = json!({"id":course,"open":false});
    assert_eq!(post(status_path, &close, 6, 7).await.unwrap().status(), ok);
    assert_eq!(post(status_path, &close, 6, 7).await.unwrap().status(), ok);
    assert_eq!(post(courses, &create, 1, 0).await.unwrap().status(), ok);
    assert_eq!(
        post(status_path, &close, 6, 0).await.unwrap().status(),
        conflict
    );
    let row = db
        .query_one(
            "SELECT open, edit_id::text FROM courses WHERE id = $1::text::uuid",
            &[course],
        )
        .await
        .unwrap();
    assert!(!row.get::<_, bool>(0));
    assert_eq!(row.get::<_, &str>(1), edits[7]);

    db.execute(
        "UPDATE app_accounts SET active = false WHERE auth_user_id = $1",
        &[admin],
    )
    .await
    .unwrap();
    assert_eq!(
        post(status_path, &close, 6, 7).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    db.execute(
        "DELETE FROM grade_sync_receipts WHERE request_id::text = ANY($1)",
        &[&edits],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM course_enrollments WHERE course_id = $1::text::uuid",
        &[course],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM courses WHERE id = $1::text::uuid", &[course])
        .await
        .unwrap();
    db.execute(
        "DELETE FROM students WHERE id::text = ANY($1)",
        &[&vec![student, other_student]],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM app_accounts WHERE auth_user_id = $1", &[admin])
        .await
        .unwrap();
    db.execute("DELETE FROM teachers WHERE id = $1::text::uuid", &[admin])
        .await
        .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id = $1::text::uuid"#,
        &[admin],
    )
    .await
    .unwrap();
}
