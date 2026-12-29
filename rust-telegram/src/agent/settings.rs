use std::time::Duration;

use reqwest::RequestBuilder;
use serde::Deserialize;
use serde_json::json;
use wartaq_agent::{Observation, OpenAiSelection};

use crate::auth::Auth;

const PATH: &str = "/api/telegram/assistant-settings";
const DEADLINE: Duration = Duration::from_secs(2);
const MAX_RESPONSE_BYTES: usize = 4096;

#[derive(Deserialize)]
struct ReadReply {
    selection: Option<OpenAiSelection>,
    #[serde(default, rename = "fastMode")]
    fast_mode: bool,
}

fn request(auth: &Auth) -> Option<RequestBuilder> {
    let secret = auth.worker_secret()?;
    let endpoint = auth.origin.join(PATH).ok()?;
    Some(
        auth.http
            .post(endpoint)
            .timeout(DEADLINE)
            .bearer_auth(secret),
    )
}

pub(super) async fn read(auth: &Auth) -> Option<OpenAiSelection> {
    let mut response = request(auth)?
        .json(&json!({"action": "read"}))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_RESPONSE_BYTES - body.len() {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    let reply: ReadReply = serde_json::from_slice(&body).ok()?;
    let mut selection = reply.selection?;
    selection.fast_mode = reply.fast_mode;
    selection.valid().then_some(selection)
}

pub(super) fn report_usage(auth: &Auth, selection: &OpenAiSelection, observed: &Observation) {
    if observed.requests == 0 {
        return;
    }
    let Some(request) = request(auth) else {
        return;
    };
    let request = request.json(&json!({
        "action": "usage",
        "model": selection.model,
        "requests": observed.requests,
        "meteredRequests": observed.metered_requests,
        "inputTokens": observed.input_tokens,
        "outputTokens": observed.output_tokens,
        "cachedTokens": observed.cached_tokens,
        "cacheTrackedTokens": observed.cache_tracked_tokens,
        "reasoningTokens": observed.reasoning_tokens,
    }));
    tokio::spawn(async move {
        let _ = request.send().await;
    });
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use axum::{
        Json, Router,
        http::{HeaderMap, StatusCode},
        response::{IntoResponse, Redirect},
        routing::{MethodRouter, post},
    };
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::Value;

    use crate::{auth::Result, storage::Storage};

    use super::*;

    const SECRET: &str = "synthetic-worker-secret";

    async fn fixture(route: MethodRouter) -> Result<(Auth, tokio::task::JoinHandle<()>)> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin: url::Url = format!("http://{}", listener.local_addr()?).parse()?;
        let app = Router::new().route(PATH, route).route(
            "/redirect",
            post(|| async { Json(selection("gpt-6-luna", "none")) }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let auth = Auth::new(
            Arc::new(Storage::open(":memory:", &STANDARD.encode([32; 32]))?),
            origin.clone(),
            origin,
            Some(SECRET.into()),
        )?;
        Ok((auth, server))
    }

    fn selection(model: &str, effort: &str) -> Value {
        json!({"selection": {"model": model, "effort": effort, "mode": "standard"}})
    }

    #[tokio::test]
    async fn reads_current_selection_and_falls_back_on_unusable_responses() -> Result<()> {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let (auth, server) = fixture(post(move |headers: HeaderMap, Json(body): Json<Value>| {
            let call = count.fetch_add(1, Ordering::Relaxed);
            async move {
                assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
                assert_eq!(body, json!({"action": "read"}));
                match call {
                    0 => Json(selection("gpt-6-luna", "none")).into_response(),
                    1 => {
                        let mut body = selection("gpt-6-luna", "low");
                        body["fastMode"] = json!(true);
                        Json(body).into_response()
                    }
                    2 => Json(json!({"selection": null})).into_response(),
                    3 => Json(selection("gpt-6-luna", "invalid")).into_response(),
                    4 => {
                        let mut body = selection("gpt-6-luna", "none");
                        body["padding"] = json!(" ".repeat(MAX_RESPONSE_BYTES));
                        Json(body).into_response()
                    }
                    5 => Redirect::temporary("/redirect").into_response(),
                    6 => StatusCode::NOT_FOUND.into_response(),
                    _ => panic!("unexpected settings request"),
                }
            }
        }))
        .await?;

        for (effort, fast_mode) in [("none", false), ("low", true)] {
            let config = read(&auth).await.expect("valid settings");
            assert_eq!(config.model, "gpt-6-luna");
            assert_eq!(config.effort, effort);
            assert_eq!(config.mode, "standard");
            assert_eq!(config.fast_mode, fast_mode);
        }
        for _ in 2..7 {
            assert!(read(&auth).await.is_none());
        }
        assert_eq!(calls.load(Ordering::Relaxed), 7);

        let without_secret = Auth::new(auth.store, auth.origin.clone(), auth.origin, None)?;
        assert!(read(&without_secret).await.is_none());
        assert_eq!(calls.load(Ordering::Relaxed), 7);
        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn usage_posts_only_the_selected_model_and_aggregate_counters() -> Result<()> {
        let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
        let (auth, server) = fixture(post(move |headers: HeaderMap, Json(body): Json<Value>| {
            let sent = sent.clone();
            async move {
                assert_eq!(headers["authorization"], format!("Bearer {SECRET}"));
                sent.send(body).unwrap();
                StatusCode::SERVICE_UNAVAILABLE
            }
        }))
        .await?;
        let selection = OpenAiSelection {
            model: "gpt-6-luna".into(),
            effort: "low".into(),
            mode: "standard".into(),
            fast_mode: true,
        };
        let mut observed = Observation {
            provider: "openai".into(),
            model: "quality-label".into(),
            version: "quality-version".into(),
            tools: vec!["list_courses".into()],
            signal: "ok".into(),
            intent: "courses".into(),
            tokens: Some(15),
            elapsed_ms: 10,
            route: "inference".into(),
            features: vec!["language_en".into()],
            requests: 2,
            metered_requests: 1,
            input_tokens: 10,
            output_tokens: 5,
            cached_tokens: 6,
            cache_tracked_tokens: 10,
            reasoning_tokens: 3,
        };
        report_usage(&auth, &selection, &observed);
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(3), received.recv()).await?,
            Some(json!({
                "action": "usage",
                "model": "gpt-6-luna",
                "requests": 2,
                "meteredRequests": 1,
                "inputTokens": 10,
                "outputTokens": 5,
                "cachedTokens": 6, "cacheTrackedTokens": 10, "reasoningTokens": 3,
            })),
        );
        observed.requests = 0;
        report_usage(&auth, &selection, &observed);
        assert!(
            tokio::time::timeout(Duration::from_millis(100), received.recv())
                .await
                .is_err()
        );
        server.abort();
        Ok(())
    }
}
