use chrono::{DateTime, Days, FixedOffset, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

use super::{attendance::Status, clean_words, explicit_date, matches, normalize_digits, schema};

const DAY_WORDS: &str = r"\b(?:(?:the )?day before (?:yesterday|yesterda)|(?:[1-9][0-9]{0,2}|one|two|three|four|five|six|seven) days? ago|yesterday|yesterda|yesterdy|yestarday|yestrday|yestreday|today|todays|tody|tomorrow|اول (?:امبارح|مبارح|امس)|قبل يومين|قبل يوم|قبل [1-9][0-9]{0,2} ايام|و?(?:مبارح|مبارحة|امبارح|البارحة|بارحة|امس|الامس|اليوم|هاليوم|بكرا|بكرة|غدا))\b";
const ISO_WORDS: &str = r"\b[0-9]{4} [0-9]{2} [0-9]{2}\b";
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

pub(super) fn damascus_date(now: DateTime<Utc>) -> NaiveDate {
    now.with_timezone(&FixedOffset::east_opt(3 * 3_600).expect("Damascus offset"))
        .date_naive()
}

enum Day {
    None,
    Exact(String),
    Unclear,
}

fn relative_day(phrase: &str, today: NaiveDate) -> Option<NaiveDate> {
    let days = match phrase {
        "today" | "todays" | "tody" | "اليوم" | "واليوم" | "هاليوم" | "وهاليوم" => {
            0
        }
        "tomorrow" | "بكرا" | "وبكرا" | "بكرة" | "وبكرة" | "غدا" | "وغدا" =>
        {
            return today.succ_opt();
        }
        "اول امبارح" | "اول مبارح" | "اول امس" | "قبل يومين" => 2,
        "قبل يوم" => 1,
        phrase if phrase.contains("day before") => 2,
        phrase if phrase.ends_with(" ago") || phrase.starts_with("قبل ") => {
            match phrase
                .trim_start_matches("قبل ")
                .split_whitespace()
                .next()?
            {
                "one" => 1,
                "two" => 2,
                "three" => 3,
                "four" => 4,
                "five" => 5,
                "six" => 6,
                "seven" => 7,
                days => days.parse().ok()?,
            }
        }
        _ => 1,
    };
    today.checked_sub_days(Days::new(days))
}

fn day(question: &str, normalized: &str, today: NaiveDate) -> Day {
    let relative = schema::regex(DAY_WORDS).expect("relative date pattern");
    let mut dates = relative.find_iter(normalized);
    let first = dates.next();
    let exact = explicit_date(question);
    if dates.next().is_some()
        || first.is_some() && exact.is_some()
        || exact.is_none() && matches(ISO_WORDS, normalized)
    {
        return Day::Unclear;
    }
    if let Some(date) = exact {
        return Day::Exact(date);
    }
    first.map_or(Day::None, |date| {
        relative_day(date.as_str(), today).map_or(Day::Unclear, |date| Day::Exact(date.to_string()))
    })
}

pub(super) fn exact_day(question: &str, today: NaiveDate) -> Option<String> {
    match day(question, &words(question), today) {
        Day::Exact(date) => Some(date),
        _ => None,
    }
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
        && (matches(
            r"\b(?:access to|tool|capability|run|execute|script|render arbitrary)\b|اداة|اداه|وصول|تنفيذ|تشغيل",
            question,
        ) || !is_attendance(question))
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
    if has_day
        && matches(
            r"^(?:on|for|about|as for|بتاريخ|في تاريخ|تاريخ|ويوم|يوم|في|و)?$",
            &remainder,
        )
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
        || about_individual(&clean)
    {
        return None;
    }
    let day = day(question, &clean, today);
    const CONNECTOR: &str = r"(?:\b(?:on|for|of|from|at|بتاريخ|يوم|ويوم|في|من) )?";
    let strip_dates =
        schema::regex(&format!("{CONNECTOR}{DAY_WORDS}(?: s\\b)?")).expect("relative date pattern");
    let iso = schema::regex(&format!("{CONNECTOR}{ISO_WORDS}")).expect("date pattern");
    let without_dates = strip_dates.replace_all(&clean, " ");
    let without_dates = iso.replace_all(&without_dates, " ");
    let without_dates = words(&without_dates);
    let filler = schema::regex(r" (?:please|لو سمحت|من فضلك)$").expect("date connector pattern");
    let without_dates = filler.replace(&without_dates, "");
    let course = course_query(&without_dates);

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
    let filter = status(&clean);
    let mut intent = if let (Some(previous), true, Some(status)) =
        (previous, status_followup, filter)
    {
        Attendance {
            status: Some(status),
            count_only: false,
            ..previous.clone()
        }
    } else if is_attendance(&clean) {
        Attendance {
            own: own(&clean),
            status: filter,
            count_only: matches(
                r"\b(?:how many|number of|count)\b|\b(?:كم|قديش|عدد)\b",
                &clean,
            ) && !matches(r"\b(?:who|which students|list)\b|\b(?:مين|اسماء)\b", &clean),
            ..Attendance::default()
        }
    } else {
        let previous = previous?;
        let (is_followup, is_bare) =
            followup(&without_dates, course.as_deref(), !matches!(day, Day::None));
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
    let needs_date = matches!(day, Day::Unclear);
    match day {
        Day::Exact(date) => intent.date = Some(date),
        Day::Unclear => intent.date = None,
        Day::None => {}
    }
    Some(Lookup {
        intent,
        bare_course,
        needs_date,
    })
}
