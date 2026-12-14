use chrono::{DateTime, FixedOffset, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

use super::{attendance::Status, clean_words, matches, normalize_digits, schema};

mod dates;
use dates::Day;

const COURSE_SELECTOR: &str = r"\b(?:(?:in|for|from|of) (?:the )?(?:(?:course|class)(?: (?:number|no))? )?|(?:course|class)(?: (?:number|no))? |(?:في )?(?:بالدورة|بالحلقة|بالصف|للدورة|الدورة|الحلقة|دورة|حلقة|بصف|الصف)(?: رقم)? )(.+)$";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(super) enum CourseRef {
    Query(String),
    Selected(String),
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct Attendance {
    pub(super) date: Option<String>,
    pub(super) course: Option<CourseRef>,
    pub(super) status: Option<Status>,
    pub(super) count_only: bool,
    pub(super) own: bool,
}

impl Attendance {
    pub(super) fn sanitize(&mut self) {
        self.date = self.date.take().filter(|date| schema::date(date));
        self.course = self.course.take().filter(|course| match course {
            CourseRef::Query(name) => super::tools::safe_label(name) && words(name) == *name,
            CourseRef::Selected(id) => schema::uuid(id) && !self.own,
        });
    }
}

pub(super) struct Lookup {
    pub(super) intent: Attendance,
    // A plain course name is only a follow-up when today's course list confirms it.
    pub(super) bare_course: bool,
    pub(super) needs_date: bool,
}

pub(super) fn words(text: &str) -> String {
    clean_words(&normalize_digits(text))
}

pub(super) fn requests_write(question: &str) -> bool {
    let subject = words(question);
    if guidance(&subject) {
        return false;
    }
    let clauses = schema::regex(r"\b(?:and then|then|and also|و بعدين|وبعدين|ثم)\b")
        .expect("write instruction separator");
    let lead_in = schema::regex(
        r"^(?:(?:please|can you|could you|would you|will you|i want you to|i need you to|i d like you to|i want to|i need to|i d like to|لو سمحت|من فضلك|ممكن|فيني|بدي(?: منك)?|اريد(?: ان)?|رجاء) )*",
    )
    .expect("write instruction prefix");
    clauses.split(&subject).any(|clause| {
        let command = lead_in.replace(clause.trim(), "");
        if matches(
            r"^(?:make|write|create|build|prepare|generate|save|edit|update|add|give(?: me)?|put together|اعمل|سوي|انشئ|اكتب|جهز|حضر|اضف|اعطيني) (?:me )?(?:(?:a|an|the|this|my|new|small|short|brief|detailed|quick|weekly|monthly|formatted|visual|inline|html|attendance|session|course|student|grades?|summary) )*(?:reports?|summaries|summary|table|chart|workbook|spreadsheet|التقرير|تقرير|ملخص|جدول)\b",
            &command,
        ) {
            return false;
        }
        matches(
            r"^(?:mark|record|add|create|save|change|edit|update|remove|delete|enroll|enrol|unenroll|unenrol|correct|set|rename|reassign|deactivate|reactivate|archive|clear|log|ت?سجل|ت?حط|اضف|ت?ضيف|انشئ|تنشئ|ت?عدل|ت?صحح|ت?غير|احذف|تحذف|احفظ|تحفظ|ت?شيل|ت?ضم|انقل|تنقل|اعف|الغ) \S|^(?:make|put|count) .+ (?:as )?(?:present|absent|excused)\b|^i (?:want|need) .+ (?:marked|recorded|enrolled|excused)\b|^(?:اعتبر|خلي) .+ (?:حاضر|غائب|غايب|معذور)\b",
            &command,
        ) && !matches(r"^(?:record of|سجل حضوري|غير (?:ال)?مسجل)\b", &command)
    })
}

pub(super) fn damascus_date(now: DateTime<Utc>) -> NaiveDate {
    now.with_timezone(&FixedOffset::east_opt(3 * 3_600).expect("Damascus offset"))
        .date_naive()
}

pub(super) fn exact_day(question: &str, today: NaiveDate) -> Option<String> {
    match dates::parse(question, today).day {
        Day::Exact(date) => Some(date.to_string()),
        _ => None,
    }
}

pub(super) fn date_followup(question: &str, today: NaiveDate) -> bool {
    let parsed = dates::parse(question, today);
    !matches!(parsed.day, Day::None)
        && dates::date_remainder(&parsed.remainder)
        && !matches(
            r"^(?:(?:and|ok|okay) )?(?:what about|how about)\b",
            &words(question),
        )
}

pub(super) fn own(question: &str) -> bool {
    matches(
        r"\b(?:my (?:attendance|absences?)|did i attend|was i (?:marked )?(?:present|absent|excused)|am i (?:marked )?(?:present|absent|excused)|have i attended)\b|\b(?:حضوري|غيابي|كنت (?:حاضر[ةه]?|غايب[ةه]?|غائب[ةه]?|معذور[ةه]?)|انا حضرت|حضرت انا|انا غبت|سجل حضوري)\b",
        question,
    )
}

pub(super) fn is_attendance(question: &str) -> bool {
    own(question)
        || matches(
            r"\b(?:attendance|attendence|attendanc|atendance|attendnance|attende?d|attend|present|absent|absences?|excused|unmarked|no shows?)\b|\b(?:[بول]?(?:ال)?حضور|(?:ال)?غياب|حضر(?:وا)?|بيحضروا|غاب(?:وا)?|غيابهم|تغيب|حاضر(?:ة|ين|ون)?|غائب(?:ة|ين|ون)?|غايب(?:ة|ين|ون)?|معذور(?:ة|ين|ون)?)\b|لم يسجل|غير مسجل",
            question,
        )
}

pub(super) fn file_requested(question: &str) -> bool {
    matches(
        r"\b(?:xlsx|excel|download|attachment|spreadsheet|pdf|csv)\b|إكسل|اكسل|تحميل|(?:^|\s)ملف(?:\s|$)",
        question,
    )
}

pub(super) fn asks_about_html(question: &str) -> bool {
    matches(r"\bhtml\b", question)
        && matches(
            r"\b(?:access to|tool|capability|run|execute|script|render arbitrary)\b|اداة|اداه|وصول|تنفيذ|تشغيل",
            question,
        )
}

pub(super) fn inline_report(question: &str) -> bool {
    !file_requested(question)
        && !asks_about_html(question)
        && !guidance(question)
        && matches(r"\b(?:reports?|html)\b|تقرير|تقارير", question)
}

pub(super) fn guidance(question: &str) -> bool {
    !matches(r"^(?:كيف|شلون) كان(?:ت)?\b", question)
        && matches(
            r"\b(?:how to|how do (?:i|you)|where (?:do|can)|what does)\b|^(?:كيف|شلون|وين)\b|شو يعني|ما معني",
            question,
        )
}

pub(super) fn historical(question: &str) -> bool {
    matches(
        r"\b(?:unscoped|without a course|no course)\b|بلا دورة|بدون دورة|من دون دورة",
        question,
    )
}

pub(super) fn range(question: &str) -> bool {
    matches(
        r"\b(?:compare|trend|trends|across|all courses|all classes|per course|by course|by week|last week|this week|last month|this month|history|date range|since|until|between|from .+ (?:to|through) .+|(?:past|last) [0-9]+ days)\b|\b(?:قارن|مقارنة|كل الدورات|كل الحلقات|الاسبوع الماضي|هالاسبوع|الشهر الماضي|هالشهر|خلال|منذ|بين)\b",
        question,
    )
}

pub(super) fn about_individual(question: &str) -> bool {
    // Punctuation normalization turns both "yesterday's" and a student's
    // possessive name into two words. A date does not identify a student.
    let dates = schema::regex(r"\b(?:yesterday|today|tomorrow) s\b").expect("possessive date");
    !own(question)
        && matches(
            r"^(?:please )?(?:did|was|were|has|is) .+ (?:attend(?:ed)?|present|absent|excused)\b|\b(?:attendance (?:of|for) (?:the )?student|s attendance|attendance (?:of|for) .+ in (?:the )?(?:course|class)|هل حضر|هل غاب|حضور الطالب|حضور الطالبة|غياب الطالب|غياب الطالبة)\b",
            &dates.replace_all(question, "date"),
        )
}

fn status(question: &str) -> Option<Status> {
    let negation = schema::regex(r"\bما حضر(?:وا)?\b").expect("negative attendance pattern");
    let positive = negation.replace_all(question, "");
    let mut statuses = [
        (Status::Absent, r"\b(?:absent|absences?|no shows?|didn t attend|did not attend)\b|\b(?:غاب(?:وا)?|و?(?:ال)?غائب(?:ة|ين|ون)?|و?(?:ال)?غايب(?:ة|ين|ون)?|غيابي|تغيب|ما حضر(?:وا)?)\b"),
        (Status::Present, r"\b(?:attende?d|present|did i attend)\b|\b(?:حضر(?:وا)?|و?(?:ال)?حاضر(?:ة|ين|ون)?)\b"),
        (Status::Excused, r"\bexcused\b|\bو?(?:ال)?معذور(?:ة|ين|ون)?\b"),
        (Status::Unmarked, r"\b(?:unmarked|not marked)\b|لم يسجل|غير مسجل"),
    ]
    .into_iter()
    .filter_map(|(status, pattern)| {
        let subject = if status == Status::Present { &positive } else { question };
        matches(pattern, subject).then_some(status)
    });
    let first = statuses.next()?;
    statuses.next().is_none().then_some(first)
}

fn course_query(question: &str) -> Option<String> {
    let selector = schema::regex(COURSE_SELECTOR).expect("course selector pattern");
    let value = selector.captures(question)?.get(1)?.as_str();
    (super::tools::safe_label(value)
        && !matches(
            r"^(?:attendance|the attendance|session attendance|الحضور|الغياب)$",
            value,
        ))
    .then(|| value.to_owned())
}

fn followup(question: &str, course: Option<&str>, has_day: bool) -> (bool, bool) {
    let prefix = r"^(?:(?:and|what about|how about|please|okay|ok|طيب|وماذا عن|وماذا|ماذا عن|شو عن)(?: |$))*";
    let prefix = schema::regex(prefix).expect("attendance follow-up pattern");
    let remainder = prefix.replace(question, "");
    if has_day && dates::date_remainder(&remainder)
        || course.is_some()
            && matches(
                r"^(?:(?:in|for|of|from|the|course|class|في|من|دورة|الدورة|بالدورة|بالحلقة|الحلقة|حلقة|الصف|بالصف|للدورة)\b)",
                &remainder,
            )
    {
        return (true, false);
    }
    let bare = super::tools::safe_label(&remainder)
        && !matches(
            r"\b(?:my|who|what|how|where|why|list|show|find|search|open|help|thanks|thank)\b|^(?:شو|مين|وين|كيف|ليش|اعرض|ارني|شكرا)\b",
            &remainder,
        );
    // Support a displayed course name verbatim and a bare course number.
    (bare, bare)
}

pub(super) fn lookup(
    question: &str,
    previous: Option<&Attendance>,
    today: NaiveDate,
) -> Option<Lookup> {
    let clean = words(question);
    if super::requests_write(question)
        || file_requested(&clean)
        || guidance(&clean)
        || historical(&clean)
        || range(&clean)
    {
        return None;
    }
    let dates::Parsed {
        day,
        remainder,
        corrected,
    } = dates::parse(question, today);
    if about_individual(&remainder) {
        return None;
    }
    let filler = schema::regex(r" (?:please|لو سمحت|من فضلك)$").expect("date connector pattern");
    let without_dates = filler.replace(&remainder, "");
    // The report's "of attendance" introduces the subject. Only the
    // following "for <course>" can identify a course.
    let without_dates = if inline_report(&clean) {
        schema::regex(r"^.*?\breport (?:of|on|about) ((?:the )?attendance\b.*)$")
            .and_then(|regex| regex.captures(&without_dates))
            .and_then(|captures| captures.get(1))
            .map_or(without_dates.as_ref(), |found| found.as_str())
    } else {
        without_dates.as_ref()
    };
    let course = course_query(&without_dates);
    let partial_date = matches!(day, Day::None)
        && previous
            .is_some_and(|prior| !prior.own && prior.course.is_some() && prior.date.is_none())
        && matches(r"^[0-9]{1,2}$", &without_dates);

    let mut bare_course = false;
    let short_status_question = matches!(day, Day::None)
        && previous.is_some_and(|prior| !prior.own)
        && matches(
            r"^(?:(?:who|which students) (?:attended|(?:was|were|is|are) (?:absent|present|excused|unmarked))|مين (?:حضر|غاب|ما حضر))$",
            &clean,
        );
    let status_followup = short_status_question
        || matches(
            r"^(?:(?:and|what about|how about) (?:the )?(?:present|absent|excused|unmarked)(?: students| ones)?(?: (?:in|for) .+)?|(?:والغايبين|والغائبين|والحاضرين|والمعذورين)|(?:طيب|شو عن|ومين) (?:الغايبين|الغائبين|الحاضرين|المعذورين|غاب|حضر))$",
            &without_dates,
        );
    let filter = status(&without_dates);
    let mut intent =
        if let (Some(previous), true, Some(status)) = (previous, status_followup, filter) {
            Attendance {
                status: Some(status),
                count_only: false,
                ..previous.clone()
            }
        } else if is_attendance(&without_dates) {
            let own = own(&without_dates);
            let count_only =
                matches(
                    r"\b(?:how many|number of|count)\b|\b(?:كم|قديش|عدد)\b",
                    &clean,
                ) && !matches(r"\b(?:who|which students|list)\b|\b(?:مين|اسماء)\b", &clean);
            let continued_course = previous
                .filter(|prior| {
                    own == prior.own
                        && !matches!(day, Day::None)
                        && (corrected
                            || (filter == prior.status
                                && count_only == prior.count_only
                                && !matches(r"\bhtml\b", &clean)))
                })
                .and_then(|prior| prior.course.clone());
            Attendance {
                own,
                course: continued_course,
                status: filter,
                count_only,
                ..Attendance::default()
            }
        } else {
            let previous = previous?;
            let (is_followup, is_bare) = if partial_date {
                (true, false)
            } else {
                followup(&without_dates, course.as_deref(), !matches!(day, Day::None))
            };
            if !is_followup {
                return None;
            }
            if is_bare
                && matches!(previous.course, Some(CourseRef::Selected(_)))
                && !without_dates.bytes().all(|byte| byte.is_ascii_digit())
            {
                return None;
            }
            bare_course = is_bare;
            previous.clone()
        };
    if let Some(course) = course.or_else(|| bare_course.then(|| without_dates.to_string())) {
        intent.course = Some(CourseRef::Query(course));
    }
    let needs_date = matches!(day, Day::Unclear) || partial_date;
    match day {
        Day::Exact(date) => intent.date = Some(date.to_string()),
        Day::Unclear => intent.date = None,
        Day::None => {}
    }
    Some(Lookup {
        intent,
        bare_course,
        needs_date,
    })
}

pub(super) fn plain_session(question: &str, today: NaiveDate, continuing: bool) -> bool {
    let clean = words(question);
    if inline_report(&clean) || file_requested(&clean) {
        return false;
    }
    let parsed = dates::parse(question, today);
    let course = course_query(&parsed.remainder);
    let core = if course.is_some() {
        schema::regex(COURSE_SELECTOR)
            .expect("course selector pattern")
            .replace(&parsed.remainder, "")
    } else {
        parsed.remainder.into()
    };
    let core = core.trim();
    if continuing && (core.is_empty() || dates::date_remainder(core)) {
        return course.is_some() || matches!(parsed.day, Day::Exact(_));
    }
    if course.is_none()
        && matches(
            r"^(?:please )?(?:(?:show(?: me)?|check|list) )?my attendance(?: record)?$|^(?:(?:اعرض|ارني|ورجيني) )?(?:سجل )?حضوري$",
            core,
        )
    {
        return !matches!(parsed.day, Day::Unclear);
    }
    matches!(parsed.day, Day::Exact(_))
        && matches(
            r"^(?:please )?(?:(?:show(?: me)?|check|list) )?(?:the )?(?:session )?attendance$|^(?:who|which students) (?:attended|(?:was|were) (?:present|absent|excused|unmarked))$|^(?:(?:اعرض|ارني|ورجيني) )?(?:سجل )?(?:الحضور|حضور|الغياب|غياب)$|^مين (?:حضر|غاب|ما حضر)$",
            core,
        )
}
