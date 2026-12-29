use std::{
    env::{self, VarError},
    sync::Arc,
    time::{Duration, SystemTime},
};

use axum::http::{HeaderMap, StatusCode, Uri, header};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use deadpool_postgres::Pool;
use futures_util::{StreamExt, stream};
use ring::digest::{SHA256, digest};
use sanad_core::{
    delivery::{Batch, MAX_ACTIVE_WAIT, WorkerMode, run_worker},
    messaging::push::{
        self, Channel, Delivery, MAX_BODY_UNITS, MAX_TITLE_UNITS, PROVIDER_TIMEOUT, PROVIDER_TTL,
        ROOM_MAX_ATTEMPTS, preview_text,
    },
    web_push,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Notify;
use tokio_postgres::{GenericClient, Transaction};
use url::Url;
use web_push_native::{
    Auth, WebPushBuilder,
    jwt_simple::algorithms::{ECDSAP256PublicKeyLike, ES256KeyPair},
    p256::PublicKey,
};

use crate::{messages::CURRENT_SENDER_NAME, writes::Error};

const MAX_ATTEMPTS: i16 = ROOM_MAX_ATTEMPTS as i16;
const BATCH_SIZE: i64 = 16;
const DELIVERY_CONCURRENCY: usize = 4;
#[derive(Clone)]
pub(crate) struct Push {
    http: reqwest::Client,
    key_pair: Arc<ES256KeyPair>,
    public_key: String,
    subject: String,
    wake: Option<Arc<Notify>>,
}

impl Push {
    pub(crate) fn from_env(serverless: bool) -> Result<Option<Self>, &'static str> {
        match (
            env::var("WEB_PUSH_VAPID_PRIVATE_KEY"),
            env::var("WEB_PUSH_VAPID_SUBJECT"),
        ) {
            (Err(VarError::NotPresent), Err(VarError::NotPresent)) => Ok(None),
            (Ok(key), Ok(subject)) => {
                let mut push = Self::new(&key, subject)?;
                push.wake = serverless.then(Arc::default);
                Ok(Some(push))
            }
            _ => Err("Configure both WEB_PUSH_VAPID_PRIVATE_KEY and WEB_PUSH_VAPID_SUBJECT"),
        }
    }

    fn new(encoded_key: &str, subject: String) -> Result<Self, &'static str> {
        if !valid_subject(&subject) {
            return Err("Invalid WEB_PUSH_VAPID_SUBJECT");
        }
        let key = URL_SAFE_NO_PAD
            .decode(encoded_key)
            .ok()
            .filter(|key| key.len() == 32)
            .and_then(|key| ES256KeyPair::from_bytes(&key).ok())
            .ok_or("Invalid WEB_PUSH_VAPID_PRIVATE_KEY")?;
        let public_key =
            URL_SAFE_NO_PAD.encode(key.public_key().public_key().to_bytes_uncompressed());
        let http = reqwest::Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(4))
            .timeout(PROVIDER_TIMEOUT)
            .build()
            .map_err(|_| "Could not initialize the Web Push client")?;
        Ok(Self {
            http,
            key_pair: Arc::new(key),
            public_key,
            subject,
            wake: None,
        })
    }

    pub(crate) fn wake(&self) {
        if let Some(wake) = &self.wake {
            wake.notify_one();
        }
    }

    pub(crate) fn public_key(&self) -> &str {
        &self.public_key
    }

    fn request(&self, job: &Job, device: &Device) -> Result<reqwest::Request, Error> {
        let payload = notification_payload(
            &job.course_id,
            &job.group_id,
            &device.locale,
            &device.preview,
        );
        let topic = digest(
            &SHA256,
            format!("{}:{}", job.course_id, job.group_id).as_bytes(),
        );
        let builder = device.subscription.builder()?;
        let mut request = builder
            .with_valid_duration(PROVIDER_TTL)
            .with_vapid(&self.key_pair, &self.subject)
            .build(payload.to_string())
            .map_err(|_| Error::Invalid)?;
        request.headers_mut().insert(
            "topic",
            header::HeaderValue::from_str(&URL_SAFE_NO_PAD.encode(&topic.as_ref()[..24]))
                .expect("base64url is a valid header value"),
        );
        request.try_into().map_err(|_| Error::Invalid)
    }

    async fn deliver(&self, job: &Job, device: &Device) -> Delivery {
        let Ok(request) = self.request(job, device) else {
            return Delivery::Complete;
        };
        match self.http.execute(request).await {
            Ok(response) => classify_response(response.status(), response.headers()),
            Err(_) => Delivery::Retry(None),
        }
    }
}

fn valid_subject(subject: &str) -> bool {
    if subject.len() > 256 || subject.bytes().any(|byte| byte.is_ascii_whitespace()) {
        return false;
    }
    Url::parse(subject).is_ok_and(|url| {
        url.fragment().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && match url.scheme() {
                "mailto" => url.host_str().is_none() && url.path().contains('@'),
                "https" => url.host_str().is_some(),
                _ => false,
            }
    })
}

fn provider_endpoint(endpoint: &str) -> Result<Uri, Error> {
    if endpoint.len() > 2048 || !endpoint.starts_with("https://") {
        return Err(Error::Invalid);
    }
    let url = Url::parse(endpoint).map_err(|_| Error::Invalid)?;
    // Both the VAPID and HTTP clients must see the same origin and opaque path.
    if url.as_str() != endpoint || url.port().is_some() || url.fragment().is_some() {
        return Err(Error::Invalid);
    }
    if !url.username().is_empty() || url.password().is_some() || url.path() == "/" {
        return Err(Error::Invalid);
    }
    let host = url.host_str().ok_or(Error::Invalid)?;
    if !matches!(
        host,
        "fcm.googleapis.com" | "updates.push.services.mozilla.com"
    ) && !host.ends_with(".push.apple.com")
        && !host.ends_with(".notify.windows.com")
    {
        return Err(Error::Invalid);
    }
    endpoint.parse().map_err(|_| Error::Invalid)
}

#[derive(Deserialize)]
struct Keys {
    p256dh: String,
    auth: String,
}

#[derive(Deserialize)]
struct Subscription {
    endpoint: String,
    keys: Keys,
}

impl Subscription {
    fn builder(&self) -> Result<WebPushBuilder, Error> {
        let endpoint = provider_endpoint(&self.endpoint)?;
        if self.keys.p256dh.len() != 87 || self.keys.auth.len() != 22 {
            return Err(Error::Invalid);
        }
        let public = URL_SAFE_NO_PAD
            .decode(&self.keys.p256dh)
            .map_err(|_| Error::Invalid)?;
        let public = PublicKey::from_sec1_bytes(&public).map_err(|_| Error::Invalid)?;
        let auth: [u8; 16] = URL_SAFE_NO_PAD
            .decode(&self.keys.auth)
            .map_err(|_| Error::Invalid)?
            .try_into()
            .map_err(|_| Error::Invalid)?;
        Ok(WebPushBuilder::new(endpoint, public, Auth::from(auth)))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Locale {
    En,
    Ar,
}

impl Locale {
    fn as_str(&self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Ar => "ar",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    Subscribe {
        subscription: Subscription,
        locale: Locale,
    },
    Unsubscribe {
        endpoint: String,
    },
    Status {
        endpoint: String,
    },
}

pub(crate) async fn update(
    tx: &Transaction<'_>,
    token: &str,
    subject: &str,
    input: Value,
    configured: bool,
) -> Result<Value, Error> {
    let action: Action = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    let session = tx
        .query_opt(
            r#"SELECT id::text FROM neon_auth.session
               WHERE token = $1 AND "userId" = $2::text::uuid AND "expiresAt" > statement_timestamp()
               FOR NO KEY UPDATE"#,
            &[&token, &subject],
        )
        .await?
        .ok_or(Error::Forbidden)?;
    let session_id: String = session.get(0);
    match action {
        Action::Subscribe {
            subscription,
            locale,
        } => {
            if !configured {
                return Err(Error::Forbidden);
            }
            subscription.builder()?;
            tx.execute(
                "DELETE FROM message_push_subscriptions WHERE session_id = $1::text::uuid AND endpoint <> $2",
                &[&session_id, &subscription.endpoint],
            )
            .await?;
            tx.execute(
                r#"INSERT INTO message_push_subscriptions (session_id, endpoint, p256dh, auth, locale)
                   VALUES ($1::text::uuid, $2, $3, $4, $5)
                   ON CONFLICT (endpoint) DO UPDATE SET session_id = EXCLUDED.session_id,
                     p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, locale = EXCLUDED.locale"#,
                &[
                    &session_id,
                    &subscription.endpoint,
                    &subscription.keys.p256dh,
                    &subscription.keys.auth,
                    &locale.as_str(),
                ],
            )
            .await?;
        }
        Action::Unsubscribe { endpoint } => {
            provider_endpoint(&endpoint)?;
            tx.execute(
                "DELETE FROM message_push_subscriptions WHERE session_id = $1::text::uuid AND endpoint = $2",
                &[&session_id, &endpoint],
            )
            .await?;
        }
        Action::Status { endpoint } => {
            provider_endpoint(&endpoint)?;
            let subscribed: bool = tx
                .query_one(
                    r#"SELECT EXISTS (SELECT 1 FROM message_push_subscriptions
                       WHERE session_id = $1::text::uuid AND endpoint = $2)"#,
                    &[&session_id, &endpoint],
                )
                .await?
                .get(0);
            return Ok(json!({ "subscribed": subscribed && configured }));
        }
    }
    Ok(json!({ "ok": true }))
}

pub(crate) async fn enqueue(
    tx: &Transaction<'_>,
    message_id: &str,
) -> Result<u64, tokio_postgres::Error> {
    tx.execute(
        r#"INSERT INTO message_push_deliveries (subscription_id, course_id, group_id, message_id, session_id)
           SELECT d.id, m.course_id, m.group_id, m.id, s.id
           FROM course_messages m
           CROSS JOIN message_push_subscriptions d
           JOIN neon_auth.session s ON s.id = d.session_id
           WHERE m.id = $1::text::uuid
             AND s."expiresAt" > statement_timestamp()
             AND s."userId"::text <> m.author_subject
             AND EXISTS (SELECT 1 FROM wartaq_message_rooms(s."userId"::text, m.course_id, m.group_id))
           ON CONFLICT (subscription_id, course_id, group_id) DO UPDATE SET
             message_id = EXCLUDED.message_id, session_id = EXCLUDED.session_id, attempts = 0,
             available_at = EXCLUDED.available_at, expires_at = EXCLUDED.expires_at"#,
        &[&message_id],
    )
    .await
}

struct MessagePreview {
    sender_name: String,
    body: String,
    attachment_kind: Option<String>,
    has_poll: bool,
}

fn notification_payload(
    course_id: &str,
    group_id: &str,
    locale: &str,
    preview: &MessagePreview,
) -> Value {
    let ar = locale == "ar";
    let title = preview_text(&preview.sender_name, MAX_TITLE_UNITS);
    let title = if title.is_empty() {
        if ar { "وارتق" } else { "Wartaq" }
    } else {
        &title
    };
    let body = preview_text(&preview.body, MAX_BODY_UNITS);
    let body = if body.is_empty() {
        match (ar, preview.attachment_kind.as_deref(), preview.has_poll) {
            (true, Some("image"), _) => "صورة",
            (false, Some("image"), _) => "Photo",
            (true, Some("video"), _) => "فيديو",
            (false, Some("video"), _) => "Video",
            (true, Some("voice"), _) => "رسالة صوتية",
            (false, Some("voice"), _) => "Voice message",
            (true, _, true) => "استطلاع",
            (false, _, true) => "Poll",
            (true, _, _) if group_id == "announcements" => "لديك إعلان جديد في الدورة.",
            (false, _, _) if group_id == "announcements" => "You have a new course announcement.",
            (true, _, _) => "لديك رسالة جديدة في الدورة.",
            (false, _, _) => "You have a new course message.",
        }
    } else {
        &body
    };
    json!({ "title": title, "body": body, "courseId": course_id, "groupId": group_id })
}

fn classify_response(status: StatusCode, headers: &HeaderMap) -> Delivery {
    let outcome = push::classify_response(Channel::Room, Some(status.as_u16()), None);
    if outcome == Delivery::Retry(None) {
        Delivery::Retry(retry_delay(headers, SystemTime::now()))
    } else {
        outcome
    }
}

fn retry_delay(headers: &HeaderMap, now: SystemTime) -> Option<Duration> {
    // The existing queue uses the first provider value. Its numeric parser also
    // accepts a leading plus, while surrounding whitespace is invalid.
    let first = headers.get(header::RETRY_AFTER)?;
    let value = first.to_str().ok()?;
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    if value.trim_ascii().bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    web_push::retry_after(
        &HeaderMap::from_iter([(header::RETRY_AFTER, first.clone())]),
        now,
    )
}

struct Job {
    subscription: i64,
    course_id: String,
    group_id: String,
    message_id: String,
    session_id: String,
    attempts: i16,
}

struct Device {
    subscription: Subscription,
    locale: String,
    preview: MessagePreview,
}

type QueueResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

async fn claim(db: &impl GenericClient) -> Result<Vec<Job>, tokio_postgres::Error> {
    let rows = db
        .query(
            r#"WITH ready AS (
                 SELECT subscription_id, course_id, group_id FROM message_push_deliveries
                 WHERE available_at <= statement_timestamp() AND expires_at > statement_timestamp()
                   AND attempts < $1
                 ORDER BY available_at, subscription_id LIMIT $2 FOR UPDATE SKIP LOCKED
               )
               UPDATE message_push_deliveries d
               SET available_at = statement_timestamp() + interval '90 seconds', attempts = d.attempts + 1
               FROM ready
               WHERE d.subscription_id = ready.subscription_id AND d.course_id = ready.course_id
                 AND d.group_id = ready.group_id
               RETURNING d.subscription_id, d.course_id::text, d.group_id, d.message_id::text,
                 d.session_id::text, d.attempts"#,
            &[&MAX_ATTEMPTS, &BATCH_SIZE],
        )
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| Job {
            subscription: row.get(0),
            course_id: row.get(1),
            group_id: row.get(2),
            message_id: row.get(3),
            session_id: row.get(4),
            attempts: row.get(5),
        })
        .collect())
}

async fn next_delivery(db: &impl GenericClient) -> Result<Option<Duration>, tokio_postgres::Error> {
    let seconds: Option<f64> = db
        .query_one(
            r#"SELECT extract(epoch FROM min(available_at) - statement_timestamp())::float8
               FROM message_push_deliveries
               WHERE expires_at > statement_timestamp() AND available_at < expires_at
                 AND attempts < $1"#,
            &[&MAX_ATTEMPTS],
        )
        .await?
        .get(0);
    // An already-due job may still be locked by another instance. A short wait
    // avoids spinning. A longer retry keeps the service active only while work exists.
    Ok(seconds
        .map(|value| Duration::from_secs_f64(value.clamp(0.25, MAX_ACTIVE_WAIT.as_secs_f64()))))
}

async fn authorized_device(
    db: &impl GenericClient,
    job: &Job,
) -> Result<Option<Device>, tokio_postgres::Error> {
    let query = format!(
        r#"SELECT p.endpoint, p.p256dh, p.auth, p.locale, {CURRENT_SENDER_NAME},
                  course_messages.body, m.kind, course_messages.poll IS NOT NULL AS has_poll
           FROM message_push_deliveries d
           JOIN message_push_subscriptions p ON p.id = d.subscription_id AND p.session_id = d.session_id
           JOIN neon_auth.session s ON s.id = d.session_id
           JOIN public.course_messages ON course_messages.id = d.message_id
             AND course_messages.course_id = d.course_id AND course_messages.group_id = d.group_id
           LEFT JOIN public.course_message_media m ON m.message_id = course_messages.id
           WHERE d.subscription_id = $1 AND d.course_id = $2::text::uuid AND d.group_id = $3
             AND d.message_id = $4::text::uuid AND d.attempts = $5
             AND d.expires_at > statement_timestamp() AND s."expiresAt" > statement_timestamp()
             AND EXISTS (SELECT 1 FROM wartaq_message_rooms(s."userId"::text, d.course_id, d.group_id))"#
    );
    Ok(db
        .query_opt(
            &query,
            &[
                &job.subscription,
                &job.course_id,
                &job.group_id,
                &job.message_id,
                &job.attempts,
            ],
        )
        .await?
        .map(|row| Device {
            subscription: Subscription {
                endpoint: row.get(0),
                keys: Keys {
                    p256dh: row.get(1),
                    auth: row.get(2),
                },
            },
            locale: row.get(3),
            preview: MessagePreview {
                sender_name: row.get("sender_name"),
                body: row.get("body"),
                attachment_kind: row.get("kind"),
                has_poll: row.get("has_poll"),
            },
        }))
}

async fn finish(pool: &Pool, job: &Job, push: &Push) -> QueueResult<()> {
    let device = {
        let client = pool.get().await?;
        authorized_device(&**client, job).await?
    };
    let result = match &device {
        Some(device) => push.deliver(job, device).await,
        None => Delivery::Complete,
    };
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    settle(&*tx, job, device.as_ref(), result).await?;
    tx.commit().await?;
    Ok(())
}

async fn settle(
    db: &impl GenericClient,
    job: &Job,
    device: Option<&Device>,
    result: Delivery,
) -> Result<(), tokio_postgres::Error> {
    if let (Delivery::Unsubscribe, Some(device)) = (&result, device) {
        db.execute(
            r#"DELETE FROM message_push_subscriptions
               WHERE id = $1 AND session_id = $2::text::uuid AND p256dh = $3 AND auth = $4"#,
            &[
                &job.subscription,
                &job.session_id,
                &device.subscription.keys.p256dh,
                &device.subscription.keys.auth,
            ],
        )
        .await?;
    }
    if let Delivery::Retry(delay) = result
        && job.attempts < MAX_ATTEMPTS
    {
        let backoff = 20 * (1_i32 << (job.attempts - 1));
        let seconds = delay
            .map_or(backoff, |value| value.as_secs().min(900) as i32)
            .max(backoff);
        db.execute(
            r#"UPDATE message_push_deliveries
               SET available_at = statement_timestamp() + make_interval(secs => $6::integer::double precision)
               WHERE subscription_id = $1 AND course_id = $2::text::uuid AND group_id = $3
                 AND message_id = $4::text::uuid AND attempts = $5"#,
            &[&job.subscription, &job.course_id, &job.group_id, &job.message_id, &job.attempts, &seconds],
        )
        .await?;
    } else {
        db.execute(
            r#"DELETE FROM message_push_deliveries
               WHERE subscription_id = $1 AND course_id = $2::text::uuid AND group_id = $3
                 AND message_id = $4::text::uuid AND attempts = $5"#,
            &[
                &job.subscription,
                &job.course_id,
                &job.group_id,
                &job.message_id,
                &job.attempts,
            ],
        )
        .await?;
    }
    Ok(())
}

async fn cleanup(pool: &Pool) -> QueueResult<()> {
    let client = pool.get().await?;
    client
        .execute(
            r#"DELETE FROM message_push_deliveries
               WHERE expires_at <= statement_timestamp()
                 OR (attempts >= $1 AND available_at <= statement_timestamp())"#,
            &[&MAX_ATTEMPTS],
        )
        .await?;
    client
        .execute(
            r#"DELETE FROM message_push_subscriptions d USING neon_auth.session s
               WHERE d.session_id = s.id AND s."expiresAt" <= statement_timestamp()"#,
            &[],
        )
        .await?;
    Ok(())
}

async fn deliver_batch(pool: &Pool, push: &Push) -> QueueResult<Batch> {
    let client = pool.get().await?;
    let jobs = claim(&**client).await?;
    if jobs.is_empty() {
        return match push.wake {
            Some(_) => Ok(Batch::Idle(next_delivery(&**client).await?)),
            None => Ok(Batch::Idle(None)),
        };
    }
    drop(client);
    stream::iter(jobs)
        .for_each_concurrent(DELIVERY_CONCURRENCY, |job| async move {
            if finish(pool, &job, push).await.is_err() {
                eprintln!("Web Push delivery record could not be updated");
            }
        })
        .await;
    Ok(Batch::More)
}

pub(crate) async fn run(pool: Pool, push: Push) {
    let (_stop, shutdown) = tokio::sync::watch::channel(false);
    let pool = &pool;
    let push = &push;
    let mode = push
        .wake
        .as_deref()
        .map_or(WorkerMode::Room, WorkerMode::Serverless);
    run_worker(mode, shutdown, |sweep| async move {
        if sweep && cleanup(pool).await.is_err() {
            eprintln!("Web Push queue cleanup failed");
        }
        deliver_batch(pool, push)
            .await
            .unwrap_or(Batch::Unavailable)
    })
    .await;
}

#[cfg(test)]
mod tests;
