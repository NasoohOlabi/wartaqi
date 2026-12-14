use std::fmt::Write as _;

use crate::{Language, schema, tools};

use super::html::escape;

const STATUSES: [(&str, &str); 4] = [
    ("Present", "حاضر"),
    ("Absent", "غائب"),
    ("Excused", "معذور"),
    ("Unmarked", "لم يُسجل"),
];
const UNMARKED: usize = 3;

struct Session<'a> {
    course: Option<&'a str>,
    date: &'a str,
    counts: [Option<usize>; STATUSES.len()],
    rows: Vec<(&'a str, &'a str)>,
    empty: bool,
    truncated: bool,
}

fn notice(lang: Language) -> &'static str {
    lang.text(
        "Open Attendance to see the rest.",
        "افتح الحضور لعرض البقية.",
    )
}

fn empty_message(lang: Language) -> &'static str {
    lang.text("No students in this session.", "لا يوجد طلاب.")
}

impl<'a> Session<'a> {
    // This is the deterministic format shared by attendance::render and lookup.
    // Reject partial or unfamiliar answers rather than guessing what a line means.
    fn parse(text: &'a str, lang: Language) -> Option<Self> {
        let mut lines = text.lines().peekable();
        let heading = lines.next()?;
        let (course, date) = match heading.rsplit_once(" — ") {
            Some((course, date)) if tools::safe_label(course) => (Some(course), date),
            Some(_) => return None,
            None => (None, heading),
        };
        if !schema::date(date) {
            return None;
        }

        let mut session = Self {
            course,
            date,
            counts: [None; STATUSES.len()],
            rows: Vec::new(),
            empty: false,
            truncated: false,
        };
        while let Some(line) = lines.next() {
            if line == notice(lang) && lines.peek().is_none() {
                session.truncated = true;
                break;
            }
            if line == empty_message(lang)
                && session.rows.is_empty()
                && session.counts.iter().all(Option::is_none)
                && lines.peek().is_none()
            {
                session.empty = true;
                break;
            }

            let (label, value) = line.rsplit_once(": ")?;
            let status = |value| {
                STATUSES
                    .iter()
                    .position(|&(en, ar)| value == lang.text(en, ar))
            };
            if status(value).is_some() && tools::safe_label(label) {
                session.rows.push((label, value));
            } else {
                let slot = &mut session.counts[status(label)?];
                let count = value.parse::<usize>().ok()?;
                if !session.rows.is_empty() || slot.is_some() || count.to_string() != value {
                    return None;
                }
                *slot = Some(count);
            }
        }
        (session.empty || !session.rows.is_empty() || session.counts.iter().any(Option::is_some))
            .then_some(session)
    }

    fn unmarked_is_saved(&self) -> bool {
        // The four-count summary is projected. A filtered Unmarked count (including
        // the extra count after a zero-match result) comes from saved marks.
        self.counts[UNMARKED].is_some() && self.counts.iter().any(Option::is_none)
    }

    fn render_counts(&self, output: &mut String, lang: Language) -> std::fmt::Result {
        if self.counts.iter().all(Option::is_none) {
            return Ok(());
        }
        output.push_str("<ul>");
        for (index, ((en, ar), count)) in STATUSES.into_iter().zip(self.counts).enumerate() {
            if let Some(count) = count {
                let label = if index == UNMARKED && self.unmarked_is_saved() {
                    lang.text("No saved mark", "بلا علامة محفوظة")
                } else {
                    lang.text(en, ar)
                };
                write!(output, "<li>{label}: <strong>{count}</strong></li>")?;
            }
        }
        output.push_str("</ul>");
        Ok(())
    }

    fn render_rows(&self, output: &mut String, lang: Language) -> std::fmt::Result {
        if self.rows.is_empty() {
            return Ok(());
        }
        let (en, ar) = STATUSES[UNMARKED];
        let saved = self.unmarked_is_saved()
            && self
                .rows
                .iter()
                .all(|&(_, status)| status == lang.text(en, ar));
        let status = if saved {
            lang.text("Saved mark", "العلامة المحفوظة")
        } else {
            lang.text("Attendance status", "حالة الحضور")
        };
        write!(
            output,
            "<table><caption>{}</caption><thead><tr><th>{}</th><th>{status}</th></tr></thead><tbody>",
            lang.text("Session records", "سجلات الجلسة"),
            lang.text("Student", "الطالب"),
        )?;
        for &(name, status) in &self.rows {
            output.push_str("<tr><td>");
            escape(output, name);
            output.push_str("</td><td>");
            escape(output, status);
            output.push_str("</td></tr>");
        }
        output.push_str("</tbody></table>");
        Ok(())
    }
}

pub(super) fn render(answer: &str, lang: Language) -> Option<(String, String)> {
    let session = Session::parse(answer, lang)?;
    let title = lang.text("Session attendance", "حضور الجلسة");
    let mut text = format!("{title} — {}", session.date);
    let mut html = format!("<article><header><h2>{title}</h2>");
    if let Some(course) = session.course {
        html.push_str("<h3>");
        escape(&mut html, course);
        html.push_str("</h3>");
    }
    write!(html, "<p>{}</p></header>", session.date).ok()?;
    if session.empty {
        let empty = empty_message(lang);
        write!(html, "<p>{empty}</p>").ok()?;
        write!(text, "\n{empty}").ok()?;
    }
    session.render_counts(&mut html, lang).ok()?;
    session.render_rows(&mut html, lang).ok()?;
    if session.truncated {
        let notice = notice(lang);
        write!(html, "<footer><p>{notice}</p></footer>").ok()?;
        write!(text, "\n{notice}").ok()?;
    }
    html.push_str("</article>");
    Some((text, html))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use crate::{Reply, attendance, report::from_answer};

    use super::*;

    fn report(answer: &str, lang: Language) -> (String, String) {
        let Some(Reply::InlineReport { text, html }) = from_answer(answer, lang) else {
            panic!("expected an inline report");
        };
        (text, html)
    }

    #[test]
    fn renders_real_rows_with_escaped_names_and_keeps_effective_status() {
        let raw = json!({
            "course":{"id":"89fb135f-5223-4605-b885-699dfea83715","name":"Reading & Writing","open":true},
            "date":"2026-12-14",
            "session":[
                {"name":"Demo <O'Neil>","status":"present","savedStatus":"present"},
                {"name":"Demo: Lina \"L\"","status":"absent","savedStatus":"unmarked"}
            ]
        });
        let answer = attendance::render(&raw, Language::En).unwrap();
        let (text, html) = report(&answer, Language::En);
        assert!(text.contains("2026-12-14"));
        assert!(html.contains("<h3>Reading &amp; Writing</h3>"));
        assert!(html.contains("<th>Student</th><th>Attendance status</th>"));
        assert!(html.contains("<tr><td>Demo &lt;O&#39;Neil&gt;</td><td>Present</td></tr>"));
        assert!(html.contains("<tr><td>Demo: Lina &quot;L&quot;</td><td>Absent</td></tr>"));
        assert!(!html.contains("No saved mark"));
        assert!(!html.contains("89fb135f"));
    }

    #[test]
    fn distinguishes_saved_filters_and_effective_counts_in_arabic() {
        let (_, html) = report(
            "الدورة ٧ — 2026-12-14\nلم يُسجل: 2\nطالب تجريبي: لم يُسجل",
            Language::Ar,
        );
        assert!(html.contains("<h2>حضور الجلسة</h2>"));
        assert!(html.contains("<h3>الدورة ٧</h3>"));
        assert!(html.contains("بلا علامة محفوظة: <strong>2</strong>"));
        assert!(html.contains("<th>الطالب</th><th>العلامة المحفوظة</th>"));
        assert!(html.contains("<td>طالب تجريبي</td><td>لم يُسجل</td>"));

        let (_, html) = report(
            "الدورة ٧ — 2026-12-14\nحاضر: 10000\nغائب: 0\nمعذور: 0\nلم يُسجل: 0",
            Language::Ar,
        );
        assert!(html.contains("حاضر: <strong>10000</strong>"));
        assert!(html.contains("لم يُسجل: <strong>0</strong>"));
        assert!(!html.contains("<table>"));
        assert!(!html.contains("بلا علامة محفوظة"));
    }

    #[test]
    fn keeps_long_rows_complete_and_preserves_the_truncation_notice() {
        for long_name in [format!("Demo {}", "ن".repeat(195)), "\"".repeat(200)] {
            let raw = json!({
                "date":"2026-12-14",
                "session":vec![json!({"name":long_name,"status":"present"}); 31]
            });
            let answer = attendance::render(&raw, Language::Ar).unwrap();
            let (text, html) = report(&answer, Language::Ar);
            let row_count = answer
                .lines()
                .filter(|line| line.ends_with(": حاضر"))
                .count();
            let mut escaped = String::new();
            escape(&mut escaped, &long_name);
            assert!(row_count > 0 && row_count < 31);
            assert_eq!(
                html.matches(&format!("<td>{escaped}</td>")).count(),
                row_count
            );
            assert!(html.contains(notice(Language::Ar)));
            assert!(text.ends_with(notice(Language::Ar)));
        }
    }

    #[test]
    fn renders_only_recognizable_session_answers() {
        let (text, html) = report("2026-12-14\nNo students in this session.", Language::En);
        assert!(text.ends_with("No students in this session."));
        assert!(html.contains("<p>No students in this session.</p>"));
        assert!(!html.contains("<table>"));
        for answer in [
            "Which course should I check for 2026-12-14?",
            "Demo Course — 2026-12-14",
            "Demo Course — 2026-12-34\nDemo Lina: Present",
            "Demo Course — 2026-12-14\nDemo Lina: Pres",
            "Demo Course — 2026-12-14\nOpen Attendance to see the rest.",
            "Demo Course — 2026-12-14\n89fb135f-5223-4605-b885-699dfea83715: Present",
        ] {
            assert!(from_answer(answer, Language::En).is_none(), "{answer}");
        }
    }
}
