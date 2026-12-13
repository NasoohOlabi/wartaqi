use std::ops::Range;

use chrono::{Datelike, Days, NaiveDate, Weekday};

use super::{matches, normalize_digits, schema, words};

const RELATIVE: &str = r"\b(?:(?:the )?day before (?:yesterday|yesterda)|(?:[1-9][0-9]{0,2}|one|two|three|four|five|six|seven) days? ago|yesterday|yesterda|yesterdy|yestarday|yestrday|yestreday|today|todays|tody|tomorrow|و?(?:اول|قبل) (?:امبارح|مبارح|مبارحة|البارحة|الامس|امس)|و?قبل (?:يومين|يوم|[1-9][0-9]{0,2} ايام)|[ول]?(?:مبارح|مبارحة|امبارح|البارحة|بارحة|امس|الامس|اليوم|هاليوم|بكرا|بكرة|غدا))\b";
const CORRECTION: &str = r"\b(?:(?:sorry )?(?:i meant|i mean)|actually|(?:عفوا |عفواً |لا )?(?:قصدي|اقصد|كنت اقصد|كنت قاصد))\b";
const CONNECTOR: &str =
    r"\b(?:on|for|of|from|at|بتاريخ|في تاريخ|تاريخ|ليوم|لليوم|بيوم|ويوم|يوم|في|من) $";
const COURSE_PREFIX: &str = r"\b(?:course|class|بالدورة|بالحلقة|بالصف|للدورة|الدورة|الحلقة|دورة|حلقة|بصف|الصف)(?: number| no| رقم)? $";
const DAY_NUMBER: &str = r"[0-9]+(?:st|nd|rd|th)?";

#[derive(Clone, Copy)]
pub(super) enum Day {
    None,
    Exact(NaiveDate),
    Unclear,
}

pub(super) struct Parsed {
    pub(super) day: Day,
    pub(super) remainder: String,
    pub(super) corrected: bool,
}

enum Fact {
    Date(Option<NaiveDate>),
    Weekday(Weekday),
}

fn relative(phrase: &str, today: NaiveDate) -> Option<NaiveDate> {
    let phrase = phrase.trim_start_matches(['و', 'ل']);
    let days = match phrase {
        "today" | "todays" | "tody" | "اليوم" | "هاليوم" => 0,
        "tomorrow" | "بكرا" | "بكرة" | "غدا" => return today.succ_opt(),
        "قبل يومين"
        | "قبل امبارح"
        | "قبل مبارح"
        | "قبل مبارحة"
        | "قبل البارحة"
        | "قبل الامس"
        | "قبل امس" => 2,
        "قبل يوم" => 1,
        phrase if phrase.contains("day before") || phrase.starts_with("اول ") => 2,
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

fn weekday_facts(clean: &str, today: NaiveDate) -> impl Iterator<Item = (Range<usize>, Fact)> + '_ {
    const PATTERN: &str = r"\b(?:(last|next|this) )?(?:(mon(?:day)?)|(tue(?:s|sday)?)|(wed(?:nesday)?)|(thu(?:rs?|rsday)?)|(fri(?:day)?)|(sat(?:urday)?)|(sun(?:day)?)|[وبل]?(?:(?:ال)?(اثنين|اتنين|ثلاثاء|ثلاثا|تلاتا|تلاتاء|اربعاء|اربعا|خميس|جمعة|جمعه|سبت|احد)))(?: (الماضي|الماضية|اللي فاتت?|اللي راح(?:ت)?|المقبل|المقبلة|الجاي|الجاية))?\b";
    let pattern = schema::regex(PATTERN).expect("weekday pattern");
    let course_prefix = schema::regex(COURSE_PREFIX).expect("course prefix");
    // Own the small set of matched spans because the pattern comes from the cache.
    let facts: Vec<_> = pattern
        .captures_iter(clean)
        .filter_map(|capture| {
            let span = capture.get(0)?.range();
            if course_prefix.is_match(&clean[..span.start]) {
                return None;
            }
            let weekday = if let Some(ar) = capture.get(9) {
                match ar.as_str() {
                    "اثنين" | "اتنين" => Weekday::Mon,
                    "ثلاثاء" | "ثلاثا" | "تلاتا" | "تلاتاء" => Weekday::Tue,
                    "اربعاء" | "اربعا" => Weekday::Wed,
                    "خميس" => Weekday::Thu,
                    "جمعة" | "جمعه" => Weekday::Fri,
                    "سبت" => Weekday::Sat,
                    _ => Weekday::Sun,
                }
            } else {
                Weekday::try_from((2..=8).find(|index| capture.get(*index).is_some())? as u8 - 2)
                    .ok()?
            };
            let weekday = match capture
                .get(1)
                .or_else(|| capture.get(10))
                .map(|m| m.as_str())
            {
                Some("next" | "المقبل" | "المقبلة" | "الجاي" | "الجاية") => {
                    let delta = weekday.days_since(today.weekday());
                    Fact::Date(today.checked_add_days(Days::new(if delta == 0 {
                        7
                    } else {
                        delta.into()
                    })))
                }
                Some(
                    "last" | "الماضي" | "الماضية" | "اللي فات" | "اللي فاتت" | "اللي راح"
                    | "اللي راحت",
                ) => {
                    let delta = today.weekday().days_since(weekday);
                    Fact::Date(today.checked_sub_days(Days::new(if delta == 0 {
                        7
                    } else {
                        delta.into()
                    })))
                }
                _ => Fact::Weekday(weekday),
            };
            Some((span, weekday))
        })
        .collect();
    facts.into_iter()
}

const MONTHS: [&str; 12] = [
    "january|jan|يناير|كانون الثاني|كانون ثاني",
    "february|feb|فبراير|شباط",
    "march|mar|مارس|اذار",
    "april|apr|ابريل|نيسان",
    "may|مايو|ايار",
    "june|jun|يونيو|حزيران",
    "july|jul|يوليو|تموز",
    "august|aug|اغسطس|اب|اوت",
    "september|sept|sep|سبتمبر|ايلول|شتنبر",
    "october|oct|اكتوبر|تشرين الاول|تشرين اول",
    "november|nov|نوفمبر|تشرين الثاني|تشرين ثاني",
    "december|dec|ديسمبر|كانون الاول|كانون اول|دجنبر",
];

fn overlaps(left: &Range<usize>, right: &Range<usize>) -> bool {
    left.start < right.end && right.start < left.end
}

fn named_dates(clean: &str, today: NaiveDate, facts: &mut Vec<(Range<usize>, Fact)>) {
    let months = schema::regex(&format!(r"\b(?:{})\b", MONTHS.join("|"))).expect("month pattern");
    let before_day = schema::regex(&format!(r"\b{DAY_NUMBER} $")).expect("day before month");
    let after_day = schema::regex(&format!(r"^ {DAY_NUMBER}\b")).expect("day after month");
    let after_year = schema::regex(r"^ (?:عام |سنة )?[0-9]+\b").expect("year pattern");
    let course_prefix = schema::regex(COURSE_PREFIX).expect("course prefix");
    for month in months.find_iter(clean) {
        let before = &clean[..month.start()];
        if course_prefix.is_match(before) {
            continue;
        }
        let after = &clean[month.end()..];
        let left = before_day.find(before).filter(|day| {
            !course_prefix.is_match(&before[..day.start()])
                && !facts.iter().any(|(range, _)| overlaps(&day.range(), range))
        });
        let right = after_day.find(after).filter(|day| {
            !facts
                .iter()
                .any(|(range, _)| overlaps(&(month.end()..month.end() + day.end()), range))
        });
        let (start, end, number, conflicting) = match (left, right) {
            (Some(day), Some(year)) if year.as_str().trim().len() >= 3 => {
                (day.start(), month.end(), day.as_str(), false)
            }
            (Some(day), Some(other)) => {
                (day.start(), month.end() + other.end(), day.as_str(), true)
            }
            (Some(day), None) => (day.start(), month.end(), day.as_str(), false),
            (None, Some(day)) => (month.start(), month.end() + day.end(), day.as_str(), false),
            (None, None)
                if facts.iter().any(|(range, fact)| {
                    matches!(fact, Fact::Date(None))
                        && range.start >= month.end()
                        && clean[month.end()..range.start].trim().is_empty()
                }) =>
            {
                facts.push((month.range(), Fact::Date(None)));
                continue;
            }
            (None, None) if after.is_empty() && date_remainder(before.trim_end()) => {
                facts.push((month.range(), Fact::Date(None)));
                continue;
            }
            (None, None) => continue,
        };
        let year = after_year.find(&clean[end..]).filter(|year| {
            !facts
                .iter()
                .any(|(range, _)| overlaps(&(end..end + year.end()), range))
        });
        let span = start..end + year.as_ref().map_or(0, |year| year.end());
        let year = year.map_or(Some(today.year()), |year| {
            let year = year.as_str().split_whitespace().last()?;
            (year.len() == 4)
                .then(|| year.parse::<i32>().ok())
                .flatten()
        });
        let day = number
            .trim()
            .trim_end_matches(|c: char| c.is_ascii_alphabetic());
        let month = MONTHS
            .iter()
            .position(|aliases| aliases.split('|').any(|alias| alias == month.as_str()))
            .expect("matched month alias");
        let date = if conflicting || day.len() > 2 {
            None
        } else {
            year.and_then(|year| NaiveDate::from_ymd_opt(year, month as u32 + 1, day.parse().ok()?))
        };
        facts.push((span, Fact::Date(date)));
    }
}

fn resolve(facts: impl Iterator<Item = Fact>, today: NaiveDate) -> Day {
    let mut exact = None;
    let mut weekday = None;
    for fact in facts {
        match fact {
            Fact::Date(Some(date)) if exact.is_none_or(|prior| prior == date) => exact = Some(date),
            Fact::Weekday(day) if weekday.is_none_or(|prior| prior == day) => weekday = Some(day),
            _ => return Day::Unclear,
        }
    }
    match (exact, weekday) {
        (Some(date), Some(day)) if date.weekday() != day => Day::Unclear,
        (Some(date), _) => Day::Exact(date),
        (None, Some(day)) => today
            .checked_sub_days(Days::new(today.weekday().days_since(day).into()))
            .map_or(Day::Unclear, Day::Exact),
        (None, None) => Day::None,
    }
}

pub(super) fn date_remainder(remainder: &str) -> bool {
    matches(
        r"^(?:(?:and|or|no|not|but|what about|how about|please|okay|ok|sorry|on|for|about|as for|طيب|تمام|وماذا عن|وماذا|ماذا عن|شو عن|بتاريخ|في تاريخ|تاريخ|ويوم|ليوم|يوم|في|و|او|لا|لو سمحت|من فضلك|عفوا|بس)(?: |$))*$",
        remainder,
    )
}

pub(super) fn parse(question: &str, today: NaiveDate) -> Parsed {
    let digits = normalize_digits(question);
    let numeric = schema::regex(
        r"\b(?:[0-9]+(?:\s*[-/.–—]\s*[0-9]+){1,2}|[0-9]{4}\s+[0-9]{1,2}\s+[0-9]{1,2})\b",
    )
    .expect("numeric date pattern");
    let mut clean = String::new();
    let mut end = 0;
    let mut facts = Vec::new();
    for found in numeric.find_iter(&digits) {
        clean.push_str(&words(&digits[end..found.start()]));
        clean.push(' ');
        let start = clean.len();
        let value = words(found.as_str());
        let date = NaiveDate::parse_from_str(&value, "%Y %m %d")
            .ok()
            .filter(|_| {
                value
                    .split_whitespace()
                    .next()
                    .is_some_and(|year| year.len() == 4)
            });
        clean.push_str(&value.replace(' ', "_"));
        facts.push((start..clean.len(), Fact::Date(date)));
        clean.push(' ');
        end = found.end();
    }
    clean.push_str(&words(&digits[end..]));
    let relative_words = schema::regex(RELATIVE).expect("relative date pattern");
    facts.extend(
        relative_words
            .find_iter(&clean)
            .map(|found| (found.range(), Fact::Date(relative(found.as_str(), today)))),
    );
    facts.extend(weekday_facts(&clean, today));
    named_dates(&clean, today, &mut facts);
    let partial = schema::regex(
        r"\b(?:on(?: the)?|day|date|بتاريخ|تاريخ|ويوم|ليوم|بيوم|يوم) [0-9]+(?:st|nd|rd|th)?\b",
    )
    .expect("day without a month pattern");
    let incomplete: Vec<_> = partial
        .find_iter(&clean)
        .filter_map(|found| {
            let span = found.range();
            (!facts.iter().any(|(range, _)| overlaps(&span, range)))
                .then_some((span, Fact::Date(None)))
        })
        .collect();
    facts.extend(incomplete);
    let trailing_choice =
        schema::regex(r"^ (?:or|and|او|و) ?[0-9]{1,2}\b").expect("alternate day pattern");
    let alternatives: Vec<_> = facts
        .iter()
        .filter_map(|(range, _)| {
            let span = trailing_choice.find(&clean[range.end..])?.range();
            let span = (range.end + span.start)..(range.end + span.end);
            (!facts.iter().any(|(range, _)| overlaps(&span, range)))
                .then_some((span, Fact::Date(None)))
        })
        .collect();
    facts.extend(alternatives);
    let corrections = schema::regex(CORRECTION).expect("date correction pattern");
    let correction = corrections.find_iter(&clean).last();
    let corrected =
        correction.is_some_and(|marker| facts.iter().any(|(range, _)| range.start >= marker.end()));
    let connector = schema::regex(CONNECTOR).expect("date connector pattern");
    let mut removals: Vec<_> = facts
        .iter()
        .map(|(range, _)| {
            let start = connector
                .find(&clean[..range.start])
                .map_or(range.start, |found| found.start());
            let end = if clean[range.end..]
                .strip_prefix(" s")
                .is_some_and(|tail| tail.starts_with(' ') || tail.is_empty())
            {
                range.end + 2
            } else {
                range.end
            };
            start..end
        })
        .collect();
    if corrected {
        removals.extend(corrections.find_iter(&clean).map(|found| found.range()));
    }
    removals.sort_unstable_by_key(|range| range.start);
    let mut remainder = String::new();
    let mut end = 0;
    for span in removals {
        if end < span.start {
            remainder.push_str(&clean[end..span.start]);
        }
        remainder.push(' ');
        end = end.max(span.end);
    }
    remainder.push_str(&clean[end..]);
    Parsed {
        day: resolve(
            facts.into_iter().filter_map(|(range, fact)| {
                (!corrected || range.start >= correction.expect("date correction").end())
                    .then_some(fact)
            }),
            today,
        ),
        remainder: words(&remainder),
        corrected,
    }
}
