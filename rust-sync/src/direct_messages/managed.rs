//! Optional organization sender. No linked-device commands or personal sessions.
use super::*;
use ring::hmac;
use std::env;

mod dispatch;
#[cfg(test)]
mod tests;

#[derive(Clone, Deserialize, Serialize)]
struct Template {
    name: String,
    language: String,
    body: String,
    cost_micros: i32,
}
#[derive(Clone)]
struct Config {
    account: String,
    sender: String,
    verify: String,
    secret: String,
    token: String,
    destinations: Vec<String>,
    templates: Vec<Template>,
    cap: i64,
    enabled: bool,
}
impl Config {
    fn load() -> Option<Self> {
        let read = |name: &str| env::var(name).ok().filter(|v| !v.trim().is_empty());
        let config = Self {
            account: read("WA_BUSINESS_ID")?,
            sender: read("WA_SENDER_ID")?,
            verify: read("WA_VERIFY_TOKEN")?,
            secret: read("WA_APP_SECRET")?,
            token: read("WA_ACCESS_TOKEN")?,
            destinations: serde_json::from_str(&read("WA_ELIGIBLE_CONTACTS")?).ok()?,
            templates: serde_json::from_str(&read("WA_APPROVED_TEMPLATES")?).ok()?,
            cap: read("WA_DAILY_USD_MICROS")?.parse().ok()?,
            enabled: read("WA_DISPATCH").as_deref() == Some("approved"),
        };
        (config.cap > 0
            && config.account.bytes().all(|b| b.is_ascii_digit())
            && config.sender.bytes().all(|b| b.is_ascii_digit())
            && config
                .destinations
                .iter()
                .all(|phone| crate::auth_browser::phone(phone).as_deref() == Some(phone.as_str()))
            && config
                .templates
                .iter()
                .all(|t| t.cost_micros > 0 && !t.body.is_empty() && !t.body.contains("{{")))
        .then_some(config)
    }
    fn eligible(&self, phone: &str) -> bool {
        !phone.starts_with("+963") && self.destinations.iter().any(|d| d == phone)
    }
}

pub(super) fn routes() -> Router<App> {
    let Some(cfg) = Config::load() else {
        return Router::new();
    };
    Router::new()
        .route("/api/messages/organization", post(command))
        .route(
            "/api/messages/whatsapp/webhook",
            get(challenge).post(webhook),
        )
        .layer(Extension(Arc::new(cfg)))
}

pub(super) fn start_dispatch(pool: Pool, mut shutdown: watch::Receiver<()>) {
    if let Some(cfg) = Config::load() {
        tokio::spawn(async move {
            tokio::select! {
                _ = shutdown.changed() => {}
                _ = dispatch::run(pool, cfg) => {}
            }
        });
    }
}

pub(super) fn available() -> bool {
    Config::load().is_some()
}

async fn challenge(
    Extension(cfg): Extension<Arc<Config>>,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Result<String, Problem> {
    if q.get("hub.mode").map(String::as_str) != Some("subscribe")
        || q.get("hub.verify_token") != Some(&cfg.verify)
    {
        return Err(Problem::Forbidden);
    }
    q.get("hub.challenge")
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .cloned()
        .ok_or(Problem::Invalid)
}

fn signed(secret: &str, header: &str, bytes: &[u8]) -> bool {
    let Some(hex) = header
        .strip_prefix("sha256=")
        .filter(|s| s.len() == 64 && s.is_ascii())
    else {
        return false;
    };
    let Ok(signature) = (0..64)
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16))
        .collect::<Result<Vec<_>, _>>()
    else {
        return false;
    };
    hmac::verify(
        &hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()),
        bytes,
        &signature,
    )
    .is_ok()
}
async fn webhook(
    State(app): State<App>,
    Extension(cfg): Extension<Arc<Config>>,
    request: Request,
) -> Result<StatusCode, Problem> {
    let (parts, body) = request.into_parts();
    let signature = single_header(&parts.headers, "x-hub-signature-256")
        .and_then(|v| v.to_str().ok())
        .ok_or(Problem::Forbidden)?;
    let bytes = timeout(BODY_TIMEOUT, to_bytes(body, 1024 * 1024))
        .await
        .map_err(|_| Problem::RequestTimeout)?
        .map_err(|_| Problem::TooLarge)?;
    if !signed(&cfg.secret, signature, &bytes) {
        return Err(Problem::Forbidden);
    }
    let payload: Value = serde_json::from_slice(&bytes).map_err(|_| Problem::Invalid)?;
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    ingest(&tx, &cfg, &payload).await?;
    tx.commit().await?;
    Ok(StatusCode::OK)
}

fn items(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

fn provider_id(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|id| (1..=256).contains(&id.len()) && !id.contains('\0'))
}

async fn ingest(tx: &Transaction<'_>, cfg: &Config, payload: &Value) -> Result<(), Problem> {
    if payload["object"] != "whatsapp_business_account" {
        return Err(Problem::Invalid);
    }
    for entry in items(&payload["entry"]) {
        if entry["id"] != cfg.account {
            return Err(Problem::Forbidden);
        }
        for change in items(&entry["changes"]) {
            if change["field"] != "messages" {
                continue;
            }
            let v = &change["value"];
            if v["metadata"]["phone_number_id"] != cfg.sender {
                return Err(Problem::Forbidden);
            }
            for status in items(&v["statuses"]) {
                let Some(id) = provider_id(&status["id"]) else {
                    continue;
                };
                let Some(state) = status["status"].as_str() else {
                    continue;
                };
                if matches!(state, "read" | "delivered" | "sent" | "failed") {
                    tx.execute("INSERT INTO wa_receipt(sender,provider_id,status) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",&[&cfg.sender,&id,&state]).await?;
                }
            }
            for m in items(&v["messages"]) {
                let Some(id) = provider_id(&m["id"]) else {
                    continue;
                };
                let Some(raw) = m["from"].as_str() else {
                    continue;
                };
                let Some(phone) = crate::auth_browser::phone(&format!("+{raw}")) else {
                    continue;
                };
                let Some(time) = m["timestamp"]
                    .as_str()
                    .and_then(|s| s.parse::<i64>().ok())
                    .filter(|n| (1..4102444800).contains(n))
                else {
                    continue;
                };
                let text = m["text"]["body"]
                    .as_str()
                    .filter(|body| !body.contains('\0'))
                    .unwrap_or("");
                let added=tx.execute("INSERT INTO wa_managed(sender,provider_id,phone,body,state,created_at) VALUES($1,$2,$3,$4,'received',least(now(),to_timestamp($5::bigint::float8))) ON CONFLICT DO NOTHING",&[&cfg.sender,&id,&phone,&text,&time]).await?;
                if added == 0 {
                    continue;
                }
                if !text.is_empty() {
                    tx.execute("WITH eligible AS (SELECT p.revision,e.course_id FROM wa_permission p JOIN wa_destinations d USING(student,field,phone) JOIN course_enrollments e ON e.student_id=p.student AND e.active JOIN courses c ON c.id=e.course_id AND c.open WHERE p.phone=$1 AND 'general'=ANY(p.purposes) AND NOT EXISTS(SELECT 1 FROM wa_destinations other WHERE other.phone=p.phone AND other.student<>p.student)) UPDATE wa_managed m SET course=e.course_id,permission=e.revision FROM eligible e WHERE m.sender=$2 AND m.provider_id=$3 AND (SELECT count(*) FROM eligible)=1",&[&phone,&cfg.sender,&id]).await?;
                }
                tx.execute("INSERT INTO wa_inbox(sender,phone) VALUES($1,$2) ON CONFLICT(sender,phone) DO UPDATE SET closed=false",&[&cfg.sender,&phone]).await?;
                if matches!(
                    text.trim().to_lowercase().as_str(),
                    "stop" | "unsubscribe" | "إيقاف" | "توقف" | "الغاء" | "إلغاء"
                ) {
                    tx.query_one(
                        "SELECT pg_advisory_xact_lock(hashtextextended('wa:destination:'||$1,0))",
                        &[&phone],
                    )
                    .await?;
                    tx.execute("INSERT INTO wa_suppression(phone,actor) VALUES($1,'00000000-0000-0000-0000-000000000000') ON CONFLICT DO NOTHING",&[&phone]).await?;
                    tx.execute("DELETE FROM wa_permission WHERE phone=$1", &[&phone])
                        .await?;
                }
            }
        }
    }
    Ok(())
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Input {
    action: String,
    course: String,
    phone: String,
    body: String,
    batch: String,
    template: String,
    language: String,
    due: String,
    recipients: Vec<String>,
}

async fn command(
    State(app): State<App>,
    Extension(cfg): Extension<Arc<Config>>,
    request: Request,
) -> Result<Json<Value>, Problem> {
    let auth = browser_request(&app, &request)?;
    let bytes = timeout(BODY_TIMEOUT, to_bytes(request.into_body(), BODY_LIMIT))
        .await
        .map_err(|_| Problem::RequestTimeout)?
        .map_err(|_| Problem::TooLarge)?;
    let input: Input = serde_json::from_slice(&bytes).map_err(|_| Problem::Invalid)?;
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    lock_authorization(&tx).await?;
    let (admin, teacher) = staff(&tx, &auth).await?;
    let me = &auth.subject;
    let course = uuid(input.course.clone())?;
    let sender = &cfg.sender;
    // Only one unambiguous active student and course may be exposed to a teacher.
    let authorized=tx.query("WITH eligible AS (SELECT p.phone,p.revision,p.language,'announcement'=ANY(p.purposes) AS announce,s.name,s.teacher_id,e.course_id,count(*) OVER(PARTITION BY p.phone) AS n FROM wa_permission p JOIN wa_destinations d USING(student,field,phone) JOIN students s ON s.id=p.student JOIN course_enrollments e ON e.student_id=s.id AND e.active JOIN courses c ON c.id=e.course_id AND c.open WHERE 'general'=ANY(p.purposes) AND NOT EXISTS(SELECT 1 FROM wa_suppression b WHERE b.phone=p.phone) AND NOT EXISTS(SELECT 1 FROM wa_destinations o WHERE o.phone=p.phone AND o.student<>p.student)) SELECT phone,revision::text,name,language,announce FROM eligible WHERE n=1 AND course_id=$1::text::uuid AND ($2 OR teacher_id=$3::text::uuid)",&[&course,&admin,&teacher]).await?;
    let numbers: Vec<String> = authorized.iter().map(|r| r.get(0)).collect();
    let target = authorized
        .iter()
        .find(|r| r.get::<_, &str>(0) == input.phone);
    if (!input.phone.is_empty() || matches!(input.action.as_str(), "claim" | "close"))
        && !admin
        && target.is_none()
    {
        return Err(Problem::Forbidden);
    }
    let phone = &input.phone;
    match input.action.as_str() {
        "list" => {}
        "claim" | "close" => {
            let closed = input.action == "close";
            let changed=tx.execute("UPDATE wa_inbox SET owner=$3::text::uuid,seen_at=now(),closed=$4 WHERE sender=$1 AND phone=$2 AND ($5 OR owner IS NULL OR owner=$3::text::uuid OR NOT EXISTS(SELECT 1 FROM wa_staff() a WHERE a.subject=owner))",&[sender,phone,me,&closed,&admin]).await?;
            if changed == 0 {
                return Err(Problem::Conflict);
            }
        }
        "cancel" if admin => {
            tx.execute("UPDATE wa_managed SET state='cancelled' WHERE sender=$1 AND batch=$2::text::uuid AND state='queued'",&[sender,&uuid(input.batch)?]).await?;
        }
        "queue" if cfg.enabled => {
            let batch = uuid(input.batch.clone())?;
            if input.template.is_empty() {
                let row = target.ok_or(Problem::Forbidden)?;
                if !cfg.eligible(phone)
                    || input.body.trim().is_empty()
                    || input.body.chars().count() > 2000
                    || input.body.contains('\0')
                {
                    return Err(Problem::Invalid);
                }
                let revision: String = row.get(1);
                let saved=tx.execute("INSERT INTO wa_managed(sender,phone,course,permission,actor,batch,body,state) SELECT $1,$2,$3::text::uuid,$4::text::uuid,$5::text::uuid,$6::text::uuid,$7,'queued' FROM wa_inbox WHERE sender=$1 AND phone=$2 AND owner=$5::text::uuid AND NOT closed AND EXISTS(SELECT 1 FROM wa_managed WHERE sender=$1 AND phone=$2 AND state='received' AND course=$3::text::uuid AND permission=$4::text::uuid AND created_at>now()-interval '24 hours') ON CONFLICT DO NOTHING",&[sender,phone,&course,&revision,me,&batch,&input.body]).await?;
                if saved != 1 {
                    return Err(Problem::Conflict);
                }
            } else {
                if !admin || input.recipients.is_empty() || input.recipients.len() > 100 {
                    return Err(Problem::Forbidden);
                }
                if !input.due.is_empty()&&(!ledger::iso_datetime(&input.due)||!tx.query_one("SELECT $1::text::timestamptz BETWEEN now() AND now()+interval '29 days'",&[&input.due]).await?.get::<_,bool>(0)){return Err(Problem::Invalid)}
                let template = cfg
                    .templates
                    .iter()
                    .find(|t| {
                        t.name == input.template
                            && t.language == input.language
                            && t.body == input.body
                    })
                    .ok_or(Problem::Conflict)?;
                let mut seen = std::collections::HashSet::new();
                for id in &input.recipients {
                    let r = authorized
                        .iter()
                        .find(|r| r.get::<_, &str>(1) == id)
                        .ok_or(Problem::Conflict)?;
                    let number = r.get::<_, &str>(0);
                    if !cfg.eligible(number)
                        || !seen.insert(number)
                        || !template.language.starts_with(r.get::<_, &str>(3))
                    {
                        return Err(Problem::Forbidden);
                    }
                    let saved=tx.execute("INSERT INTO wa_managed(sender,phone,course,permission,actor,batch,body,template,language,cost_micros,due,state) SELECT $1,$2,$3::text::uuid,$4::text::uuid,$5::text::uuid,$6::text::uuid,$7,$8,$9,$10,coalesce(nullif($11,'')::timestamptz,now()),'queued' FROM wa_permission WHERE revision=$4::text::uuid AND 'announcement'=ANY(purposes) ON CONFLICT DO NOTHING",&[sender,&number,&course,id,me,&batch,&template.body,&template.name,&template.language,&template.cost_micros,&input.due]).await?;
                    if saved != 1 {
                        return Err(Problem::Conflict);
                    }
                }
            }
        }
        _ => return Err(Problem::Forbidden),
    }
    let contacts=authorized.iter().filter(|r|cfg.eligible(r.get(0))).map(|r|json!({"phone":r.get::<_,&str>(0),"revision":r.get::<_,&str>(1),"name":r.get::<_,&str>(2),"language":r.get::<_,&str>(3),"announce":r.get::<_,bool>(4)})).collect::<Vec<_>>();
    let rows=tx.query(r#"SELECT jsonb_build_object('id',m.id,'phone',m.phone,'body',m.body,'state',coalesce(
 (SELECT status FROM wa_receipt r WHERE r.sender=m.sender AND r.provider_id=m.provider_id ORDER BY array_position(ARRAY['read','delivered','failed','sent'],status) LIMIT 1),m.state),
 'at',m.created_at,'due',m.due,'batch',m.batch,'mine',coalesce(i.owner=$3::text::uuid,false),'unread',i.seen_at IS NULL OR i.seen_at<m.created_at,
 'closed',coalesce(i.closed,false)) FROM wa_managed m LEFT JOIN wa_inbox i USING(sender,phone)
 WHERE m.sender=$1 AND ($2 OR (m.phone=ANY($4) AND m.course=$5::text::uuid AND EXISTS(SELECT 1 FROM wa_permission p WHERE p.revision=m.permission AND p.phone=m.phone))) ORDER BY m.created_at DESC LIMIT 300"#,&[sender,&admin,me,&numbers,&course]).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"messages":rows.iter().map(|r|r.get::<_,Value>(0)).collect::<Vec<_>>(),"contacts":contacts,"templates":cfg.templates,"enabled":cfg.enabled,"sender":sender,"cap":cfg.cap}),
    ))
}
