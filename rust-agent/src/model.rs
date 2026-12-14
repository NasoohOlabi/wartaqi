use std::time::Duration;

use reqwest::{Client, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use url::{Host, Url};

use super::matches;
use crate::{
    Result,
    observation::{Recorder, model_label},
    openai::{OpenAi, Replay},
};

mod runner;

const MAX_RESPONSE: usize = 96_000;
pub(super) const MAX_ANSWER: usize = 4000;
pub(super) const MAX_ARGUMENT_BYTES: usize = 32_000;
pub(super) const MAX_TOOL_ARGUMENT_BYTES: usize = 16_000;
pub(super) const MAX_OUTPUT_TOKENS: u32 = 4096;
pub(super) const MAX_REPORT_TOKENS: u32 = 8192;
pub(super) const REQUEST_TIMEOUT: Duration = Duration::from_secs(40);
pub(super) const REPORT_TOOL: &str = "render_html_report";

pub(super) enum Model {
    LmStudio(LmStudio),
    OpenAi(OpenAi),
}

pub(super) struct LmStudio {
    http: Client,
    endpoint: Url,
    name: String,
    key: String,
}

#[derive(Deserialize)]
struct Completion {
    choices: [Choice; 1],
    #[serde(default)]
    usage: Value,
}

#[derive(Deserialize)]
struct Choice {
    message: Value,
}

#[derive(Debug)]
pub(super) struct WrongTool;

impl std::fmt::Display for WrongTool {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("provider requested an unavailable function")
    }
}

impl std::error::Error for WrongTool {}

#[derive(Debug)]
pub(super) struct RateLimited;

impl std::fmt::Display for RateLimited {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("provider rate limited the request")
    }
}

impl std::error::Error for RateLimited {}

pub(super) fn check_provider_status(status: StatusCode) -> Result<()> {
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(RateLimited.into());
    }
    if !status.is_success() {
        return Err("provider returned an unsuccessful status".into());
    }
    Ok(())
}

pub(super) fn usage_tokens(usage: &Value) -> Option<u32> {
    let tokens = usage["total_tokens"].as_u64()?;
    u32::try_from(tokens).ok()
}

impl Model {
    pub(super) fn from_env() -> Result<Option<Self>> {
        let provider = std::env::var("WARTAQ_AGENT_PROVIDER");
        if provider.as_deref() == Ok("none") {
            return Ok(None);
        }
        if [
            "LANGCHAIN_TRACING",
            "LANGCHAIN_TRACING_V2",
            "LANGSMITH_TRACING",
        ]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()))
        {
            return Ok(None);
        }
        match provider.as_deref() {
            Ok("openai") => return Ok(Some(Self::OpenAi(OpenAi::from_env()?))),
            Ok("lm-studio" | "lmstudio" | "") | Err(std::env::VarError::NotPresent) => {}
            _ => return Ok(None),
        }
        let config = (
            std::env::var("LM_STUDIO_BASE_URL"),
            std::env::var("LM_STUDIO_MODEL"),
            std::env::var("LM_STUDIO_API_KEY"),
        );
        let (Ok(base), Ok(name), Ok(key)) = config else {
            return Ok(None);
        };
        Self::configured(&base, name, key)
    }

    pub(super) fn configured(base: &str, name: String, key: String) -> Result<Option<Self>> {
        let Ok(mut endpoint) = Url::parse(base) else {
            return Ok(None);
        };
        let loopback = match endpoint.host() {
            Some(Host::Ipv4(host)) => host.is_loopback(),
            Some(Host::Ipv6(host)) => host.is_loopback(),
            Some(Host::Domain("localhost")) => true,
            _ => false,
        };
        if !(endpoint.scheme() == "https" || endpoint.scheme() == "http" && loopback)
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
            || key.is_empty()
            || !matches(r"^[a-zA-Z0-9_./:-]{1,100}$", &name)
        {
            return Ok(None);
        }
        let path = endpoint.path().trim_end_matches('/');
        let root = path.strip_suffix("/v1").unwrap_or(path);
        endpoint.set_path(&format!("{root}/v1/chat/completions"));
        let http = Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()?;
        Ok(Some(Self::LmStudio(LmStudio {
            http,
            endpoint,
            name,
            key,
        })))
    }

    async fn propose(
        &self,
        messages: &[Value],
        definitions: &[Value],
        replay: &mut Replay,
        observation: &mut Recorder,
    ) -> Result<Value> {
        match self {
            Self::LmStudio(model) => {
                observation.inference("lm_studio", model_label(&model.name));
                model.propose(messages, definitions, observation).await
            }
            Self::OpenAi(model) => {
                observation.inference("openai", model_label(model.name()));
                model
                    .propose(messages, definitions, replay, observation)
                    .await
            }
        }
    }
}

impl LmStudio {
    async fn propose(
        &self,
        messages: &[Value],
        definitions: &[Value],
        observation: &mut Recorder,
    ) -> Result<Value> {
        let output_tokens = if definitions
            .iter()
            .any(|tool| tool["function"]["name"] == REPORT_TOOL)
        {
            MAX_REPORT_TOKENS
        } else {
            MAX_OUTPUT_TOKENS
        };
        let mut response = self
            .http
            .post(self.endpoint.clone())
            .bearer_auth(&self.key)
            .json(&json!({
                "model": self.name, "temperature": 0, "max_tokens": output_tokens,
                "messages": messages, "tools": definitions, "tool_choice": "auto",
            }))
            .send()
            .await?;
        check_provider_status(response.status())?;
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if chunk.len() > MAX_RESPONSE - body.len() {
                return Err("agent model response too large".into());
            }
            body.extend(chunk);
        }
        let Completion {
            choices: [Choice { message }],
            usage,
        } = serde_json::from_slice(&body)?;
        observation.record_usage(usage_tokens(&usage));
        Ok(message)
    }
}
