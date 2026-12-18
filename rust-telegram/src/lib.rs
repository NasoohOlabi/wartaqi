mod agent;
mod assistant;
mod auth;
mod mcp;
pub mod polling;
mod screens;
pub mod storage;
pub mod worker;

use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use teloxide_core::{
    Bot, RequestError,
    payloads::{EditMessageReplyMarkupSetters, EditMessageTextSetters, SendMessageSetters},
    requests::{JsonRequest, Payload, Request, Requester},
    types::{
        AllowedUpdate, InputFile, LinkPreviewOptions, MessageId, MessageKind, MessageOrigin,
        ParseMode, Recipient, ReplyMarkup, Update, UpdateId, UpdateKind,
    },
};

#[derive(Serialize)]
struct GetUpdates {
    offset: i32,
    timeout: u32,
    allowed_updates: [AllowedUpdate; 2],
}

impl Payload for GetUpdates {
    type Output = Vec<Value>;
    const NAME: &'static str = "GetUpdates";

    fn timeout_hint(&self) -> Option<Duration> {
        Some(Duration::from_secs(u64::from(self.timeout)))
    }
}

fn update_id(value: &Value) -> Option<i32> {
    let id = i32::try_from(value.get("update_id")?.as_u64()?).ok()?;
    id.checked_add(1)?;
    Some(id)
}

fn decode_update(id: i32, value: &Value) -> Update {
    // Decode entries separately, passing JSON text so teloxide can borrow the update-kind key.
    let mut update = serde_json::from_str::<Update>(&value.to_string()).unwrap_or(Update {
        id: UpdateId(id as u32),
        kind: UpdateKind::Error(Value::Null),
    });
    if value["message"]["forward_date"].is_number()
        && let UpdateKind::Message(message) = &mut update.kind
        && let MessageKind::Common(common) = &mut message.kind
        && common.forward_origin.is_none()
    {
        // Preserve the legacy Bot API forwarding marker for private input checks.
        common.forward_origin = Some(MessageOrigin::HiddenUser {
            date: message.date,
            sender_user_name: "Forwarded".into(),
        });
    }
    update
}

/// Telegram transport for the worker. The caller controls update processing and durable offsets.
#[derive(Clone)]
pub struct Telegram {
    api: Bot,
    polling: Bot,
}

impl Telegram {
    pub fn new(token: &str, api_url: url::Url) -> Result<Self, reqwest::Error> {
        let client = |timeout| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(timeout))
                .redirect(reqwest::redirect::Policy::none())
                .build()
        };
        Ok(Self {
            api: Bot::with_client(token, client(15)?).set_api_url(api_url.clone()),
            polling: Bot::with_client(token, client(40)?).set_api_url(api_url),
        })
    }

    pub async fn updates(&self, offset: i32, ready: bool) -> Result<Vec<Update>, RequestError> {
        Ok(self
            .raw_updates(offset, ready)
            .await?
            .iter()
            .filter_map(|value| Some(decode_update(update_id(value)?, value)))
            .collect())
    }

    pub(crate) async fn raw_updates(
        &self,
        offset: i32,
        ready: bool,
    ) -> Result<Vec<Value>, RequestError> {
        let payload = GetUpdates {
            offset,
            timeout: if ready { 30 } else { 1 },
            allowed_updates: [AllowedUpdate::Message, AllowedUpdate::CallbackQuery],
        };
        JsonRequest::new(self.polling.clone(), payload).send().await
    }

    pub async fn send_message(
        &self,
        chat: impl Into<Recipient>,
        text: impl Into<String>,
        markup: Option<ReplyMarkup>,
    ) -> Result<teloxide_core::types::Message, RequestError> {
        self.send(chat, text, markup, None).await
    }

    pub(crate) async fn send(
        &self,
        chat: impl Into<Recipient>,
        text: impl Into<String>,
        markup: Option<ReplyMarkup>,
        mode: Option<ParseMode>,
    ) -> Result<teloxide_core::types::Message, RequestError> {
        let mut request = self
            .api
            .send_message(chat, text)
            .link_preview_options(disabled_preview());
        if let Some(markup) = markup {
            request = request.reply_markup(markup);
        }
        if let Some(mode) = mode {
            request = request.parse_mode(mode);
        }
        request.send().await
    }

    pub async fn edit_message(
        &self,
        chat: impl Into<Recipient>,
        message: MessageId,
        text: impl Into<String>,
        markup: Option<teloxide_core::types::InlineKeyboardMarkup>,
    ) -> Result<teloxide_core::types::Message, RequestError> {
        let mut request = self
            .api
            .edit_message_text(chat, message, text)
            .link_preview_options(disabled_preview());
        if let Some(markup) = markup {
            request = request.reply_markup(markup);
        }
        request.send().await
    }

    pub async fn answer_callback(
        &self,
        id: impl Into<String>,
    ) -> Result<teloxide_core::types::True, RequestError> {
        self.api
            .answer_callback_query(teloxide_core::types::CallbackQueryId(id.into()))
            .send()
            .await
    }

    pub(crate) async fn edit_keyboard(
        &self,
        chat: teloxide_core::types::ChatId,
        message: MessageId,
        markup: teloxide_core::types::InlineKeyboardMarkup,
    ) -> Result<(), RequestError> {
        self.api
            .edit_message_reply_markup(chat, message)
            .reply_markup(markup)
            .send()
            .await?;
        Ok(())
    }

    pub async fn send_document(
        &self,
        chat: impl Into<Recipient>,
        name: String,
        bytes: Vec<u8>,
    ) -> Result<teloxide_core::types::Message, RequestError> {
        self.api
            .send_document(chat, InputFile::memory(bytes).file_name(name))
            .send()
            .await
    }
}

fn disabled_preview() -> LinkPreviewOptions {
    LinkPreviewOptions {
        is_disabled: true,
        url: None,
        prefer_small_media: false,
        prefer_large_media: false,
        show_above_text: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, body::Bytes, extract::State, routing::post};
    use serde_json::{Value, json};
    use tokio::sync::mpsc;

    #[tokio::test]
    async fn telegram_transport_polls_and_delivers_without_content_protection() {
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let app = Router::new()
            .route(
                "/bottest/GetUpdates",
                post(
                    |State(sender): State<mpsc::UnboundedSender<Value>>,
                     Json(body): Json<Value>| async move {
                        sender.send(body).unwrap();
                        Json(json!({"ok": true, "result": []}))
                    },
                ),
            )
            .route(
                "/bottest/SendMessage",
                post(
                    |State(sender): State<mpsc::UnboundedSender<Value>>,
                     Json(body): Json<Value>| async move {
                        sender.send(body).unwrap();
                        Json(json!({"ok": true, "result": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "hello"}}))
                    },
                ),
            )
            .route(
                "/bottest/SendDocument",
                post(
                    |State(sender): State<mpsc::UnboundedSender<Value>>,
                     body: Bytes| async move {
                        sender.send(json!(String::from_utf8_lossy(&body))).unwrap();
                        Json(json!({"ok": true, "result": {"message_id": 8, "date": 1, "chat": {"id": 2, "type": "private"}}}))
                    },
                ),
            )
            .with_state(sender);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram =
            Telegram::new("test", format!("http://{address}/").parse().unwrap()).unwrap();
        assert!(telegram.updates(42, false).await.unwrap().is_empty());
        assert_eq!(
            receiver.recv().await.unwrap(),
            json!({"offset": 42, "timeout": 1, "allowed_updates": ["message", "callback_query"]})
        );
        assert!(telegram.updates(43, true).await.unwrap().is_empty());
        assert_eq!(
            receiver.recv().await.unwrap(),
            json!({"offset": 43, "timeout": 30, "allowed_updates": ["message", "callback_query"]})
        );
        telegram
            .send_message(teloxide_core::types::ChatId(2), "hello", None)
            .await
            .unwrap();
        assert_eq!(
            receiver.recv().await.unwrap(),
            json!({"chat_id": 2, "text": "hello", "link_preview_options": {"is_disabled": true}})
        );
        telegram
            .send_document(
                teloxide_core::types::ChatId(2),
                "report.txt".into(),
                b"report".to_vec(),
            )
            .await
            .unwrap();
        let document = receiver.recv().await.unwrap();
        let multipart = document.as_str().unwrap();
        assert!(multipart.contains("filename=\"report.txt\""));
        assert!(!multipart.contains("name=\"protect_content\""));
        task.abort();
    }
}
