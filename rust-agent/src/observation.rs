use chrono::NaiveDate;
use serde::Serialize;
use serde_json::Value;
use tokio::time::Instant;

use super::{Context, Language, Name, Reply, explicit_date, intent, matches, requests_write};

/// Privacy-limited metadata about a single assistant response.
#[derive(Debug, Serialize)]
pub struct Observation {
    pub provider: String,
    pub model: String,
    pub version: String,
    pub tools: Vec<String>,
    pub signal: String,
    pub intent: String,
    pub tokens: Option<u32>,
    pub elapsed_ms: u32,
    pub route: String,
    pub features: Vec<String>,
    #[serde(skip)]
    pub requests: u32,
    #[serde(skip)]
    pub metered_requests: u32,
    #[serde(skip)]
    pub input_tokens: u64,
    #[serde(skip)]
    pub output_tokens: u64,
    #[serde(skip)]
    pub cached_tokens: u64,
    #[serde(skip)]
    pub cache_tracked_tokens: u64,
    #[serde(skip)]
    pub reasoning_tokens: u64,
}

// Keep this version in sync with changes to the agent's prompt.
const VERSION: &str = "wartaq_agent_v4";

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Signal {
    Ok,
    Repeat,
    LikelyDissatisfaction,
    NoEvidence,
    Unsupported,
    Clarification,
    ClarificationLoop,
    WrongTool,
    Unavailable,
    ProviderFailure,
    Invalid,
    RateLimited,
    Denied,
}

impl Signal {
    fn wire(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Repeat => "repeat",
            Self::LikelyDissatisfaction => "likely_dissatisfaction",
            Self::Clarification => "clarification",
            Self::ClarificationLoop => "clarification_loop",
            Self::Unsupported => "unsupported",
            Self::NoEvidence => "no_evidence",
            Self::WrongTool => "wrong_tool",
            Self::ProviderFailure => "provider_failure",
            Self::RateLimited => "rate_limited",
            Self::Unavailable => "unavailable",
            Self::Invalid => "invalid",
            Self::Denied => "denied",
        }
    }
}

pub(super) struct Recorder {
    start: Instant,
    provider: &'static str,
    model: &'static str,
    route: &'static str,
    signal: Signal,
    intent: &'static str,
    tools: Vec<Name>,
    features: Vec<&'static str>,
    tokens: Option<u32>,
    openai_usage: OpenAiUsage,
    continuing_clarification: bool,
    clarifying: bool,
}

#[derive(Default)]
struct OpenAiUsage {
    requests: u32,
    metered_requests: u32,
    input_tokens: u64,
    output_tokens: u64,
    cached_tokens: u64,
    cache_tracked_tokens: u64,
    reasoning_tokens: u64,
}

impl Recorder {
    pub(super) fn new() -> Self {
        Self {
            start: Instant::now(),
            provider: "none",
            model: "none",
            route: "deterministic",
            signal: Signal::Ok,
            intent: "unknown",
            tools: Vec::new(),
            features: Vec::new(),
            tokens: None,
            openai_usage: OpenAiUsage::default(),
            continuing_clarification: false,
            clarifying: false,
        }
    }

    pub(super) fn language(&mut self, lang: Language) {
        self.features.push(lang.text("language_en", "language_ar"));
    }

    pub(super) fn request(&mut self, question: &str, today: NaiveDate, context: &Context) {
        let subject = intent::words(question);
        let attendance = intent::is_attendance(&subject);
        let write = requests_write(question);
        let guidance = intent::guidance(&subject);
        let weekday = matches(
            r"\b(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|\b(?:ال)?(?:احد|اثنين|اتنين|تنين|ثلاثاء|ثلاثا|تلاتا|اربعاء|اربع|خميس|جمع[ةه]|سبت)\b",
            &subject,
        );
        let month_name = matches(
            r"\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|\b(?:كانون (?:الاول|الثاني)|شباط|اذار|نيسان|ايار|حزيران|تموز|اب|ايلول|تشرين (?:الاول|الثاني)|يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر)\b",
            &subject,
        );
        let correction = matches(
            r"^(?:no|sorry|actually|rather|instead|correction|i meant|make that|لا|عفوا|قصدي|اقصد|بدل)\b|\b(?:i meant|i mean|قصدي|اقصد|بدل من)\b",
            &subject,
        );
        let mixed_language =
            matches(r"[a-z]", &subject) && matches(r"[\p{Arabic}&&\p{L}]", &subject);
        let day = intent::exact_day(question, today).is_some();
        let exact_date = explicit_date(question).is_some() || month_name && day;
        let relative_date = day && !exact_date;
        let range = attendance && intent::range(&subject);
        let file = intent::file_requested(&subject) || matches(r"\bhtml\b", &subject);
        let course = matches(
            r"\b(?:courses?|classes?)\b|\b(?:[بوف]?(?:ال)?دور[ةه]|دورات|دوراتي|[بوف]?(?:ال)?حلق[ةه]|حلقات)\b",
            &subject,
        );
        let student = intent::about_individual(&subject)
            || matches(
                r"\b(?:students?|roster)\b|\b(?:ال)?(?:طالب|طالبة|طلاب|طلاب[يه])\b",
                &subject,
            );
        let previous = context.turns.last().map(|question| intent::words(question));
        let followup = previous.is_some()
            && (matches(
                r"^(?:and|also|what about|how about|same|طيب|وماذا|ماذا عن|ونفس|كمان)\b",
                &subject,
            ) || (context.clarification.is_some() && question.split_whitespace().count() <= 3)
                || correction
                || intent::date_followup(question, today));
        let report = matches(r"\b(?:reports?|exports?)\b|تقارير|تقرير|تصدير", &subject);
        self.intent = if guidance {
            "help"
        } else if attendance && write {
            "attendance_write"
        } else if attendance && (report || file) {
            "attendance_report"
        } else if attendance || followup && context.attendance.is_some() {
            "attendance_read"
        } else if matches(
            r"\b(?:members?|membership|enroll\w*|enrol\w*)\b|انتساب|عضوي[ةه]|ضم طالب",
            &subject,
        ) {
            "enrollment"
        } else if matches(
            r"\b(?:grades?|scores?|exams?)\b|علام[ةهات]+|درج[ةهات]+|امتحان",
            &subject,
        ) {
            "grades"
        } else if matches(r"\b(?:notes?|history)\b|ملاحظ[ةهات]+|السجل", &subject) {
            "notes"
        } else if student
            || matches(
                r"^(?:find|search for|look up)\b|^(?:ابحث|دور) عن\b",
                &subject,
            )
        {
            "students"
        } else if matches(
            r"\b(?:profile|account|password|passcode|sign in|login)\b|حساب|ملف شخصي|كلمة المرور|تسجيل الدخول",
            &subject,
        ) {
            "account"
        } else if course || report {
            "courses"
        } else {
            "unknown"
        };
        let repeated = !subject.is_empty()
            && context
                .turns
                .iter()
                .rev()
                .any(|question| intent::words(question) == subject);
        let dissatisfied = matches(
            r"\b(?:you misunderstood|you got (?:it|that) wrong|that s wrong|not what i (?:asked|meant)|i already (?:said|asked)|i asked for)\b|مش (?:هيك|هاد) قصدي|مو (?:هيك|هاد) قصدي|ما فهمتني|مو هاد اللي طلبت|قلت لك|قلتلك",
            &subject,
        );
        self.continuing_clarification = context.clarifying
            && (followup
                || repeated
                || previous
                    .as_deref()
                    .is_some_and(|previous| attendance && intent::is_attendance(previous)));
        self.features.extend(
            [
                (exact_date, "exact_date"),
                (relative_date, "relative_date"),
                (range, "date_range"),
                (course, "course_reference"),
                (student, "student_reference"),
                (intent::own(&subject), "own_attendance"),
                (
                    matches(
                        r"\b(?:how many|how often|counts?|totals?)\b|قديش|كم|عدد|مجموع",
                        &subject,
                    ),
                    "count_requested",
                ),
                (file, "file_requested"),
                (
                    intent::never_attended(&subject) || matches(
                        r"\b(?:present|absent|excused|unmarked)\b|حاضر|غائب|غايب|معذور|غير مسجل",
                        &subject,
                    ),
                    "status_requested",
                ),
                (previous.is_some(), "has_context"),
                (followup, "followup"),
                (repeated, "repeated_question"),
                (dissatisfied, "dissatisfaction_cue"),
                (guidance, "guidance_requested"),
                (write, "write_requested"),
                (weekday, "weekday"),
                (correction, "correction"),
                (month_name, "month_name"),
                (mixed_language, "mixed_language"),
            ]
            .into_iter()
            .filter_map(|(present, label)| present.then_some(label)),
        );
        if repeated {
            self.mark(Signal::Repeat);
        }
        if dissatisfied {
            self.mark(Signal::LikelyDissatisfaction);
        }
    }

    pub(super) fn help(&mut self) {
        if self.provider == "none" {
            self.route = "help";
        }
        if self.intent == "unknown" {
            self.intent = "help";
        }
    }

    pub(super) fn inference(&mut self, provider: &'static str, model: &'static str) {
        self.route = "inference";
        self.provider = provider;
        self.model = model;
    }

    pub(super) fn record_tool(&mut self, tool: Name) {
        // The quality event schema records the existing Wartaq tool catalog.
        // Restricted worksheet operations stay out of those persisted events.
        if !tool.virtual_tool()
            && tool != Name::GetCourseAttendanceMatrix
            && !self.tools.contains(&tool)
        {
            self.tools.push(tool);
        }
    }

    pub(super) fn record_usage(&mut self, tokens: Option<u32>) {
        if let Some(tokens) = tokens {
            self.tokens = Some(self.tokens.unwrap_or_default().saturating_add(tokens));
        }
    }

    pub(super) fn openai_request(&mut self) {
        self.openai_usage.requests += 1;
    }

    pub(super) fn record_openai_usage(&mut self, usage: &Value) {
        let (Some(input), Some(output)) = (
            usage["input_tokens"].as_u64(),
            usage["output_tokens"].as_u64(),
        ) else {
            return;
        };
        let reasoning = usage["output_tokens_details"]["reasoning_tokens"]
            .as_u64()
            .filter(|&tokens| tokens <= output)
            .unwrap_or_default();
        let totals = &mut self.openai_usage;
        if let Some(cached) = usage["input_tokens_details"]["cached_tokens"]
            .as_u64()
            .filter(|&n| n <= input)
        {
            totals.cached_tokens = totals.cached_tokens.saturating_add(cached);
            totals.cache_tracked_tokens = totals.cache_tracked_tokens.saturating_add(input);
        }
        totals.metered_requests += 1;
        totals.input_tokens = totals.input_tokens.saturating_add(input);
        totals.output_tokens = totals.output_tokens.saturating_add(output);
        totals.reasoning_tokens = totals.reasoning_tokens.saturating_add(reasoning);
    }

    pub(super) fn mark(&mut self, signal: Signal) {
        let signal = match signal {
            Signal::Clarification => {
                self.clarifying = true;
                if self.continuing_clarification {
                    Signal::ClarificationLoop
                } else {
                    signal
                }
            }
            _ => signal,
        };
        self.signal = self.signal.max(signal);
    }

    pub(super) fn clarifying(&self) -> bool {
        self.clarifying
    }

    pub(super) fn provider_issue(&self) -> Option<Signal> {
        match self.signal {
            Signal::ProviderFailure | Signal::RateLimited => Some(self.signal),
            _ => None,
        }
    }

    pub(super) fn finish(mut self, reply: &Reply) -> Observation {
        match reply {
            Reply::Approval { .. } => self.features.push("approval"),
            Reply::Report(_) | Reply::Widget { .. } => self.features.push("report"),
            Reply::Answer(_) | Reply::Guidance { .. } => {}
        }
        Observation {
            provider: self.provider.into(),
            model: self.model.into(),
            version: VERSION.into(),
            tools: self.tools.iter().map(|name| name.wire().into()).collect(),
            signal: self.signal.wire().into(),
            intent: self.intent.into(),
            tokens: self.tokens,
            elapsed_ms: u32::try_from(self.start.elapsed().as_millis()).unwrap_or(u32::MAX),
            route: self.route.into(),
            features: self.features.into_iter().map(str::to_owned).collect(),
            requests: self.openai_usage.requests,
            metered_requests: self.openai_usage.metered_requests,
            input_tokens: self.openai_usage.input_tokens,
            output_tokens: self.openai_usage.output_tokens,
            cached_tokens: self.openai_usage.cached_tokens,
            cache_tracked_tokens: self.openai_usage.cache_tracked_tokens,
            reasoning_tokens: self.openai_usage.reasoning_tokens,
        }
    }
}

pub(super) fn false_value(value: &bool) -> bool {
    !value
}

pub(super) fn model_label(name: &str) -> &'static str {
    if let Some(label) = super::openai::selectable_model(name) {
        return label;
    }
    match name {
        "gpt-4.1" => "gpt-4.1",
        "gpt-4.1-mini" => "gpt-4.1-mini",
        "gpt-4.1-nano" => "gpt-4.1-nano",
        "gpt-4o" => "gpt-4o",
        "gpt-4o-mini" => "gpt-4o-mini",
        "gpt-5" => "gpt-5",
        "gpt-5-mini" => "gpt-5-mini",
        "gpt-5-nano" => "gpt-5-nano",
        _ => "custom",
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use axum::{Json, Router, http::StatusCode, response::IntoResponse, routing::post};
    use serde_json::{Value, json};
    use tokio::{net::TcpListener, task::JoinHandle};

    use super::*;
    use crate::{Agent, Backend, Result, Tool};

    struct Fixture {
        names: &'static [&'static str],
    }

    impl Backend for Fixture {
        fn current(&self) -> Result<()> {
            Ok(())
        }

        async fn catalog(&self) -> Result<Vec<Tool>> {
            let catalog: Value =
                serde_json::from_str(include_str!("../../rust-sync/src/mcp_tool_catalog.json"))?;
            Ok(self
                .names
                .iter()
                .map(|name| serde_json::from_value(catalog[name].clone()))
                .collect::<serde_json::Result<_>>()?)
        }

        async fn call(&self, name: &str, args: Value) -> Result<Value> {
            assert!(self.names.contains(&name));
            match name {
                "list_courses" => Ok(json!([{
                    "id": "10000000-0000-4000-8000-000000000001",
                    "name": "Private Course Marker",
                    "open": true,
                }])),
                "find_students" if args["query"] == "Unavailable" => {
                    Err("fixture read failure".into())
                }
                "find_students" => Ok(json!({
                    "students": [{"name": "Demo Student"}],
                    "total": 1,
                })),
                _ => panic!("unexpected fixture call: {name}"),
            }
        }
    }

    async fn model(
        responses: Vec<(StatusCode, Value)>,
    ) -> Result<(Agent, Arc<AtomicUsize>, JoinHandle<()>)> {
        let calls = Arc::new(AtomicUsize::new(0));
        let requests = calls.clone();
        let fixture = Router::new().route(
            "/v1/responses",
            post(move || {
                let count = requests.fetch_add(1, Ordering::Relaxed);
                let (status, body) = responses[count.min(responses.len() - 1)].clone();
                async move {
                    if let Some(raw) = body.as_str() {
                        (status, raw.to_owned()).into_response()
                    } else {
                        (status, Json(body)).into_response()
                    }
                }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let agent = Agent::with_openai_fixture(listener.local_addr()?, "private-model-marker")?;
        let server = tokio::spawn(async move { axum::serve(listener, fixture).await.unwrap() });
        Ok((agent, calls, server))
    }

    fn answer(text: &str, tokens: u32) -> (StatusCode, Value) {
        (
            StatusCode::OK,
            json!({
                "status": "completed",
                "output": [{"type":"message","role":"assistant","status":"completed",
                    "content":[{"type":"output_text","text":text}]}],
                "usage": {"total_tokens": tokens},
                "model": "untrusted-model-marker"
            }),
        )
    }

    fn call(name: &str, args: Value, tokens: u32) -> (StatusCode, Value) {
        (
            StatusCode::OK,
            json!({
                "status": "completed",
                "output": [{"type":"function_call", "call_id":format!("private-call-{name}-{tokens}"),
                    "name":name,"arguments":args.to_string()}],
                "usage": {"total_tokens": tokens}
            }),
        )
    }

    #[tokio::test]
    async fn observes_executed_tools_and_usage_without_private_content() -> Result<()> {
        let (agent, calls, server) = model(vec![
            call("list_courses", json!({}), 17),
            call("show_lookup", json!({}), 31),
        ])
        .await?;
        let question = "List my courses, Private Question Marker";
        let (reply, observed) = agent
            .respond_observed(
                &Fixture {
                    names: &["list_courses"],
                },
                question,
                Language::En,
                &mut Context::default(),
            )
            .await?;
        server.abort();
        assert!(matches!(reply, Reply::Answer(text) if text.contains("Private Course Marker")));
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        assert_eq!(observed.route, "inference");
        assert_eq!(observed.provider, "openai");
        assert_eq!(observed.model, "custom");
        assert_eq!(observed.version, VERSION);
        assert_eq!(observed.tools, ["list_courses"]);
        assert_eq!(observed.signal, "ok");
        assert_eq!(observed.tokens, Some(48));
        let event = serde_json::to_string(&observed)?;
        for value in [
            question,
            "Private Course Marker",
            "Private Answer Marker",
            "private-model-marker",
            "untrusted-model-marker",
            "private-call-list_courses-17",
            "fixture-key",
            "10000000-0000-4000-8000-000000000001",
        ] {
            assert!(!event.contains(value));
        }
        Ok(())
    }

    #[tokio::test]
    async fn flags_wrong_tools_and_provider_failure_without_recording_a_dispatch() -> Result<()> {
        for (response, signal, usage) in [
            (
                call("private-function-marker", json!({}), 12),
                "wrong_tool",
                Some(12),
            ),
            (
                (StatusCode::SERVICE_UNAVAILABLE, json!({})),
                "provider_failure",
                None,
            ),
        ] {
            let (agent, _, server) = model(vec![response]).await?;
            let (_, observed) = agent
                .respond_observed(
                    &Fixture {
                        names: &["get_profile"],
                    },
                    "What is my astrological sign?",
                    Language::En,
                    &mut Context::default(),
                )
                .await?;
            server.abort();
            assert_eq!(observed.signal, signal);
            assert_eq!(observed.tokens, usage);
            assert!(observed.tools.is_empty());
        }
        Ok(())
    }

    #[tokio::test]
    async fn provider_failures_are_distinct_localized_and_stop_inference() -> Result<()> {
        for (status, question, signal, message) in [
            (
                StatusCode::TOO_MANY_REQUESTS,
                "Which course has the most enrolled students?",
                "rate_limited",
                "The AI service has reached its limit.",
            ),
            (
                StatusCode::TOO_MANY_REQUESTS,
                "ما هي أول دورة بدأت؟",
                "rate_limited",
                "بلغت خدمة الذكاء الاصطناعي حدّ الاستخدام.",
            ),
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "ما هي أول دورة بدأت؟",
                "provider_failure",
                "خدمة الذكاء الاصطناعي غير متاحة مؤقتاً.",
            ),
        ] {
            let (agent, calls, server) =
                model(vec![(status, json!("upstream marker 429"))]).await?;
            let (reply, observed) = agent
                .respond_observed(
                    &Fixture {
                        names: &["get_my_attendance"],
                    },
                    question,
                    Language::En,
                    &mut Context::default(),
                )
                .await?;
            server.abort();
            let Reply::Answer(text) = reply else {
                panic!("expected an answer")
            };
            assert!(text.starts_with(message), "{text}");
            assert!(
                text.ends_with("I can still check your attendance.")
                    || text.ends_with("فيني لسه شيّك على حضورك."),
                "{text}"
            );
            assert!(!text.contains("upstream marker"));
            assert_eq!(observed.signal, signal);
            assert_eq!(calls.load(Ordering::Relaxed), 1);
            assert!(observed.tools.is_empty());
        }
        Ok(())
    }

    #[tokio::test]
    async fn rate_limiting_keeps_verified_reads_and_never_prepares_a_write() -> Result<()> {
        let rate_limit = (StatusCode::TOO_MANY_REQUESTS, json!({}));
        let (agent, calls, server) = model(vec![rate_limit.clone()]).await?;
        let backend = Fixture {
            names: &["find_students", "update_student"],
        };
        for (question, text, tools) in [
            (
                "Find student Demo Student",
                "Demo Student",
                &["find_students"][..],
            ),
            (
                "Find student Unavailable",
                "You don’t need to reword your question.",
                &["find_students"][..],
            ),
            ("Change a student record", "No change was saved.", &[][..]),
        ] {
            let (reply, observed) = agent
                .respond_observed(&backend, question, Language::En, &mut Context::default())
                .await?;
            assert!(matches!(reply, Reply::Answer(answer) if answer.contains(text)));
            assert_eq!(observed.signal, "rate_limited");
            assert_eq!(observed.tools, tools);
        }
        server.abort();
        assert_eq!(calls.load(Ordering::Relaxed), 3);

        let (agent, calls, server) = model(vec![
            call("find_students", json!({"query":"Demo Student"}), 12),
            rate_limit,
        ])
        .await?;
        let (reply, observed) = agent
            .respond_observed(
                &backend,
                "Find student Demo Student",
                Language::En,
                &mut Context::default(),
            )
            .await?;
        server.abort();
        assert!(matches!(reply, Reply::Answer(answer) if answer.contains("Demo Student")));
        assert_eq!(observed.signal, "rate_limited");
        assert_eq!(observed.tokens, Some(12));
        assert_eq!(observed.tools, ["find_students"]);
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        Ok(())
    }

    #[tokio::test]
    async fn ordinary_course_listing_uses_inference_and_keeps_exact_outage_fallback() -> Result<()>
    {
        let (agent, calls, server) = model(vec![
            call("list_courses", json!({}), 12),
            call("show_lookup", json!({}), 11),
            (StatusCode::TOO_MANY_REQUESTS, json!({})),
        ])
        .await?;
        let backend = Fixture {
            names: &["list_courses", "get_course_attendance_view"],
        };
        let (reply, observed) = agent
            .respond_observed(
                &backend,
                "List courses",
                Language::En,
                &mut Context::default(),
            )
            .await?;
        assert!(matches!(reply, Reply::Answer(answer) if answer.contains("Private Course Marker")));
        assert_eq!(observed.route, "inference");
        assert_eq!(observed.signal, "ok");
        assert_eq!(observed.tools, ["list_courses"]);

        let (reply, observed) = agent
            .respond_observed(
                &backend,
                "اعرض الدورات",
                Language::En,
                &mut Context::default(),
            )
            .await?;
        assert!(
            matches!(reply, Reply::Answer(answer) if answer == "Private Course Marker — مفتوحة")
        );
        assert_eq!(observed.signal, "rate_limited");
        assert_eq!(observed.tools, ["list_courses"]);

        let (reply, observed) = agent
            .respond_observed(
                &backend,
                "List my courses and their schedules.",
                Language::En,
                &mut Context::default(),
            )
            .await?;
        assert!(matches!(reply, Reply::Answer(answer)
            if answer.contains("I can still check attendance and list your courses.")
                && !answer.contains("Private Course Marker")));
        assert_eq!(observed.signal, "rate_limited");
        assert!(observed.tools.is_empty());
        assert_eq!(calls.load(Ordering::Relaxed), 4);
        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn clarifications_keep_the_models_question_and_flag_loops() -> Result<()> {
        let question = "اعرض أعلى درجات الطلاب";
        let clarification = "عن أي دورة بدك تعرف مين جاب أعلى علامة؟";
        let (agent, calls, server) = model(vec![call(
            "ask_clarification",
            json!({"question": clarification}),
            9,
        )])
        .await?;
        let mut context = Context::default();
        let backend = Fixture {
            names: &["get_course_workflow"],
        };
        let (reply, observed) = agent
            .respond_observed(&backend, question, Language::En, &mut context)
            .await?;
        assert!(matches!(reply, Reply::Answer(text) if text == clarification));
        assert_eq!(observed.signal, "clarification");
        assert_eq!(context.clarification.as_deref(), Some(clarification));
        let (_, observed) = agent
            .respond_observed(&backend, question, Language::En, &mut context)
            .await?;
        assert_eq!(observed.signal, "clarification_loop");
        assert!(observed.features.contains(&"repeated_question".into()));
        assert!(observed.tools.is_empty());
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        server.abort();
        Ok(())
    }

    #[tokio::test]
    async fn invalid_provider_output_does_not_trigger_outage_fallback() -> Result<()> {
        let (agent, calls, server) =
            model(vec![answer("The attendance rate is 90 percent.", 12)]).await?;
        let backend = Fixture {
            names: &["list_courses"],
        };
        let (reply, observed) = agent
            .respond_observed(
                &backend,
                "List courses",
                Language::En,
                &mut Context::default(),
            )
            .await?;
        assert!(
            matches!(reply, Reply::Answer(text) if !text.contains("90") && !text.contains("Private Course Marker"))
        );
        assert_eq!(observed.signal, "no_evidence");
        assert!(observed.tools.is_empty());
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        server.abort();
        Ok(())
    }

    #[test]
    fn calendar_followups_keep_the_discussion_language_and_fixed_features() {
        let context = Context {
            turns: vec!["مين حضر مبارح".into(), "6".into()],
            ..Context::default()
        };
        for question in ["Dec 16", "7", "١٣"] {
            assert!(matches!(
                context.response_language(question, Language::En),
                Language::Ar
            ));
        }
        let context = Context {
            turns: vec!["Who was present?".into()],
            ..Context::default()
        };
        assert!(matches!(
            context.response_language("6", Language::Ar),
            Language::En
        ));
        let mut recorder = Recorder::new();
        let today = NaiveDate::from_ymd_opt(2026, 12, 13).unwrap();
        recorder.request("لا قصدي Tue Dec 16", today, &context);
        let observed = recorder.finish(&Reply::Answer("Private Answer".into()));
        for label in ["correction", "weekday", "month_name", "mixed_language"] {
            assert!(observed.features.iter().any(|feature| feature == label));
        }
    }
}
