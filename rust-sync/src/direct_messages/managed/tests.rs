use super::*;
use crate::auth_get_session::signed_cookie;
use axum::body::Body;

#[tokio::test]
async fn organization_queue_dispatch_and_cancel() {
    let Ok(url) = env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let secret = "synthetic-outreach-test-secret-for-local-db";
    let origin = "http://127.0.0.1:3100";
    let api = crate::api::create(&url, origin, secret.into(), None).unwrap();
    let pool = api.pool().clone();
    let (hints, _) = tokio::sync::broadcast::channel(1);
    let (_shutdown, shutdown) = watch::channel(());
    let app = App {
        pool: pool.clone(),
        origin: origin.parse().unwrap(),
        secret: secret.into(),
        secure: false,
        hints,
        shutdown,
        push: None,
    };
    let db = pool.get().await.unwrap();
    let ids: Vec<String> = db
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,9))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let me = &ids[0];
    let student = &ids[1];
    let course = &ids[2];
    let sender = &ids[3];
    let permission = &ids[4];
    // Eligibility checks every student, including fixtures in concurrent roster tests.
    let phone = format!(
        "+999{:010}",
        u32::from_str_radix(&student[..8], 16).unwrap()
    );
    let sibling = &ids[7];
    let cfg = Arc::new(Config {
        account: "account".into(),
        sender: sender.clone(),
        verify: String::new(),
        secret: String::new(),
        token: "synthetic".into(),
        destinations: vec![phone.clone()],
        templates: vec![Template {
            name: "notice".into(),
            body: "Testing".into(),
            language: "en".into(),
            cost_micros: 50,
        }],
        cap: 100,
        enabled: true,
    });
    let mut setup = pool.get().await.unwrap();
    let tx = setup.transaction().await.unwrap();
    tx.execute(r#"INSERT INTO neon_auth."user"(id,name,email) VALUES ($1::text::uuid,'Test',$1 || '@example.test')"#,&[me]).await.unwrap();
    tx.execute(r#"INSERT INTO neon_auth.session("userId",token,"expiresAt") VALUES($1::text::uuid,$1,now()+interval '1 hour')"#,&[me]).await.unwrap();
    tx.execute("INSERT INTO teachers(id,name,auth_user_id,access_mode) VALUES($1::text::uuid,'Test',$1,'read_write')",&[me]).await.unwrap();
    tx.execute("INSERT INTO app_accounts(auth_user_id,teacher_id,role) VALUES($1,$1::text::uuid,'administrator')",&[me]).await.unwrap();
    tx.execute(
        "INSERT INTO students(id,name,mother_phone) VALUES($1::text::uuid,'Test',$2)",
        &[student, &phone],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO courses(id,name,open) VALUES($1::text::uuid,'Managed Test',true)",
        &[course],
    )
    .await
    .unwrap();
    tx.execute("INSERT INTO course_enrollments(id,course_id,student_id) VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid)",&[course,student]).await.unwrap();
    tx.execute(
        "INSERT INTO wa_permission(student,field,phone,purposes,language,source,verifier,revision)
         VALUES($1::text::uuid,'mother',$2,'{general,announcement}','en','phone',$3::text::uuid,$4::text::uuid)",
        &[student, &phone, me, permission],
    ).await.unwrap();
    tx.execute(
        "INSERT INTO students(id,name,whatsapp) VALUES($1::text::uuid,'Sibling',$2)",
        &[sibling, &phone],
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let cookie = signed_cookie("session_token", me, secret, false, false);
    let run = |data: Value| {
        command(
            State(app.clone()),
            Extension(cfg.clone()),
            Request::builder()
                .method("POST")
                .header("origin", origin)
                .header("content-type", "application/json")
                .header("x-user-id", me)
                .header("cookie", cookie.split(';').next().unwrap())
                .body(Body::from(data.to_string()))
                .unwrap(),
        )
    };
    let queue = |batch: &str| json!({"action":"queue","course":course,"template":"notice","language":"en","body":"Testing","recipients":[permission],"batch":batch});
    assert!(matches!(run(queue(&ids[5])).await, Err(Problem::Conflict)));
    db.execute("DELETE FROM students WHERE id=$1::text::uuid", &[sibling])
        .await
        .unwrap();
    let result = run(queue(&ids[5])).await.unwrap().0;
    assert_eq!(result["messages"][0]["state"], "queued");
    assert_eq!(result["contacts"][0]["announce"], true);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let submissions = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let sent = submissions.clone();
    let provider = Router::new().route(
        &format!("/v27.0/{sender}/messages"),
        post(move |Json(v): Json<Value>| async move {
            assert_eq!(v["template"]["name"], "notice");
            sent.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Json(json!({"messages":[{"id":"test-delivery"}]}))
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    dispatch::dispatch(&pool, &cfg, &reqwest::Client::new(), &base)
        .await
        .unwrap();
    let result = run(json!({"action":"list","course":course}))
        .await
        .unwrap()
        .0;
    assert_eq!(result["messages"][0]["state"], "submitted");
    let _ = run(queue(&ids[6])).await.unwrap();
    let result = run(json!({"action":"cancel","course":course,"batch":ids[6]}))
        .await
        .unwrap()
        .0;
    assert_eq!(result["messages"][0]["state"], "cancelled");
    let _ = run(queue(&ids[8])).await.unwrap();
    db.execute(
        "DELETE FROM wa_permission WHERE revision=$1::text::uuid",
        &[permission],
    )
    .await
    .unwrap();
    dispatch::dispatch(&pool, &cfg, &reqwest::Client::new(), &base)
        .await
        .unwrap();
    assert_eq!(submissions.load(std::sync::atomic::Ordering::Relaxed), 1);
    let state: String = db
        .query_one(
            "SELECT state FROM wa_managed WHERE sender=$1 AND batch=$2::text::uuid",
            &[sender, &ids[8]],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(state, "cancelled");
    server.abort();
    assert!(server.await.unwrap_err().is_cancelled());
    for sql in [
        "DELETE FROM wa_managed WHERE sender=$1",
        "DELETE FROM course_enrollments WHERE course_id=$1::text::uuid",
        "DELETE FROM courses WHERE id=$1::text::uuid",
        "DELETE FROM students WHERE id=$1::text::uuid",
        "DELETE FROM app_accounts WHERE auth_user_id=$1",
        "DELETE FROM teachers WHERE id=$1::text::uuid",
        r#"DELETE FROM neon_auth."user" WHERE id=$1::text::uuid"#,
    ]
    .into_iter()
    .zip([sender, course, course, student, me, me, me])
    {
        db.execute(sql.0, &[sql.1]).await.unwrap();
    }
}

#[tokio::test]
async fn managed_webhooks_verify_sender_deduplicate_and_stop() {
    let Ok(url) = env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let api = crate::api::create(
        &url,
        "http://127.0.0.1:3100",
        "synthetic-outreach-test-secret-for-local-db".into(),
        None,
    )
    .unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let cfg = Config {
        account: "account".into(),
        sender: "123".into(),
        verify: String::new(),
        secret: String::new(),
        token: String::new(),
        destinations: vec!["+963999123456".into()],
        templates: vec![],
        cap: 1,
        enabled: false,
    };
    assert!(!cfg.eligible("+963999123456"));
    let payload = json!({"object":"whatsapp_business_account","entry":[{"id":"account","changes":[{"field":"messages","value":{"metadata":{"phone_number_id":"123"},"messages":[{"id":"m1","timestamp":"1798000000","from":"12025550123","text":{"body":"STOP"}}],"statuses":[{"id":"m2","status":"read"},{"id":"m2","status":"delivered"}]}}]}]});
    let data = payload.to_string();
    let mac = hmac::sign(
        &hmac::Key::new(hmac::HMAC_SHA256, b"synthetic"),
        data.as_bytes(),
    );
    let header = format!(
        "sha256={}",
        crate::oauth::hex_bytes(mac.as_ref().iter().copied())
    );
    assert!(signed("synthetic", &header, data.as_bytes()));
    assert!(!signed("synthetic", &header, b"other"));
    let mut wrong_sender = payload.clone();
    wrong_sender["entry"][0]["changes"][0]["value"]["metadata"]["phone_number_id"] = json!("999");
    assert!(matches!(
        ingest(&tx, &cfg, &wrong_sender).await,
        Err(Problem::Forbidden)
    ));
    ingest(&tx, &cfg, &payload).await.unwrap();
    ingest(&tx, &cfg, &payload).await.unwrap();
    let row=tx.query_one("SELECT (SELECT count(*) FROM wa_receipt WHERE sender='123'),(SELECT count(*) FROM wa_managed WHERE sender='123'),EXISTS(SELECT 1 FROM wa_suppression WHERE phone='+12025550123')",&[]).await.unwrap();
    assert_eq!(row.get::<_, i64>(0), 2);
    assert_eq!(row.get::<_, i64>(1), 1);
    assert!(row.get::<_, bool>(2));
}
