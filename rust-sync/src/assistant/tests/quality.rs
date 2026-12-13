use super::*;
use crate::assistant::quality::EXPIRE_SQL;

const PATH: &str = "/api/assistant/quality";
const BUILD: &str = "0123456789abcdef";

async fn quality(route: &Router, body: Value, user: &str, status: StatusCode) -> Value {
    send(route, request_at(PATH, &body, user, user), status).await
}

#[tokio::test]
async fn quality_rejects_bad_method_origin_credentials_and_payload() {
    let (_, route) = app("postgres://postgres@127.0.0.1:1/unreachable");
    let summary = json!({"action":"summary"});
    let mut cross_site = request_at(PATH, &summary, "fixture", CONVERSATION);
    cross_site.headers_mut().insert(
        header::ORIGIN,
        HeaderValue::from_static("https://elsewhere.test"),
    );
    send(&route, cross_site, StatusCode::FORBIDDEN).await;

    let mut anonymous = request_at(PATH, &summary, "fixture", CONVERSATION);
    anonymous.headers_mut().remove(header::COOKIE);
    send(&route, anonymous, StatusCode::UNAUTHORIZED).await;

    let mut get = request_at(PATH, &summary, "fixture", CONVERSATION);
    *get.method_mut() = Method::GET;
    send(&route, get, StatusCode::METHOD_NOT_ALLOWED).await;

    for body in [
        json!({"action":"summary","days":30}),
        json!({"action":"rate","feedbackId":CONVERSATION}),
        json!({"action":"rate","feedbackId":CONVERSATION,"rating":"other"}),
        json!({"action":"rate","feedbackId":"invalid","rating":null}),
        json!({"action":"rate","feedbackId":CONVERSATION,"rating":"up","comment":"text"}),
    ] {
        quality(&route, body, CONVERSATION, StatusCode::BAD_REQUEST).await;
    }
}

#[tokio::test]
async fn migrated_quality_records_safe_metadata_and_enforces_scope_and_expiry() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (pool, _) = app(&url);
    let route = router(
        pool.clone(),
        ORIGIN,
        Arc::from(SECRET),
        Agent::without_model(),
        Some(Arc::from(BUILD)),
    );
    let db = pool.get().await.unwrap();
    let ids: Vec<String> = db
        .query(
            "SELECT gen_random_uuid()::text FROM generate_series(1, 4)",
            &[],
        )
        .await
        .unwrap()
        .into_iter()
        .map(|row| row.get(0))
        .collect();
    let [teacher, admin, student, chat] = ids.as_slice() else {
        panic!("missing fixture identifiers");
    };
    for (user, role) in [(teacher, "teacher"), (admin, "administrator")] {
        db.execute(
            r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Fixture Zinnia', $2)"#,
            &[user, &format!("{user}@example.test")],
        ).await.unwrap();
        db.execute(
            r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
               VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
            &[user],
        )
        .await
        .unwrap();
        db.execute(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode)
             VALUES ($1::text::uuid, $1, 'Fixture Zinnia', 'read_write')",
            &[user],
        )
        .await
        .unwrap();
        db.execute(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)",
            &[user, &role],
        ).await.unwrap();
    }
    db.execute(
        "INSERT INTO students (id, name, teacher_id)
         VALUES ($1::text::uuid, 'Fixture Rowan', $2::text::uuid)",
        &[student, teacher],
    )
    .await
    .unwrap();
    let ok = StatusCode::OK;
    let summary = || json!({"action":"summary"});
    let open = || json!({"action":"open","conversationId":chat});
    let ask = |question, revision| {
        let mut input = ask_for(chat, question);
        input["revision"] = json!(revision);
        input
    };
    let first = send(&route, request(&ask("Hello", 0), teacher, teacher), ok).await;
    let first_id = first["feedbackId"].as_str().unwrap();
    assert!(ledger::valid_uuid(first_id));
    let second = send(&route, request(&ask("HELLO", 1), teacher, teacher), ok).await;
    let second_id = second["feedbackId"].as_str().unwrap();
    assert!(ledger::valid_uuid(second_id));
    assert_ne!(first_id, second_id);
    let private = send(
        &route,
        request(
            &ask("My password is synthetic-fixture", 2),
            teacher,
            teacher,
        ),
        ok,
    )
    .await;
    assert!(private.get("feedbackId").is_none());

    let rate = |id, rating| json!({"action":"rate","feedbackId":id,"rating":rating});
    let down = rate(first_id, Some("down"));
    quality(&route, down.clone(), admin, StatusCode::NOT_FOUND).await;
    quality(&route, summary(), teacher, StatusCode::FORBIDDEN).await;
    assert_eq!(
        quality(&route, down.clone(), teacher, ok).await,
        json!({"ok":true})
    );
    let reopened = history(&route, open(), teacher, teacher, ok).await;
    assert!(reopened["messages"][0].get("feedbackId").is_none());
    assert_eq!(reopened["messages"][1]["feedbackId"], first_id);
    assert_eq!(reopened["messages"][1]["rating"], "down");
    assert_eq!(reopened["messages"][3]["feedbackId"], second_id);
    assert!(reopened["messages"][3].get("rating").is_none());

    let rows = db.query(
        "SELECT to_jsonb(v) FROM public.assistant_quality_review v WHERE build = $1 ORDER BY turn_number",
        &[&BUILD],
    ).await.unwrap();
    assert_eq!(rows.len(), 2);
    let first_record: Value = rows[0].get(0);
    let second_record: Value = rows[1].get(0);
    assert_eq!(
        first_record["session_number"],
        second_record["session_number"]
    );
    assert_eq!(first_record["turn_number"], 1);
    assert_eq!(second_record["turn_number"], 2);
    assert_eq!(first_record["role"], "teacher");
    assert_eq!(first_record["locale"], "en");
    assert_eq!(first_record["flagged"], true);
    assert_eq!(second_record["repeated"], true);
    assert_eq!(second_record["flagged"], true);
    for forbidden in [
        teacher.as_str(),
        student.as_str(),
        chat.as_str(),
        first_id,
        "Fixture Zinnia",
        "Fixture Rowan",
        "Hello",
    ] {
        assert!(!first_record.to_string().contains(forbidden));
        assert!(!second_record.to_string().contains(forbidden));
    }
    for private_key in [
        "id",
        "chat_id",
        "feedback_id",
        "message_index",
        "question",
        "answer",
        "arguments",
    ] {
        assert!(first_record.get(private_key).is_none());
    }

    // Move one turn to the first included Damascus date and keep the latest day.
    db.execute(
        "UPDATE public.assistant_quality_events
         SET observed_at = (((statement_timestamp() AT TIME ZONE 'Asia/Damascus')::date - 6)::timestamp
             AT TIME ZONE 'Asia/Damascus')
         WHERE feedback_id = $1::text::uuid",
        &[&first_id],
    ).await.unwrap();
    let overview = quality(&route, summary(), admin, ok).await;
    assert_eq!(overview["days"], 7);
    assert!(overview["turns"].as_i64().unwrap() >= 2);
    assert!(overview["flagged"].as_i64().unwrap() >= 2);
    assert!(overview["down"].as_i64().unwrap() >= 1);
    let days = overview["daily"].as_array().unwrap();
    assert_eq!(days.len(), 7);
    assert!(days[0]["down"].as_i64().unwrap() >= 1);
    assert!(days[6]["turns"].as_i64().unwrap() >= 1);
    assert!(
        days.windows(2)
            .all(|pair| pair[0]["date"].as_str() < pair[1]["date"].as_str())
    );
    assert!(
        overview["groups"]
            .as_array()
            .unwrap()
            .iter()
            .any(|group| group["signal"] == "repeat")
    );
    quality(&route, rate(first_id, None), teacher, ok).await;
    assert!(
        history(&route, open(), teacher, teacher, ok).await["messages"][1]
            .get("rating")
            .is_none()
    );

    db.execute(
        "UPDATE students SET teacher_id = NULL WHERE id = $1::text::uuid",
        &[student],
    )
    .await
    .unwrap();
    quality(&route, down.clone(), teacher, StatusCode::NOT_FOUND).await;
    db.execute(
        "UPDATE students SET teacher_id = $2::text::uuid WHERE id = $1::text::uuid",
        &[student, teacher],
    )
    .await
    .unwrap();

    // A conflicting quality row simulates a failed analytics write within the
    // savepoint. Both new transcript messages still commit.
    db.execute(
        "INSERT INTO public.assistant_quality_events
           (chat_id, message_index, observed_at, role, locale, provider, model, version,
            tools, features, signal, intent, elapsed_ms, route, repeated)
         SELECT chat_id, 5, now() - interval '8 days', role, locale, provider, model, version,
                tools, features, signal, intent, elapsed_ms, route, repeated
         FROM public.assistant_quality_events WHERE feedback_id = $1::text::uuid",
        &[&first_id],
    )
    .await
    .unwrap();
    let saved = send(&route, request(&ask("Help", 2), teacher, teacher), ok).await;
    assert_eq!(saved["chat"]["revision"], 3);
    assert!(saved.get("feedbackId").is_none());
    assert_eq!(
        history(&route, open(), teacher, teacher, ok).await["messages"]
            .as_array()
            .unwrap()
            .len(),
        6
    );

    db.execute(
        "UPDATE public.assistant_quality_events SET observed_at = now() - interval '8 days'
         WHERE feedback_id = $1::text::uuid",
        &[&second_id],
    )
    .await
    .unwrap();
    quality(
        &route,
        rate(second_id, Some("up")),
        teacher,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert!(
        history(&route, open(), teacher, teacher, ok).await["messages"][3]
            .get("feedbackId")
            .is_none()
    );
    db.execute(EXPIRE_SQL, &[]).await.unwrap();
    let remaining = |chat: &str| {
        let db = &db;
        let chat = chat.to_owned();
        async move {
            db.query_one("SELECT count(*) FROM public.assistant_quality_events WHERE chat_id = $1::text::uuid", &[&chat])
                .await.unwrap().get::<_, i64>(0)
        }
    };
    assert_eq!(remaining(chat).await, 1);
    history(
        &route,
        json!({"action":"delete","conversationId":chat,"revision":3}),
        teacher,
        teacher,
        ok,
    )
    .await;
    assert_eq!(remaining(chat).await, 0);
    quality(&route, down, teacher, StatusCode::NOT_FOUND).await;
    send(
        &route,
        request(&ask("Hello", 0), teacher, teacher),
        StatusCode::NOT_FOUND,
    )
    .await;
    db.execute("DELETE FROM students WHERE id = $1::text::uuid", &[student])
        .await
        .unwrap();
    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id IN ($1, $2)",
        &[teacher, admin],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM teachers WHERE id IN ($1::text::uuid, $2::text::uuid)",
        &[teacher, admin],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id IN ($1::text::uuid, $2::text::uuid)"#,
        &[teacher, admin],
    )
    .await
    .unwrap();
}
