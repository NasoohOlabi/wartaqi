use std::sync::Mutex;

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use wartaq_agent::{
    Agent as Harness, Backend, Confirmation, Context, Draft, Observation, Reply, Tool,
};

use crate::{
    auth::{Access, Auth, RequestFailure, Result, hex_digest, nonce},
    mcp::Mcp,
    screens::{Button, Screen},
    storage::now,
    worker::{Action, Language},
};

mod settings;
#[cfg(test)]
mod tests;

const CONTEXT_TTL: i64 = 30 * 60_000;
const APPROVAL_TTL: i64 = 10 * 60_000;
static STATE: Mutex<()> = Mutex::new(());

pub(crate) struct Agent(Harness);

#[derive(Deserialize, Serialize)]
pub(crate) struct AnswerFeedback {
    pub(crate) grant: String,
    pub(crate) intent: String,
    pub(crate) signal: String,
    pub(crate) locale: Language,
}

#[derive(Serialize)]
struct QualityEvent {
    message: &'static str,
    channel: &'static str,
    #[serde(flatten)]
    observation: Observation,
}

impl QualityEvent {
    fn new(observation: Observation) -> Self {
        Self {
            message: "wartaq_assistant_quality",
            channel: "telegram",
            observation,
        }
    }

    fn log(self) {
        if let Ok(line) = serde_json::to_string(&self) {
            eprintln!("{line}");
        }
    }
}

#[derive(Serialize, Deserialize)]
struct BoundContext {
    grant: String,
    context: Context,
}

#[derive(Serialize, Deserialize)]
struct Pending {
    handle: String,
    grant: String,
    epoch: String,
    draft: Draft,
    lang: Language,
}

#[derive(Deserialize, Serialize)]
struct LegacyReceipt {
    handle: String,
    user: u64,
    message: i32,
}

#[derive(Deserialize)]
struct LegacyPending {
    #[serde(flatten)]
    receipt: LegacyReceipt,
    chat: String,
    grant: String,
    epoch: String,
    #[serde(flatten)]
    draft: Draft,
    lang: Language,
}

#[derive(Clone, Copy)]
enum ApprovalBinding {
    Native,
    Legacy { user: u64, message: i32 },
}

impl ApprovalBinding {
    fn key(self, kind: &str, chat: &str) -> String {
        match self {
            Self::Native => key(kind, chat),
            Self::Legacy { .. } => legacy_key(kind, chat),
        }
    }

    fn receipt(self, handle: &str) -> Value {
        match self {
            Self::Native => json!(handle),
            Self::Legacy { user, message } => {
                json!({"handle": handle, "user": user, "message": message})
            }
        }
    }
}

struct TelegramBackend<'a> {
    auth: &'a Auth,
    access: Option<Access>,
    catalog_state: Mutex<CatalogState>,
    chat: &'a str,
    grant: String,
    epoch_key: String,
    epoch: &'a str,
}

impl TelegramBackend<'_> {
    fn mcp<'a>(&'a self, access: &'a Access) -> Mcp<'a> {
        Mcp::new(&self.auth.http, &self.auth.origin, access)
    }

    fn finish(&self) -> Result<()> {
        match &*self
            .catalog_state
            .lock()
            .map_err(|_| "agent catalog lock failed")?
        {
            CatalogState::Denied => return Err(SignInRequired.into()),
            CatalogState::Unavailable => return Err("agent catalog unavailable".into()),
            _ => (),
        }
        self.current()
    }
}

enum CatalogState {
    Verified(Vec<Tool>),
    Live,
    Denied,
    Unavailable,
}

#[derive(Debug)]
pub(crate) struct SignInRequired;

impl std::fmt::Display for SignInRequired {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Wartaq sign-in required")
    }
}

impl std::error::Error for SignInRequired {}

pub(crate) struct AssistantAccess {
    access: Access,
    catalog: Vec<Tool>,
}

impl AssistantAccess {
    pub(crate) async fn verify(auth: &Auth, chat: &str) -> Result<Self> {
        let access = match auth.access(chat).await {
            Err(error)
                if error.downcast_ref::<RequestFailure>().is_some_and(|error| {
                    matches!(error.0, StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED)
                }) && !auth.linked(chat)? =>
            {
                return Err(SignInRequired.into());
            }
            result => result?.ok_or(SignInRequired)?,
        };
        let catalog = live_catalog(auth, &access).await?;
        check_access(auth, chat, &fingerprint(&access))?;
        Ok(Self { access, catalog })
    }

    pub(crate) async fn recheck(&self, auth: &Auth, chat: &str) -> Result<()> {
        let grant = fingerprint(&self.access);
        check_access(auth, chat, &grant)?;
        live_catalog(auth, &self.access).await?;
        check_access(auth, chat, &grant)
    }
}

async fn live_catalog(auth: &Auth, access: &Access) -> Result<Vec<Tool>> {
    let result = match access {
        Access::Student(token) => auth
            .phone::<Value>(json!({"action":"assistant-access","token":token}))
            .await
            .and_then(|reply| {
                if reply["ok"] != true {
                    return Err(SignInRequired.into());
                }
                Ok(vec![Tool {
                    name: "get_my_attendance".into(),
                    description: "View your own attendance".into(),
                    input_schema: json!({"type": "object", "properties": {}, "additionalProperties": false}),
                }])
            }),
        access => Mcp::new(&auth.http, &auth.origin, access).catalog().await,
    };
    match result {
        Err(error)
            if error.downcast_ref::<RequestFailure>().is_some_and(|error| {
                matches!(error.0, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
            }) =>
        {
            Err(SignInRequired.into())
        }
        Ok(catalog) if catalog.is_empty() => Err(SignInRequired.into()),
        result => result,
    }
}

impl Backend for TelegramBackend<'_> {
    fn current(&self) -> Result<()> {
        current_at(
            self.auth,
            self.chat,
            &self.epoch_key,
            self.epoch,
            &self.grant,
        )
    }

    async fn catalog(&self) -> Result<Vec<Tool>> {
        // The worker verifies access before any help. Reuse that catalog once, then check live.
        {
            let mut state = self
                .catalog_state
                .lock()
                .map_err(|_| "agent catalog lock failed")?;
            // A deadline can cancel the request. Report it as unavailable in that case.
            match std::mem::replace(&mut *state, CatalogState::Unavailable) {
                CatalogState::Verified(tools) => {
                    *state = CatalogState::Live;
                    return Ok(tools);
                }
                CatalogState::Denied => {
                    *state = CatalogState::Denied;
                    return Err(SignInRequired.into());
                }
                CatalogState::Unavailable => return Err("agent catalog unavailable".into()),
                CatalogState::Live => (),
            }
        }
        let result = live_catalog(self.auth, self.access.as_ref().ok_or(SignInRequired)?).await;
        *self
            .catalog_state
            .lock()
            .map_err(|_| "agent catalog lock failed")? = match &result {
            Ok(_) => CatalogState::Live,
            Err(error) if error.is::<SignInRequired>() => CatalogState::Denied,
            Err(_) => CatalogState::Unavailable,
        };
        result
    }

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        match self.access.as_ref().ok_or("agent access unavailable")? {
            Access::Student(token) if name == "get_my_attendance" => {
                self.auth
                    .phone(json!({"action":"attendance","token":token}))
                    .await
            }
            Access::Student(_) => Err("agent student tool denied".into()),
            access => self.mcp(access).call(name, args).await,
        }
    }
}

#[derive(Debug)]
struct ApprovalAlreadyConsumed;

impl std::fmt::Display for ApprovalAlreadyConsumed {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("approval was already consumed")
    }
}

impl std::error::Error for ApprovalAlreadyConsumed {}

impl Agent {
    pub(crate) fn from_env() -> Result<Self> {
        Ok(Self(Harness::from_env()?))
    }

    #[cfg(test)]
    pub(crate) fn without_model() -> Self {
        Self(Harness::without_model())
    }

    #[cfg(test)]
    pub(crate) fn with_fixture(address: std::net::SocketAddr) -> Result<Self> {
        Ok(Self(Harness::with_openai_fixture(address, "synthetic")?))
    }

    pub(crate) fn invalidate(auth: &Auth, chat: &str) -> Result<()> {
        let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
        invalidate(auth, chat)
    }

    pub(crate) async fn respond(
        &self,
        auth: &Auth,
        chat: &str,
        question: &str,
        lang: Language,
        worker_epoch: &str,
        verified: AssistantAccess,
    ) -> Result<(Screen, Option<AnswerFeedback>)> {
        let epoch = nonce::<18>()?;
        let epoch_key = key("epoch", chat);
        {
            let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
            if auth
                .get::<String>(&format!("assistant-epoch:{chat}"))?
                .as_deref()
                != Some(worker_epoch)
            {
                return Err("agent turn cancelled".into());
            }
            auth.store.replace(
                &[
                    &key("pending", chat),
                    &legacy_key("pending", chat),
                    &legacy_key("epoch", chat),
                ],
                &[(&epoch_key, &json!(epoch), now()? + CONTEXT_TTL)],
            )?;
        }
        let AssistantAccess { access, catalog } = verified;
        let grant = fingerprint(&access);
        let backend = TelegramBackend {
            auth,
            grant: grant.clone(),
            access: Some(access),
            catalog_state: Mutex::new(CatalogState::Verified(catalog)),
            chat,
            epoch_key,
            epoch: &epoch,
        };
        // Keep the environment-configured harness when the settings route is unavailable.
        let configured = if self.0.openai_selection().is_some() {
            settings::read(auth)
                .await
                .and_then(|selection| self.0.with_openai_selection(&selection).ok())
        } else {
            None
        };
        let harness = configured.as_ref().unwrap_or(&self.0);
        let mut context = load_context(auth, chat, &grant)?;
        let original = context.clone();
        let wartaq_agent::TurnOutcome {
            reply,
            observation,
            language: lang,
        } = harness.turn(&backend, question, lang, &mut context).await?;
        if let Some(selection) = harness.openai_selection() {
            settings::report_usage(auth, &selection, &observation);
        }
        let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
        backend.finish()?;
        let feedback = if !wartaq_agent::has_private_input(question) {
            let feedback = matches!(
                reply,
                Reply::Answer(_) | Reply::Widget { .. } | Reply::Guidance { .. }
            )
            .then(|| AnswerFeedback {
                grant: grant.clone(),
                intent: observation.intent.clone(),
                signal: observation.signal.clone(),
                locale: lang,
            });
            QualityEvent::new(observation).log();
            feedback
        } else {
            None
        };
        if context == original
            && let Reply::Answer(text) | Reply::Widget { text, .. } = reply
        {
            return Ok((screen(text), feedback));
        }
        let context = serde_json::to_value(BoundContext {
            grant: grant.clone(),
            context,
        })?;
        let context_key = key("context", chat);
        let expiry = now()?;
        match reply {
            Reply::Guidance { telegram, .. } => {
                auth.store
                    .set(&context_key, &context, expiry + CONTEXT_TTL)?;
                Ok((screen(telegram), feedback))
            }
            Reply::Answer(text) | Reply::Widget { text, .. } => {
                auth.store
                    .set(&context_key, &context, expiry + CONTEXT_TTL)?;
                Ok((screen(text), feedback))
            }
            Reply::Report(bytes) => {
                auth.store
                    .set(&context_key, &context, expiry + CONTEXT_TTL)?;
                let mut answer = screen(lang.text("Course report", "تقرير الدورة"));
                answer.document = Some(("course-report.xlsx".into(), bytes));
                Ok((answer, None))
            }
            Reply::Approval { text, draft } => {
                let handle = nonce::<18>()?;
                let pending = serde_json::to_value(Pending {
                    handle: handle.clone(),
                    grant,
                    epoch,
                    draft,
                    lang,
                })?;
                auth.store.replace(
                    &[],
                    &[
                        (&context_key, &context, expiry + CONTEXT_TTL),
                        (&key("pending", chat), &pending, expiry + APPROVAL_TTL),
                    ],
                )?;
                diagnostic("proposed");
                let mut answer = screen(text);
                answer.rows = vec![vec![
                    Button::Choice(
                        lang.text("Confirm", "تأكيد").into(),
                        Action::new("agent_confirm").arg("approval", handle.clone()),
                    ),
                    Button::Choice(
                        lang.text("Cancel", "إلغاء").into(),
                        Action::new("agent_cancel").arg("approval", handle),
                    ),
                ]];
                Ok((answer, None))
            }
        }
    }

    pub(crate) async fn cancel(
        &self,
        auth: &Auth,
        chat: &str,
        action: &Action,
        lang: Language,
    ) -> Result<Screen> {
        let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
        let Some(pending) = matching_pending(auth, chat, action)? else {
            return receipt_reply(
                auth,
                chat,
                action.value("approval"),
                lang,
                ApprovalBinding::Native,
            );
        };
        invalidate(auth, chat)?;
        diagnostic("cancelled");
        Ok(screen(pending.lang.text("Cancelled.", "تم الإلغاء.")))
    }

    pub(crate) async fn confirm(
        &self,
        auth: &Auth,
        chat: &str,
        action: &Action,
        lang: Language,
    ) -> Result<Screen> {
        let binding = ApprovalBinding::Native;
        let pending = {
            let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
            let Some(pending) = matching_pending(auth, chat, action)? else {
                return receipt_reply(auth, chat, action.value("approval"), lang, binding);
            };
            pending
        };
        self.submit(auth, chat, pending, binding).await
    }

    pub(crate) async fn legacy_callback(
        &self,
        auth: &Auth,
        chat: &str,
        user: u64,
        message: i32,
        data: &str,
        lang: Language,
    ) -> Result<Screen> {
        let Some((decision, handle)) = data
            .strip_prefix("agent:")
            .and_then(|data| data.split_once(':'))
        else {
            return Ok(screen(expired(lang)));
        };
        if !matches!(decision, "c" | "x")
            || handle.len() != 24
            || !handle
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            || chat.parse::<u64>() != Ok(user)
            || message <= 0
        {
            return Ok(screen(expired(lang)));
        }
        let binding = ApprovalBinding::Legacy { user, message };
        let pending = {
            let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
            let receipt = binding.receipt(handle);
            let key = binding.key("pending", chat);
            let pending = auth
                .get::<LegacyPending>(&key)
                .ok()
                .flatten()
                .filter(|pending| {
                    pending.chat == chat
                        && pending.receipt.handle == handle
                        && pending.receipt.user == user
                        && pending.receipt.message == message
                });
            let already_dispatched =
                auth.store.get(&binding.key("receipt", chat))? == Some(receipt);
            let Some(pending) = pending.filter(|_| !already_dispatched) else {
                return receipt_reply(auth, chat, handle, lang, binding);
            };
            if decision == "x" {
                invalidate(auth, chat)?;
                diagnostic("cancelled");
                return Ok(screen(pending.lang.text("Cancelled.", "تم الإلغاء.")));
            }
            Pending {
                handle: handle.into(),
                grant: pending.grant,
                epoch: pending.epoch,
                draft: pending.draft,
                lang: pending.lang,
            }
        };
        self.submit(auth, chat, pending, binding).await
    }

    async fn submit(
        &self,
        auth: &Auth,
        chat: &str,
        pending: Pending,
        binding: ApprovalBinding,
    ) -> Result<Screen> {
        let Pending {
            handle,
            grant,
            epoch,
            draft,
            lang,
        } = pending;
        let backend = TelegramBackend {
            auth,
            access: auth.current_access(chat)?,
            catalog_state: Mutex::new(CatalogState::Live),
            chat,
            epoch_key: binding.key("epoch", chat),
            epoch: &epoch,
            grant,
        };
        let receipt = binding.key("receipt", chat);
        let identity = binding.receipt(&handle);
        let result = self
            .0
            .confirm_with_receipt(&backend, draft, || {
                let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
                backend.current()?;
                let pending_key = binding.key("pending", chat);
                let saved = auth.store.get(&pending_key)?;
                let same_approval = saved.as_ref().is_some_and(|saved| match binding {
                    ApprovalBinding::Native => saved["handle"] == identity,
                    ApprovalBinding::Legacy { .. } => {
                        saved["handle"] == identity["handle"]
                            && saved["user"] == identity["user"]
                            && saved["message"] == identity["message"]
                    }
                });
                if !same_approval || auth.store.get(&receipt)? == Some(identity.clone()) {
                    return Err(ApprovalAlreadyConsumed.into());
                }
                auth.store.replace(
                    &[&pending_key],
                    &[(&receipt, &identity, now()? + APPROVAL_TTL)],
                )?;
                diagnostic("dispatched");
                Ok(())
            })
            .await;
        let confirmation = match result {
            Err(error) if error.is::<ApprovalAlreadyConsumed>() => {
                return receipt_reply(auth, chat, &handle, lang, binding);
            }
            result => result?,
        };
        match confirmation {
            Confirmation::Unavailable => diagnostic("approval_unavailable"),
            Confirmation::AccessChanged => diagnostic("scope_changed"),
            Confirmation::Uncertain => diagnostic("uncertain"),
            Confirmation::Conflict { .. }
            | Confirmation::Saved
            | Confirmation::SheetReadback { .. } => {
                let _guard = STATE.lock().map_err(|_| "agent state lock failed")?;
                if auth.store.get(&receipt)? == Some(identity) {
                    auth.store.delete(&receipt)?;
                }
                diagnostic(match confirmation {
                    Confirmation::Saved => "submitted",
                    Confirmation::SheetReadback { .. } => "verified_readback",
                    _ => "conflict",
                });
            }
        }
        Ok(screen(confirmation.text(lang)))
    }
}

fn matching_pending(auth: &Auth, chat: &str, action: &Action) -> Result<Option<Pending>> {
    Ok(auth
        .get::<Pending>(&key("pending", chat))?
        .filter(|pending| pending.handle == action.value("approval")))
}

fn receipt_reply(
    auth: &Auth,
    chat: &str,
    handle: &str,
    lang: Language,
    binding: ApprovalBinding,
) -> Result<Screen> {
    Ok(screen(
        if auth.store.get(&binding.key("receipt", chat))? == Some(binding.receipt(handle)) {
            uncertain(lang)
        } else {
            expired(lang).into()
        },
    ))
}

fn load_context(auth: &Auth, chat: &str, grant: &str) -> Result<Context> {
    let saved = auth.get::<BoundContext>(&key("context", chat))?;
    let saved = saved.filter(|saved| saved.grant == grant).or_else(|| {
        auth.get::<BoundContext>(&legacy_key("context", chat))
            .ok()
            .flatten()
            .filter(|saved| saved.grant == grant)
    });
    Ok(saved.map(|saved| saved.context).unwrap_or_default())
}

fn invalidate(auth: &Auth, chat: &str) -> Result<()> {
    auth.store.replace(
        &[
            &key("epoch", chat),
            &key("context", chat),
            &key("pending", chat),
            &legacy_key("epoch", chat),
            &legacy_key("context", chat),
            &legacy_key("pending", chat),
        ],
        &[],
    )
}

fn key(kind: &str, chat: &str) -> String {
    format!("native-agent-{kind}:{chat}")
}

fn legacy_key(kind: &str, chat: &str) -> String {
    format!("agent-{kind}:{chat}")
}

fn current_at(auth: &Auth, chat: &str, key: &str, epoch: &str, grant: &str) -> Result<()> {
    if auth.get::<String>(key)?.as_deref() != Some(epoch) {
        return Err("agent turn cancelled".into());
    }
    check_access(auth, chat, grant)
}

pub(crate) fn check_access(auth: &Auth, chat: &str, grant: &str) -> Result<()> {
    if auth
        .current_access(chat)?
        .as_ref()
        .is_some_and(|access| fingerprint(access) == grant)
    {
        Ok(())
    } else {
        Err(SignInRequired.into())
    }
}

fn fingerprint(access: &Access) -> String {
    let (kind, token) = match access {
        Access::Student(token) => ("student", token),
        Access::Teacher { token, .. } => ("teacher", token),
        Access::OAuth(token) => ("oauth", token),
    };
    hex_digest(format!("{kind}:{token}").as_bytes())
}

fn screen(text: impl Into<String>) -> Screen {
    Screen {
        text: text.into(),
        rows: vec![],
        prompt: None,
        document: None,
    }
}

fn diagnostic(outcome: &'static str) {
    eprintln!(
        "{}",
        json!({"message": "telegram_agent", "outcome": outcome})
    );
}

fn expired(lang: Language) -> &'static str {
    lang.text(
        "This approval has expired. Use /menu.",
        "انتهت صلاحية التأكيد. استخدم /menu.",
    )
}

fn uncertain(lang: Language) -> std::borrow::Cow<'static, str> {
    Confirmation::Uncertain.text(lang)
}
