use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::{Row, Transaction};
use wartaq_agent::{AttendanceLink, Context, Language, has_private_input};

use super::{HttpResult, STATE_LIMIT, quality, unavailable};
use crate::{ledger, mcp_operations::BrowserSession};

const SAVED_CHATS_LIMIT: i64 = 128;
const TRANSCRIPT_LIMIT: i32 = 1024 * 1024;
// Includes JSON escaping, one maximum-sized reply, and its possible decision.
const TURN_STORAGE_RESERVE: i32 = 40 * 1024;
const TITLE_LIMIT: usize = 80;
const PREVIEW_LIMIT: usize = 160;
const SUMMARY: &str = r#"id::text, title, preview, pinned, archived, revision,
    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at"#;
pub(super) const ACCESS: &str = "owner_account_id = $1 AND access_fingerprint = $2
    AND teacher_scope <@ $3::text[]::uuid[]";

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Input {
    List {},
    Open {
        conversation_id: String,
    },
    Rename {
        conversation_id: String,
        revision: i32,
        title: String,
    },
    Pin {
        conversation_id: String,
        revision: i32,
        pinned: bool,
    },
    Archive {
        conversation_id: String,
        revision: i32,
        archived: bool,
    },
    Delete {
        conversation_id: String,
        revision: i32,
    },
}

impl Input {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::List {} => true,
            Self::Open { conversation_id } => ledger::valid_uuid(conversation_id),
            Self::Rename {
                conversation_id,
                revision,
                title,
            } => {
                let title = title.trim();
                ledger::valid_uuid(conversation_id)
                    && *revision > 0
                    && (1..=TITLE_LIMIT).contains(&title.chars().count())
                    && !title.chars().any(char::is_control)
                    && !has_private_input(title)
            }
            Self::Pin {
                conversation_id,
                revision,
                ..
            }
            | Self::Archive {
                conversation_id,
                revision,
                ..
            }
            | Self::Delete {
                conversation_id,
                revision,
            } => ledger::valid_uuid(conversation_id) && *revision > 0,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    id: String,
    title: String,
    preview: String,
    updated_at: String,
    pinned: bool,
    archived: bool,
    revision: i32,
}

impl From<&Row> for Summary {
    fn from(row: &Row) -> Self {
        Self {
            id: row.get("id"),
            title: row.get("title"),
            preview: row.get("preview"),
            updated_at: row.get("updated_at"),
            pinned: row.get("pinned"),
            archived: row.get("archived"),
            revision: row.get("revision"),
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Output {
    List { chats: Vec<Summary> },
    Open { chat: Summary, messages: Value },
    Changed { chat: Summary },
    Deleted { deleted: bool },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Position {
    revision: i32,
    serial: i64,
}

impl Position {
    fn from_row(row: &Row) -> Self {
        Self {
            revision: row.get("revision"),
            serial: row.get("turn_serial"),
        }
    }
}

pub(super) struct SavedAsk {
    pub summary: Summary,
    pub position: Position,
    pub message_index: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Question,
    Answer,
    Proposal,
    Report,
}

pub(super) struct Message {
    kind: Kind,
    text: String,
    attendance_link: Option<AttendanceLink>,
}

impl Message {
    pub(super) fn display(kind: Kind, text: &str, language: Language) -> Self {
        let text = if has_private_input(text) {
            language
                .text("Private details hidden.", "أُخفيت التفاصيل الخاصة.")
                .into()
        } else {
            text.chars()
                .filter(|ch| !ch.is_control() || matches!(ch, '\n' | '\t'))
                .collect()
        };
        Self {
            kind,
            text,
            attendance_link: None,
        }
    }

    pub(super) fn answer(
        text: &str,
        language: Language,
        attendance_link: Option<AttendanceLink>,
    ) -> Self {
        Self {
            attendance_link,
            ..Self::display(Kind::Answer, text, language)
        }
    }

    fn json(&self, at: &str) -> Value {
        let mut message = json!({"kind": self.kind, "text": self.text, "at": at});
        if let Some(link) = &self.attendance_link {
            message["attendanceLink"] = json!(link);
        }
        message
    }
}

pub(super) struct Chat<'a> {
    session: &'a BrowserSession,
    id: String,
    fingerprint: Vec<u8>,
}

impl<'a> Chat<'a> {
    pub(super) fn new(session: &'a BrowserSession, id: &str) -> Self {
        Self {
            session,
            id: id.to_ascii_lowercase(),
            fingerprint: session.access.chat_fingerprint(),
        }
    }

    /// Serializes mutations across replicas without holding an account or chat row
    /// lock when a confirmation dispatch needs the account's normal write locks.
    async fn lock(&self, tx: &Transaction<'_>) -> HttpResult<()> {
        let locked: bool = tx
            .query_one(
                "SELECT pg_try_advisory_xact_lock(hashtextextended('wartaq-assistant-chat:' || $1, 0))",
                &[&self.id],
            )
            .await
            .map_err(unavailable)?
            .get(0);
        locked.then_some(()).ok_or(StatusCode::CONFLICT)
    }

    async fn visible(&self, tx: &Transaction<'_>, columns: &str) -> HttpResult<Option<Row>> {
        tx.query_opt(
            &format!("SELECT {columns} FROM public.assistant_chats WHERE {ACCESS} AND id = $4::text::uuid"),
            &[&self.session.user_id, &self.fingerprint, &self.session.access.teacher_scope(), &self.id],
        )
        .await
        .map_err(unavailable)
    }

    async fn ensure_unused(&self, tx: &Transaction<'_>) -> HttpResult<()> {
        let exists = tx
            .query_opt(
                "SELECT 1 FROM public.assistant_chats WHERE id = $1::text::uuid",
                &[&self.id],
            )
            .await
            .map_err(unavailable)?
            .is_some();
        if exists {
            return Err(StatusCode::NOT_FOUND);
        }
        Ok(())
    }

    async fn ensure_capacity(&self, tx: &Transaction<'_>) -> HttpResult<()> {
        let count: i64 = tx
            .query_one(
                &format!("SELECT count(*) FROM public.assistant_chats WHERE {ACCESS}"),
                &[
                    &self.session.user_id,
                    &self.fingerprint,
                    &self.session.access.teacher_scope(),
                ],
            )
            .await
            .map_err(unavailable)?
            .get(0);
        (count < SAVED_CHATS_LIMIT)
            .then_some(())
            .ok_or(StatusCode::TOO_MANY_REQUESTS)
    }

    pub(super) async fn start(
        &self,
        tx: &Transaction<'_>,
        revision: Option<i32>,
        private: bool,
    ) -> HttpResult<(Option<Position>, Context, Option<AttendanceLink>)> {
        self.lock(tx).await?;
        revalidate(tx, self.session).await?;
        let row = self
            .visible(
                tx,
                "revision, turn_serial, archived, context, octet_length(messages::text) AS bytes,
                 CASE WHEN messages->-1->>'kind' = 'answer'
                      THEN messages->-1->'attendanceLink' END AS attendance_link,
                 COALESCE(
                     messages->-1->>'kind' = 'answer'
                     AND messages->-2->>'kind' = 'question'
                     AND messages->-2->'text' = COALESCE(
                         context->'turns'->-1->'question', context->'turns'->-1
                     ), false
                 ) AS current_context",
            )
            .await?;
        let Some(row) = row else {
            if revision.is_some_and(|revision| revision > 0) {
                return Err(StatusCode::NOT_FOUND);
            }
            self.ensure_unused(tx).await?;
            if !private {
                self.ensure_capacity(tx).await?;
            }
            return Ok((None, Context::default(), None));
        };
        let stored = Position::from_row(&row);
        check_active(&row, revision)?;
        let (context, previous_link) = if private {
            (Context::default(), None)
        } else {
            let bytes: i32 = row.get("bytes");
            if bytes > TRANSCRIPT_LIMIT - TURN_STORAGE_RESERVE {
                return Err(StatusCode::TOO_MANY_REQUESTS);
            }
            let mut context: Context =
                serde_json::from_value(row.get("context")).map_err(unavailable)?;
            let saved_link: Option<Value> = row.get("attendance_link");
            let has_link = saved_link.is_some();
            let previous_link = saved_link.and_then(|value| serde_json::from_value(value).ok());
            // Legacy context can outlive a help reply or decision. Only recover it
            // if it represents the latest completed question and answer.
            if !row.get::<_, bool>("current_context") || (has_link && previous_link.is_none()) {
                context.block_legacy_attendance_link();
            }
            (context, previous_link)
        };
        let changed = tx
            .query_one(
                &format!(
                    "UPDATE public.assistant_chats SET turn_serial = turn_serial + 1
                 WHERE {ACCESS} AND id = $4::text::uuid AND turn_serial = $5
                 RETURNING revision, turn_serial"
                ),
                &[
                    &self.session.user_id,
                    &self.fingerprint,
                    &self.session.access.teacher_scope(),
                    &self.id,
                    &stored.serial,
                ],
            )
            .await
            .map_err(unavailable)?;
        Ok((Some(Position::from_row(&changed)), context, previous_link))
    }

    async fn ensure_current(&self, tx: &Transaction<'_>, position: Position) -> HttpResult<()> {
        let row = self
            .visible(tx, "revision, turn_serial, archived")
            .await?
            .ok_or(StatusCode::NOT_FOUND)?;
        check_active(&row, Some(position.revision))?;
        if Position::from_row(&row) != position {
            return Err(StatusCode::CONFLICT);
        }
        Ok(())
    }

    pub(super) async fn begin_decision(
        &self,
        tx: &Transaction<'_>,
        revision: Option<i32>,
    ) -> HttpResult<Position> {
        self.lock(tx).await?;
        let row = self
            .visible(tx, "revision, turn_serial, archived")
            .await?
            .ok_or(StatusCode::NOT_FOUND)?;
        check_active(&row, revision)?;
        Ok(Position::from_row(&row))
    }

    pub(super) async fn finish_ask(
        &self,
        tx: &Transaction<'_>,
        position: Option<Position>,
        saved: Option<([Message; 2], &Context)>,
    ) -> HttpResult<Option<SavedAsk>> {
        self.lock(tx).await?;
        revalidate(tx, self.session).await?;
        if let Some(position) = position {
            self.ensure_current(tx, position).await?;
        } else {
            if self.visible(tx, "id").await?.is_some() {
                return Err(StatusCode::CONFLICT);
            }
            self.ensure_unused(tx).await?;
        }
        let Some((messages, context)) = saved else {
            return Ok(None);
        };
        let context = bounded_context(context)?;
        let preview = single_line(&messages[1].text, PREVIEW_LIMIT);
        let row = if let Some(position) = position {
            self.append(tx, position, &messages, &preview, Some(&context))
                .await?
        } else {
            // Different replicas can finish new chats for the same account at once.
            // Serialize only the final count and insert, never the model request.
            tx.query_one(
                "SELECT pg_advisory_xact_lock(hashtextextended('wartaq-assistant-owner:' || $1, 0))",
                &[&self.session.user_id],
            )
            .await
            .map_err(unavailable)?;
            self.ensure_capacity(tx).await?;
            let title = single_line(&messages[0].text, TITLE_LIMIT);
            let data = transcript(tx, &messages).await?;
            tx.query_one(
                &format!("INSERT INTO public.assistant_chats
                  (id, owner_user_id, owner_account_id, access_fingerprint, teacher_scope,
                   title, preview, messages, context)
                  VALUES ($4::text::uuid, $1::text::uuid, $1, $2, $3::text[]::uuid[], $5, $6, $7, $8)
                  RETURNING {SUMMARY}, turn_serial, jsonb_array_length(messages) - 1 AS message_index"),
                &[&self.session.user_id, &self.fingerprint, &self.session.access.teacher_scope(),
                  &self.id, &title, &preview, &data, &context],
            )
            .await
            .map_err(unavailable)?
        };
        revalidate(tx, self.session).await?;
        Ok(Some(SavedAsk {
            summary: Summary::from(&row),
            position: Position::from_row(&row),
            message_index: row.get("message_index"),
        }))
    }

    pub(super) async fn finish_decision(
        &self,
        tx: &Transaction<'_>,
        position: Position,
        message: Message,
    ) -> HttpResult<Summary> {
        revalidate(tx, self.session).await?;
        let preview = single_line(&message.text, PREVIEW_LIMIT);
        let row = self
            .append(tx, position, &[message], &preview, None)
            .await?;
        revalidate(tx, self.session).await?;
        Ok(Summary::from(&row))
    }

    async fn append(
        &self,
        tx: &Transaction<'_>,
        position: Position,
        messages: &[Message],
        preview: &str,
        context: Option<&Value>,
    ) -> HttpResult<Row> {
        let data = transcript(tx, messages).await?;
        tx.query_opt(
            &format!(
                "UPDATE public.assistant_chats SET messages = messages || $7::jsonb,
               context = coalesce($8, context), preview = $9, updated_at = clock_timestamp(),
               teacher_scope = $3::text[]::uuid[], revision = revision + 1
             WHERE {ACCESS} AND id = $4::text::uuid AND revision = $5 AND turn_serial = $6
               AND NOT archived
             RETURNING {SUMMARY}, turn_serial, jsonb_array_length(messages) - 1 AS message_index"
            ),
            &[
                &self.session.user_id,
                &self.fingerprint,
                &self.session.access.teacher_scope(),
                &self.id,
                &position.revision,
                &position.serial,
                &data,
                &context,
                &preview,
            ],
        )
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::CONFLICT)
    }

    async fn change(
        &self,
        tx: &Transaction<'_>,
        revision: i32,
        mutation: Mutation<'_>,
    ) -> HttpResult<Output> {
        self.lock(tx).await?;
        revalidate(tx, self.session).await?;
        let row = self
            .visible(tx, "revision")
            .await?
            .ok_or(StatusCode::NOT_FOUND)?;
        if row.get::<_, i32>("revision") != revision {
            return Err(StatusCode::CONFLICT);
        }
        let (set, value): (&str, Option<&(dyn tokio_postgres::types::ToSql + Sync)>) =
            match &mutation {
                Mutation::Rename(title) => ("title = $6", Some(title)),
                Mutation::Pin(pinned) => ("pinned = $6", Some(pinned)),
                Mutation::Archive(archived) => ("archived = $6", Some(archived)),
                Mutation::Delete => (
                    "access_fingerprint = NULL, teacher_scope = '{}'::uuid[], title = '',
                     preview = '', messages = '[]', context = NULL, pinned = false, archived = false",
                    None,
                ),
            };
        let scope = self.session.access.teacher_scope();
        let mut params: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = vec![
            &self.session.user_id,
            &self.fingerprint,
            &scope,
            &self.id,
            &revision,
        ];
        params.extend(value);
        let row = tx
            .query_opt(
                &format!(
                    "UPDATE public.assistant_chats SET {set}, revision = revision + 1
                 WHERE {ACCESS} AND id = $4::text::uuid AND revision = $5
                 RETURNING {SUMMARY}"
                ),
                &params,
            )
            .await
            .map_err(unavailable)?
            .ok_or(StatusCode::CONFLICT)?;
        revalidate(tx, self.session).await?;
        Ok(match mutation {
            Mutation::Delete => Output::Deleted { deleted: true },
            _ => Output::Changed {
                chat: Summary::from(&row),
            },
        })
    }
}

enum Mutation<'a> {
    Rename(&'a str),
    Pin(bool),
    Archive(bool),
    Delete,
}

pub(super) async fn manage(
    tx: &mut Transaction<'_>,
    session: &BrowserSession,
    input: Input,
) -> HttpResult<Output> {
    match input {
        Input::List {} => {
            revalidate(tx, session).await?;
            let chats = tx
                .query(
                    &format!(
                        "SELECT {SUMMARY} FROM public.assistant_chats WHERE {ACCESS}
                 ORDER BY pinned DESC, assistant_chats.updated_at DESC, assistant_chats.id"
                    ),
                    &[
                        &session.user_id,
                        &session.access.chat_fingerprint(),
                        &session.access.teacher_scope(),
                    ],
                )
                .await
                .map_err(unavailable)?;
            revalidate(tx, session).await?;
            Ok(Output::List {
                chats: chats.iter().map(Summary::from).collect(),
            })
        }
        Input::Open { conversation_id } => {
            revalidate(tx, session).await?;
            let row = Chat::new(session, &conversation_id)
                .visible(tx, &format!("{SUMMARY}, messages"))
                .await?
                .ok_or(StatusCode::NOT_FOUND)?;
            let mut messages = row.get("messages");
            quality::attach(tx, &conversation_id, &mut messages).await;
            revalidate(tx, session).await?;
            Ok(Output::Open {
                chat: Summary::from(&row),
                messages,
            })
        }
        Input::Rename {
            conversation_id,
            revision,
            title,
        } => {
            Chat::new(session, &conversation_id)
                .change(tx, revision, Mutation::Rename(title.trim()))
                .await
        }
        Input::Pin {
            conversation_id,
            revision,
            pinned,
        } => {
            Chat::new(session, &conversation_id)
                .change(tx, revision, Mutation::Pin(pinned))
                .await
        }
        Input::Archive {
            conversation_id,
            revision,
            archived,
        } => {
            Chat::new(session, &conversation_id)
                .change(tx, revision, Mutation::Archive(archived))
                .await
        }
        Input::Delete {
            conversation_id,
            revision,
        } => {
            Chat::new(session, &conversation_id)
                .change(tx, revision, Mutation::Delete)
                .await
        }
    }
}

pub(super) async fn revalidate(tx: &Transaction<'_>, session: &BrowserSession) -> HttpResult<()> {
    session
        .authorize(tx)
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::UNAUTHORIZED)?;
    Ok(())
}

fn check_active(row: &Row, revision: Option<i32>) -> HttpResult<()> {
    if row.get::<_, bool>("archived")
        || revision.is_some_and(|revision| revision != row.get::<_, i32>("revision"))
    {
        return Err(StatusCode::CONFLICT);
    }
    Ok(())
}

fn single_line(text: &str, max: usize) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

fn bounded_context(context: &Context) -> HttpResult<Value> {
    // PostgreSQL's JSONB text includes extra separators in its size calculation.
    let bytes = serde_json::to_vec(context).map_err(unavailable)?;
    if bytes.len() > STATE_LIMIT - 1024 {
        serde_json::to_value(Context::default()).map_err(unavailable)
    } else {
        serde_json::from_slice(&bytes).map_err(unavailable)
    }
}

async fn transcript(tx: &Transaction<'_>, messages: &[Message]) -> HttpResult<Value> {
    let at: String = tx.query_one(
        r#"SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#,
        &[],
    ).await.map_err(unavailable)?.get(0);
    Ok(Value::Array(
        messages.iter().map(|message| message.json(&at)).collect(),
    ))
}
