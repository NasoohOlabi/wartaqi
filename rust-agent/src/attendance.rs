use std::collections::{HashMap, HashSet};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

use super::{
    Allowed, Draft, Labels, Language, Name, Reply, Turn, bounded,
    intent::{self, Attendance, CourseRef},
    matches, normalize_digits, requests_write, schema, tools, unavailable, unsupported,
};
use crate::{Backend, Result, observation::Signal};

#[derive(Deserialize)]
struct Course {
    id: String,
    name: String,
    open: bool,
    #[serde(rename = "recordedOnDate")]
    recorded_on_date: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Status {
    Present,
    Absent,
    Excused,
    Unmarked,
}

impl Status {
    fn text(self, lang: Language) -> &'static str {
        match self {
            Self::Present => lang.text("Present", "حاضر"),
            Self::Absent => lang.text("Absent", "غائب"),
            Self::Excused => lang.text("Excused", "معذور"),
            Self::Unmarked => lang.text("Unmarked", "لم يُسجل"),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    name: String,
    status: Status,
    saved_status: Option<Status>,
    student_id: Option<String>,
    enrollment_id: Option<String>,
    event_id: Option<String>,
}

impl Row {
    fn matches_filter(&self, status: Status) -> bool {
        if status == Status::Unmarked {
            self.saved_status.unwrap_or(self.status) == status
        } else {
            self.status == status
        }
    }
}

#[derive(Deserialize)]
struct Session {
    course: Option<Course>,
    date: String,
    session: Vec<Row>,
}

impl Session {
    fn parse(raw: &Value) -> Result<Self> {
        let session: Self = serde_json::from_value(raw.clone())?;
        if !schema::date(&session.date)
            || session.session.len() > 10_000
            || session.session.iter().any(|row| !valid_name(&row.name))
            || session
                .course
                .as_ref()
                .is_some_and(|course| !schema::uuid(&course.id) || !valid_name(&course.name))
        {
            return Err("invalid attendance source".into());
        }
        Ok(session)
    }
}

fn valid_name(name: &str) -> bool {
    tools::safe_label(name)
}

fn normalized(value: &str) -> String {
    value
        .nfkc()
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn reply(lang: Language, en: &str, ar: &str) -> Reply {
    Reply::Answer(lang.text(en, ar).into())
}

fn tool(tools: &[Allowed], name: Name) -> Option<&Allowed> {
    tools.iter().find(|tool| tool.name == name)
}

async fn courses(
    catalog: &[Allowed],
    turn: &mut Turn<'_, impl Backend>,
    date: Option<&str>,
) -> Result<Vec<Course>> {
    let list = tool(catalog, Name::ListCourses).ok_or("list courses unavailable")?;
    let args = match date {
        Some(date) if list.schema["properties"].get("attendanceDate").is_some() => {
            json!({"attendanceDate": date})
        }
        _ => json!({}),
    };
    let courses: Vec<Course> = serde_json::from_value(turn.read(list, args).await?)?;
    if courses.len() > 10_000
        || courses
            .iter()
            .any(|course| !schema::uuid(&course.id) || !valid_name(&course.name))
    {
        return Err("invalid course list".into());
    }
    Ok(courses)
}

pub(super) fn course_listing(subject: &str) -> bool {
    matches(
        r"^(?:please )?(?:list|show|what are) (?:(?:my|the|the available|available) )?courses(?: please)?$|^(?:(?:اعرض|عرض|ارني|ورجيني|ما هي) (?:دوراتي|الدورات(?: المتاحة)?)|دوراتي)$",
        subject,
    )
}

pub(super) async fn list_courses(
    lang: Language,
    catalog: &[Allowed],
    turn: &mut Turn<'_, impl Backend>,
) -> Reply {
    let results = match courses(catalog, turn, None).await {
        Ok(results) => results,
        Err(_) => {
            turn.observation.mark(Signal::Unavailable);
            return Reply::Answer(unavailable(lang).into());
        }
    };
    course_list_reply(&results, lang)
}

pub(super) fn render_courses(raw: &Value, lang: Language) -> Option<Reply> {
    let courses: Vec<Course> = serde_json::from_value(raw.clone()).ok()?;
    Some(course_list_reply(&courses, lang))
}

fn course_list_reply(results: &[Course], lang: Language) -> Reply {
    if results.is_empty() {
        return reply(lang, "No courses available.", "لا توجد دورات متاحة.");
    }
    let mut lines: Vec<_> = results
        .iter()
        .take(30)
        .map(|course| {
            let status = if course.open {
                lang.text("Open", "مفتوحة")
            } else {
                lang.text("Closed", "مغلقة")
            };
            format!("{} — {status}", course.name)
        })
        .collect();
    if results.len() > 30 {
        lines.push(
            lang.text("Open Courses to see the rest.", "افتح الدورات لعرض البقية.")
                .into(),
        );
    }
    Reply::Answer(lines.join("\n"))
}

fn one_course(courses: &[Course], name: &str) -> Option<usize> {
    let name = normalized(name);
    let mut matches = courses
        .iter()
        .enumerate()
        .filter(|(_, course)| normalized(&course.name) == name);
    let (index, _) = matches.next()?;
    matches.next().is_none().then_some(index)
}

fn args(course: &Course, date: &str, lang: Language) -> Value {
    json!({"courseId": course.id, "date": date, "view": "session", "language": lang.text("en", "ar")})
}

fn check_session(session: &Session, selected: &Course, date: &str) -> Result<()> {
    if session.date != date
        || !session.course.as_ref().is_some_and(|course| {
            course.id == selected.id && course.name == selected.name && course.open == selected.open
        })
    {
        return Err("attendance source changed".into());
    }
    Ok(())
}

pub(super) async fn plan(
    question: &str,
    lang: Language,
    catalog: &[Allowed],
    turn: &mut Turn<'_, impl Backend>,
) -> Option<Reply> {
    let en = schema::regex(
        r"(?i)^(?:please\s+)?mark\s+(.+?)\s+(?:as\s+)?(present|absent|excused)\s+in\s+(.+?)(?:\s+on\s+([0-9]{4}-[0-9]{2}-[0-9]{2}))?[.!]?$",
    )?;
    let ar = schema::regex(
        r"^(?:سجل|سجّل|حط)\s+(.+?)\s+(حاضر|حاضرة|غائب|غائبة|غايب|معذور)\s+في\s+(?:دورة\s+)?(.+?)(?:\s+(?:في|بتاريخ|يوم)\s+([0-9]{4}-[0-9]{2}-[0-9]{2}))?[.!؟]?$",
    )?;
    let question = normalize_digits(question);
    let request = en.captures(&question).or_else(|| ar.captures(&question))?;
    let student = normalized(&request[1]);
    let status = match request[2].to_lowercase().as_str() {
        "present" | "حاضر" | "حاضرة" => "present",
        "absent" | "غائب" | "غائبة" | "غايب" => "absent",
        _ => "excused",
    };
    let Some(date) = request
        .get(4)
        .map(|date| date.as_str())
        .filter(|date| schema::date(date))
    else {
        turn.observation.mark(Signal::Clarification);
        return Some(reply(
            lang,
            "Which exact date should I prepare this mark for? Use YYYY-MM-DD, for example 2026-12-11.",
            "لأي تاريخ تريد تجهيز العلامة؟ اذكر التاريخ بصيغة سنة-شهر-يوم، مثلاً 2026-12-11.",
        ));
    };
    let course_name = request[3].trim();
    let (Some(view), Some(sync), Some(_)) = (
        tool(catalog, Name::GetCourseAttendanceView),
        tool(catalog, Name::SyncAttendance),
        tool(catalog, Name::ListCourses),
    ) else {
        turn.observation.mark(Signal::Denied);
        return Some(reply(
            lang,
            "No change saved. Attendance access is unavailable.",
            "لم يُحفظ أي تغيير. صلاحية الحضور غير متاحة.",
        ));
    };
    let result = async {
        let courses = courses(catalog, turn, None).await?;
        let Some(index) = one_course(&courses, course_name) else {
            turn.observation.mark(Signal::Clarification);
            return Ok(reply(lang, "No change saved. The course is missing or ambiguous; provide its exact name.", "لم يُحفظ أي تغيير. الدورة غير موجودة أو اسمها غير محدد؛ أدخل اسمها الكامل."));
        };
        let course = &courses[index];
        if !course.open {
            turn.observation.mark(Signal::Denied);
            return Ok(reply(lang, "No change saved. This course is closed.", "لم يُحفظ أي تغيير. هذه الدورة مغلقة."));
        }
        let raw = turn.read(view, args(course, date, lang)).await?;
        let session = Session::parse(&raw)?;
        check_session(&session, course, date)?;
        let mut hits = session.session.iter().filter(|row| normalized(&row.name) == student);
        let Some(row) = hits.next().filter(|_| hits.next().is_none()) else {
            turn.observation.mark(Signal::Clarification);
            return Ok(reply(lang, "No change saved. The student is missing or ambiguous in this course; provide the exact name.", "لم يُحفظ أي تغيير. الطالب غير موجود أو اسمه غير محدد في الدورة؛ أدخل الاسم الكامل."));
        };
        let draft = tools::prepare(Name::SyncAttendance, json!({"records":[{
            "event":{"payload":{"kind":"attendance","studentId":row.student_id,"enrollmentId":row.enrollment_id,"date":date,"status":status}},
            "expectedEventId":row.event_id
        }]}))?;
        sync.validate(&draft)?;
        if !matches_source(&draft, &raw) {
            return Err("attendance source did not match".into());
        }
        let mut labels = Labels::new();
        if let Some(result) = tools::safe_result(&raw) {
            tools::collect_labels(&result, &mut labels, 0, "");
        }
        // A direct request can target a student outside the first 30 model-visible rows.
        if let (Some(student), Some(enrollment)) = (&row.student_id, &row.enrollment_id) {
            labels.insert(student.clone(), row.name.clone());
            labels.insert(enrollment.clone(), bounded(&format!("{} · {}", row.name, course.name), 200));
        }
        let text = tools::preview(Name::SyncAttendance, &draft, lang, &labels)?;
        Result::Ok(Reply::Approval { text, draft: Draft { name: Name::SyncAttendance, args: draft } })
    }.await;
    Some(result.unwrap_or_else(|_| {
        turn.observation.mark(Signal::Unavailable);
        reply(
            lang,
            "No change saved. Could not verify the current attendance. Try again or check Attendance.",
            "لم يُحفظ أي تغيير. تعذر التحقق من الحضور. حاول مجدداً أو افتح الحضور.",
        )
    }))
}

const MAX_COURSE_CHOICES: usize = 6;
const MAX_SESSION_ROWS: usize = 30;
const ANSWER_LIMIT: usize = 3500;

fn name_matches(name: &str, query: &str) -> bool {
    let name = intent::words(name);
    name == query
        || name.split_once(' ').is_some_and(|(prefix, rest)| {
            matches!(
                prefix,
                "course" | "class" | "دورة" | "الدورة" | "حلقة" | "الحلقة"
            ) && rest == query
        })
        || query.bytes().all(|byte| byte.is_ascii_digit())
            && name.split_whitespace().next_back() == Some(query)
}

fn choices(candidates: &[&Course], lookup: &intent::Lookup, lang: Language) -> Reply {
    let mut text = match &lookup.intent.date {
        Some(date) => format!(
            "{} {date}?",
            lang.text(
                "Which course should I check for",
                "أي دورة بدك شيّك عليها بتاريخ"
            )
        ),
        None if lookup.intent.never_attended || lookup.intent.latest_session => lang
            .text("Which course should I check?", "أي دورة بدك شيّك عليها؟")
            .to_owned(),
        None => lang
            .text(
                "Which course and date should I check?",
                "أي دورة وأي تاريخ بدك شيّك عليهم؟",
            )
            .to_owned(),
    };
    for course in candidates.iter().take(MAX_COURSE_CHOICES) {
        let status = if course.open {
            lang.text("Open", "مفتوحة")
        } else {
            lang.text("Closed", "مغلقة")
        };
        text.push_str(&format!("\n• {} ({status})", course.name));
    }
    if candidates.len() > MAX_COURSE_CHOICES {
        text.push('\n');
        text.push_str(lang.text(
            "Open Courses for the full list.",
            "افتح الدورات لعرض القائمة كاملة.",
        ));
    }
    Reply::Answer(text)
}

pub(super) async fn lookup(
    question: &str,
    today: NaiveDate,
    lang: Language,
    catalog: &[Allowed],
    turn: &mut Turn<'_, impl Backend>,
    focus: &mut Option<Attendance>,
) -> Option<Reply> {
    let mut lookup = intent::lookup(question, focus.as_ref(), today)?;
    let result = if lookup.intent.own {
        lookup_own(&lookup, lang, catalog, turn).await
    } else {
        lookup_session(&mut lookup, today, lang, catalog, turn).await
    };
    let reply = result.unwrap_or_else(|_| {
        turn.observation.mark(Signal::Unavailable);
        Some(reply(
            lang,
            "I couldn’t verify the attendance records. Try again or open Attendance in Wartaq.",
            "ما قدرت تحقق من سجلات الحضور. جرّب مرة ثانية أو افتح الحضور في وارتق.",
        ))
    })?;
    *focus = Some(lookup.intent);
    Some(reply)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CourseTotal {
    student_id: String,
    name: String,
    active: bool,
    membership_active: bool,
    present: usize,
    present_through_date: Option<usize>,
}

fn never_attended_answer(
    raw: &Value,
    course: &Course,
    date: &str,
    count_only: bool,
    lang: Language,
) -> Option<String> {
    let session = Session::parse(raw).ok()?;
    check_session(&session, course, date).ok()?;
    let mut dates = HashSet::new();
    for row in raw["breakdown"].as_array()? {
        let day = row["date"].as_str().filter(|day| schema::date(day))?;
        if !dates.insert(day) {
            return None;
        }
    }
    let recorded = dates.iter().filter(|day| **day <= date).count();
    let includes_future = recorded < dates.len();
    let rows = raw["totals"].as_array()?;
    if rows.len() > 10_000 || raw.get("coverage").is_some() {
        return None;
    }
    let mut expected = HashMap::new();
    for row in &session.session {
        let id = row.student_id.as_deref().filter(|id| schema::uuid(id))?;
        if expected.insert(id, row.name.as_str()).is_some() {
            return None;
        }
    }
    let mut names = Vec::new();
    for row in rows {
        let total: CourseTotal = serde_json::from_value(row.clone()).ok()?;
        if total.active && total.membership_active {
            if expected.remove(total.student_id.as_str()) != Some(total.name.as_str()) {
                return None;
            }
            let present = if includes_future {
                total.present_through_date?
            } else {
                total.present
            };
            if present > total.present || present > recorded {
                return None;
            }
            if present == 0 {
                names.push(total.name);
            }
        }
    }
    if !expected.is_empty() {
        return None;
    }
    let name = &course.name;
    if recorded == 0 {
        return Some(match lang {
            Language::En => format!("{name}\nNo attendance has been recorded through {date}."),
            Language::Ar => format!("{name}\nما تسجّل حضور لهالدورة لغاية {date}."),
        });
    }
    let enrolled = session.session.len();
    let never = names.len();
    let mut text = match lang {
        Language::En => format!(
            "{name}\nNo recorded presence: {never} of {enrolled} currently enrolled students. Checked {recorded} recorded sessions through {date}."
        ),
        Language::Ar => format!(
            "{name}\nطلاب ما حضروا ولا مرة: {never} من أصل {enrolled} طالب مسجّل حالياً. راجعت {recorded} جلسة مسجّلة لغاية {date}."
        ),
    };
    if !count_only {
        let more = lang.text(
            "\nOpen Attendance for the remaining names.",
            "\nافتح الحضور لعرض باقي الأسماء.",
        );
        for name in names {
            if text.encode_utf16().count()
                + 3
                + name.encode_utf16().count()
                + more.encode_utf16().count()
                > ANSWER_LIMIT
            {
                text.push_str(more);
                break;
            }
            text.push_str(&format!("\n• {name}"));
        }
    }
    Some(text)
}

fn clarify_date(lang: Language) -> Reply {
    reply(
        lang,
        "Which single date should I check? For example, “Friday” or “December 11.”",
        "أي يوم بالتحديد بدك شيّك عليه؟ مثلاً «الجمعة» أو «١١ كانون الأول».",
    )
}

async fn lookup_session(
    lookup: &mut intent::Lookup,
    today: NaiveDate,
    lang: Language,
    catalog: &[Allowed],
    turn: &mut Turn<'_, impl Backend>,
) -> Result<Option<Reply>> {
    let Some(view) = tool(catalog, Name::GetCourseAttendanceView) else {
        if lookup.bare_course {
            return Ok(None);
        }
        turn.observation.mark(Signal::Denied);
        return Ok(Some(if tool(catalog, Name::GetMyAttendance).is_some() {
            reply(
                lang,
                "Your account can check its own attendance. Try “Show my attendance yesterday.”",
                "حسابك بيقدر يشوف سجل حضورك. جرّب «ورجيني حضوري مبارح».",
            )
        } else {
            reply(
                lang,
                "Session attendance is unavailable for this account. Check Attendance in Wartaq.",
                "سجل حضور الجلسة غير متاح لهالحساب. راجع صفحة الحضور في وارتق.",
            )
        }));
    };
    if lookup.needs_date {
        turn.observation.mark(Signal::Clarification);
        return Ok(Some(clarify_date(lang)));
    }
    // Unmarked rosters are useful even on days when nobody took attendance.
    let discovery_date = lookup.intent.date.as_deref().filter(|_| {
        lookup.intent.course.is_none() && lookup.intent.status != Some(Status::Unmarked)
    });
    let available = courses(catalog, turn, discovery_date).await?;
    let mut candidates: Vec<_> = available
        .iter()
        .filter(|course| match &lookup.intent.course {
            Some(CourseRef::Query(query)) => name_matches(&course.name, query),
            Some(CourseRef::Selected(id)) => course.id == *id,
            None => true,
        })
        .collect();
    if lookup.bare_course && candidates.is_empty() {
        return Ok(None);
    }
    if available.is_empty() {
        turn.observation.mark(Signal::NoEvidence);
        return Ok(Some(reply(
            lang,
            "No courses are available to check. Open Courses or ask an administrator for access.",
            "ما في دورات متاحة لهالحساب. افتح الدورات أو اطلب صلاحية من المسؤول.",
        )));
    }
    if let Some(date) = discovery_date
        && candidates.len() > 1
        && candidates
            .iter()
            .all(|course| course.recorded_on_date.is_some())
    {
        candidates.retain(|course| course.recorded_on_date == Some(true));
        if candidates.is_empty() {
            let message = lang.text("No attendance was recorded for", "ما تسجّل حضور بتاريخ");
            return Ok(Some(Reply::Answer(format!("{message} {date}."))));
        }
    }
    let chooses_course = lookup.intent.never_attended || lookup.intent.latest_session;
    if chooses_course
        && lookup.intent.course.is_none()
        && candidates.iter().filter(|course| course.open).count() == 1
    {
        candidates.retain(|course| course.open);
    }
    let [course] = candidates.as_slice() else {
        turn.observation.mark(Signal::Clarification);
        if chooses_course {
            lookup.intent.course = None;
        }
        return Ok(Some(if candidates.is_empty() {
            choices(&available.iter().collect::<Vec<_>>(), lookup, lang)
        } else {
            choices(&candidates, lookup, lang)
        }));
    };
    lookup.intent.course = Some(CourseRef::Selected(course.id.clone()));
    if chooses_course {
        let through = today.to_string();
        let raw = turn
            .read(
                view,
                json!({
                    "courseId": course.id, "date": through, "view": "overview",
                    "language":lang.text("en", "ar")
                }),
            )
            .await?;
        if lookup.intent.never_attended {
            let Some(text) =
                never_attended_answer(&raw, course, &through, lookup.intent.count_only, lang)
            else {
                turn.observation.mark(Signal::NoEvidence);
                return Ok(Some(reply(
                    lang,
                    "The course history is incomplete. I couldn’t verify who has never attended.",
                    "سجل الدورة ناقص، فما قدرت أتأكد مين ما حضر ولا مرة.",
                )));
            };
            return Ok(Some(Reply::Answer(text)));
        }
        check_session(&Session::parse(&raw)?, course, &through)?;
        let recent: Vec<String> = serde_json::from_value(raw["recentDates"].clone())?;
        if recent.iter().any(|day| !schema::date(day)) || raw.get("coverage").is_some() {
            return Err("invalid session date history".into());
        }
        let Some(date) = recent.into_iter().filter(|day| day <= &through).max() else {
            return Ok(Some(Reply::Answer(format!(
                "{}\n{}",
                course.name,
                lang.text(
                    "No attendance has been recorded through today.",
                    "ما تسجّل حضور لهالدورة لهلّق."
                )
            ))));
        };
        lookup.intent.date = Some(date);
        lookup.intent.latest_session = false;
    }
    let Some(date) = &lookup.intent.date else {
        turn.observation.mark(Signal::Clarification);
        let prompt = lang.text(
            "Which date should I check for",
            "أي تاريخ بدك شيّك عليه بدورة",
        );
        return Ok(Some(Reply::Answer(format!("{prompt} {}?", course.name))));
    };
    let raw = turn.read(view, args(course, date, lang)).await?;
    let session = Session::parse(&raw)?;
    check_session(&session, course, date)?;
    if lookup.intent.status.is_some() || lookup.intent.count_only {
        return Ok(Some(Reply::Answer(filtered_session(
            &session,
            &lookup.intent,
            lang,
        ))));
    }
    Ok(Some(Reply::Answer(render_session(&session, lang))))
}

fn heading(session: &Session) -> String {
    match &session.course {
        Some(course) => format!("{} — {}", course.name, session.date),
        None => session.date.clone(),
    }
}

fn filtered_session(session: &Session, intent: &Attendance, lang: Language) -> String {
    let mut text = heading(session);
    let count = |status| {
        session
            .session
            .iter()
            .filter(|row| row.status == status)
            .count()
    };
    let Some(status) = intent.status else {
        for status in [
            Status::Present,
            Status::Absent,
            Status::Excused,
            Status::Unmarked,
        ] {
            text.push_str(&format!("\n{}: {}", status.text(lang), count(status)));
        }
        return text;
    };
    let rows = || {
        session
            .session
            .iter()
            .filter(|row| row.matches_filter(status))
    };
    let total = rows().count();
    text.push_str(&format!("\n{}: {total}", status.text(lang)));
    if !intent.count_only {
        append_session_rows(
            &mut text,
            rows().map(|row| (row.name.as_str(), status)),
            lang,
        );
    }
    if total == 0 && status != Status::Unmarked && count(Status::Unmarked) > 0 {
        text.push_str(&format!(
            "\n{}: {}",
            Status::Unmarked.text(lang),
            count(Status::Unmarked)
        ));
    }
    text
}

pub(super) fn matches_source(args: &Value, raw: &Value) -> bool {
    let Some(records) = args["records"].as_array() else {
        return false;
    };
    let Ok(session) = Session::parse(raw) else {
        return false;
    };
    let Some(rows) = raw["session"].as_array() else {
        return false;
    };
    if records.is_empty() || !session.course.is_some_and(|course| course.open) {
        return false;
    }
    let mut targets = HashSet::new();
    for record in records {
        let payload = &record["event"]["payload"];
        let Some(enrollment) = payload["enrollmentId"]
            .as_str()
            .filter(|id| schema::uuid(id))
        else {
            return false;
        };
        let Some(student) = payload["studentId"].as_str().filter(|id| schema::uuid(id)) else {
            return false;
        };
        let Some(expected) = record.get("expectedEventId") else {
            return false;
        };
        if payload["date"] != session.date
            || !targets.insert(enrollment)
            || !(expected.is_null() || expected.as_str().is_some_and(schema::uuid))
        {
            return false;
        }
        let mut exact = rows
            .iter()
            .filter(|row| row["studentId"] == student && row["enrollmentId"] == enrollment);
        let Some(row) = exact.next() else {
            return false;
        };
        if exact.next().is_some()
            || row.get("eventId") != Some(expected)
            || expected.is_null() && row.get("savedStatus").unwrap_or(&row["status"]) != "unmarked"
        {
            return false;
        }
    }
    true
}

pub(super) fn verify_read(args: &Value, raw: &Value) -> Result<()> {
    if args["view"] == "chart" {
        if !raw["chart"].is_array() {
            return Err("invalid attendance chart".into());
        }
    } else {
        let session = Session::parse(raw)?;
        if args["date"] != session.date
            || (if let Some(course) = session.course {
                args["courseId"] != course.id
            } else {
                args["courseId"] != "none"
            })
        {
            return Err("attendance source differs from request".into());
        }
    }
    Ok(())
}

pub(super) fn render(raw: &Value, view: &str, lang: Language) -> Option<String> {
    let data = Session::parse(raw).ok()?;
    if view == "all" {
        return Some(render_session(&data, lang));
    }
    let intent = Attendance {
        status: match view {
            "totals" => None,
            _ => Some(serde_json::from_value(json!(view)).ok()?),
        },
        ..Default::default()
    };
    Some(filtered_session(&data, &intent, lang))
}

fn render_session(data: &Session, lang: Language) -> String {
    let mut text = heading(data);
    if data.session.is_empty() {
        text.push('\n');
        text.push_str(lang.text("No students in this session.", "لا يوجد طلاب."));
    } else {
        append_session_rows(
            &mut text,
            data.session
                .iter()
                .map(|row| (row.name.as_str(), row.status)),
            lang,
        );
    }
    text
}

fn append_session_rows<'a>(
    text: &mut String,
    rows: impl Iterator<Item = (&'a str, Status)>,
    lang: Language,
) {
    let notice = lang.text(
        "Open Attendance to see the rest.",
        "افتح الحضور لعرض البقية.",
    );
    let limit = ANSWER_LIMIT - notice.encode_utf16().count() - 1;
    let mut size = text.encode_utf16().count();
    for (index, (name, status)) in rows.enumerate() {
        let line = format!("\n{name}: {}", status.text(lang));
        size += line.encode_utf16().count();
        if index >= MAX_SESSION_ROWS || size > limit {
            text.push('\n');
            text.push_str(notice);
            break;
        }
        text.push_str(&line);
    }
}

#[derive(Deserialize)]
struct OwnAttendance {
    attendance: Vec<OwnRow>,
}

#[derive(Deserialize)]
struct OwnRow {
    date: String,
    course: Option<String>,
    status: Status,
}

fn own_counts(data: &OwnAttendance) -> Result<[u32; 3]> {
    let mut counts = [0u32; 3];
    for row in &data.attendance {
        if !schema::date(&row.date) {
            return Err("invalid attendance date".into());
        }
        counts[match row.status {
            Status::Present => 0,
            Status::Absent => 1,
            Status::Excused => 2,
            Status::Unmarked => return Err("invalid own attendance mark".into()),
        }] += 1;
    }
    Ok(counts)
}

pub(super) fn model_own_result(raw: &Value) -> Result<Value> {
    let data: OwnAttendance = serde_json::from_value(raw.clone())?;
    let [present, absent, excused] = own_counts(&data)?;
    let mut safe = tools::safe_result(raw).ok_or("invalid own attendance")?;
    safe["totals"] = json!({"present":present,"absent":absent,"excused":excused});
    Ok(safe)
}

async fn lookup_own(
    lookup: &intent::Lookup,
    lang: Language,
    catalog: &[Allowed],
    turn: &mut Turn<'_, impl Backend>,
) -> Result<Option<Reply>> {
    let Some(own) = tool(catalog, Name::GetMyAttendance) else {
        turn.observation.mark(Signal::Denied);
        return Ok(Some(reply(
            lang,
            "Your own attendance is unavailable for this account. If you mean a class session, give its date and course.",
            "سجل حضورك الشخصي غير متاح لهالحساب. إذا قصدك حضور جلسة، اذكر تاريخها ودورتها.",
        )));
    };
    if lookup.needs_date {
        turn.observation.mark(Signal::Clarification);
        return Ok(Some(clarify_date(lang)));
    }
    let raw = turn.read(own, json!({})).await?;
    own_result(raw, lookup, lang, turn)
}

fn own_result(
    raw: Value,
    lookup: &intent::Lookup,
    lang: Language,
    turn: &mut Turn<'_, impl Backend>,
) -> Result<Option<Reply>> {
    let mut data: OwnAttendance = serde_json::from_value(raw)?;
    own_counts(&data)?;
    if let Some(CourseRef::Query(query)) = &lookup.intent.course {
        let names: HashSet<_> = data
            .attendance
            .iter()
            .filter_map(|row| row.course.as_deref())
            .filter(|name| valid_name(name) && name_matches(name, query))
            .collect();
        if names.is_empty() && lookup.bare_course {
            return Ok(None);
        }
        if names.len() > 1 {
            turn.observation.mark(Signal::Clarification);
            return Ok(Some(reply(
                lang,
                "Which course should I check? Use its full name from My attendance.",
                "أي دورة بدك شيّك عليها؟ اذكر اسمها الكامل من صفحة حضوري.",
            )));
        }
        data.attendance.retain(|row| {
            row.course
                .as_deref()
                .is_some_and(|name| valid_name(name) && name_matches(name, query))
        });
    }
    if let Some(date) = &lookup.intent.date {
        data.attendance.retain(|row| row.date == *date);
    }
    let date = lookup
        .intent
        .date
        .as_deref()
        .map(|date| format!(" — {date}"))
        .unwrap_or_default();
    let mut lines = vec![format!(
        "{}{date}",
        lang.text("Your attendance summary", "ملخص حضورك")
    )];
    if data.attendance.is_empty() {
        lines.push(
            lang.text(
                "No attendance marks were found for that selection.",
                "ما في علامات حضور مسجّلة لهالاختيار.",
            )
            .into(),
        );
        return Ok(Some(Reply::Answer(lines.join("\n"))));
    }
    let counts = own_counts(&data)?;
    data.attendance
        .sort_by(|left, right| right.date.cmp(&left.date));
    let statuses = [Status::Present, Status::Absent, Status::Excused];
    let totals = statuses
        .into_iter()
        .zip(counts)
        .map(|(status, count)| format!("{}: {count}", status.text(lang)))
        .collect::<Vec<_>>()
        .join(" | ");
    lines.push(totals);
    if !lookup.intent.count_only {
        for row in data.attendance.into_iter().take(5) {
            let course = row
                .course
                .filter(|name| valid_name(name))
                .map(|name| format!(" — {name}"))
                .unwrap_or_default();
            lines.push(format!("{}{course}: {}", row.date, row.status.text(lang)));
        }
    }
    Ok(Some(Reply::Answer(lines.join("\n"))))
}

pub(super) async fn fallback(
    question: &str,
    lang: Language,
    catalog: &[Allowed],
    turn: &mut Turn<'_, impl Backend>,
) -> Reply {
    let clean = intent::words(question);
    let provider_issue = turn.observation.provider_issue();
    if requests_write(question) {
        if let Some(issue) = provider_issue {
            return provider_reply(issue, true, lang, catalog);
        }
        turn.observation.mark(Signal::Clarification);
        return reply(
            lang,
            "No change was saved. Clarify the record and change.",
            "لم يُحفظ أي تغيير. وضّح السجل والتغيير المطلوب.",
        );
    }
    if provider_issue.is_none() && intent::is_attendance(&clean) {
        if intent::about_individual(&clean) {
            turn.observation.mark(Signal::Clarification);
            return reply(
                lang,
                "Which course and date should I check for that student? You can also find their recorded mark in Attendance.",
                "أي دورة وأي تاريخ بدك شيّك فيهم لهالطالب؟ فيك كمان تشوف العلامة المسجّلة بصفحة الحضور.",
            );
        }
        turn.observation.mark(Signal::Unsupported);
        return reply(
            lang,
            "For a session lookup, give one course and date. For a date range or totals across sessions, open Attendance in Wartaq.",
            "لسجل جلسة معيّنة، اذكر دورة واحدة وتاريخها. لفترة أو مجموع عدة جلسات، افتح الحضور في وارتق.",
        );
    }
    let result = async {
        let course_detail = matches(r"\b(?:grade|grades|enrollment|report|export|members|results)\b|علامات|تقرير|انتساب", &clean);
        if provider_issue.is_none()
            && tool(catalog, Name::ListCourses).is_some()
            && !course_detail
            && matches(r"(?i)\b(courses?|classes?)\b|دور[ةات]|صفوف", question)
            && matches(r"(?i)\b(list|show|my|what|which)\b|اعرض|قائمة|دوراتي|ما هي", question)
        {
            return Ok(list_courses(lang, catalog, turn).await);
        }
        if let Some(find) = tool(catalog, Name::FindStudents)
            && !intent::is_attendance(&clean)
            && let Some(regex) = schema::regex(r"(?i)^(?:find|search for|look up)\s+(?:(student)\s+)?(.+?)[?.!]*$")
            && let Some(captures) = regex.captures(question)
            && (provider_issue.is_none() || captures.get(1).is_some())
        {
            let raw = turn.read(find, json!({"query": captures[2].trim(), "status": "all", "offset": 0, "limit": 20})).await?;
            if !raw["students"].is_array() || !raw["total"].is_u64() {
                return Err("invalid student result".into());
            }
            let safe = tools::safe_result(&raw).ok_or("invalid student result")?;
            if safe["students"].as_array().is_some_and(Vec::is_empty) {
                if let Some(issue) = provider_issue {
                    return Ok(provider_reply(issue, false, lang, catalog));
                }
                return Ok(reply(lang, "No students found. Try another name or open Students.", "لم أجد طلاباً بهذا الاسم. جرّب اسماً آخر أو افتح الطلاب."));
            }
            return Ok(Reply::Answer(tools::render_result(&safe, lang)));
        }
        if let Some(issue) = provider_issue {
            return Ok(provider_reply(issue, false, lang, catalog));
        }
        if course_detail || matches(r"\b(?:course|courses|class|classes)\b|دورة|دورات", &clean) {
            turn.observation.mark(Signal::Clarification);
            return Ok(reply(lang, "Which course or record should I check? You can also find course reports and grades under Courses.", "أي دورة أو سجل بدك شيّك عليه؟ فيك تشوف التقارير والعلامات كمان من صفحة الدورات."));
        }
        if matches(r"\b(?:student|students|roster|note|notes|history)\b|طلاب|طالب|ملاحظ[ةات]|السجل", &clean) {
            turn.observation.mark(Signal::Clarification);
            return Ok(reply(lang, "Give the student's name and what you want to check, or look up the record under Students.", "اذكر اسم الطالب وشو بدك شيّك عليه، أو ابحث عن السجل بصفحة الطلاب."));
        }
        turn.observation.mark(Signal::Unsupported);
        Result::Ok(Reply::Answer(unsupported(lang).into()))
    }.await;
    result.unwrap_or_else(|_| {
        turn.observation.mark(Signal::Unavailable);
        match provider_issue {
            Some(issue) => provider_reply(issue, false, lang, catalog),
            None => Reply::Answer(unavailable(lang).into()),
        }
    })
}

fn provider_reply(issue: Signal, write: bool, lang: Language, catalog: &[Allowed]) -> Reply {
    let issue = if issue == Signal::RateLimited {
        lang.text(
            "The AI service has reached its limit.",
            "بلغت خدمة الذكاء الاصطناعي حدّ الاستخدام.",
        )
    } else {
        lang.text(
            "The AI service is temporarily unavailable.",
            "خدمة الذكاء الاصطناعي غير متاحة مؤقتاً.",
        )
    };
    let next = if write {
        lang.text("No change was saved.", "لم يُحفظ أي تغيير.")
    } else {
        lang.text(
            "You don’t need to reword your question.",
            "ما في داعي تعيد صياغة سؤالك.",
        )
    };
    let help = match (
        tool(catalog, Name::GetCourseAttendanceView).is_some(),
        tool(catalog, Name::ListCourses).is_some(),
        tool(catalog, Name::GetMyAttendance).is_some(),
    ) {
        (true, true, _) => lang.text(
            "I can still check attendance and list your courses.",
            "فيني لسه شيّك على الحضور واعرض دوراتك.",
        ),
        (_, _, true) => lang.text(
            "I can still check your attendance.",
            "فيني لسه شيّك على حضورك.",
        ),
        (_, true, _) => lang.text("I can still list your courses.", "فيني لسه اعرض دوراتك."),
        _ => "",
    };
    let mut text = format!("{issue} {next}");
    if !help.is_empty() {
        text.push(' ');
        text.push_str(help);
    }
    Reply::Answer(text)
}
