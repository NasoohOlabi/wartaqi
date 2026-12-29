use super::*;
use futures_util::FutureExt;
use sanad_core::delivery::wait_for_work;
use web_push_native::p256::{SecretKey, elliptic_curve::sec1::ToSec1Point};

#[tokio::test]
async fn serverless_push_waits_for_a_signal_when_the_queue_is_empty() {
    let wake = Notify::new();
    assert!(wait_for_work(&wake, None).now_or_never().is_none());
    // Keep an enqueue signal even if it arrives before the worker starts waiting.
    wake.notify_one();
    assert!(wait_for_work(&wake, None).now_or_never().is_some());
    assert!(wait_for_work(&wake, None).now_or_never().is_none());

    wake.notify_one();
    tokio::time::timeout(
        Duration::from_secs(2),
        wait_for_work(&wake, Some(MAX_ACTIVE_WAIT)),
    )
    .await
    .unwrap();
}

#[test]
fn limits_delivery_to_browser_push_providers() {
    for endpoint in [
        "https://fcm.googleapis.com/fcm/send/fixture",
        "https://updates.push.services.mozilla.com/wpush/v2/fixture",
        "https://web.push.apple.com/fixture",
        "https://wns2-example.notify.windows.com/fixture?mode=push",
    ] {
        assert!(provider_endpoint(endpoint).is_ok(), "{endpoint}");
    }
    for endpoint in [
        "http://web.push.apple.com/fixture",
        "https://localhost/fixture",
        "https://fcm.googleapis.com.attacker.test/fixture",
        "https://fcm.googleapis.com@attacker.test/fixture",
        "https://attacker@fcm.googleapis.com/fixture",
        "https://@fcm.googleapis.com/fixture",
        "https://web.push.apple.com:8443/fixture",
        "https://web.push.apple.com/fixture#has-fragment",
        "https://web.push.apple.com/./fixture",
        "https://evilnotify.windows.com/fixture",
        "https://[::1]/fixture",
    ] {
        assert!(provider_endpoint(endpoint).is_err(), "{endpoint}");
    }
}

#[test]
fn room_provider_retries_keep_the_first_header_and_response_policy() {
    let now = std::time::UNIX_EPOCH;
    let mut headers = HeaderMap::new();
    headers.append(
        header::RETRY_AFTER,
        "Thu, 01 Jan 1970 00:01:00 GMT".parse().unwrap(),
    );
    headers.append(header::RETRY_AFTER, "90".parse().unwrap());
    assert_eq!(retry_delay(&headers, now), Some(Duration::from_secs(60)));

    headers.insert(header::RETRY_AFTER, "+45".parse().unwrap());
    assert_eq!(
        classify_response(StatusCode::TOO_MANY_REQUESTS, &headers),
        Delivery::Retry(Some(Duration::from_secs(45)))
    );
    assert_eq!(
        classify_response(StatusCode::GONE, &headers),
        Delivery::Unsubscribe
    );
    assert_eq!(
        classify_response(StatusCode::BAD_REQUEST, &headers),
        Delivery::Complete
    );
}

#[test]
fn room_notifications_keep_localized_course_fallbacks() {
    let preview = MessagePreview {
        sender_name: "  ".to_owned(),
        body: " \n ".to_owned(),
        attachment_kind: None,
        has_poll: false,
    };
    assert_eq!(
        notification_payload("course", "announcements", "en", &preview),
        json!({
            "title": "Wartaq",
            "body": "You have a new course announcement.",
            "courseId": "course",
            "groupId": "announcements",
        })
    );
    assert_eq!(
        notification_payload("course", "unassigned", "ar", &preview),
        json!({
            "title": "وارتق",
            "body": "لديك رسالة جديدة في الدورة.",
            "courseId": "course",
            "groupId": "unassigned",
        })
    );
}

#[test]
fn encrypts_the_sender_and_message_preview_with_the_browser_key_and_vapid() {
    let push = Push::new(
        &URL_SAFE_NO_PAD.encode([1; 32]),
        "mailto:push-fixture@example.test".to_owned(),
    )
    .unwrap();
    let receiver = SecretKey::from_slice(&[2; 32]).unwrap();
    let auth = [3; 16];
    let mut device = Device {
        subscription: Subscription {
            endpoint: "https://web.push.apple.com/fixture".to_owned(),
            keys: Keys {
                p256dh: URL_SAFE_NO_PAD.encode(receiver.public_key().to_sec1_point(false)),
                auth: URL_SAFE_NO_PAD.encode(auth),
            },
        },
        locale: "ar".to_owned(),
        preview: MessagePreview {
            sender_name: "أحمد".to_owned(),
            body: "موعد الدرس\nغدًا".to_owned(),
            attachment_kind: None,
            has_poll: false,
        },
    };
    let job = Job {
        subscription: 1,
        course_id: "00000000-0000-4000-8000-000000000001".to_owned(),
        group_id: "announcements".to_owned(),
        message_id: "00000000-0000-4000-8000-000000000002".to_owned(),
        session_id: "00000000-0000-4000-8000-000000000003".to_owned(),
        attempts: 1,
    };
    let request = push.request(&job, &device).unwrap();
    let headers = request.headers();
    let authorization = headers[header::AUTHORIZATION].to_str().unwrap();
    let uncompressed_key = URL_SAFE_NO_PAD.decode(push.public_key()).unwrap();
    assert_eq!(uncompressed_key.len(), 65);
    assert_eq!(uncompressed_key[0], 4);
    assert!(authorization.starts_with("vapid t="));
    assert!(authorization.ends_with(push.public_key()));
    assert_eq!(headers["ttl"], "300");
    assert_eq!(headers["topic"].as_bytes().len(), 32);
    assert_eq!(headers[header::CONTENT_ENCODING], "aes128gcm");
    let cipher = request.body().unwrap().as_bytes().unwrap().to_vec();
    let plaintext = web_push_native::decrypt(cipher, &receiver, &Auth::from(auth)).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&plaintext).unwrap(),
        json!({
            "title": "أحمد",
            "body": "موعد الدرس غدًا",
            "courseId": job.course_id,
            "groupId": "announcements"
        }),
    );
    device.subscription.keys.auth = URL_SAFE_NO_PAD.encode([3; 17]);
    assert!(push.request(&job, &device).is_err());
}

#[test]
fn bounds_previews_to_the_service_workers_utf16_limits() {
    let preview = MessagePreview {
        sender_name: "🙂".repeat(60),
        body: "🙂".repeat(100),
        attachment_kind: None,
        has_poll: false,
    };
    let payload = notification_payload("course", "unassigned", "en", &preview);
    assert_eq!(payload["title"], format!("{}…", "🙂".repeat(39)));
    assert_eq!(payload["body"], format!("{}…", "🙂".repeat(79)));
    assert_eq!(
        preview_text(&"🙂".repeat(40), MAX_TITLE_UNITS),
        "🙂".repeat(40)
    );
}

#[test]
fn uses_captions_and_poll_questions_or_localized_labels() {
    let mut preview = MessagePreview {
        sender_name: "Sam".to_owned(),
        body: "  ".to_owned(),
        attachment_kind: Some("voice".to_owned()),
        has_poll: false,
    };
    for (kind, english, arabic) in [
        ("image", "Photo", "صورة"),
        ("video", "Video", "فيديو"),
        ("voice", "Voice message", "رسالة صوتية"),
    ] {
        preview.attachment_kind = Some(kind.to_owned());
        let payload = notification_payload("course", "unassigned", "en", &preview);
        assert_eq!(payload["title"], "Sam");
        assert_eq!(payload["body"], english);
        assert_eq!(
            notification_payload("course", "unassigned", "ar", &preview)["body"],
            arabic
        );
    }
    preview.body = "Listen before class".to_owned();
    assert_eq!(
        notification_payload("course", "unassigned", "en", &preview)["body"],
        "Listen before class"
    );
    preview.attachment_kind = None;
    preview.has_poll = true;
    preview.body = "Which day works?".to_owned();
    assert_eq!(
        notification_payload("course", "unassigned", "en", &preview)["body"],
        "Which day works?"
    );
}

#[test]
fn treats_expired_endpoints_and_transient_errors_differently() {
    let mut headers = HeaderMap::new();
    headers.insert(header::RETRY_AFTER, header::HeaderValue::from_static("30"));
    assert_eq!(
        classify_response(StatusCode::TOO_MANY_REQUESTS, &headers),
        Delivery::Retry(Some(Duration::from_secs(30))),
    );
    assert_eq!(
        classify_response(StatusCode::SERVICE_UNAVAILABLE, &HeaderMap::new()),
        Delivery::Retry(None),
    );
    for status in [StatusCode::NOT_FOUND, StatusCode::GONE] {
        assert_eq!(classify_response(status, &headers), Delivery::Unsubscribe);
    }
    for status in [StatusCode::CREATED, StatusCode::FORBIDDEN] {
        assert_eq!(classify_response(status, &headers), Delivery::Complete);
    }
}

struct TestLearner {
    subject: String,
    student: String,
    session: String,
}

async fn subscribe_learner(tx: &Transaction<'_>, course_id: Option<&str>) -> TestLearner {
    let subject: String = tx
        .query_one("SELECT gen_random_uuid()::text", &[])
        .await
        .unwrap()
        .get(0);
    let learner = tx
        .query_one(
            r#"WITH identity AS (
                 INSERT INTO neon_auth."user" (id, name, email)
                 VALUES ($1::text::uuid, 'Push fixture', $1 || '@example.test')
               ), student AS (
                 INSERT INTO students (id, name) VALUES (gen_random_uuid(), 'Push fixture')
                 RETURNING id
               ), account AS (
                 INSERT INTO app_accounts (auth_user_id, role, student_id)
                 SELECT $1, 'student', id FROM student
               ), session AS (
                 INSERT INTO neon_auth.session (id, "userId", "expiresAt", token)
                 VALUES (gen_random_uuid(), $1::text::uuid, now() + interval '1 hour', $1)
                 RETURNING id
               )
               SELECT student.id::text, session.id::text FROM student CROSS JOIN session"#,
            &[&subject],
        )
        .await
        .unwrap();
    let student: String = learner.get(0);
    let session: String = learner.get(1);
    if let Some(course_id) = course_id {
        tx.execute(
            r#"INSERT INTO course_enrollments (id, course_id, student_id)
               VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid)"#,
            &[&course_id, &student],
        )
        .await
        .unwrap();
    }
    let receiver = SecretKey::from_slice(&[2; 32]).unwrap();
    let subscription = json!({
        "action": "subscribe",
        "subscription": {
            "endpoint": format!("https://fcm.googleapis.com/fcm/send/{subject}"),
            "keys": {
                "p256dh": URL_SAFE_NO_PAD.encode(receiver.public_key().to_sec1_point(false)),
                "auth": URL_SAFE_NO_PAD.encode([3; 16]),
            }
        },
        "locale": "en"
    });
    update(tx, &subject, &subject, subscription, true)
        .await
        .unwrap();
    TestLearner {
        subject,
        student,
        session,
    }
}

async fn enqueue_test_message(
    tx: &Transaction<'_>,
    course_id: &str,
    author: &str,
    body: &str,
) -> String {
    let message: String = tx
        .query_one(
            r#"INSERT INTO course_messages (id, course_id, group_id, author_subject, sender_name, body)
               VALUES (gen_random_uuid(), $1::text::uuid, 'unassigned', $2, 'Saved name', $3)
               RETURNING id::text"#,
            &[&course_id, &author, &body],
        )
        .await
        .unwrap()
        .get(0);
    enqueue(tx, &message).await.unwrap();
    message
}

#[tokio::test]
async fn queues_only_current_members_and_rechecks_after_membership_or_session_changes() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    let connection = tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    let course: String = tx
        .query_one(
            "INSERT INTO courses (id, name) VALUES (gen_random_uuid(), 'Push fixture') RETURNING id::text",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    tx.execute(
        "INSERT INTO course_message_rooms (course_id, group_id) VALUES ($1::text::uuid, 'unassigned')",
        &[&course],
    )
    .await
    .unwrap();
    let sender = subscribe_learner(&tx, Some(&course)).await;
    let recipient = subscribe_learner(&tx, Some(&course)).await;
    subscribe_learner(&tx, None).await;

    let first = enqueue_test_message(&tx, &course, &sender.subject, "Hello").await;
    let [job] = claim(&tx).await.unwrap().try_into().ok().unwrap();
    assert_eq!(job.message_id, first);
    assert_eq!(job.session_id, recipient.session);
    assert_eq!(job.attempts, 1);
    assert!(claim(&tx).await.unwrap().is_empty());
    let lease = next_delivery(&tx).await.unwrap().unwrap();
    assert!((Duration::from_secs(85)..=Duration::from_secs(90)).contains(&lease));
    let device = authorized_device(&tx, &job).await.unwrap().unwrap();
    assert_eq!(device.preview.sender_name, "Push fixture");
    assert_eq!(device.preview.body, "Hello");
    settle(&tx, &job, None, Delivery::Retry(None))
        .await
        .unwrap();
    assert!(claim(&tx).await.unwrap().is_empty());
    let retry = next_delivery(&tx).await.unwrap().unwrap();
    assert!((Duration::from_secs(15)..=Duration::from_secs(20)).contains(&retry));

    settle(
        &tx,
        &job,
        None,
        Delivery::Retry(Some(Duration::from_secs(300))),
    )
    .await
    .unwrap();
    assert_eq!(next_delivery(&tx).await.unwrap(), Some(MAX_ACTIVE_WAIT));
    tx.execute(
        "UPDATE message_push_deliveries SET available_at = expires_at WHERE message_id = $1::text::uuid",
        &[&first],
    )
    .await
    .unwrap();
    assert_eq!(next_delivery(&tx).await.unwrap(), None);

    let second = enqueue_test_message(&tx, &course, &sender.subject, "").await;
    tx.execute(
        "INSERT INTO course_message_media (message_id, kind, mime_type, filename, bytes)
         VALUES ($1::text::uuid, 'image', 'image/png', 'private.png', '\\x01')",
        &[&second],
    )
    .await
    .unwrap();
    let [new_job] = claim(&tx).await.unwrap().try_into().ok().unwrap();
    assert_eq!(new_job.message_id, second);
    settle(&tx, &job, None, Delivery::Complete).await.unwrap();
    let device = authorized_device(&tx, &new_job).await.unwrap().unwrap();
    assert_eq!(
        notification_payload(&course, "unassigned", "en", &device.preview)["body"],
        "Photo"
    );
    tx.execute(
        r#"UPDATE course_enrollments SET active = false
           WHERE course_id = $1::text::uuid AND student_id = $2::text::uuid"#,
        &[&course, &recipient.student],
    )
    .await
    .unwrap();
    assert!(authorized_device(&tx, &new_job).await.unwrap().is_none());
    settle(&tx, &new_job, None, Delivery::Complete)
        .await
        .unwrap();
    enqueue_test_message(&tx, &course, &sender.subject, "Hello again").await;
    assert!(claim(&tx).await.unwrap().is_empty());

    tx.execute(
        r#"UPDATE course_enrollments SET active = true
           WHERE course_id = $1::text::uuid AND student_id = $2::text::uuid"#,
        &[&course, &recipient.student],
    )
    .await
    .unwrap();
    enqueue_test_message(&tx, &course, &sender.subject, "Hello again").await;
    tx.execute(
        "DELETE FROM neon_auth.session WHERE id = $1::text::uuid",
        &[&recipient.session],
    )
    .await
    .unwrap();
    assert!(claim(&tx).await.unwrap().is_empty());

    tx.rollback().await.unwrap();
    drop(client);
    connection.await.unwrap().unwrap();
}
