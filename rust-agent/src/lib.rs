use std::{collections::HashSet, future::Future, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::time::Instant;
use unicode_normalization::UnicodeNormalization;

mod attendance;
mod copy;
mod intent;
mod model;
mod observation;
mod openai;
mod report;
mod schema;
mod tools;

#[cfg(test)]
mod tests;

pub use observation::Observation;
pub use openai::{OpenAiSelection, openai_options};

use intent::requests_write;
use observation::{Recorder, Signal};
use tools::{Allowed, Labels, Name};

const TURN_LIMIT: Duration = Duration::from_secs(30);
const MODEL_TURN_LIMIT: Duration = Duration::from_secs(90);
const AUTH_RESERVE: Duration = Duration::from_secs(2);
const FALLBACK_RESERVE: Duration = Duration::from_secs(4);
const MAX_TURNS: usize = 4;
const MAX_LABELS: usize = 100;
const MAX_QUESTION: usize = 1000;
const MAX_PRIOR_ANSWER: usize = 1200;
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_input_schema")]
    pub input_schema: Value,
}

fn default_input_schema() -> Value {
    serde_json::json!({"type":"object"})
}

/// A fixed Wartaq tool dispatcher scoped to the current signed-in identity.
pub trait Backend: Sync {
    fn current(&self) -> Result<()>;
    fn catalog(&self) -> impl Future<Output = Result<Vec<Tool>>> + Send;
    /// Return the unwrapped successful tool result. Recheck server-side access on dispatch.
    fn call(&self, name: &str, args: Value) -> impl Future<Output = Result<Value>> + Send;
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    En,
    Ar,
}

impl Language {
    pub fn text<'a>(self, en: &'a str, ar: &'a str) -> &'a str {
        match self {
            Self::En => en,
            Self::Ar => ar,
        }
    }

    pub fn for_question(self, question: &str) -> Self {
        detect_language(question, self)
    }
}

#[derive(Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct Context {
    #[serde(deserialize_with = "deserialize_turns")]
    turns: Vec<String>,
    labels: Labels,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    attendance: Option<intent::Attendance>,
    #[serde(default, skip_serializing_if = "observation::false_value")]
    clarifying: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    prior_answers: Vec<PriorAnswer>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    catalog_names: Vec<Name>,
    #[serde(default, skip_serializing_if = "observation::false_value")]
    session_report_pending: bool,
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
struct PriorAnswer {
    question: String,
    answer: String,
}

fn safe_history_text(text: &str) -> bool {
    !text.trim().is_empty()
        && !has_private_input(text)
        && !matches(
            r"(?i)[<>{}\[\]]|&(?:lt|gt|#0*60|#x0*3c);|\b[0-9a-f]{8}[-‐‑–—]?[0-9a-f]{4}[-‐‑–—]?[0-9a-f]{4}[-‐‑–—]?[0-9a-f]{4}[-‐‑–—]?[0-9a-f]{12}\b|\b(?:[a-z][a-z0-9_]*id|identifier|uuid|id|password|passcode|token|secret|credential|credentials|api[ _-]?key)(?:\s*[:=]\s*|\s+is\s+)\S+|\b(?:id|identifier|uuid)\s+[0-9#]|\b[a-z0-9_-]{28,}\b|\b(?:postgres(?:ql)?|mysql|redis|file)://|\b(?:sk|pk|rk|whsec|xox[baprs])[-_][a-z0-9_-]+\b",
            text,
        )
}

fn deserialize_turns<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum SavedTurn {
        Question(String),
        Legacy { question: String },
    }
    Ok(Vec::<SavedTurn>::deserialize(input)?
        .into_iter()
        .map(|turn| match turn {
            SavedTurn::Question(question) | SavedTurn::Legacy { question } => question,
        })
        .collect())
}

impl Context {
    /// Keep short date and course-number replies in the discussion's language.
    pub fn response_language(&self, question: &str, fallback: Language) -> Language {
        let today = intent::damascus_date(chrono::Utc::now());
        let neutral_followup = |text: &str| {
            matches(r"^\p{Nd}+$", text.trim())
                || !matches(r"[\p{Arabic}&&\p{L}]", text) && intent::date_followup(text, today)
        };
        if neutral_followup(question)
            && let Some(previous) = self.turns.iter().rev().find(|text| {
                !neutral_followup(text) && matches(r"(?i)[a-z]{3}|[\p{Arabic}&&\p{L}]{3}", text)
            })
        {
            return fallback.for_question(previous);
        }
        fallback.for_question(question)
    }

    fn sanitize(&mut self) {
        self.turns.retain(|question| {
            question.encode_utf16().count() <= MAX_QUESTION && safe_history_text(question)
        });
        self.turns
            .drain(..self.turns.len().saturating_sub(MAX_TURNS));
        self.prior_answers.retain(|turn| {
            self.turns.contains(&turn.question)
                && turn.answer.encode_utf16().count() <= MAX_PRIOR_ANSWER
                && safe_history_text(&turn.answer)
                && bounded(&turn.answer, MAX_PRIOR_ANSWER) == turn.answer
        });
        self.prior_answers
            .drain(..self.prior_answers.len().saturating_sub(MAX_TURNS));
        let mut count = 0;
        self.labels.retain(|id, label| {
            let valid = count < MAX_LABELS && schema::uuid(id) && tools::safe_label(label);
            count += usize::from(valid);
            valid
        });
        if let Some(attendance) = &mut self.attendance {
            attendance.sanitize();
        }
    }

    fn remember_answer(&mut self, question: &str, answer: &str) {
        if safe_history_text(question) && safe_history_text(answer) {
            self.prior_answers.push(PriorAnswer {
                question: question.into(),
                answer: bounded(answer, MAX_PRIOR_ANSWER),
            });
        }
    }
}

/// An immutable proposal for the caller to store and bind to a single-use approval.
#[derive(Clone, Deserialize, Serialize)]
pub struct Draft {
    #[serde(alias = "tool")]
    name: Name,
    args: Value,
}

pub enum Reply {
    Answer(String),
    Approval { text: String, draft: Draft },
    InlineReport { text: String, html: String },
    Report(Vec<u8>),
}

pub struct Agent {
    model: Option<model::Model>,
    telegram_help: bool,
}

struct Turn<'a, B> {
    backend: &'a B,
    required_tools: HashSet<Name>,
    catalog_names: Vec<Name>,
    deadline: Instant,
    observation: Recorder,
}

impl<'a, B: Backend> Turn<'a, B> {
    fn new(backend: &'a B) -> Self {
        Self {
            backend,
            required_tools: HashSet::new(),
            catalog_names: Vec::new(),
            deadline: Instant::now() + TURN_LIMIT,
            observation: Recorder::new(),
        }
    }

    fn current(&self) -> Result<()> {
        self.backend.current()
    }

    async fn catalog(&self) -> Result<Vec<Allowed>> {
        self.current()?;
        let catalog = tokio::time::timeout_at(self.deadline, self.backend.catalog()).await??;
        self.current()?;
        if catalog.len() > 500 {
            return Err("agent tool catalog too large".into());
        }
        let mut names = HashSet::new();
        let mut allowed = Vec::new();
        for tool in catalog.into_iter().filter_map(Allowed::from_tool) {
            if !names.insert(tool.name) {
                return Err("duplicate agent tool definition".into());
            }
            allowed.push(tool);
        }
        if !self.catalog_names.is_empty() && catalog_names(&allowed) != self.catalog_names {
            return Err("agent role changed".into());
        }
        Ok(allowed)
    }

    async fn read(&mut self, tool: &Allowed, args: Value) -> Result<Value> {
        if tool.name.write() {
            return Err("agent read required".into());
        }
        self.current()?;
        tool.validate(&args)?;
        self.observation.record_tool(tool.name);
        let call = self.backend.call(tool.name.wire(), args);
        let result = match tokio::time::timeout_at(self.deadline, call).await {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => {
                self.observation.mark(Signal::Unavailable);
                return Err(error);
            }
            Err(error) => {
                self.observation.mark(Signal::Unavailable);
                return Err(error.into());
            }
        };
        self.current()?;
        self.required_tools.insert(tool.name);
        Ok(result)
    }

    async fn recheck(&self, draft: Option<&Draft>) -> Result<()> {
        // A grant can expire while the provider is thinking, even if it never
        // requests a tool. Recheck before returning an answer or retaining context.
        let fresh = self.catalog().await?;
        if fresh.is_empty()
            || !self
                .required_tools
                .iter()
                .all(|name| fresh.iter().any(|tool| tool.name == *name))
        {
            return Err("agent role changed".into());
        }
        if let Some(draft) = draft {
            draft.validate(&fresh)?;
        }
        self.current()
    }
}

fn catalog_names(catalog: &[Allowed]) -> Vec<Name> {
    let mut names: Vec<_> = catalog.iter().map(|tool| tool.name).collect();
    names.sort_unstable_by_key(|name| name.wire());
    names
}

impl Draft {
    fn validate(&self, catalog: &[Allowed]) -> Result<()> {
        catalog
            .iter()
            .find(|tool| tool.name == self.name && tool.name.write())
            .ok_or("agent tool unavailable")?
            .validate(&self.args)
    }
}

/// Delivery state used by callers with durable dispatch receipts.
pub enum Confirmation {
    Unavailable,
    AccessChanged,
    Uncertain,
    Conflict { attendance: bool },
    Saved,
}

impl Confirmation {
    pub fn text(&self, lang: Language) -> &'static str {
        match self {
            Self::Unavailable => lang.text(
                "This request is no longer available.",
                "لم يعد الطلب متاحاً.",
            ),
            Self::AccessChanged => denied(lang),
            Self::Uncertain => lang.text(
                "The outcome is unknown. Check the result before trying again.",
                "النتيجة غير مؤكدة. تحقق منها قبل المحاولة مجدداً.",
            ),
            Self::Conflict { attendance: true } => lang.text(
                "Attendance changed or could not be saved. Review before trying again.",
                "تغير الحضور أو تعذر حفظه. راجع النتيجة قبل المحاولة.",
            ),
            Self::Conflict { attendance: false } => lang.text(
                "The record changed or could not be saved. Review before trying again.",
                "تغير السجل أو تعذر حفظه. راجع النتيجة.",
            ),
            Self::Saved => lang.text(
                "Request submitted. Check the updated record in Wartaq.",
                "تم إرسال الطلب. تحقق من السجل المحدّث في وارتق.",
            ),
        }
    }
}

impl Agent {
    pub fn from_env() -> Result<Self> {
        Ok(Self {
            model: model::Model::from_env()?,
            telegram_help: false,
        })
    }

    pub fn without_model() -> Self {
        Self {
            model: None,
            telegram_help: false,
        }
    }

    pub fn with_lm_studio(base: &str, name: String, key: String) -> Result<Self> {
        Ok(Self {
            model: model::Model::configured(base, name, key)?,
            telegram_help: false,
        })
    }

    /// Return the effective selection if the configured OpenAI model is selectable.
    pub fn openai_selection(&self) -> Option<OpenAiSelection> {
        match self.model.as_ref()? {
            model::Model::OpenAi(model) => model.selection(),
            model::Model::LmStudio(_) => None,
        }
    }

    /// Use a validated OpenAI selection for a turn, sharing the configured client.
    pub fn with_openai_selection(&self, selection: &OpenAiSelection) -> Result<Self> {
        let Some(model::Model::OpenAi(model)) = &self.model else {
            return Err("OpenAI provider unavailable".into());
        };
        Ok(Self {
            model: Some(model::Model::OpenAi(model.with_selection(selection)?)),
            telegram_help: self.telegram_help,
        })
    }

    /// Use Telegram navigation instructions in canned help replies.
    pub fn for_telegram(mut self) -> Self {
        self.telegram_help = true;
        self
    }

    pub async fn respond(
        &self,
        backend: &impl Backend,
        question: &str,
        lang: Language,
        context: &mut Context,
    ) -> Result<Reply> {
        self.respond_observed(backend, question, lang, context)
            .await
            .map(|(reply, _)| reply)
    }

    pub async fn respond_observed(
        &self,
        backend: &impl Backend,
        question: &str,
        lang: Language,
        context: &mut Context,
    ) -> Result<(Reply, Observation)> {
        let question = question.trim();
        let mut turn = Turn::new(backend);
        if self.model.is_some() {
            turn.deadline = Instant::now() + MODEL_TURN_LIMIT;
        }
        let reply = self
            .respond_turn(question, lang, context, &mut turn)
            .await?;
        let observation = turn.observation.finish(&reply);
        Ok((reply, observation))
    }

    async fn respond_turn(
        &self,
        question: &str,
        lang: Language,
        context: &mut Context,
        turn: &mut Turn<'_, impl Backend>,
    ) -> Result<Reply> {
        // Even a greeting or built-in help must come from a current sign-in.
        // Only the backend can validate a cached grant against Wartaq.
        let question_lang = lang.for_question(question);
        if turn.current().is_err() {
            *context = Context::default();
            turn.observation.language(question_lang);
            turn.observation.mark(Signal::Denied);
            return Ok(Reply::Answer(denied(question_lang).into()));
        }
        let catalog = match turn.catalog().await {
            Ok(catalog) if catalog.is_empty() => {
                *context = Context::default();
                turn.observation.language(question_lang);
                turn.observation.mark(Signal::Denied);
                return Ok(Reply::Answer(denied(question_lang).into()));
            }
            Ok(catalog) => catalog,
            Err(_) => {
                turn.observation.language(question_lang);
                turn.observation.mark(Signal::Unavailable);
                return Ok(Reply::Answer(unavailable(question_lang).into()));
            }
        };
        turn.catalog_names = catalog_names(&catalog);
        if !context.catalog_names.is_empty() && context.catalog_names != turn.catalog_names {
            *context = Context::default();
        }
        if question.is_empty()
            || question.encode_utf16().count() > MAX_QUESTION
            || has_private_input(question)
        {
            turn.observation.language(question_lang);
            turn.observation.mark(Signal::Invalid);
            return Ok(Reply::Answer(invalid(question_lang).into()));
        }
        let today = intent::damascus_date(chrono::Utc::now());
        let mut next = context.clone();
        next.sanitize();
        let lang = next.response_language(question, lang);
        turn.observation.language(lang);
        // Legacy context has no scope binding. Keep its explicit language
        // and session follow-ups while excluding paired answers with no binding.
        if self.telegram_help || next.catalog_names.is_empty() {
            next.prior_answers.clear();
        }
        if self.telegram_help {
            next.labels.clear();
        }
        next.catalog_names = turn.catalog_names.clone();
        turn.observation.request(question, today, &next);
        let subject = intent::words(question);
        let configured = self.model.is_some();
        let inline_reports = !self.telegram_help;
        let report_requested = intent::inline_report(&subject);
        let continuation = next.session_report_pending;
        next.session_report_pending = false;
        let mut remember = true;
        let deadline = turn.deadline;
        turn.deadline = deadline
            - AUTH_RESERVE
            - if configured {
                FALLBACK_RESERVE
            } else {
                Duration::ZERO
            };
        let reply = if attendance::course_listing(&subject)
            && catalog.iter().any(|tool| tool.name == Name::ListCourses)
        {
            next.attendance = None;
            attendance::list_courses(lang, &catalog, turn).await
        } else if !report_requested
            && let Some(reply) = attendance::plan(question, lang, &catalog, turn, configured).await
        {
            next.attendance = None;
            reply
        } else if configured
            && !continuation
            && !next.clarifying
            && let Some(reply) = attendance::lookup(
                question,
                today,
                lang,
                &catalog,
                turn,
                &mut next.attendance,
                true,
            )
            .await
        {
            reply
        } else {
            let available = catalog.iter().collect::<Vec<_>>();
            let from_model = if let Some(model) = &self.model
                && !copy::greeting(&subject)
            {
                model
                    .answer(
                        question,
                        today,
                        lang,
                        &mut next,
                        &available,
                        turn,
                        inline_reports,
                    )
                    .await
            } else {
                None
            };
            turn.deadline = deadline - AUTH_RESERVE;
            if let Some(reply) = from_model {
                next.attendance = None;
                reply
            } else if let Some(text) =
                copy::fallback_help(question, lang, self.telegram_help, &catalog)
            {
                turn.observation.help();
                remember = false;
                if !intent::asks_about_html(&subject) {
                    next.attendance = None;
                    next.clarifying = false;
                } else {
                    next.session_report_pending = continuation;
                }
                Reply::Answer(text)
            } else if (!configured
                || turn.observation.provider_issue().is_some()
                || (inline_reports && report_requested))
                && let Some(reply) = attendance::lookup(
                    question,
                    today,
                    lang,
                    &catalog,
                    turn,
                    &mut next.attendance,
                    false,
                )
                .await
            {
                let report = inline_reports && (report_requested || continuation);
                if report && let Reply::Answer(text) = &reply {
                    next.session_report_pending = turn.observation.clarifying();
                    report::from_answer(text, lang).unwrap_or(reply)
                } else {
                    reply
                }
            } else {
                next.attendance = None;
                attendance::fallback(question, lang, &catalog, turn).await
            }
        };
        turn.deadline = deadline;
        let draft = match &reply {
            Reply::Approval { draft, .. } => Some(draft),
            _ => None,
        };
        if turn.recheck(draft).await.is_err() {
            *context = Context::default();
            turn.observation.mark(Signal::Denied);
            return Ok(Reply::Answer(denied(lang).into()));
        }
        if remember {
            next.clarifying = turn.observation.clarifying();
            next.turns.push(question.into());
            next.prior_answers
                .retain(|prior| prior.question != question);
            if !self.telegram_help && !requests_write(question) {
                match &reply {
                    Reply::Answer(text) | Reply::InlineReport { text, .. } => {
                        next.remember_answer(question, text);
                    }
                    _ => {}
                }
            }
        }
        if self.telegram_help {
            next.labels.clear();
        }
        next.sanitize();
        *context = next;
        Ok(match reply {
            Reply::Answer(text) => Reply::Answer(bounded(&text, 3500)),
            Reply::InlineReport { text, .. } if !inline_reports => {
                Reply::Answer(bounded(&text, 3500))
            }
            reply => reply,
        })
    }

    /// Dispatch an approval that the caller has already bound and consumed.
    pub async fn confirm(
        &self,
        backend: &impl Backend,
        draft: Draft,
        lang: Language,
    ) -> Result<String> {
        Ok(self
            .confirm_with_receipt(backend, draft, || Ok(()))
            .await?
            .text(lang)
            .into())
    }

    /// Revalidate the proposal before the caller atomically consumes it and records dispatch.
    pub async fn confirm_with_receipt(
        &self,
        backend: &impl Backend,
        draft: Draft,
        before_dispatch: impl FnOnce() -> Result<()> + Send,
    ) -> Result<Confirmation> {
        let turn = Turn::new(backend);
        let catalog = match turn.catalog().await {
            Ok(catalog) => catalog,
            Err(_) => return Ok(Confirmation::Unavailable),
        };
        if draft.validate(&catalog).is_err() || turn.current().is_err() {
            return Ok(Confirmation::Unavailable);
        }
        before_dispatch()?;
        let send = backend.call(draft.name.wire(), draft.args.clone());
        let result = tokio::time::timeout(TURN_LIMIT, send).await;
        if turn.current().is_err() {
            return Ok(Confirmation::AccessChanged);
        }
        Ok(match result.ok().and_then(std::result::Result::ok) {
            Some(result) => match outcome(draft.name, &draft.args, &result) {
                Some(true) => Confirmation::Saved,
                Some(false) => Confirmation::Conflict {
                    attendance: draft.name == Name::SyncAttendance,
                },
                None => Confirmation::Uncertain,
            },
            None => Confirmation::Uncertain,
        })
    }
}

fn outcome(name: Name, args: &Value, result: &Value) -> Option<bool> {
    fn matching_result<'a>(id: &str, result: &'a Value) -> Option<&'a str> {
        (result["id"].as_str()? == id).then_some(result["kind"].as_str()?)
    }
    match name {
        Name::SyncAttendance => {
            let expected = args["records"]
                .as_array()?
                .iter()
                .map(|record| record["event"]["id"].as_str())
                .collect::<Option<HashSet<_>>>()?;
            let outcomes = result["outcomes"].as_array()?;
            if expected.is_empty() || expected.len() != outcomes.len() {
                return None;
            }
            let mut seen = HashSet::new();
            let mut saved = true;
            for outcome in outcomes {
                let id = outcome["id"].as_str()?;
                if !expected.contains(id) || !seen.insert(id) {
                    return None;
                }
                let version = outcome.get("current")?;
                if !version.is_null()
                    && !(version["eventId"].as_str().is_some_and(schema::uuid)
                        && version.get("status").is_some_and(|status| {
                            status.is_null()
                                || matches!(status.as_str(), Some("present" | "absent" | "excused"))
                        }))
                {
                    return None;
                }
                match matching_result(id, outcome)? {
                    "saved" | "unchanged" => {}
                    "conflict" | "forbidden" | "id_conflict" => saved = false,
                    _ => return None,
                }
            }
            Some(saved)
        }
        Name::SyncStudent => {
            let operation = &args["operation"];
            let id = if operation["kind"] == "note" {
                &operation["event"]["id"]
            } else {
                &operation["id"]
            };
            let whatsapp = result.get("currentWhatsapp")?;
            if !whatsapp.is_null()
                && !whatsapp
                    .as_str()
                    .is_some_and(|phone| phone.encode_utf16().count() <= 40)
            {
                return None;
            }
            match matching_result(id.as_str()?, result)? {
                "saved" => Some(true),
                "conflict" | "forbidden" | "id_conflict" => Some(false),
                _ => None,
            }
        }
        Name::UpdateProfile => {
            let name = args["input"]["name"].as_str()?.trim();
            let image = args["input"].get("image");
            (result["name"].as_str()? == name
                && image.is_none_or(|image| result.get("image") == Some(image)))
            .then_some(true)
        }
        Name::SaveStudent | Name::CreateStudentInCourse => {
            let student = if name == Name::SaveStudent {
                &args["input"]
            } else {
                &args["input"]["student"]
            };
            let id = student["studentId"].as_str()?;
            result["students"]
                .as_array()?
                .iter()
                .any(|student| {
                    student["studentId"]
                        .as_str()
                        .is_some_and(|saved| id.eq_ignore_ascii_case(saved))
                })
                .then_some(true)
        }
        Name::AppendEvents => {
            let events = args["events"].as_array()?;
            if let Some(count) = result["saved"].as_u64() {
                return (count == events.len() as u64).then_some(true);
            }
            let mut pending = events
                .iter()
                .map(|event| event["id"].as_str().map(str::to_ascii_lowercase))
                .collect::<Option<HashSet<_>>>()?;
            for event in result["events"].as_array()? {
                if let Some(id) = event["id"].as_str() {
                    pending.remove(id);
                    if pending.is_empty() {
                        return Some(true);
                    }
                }
            }
            None
        }
        Name::UpdateStudent
        | Name::SaveCourse
        | Name::SetCourseStatus
        | Name::SetCourseThresholds
        | Name::SaveEnrollment
        | Name::SaveGrades
        | Name::SaveGradeDecision
        | Name::SetHandbookReceived => result["saved"].as_bool(),
        _ => None,
    }
}

/// Detects private input that must be excluded from assistant processing and chat storage.
pub fn has_private_input(question: &str) -> bool {
    if matches(
        r"(?i)(password|passcode|token|secret|كلمة (?:السر|المرور)|رمز التحقق)\s*(?:[:=]|\bis\b|ه[وي]\s)\s*\S+",
        question,
    ) || matches(
        r"(?i)[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?://|\bwww\.|\bt\.me/|\btg://",
        question,
    ) || matches(
        r"(?i)\b(?:sk[-_][a-z0-9_-]{12,}|(?:ghp|gho|ghs|github_pat)_[a-z0-9_]{12,}|AKIA[A-Z0-9]{16}|eyJ[a-z0-9_-]{6,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})\b|\bbearer\s+\S+|(?:api[ _-]?key|access[ _-]?key)\s*[:=]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----",
        question,
    ) {
        return true;
    }
    let text = normalize_digits(question);
    let mut masked = text.clone().into_bytes();
    for (start, end) in date_spans(&text) {
        masked[start..end].fill(b' ');
    }
    String::from_utf8(masked).is_ok_and(|text| matches(r"(?:\p{Nd}[\s()+-]*){8,}", &text))
}

fn date_spans(text: &str) -> Vec<(usize, usize)> {
    schema::regex(r"\b[0-9]{4}-[0-9]{2}-[0-9]{2}\b")
        .into_iter()
        .flat_map(|regex| {
            regex
                .find_iter(text)
                .filter_map(|found| {
                    let prefix = text[..found.start()].chars().next_back();
                    let suffix = &text[found.end()..];
                    (schema::date(found.as_str())
                        && !prefix.is_some_and(|ch| ch == '+' || ch == '-' || ch.is_numeric())
                        && !matches(r"^-\p{Nd}", suffix))
                    .then_some((found.start(), found.end()))
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

fn explicit_date(question: &str) -> Option<String> {
    let text = normalize_digits(question);
    let found: HashSet<_> = date_spans(&text)
        .iter()
        .map(|&(start, end)| &text[start..end])
        .collect();
    if found.len() != 1 {
        return None;
    }
    found.into_iter().next().map(str::to_owned)
}

fn detect_language(question: &str, lang: Language) -> Language {
    if matches(r"[\p{Arabic}&&\p{L}]{3}", question) {
        Language::Ar
    } else if matches(r"(?i)[a-z]{3}", question) {
        Language::En
    } else {
        lang
    }
}

fn clean_words(text: &str) -> String {
    text.nfkc()
        .flat_map(char::to_lowercase)
        .filter_map(|ch| match ch {
            '\u{064b}'..='\u{065f}' | '\u{0670}' | '\u{0640}' => None,
            'إ' | 'أ' | 'آ' => Some('ا'),
            'ى' => Some('ي'),
            ch if ch.is_alphanumeric() || ch.is_whitespace() => Some(ch),
            _ => Some(' '),
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn matches(pattern: &str, text: &str) -> bool {
    schema::regex(pattern).is_some_and(|regex| regex.is_match(text))
}

fn bounded(text: &str, max: usize) -> String {
    let mut size = 0;
    text.chars()
        .filter(|ch| {
            (*ch == '\n' || !ch.is_control())
                && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take_while(|ch| {
            size += ch.len_utf16();
            size <= max
        })
        .collect()
}

fn diagnostic(outcome: &'static str) {
    eprintln!(
        "{}",
        serde_json::json!({"message": "wartaq_agent", "outcome": outcome})
    );
}

fn unavailable(lang: Language) -> &'static str {
    lang.text(
        "I can’t answer right now. Try again or ask your teacher for help.",
        "ما قدرت جاوب هلق. جرّب مرة ثانية أو اطلب المساعدة من معلمك.",
    )
}

fn invalid(lang: Language) -> &'static str {
    lang.text(
        "Please rephrase your question and leave out any private links, contact details, passwords or codes.",
        "جرّب تسأل بطريقة ثانية من دون روابط خاصة أو بيانات اتصال أو كلمات مرور أو رموز.",
    )
}

fn denied(lang: Language) -> &'static str {
    lang.text(
        "Check that you’re signed in to the right account. If the record is still unavailable, ask your teacher or an administrator.",
        "تأكد أنك مسجّل الدخول بالحساب الصحيح. إذا بقي السجل غير متاح، اسأل معلمك أو المسؤول.",
    )
}

fn unsupported(lang: Language) -> &'static str {
    lang.text(
        "What would you like to check in Wartaq? I can help with attendance, courses, and student records.",
        "شو بدك تشوف بوارتق؟ فيني ساعدك بالحضور أو الدورات أو سجلات الطلاب.",
    )
}

fn normalize_digits(text: &str) -> String {
    text.chars()
        .map(|char| match char {
            '\u{660}'..='\u{669}' => char::from(b'0' + (char as u32 - 0x660) as u8),
            '\u{6f0}'..='\u{6f9}' => char::from(b'0' + (char as u32 - 0x6f0) as u8),
            _ => char,
        })
        .collect()
}
