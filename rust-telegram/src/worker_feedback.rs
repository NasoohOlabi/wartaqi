use crate::agent::{AnswerFeedback, check_access};

use super::{
    AssistantAccess, CALLBACK_ACK_TIMEOUT, InlineKeyboardButton, InlineKeyboardMarkup, MessageId,
    PrivateChat, Result, Worker, json, nonce, now,
};
use serde::{Deserialize, Serialize};

pub(super) const PREFIX: &str = "agent-rate:";
const FEEDBACK_TTL: i64 = 7 * 24 * 60 * 60_000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Rating {
    Up,
    Down,
}

impl Rating {
    fn wire(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
        }
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct DeliveredAnswer {
    chat: i64,
    message: i32,
    expires: i64,
    pub(super) rating: Option<Rating>,
    last_update: Option<u32>,
    feedback: AnswerFeedback,
}

impl DeliveredAnswer {
    fn event(&self) -> serde_json::Value {
        json!({
            "message": "wartaq_assistant_quality",
            "channel": "telegram",
            "event": "feedback",
            "rating": self.rating.map(Rating::wire).unwrap_or("cleared"),
            "intent": self.feedback.intent,
            "signal": self.feedback.signal,
            "locale": self.feedback.locale,
        })
    }
}

fn keyboard(handle: &str, rating: Option<Rating>) -> InlineKeyboardMarkup {
    let up = if rating == Some(Rating::Up) {
        "👍 ✓"
    } else {
        "👍"
    };
    let down = if rating == Some(Rating::Down) {
        "👎 ✓"
    } else {
        "👎"
    };
    InlineKeyboardMarkup::new([[
        InlineKeyboardButton::callback(up, format!("{PREFIX}up:{handle}")),
        InlineKeyboardButton::callback(down, format!("{PREFIX}down:{handle}")),
    ]])
}

fn choice(data: &str) -> Option<(&str, Rating)> {
    let (rating, handle) = data.strip_prefix(PREFIX)?.split_once(':')?;
    if handle.len() != 24
        || !handle
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return None;
    }
    let rating = match rating {
        "up" => Rating::Up,
        "down" => Rating::Down,
        _ => return None,
    };
    Some((handle, rating))
}

fn key(handle: &str) -> String {
    format!("assistant-feedback:{handle}")
}

impl Worker {
    pub(super) async fn send_feedback_answer(
        &self,
        chat: PrivateChat,
        text: String,
        feedback: AnswerFeedback,
    ) -> Result<()> {
        let handle = nonce::<18>()?;
        let expires = now()? + FEEDBACK_TTL;
        let sent = self
            .telegram
            .send_message(chat.id, text, Some(keyboard(&handle, None).into()))
            .await?;
        let answer = DeliveredAnswer {
            chat: chat.id.0,
            message: sent.id.0,
            expires,
            rating: None,
            last_update: None,
            feedback,
        };
        // A best-effort analytics receipt must never send a second chat reply.
        let saved = serde_json::to_value(answer)
            .map_err(Into::into)
            .and_then(|value| self.auth.store.set(&key(&handle), &value, expires));
        if saved.is_err() {
            eprintln!(r#"{{"message":"telegram_agent","outcome":"feedback_receipt_failed"}}"#);
        }
        Ok(())
    }

    pub(super) async fn handle_feedback(
        &self,
        chat: PrivateChat,
        message: MessageId,
        update: u32,
        data: &str,
    ) {
        if self
            .record_feedback(chat, message, update, data)
            .await
            .is_err()
        {
            eprintln!(r#"{{"message":"telegram_agent","outcome":"feedback_update_failed"}}"#);
        }
    }

    async fn record_feedback(
        &self,
        chat: PrivateChat,
        message: MessageId,
        update: u32,
        data: &str,
    ) -> Result<()> {
        let Some((handle, rating)) = choice(data) else {
            return Ok(());
        };
        let key = key(handle);
        let Some(mut answer) = self.auth.get::<DeliveredAnswer>(&key)?.filter(|answer| {
            answer.chat == chat.id.0
                && answer.message == message.0
                && answer.last_update.is_none_or(|last| update > last)
        }) else {
            return Ok(());
        };
        let chat_name = chat.name();
        if self.auth.pending(&chat_name)?
            || self.auth.exchanging(&chat_name)?
            || check_access(&self.auth, &chat_name, &answer.feedback.grant).is_err()
            || AssistantAccess::verify(&self.auth, &chat_name)
                .await
                .is_err()
            || check_access(&self.auth, &chat_name, &answer.feedback.grant).is_err()
            || answer.expires <= now()?
        {
            return Ok(());
        }
        // Polling and webhook dispatch serialize updates. Keep the receipt even
        // after removal so a replay cannot restore or toggle an old rating.
        answer.rating = (answer.rating != Some(rating)).then_some(rating);
        answer.last_update = Some(update);
        self.auth
            .store
            .set(&key, &serde_json::to_value(&answer)?, answer.expires)?;
        eprintln!("{}", answer.event());
        let _ = tokio::time::timeout(
            CALLBACK_ACK_TIMEOUT,
            self.telegram
                .edit_keyboard(chat.id, message, keyboard(handle, answer.rating)),
        )
        .await;
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn delivered_answer(&self, data: &str) -> Result<Option<DeliveredAnswer>> {
        let Some((handle, _)) = choice(data) else {
            return Ok(None);
        };
        self.auth.get(&key(handle))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::worker::Language;

    #[test]
    fn feedback_event_contains_only_rating_and_fixed_labels() {
        let answer = DeliveredAnswer {
            chat: 123,
            message: 1001,
            expires: 10,
            rating: Some(Rating::Down),
            last_update: Some(81),
            feedback: AnswerFeedback {
                grant: "synthetic-fingerprint".into(),
                intent: "attendance_read".into(),
                signal: "ok".into(),
                locale: Language::Ar,
            },
        };
        assert_eq!(
            answer.event(),
            json!({
                "message":"wartaq_assistant_quality",
                "channel":"telegram",
                "event":"feedback",
                "rating":"down",
                "intent":"attendance_read",
                "signal":"ok",
                "locale":"ar"
            })
        );
    }
}
