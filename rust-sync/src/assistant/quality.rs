use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::{Row, Transaction, types::ToSql};
use wartaq_agent::{Language, Observation};

use super::{HttpResult, backend, chats, unavailable};
use crate::{ledger, mcp_operations::BrowserSession, mcp_tools::Role};

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Input {
    Rate {
        feedback_id: String,
        #[serde(deserialize_with = "Option::deserialize")]
        rating: Option<Rating>,
    },
    Summary {},
}

impl Input {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Rate { feedback_id, .. } => ledger::valid_uuid(feedback_id),
            Self::Summary {} => true,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Rating {
    Up,
    Down,
}

impl Rating {
    fn label(&self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Output {
    Rated {
        ok: bool,
    },
    Summary {
        days: u8,
        turns: i64,
        flagged: i64,
        up: i64,
        down: i64,
        groups: Value,
        daily: Value,
    },
}

pub(super) async fn manage(
    tx: &Transaction<'_>,
    session: &BrowserSession,
    input: Input,
) -> HttpResult<Output> {
    chats::revalidate(tx, session).await?;
    let output = match input {
        Input::Rate {
            feedback_id,
            rating,
        } => {
            rate(
                tx,
                session,
                &feedback_id,
                rating.as_ref().map(Rating::label),
            )
            .await?;
            Output::Rated { ok: true }
        }
        Input::Summary {} => {
            if session.access.role() != Role::Administrator {
                return Err(StatusCode::FORBIDDEN);
            }
            summary(tx).await?
        }
    };
    chats::revalidate(tx, session).await?;
    Ok(output)
}

async fn rate(
    tx: &Transaction<'_>,
    session: &BrowserSession,
    feedback_id: &str,
    rating: Option<&str>,
) -> HttpResult<()> {
    // Take the chat row lock before touching feedback, in the same order as
    // tombstoning. A concurrent delete then wins or removes the committed rating.
    let changed = tx
        .query_opt(
            &format!(
                "WITH eligible AS MATERIALIZED (
                   SELECT q.feedback_id FROM public.assistant_quality_events q
                   JOIN public.assistant_chats ON assistant_chats.id = q.chat_id
                   WHERE {access} AND q.feedback_id = $4::text::uuid
                     AND q.observed_at > statement_timestamp() - interval '168 hours'
                   FOR SHARE OF assistant_chats
                 )
                 UPDATE public.assistant_quality_events q SET rating = $5,
                   updated_at = CASE WHEN q.rating IS DISTINCT FROM $5
                                     THEN clock_timestamp() ELSE q.updated_at END
                 FROM eligible WHERE q.feedback_id = eligible.feedback_id
                 RETURNING q.feedback_id::text",
                access = chats::ACCESS
            ),
            &[
                &session.user_id,
                &session.access.chat_fingerprint(),
                &session.access.teacher_scope(),
                &feedback_id,
                &rating,
            ],
        )
        .await
        .map_err(unavailable)?;
    changed.map(|_| ()).ok_or(StatusCode::NOT_FOUND)
}

async fn summary(tx: &Transaction<'_>) -> HttpResult<Output> {
    let row = tx
        .query_one(
            "WITH today AS (
               SELECT (statement_timestamp() AT TIME ZONE 'Asia/Damascus')::date AS date
             ), days AS (
               SELECT today.date - offset_days AS date FROM today, generate_series(0, 6) offset_days
             ), review AS MATERIALIZED (
               SELECT (observed_at AT TIME ZONE 'Asia/Damascus')::date AS date, flagged, rating,
                      CASE WHEN signal NOT IN ('ok', 'clarification') THEN signal
                           WHEN repeated THEN 'repeat'
                           WHEN rating = 'down' THEN 'downvote' END AS group_signal
               FROM public.assistant_quality_review
               WHERE observed_at >= ((SELECT date - 6 FROM today)::timestamp AT TIME ZONE 'Asia/Damascus')
                 AND observed_at <= statement_timestamp()
             ), by_day AS (
               SELECT days.date, count(review.date) AS turns,
                      count(*) FILTER (WHERE flagged) AS flagged,
                      count(*) FILTER (WHERE rating = 'up') AS up,
                      count(*) FILTER (WHERE rating = 'down') AS down
               FROM days LEFT JOIN review USING (date) GROUP BY days.date
             ), by_signal AS (
               SELECT group_signal AS signal, count(*) AS count
               FROM review WHERE flagged GROUP BY group_signal
             )
             SELECT count(*) AS turns, count(*) FILTER (WHERE flagged) AS flagged,
                    count(*) FILTER (WHERE rating = 'up') AS up,
                    count(*) FILTER (WHERE rating = 'down') AS down,
                    (SELECT coalesce(jsonb_agg(to_jsonb(by_signal) ORDER BY count DESC, signal), '[]')
                     FROM by_signal) AS groups,
                    (SELECT jsonb_agg(to_jsonb(by_day) ORDER BY date) FROM by_day) AS daily
             FROM review",
            &[],
        )
        .await
        .map_err(unavailable)?;
    Ok(Output::Summary {
        days: 7,
        turns: row.get("turns"),
        flagged: row.get("flagged"),
        up: row.get("up"),
        down: row.get("down"),
        groups: row.get("groups"),
        daily: row.get("daily"),
    })
}

pub(super) async fn observe(
    tx: &mut Transaction<'_>,
    session: &BrowserSession,
    chat_id: &str,
    message_index: i32,
    language: Language,
    mut metadata: Observation,
    build: Option<&str>,
) -> Option<String> {
    metadata
        .tools
        .retain(|name| backend::method(name).is_some());
    metadata.tools.truncate(16);
    let role = match session.access.role() {
        Role::Administrator => "administrator",
        Role::Teacher => "teacher",
        Role::Student => "student",
    };
    let locale = language.text("en", "ar");
    let tokens = metadata
        .tokens
        .and_then(|tokens| i32::try_from(tokens).ok());
    let elapsed_ms = i32::try_from(metadata.elapsed_ms).unwrap_or(i32::MAX);
    let rows = optional_query(
        tx,
        // Compare repeats in the existing transcript. Only the boolean leaves
        // this query, and no question, digest or argument enters the quality store.
        "INSERT INTO public.assistant_quality_events
           (chat_id, message_index, role, locale, provider, model, version, build,
            tools, features, signal, intent, tokens, elapsed_ms, route, repeated)
         SELECT id, $2::integer, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, $14, $15,
           'repeated_question' = ANY($10) OR EXISTS (
             SELECT FROM jsonb_array_elements(messages) WITH ORDINALITY AS earlier(message, ordinal)
             WHERE ordinal < $2 AND message->>'kind' = 'question'
               AND lower(regexp_replace(btrim(message->>'text'), '[[:space:]]+', ' ', 'g'))
                 = lower(regexp_replace(btrim(messages->($2 - 1)->>'text'), '[[:space:]]+', ' ', 'g'))
           )
         FROM public.assistant_chats WHERE id = $1::text::uuid
         RETURNING feedback_id::text",
        &[
            &chat_id,
            &message_index,
            &role,
            &locale,
            &metadata.provider,
            &metadata.model,
            &metadata.version,
            &build,
            &metadata.tools,
            &metadata.features,
            &metadata.signal,
            &metadata.intent,
            &tokens,
            &elapsed_ms,
            &metadata.route,
        ],
    )
    .await?;
    rows.first().map(|row| row.get(0))
}

// One rating per model turn. The decision immediately follows its proposal.
pub(super) async fn decision_feedback(tx: &mut Transaction<'_>, chat_id: &str) -> Option<String> {
    optional_query(
        tx,
        "SELECT feedback_id::text FROM public.assistant_quality_events q
        JOIN public.assistant_chats c ON c.id=q.chat_id
        WHERE c.id=$1::text::uuid AND q.message_index=jsonb_array_length(c.messages)-2
        AND c.messages->-2->>'kind'='proposal'
        AND q.observed_at > statement_timestamp() - interval '168 hours'",
        &[&chat_id],
    )
    .await?
    .first()
    .map(|row| row.get(0))
}

pub(super) async fn attach(tx: &mut Transaction<'_>, chat_id: &str, messages: &mut Value) {
    let Some(messages) = messages.as_array_mut() else {
        return;
    };
    let Some(rows) = optional_query(
        tx,
        "SELECT message_index, feedback_id::text, rating FROM public.assistant_quality_events
         WHERE chat_id = $1::text::uuid AND observed_at > statement_timestamp() - interval '168 hours'",
        &[&chat_id],
    )
    .await
    else {
        return;
    };
    for row in rows {
        let index = row.get::<_, i32>(0) as usize;
        let index = if messages.get(index).is_some_and(|m| m["kind"] == "proposal")
            && messages
                .get(index + 1)
                .is_some_and(|m| m["kind"] == "answer")
        {
            index + 1
        } else {
            index
        };
        if let Some(message) = messages.get_mut(index).and_then(Value::as_object_mut) {
            message.insert("feedbackId".into(), json!(row.get::<_, String>(1)));
            if let Some(rating) = row.get::<_, Option<String>>(2) {
                message.insert("rating".into(), json!(rating));
            }
        }
    }
}

async fn optional_query(
    tx: &mut Transaction<'_>,
    sql: &str,
    params: &[&(dyn ToSql + Sync)],
) -> Option<Vec<Row>> {
    let savepoint = tx.transaction().await.ok()?;
    // Isolate both a missing migration and a slow analytics query from the chat.
    let result = async {
        let previous: String = savepoint
            .query_one("SHOW statement_timeout", &[])
            .await?
            .get(0);
        savepoint
            .batch_execute("SET LOCAL statement_timeout = '500ms'")
            .await?;
        let rows = savepoint.query(sql, params).await?;
        savepoint
            .query_one(
                "SELECT set_config('statement_timeout', $1, true)",
                &[&previous],
            )
            .await?;
        Ok::<_, tokio_postgres::Error>(rows)
    }
    .await;
    match result {
        Ok(rows) => savepoint.commit().await.ok().map(|()| rows),
        Err(_) => {
            let _ = savepoint.rollback().await;
            None
        }
    }
}

pub(super) const EXPIRE_SQL: &str = "
    WITH expired AS (
      SELECT feedback_id FROM public.assistant_quality_events
      WHERE observed_at <= statement_timestamp() - interval '168 hours'
      ORDER BY observed_at LIMIT 10000 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.assistant_quality_events q USING expired
    WHERE q.feedback_id = expired.feedback_id";
