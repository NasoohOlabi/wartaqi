use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;

use crate::worker::{Language, normalize_digits};

use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

use ring::hmac;
use serde_json::json;

use crate::auth::{Result, nonce};

const VERSION: &str = "wartaq-help-v2";

// Keep the existing transcript contract for the fallback reply.
pub(crate) struct FallbackTurn {
    trace: String,
    start: Instant,
}

impl FallbackTurn {
    pub(crate) fn new(lang: Language) -> Result<Self> {
        let trace = nonce::<9>()?;
        let start = Instant::now();
        let language = lang.text("en", "ar");
        println!(
            "{}",
            json!({ "message": "assistant_start", "trace": trace, "source": "telegram", "model": "unconfigured", "language": language, "promptVersion": VERSION })
        );
        println!(
            "{}",
            json!({ "message": "assistant_completion", "trace": trace, "source": "telegram", "model": "unconfigured", "language": language, "promptVersion": VERSION,
            "elapsedMs": start.elapsed().as_millis(), "outcome": "unconfigured" })
        );
        Ok(Self { trace, start })
    }

    pub(crate) async fn delivered(
        &self,
        auth: &crate::auth::Auth,
        chat: &str,
        question: &str,
        reply: &str,
        sent: bool,
    ) {
        let delivery = if sent { "sent" } else { "failed" };
        println!(
            "{}",
            json!({ "message": "assistant_fallback", "trace": self.trace, "elapsedMs": self.start.elapsed().as_millis(), "outcome": delivery, "promptVersion": VERSION })
        );
        let Some(secret) = auth.worker_secret() else {
            return;
        };
        let Ok(endpoint) = auth.origin.join("/api/telegram/conversations") else {
            return;
        };
        let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
        let mut context = hmac::Context::with_key(&key);
        context.update(b"wartaqi-telegram-conversation-v1\0");
        context.update(chat.as_bytes());
        let conversation_id: String = context
            .sign()
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let response = auth.http.post(endpoint).timeout(Duration::from_secs(3)).bearer_auth(secret).json(&json!({
            "trace": self.trace, "conversationId": conversation_id,
            "question": redact(question, 1000), "reply": redact(reply, 3000), "delivery": delivery, "outcome": "unconfigured",
            "promptVersion": VERSION, "model": "unconfigured", "elapsedMs": self.start.elapsed().as_millis(),
        })).send().await;
        if !response.is_ok_and(|response| response.status().is_success()) {
            println!(
                "{}",
                json!({ "message": "assistant_transcript", "trace": self.trace, "outcome": "failed", "promptVersion": VERSION })
            );
        }
    }
}

static LINKS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:https?://|www\.)\S*").unwrap());

fn redact(text: &str, limit: usize) -> String {
    static CONTACTS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?iu)[\w.!#$%&'*+/=?^_{|}~-]+@[\w.-]+\.[a-z]{2,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b|\+?(?:\p{Nd}[ ()+-]*){6,}\p{Nd}"
    ).unwrap()
    });
    static SECRET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?iu)(\b(?:authorization|bearer|password|passcode|(?:access[_ -]?)?token|secret|(?:verification )?code)\b|كلمة (?:المرور|السر)|رمز التحقق)\s*(?:[:=：]|\bis\b|هو|\s)\s*[^\s,;]+"
    ).unwrap()
    });
    let value = LINKS.replace_all(text, "[redacted]");
    let value = CONTACTS.replace_all(&value, "[redacted]");
    let value = SECRET.replace_all(&value, "[redacted]").replace('\0', "�");
    let mut units = 0;
    value
        .chars()
        .take_while(|character| {
            units += character.len_utf16();
            units <= limit
        })
        .collect()
}

pub(crate) struct ActiveQuestions(std::sync::Mutex<HashSet<i64>>);

impl Default for ActiveQuestions {
    fn default() -> Self {
        Self(std::sync::Mutex::new(HashSet::new()))
    }
}

impl ActiveQuestions {
    pub(crate) fn claim(self: &std::sync::Arc<Self>, chat: i64) -> Result<Option<ActiveQuestion>> {
        let mut active = self
            .0
            .lock()
            .map_err(|_| "assistant activity lock failed")?;
        if active.len() >= 3 || !active.insert(chat) {
            return Ok(None);
        }
        Ok(Some(ActiveQuestion {
            active: self.clone(),
            chat,
        }))
    }
}

pub(crate) struct ActiveQuestion {
    active: std::sync::Arc<ActiveQuestions>,
    chat: i64,
}

impl Drop for ActiveQuestion {
    fn drop(&mut self) {
        if let Ok(mut active) = self.active.0.lock() {
            active.remove(&self.chat);
        }
    }
}

pub(crate) fn sensitive(question: &str) -> bool {
    static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?iu)(?:password|passcode|token|secret|كلمة (?:السر|المرور)|رمز التحقق)\s*(?:[:=]|\bis\b|ه[وي]\s)\s*\S+"
    ).unwrap()
    });
    static DATE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b[0-9]{4}-[0-9]{2}-[0-9]{2}\b").unwrap());
    static DIGIT_RUN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:\p{Nd}[\s()+-]*){8,}").unwrap());
    if CREDENTIAL.is_match(question) {
        return true;
    }
    let digits = normalize_digits(question);
    let mut sanitized = String::new();
    let mut cursor = 0;
    for found in DATE.find_iter(&digits) {
        sanitized.push_str(&digits[cursor..found.start()]);
        let adjacent =
            digits[..found.start()].ends_with(['+', '-']) || digits[found.end()..].starts_with('-');
        if !adjacent && NaiveDate::parse_from_str(found.as_str(), "%Y-%m-%d").is_ok() {
            sanitized.push('.');
        } else {
            sanitized.push_str(found.as_str());
        }
        cursor = found.end();
    }
    sanitized.push_str(&digits[cursor..]);
    DIGIT_RUN.is_match(&sanitized)
}
