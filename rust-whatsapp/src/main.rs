use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::time::{sleep, timeout};
use tokio_postgres::{Client as Db, NoTls};
use whatsapp_rust::{
    Jid,
    client::Client,
    features::{GroupMetadataResult, PresencePolicy},
    prelude::*,
};

struct DropRetries;
impl whatsapp_rust::RetryAdmission for DropRetries {
    fn decide(&self, _: &whatsapp_rust::RetryContext<'_>) -> whatsapp_rust::RetryDecision {
        whatsapp_rust::RetryDecision::Drop
    }
}

struct Job {
    generation: i32,
    command: String,
    linked: Option<String>,
    snapshot: Option<Value>,
}

async fn permit(db: &Db, job: &Job) -> Result<()> {
    loop {
        let row=db.query_opt("SELECT next_read<=now() FROM whatsapp_bridge WHERE generation=$1 AND command=$2 AND requested_at>now()-interval '5 minutes'", &[&job.generation,&job.command]).await?.context("Cancelled")?;
        if row.get::<_, bool>(0) {
            ensure!(db.execute("UPDATE whatsapp_bridge SET next_read=now()+interval '60 seconds' WHERE generation=$1 AND command=$2 AND next_read<=now()", &[&job.generation,&job.command]).await?==1,"Cancelled");
            return Ok(());
        }
        sleep(Duration::from_secs(2)).await
    }
}

fn project(phones: Vec<Option<String>>, size: Option<u32>) -> Value {
    let visible: std::collections::BTreeSet<_> = phones.iter().flatten().collect();
    let total = phones.len().max(size.unwrap_or_default() as usize);
    json!({"phones":visible,"hidden":total-visible.len()})
}

async fn read(db: &Db, job: &Job, client: &Client, name: &str) -> Result<Value> {
    permit(db, job).await?;
    if let Some(target) = job.command.strip_prefix("invite:") {
        let mut snapshot = job.snapshot.clone().context("No membership")?;
        let group = snapshot["groups"]
            .as_array_mut()
            .context("Invalid cache")?
            .iter_mut()
            .find(|g| g["id"] == target)
            .context("Not linked")?;
        let link = client
            .groups()
            .get_invite_link(target.parse::<Jid>()?, false)
            .await?;
        let code = link
            .strip_prefix("https://chat.whatsapp.com/")
            .context("Invalid invite")?;
        ensure!(
            (10..=64).contains(&code.len())
                && code
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
            "Invalid code"
        );
        group["code"] = json!(code);
        return Ok(snapshot);
    }
    ensure!(job.command == "sync", "Invalid operation");
    let parent = if let Some(id) = &job.linked {
        id.parse::<Jid>()?
    } else {
        let mut matches = client
            .community()
            .list_participating()
            .await?
            .into_iter()
            .filter(|g| g.subject.as_deref() == Some(name));
        let id = matches.next().context("Community unavailable")?.id;
        ensure!(matches.next().is_none(), "Ambiguous");
        permit(db, job).await?;
        id
    };
    let children = client.community().get_subgroups(&parent).await?;
    let mut ids = vec![parent.clone()];
    for child in children {
        if !ids.contains(&child.id) {
            ids.push(child.id)
        }
    }
    ensure!(ids.len() <= 100, "Too many groups");
    permit(db, job).await?;
    let mut groups = Vec::new();
    for result in client.groups().fetch_metadata_batch(&ids).await? {
        if let GroupMetadataResult::Found(g) = result {
            if !ids.contains(&g.id)
                || (g.id != parent && g.parent_group_jid.as_ref() != Some(&parent))
            {
                continue;
            }
            let mut entry = project(
                g.participants
                    .into_iter()
                    .map(|p| {
                        let phone = p.phone_number.unwrap_or(p.jid);
                        (phone.is_pn()
                            && phone.user.bytes().all(|b| b.is_ascii_digit())
                            && (7..=15).contains(&phone.user.len()))
                        .then(|| format!("+{}", phone.user))
                    })
                    .collect(),
                g.participant_count,
            );
            entry["id"] = json!(g.id.to_string());
            entry["name"] = json!(g.subject.unwrap_or_else(|| "Announcements".into()));
            groups.push(entry)
        }
    }
    let index = groups
        .iter()
        .position(|g| g["id"] == parent.to_string())
        .context("Missing parent")?;
    groups.swap(0, index);
    Ok(json!({"groups":groups,"unavailable":ids.len()-groups.len()}))
}

fn png(code: &str) -> Result<String> {
    let image = qrcode::QrCode::new(code)?
        .render::<image::Luma<u8>>()
        .build();
    let mut out = std::io::Cursor::new(Vec::new());
    image.write_to(&mut out, image::ImageFormat::Png)?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(out.into_inner())
    ))
}

async fn execute(db: Arc<Db>, job: &Job, name: &str) -> Result<Option<Value>> {
    let generation = job.generation;
    let qr_pairing = job.command == "pair";
    let pairing = qr_pairing || job.command == "pair-code";
    let path = format!("/data/wa/{generation}/device.sqlite");
    ensure!(pairing || Path::new(&path).exists(), "No session");
    std::fs::create_dir_all(format!("/data/wa/{generation}"))?;
    let qrdb = db.clone();
    let bot = Bot::builder()
        .with_backend(SqliteStore::open(&path).await?)
        .skip_history_sync()
        .with_retry_admission(DropRetries)
        .with_presence_policy(PresencePolicy::Manual)
        .on_qr_code(move |code, _| {
            let db = qrdb.clone();
            async move {
                if qr_pairing && let Ok(qr) = png(&code) {
                    let sql =
                        "UPDATE whatsapp_bridge SET qr=$1 WHERE generation=$2 AND command='pair'";
                    let _ = db.execute(sql, &[&qr, &generation]).await;
                }
            }
        });
    let rejected = Arc::new(tokio::sync::Notify::new());
    let bot = if job.command == "pair-code" {
        // Consume once, even if the worker restarts before pairing completes.
        let phone_number: String = db
            .query_one(
                "WITH pending AS (SELECT pairing_phone FROM whatsapp_bridge
             WHERE generation=$1 AND command='pair-code' AND pairing_phone IS NOT NULL FOR UPDATE)
             UPDATE whatsapp_bridge AS w SET pairing_phone=NULL FROM pending
             WHERE w.generation=$1 RETURNING pending.pairing_phone",
                &[&generation],
            )
            .await?
            .get(0);
        let code_db = db.clone();
        let throttle_db = db.clone();
        let failure = rejected.clone();
        let refresh = rejected.clone();
        bot.with_pair_code(whatsapp_rust::pair_code::PairCodeOptions {
            phone_number,
            ..Default::default()
        })
        .on_pair_code(move |code, ttl| {
            let db = code_db.clone();
            async move {
                let seconds = ttl.as_secs().min(115) as i32;
                let _ = db
                    .execute(
                        "UPDATE whatsapp_bridge SET pairing_code=$1,
                      pairing_until=now()+make_interval(secs=>$2::int)
                      WHERE generation=$3 AND command='pair-code'",
                        &[&code, &seconds, &generation],
                    )
                    .await;
            }
        })
        .on_pair_code_error(move |error, _| {
            let db = throttle_db.clone();
            let failure = failure.clone();
            async move {
                if let Some(delay)=error.backoff {
                    let seconds=delay.as_secs().min(i32::MAX as u64) as i32;
                    let _=db.execute("UPDATE whatsapp_bridge SET next_read=greatest(next_read,now()+make_interval(secs=>$1::int)) WHERE singleton",&[&seconds]).await;
                }
                failure.notify_one();
            }
        })
        .on_pair_code_refresh(move |_, _| {
            refresh.notify_one();
            async {}
        })
    } else {
        bot
    }
    .build()
    .await?;
    let client = bot.client();
    if !pairing {
        client.set_auto_reconnect(false)
    }
    let handle = bot.spawn();
    let result = timeout(Duration::from_secs(250), async {
        tokio::select! {
            result=client.wait_for_session_ready(Duration::from_secs(if pairing { 115 } else { 35 }))=>result?,
            _=rejected.notified()=>anyhow::bail!("Pairing unavailable"),
        }
        client.set_auto_reconnect(false);
        if pairing {
            Ok(None)
        } else {
            read(&db, job, &client, name).await.map(Some)
        }
    })
    .await;
    handle.shutdown().await.into_result()?;
    result?
}

async fn run() -> Result<()> {
    let name = std::env::var("COMMUNITY_NAME")?;
    ensure!(!name.trim().is_empty(), "Missing name");
    let (db, connection) = tokio_postgres::connect(&std::env::var("DATABASE_URL")?, NoTls).await?;
    tokio::spawn(async move {
        let _ = connection.await;
        std::process::exit(1)
    });
    let db = Arc::new(db);
    db.query_one("SELECT pg_advisory_lock(83050182)", &[])
        .await?;
    let root = Path::new("/data/wa");
    std::fs::create_dir_all(root)?;
    let mut previous = None;
    loop {
        let row=db.query_one("SELECT generation,command,linked_id,CASE WHEN command LIKE 'invite:%' THEN snapshot END,requested_at>now()-interval '5 minutes' AND next_read<=now() FROM whatsapp_bridge WHERE singleton",&[]).await?;
        let generation: i32 = row.get(0);
        if previous != Some(generation) {
            for item in std::fs::read_dir(root)? {
                let item = item?;
                if item
                    .file_name()
                    .to_string_lossy()
                    .parse::<i32>()
                    .is_ok_and(|n| n != generation)
                    && item.file_type()?.is_dir()
                {
                    std::fs::remove_dir_all(item.path())?
                }
            }
            previous = Some(generation);
        }
        if let Some(command) = row.get::<_, Option<String>>(1)
            && row.get::<_, bool>(4)
        {
            let job = Job {
                generation,
                command,
                linked: row.get(2),
                snapshot: row.get(3),
            };
            // Reserve before connecting, so a failed handshake can't trigger a retry loop.
            if db.execute("UPDATE whatsapp_bridge SET next_read=now()+CASE WHEN command='pair-code' THEN interval '60 seconds' ELSE interval '15 seconds' END WHERE generation=$1 AND command=$2 AND next_read<=now()",&[&generation,&job.command]).await?!=1 {continue}
            match execute(db.clone(), &job, &name).await {
                Ok(snapshot) => {
                    let id = snapshot
                        .as_ref()
                        .and_then(|s| s["groups"][0]["id"].as_str());
                    db.execute("UPDATE whatsapp_bridge SET command=NULL,phase='ready',qr=NULL,pairing_phone=NULL,pairing_code=NULL,pairing_until=NULL,snapshot=$1,linked_id=coalesce(linked_id,$2),refreshed_at=CASE WHEN command='sync' THEN now() ELSE refreshed_at END,next_read=now()+interval '60 seconds' WHERE generation=$3 AND command=$4",&[&snapshot,&id,&generation,&job.command]).await?;
                }
                Err(_) => {
                    db.execute("UPDATE whatsapp_bridge SET command=NULL,qr=NULL,pairing_phone=NULL,pairing_code=NULL,pairing_until=NULL,phase='error',next_read=greatest(next_read,now()+interval '3 minutes') WHERE generation=$1 AND command=$2",&[&generation,&job.command]).await?;
                }
            }
        }
        sleep(Duration::from_secs(4)).await;
    }
}

#[tokio::main]
async fn main() {
    std::panic::set_hook(Box::new(|_| eprintln!("WhatsApp worker stopped")));
    if run().await.is_err() {
        eprintln!("Worker unavailable");
        std::process::exit(1)
    }
}

#[test]
fn limited_visibility_does_not_invent_contacts() {
    let result = project(vec![Some("+12345678901".into()), None], Some(4));
    assert_eq!(result, json!({"phones":["+12345678901"],"hidden":3}));
}

#[test]
fn pairing_qr_is_a_png_data_url() {
    let url = png("synthetic pairing payload").unwrap();
    let payload = url.strip_prefix("data:image/png;base64,").unwrap();
    let bytes = STANDARD.decode(payload).unwrap();
    assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
}

#[tokio::test]
async fn global_slot_rejects_repeated_and_stale_jobs() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let (db, connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    tokio::spawn(connection);
    db.batch_execute("CREATE TEMP TABLE whatsapp_bridge (LIKE public.whatsapp_bridge INCLUDING ALL); INSERT INTO whatsapp_bridge(command,requested_at) VALUES('sync',now())").await.unwrap();
    let job = Job {
        generation: 0,
        command: "sync".into(),
        linked: None,
        snapshot: None,
    };
    permit(&db, &job).await.unwrap();
    assert!(
        timeout(Duration::from_millis(100), permit(&db, &job))
            .await
            .is_err()
    );
    db.execute("UPDATE whatsapp_bridge SET generation=1", &[])
        .await
        .unwrap();
    assert!(permit(&db, &job).await.is_err());
}
