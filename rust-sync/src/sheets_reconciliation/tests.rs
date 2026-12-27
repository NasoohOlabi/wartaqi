use super::*;
use tokio::sync::{mpsc, oneshot};
use tokio_postgres::NoTls;

#[tokio::test(start_paused = true)]
async fn request_completed_during_a_pass_queues_a_followup_and_then_idles() {
    let (activity, requests) = watch::channel(());
    let (started, mut passes) = mpsc::unbounded_channel();
    let (resume, first_pass) = oneshot::channel();
    let mut first_pass = Some(first_pass);
    let task = tokio::spawn(async move {
        run_on_request(requests, || {
            started.send(time::Instant::now()).unwrap();
            let first_pass = first_pass.take();
            async move {
                if let Some(first_pass) = first_pass {
                    first_pass.await.unwrap();
                }
                None
            }
        })
        .await;
    });
    let first = passes.recv().await.unwrap();
    activity.send_replace(());
    resume.send(()).unwrap();
    assert_eq!(passes.recv().await.unwrap() - first, INTERVAL);
    time::advance(INTERVAL * 2).await;
    tokio::task::yield_now().await;
    assert_eq!(passes.try_recv(), Err(mpsc::error::TryRecvError::Empty));
    drop(activity);
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn failures_get_one_idle_retry_and_later_activity_restarts_reconciliation() {
    let (activity, requests) = watch::channel(());
    let (started, mut passes) = mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        run_on_request(requests, || {
            started.send(time::Instant::now()).unwrap();
            std::future::ready(Some(RETRY_DELAY))
        })
        .await;
    });
    let first = passes.recv().await.unwrap();
    assert_eq!(passes.recv().await.unwrap() - first, RETRY_DELAY);
    time::advance(INTERVAL * 2).await;
    tokio::task::yield_now().await;
    assert_eq!(passes.try_recv(), Err(mpsc::error::TryRecvError::Empty));
    activity.send_replace(());
    let next = passes.recv().await.unwrap();
    assert_eq!(passes.recv().await.unwrap() - next, RETRY_DELAY);
    drop(activity);
    task.await.unwrap();
}

#[tokio::test]
async fn transaction_lock_excludes_other_replicas_and_releases_on_drop() {
    let Ok(url) = env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut owner, connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    tokio::spawn(connection);
    let (mut peer, connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    tokio::spawn(connection);
    const TIMEOUT: &str = "SHOW idle_in_transaction_session_timeout";
    owner
        .batch_execute("SET idle_in_transaction_session_timeout = 0")
        .await
        .unwrap();
    let locked = owner
        .build_transaction()
        .read_only(true)
        .start()
        .await
        .unwrap();
    let rejected = peer
        .build_transaction()
        .read_only(true)
        .start()
        .await
        .unwrap();
    assert!(
        locked
            .query_one(TRY_LOCK, &[])
            .await
            .unwrap()
            .get::<_, bool>(0)
    );
    assert_eq!(
        locked
            .query_one(TIMEOUT, &[])
            .await
            .unwrap()
            .get::<_, String>(0),
        "75s"
    );
    assert!(
        !rejected
            .query_one(TRY_LOCK, &[])
            .await
            .unwrap()
            .get::<_, bool>(0)
    );
    drop(locked);
    // Wait for the owner's queued rollback to finish before checking from the peer.
    assert_eq!(
        owner
            .query_one(TIMEOUT, &[])
            .await
            .unwrap()
            .get::<_, String>(0),
        "0"
    );
    assert!(
        rejected
            .query_one(TRY_LOCK, &[])
            .await
            .unwrap()
            .get::<_, bool>(0)
    );
}

#[tokio::test]
async fn snapshot_projects_all_saved_dates_for_only_the_configured_course() {
    let Ok(url) = env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut client, connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    let ids: Vec<String> = tx
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,8))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let [
        teacher,
        student,
        withdrawn,
        course,
        other,
        enrollment,
        inactive,
        unrelated,
    ] = <&[String; 8]>::try_from(ids.as_slice()).unwrap();
    tx.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode)
                VALUES ($1::text::uuid, $1, 'Fixture teacher', 'read_write')",
        &[teacher],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO students (id, name, first_name, last_name)
                VALUES ($1::text::uuid, 'Fixture Student', 'Fixture', 'Student'),
                       ($2::text::uuid, 'Withdrawn Student', 'Withdrawn', 'Student')",
        &[student, withdrawn],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO courses (id, name)
                VALUES ($1::text::uuid, 'Configured course'), ($2::text::uuid, 'Other course')",
        &[course, other],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO course_enrollments (id, course_id, student_id, active)
                VALUES ($1::text::uuid, $4::text::uuid, $6::text::uuid, true),
                       ($2::text::uuid, $4::text::uuid, $7::text::uuid, false),
                       ($3::text::uuid, $5::text::uuid, $6::text::uuid, true)",
        &[
            enrollment, inactive, unrelated, course, other, student, withdrawn,
        ],
    )
    .await
    .unwrap();

    let mut marks = Vec::<String>::new();
    for (student, enrollment, day, status) in [
        (withdrawn, inactive, "2025-01-01", Some("present")),
        (student, enrollment, "2026-02-01", Some("late")),
        (student, enrollment, "2026-02-01", Some("absent")),
        (student, enrollment, "2026-03-01", Some("present")),
        (student, enrollment, "2026-03-01", None),
        (student, unrelated, "2026-04-01", Some("present")),
    ] {
        let payload = json!({"kind":"attendance", "studentId":student, "enrollmentId":enrollment,
            "date":day, "status":status});
        marks.push(tx.query_one(
            "INSERT INTO events (id, teacher_id, student_id, actor, client_time, enrollment_id, payload)
             VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid, 'Fixture teacher', now(), $3::text::uuid, $4)
             RETURNING id::text", &[teacher, student, enrollment, &payload]).await.unwrap().get(0));
    }
    let correction = json!({"kind":"reversal", "targetId":marks[2], "reason":"Fixture correction"});
    tx.execute("INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload)
                VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid, 'Fixture teacher', now(), $3)",
               &[teacher, student, &correction]).await.unwrap();

    let snapshot = staff_reads::course_attendance_snapshot(&tx, course)
        .await
        .unwrap();
    assert_eq!(snapshot["events"].as_array().unwrap().len(), 6);
    let matrix = mcp_notebook::attendance_matrix(&snapshot, &json!({"courseId": course})).unwrap();
    assert_eq!(matrix["columns"], json!(["2025-01-01", "2026-02-01"]));
    assert_eq!(
        matrix["rows"],
        json!([{"key":"Fixture Student", "rowId":student,
        "recordId":enrollment, "values":[null, ["present", marks[1]]]}])
    );
}
