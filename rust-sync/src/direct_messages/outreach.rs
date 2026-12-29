use super::*;
#[cfg(test)]
mod tests;
use ring::digest::{SHA256, digest};
use sanad_core::messaging::outreach::canonical_phone;

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct Command {
    action: String,
    course: String,
    student: String,
    day: String,
    topic: String,
    field: String,
    phone: String,
    revision: String,
    previous: String,
    id: String,
    purposes: Vec<String>,
    language: String,
    source: String,
    group: String,
    generation: i32,
}

pub(super) async fn handle(
    State(app): State<App>,
    request: Request,
) -> Result<Json<Value>, Problem> {
    let auth = browser_request(&app, &request)?;
    let bytes = timeout(BODY_TIMEOUT, to_bytes(request.into_body(), BODY_LIMIT))
        .await
        .map_err(|_| Problem::RequestTimeout)?
        .map_err(|_| Problem::TooLarge)?;
    let mut cmd: Command = serde_json::from_slice(&bytes).map_err(|_| Problem::Invalid)?;
    if !cmd.day.is_empty() && !ledger::date(&cmd.day) {
        return Err(Problem::Invalid);
    }
    let mut client = app.pool.get().await?;
    let listing = cmd.action == "list";
    let tx = if listing {
        client
            .build_transaction()
            .isolation_level(IsolationLevel::RepeatableRead)
            .read_only(true)
            .start()
            .await?
    } else {
        client.transaction().await?
    };
    if !listing {
        lock_authorization(&tx).await?;
    }
    let (admin, teacher) = staff(&tx, &auth).await?;
    if !listing {
        cmd.id = uuid(cmd.id)?;
        cmd.student = uuid(cmd.student)?;
        let mut keys = vec![format!("wa:op:{}", cmd.id)];
        if matches!(cmd.action.as_str(), "verify" | "stop" | "handoff" | "wrong") {
            if !canonical_phone(&cmd.phone) {
                return Err(Problem::Invalid);
            }
            keys.push(format!("wa:destination:{}", cmd.phone));
        }
        keys.push(format!("wa:student:{}", cmd.student));
        for key in keys {
            tx.query_one(
                "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
                &[&key],
            )
            .await?;
        }
    }
    let courses:Value=tx.query_one("SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY name,id),'[]') FROM courses WHERE open",&[]).await?.get(0);
    let course = if cmd.course.is_empty() && cmd.action == "list" {
        courses[0]["id"].as_str().unwrap_or("")
    } else {
        &cmd.course
    };
    if !course.is_empty()
        && !courses
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == course)
    {
        return Err(Problem::Forbidden);
    }
    let scope = Scope {
        subject: &auth.subject,
        course,
        admin,
        teacher: &teacher,
    };
    let result = if listing {
        let mut data = scope.list(&tx, &cmd.day).await?;
        data["courses"] = courses;
        data["managed"] = json!(super::managed::available());
        data
    } else {
        scope
            .apply(&tx, &cmd, digest(&SHA256, &bytes).as_ref())
            .await?
    };
    tx.commit().await?;
    Ok(Json(result))
}

struct Scope<'a> {
    subject: &'a str,
    course: &'a str,
    admin: bool,
    teacher: &'a str,
}

impl Scope<'_> {
    async fn list(&self, tx: &Transaction<'_>, day: &str) -> Result<Value, Problem> {
        if self.course.is_empty() {
            return Ok(json!({"course":"","people":[],"activity":[],"absent":[]}));
        }
        let people: Value = tx
            .query_one(
                r#"
 WITH destinations AS MATERIALIZED (SELECT * FROM wa_destinations),
 shared AS (SELECT phone FROM destinations GROUP BY phone HAVING count(DISTINCT student)>1),
 contacts AS (SELECT d.student,jsonb_agg(jsonb_build_object(
 'field',d.field,'phone',d.phone,'shared',h.phone IS NOT NULL,'blocked',b.phone IS NOT NULL,
 'revision',coalesce(p.revision::text,''),'purposes',coalesce(p.purposes,'{}'),
 'language',coalesce(p.language,'')) ORDER BY d.field) AS items
 FROM destinations d LEFT JOIN wa_permission p USING(student,field,phone)
 LEFT JOIN wa_suppression b USING(phone) LEFT JOIN shared h USING(phone) GROUP BY d.student)
 SELECT coalesce(jsonb_agg(jsonb_build_object('studentId',s.id,'name',s.name,
 'roster',e.level,'groupId',e.teacher_id,'groupName',coalesce(g.name,''),
 'contacts',coalesce(c.items,'[]')) ORDER BY s.name,s.id),'[]')
 FROM students s JOIN course_enrollments e ON s.id=e.student_id
 LEFT JOIN contacts c ON c.student=s.id LEFT JOIN teachers g ON g.id=e.teacher_id
 WHERE e.course_id=$1::text::uuid AND e.active
 AND ($2 OR s.teacher_id=$3::text::uuid)"#,
                &[&self.course, &self.admin, &self.teacher],
            )
            .await?
            .get(0);
        let history:Value=tx.query_one(r#"
 SELECT coalesce(jsonb_agg(jsonb_build_object('student',a.student,'id',a.id,'topic',a.topic,
 'field',a.field,'action',a.action,'at',a.at,'due',a.due,'mine',a.actor=$4::text::uuid,
 'owner',coalesce(t.name,'')) ORDER BY a.seq DESC),'[]')
 FROM wa_activity a JOIN students s ON s.id=a.student JOIN course_enrollments e ON e.course_id=a.course AND e.student_id=s.id
 LEFT JOIN wa_staff() t ON t.subject=a.actor
 WHERE a.course=$1::text::uuid AND e.active
 AND ($2 OR s.teacher_id=$3::text::uuid)
 AND (a.at>now()-interval '90 days' OR NOT EXISTS(SELECT 1 FROM wa_activity n WHERE n.course=a.course AND n.student=a.student AND n.topic=a.topic AND n.seq>a.seq))"#,
 &[&self.course,&self.admin,&self.teacher,&self.subject]).await?.get(0);
        let absent = self.absent_students(tx, day, None).await?;
        Ok(json!({"course":self.course,"people":people,"activity":history,"absent":absent}))
    }

    async fn apply(
        &self,
        tx: &Transaction<'_>,
        c: &Command,
        hash: &[u8],
    ) -> Result<Value, Problem> {
        let id = uuid(c.id.clone())?;
        let student = uuid(c.student.clone())?;
        let course = self.course;
        if course.is_empty() {
            return Err(Problem::Invalid);
        }
        if c.action == "handoff" && ledger::date(&c.topic) {
            // Order the check against attendance writes and reversals before taking roster locks.
            tx.query_one(
                "SELECT pg_advisory_xact_lock(hashtextextended('attendance-ledger', 0))",
                &[],
            )
            .await?;
        }
        let row=tx.query_opt("SELECT e.id::text FROM students s JOIN course_enrollments e ON s.id=e.student_id JOIN courses k ON k.id=e.course_id WHERE s.id=$1::text::uuid AND e.course_id=$2::text::uuid AND e.active AND k.open AND ($3 OR s.teacher_id=$4::text::uuid) FOR SHARE OF s,e,k",&[&student,&course,&self.admin,&self.teacher]).await?.ok_or(Problem::Forbidden)?;
        let enrollment: String = row.get(0);
        if let Some(old) = tx
            .query_opt(
                "SELECT actor=$2::text::uuid,fingerprint FROM wa_activity WHERE id=$1::text::uuid",
                &[&id, &self.subject],
            )
            .await?
        {
            if !old.get::<_, bool>(0) || old.get::<_, Vec<u8>>(1) != hash {
                return Err(Problem::Conflict);
            }
            return Ok(json!({"replayed":true}));
        }
        let topic = &c.topic;
        let purpose = if ledger::date(topic) {
            "absence"
        } else {
            topic.as_str()
        };
        let action = c.action.as_str();
        if (!self.admin && matches!(purpose, "invite" | "announcement"))
            || !matches!(
                c.field.as_str(),
                "" | "mother" | "father" | "primary" | "other" | "personal"
            )
        {
            return Err(Problem::Forbidden);
        }
        if topic == "absence"
            || !matches!(
                purpose,
                "absence" | "general" | "announcement" | "invite" | "permission"
            )
        {
            return Err(Problem::Invalid);
        }
        let last=tx.query_opt("SELECT id::text,action,actor::text,field FROM wa_activity WHERE course=$1::text::uuid AND student=$2::text::uuid AND topic=$3 ORDER BY seq DESC LIMIT 1",&[&course,&student,&topic]).await?;
        let state = last.as_ref().map_or("", |r| r.get::<_, &str>(1));
        let mine = last
            .as_ref()
            .is_some_and(|r| r.get::<_, &str>(2) == self.subject);
        let pending = state == "handoff";
        let mut link = None;
        if purpose != "permission"
            && last.as_ref().map_or("", |r| r.get::<_, &str>(0)) != c.previous
        {
            return Err(Problem::Conflict);
        }
        let key: [&(dyn tokio_postgres::types::ToSql + Sync); 3] = [&student, &c.field, &c.phone];
        if matches!(action, "verify" | "stop" | "handoff" | "wrong") {
            let dest=tx.query_opt("SELECT coalesce(p.revision::text,''),coalesce(p.purposes,'{}'),b.phone IS NOT NULL FROM wa_destinations d LEFT JOIN wa_permission p USING(student,field,phone) LEFT JOIN wa_suppression b USING(phone) WHERE d.student=$1::text::uuid AND d.field=$2 AND d.phone=$3",&key).await?.ok_or(Problem::Conflict)?;
            if action != "stop" && dest.get::<_, &str>(0) != c.revision {
                return Err(Problem::Conflict);
            }
            match action {
                "verify" if self.admin && purpose == "permission" => {
                    if !matches!(c.source.as_str(), "phone" | "inPerson" | "written")
                        || !matches!(c.language.as_str(), "ar" | "en")
                        || c.purposes.is_empty()
                        || !c.purposes.iter().all(|s| {
                            matches!(
                                s.as_str(),
                                "absence" | "general" | "announcement" | "invite"
                            )
                        })
                    {
                        return Err(Problem::Invalid);
                    }
                    if dest.get::<_, bool>(2) && c.previous != "renew" {
                        return Err(Problem::Conflict);
                    }
                    tx.execute("DELETE FROM wa_suppression WHERE phone=$1", &[&c.phone])
                        .await?;
                    tx.execute("INSERT INTO wa_permission(student,field,phone,purposes,language,source,verifier) VALUES($1::text::uuid,$2,$3,$4,$5,$6,$7::text::uuid) ON CONFLICT(student,field) DO UPDATE SET phone=$3,purposes=$4,language=$5,source=$6,verifier=$7::text::uuid,verified_at=now(),revision=gen_random_uuid()",&[&student,&c.field,&c.phone,&c.purposes,&c.language,&c.source,&self.subject]).await?;
                }
                "stop" | "wrong" if purpose == "permission" => {
                    tx.execute("INSERT INTO wa_suppression(phone,actor) VALUES($1,$2::text::uuid) ON CONFLICT DO NOTHING",&[&c.phone,&self.subject]).await?;
                    tx.execute("DELETE FROM wa_permission WHERE phone=$1", &[&c.phone])
                        .await?;
                }
                "handoff" if !pending && purpose != "permission" => {
                    if dest.get::<_, bool>(2)
                        || !dest.get::<_, Vec<String>>(1).iter().any(|p| p == purpose)
                    {
                        return Err(Problem::Forbidden);
                    }
                    if matches!(state, "claim" | "later" | "waiting") && !mine {
                        return Err(Problem::Conflict);
                    }
                    if purpose == "absence"
                        && self
                            .absent_students(tx, topic, Some(&enrollment))
                            .await?
                            .is_empty()
                    {
                        return Err(Problem::Conflict);
                    }
                    if purpose == "invite" {
                        if !self.admin {
                            return Err(Problem::Forbidden);
                        }
                        let invite=tx.query_opt(r#"SELECT g->>'code' FROM whatsapp_bridge w CROSS JOIN LATERAL jsonb_array_elements(w.snapshot->'groups') g
 JOIN course_enrollments e ON e.id=$1::text::uuid
 WHERE w.course_id=e.course_id AND w.generation=$2 AND w.phase='ready' AND w.refreshed_at>now()-interval '12 hours'
 AND g->>'id'=$3 AND (g->>'hidden')::int=0 AND g->>'code' IS NOT NULL
 AND (w.mapping->>$3='all' OR w.mapping->>$3=e.teacher_id::text
      OR (NOT (w.mapping ? $3) AND g=w.snapshot->'groups'->0))
 AND NOT EXISTS(SELECT 1 FROM wa_destinations d WHERE d.student=e.student_id AND (g->'phones') ? d.phone) FOR SHARE OF w"#,&[&enrollment,&c.generation,&c.group]).await?.ok_or(Problem::Conflict)?;
                        link = Some(format!(
                            "https://chat.whatsapp.com/{}",
                            invite.get::<_, String>(0)
                        ));
                    }
                }
                _ => return Err(Problem::Forbidden),
            }
        } else {
            let allowed = match action {
                "sent" | "cancel" => {
                    pending
                        && mine
                        && last
                            .as_ref()
                            .is_some_and(|r| r.get::<_, &str>(3) == c.field)
                }
                "claim" => {
                    !pending
                        && (self.admin || mine || !matches!(state, "claim" | "later" | "waiting"))
                }
                "later" => mine,
                "reply" | "waiting" | "close" | "review" => {
                    !pending
                        && (self.admin || mine || !matches!(state, "claim" | "later" | "waiting"))
                }
                _ => false,
            };
            if !allowed || purpose == "permission" {
                return Err(Problem::Conflict);
            }
        }
        tx.execute("INSERT INTO wa_activity(id,course,student,topic,action,actor,field,due,fingerprint) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,$5,$6::text::uuid,$7,CASE WHEN $5='later' THEN (now() AT TIME ZONE 'Asia/Damascus')::date+1 END,$8)",&[&id,&course,&student,&topic,&action,&self.subject,&c.field,&hash]).await?;
        Ok(json!({"link":link}))
    }

    async fn absent_students(
        &self,
        tx: &Transaction<'_>,
        day: &str,
        enrollment: Option<&str>,
    ) -> Result<Vec<String>, Problem> {
        if day.is_empty() {
            return Ok(Vec::new());
        }
        // The date and status keys are shared by both packed and legacy events.
        // A surviving clear wins by sequence, so filter for absent only after picking the latest mark.
        let row = tx
            .query_one(
                r#"SELECT ARRAY(
                    SELECT latest.student_id::text
                    FROM (
                      SELECT DISTINCT ON (ce.id) s.id AS student_id, e.payload->>'status' AS status
                      FROM course_enrollments ce JOIN students s ON s.id=ce.student_id
                      JOIN events e ON e.enrollment_id=ce.id AND e.student_id=s.id
                      WHERE ce.course_id=$1::text::uuid AND ce.active
                        AND ($2 OR s.teacher_id=$3::text::uuid)
                        AND e.payload->>'kind'='attendance' AND e.payload->>'date'=$4
                        AND ($5::text IS NULL OR ce.id=$5::text::uuid)
                        AND NOT EXISTS (
                          SELECT FROM events r WHERE r.student_id=e.student_id
                            AND r.payload->>'kind'='reversal'
                            AND r.payload->>'targetId'=e.id::text AND r.sequence>e.sequence
                        )
                      ORDER BY ce.id,e.sequence DESC
                    ) latest
                    WHERE latest.status='absent'
                    ORDER BY latest.student_id
                )"#,
                &[&self.course, &self.admin, &self.teacher, &day, &enrollment],
            )
            .await?;
        Ok(row.get(0))
    }
}
