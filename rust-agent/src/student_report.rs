use std::{collections::HashMap, fmt::Write};

use ammonia::clean_text as escape;
use serde::Deserialize;
use serde_json::Value;

use crate::{Language, Reply, html, schema, tools};

const RECENT_ROWS: usize = 6;
const MAX_ROWS: usize = 40;
const STATUSES: [Status; 3] = [Status::Present, Status::Absent, Status::Excused];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    #[serde(borrow)]
    student: Student<'a>,
    #[serde(borrow)]
    courses: Vec<Course<'a>>,
    #[serde(borrow)]
    attendance: Vec<Mark<'a>>,
    attendance_summary: Counts,
}

#[derive(Deserialize)]
struct Student<'a> {
    name: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Course<'a> {
    course_id: &'a str,
    name: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mark<'a> {
    date: &'a str,
    status: Status,
    course_id: Option<&'a str>,
    course_name: Option<&'a str>,
    #[serde(default)]
    inferred: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Present,
    Absent,
    Excused,
}

impl Status {
    fn key(self) -> &'static str {
        match self {
            Self::Present => "present",
            Self::Absent => "absent",
            Self::Excused => "excused",
        }
    }

    fn label(self, lang: Language) -> &'static str {
        match self {
            Self::Present => lang.text("Present", "حاضر"),
            Self::Absent => lang.text("Absent", "غائب"),
            Self::Excused => lang.text("Excused", "معذور"),
        }
    }
}

#[derive(Deserialize)]
struct Counts {
    present: usize,
    absent: usize,
    excused: usize,
    total: usize,
    rate: Option<u8>,
}

impl Counts {
    fn agrees_with(&self, marks: &[Mark<'_>]) -> bool {
        let mut actual = [0; 3];
        for mark in marks {
            actual[mark.status as usize] += 1;
        }
        self.total == marks.len()
            && actual == [self.present, self.absent, self.excused]
            && self.rate
                == (self.total > 0)
                    .then(|| ((self.present * 100 + self.total / 2) / self.total) as u8)
    }
}

impl<'a> Mark<'a> {
    fn course(&self, names: &HashMap<&str, &'a str>) -> Option<&'a str> {
        self.course_name
            .filter(|name| !name.trim().is_empty())
            .or_else(|| self.course_id.and_then(|id| names.get(id).copied()))
            .map(str::trim)
            .filter(|name| !name.is_empty())
    }

    fn course_label(&self, names: &HashMap<&str, &'a str>, lang: Language) -> &'a str {
        self.course(names).unwrap_or_else(|| {
            if self.course_id.is_some() {
                lang.text("Course name unavailable", "اسم الدورة غير متاح")
            } else {
                lang.text("No course", "بلا دورة")
            }
        })
    }
}

fn copy_label(label: &str) -> String {
    label.replace('<', "‹").replace('>', "›")
}

fn omitted(count: usize, lang: Language) -> String {
    match lang {
        Language::En => format!("Records omitted: {count}"),
        Language::Ar => format!("عدد السجلات غير المعروضة: {count}"),
    }
}

fn table(html: &mut String, rows: &[String], show_course: bool, lang: Language) {
    let date = lang.text("Date", "التاريخ");
    let status = lang.text("Status", "الحالة");
    let _ = write!(html, r#"<table><thead><tr><th scope="col">{date}</th>"#);
    if show_course {
        let course = lang.text("Course", "الدورة");
        let _ = write!(html, r#"<th scope="col">{course}</th>"#);
    }
    let _ = write!(html, r#"<th scope="col">{status}</th></tr></thead><tbody>"#);
    for row in rows {
        html.push_str(row);
    }
    html.push_str("</tbody></table>");
}

pub(super) fn render_scoped(raw: &Value, args: &Value, lang: Language) -> Option<Reply> {
    let mut report = Report::deserialize(raw).ok()?;
    let name = report.student.name.trim();
    let marks = &mut report.attendance;
    let counts = &report.attendance_summary;
    if !tools::safe_label(name)
        || !counts.agrees_with(marks)
        || marks.iter().any(|mark| {
            !schema::date(mark.date) || (mark.inferred && mark.status != Status::Absent)
        })
    {
        return None;
    }
    let names: HashMap<_, _> = report
        .courses
        .iter()
        .map(|course| (course.course_id, course.name))
        .collect();
    marks.sort_by(|left, right| right.date.cmp(left.date));
    let first = marks.first();
    let show_course = first.is_some_and(|first| {
        marks.iter().any(|mark| {
            mark.course_id != first.course_id || mark.course(&names) != first.course(&names)
        })
    });

    let dir = lang.text("ltr", "rtl");
    let mut body = format!(
        r#"<article dir="{dir}"><header><h3><bdi>{}</bdi></h3>"#,
        escape(name)
    );
    let mut text = copy_label(name);
    let selected = args["courseId"].as_str();
    let label = if let Some(id) = selected {
        Some(*names.get(id)?)
    } else {
        first.map(|first| {
            if show_course {
                if marks
                    .iter()
                    .any(|mark| mark.course_id.is_none() && mark.course(&names).is_none())
                {
                    lang.text("With and without a course", "سجلات ضمن الدورات وخارجها")
                } else {
                    lang.text("Multiple courses", "عدة دورات")
                }
            } else {
                first.course_label(&names, lang)
            }
        })
    };
    if let Some(course) = label {
        if !tools::safe_label(course) {
            return None;
        }
        let _ = write!(body, "<p><bdi>{}</bdi></p>", escape(course));
        let _ = write!(text, "\n{}", copy_label(course));
    }
    // Keep the requested bounds, even if the first or last session was on another day.
    let from = args["from"].as_str();
    let through = args["through"].as_str();
    if [from, through]
        .into_iter()
        .flatten()
        .any(|date| !schema::date(date))
        || matches!((from, through), (Some(start), Some(end)) if start > end)
    {
        return None;
    }
    let period = match (from, through) {
        (Some(start), Some(end)) if start == end => Some(start.to_owned()),
        (Some(start), Some(end)) => Some(format!("{start} – {end}")),
        (Some(start), None) => Some(format!("{} {start}", lang.text("From", "من"))),
        (None, Some(end)) => Some(format!("{} {end}", lang.text("Through", "حتى"))),
        _ => None,
    };
    if let Some(period) = period {
        let _ = write!(body, "<p><bdi>{period}</bdi></p>");
        let _ = write!(text, "\n{period}");
    }
    if let Some(rate) = counts.rate {
        let label = lang.text("Attendance rate", "نسبة الحضور");
        let _ = write!(
            body,
            r#"<p>{label} <strong dir="ltr">{rate}%</strong></p><progress value="{rate}" max="100"></progress>"#
        );
        let _ = write!(text, "\n{label}: {rate}%");
    }
    body.push_str("</header><dl>");
    for (status, count) in STATUSES
        .into_iter()
        .zip([counts.present, counts.absent, counts.excused])
    {
        let label = status.label(lang);
        let key = status.key();
        let _ = write!(
            body,
            r#"<div><dt data-status="{key}">{label}</dt><dd>{count}</dd></div>"#
        );
        let _ = write!(text, "\n{label}: {count}");
    }
    let total = lang.text("Recorded sessions", "الجلسات المسجّلة");
    let _ = write!(
        body,
        "<div><dt>{total}</dt><dd>{}</dd></div></dl>",
        counts.total
    );
    let _ = write!(text, "\n{total}: {}", counts.total);

    if marks.is_empty() {
        let empty = lang.text("No attendance marks recorded.", "لا توجد سجلات حضور.");
        let _ = write!(body, "<p>{empty}</p></article>");
        let _ = write!(text, "\n{empty}");
        return html::widget(&text, &body);
    }

    let mut rows = Vec::new();
    let mut body_size = body.len();
    let mut text_rows = 0;
    for mark in marks.iter().take(MAX_ROWS) {
        let date = mark.date;
        let key = mark.status.key();
        let status = mark.status.label(lang);
        let mut row = format!(r#"<tr><th scope="row"><time dir="ltr">{date}</time></th>"#);
        let mut line = format!("\n{date}");
        if show_course {
            let course = mark.course_label(&names, lang);
            if !tools::safe_label(course) {
                return None;
            }
            let _ = write!(row, "<td><bdi>{}</bdi></td>", escape(course));
            let _ = write!(line, " · {}", copy_label(course));
        }
        let _ = write!(row, r#"<td data-status="{key}">{status}"#);
        let _ = write!(line, " · {status}");
        if mark.inferred {
            let inferred = lang.text("Inferred", "مستنتج");
            let _ = write!(row, " <small>({inferred})</small>");
            let _ = write!(line, " ({inferred})");
        }
        row.push_str("</td></tr>");
        // Reserve room for both table headers, the details wrapper, and the omission notice.
        if body_size + row.len() + 1024 > html::HTML_LIMIT {
            break;
        }
        body_size += row.len();
        rows.push(row);
        // Copy and Telegram share the same prefix of the displayed marks.
        if text_rows + 1 == rows.len()
            && text.encode_utf16().count() + line.encode_utf16().count() + 80 <= html::TEXT_LIMIT
        {
            text.push_str(&line);
            text_rows += 1;
        }
    }
    let recent = RECENT_ROWS.min(rows.len());
    table(&mut body, &rows[..recent], show_course, lang);
    if recent < rows.len() {
        let older = lang.text("Older records", "السجلات الأقدم");
        let _ = write!(body, "<details><summary>{older}</summary>");
        table(&mut body, &rows[recent..], show_course, lang);
        body.push_str("</details>");
    }
    if rows.len() < marks.len() {
        let _ = write!(body, "<p>{}</p>", omitted(marks.len() - rows.len(), lang));
    }
    if text_rows < marks.len() {
        let _ = write!(text, "\n{}", omitted(marks.len() - text_rows, lang));
    }
    body.push_str("</article>");
    html::widget(&text, &body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parts(raw: &Value, lang: Language) -> (String, String) {
        let Some(Reply::Widget { text, html }) = render_scoped(raw, &Value::Null, lang) else {
            panic!("expected student attendance report");
        };
        (text, html)
    }

    #[test]
    fn presents_effective_rows_in_date_order_without_private_fields() {
        let raw = json!({
            "student": {"name": "Example & <Student>", "studentId": "abcdefab-abcd-abcd-abcd-abcdefabcdef", "phone": "041 111 1111"},
            "courses": [
                {"courseId": "course-a", "name": "Course & A", "active": false},
                {"courseId": "course-b", "name": "Course B", "active": true},
            ],
            "attendance": [
                {"date": "2026-03-01", "status": "excused", "courseId": null, "courseName": null, "inferred": false},
                {"date": "2026-03-03", "status": "absent", "courseId": "course-a", "courseName": null, "inferred": true},
                {"date": "2026-03-02", "status": "present", "courseId": "course-b", "courseName": "Course B", "eventId": "test-event"},
            ],
            "attendanceSummary": {"present": 1, "absent": 1, "excused": 1, "total": 3, "rate": 33},
            "notes": [{"body": "confidential note"}],
        });
        let (text, html) = parts(&raw, Language::En);
        for output in [&text, &html] {
            assert!(output.find("2026-03-03").unwrap() < output.find("2026-03-02").unwrap());
            assert!(output.find("2026-03-02").unwrap() < output.find("2026-03-01").unwrap());
            assert!(output.contains("No course"));
            assert!(output.contains("33%"));
            for private in [
                "abcdefab",
                "041 111 1111",
                "test-event",
                "confidential note",
                "course-a",
            ] {
                assert!(!output.contains(private));
            }
        }
        assert!(text.contains("2026-03-03 · Course & A · Absent (Inferred)"));
        assert!(html.contains("<h3><bdi>Example &amp; &lt;Student&gt;</bdi></h3>"));
        assert!(html.contains(r#"<progress value="33" max="100">"#));
        assert!(html.contains(r#"data-status="absent">Absent <small>(Inferred)</small>"#));
    }

    #[test]
    fn localizes_empty_history_without_inventing_a_rate() {
        let mut raw = json!({
            "student": {"name": "طالب تجريبي"},
            "courses": [{"courseId": "course-a", "name": "دورة"}],
            "attendance": [],
            "attendanceSummary": {"present": 0, "absent": 0, "excused": 0, "total": 0, "rate": null},
        });
        let (text, html) = parts(&raw, Language::Ar);
        assert!(text.contains("لا توجد سجلات حضور."));
        assert!(html.starts_with(r#"<article dir="rtl">"#));
        assert!(!html.contains("<progress"));
        assert!(!html.contains("<table"));
        let args = json!({"courseId":"course-a","from":"2026-03-01","through":"2026-03-31"});
        let Some(Reply::Widget { text, html }) = render_scoped(&raw, &args, Language::Ar) else {
            panic!("expected scoped empty history");
        };
        for output in [text, html] {
            assert!(output.contains("دورة"));
            assert!(output.contains("2026-03-01 – 2026-03-31"));
        }
        raw["attendanceSummary"]["rate"] = json!(0);
        assert!(render_scoped(&raw, &args, Language::Ar).is_none());
    }

    #[test]
    fn history_shows_each_effective_mark_once_with_the_requested_range() {
        for (locale, lang, name, course) in [
            ("en", Language::En, "Sample Learner", "Reading & Recitation"),
            ("ar", Language::Ar, "طالب تجريبي", "القراءة والتجويد"),
        ] {
            let attendance: Vec<_> = (1..=9)
                .map(|day| {
                    json!({
                        "date":format!("2026-11-{day:02}"), "courseId":"demo", "inferred":day==7,
                        "status":match day { 7|4 => "absent", 8 => "excused", _ => "present" }
                    })
                })
                .collect();
            let raw = json!({
                "student":{"name":name}, "courses":[{"name":course,"courseId":"demo"}],
                "attendance":attendance, "attendanceSummary":{"total":9,"present":6,"absent":2,"excused":1,"rate":67}
            });
            let scope = json!({"courseId":"demo","from":"2026-11-01","through":"2026-11-30"});
            let Some(Reply::Widget { text, html }) = render_scoped(&raw, &scope, lang) else {
                panic!("expected report in {locale}");
            };
            assert!(text.contains(course) && text.contains("67%"));
            assert!(text.contains("2026-11-01 – 2026-11-30"));
            let (recent, earlier) = html.split_once("<details>").unwrap();
            assert_eq!(recent.matches("<time ").count(), 6);
            assert_eq!(earlier.matches("<time ").count(), 3);
            assert_eq!(html.matches("2026-11-07").count(), 1);
            assert!(recent.contains(lang.text("Inferred", "مستنتج")));
            assert!(recent.contains(r#"<strong dir="ltr">67%</strong>"#));
        }
    }

    #[test]
    fn shows_older_marks_once_and_counts_omitted_rows() {
        let course_name = "Course".repeat(29);
        let marks: Vec<_> = (0..45)
            .map(|i| {
                let date = format!("2026-{:02}-{:02}", 1 + i / 28, 1 + i % 28);
                json!({"date": date, "status": "present", "courseName": course_name, "courseId": if i % 2 == 0 { "a" } else { "b" }})
            })
            .collect();
        let mut raw = json!({
            "student": {"name": "Example Student"},
            "courses": [],
            "attendance": marks,
            "attendanceSummary": {"present": 45, "absent": 0, "excused": 0, "total": 45, "rate": 100},
        });
        let (text, html) = parts(&raw, Language::En);
        assert!(html.contains("<details><summary>Older records</summary>"));
        assert_eq!(html.matches("2026-02-17").count(), 1);
        assert!(html.contains("Records omitted: 5"));
        assert!(text.contains("Records omitted:"));
        assert!(text.encode_utf16().count() <= html::TEXT_LIMIT);
        raw["attendanceSummary"]["rate"] = json!(90);
        assert!(render_scoped(&raw, &Value::Null, Language::En).is_none());
    }
}
