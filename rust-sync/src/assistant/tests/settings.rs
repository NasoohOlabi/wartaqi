use super::*;
use crate::assistant::settings as service;
use wartaq_agent::{Observation, OpenAiSelection};

const TELEGRAM_PATH: &str = "/api/telegram/assistant-settings";
const WORKER_SECRET: &str = "synthetic-telegram-worker-secret";
const MODEL: &str = "gpt-6.3-astra";

fn telegram_request(body: Value, secret: &str) -> Request {
    Request::post(TELEGRAM_PATH)
        .header(header::AUTHORIZATION, format!("Bearer {secret}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn usage(requests: u32, metered: u32, input: u64, output: u64, reasoning: u64) -> Value {
    json!({
        "action": "usage", "model": MODEL, "requests": requests, "meteredRequests": metered,
        "inputTokens": input, "outputTokens": output, "reasoningTokens": reasoning
    })
}

#[tokio::test]
async fn settings_routes_reject_invalid_transport_and_payloads() {
    let url = "postgres://postgres@127.0.0.1:1/unreachable";
    let (_, site) = app(url);
    let telegram = api::create(url, ORIGIN, Arc::from(SECRET), Some(WORKER_SECRET.into()))
        .unwrap()
        .router();
    let read = json!({"action":"read"});
    let mut cross_site = request_at(SETTINGS_PATH, &read, CONVERSATION, CONVERSATION);
    cross_site
        .headers_mut()
        .insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
    send(&site, cross_site, StatusCode::FORBIDDEN).await;
    let mut unsigned = request_at(SETTINGS_PATH, &read, CONVERSATION, CONVERSATION);
    unsigned.headers_mut().remove(header::COOKIE);
    send(&site, unsigned, StatusCode::UNAUTHORIZED).await;
    let mut get = request_at(SETTINGS_PATH, &read, CONVERSATION, CONVERSATION);
    *get.method_mut() = Method::GET;
    send(&site, get, StatusCode::METHOD_NOT_ALLOWED).await;
    for body in [
        json!({"action":"read","revision":0}),
        json!({"action":"save","revision":0}),
        json!({"action":"save","revision":0.5,"selection":null}),
        json!({"action":"save","revision":0,"selection":{
            "model":MODEL,"effort":"low","mode":"standard","key":"synthetic"
        }}),
        json!({"action":"save","revision":0,"selection":{
            "model":MODEL,"effort":"low","mode":"standard","fastMode":"true"
        }}),
    ] {
        let request = request_at(SETTINGS_PATH, &body, CONVERSATION, CONVERSATION);
        send(&site, request, StatusCode::BAD_REQUEST).await;
    }

    send(
        &telegram,
        request_at(TELEGRAM_PATH, &read, CONVERSATION, CONVERSATION),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    send(
        &telegram,
        telegram_request(read.clone(), "wrong"),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    let mut get = telegram_request(read.clone(), WORKER_SECRET);
    *get.method_mut() = Method::GET;
    send(&telegram, get, StatusCode::METHOD_NOT_ALLOWED).await;
    let mut query = telegram_request(read.clone(), WORKER_SECRET);
    *query.uri_mut() = format!("{TELEGRAM_PATH}?action=read").parse().unwrap();
    send(&telegram, query, StatusCode::BAD_REQUEST).await;
    let mut duplicate = telegram_request(read, WORKER_SECRET);
    duplicate.headers_mut().append(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer other"),
    );
    send(&telegram, duplicate, StatusCode::UNAUTHORIZED).await;
    let mut unknown_model = usage(1, 0, 0, 0, 0);
    unknown_model["model"] = json!("synthetic-content");
    let mut extra = usage(1, 0, 0, 0, 0);
    extra["prompt"] = json!("synthetic-content");
    let mut impossible_cache = usage(1, 1, 8, 2, 0);
    impossible_cache["cachedTokens"] = json!(9);
    impossible_cache["cacheTrackedTokens"] = json!(8);
    let mut impossible_tracking = usage(1, 1, 8, 2, 0);
    impossible_tracking["cacheTrackedTokens"] = json!(9);
    for body in [
        json!({"action":"save","revision":0,"selection":null}),
        usage(0, 0, 0, 0, 0),
        usage(101, 0, 0, 0, 0),
        usage(1, 2, 0, 0, 0),
        usage(1, 0, 1, 1, 0),
        usage(1, 1, 1_000_000_001, 1, 0),
        usage(1, 1, 1, 1, 2),
        impossible_cache,
        impossible_tracking,
        unknown_model,
        extra,
    ] {
        send(
            &telegram,
            telegram_request(body, WORKER_SECRET),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    send(
        &telegram,
        telegram_request(
            json!({"action":"read","extra":"a".repeat(1024)}),
            WORKER_SECRET,
        ),
        StatusCode::PAYLOAD_TOO_LARGE,
    )
    .await;
}

#[tokio::test]
async fn migrated_settings_enforce_admin_revision_usage_and_damascus_retention() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (pool, site) = app(&url);
    let mut db = pool.get().await.unwrap();
    let mut ids = Vec::new();
    for role in ["administrator", "teacher"] {
        let id: String = db
            .query_one("SELECT gen_random_uuid()::text", &[])
            .await
            .unwrap()
            .get(0);
        db.execute(
            r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Fixture Model', $2)"#,
            &[&id, &format!("{id}@example.test")],
        ).await.unwrap();
        db.execute(
            r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
               VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
            &[&id],
        )
        .await
        .unwrap();
        db.execute(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode)
             VALUES ($1::text::uuid, $1, 'Fixture Model', 'read_write')",
            &[&id],
        )
        .await
        .unwrap();
        db.execute(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)",
            &[&id, &role],
        )
        .await
        .unwrap();
        ids.push(id);
    }
    let [admin, teacher] = ids.as_slice() else {
        unreachable!()
    };
    let read = json!({"action":"read"});
    let selected = json!({"model":"gpt-6.2-sol","effort":"low","mode":"standard","fastMode":true});
    let save = |revision, selection: &Value| json!({"action":"save","revision":revision,"selection":selection});
    let disabled = send(
        &site,
        request_at(SETTINGS_PATH, &read, admin, admin),
        StatusCode::OK,
    )
    .await;
    assert!(disabled["defaultSelection"].is_null());
    assert!(disabled.get("settings").is_none());
    let revision = disabled["revision"].as_i64().unwrap() as i32;
    for (user, body) in [
        (teacher, &read),
        (teacher, &save(revision, &selected)),
        (admin, &save(revision, &selected)),
    ] {
        send(
            &site,
            request_at(SETTINGS_PATH, body, user, user),
            StatusCode::FORBIDDEN,
        )
        .await;
    }

    let telegram = api::create(&url, ORIGIN, Arc::from(SECRET), Some(WORKER_SECRET.into()))
        .unwrap()
        .router();
    let mut worker_selection = disabled["selection"].clone();
    let worker_fast_mode = worker_selection
        .as_object_mut()
        .and_then(|selection| selection.remove("fastMode"))
        .unwrap_or(json!(false));
    assert_eq!(
        send(
            &telegram,
            telegram_request(read.clone(), WORKER_SECRET),
            StatusCode::OK
        )
        .await,
        json!({"selection": worker_selection, "fastMode": worker_fast_mode})
    );
    let mut metered = usage(2, 1, 37, 19, 8);
    metered["cachedTokens"] = json!(9);
    metered["cacheTrackedTokens"] = json!(37);
    for payload in [usage(1, 0, 0, 0, 0), metered] {
        assert_eq!(
            send(
                &telegram,
                telegram_request(payload, WORKER_SECRET),
                StatusCode::OK
            )
            .await,
            json!({"ok":true})
        );
    }
    service::record_site(
        &pool,
        &Observation {
            provider: "openai".into(),
            model: MODEL.into(),
            version: "wartaq_agent_v1".into(),
            tools: vec![],
            signal: "ok".into(),
            intent: "unknown".into(),
            tokens: Some(31),
            elapsed_ms: 20,
            route: "inference".into(),
            features: vec![],
            requests: 1,
            metered_requests: 1,
            input_tokens: 17,
            output_tokens: 14,
            cached_tokens: 8,
            cache_tracked_tokens: 17,
            reasoning_tokens: 5,
        },
    )
    .await;

    let session = BrowserSession::authenticate(&pool, admin.clone(), admin)
        .await
        .unwrap()
        .unwrap();
    let tx = db.transaction().await.unwrap();
    let day = "(statement_timestamp() AT TIME ZONE 'Asia/Damascus')::date";
    tx.execute(&format!(
        "INSERT INTO public.assistant_model_usage
           (date, channel, model, requests, metered_requests, input_tokens, output_tokens, reasoning_tokens)
         SELECT {day} + offset_days, 'site', $1, 1, 0, 0, 0, 0
         FROM unnest(ARRAY[-7, -6, 1]) AS dates(offset_days)
         ON CONFLICT (date, channel, model) DO NOTHING"
    ), &[&MODEL]).await.unwrap();
    let default = Some(OpenAiSelection {
        model: "gpt-6-luna".into(),
        effort: "none".into(),
        mode: "standard".into(),
        fast_mode: false,
    });
    let update = serde_json::from_value(save(revision, &selected)).unwrap();
    let output = serde_json::to_value(
        service::manage(&tx, &session, default.clone(), update)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(output["selection"], selected);
    assert_eq!(output["revision"], revision + 1);
    assert_eq!(output["defaultSelection"]["model"], "gpt-6-luna");
    assert_eq!(output["defaultSelection"]["fastMode"], false);
    let reread = serde_json::to_value(
        service::manage(&tx, &session, default.clone(), service::Input::Read {})
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(reread["selection"], selected);
    assert!(
        output["options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|option| option["model"] == MODEL)
    );

    let dates = tx
        .query_one(
            &format!("SELECT to_char({day} - 6, 'YYYY-MM-DD'), to_char({day}, 'YYYY-MM-DD')"),
            &[],
        )
        .await
        .unwrap();
    let (first, today): (String, String) = (dates.get(0), dates.get(1));
    assert_eq!(output["today"], today);
    let rows = output["usage"].as_array().unwrap();
    assert!(rows.iter().all(|row| {
        row["date"]
            .as_str()
            .is_some_and(|date| date >= first.as_str() && date <= today.as_str())
    }));
    assert!(
        rows.iter()
            .any(|row| row["date"] == first && row["model"] == MODEL)
    );
    let row_for = |channel: &str| {
        rows.iter()
            .find(|row| row["model"] == MODEL && row["channel"] == channel && row["date"] == today)
            .unwrap()
    };
    for (channel, increments) in [
        ("telegram", [3, 1, 37, 19, 8, 9, 37]),
        ("site", [1, 1, 17, 14, 5, 8, 17]),
    ] {
        let row = row_for(channel);
        assert_eq!(row.as_object().unwrap().len(), 10);
        let prior =
            disabled["usage"].as_array().unwrap().iter().find(|row| {
                row["model"] == MODEL && row["channel"] == channel && row["date"] == today
            });
        for (field, increment) in [
            "requests",
            "meteredRequests",
            "inputTokens",
            "outputTokens",
            "reasoningTokens",
            "cachedTokens",
            "cacheTrackedTokens",
        ]
        .into_iter()
        .zip(increments)
        {
            assert_eq!(
                row[field],
                prior.map_or(0, |row| row[field].as_i64().unwrap()) + increment
            );
        }
    }

    for (update, status) in [
        (save(revision, &Value::Null), StatusCode::CONFLICT),
        (
            save(
                revision + 1,
                &json!({"model": MODEL, "effort": "none", "mode": "standard"}),
            ),
            StatusCode::BAD_REQUEST,
        ),
        (
            save(
                revision + 1,
                &json!({"model": MODEL, "effort": "low", "mode": "pro"}),
            ),
            StatusCode::BAD_REQUEST,
        ),
    ] {
        let input = serde_json::from_value(update).unwrap();
        assert_eq!(
            service::manage(&tx, &session, default.clone(), input)
                .await
                .err(),
            Some(status)
        );
    }
    let reset = serde_json::from_value(save(revision + 1, &Value::Null)).unwrap();
    let output = serde_json::to_value(
        service::manage(&tx, &session, default, reset)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(output["selection"].is_null());
    assert_eq!(output["revision"], revision + 2);
    let reset_fast_mode: bool = tx
        .query_one(
            "SELECT fast_mode FROM public.assistant_model_settings WHERE singleton",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert!(!reset_fast_mode);

    assert!(service::expire(&*tx).await.unwrap() >= 1);
    let offsets: Vec<i32> = tx
        .query(
            &format!(
                "SELECT date - {day} FROM public.assistant_model_usage
         WHERE channel = 'site' AND model = $1 AND date IN ({day} - 7, {day} - 6, {day} + 1)
         ORDER BY date"
            ),
            &[&MODEL],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    assert_eq!(offsets, [-6, 1]);
    tx.rollback().await.unwrap();

    // Restore today's counters without removing existing usage for the same model.
    for (channel, increments) in [
        ("telegram", [3_i64, 1, 37, 19, 8]),
        ("site", [1, 1, 17, 14, 5]),
    ] {
        let cleanup = db.transaction().await.unwrap();
        cleanup
            .execute(
                "DELETE FROM public.assistant_model_usage
             WHERE date = $1::text::date AND model = $2 AND channel = $3 AND requests = $4",
                &[&today, &MODEL, &channel, &increments[0]],
            )
            .await
            .unwrap();
        cleanup
            .execute(
                "UPDATE public.assistant_model_usage SET requests = requests - $4,
               metered_requests = metered_requests - $5, input_tokens = input_tokens - $6,
               output_tokens = output_tokens - $7, reasoning_tokens = reasoning_tokens - $8
             WHERE date = $1::text::date AND model = $2 AND channel = $3",
                &[
                    &today,
                    &MODEL,
                    &channel,
                    &increments[0],
                    &increments[1],
                    &increments[2],
                    &increments[3],
                    &increments[4],
                ],
            )
            .await
            .unwrap();
        cleanup.commit().await.unwrap();
    }
    let revoked = db.transaction().await.unwrap();
    revoked
        .execute(
            "UPDATE public.app_accounts SET active = false WHERE auth_user_id = $1",
            &[admin],
        )
        .await
        .unwrap();
    assert_eq!(
        service::manage(&revoked, &session, None, service::Input::Read {})
            .await
            .err(),
        Some(StatusCode::UNAUTHORIZED)
    );
    revoked.rollback().await.unwrap();
    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id = ANY($1)",
        &[&ids],
    )
    .await
    .unwrap();
    for table in ["teachers", r#"neon_auth."user""#] {
        db.execute(
            &format!("DELETE FROM {table} WHERE id::text = ANY($1)"),
            &[&ids],
        )
        .await
        .unwrap();
    }
}
