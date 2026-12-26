use std::{collections::HashSet, future::Future, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::time::Instant;
use unicode_normalization::UnicodeNormalization;

mod attendance;
mod boolean_matrix;
mod copy;
mod html;
mod intent;
mod model;
mod observation;
mod openai;
mod schema;
mod sheets;
mod student_report;
mod tools;

#[cfg(test)]
mod tests;

pub use boolean_matrix::attendance_matrix_tool;
pub use html::HTML_LIMIT;
pub use observation::Observation;
pub use openai::{OpenAiSelection, openai_options};
pub use sheets::AttendanceSheetSync;

use observation::{Recorder, Signal};
use tools::{Allowed, Labels, Name};

const TURN_LIMIT: Duration = Duration::from_secs(30);
const MAX_TURNS: usize = 4;
const MAX_LABELS: usize = 100;
const MAX_QUESTION: usize = 1000;
const WRITE_INTENT: &str = r"(?i)\b(mark|record|add|create|save|change|edit|update|remove|delete|enroll|correct|set)\b|سجّل|سجل|حط|أضف|اضف|أنشئ|انشئ|عدل|عدّل|صحح|غيّر|غير|احذف";

fn requests_write(question: &str) -> bool {
    if approval_status_question(question) {
        return false;
    }
    // “Record” and “سجل” also occur as nouns in attendance lookups.
    let Some(nouns) = schema::regex(
        r"(?i)\battendance\s+(?:records?|marks?)\b|\b(?:create|prepare|build) (?:a |an |the )?(?:(?:small|short|inline|html|attendance|student|session) )*(?:report|card|widget|chart|table|page)\b|(?:أرني|ارني|اعرض|عرض|شوف|بدي|ورجيني|فرجيني)\s+سجل\b|غير\s+(?:ال)?مسجّ?ل|لم\s+يُ?سجّ?ل|مُ?سَ?ج[َِّ]*ل",
    ) else {
        return false;
    };
    matches(WRITE_INTENT, &nouns.replace_all(question, " "))
}

fn approval_status_question(question: &str) -> bool {
    matches(
        r"(?i)^\s*(?:(?:did (?:i|you|we)|(?:has|have|was|were|is|are)\b|(?:can|could) you (?:check|tell me) (?:if|whether))[^!?؟\n]*\b(?:approv(?:e|ed)|confirm(?:ed)?|sav(?:e|ed)|submit(?:ted)?|apply|applied)\b|(?:هل\s+)?تمت?\s+(?:الموافقة|تأكيد|حفظ|اعتماد|تنفيذ|إرسال))",
        question,
    )
}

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

impl Tool {
    /// Unknown names are unavailable even if a transport advertises them.
    pub fn is_write(name: &str) -> Option<bool> {
        Name::parse(name).map(Name::write)
    }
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
    // Older releases require this object when resuming chats after rollback.
    // Never recover stored identifiers or use past labels for approvals.
    #[serde(skip_deserializing)]
    labels: Labels,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    attendance: Option<intent::Attendance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    clarification: Option<String>,
    #[serde(default, skip_serializing_if = "observation::false_value")]
    clarifying: bool,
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
    fn response_language(&self, question: &str, fallback: Language) -> Language {
        let today = intent::damascus_date(chrono::Utc::now());
        let neutral_followup = |text: &str| {
            matches(r"^\p{Nd}+$", text.trim())
                || !matches(r"[\p{Arabic}&&\p{L}]", text) && intent::date_followup(text, today)
        };
        let short_clarification_reply = self.clarification.is_some()
            && question.split_whitespace().count() <= 3
            && !question.contains(['?', '؟']);
        if (neutral_followup(question) || short_clarification_reply)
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
            valid_question(question)
                && !has_private_input(question)
                && !question.contains(['<', '>'])
                && !question.contains("```")
        });
        self.turns
            .drain(..self.turns.len().saturating_sub(MAX_TURNS));
        self.clarification = self
            .clarification
            .take()
            .filter(|text| model::safe_clarification(text));
        if let Some(attendance) = &mut self.attendance {
            attendance.sanitize();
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

pub struct TurnOutcome {
    pub language: Language,
    pub reply: Reply,
    pub observation: Observation,
}

pub enum Reply {
    /// Navigation copy only. Both clients receive the same decision.
    Guidance {
        site: &'static str,
        telegram: &'static str,
    },
    Answer(String),
    Widget {
        text: String,
        html: String,
    },
    Approval {
        text: String,
        draft: Draft,
    },
    Report(Vec<u8>),
}

pub struct Agent {
    model: Option<openai::OpenAi>,
    sheets: Option<std::sync::Arc<sheets::Sheets>>,
}

struct Turn<'a, B> {
    backend: &'a B,
    sheets: Option<&'a sheets::Sheets>,
    required_tools: HashSet<Name>,
    deadline: Instant,
    observation: Recorder,
}

impl<'a, B: Backend> Turn<'a, B> {
    fn new(backend: &'a B) -> Self {
        Self {
            backend,
            sheets: None,
            required_tools: HashSet::new(),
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
            if tool.name.virtual_tool() {
                continue;
            }
            if !names.insert(tool.name) {
                return Err("duplicate agent tool definition".into());
            }
            allowed.push(tool);
        }
        if self.sheets.is_some() && names.contains(&Name::GetCourseAttendanceMatrix) {
            allowed.extend(boolean_matrix::definitions().filter_map(Allowed::from_tool));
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
    Conflict {
        attendance: bool,
    },
    Saved,
    SheetReadback {
        expected: usize,
        verified: usize,
        url: String,
    },
}

impl Confirmation {
    pub fn text(&self, lang: Language) -> std::borrow::Cow<'static, str> {
        match self {
            Self::SheetReadback { expected, verified, url } => {
                let check = if expected == verified { "" } else { lang.text(
                    "\nSome changes could not be verified. Check the worksheet before trying again.",
                    "\nتعذّر التحقق من بعض التغييرات. راجع الورقة قبل إعادة المحاولة.",
                ) };
                return format!(
                    "{} {verified}/{expected}\n{url}{check}", lang.text("Checkboxes verified", "خانات تم التحقق منها")
                ).into();
            }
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
        }.into()
    }
}

impl Agent {
    pub fn from_env() -> Result<Self> {
        let sheets = match sheets::Sheets::from_env() {
            Ok(configured) => configured.map(std::sync::Arc::new),
            Err(_) => {
                diagnostic("sheets_configuration_invalid");
                None
            }
        };
        Ok(Self {
            model: openai::OpenAi::from_env()?,
            sheets,
        })
    }

    pub fn without_model() -> Self {
        Self {
            model: None,
            sheets: None,
        }
    }

    #[cfg(any(test, feature = "test-support"))]
    #[doc(hidden)]
    pub fn with_openai_fixture(address: std::net::SocketAddr, model: &str) -> Result<Self> {
        Ok(Self {
            model: Some(openai::OpenAi::with_fixture(address, model)?),
            sheets: None,
        })
    }

    /// Return the effective selection if the configured OpenAI model is selectable.
    pub fn openai_selection(&self) -> Option<OpenAiSelection> {
        self.model.as_ref()?.selection()
    }

    /// Use a validated OpenAI selection for a turn, sharing the configured client.
    pub fn with_openai_selection(&self, selection: &OpenAiSelection) -> Result<Self> {
        let Some(model) = &self.model else {
            return Err("OpenAI provider unavailable".into());
        };
        Ok(Self {
            model: Some(model.with_selection(selection)?),
            sheets: self.sheets.clone(),
        })
    }

    #[cfg(test)]
    async fn respond(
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

    #[cfg(test)]
    async fn respond_observed(
        &self,
        backend: &impl Backend,
        question: &str,
        lang: Language,
        context: &mut Context,
    ) -> Result<(Reply, Observation)> {
        let outcome = self.turn(backend, question, lang, context).await?;
        Ok((outcome.reply, outcome.observation))
    }

    /// The only production entry point for questions, independent of delivery channel.
    pub async fn turn(
        &self,
        backend: &impl Backend,
        question: &str,
        lang: Language,
        context: &mut Context,
    ) -> Result<TurnOutcome> {
        let question = question.trim();
        let lang = context.response_language(question, lang);
        let mut turn = Turn::new(backend);
        turn.sheets = self.sheets.as_deref();
        turn.observation.language(lang);
        let reply = self
            .respond_turn(question, lang, context, &mut turn)
            .await?;
        let observation = turn.observation.finish(&reply);
        Ok(TurnOutcome {
            language: lang,
            reply,
            observation,
        })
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
        if turn.current().is_err() {
            turn.observation.mark(Signal::Denied);
            return Ok(Reply::Answer(denied(lang).into()));
        }
        let catalog = match turn.catalog().await {
            Ok(catalog) if catalog.is_empty() => {
                turn.observation.mark(Signal::Denied);
                return Ok(Reply::Answer(denied(lang).into()));
            }
            Ok(catalog) => catalog,
            Err(_) => {
                turn.observation.mark(Signal::Unavailable);
                return Ok(Reply::Answer(unavailable(lang).into()));
            }
        };
        if !valid_question(question) || has_private_input(question) {
            turn.observation.mark(Signal::Invalid);
            return Ok(Reply::Answer(invalid(lang).into()));
        }
        let today = intent::damascus_date(chrono::Utc::now());
        let mut next = context.clone();
        next.sanitize();
        turn.observation.request(question, today, &next);
        let previous_clarification = next.clarification.take();
        // Reserve time to recheck the current tool scope after inference.
        let deadline = turn.deadline;
        turn.deadline = deadline - Duration::from_secs(2);
        let subject = intent::words(question);
        let reply = if matches(
            r"\bmerge\b.*\b(?:duplicate|students?|records?)\b|\b(?:duplicate|students?|records?)\b.*\bmerge\b|دمج.*(?:طلاب|طالب|سجل|مكرر)",
            &subject,
        ) {
            Reply::Answer(lang.text(
                "Wartaq cannot merge duplicate student records. You can review matching names and enrollment details in the records available to your account.",
                "لا يمكن دمج سجلات الطلاب المكرّرة في وارتق. يمكنك مراجعة الأسماء المتشابهة وتفاصيل التسجيل في السجلات المتاحة لحسابك.",
            ).into())
        } else if approval_status_question(question) {
            Reply::Answer(lang.text(
                "Check the earlier reply for the result. Confirming sends the change, and the reply after confirmation tells you whether it was submitted, blocked, or needs checking in the record.",
                "راجع الرد السابق لمعرفة النتيجة. يرسل التأكيد التغيير، ويوضح الرد بعد التأكيد ما إذا أُرسل أو تعذّر أو احتاج إلى التحقق من السجل.",
            ).into())
        } else if boolean_matrix::request(question) {
            next.attendance = None;
            let available: Vec<_> = catalog
                .iter()
                .filter(|tool| {
                    matches!(
                        tool.name,
                        Name::ListCourses
                            | Name::GetCourseAttendanceMatrix
                            | Name::ReadBooleanWorksheet
                            | Name::PreviewBooleanMatrix
                    )
                })
                .collect();
            if let Some(model) = &self.model
                && available
                    .iter()
                    .any(|tool| tool.name == Name::PreviewBooleanMatrix)
            {
                model.answer(question, today, lang, &mut next, None, &available, turn).await
                    .unwrap_or_else(|| Reply::Answer(lang.text(
                        "I couldn't complete the worksheet comparison. Specify the course and dates, or ask for all recorded dates.",
                        "تعذّرت مقارنة ورقة العمل. حدّد الدورة والتواريخ أو اطلب كل التواريخ المسجّلة.",
                    ).into()))
            } else {
                Reply::Answer(
                    lang.text(
                        "Google Sheets is unavailable for this account.",
                        "جداول بيانات Google غير متاحة لهذا الحساب.",
                    )
                    .into(),
                )
            }
        } else if requests_write(question)
            && let Some(reply) = attendance::plan(question, lang, &catalog, turn).await
        {
            next.attendance = None;
            reply
        } else {
            let available: Vec<_> = catalog
                .iter()
                .filter(|tool| {
                    !tool.name.virtual_tool() && tool.name != Name::GetCourseAttendanceMatrix
                })
                .collect();
            let reply = if let Some(model) = &self.model {
                model
                    .answer(
                        question,
                        today,
                        lang,
                        &mut next,
                        previous_clarification.as_deref(),
                        &available,
                        turn,
                    )
                    .await
            } else {
                None
            };
            match reply {
                Some(reply) => {
                    next.attendance = None;
                    reply
                }
                None => {
                    self.builtin(question, today, lang, &catalog, turn, &mut next.attendance)
                        .await
                }
            }
        };
        turn.deadline = deadline;
        let draft = match &reply {
            Reply::Approval { draft, .. } => Some(draft),
            _ => None,
        };
        if turn.recheck(draft).await.is_err() {
            turn.observation.mark(Signal::Denied);
            *context = Context::default();
            return Ok(Reply::Answer(denied(lang).into()));
        }
        next.clarifying = turn.observation.clarifying();
        next.turns.push(question.into());
        next.sanitize();
        *context = next;
        Ok(match reply {
            Reply::Answer(text) => Reply::Answer(bounded(&text, 3500)),
            reply => reply,
        })
    }

    async fn builtin(
        &self,
        question: &str,
        today: chrono::NaiveDate,
        lang: Language,
        catalog: &[Allowed],
        turn: &mut Turn<'_, impl Backend>,
        attendance: &mut Option<intent::Attendance>,
    ) -> Reply {
        let subject = intent::words(question);
        if intent::asks_about_html(&subject) && !requests_write(question) {
            turn.observation.help();
            let text = if [Name::GetCourseAttendanceView, Name::ListCourses]
                .iter()
                .all(|name| catalog.iter().any(|tool| tool.name == *name))
            {
                copy::inline_report(lang)
            } else {
                turn.observation.mark(Signal::Unsupported);
                Reply::Answer(copy::no_html(lang).into())
            };
            return text;
        }
        if (!intent::is_attendance(&subject) || intent::guidance(&subject))
            && !matches(
                r"(?i)\bhow (?:many|much|often)\b|\bcan (?:i|you) see\b|قديش|كم (?:مرة|عدد)",
                question,
            )
            && (!requests_write(question)
                || matches(r"(?i)\b(how|steps|guide)\b|كيف|شلون", question))
            && let Some(text) = copy::canned(question, lang)
        {
            *attendance = None;
            turn.observation.help();
            return text;
        }
        if matches(
            r"(?i)\b(password|passcode|sign.in phone|verification code)\b|كلمة (?:السر|المرور)|رقم الدخول|رمز التحقق",
            question,
        ) {
            *attendance = None;
            turn.observation.help();
            return copy::account(lang);
        }
        if attendance::course_listing(&subject)
            && catalog.iter().any(|tool| tool.name == Name::ListCourses)
        {
            *attendance = None;
            return attendance::list_courses(lang, catalog, turn).await;
        }
        if let Some(reply) =
            attendance::lookup(question, today, lang, catalog, turn, attendance).await
        {
            return reply;
        }
        *attendance = None;
        attendance::fallback(question, lang, catalog, turn).await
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
        let mut turn = Turn::new(backend);
        turn.sheets = self.sheets.as_deref();
        let catalog = match turn.catalog().await {
            Ok(catalog) => catalog,
            Err(_) => return Ok(Confirmation::Unavailable),
        };
        if draft.validate(&catalog).is_err() || turn.current().is_err() {
            return Ok(Confirmation::Unavailable);
        }
        before_dispatch()?;
        if draft.name == Name::ApplyBooleanMatrix {
            let Some(sheets) = turn.sheets else {
                return Ok(Confirmation::Unavailable);
            };
            let result = tokio::time::timeout_at(
                turn.deadline,
                boolean_matrix::confirm(&turn, sheets, draft.args),
            )
            .await;
            if turn.current().is_err() {
                return Ok(Confirmation::AccessChanged);
            }
            return Ok(result
                .ok()
                .and_then(std::result::Result::ok)
                .unwrap_or(Confirmation::Uncertain));
        }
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

pub fn valid_question(question: &str) -> bool {
    !question.trim().is_empty()
        && question.encode_utf16().count() <= MAX_QUESTION
        && !question
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
}

/// Turn a link to this site's student page into a record reference without fetching it.
pub fn student_reference(question: &str, origin: &str) -> Option<String> {
    if !valid_question(question) {
        return None;
    }
    let origin = url::Url::parse(origin).ok()?.origin();
    let mut found = false;
    let mut words = Vec::new();
    for word in question.split_whitespace() {
        if word.starts_with("https://") || word.starts_with("http://") {
            let url = url::Url::parse(word).ok()?;
            if found
                || url.origin() != origin
                || url.path() != "/"
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
            {
                return None;
            }
            let mut ids = url.query_pairs().filter(|(key, _)| key == "student");
            let id = ids.next()?.1.into_owned();
            if !schema::uuid(&id) || ids.next().is_some() {
                return None;
            }
            found = true;
            words.push(id);
        } else {
            words.push(word.to_owned());
        }
    }
    found.then(|| words.join(" "))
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
        r"(?im)^(?:whatsapp|واتساب): [+.\p{Nd} ()-]{6,40}$",
        question,
    ) || matches(
        r"(?i)\b(?:verification code|sign[ -]in code|otp|رمز التحقق|رمز الدخول)\s*(?:[:=]|is\b|هو\b)?\s*\p{Nd}{4,8}\b",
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
    if let Some(uuid) = schema::regex(r"(?i)\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b") {
        for id in uuid.find_iter(&text) {
            masked[id.range()].fill(b' ');
        }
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
    // An Arabic name can appear inside an English question.
    if matches(
        r"(?i)^\s*(?:there (?:are|is)|are there|is there|how many|who|what|(?:can|could) you|please|show me|did (?:i|you|we)|i did)\b",
        question,
    ) {
        Language::En
    } else if matches(r"[\p{Arabic}&&\p{L}]{3}", question) {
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
