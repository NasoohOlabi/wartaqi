use std::time::Duration;

use axum::{
    body::to_bytes,
    extract::Request,
    http::{StatusCode, header},
    response::Response,
};
use deadpool_postgres::Pool;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio_postgres::{Client, GenericClient, Row, Transaction};
use wartaq_agent::{Agent, Observation, OpenAiSelection, openai_options};

use super::{HttpResult, chats, response, single, unavailable};
use crate::{mcp_operations::BrowserSession, mcp_tools::Role, telegram_conversations};

const DAMASCUS_DATE: &str = "(statement_timestamp() AT TIME ZONE 'Asia/Damascus')::date";
const TELEGRAM_BODY_LIMIT: usize = 1024;
const MAX_REQUESTS: u32 = 100;
const MAX_TOKENS: u64 = 1_000_000_000;
const OPTIONAL_DB_TIME: Duration = Duration::from_millis(750);

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Input {
    Read {},
    Save {
        revision: i32,
        #[serde(deserialize_with = "Option::deserialize")]
        selection: Option<OpenAiSelection>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Output {
    revision: i32,
    default_selection: Option<OpenAiSelection>,
    selection: Option<OpenAiSelection>,
    options: Value,
    usage: Value,
    today: String,
}

fn stored_selection(row: &Row) -> Option<OpenAiSelection> {
    let selection = OpenAiSelection {
        model: row.get::<_, Option<String>>("model")?,
        effort: row.get::<_, Option<String>>("effort")?,
        mode: row.get::<_, Option<String>>("mode")?,
        fast_mode: row.get("fast_mode"),
    };
    selection.valid().then_some(selection)
}

async fn load_selection(db: &Client) -> HttpResult<Option<OpenAiSelection>> {
    let row = db
        .query_one(
            "SELECT model, effort, mode, fast_mode FROM public.assistant_model_settings WHERE singleton",
            &[],
        )
        .await
        .map_err(unavailable)?;
    Ok(stored_selection(&row))
}

pub(super) async fn manage(
    tx: &Transaction<'_>,
    session: &BrowserSession,
    default_selection: Option<OpenAiSelection>,
    input: Input,
) -> HttpResult<Output> {
    chats::revalidate(tx, session).await?;
    if session.access.role() != Role::Administrator {
        return Err(StatusCode::FORBIDDEN);
    }
    if let Input::Save {
        revision,
        selection,
    } = input
    {
        if default_selection.is_none() {
            return Err(StatusCode::FORBIDDEN);
        }
        if revision < 0
            || selection
                .as_ref()
                .is_some_and(|selection| !selection.valid())
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        let model = selection.as_ref().map(|value| &value.model);
        let effort = selection.as_ref().map(|value| &value.effort);
        let mode = selection.as_ref().map(|value| &value.mode);
        let fast_mode = selection.as_ref().is_some_and(|value| value.fast_mode);
        let changed = tx
            .execute(
                "UPDATE public.assistant_model_settings
                 SET revision = revision + 1, model = $2, effort = $3, mode = $4, fast_mode = $5
                 WHERE singleton AND revision = $1",
                &[&revision, &model, &effort, &mode, &fast_mode],
            )
            .await
            .map_err(unavailable)?;
        if changed != 1 {
            return Err(StatusCode::CONFLICT);
        }
    }
    let row = tx
        .query_one(
            &format!(
                r#"WITH day AS (SELECT {DAMASCUS_DATE} AS today)
                   SELECT revision, model, effort, mode, fast_mode, to_char(today, 'YYYY-MM-DD') AS today,
                     (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'date', to_char(u.date, 'YYYY-MM-DD'), 'channel', u.channel, 'model', u.model,
                       'requests', u.requests, 'meteredRequests', u.metered_requests,
                       'inputTokens', u.input_tokens, 'outputTokens', u.output_tokens,
                       'cachedTokens', u.cached_tokens, 'cacheTrackedTokens', u.cache_tracked_tokens,
                       'reasoningTokens', u.reasoning_tokens
                     ) ORDER BY u.date, u.channel, u.model), '[]'::jsonb)
                      FROM public.assistant_model_usage u WHERE u.date BETWEEN today - 6 AND today
                     ) AS usage
                   FROM public.assistant_model_settings CROSS JOIN day WHERE singleton"#
            ),
            &[],
        )
        .await
        .map_err(unavailable)?;
    chats::revalidate(tx, session).await?;
    Ok(Output {
        revision: row.get("revision"),
        default_selection,
        selection: stored_selection(&row),
        options: openai_options(),
        usage: row.get("usage"),
        today: row.get("today"),
    })
}

pub(super) async fn for_ask(pool: &Pool, agent: &Agent) -> Option<Agent> {
    agent.openai_selection()?;
    let selection = timeout(OPTIONAL_DB_TIME, async {
        let db = pool.get().await.map_err(unavailable)?;
        load_selection(&db).await
    })
    .await
    .ok()?
    .ok()??;
    agent.with_openai_selection(&selection).ok()
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum TelegramInput {
    Read {},
    Usage(Usage),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Usage {
    model: String,
    requests: u32,
    metered_requests: u32,
    input_tokens: u64,
    output_tokens: u64,
    #[serde(default)]
    cached_tokens: u64,
    #[serde(default)]
    cache_tracked_tokens: u64,
    reasoning_tokens: u64,
}

impl Usage {
    fn valid(&self) -> bool {
        (1..=MAX_REQUESTS).contains(&self.requests)
            && self.metered_requests <= self.requests
            && self.input_tokens <= MAX_TOKENS
            && self.output_tokens <= MAX_TOKENS
            && self.cached_tokens <= self.cache_tracked_tokens
            && self.cache_tracked_tokens <= self.input_tokens
            && self.reasoning_tokens <= self.output_tokens
            && (self.metered_requests > 0 || (self.input_tokens == 0 && self.output_tokens == 0))
            && openai_options()
                .as_array()
                .is_some_and(|options| options.iter().any(|option| option["model"] == self.model))
    }
}

pub(super) async fn record_site(pool: &Pool, observation: &Observation) {
    if observation.requests == 0 || observation.provider != "openai" {
        return;
    }
    let usage = Usage {
        model: observation.model.clone(),
        requests: observation.requests,
        metered_requests: observation.metered_requests,
        input_tokens: observation.input_tokens,
        output_tokens: observation.output_tokens,
        cached_tokens: observation.cached_tokens,
        cache_tracked_tokens: observation.cache_tracked_tokens,
        reasoning_tokens: observation.reasoning_tokens,
    };
    if usage.valid() {
        let _ = timeout(OPTIONAL_DB_TIME, record(pool, "site", &usage)).await;
    }
}

async fn record(pool: &Pool, channel: &str, usage: &Usage) -> HttpResult<()> {
    let db = pool.get().await.map_err(unavailable)?;
    db.execute(
        &format!(
            "INSERT INTO public.assistant_model_usage AS daily
               (date, channel, model, requests, metered_requests, input_tokens, output_tokens, reasoning_tokens, cached_tokens, cache_tracked_tokens)
             VALUES ({DAMASCUS_DATE}, $1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (date, channel, model) DO UPDATE SET
               requests = daily.requests + excluded.requests,
               metered_requests = daily.metered_requests + excluded.metered_requests,
               input_tokens = daily.input_tokens + excluded.input_tokens,
               output_tokens = daily.output_tokens + excluded.output_tokens,
               reasoning_tokens = daily.reasoning_tokens + excluded.reasoning_tokens,
               cached_tokens = daily.cached_tokens + excluded.cached_tokens,
               cache_tracked_tokens = daily.cache_tracked_tokens + excluded.cache_tracked_tokens"
        ),
        &[
            &channel,
            &usage.model,
            &i64::from(usage.requests),
            &i64::from(usage.metered_requests),
            &(usage.input_tokens as i64),
            &(usage.output_tokens as i64),
            &(usage.reasoning_tokens as i64),
            &(usage.cached_tokens as i64),
            &(usage.cache_tracked_tokens as i64),
        ],
    )
    .await
    .map_err(unavailable)?;
    Ok(())
}

pub(crate) async fn telegram(pool: &Pool, secret: Option<&str>, request: Request) -> Response {
    response(
        timeout(
            Duration::from_secs(10),
            handle_telegram(pool, secret, request),
        )
        .await
        .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE)),
    )
}

async fn handle_telegram(pool: &Pool, secret: Option<&str>, request: Request) -> HttpResult<Value> {
    let headers = request.headers();
    if single(headers, header::AUTHORIZATION).is_none() {
        return Err(StatusCode::UNAUTHORIZED);
    }
    telegram_conversations::check_ingest(request.method(), headers, secret)?;
    if request.uri().query().is_some() || single(headers, header::CONTENT_TYPE).is_none() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let body = timeout(
        Duration::from_secs(5),
        to_bytes(request.into_body(), TELEGRAM_BODY_LIMIT),
    )
    .await
    .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
    .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    match serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)? {
        TelegramInput::Read {} => {
            let db = pool.get().await.map_err(unavailable)?;
            let selection = load_selection(&db).await?;
            // Older workers reject extra fields inside selection but accept top-level fields.
            Ok(json!({
                "selection": selection.as_ref().map(|value| json!({
                    "model": value.model, "effort": value.effort, "mode": value.mode,
                })),
                "fastMode": selection.is_some_and(|value| value.fast_mode),
            }))
        }
        TelegramInput::Usage(usage) if usage.valid() => {
            record(pool, "telegram", &usage).await?;
            Ok(json!({ "ok": true }))
        }
        TelegramInput::Usage(_) => Err(StatusCode::BAD_REQUEST),
    }
}

pub(super) async fn expire(db: &impl GenericClient) -> Result<u64, tokio_postgres::Error> {
    db.execute(
        &format!("DELETE FROM public.assistant_model_usage WHERE date < {DAMASCUS_DATE} - 6"),
        &[],
    )
    .await
}
