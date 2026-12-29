use super::*;
use sanad_core::messaging::whatsapp::{Submission, submission};

pub(super) async fn run(pool: Pool, cfg: Config) {
    let Ok(http) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
    else {
        return;
    };
    let mut tick = tokio::time::interval(Duration::from_secs(5));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_cleanup = None;
    loop {
        tick.tick().await;
        if last_cleanup.is_none_or(|t:Instant|t.elapsed()>Duration::from_secs(3600))
 && let Ok(db)=pool.get().await
 && db.batch_execute("DELETE FROM wa_managed WHERE created_at<now()-interval '30 days'; DELETE FROM wa_receipt WHERE received_at<now()-interval '30 days'; DELETE FROM wa_inbox i WHERE NOT EXISTS(SELECT 1 FROM wa_managed m WHERE i.sender=m.sender AND i.phone=m.phone)").await.is_ok(){
 last_cleanup=Some(Instant::now())
 }
        if cfg.enabled
            && dispatch(&pool, &cfg, &http, "https://graph.facebook.com")
                .await
                .is_err()
        {
            sleep(Duration::from_secs(30)).await;
        }
    }
}

pub(super) async fn dispatch(
    pool: &Pool,
    cfg: &Config,
    http: &reqwest::Client,
    base: &str,
) -> Result<(), Problem> {
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    lock_authorization(&tx).await?;
    let sender = &cfg.sender;
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('wa:sender:'||$1,0))",
        &[sender],
    )
    .await?;
    let Some(row)=tx.query_opt("SELECT id::text,phone,body,template,language,cost_micros FROM wa_managed WHERE sender=$1 AND state='queued' AND due<=now() ORDER BY due,id FOR UPDATE SKIP LOCKED LIMIT 1",&[sender]).await? else{return Ok(())};
    let id: String = row.get(0);
    let phone: String = row.get(1);
    let body: String = row.get(2);
    let template: Option<String> = row.get(3);
    let language: Option<String> = row.get(4);
    let cost: i32 = row.get(5);
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('wa:destination:'||$1,0))",
        &[&phone],
    )
    .await?;
    let ok=tx.query_opt(r#"SELECT 1 FROM wa_managed m JOIN wa_permission p ON p.revision=m.permission AND p.phone=m.phone
 JOIN wa_destinations d ON d.phone=p.phone AND d.field=p.field AND d.student=p.student
 JOIN students s ON s.id=p.student JOIN course_enrollments e ON e.student_id=s.id AND e.course_id=m.course AND e.active
 JOIN courses c ON c.id=m.course AND c.open JOIN wa_staff() a ON a.subject=m.actor
 WHERE m.id=$1::text::uuid AND (a.role='administrator' OR (a.role='teacher' AND s.teacher_id=a.teacher_id AND m.template IS NULL))
 AND 'general'=ANY(p.purposes) AND NOT EXISTS(SELECT 1 FROM wa_suppression b WHERE b.phone=m.phone)
 AND NOT EXISTS(SELECT 1 FROM wa_destinations o WHERE o.phone=m.phone AND o.student<>p.student)
 AND NOT EXISTS(SELECT 1 FROM course_enrollments e2 JOIN courses c2 ON c2.id=e2.course_id AND c2.open WHERE e2.student_id=p.student AND e2.active AND e2.course_id<>m.course)
 AND ((m.template IS NOT NULL AND 'announcement'=ANY(p.purposes)) OR (m.template IS NULL
 AND EXISTS(SELECT 1 FROM wa_inbox i WHERE i.sender=m.sender AND i.phone=m.phone AND i.owner=m.actor AND NOT i.closed)
 AND EXISTS(SELECT 1 FROM wa_managed r WHERE r.sender=m.sender AND r.phone=m.phone AND r.state='received' AND r.permission=m.permission AND r.created_at>now()-interval '24 hours')))
 AND (SELECT coalesce(sum(cost_micros),0) FROM wa_managed o WHERE o.sender=m.sender AND o.updated_at>now()-interval '24 hours' AND o.state IN ('unknown','submitted'))+m.cost_micros <= $2::bigint"#,&[&id,&cfg.cap]).await?.is_some();
    let payload = if let Some(name) = template {
        if cfg.templates.iter().any(|t| {
            t.name == name
                && Some(&t.language) == language.as_ref()
                && t.body == body
                && t.cost_micros == cost
        }) {
            Some(json!({"type":"template","template":{"name":name,"language":{"code":language}}}))
        } else {
            None
        }
    } else {
        Some(json!({"type":"text","text":{"body":body,"preview_url":false}}))
    };
    let Some(mut payload) = payload.filter(|_| ok && cfg.eligible(&phone)) else {
        tx.execute(
            "UPDATE wa_managed SET state='cancelled' WHERE id=$1::text::uuid",
            &[&id],
        )
        .await?;
        return Ok(tx.commit().await?);
    };
    // Commit uncertainty before crossing the network. A crash or timeout never auto-resends.
    tx.execute(
        "UPDATE wa_managed SET state='unknown',updated_at=now() WHERE id=$1::text::uuid",
        &[&id],
    )
    .await?;
    tx.commit().await?;
    payload["messaging_product"] = json!("whatsapp");
    payload["to"] = json!(&phone[1..]);
    let response = http
        .post(format!("{base}/v27.0/{sender}/messages"))
        .bearer_auth(&cfg.token)
        .json(&payload)
        .send()
        .await
        .map_err(|_| Problem::Unavailable)?;
    let status = response.status();
    let answer = if status.is_success() {
        response.json().await.map_err(|_| Problem::Unavailable)?
    } else {
        Value::Null
    };
    let provider = match submission(Some(status.as_u16()), &answer) {
        Submission::Submitted(id) => id,
        Submission::Failed => {
            client
                .execute(
                    "UPDATE wa_managed SET state='failed' WHERE id=$1::text::uuid",
                    &[&id],
                )
                .await?;
            return Err(Problem::Unavailable);
        }
        Submission::Unknown => return Err(Problem::Unavailable),
    };
    client
        .execute(
            "UPDATE wa_managed SET state='submitted',provider_id=$2 WHERE id=$1::text::uuid",
            &[&id, &provider],
        )
        .await?;
    Ok(())
}
