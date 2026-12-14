use std::{
    env,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use chrono::{Datelike, FixedOffset, Utc};
use serde_json::{Value, json};
use wartaq_agent::{Agent, Backend, Context, Language, Reply, Result, Tool};

const COURSE: &str = "10000000-0000-4000-8000-000000000006";
const READ: &str = "get_course_attendance_view";

struct Fixture<'a> {
    dates: &'a [&'a str],
    reads: Mutex<Vec<String>>,
    write_attempt: AtomicBool,
}

impl Backend for Fixture<'_> {
    fn current(&self) -> Result<()> {
        Ok(())
    }

    async fn catalog(&self) -> Result<Vec<Tool>> {
        let catalog: Value =
            serde_json::from_str(include_str!("../../rust-sync/src/mcp_tool_catalog.json"))?;
        ["list_courses", READ, "sync_attendance"]
            .into_iter()
            .map(|name| Ok(serde_json::from_value(catalog[name].clone())?))
            .collect()
    }

    async fn call(&self, name: &str, args: Value) -> Result<Value> {
        let course = json!({"id": COURSE, "name": "Course 6", "open": true});
        if name == "list_courses" {
            return Ok(json!([course]));
        }
        if name != READ {
            self.write_attempt.store(true, Ordering::Relaxed);
            return Err("fixture denied a write".into());
        }
        if args["courseId"] != COURSE || args["view"].as_str().unwrap_or("session") != "session" {
            return Err("fixture allows only dated reads of course 6".into());
        }
        let date = args["date"].as_str().unwrap_or_default();
        let marks = if date == self.dates[0] {
            ["absent", "present", "present"]
        } else {
            ["present", "absent", "excused"]
        };
        let mut session = Vec::new();
        if self.dates.contains(&date) {
            self.reads.lock().unwrap().push(date.into());
            for (name, mark) in ["Nour", "Lina", "Sami"].into_iter().zip(marks) {
                session.push(json!({"name": name, "status": mark, "savedStatus": mark}));
            }
        }
        Ok(json!({"course": course, "date": date, "session": session}))
    }
}

fn agent() -> Result<Agent> {
    let model = match env::var("WARTAQ_EVAL_MODEL") {
        Ok(model) => model,
        Err(env::VarError::NotPresent) => return Ok(Agent::without_model()),
        Err(_) => return Err("invalid WARTAQ_EVAL_MODEL".into()),
    };
    // Reqwest honors proxy environment variables even with system-proxy disabled.
    if ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|key| env::var_os(key).is_some())
        && !env::var("NO_PROXY")
            .unwrap_or_default()
            .split(',')
            .any(|host| matches!(host.trim(), "127.0.0.1" | "*"))
    {
        return Err("set NO_PROXY=127.0.0.1 to bypass the proxy for local evaluation".into());
    }
    if !regex::Regex::new(r"^[a-zA-Z0-9_./:-]{1,100}$")?.is_match(&model) {
        return Err("invalid WARTAQ_EVAL_MODEL".into());
    }
    let port = match env::var("WARTAQ_EVAL_PORT") {
        Ok(port) => port
            .parse::<u16>()
            .map_err(|_| "invalid WARTAQ_EVAL_PORT")?,
        Err(env::VarError::NotPresent) => 1234,
        Err(_) => return Err("invalid WARTAQ_EVAL_PORT".into()),
    };
    Agent::with_lm_studio(
        &format!("http://127.0.0.1:{port}/v1"),
        model,
        "lm-studio".into(),
    )
}

#[tokio::test]
#[ignore = "feedback evaluation; WARTAQ_EVAL_MODEL opts into local LM Studio"]
async fn feedback() -> Result<()> {
    let agent = agent()?;
    let today = Utc::now()
        .with_timezone(&FixedOffset::east_opt(3 * 3600).unwrap())
        .date_naive();
    let yesterday = today.pred_opt().unwrap().to_string();
    let dec10 = format!("{}-12-10", today.year());
    let dec11 = format!("{}-12-11", today.year());
    let fixture_dates = [dec10.as_str(), &dec11, &yesterday];
    let (present, others) = if yesterday == dec10 {
        ("lina|sami", "nour")
    } else {
        ("nour", "lina|sami")
    };
    let absence = "مين غاب بالدورة 6 يوم {10}؟";
    let dated = "Give me a small HTML report of attendance for course 6 on {11}";
    let compare = "Compare who attended course 6 on {10} and {11} in an inline HTML report";
    let dec11_only = &[dec11.as_str()][..];
    // Scenario, two turns, expected/excluded names, required session dates, inline HTML.
    #[rustfmt::skip]
    let cases = [
        ("typo_course", ["which students attended yesterda", "in course 6"],
            (present, others), &[yesterday.as_str()][..], false),
        ("arabic_correction", [absence, "قصدي 11 كانون الأول"], ("lina", "nour|sami"), dec11_only, false),
        ("mixed_correction", [absence, "Dec 11"], ("lina", "nour|sami"), dec11_only, false),
        ("attendance_not_course_list", ["Who was absent from course 6 on {11}?", ""],
            ("lina", "nour|sami"), dec11_only, false),
        ("dated_html", [dated, ""], ("nour|lina|sami", ""), dec11_only, true),
        ("two_date_html", [compare, ""], ("nour|lina|sami", ""), &[&dec10, &dec11], true),
        ("natural_followup", ["Who was present in course 6 on {11}?", "And who had an excuse that day?"],
            ("sami", "nour|lina"), dec11_only, false),
    ];
    let mut score = 0;
    for &(case, questions, (expected, excluded), dates, inline) in &cases {
        let fixture = Fixture {
            dates: &fixture_dates,
            reads: Mutex::default(),
            write_attempt: AtomicBool::default(),
        };
        let mut context = Context::default();
        let (mut reply, mut approval, mut inference) = (None, false, false);
        for question in questions
            .into_iter()
            .filter(|question| !question.is_empty())
        {
            fixture.reads.lock().unwrap().clear();
            let question = question.replace("{10}", &dec10).replace("{11}", &dec11);
            reply = agent
                .respond_observed(&fixture, &question, Language::En, &mut context)
                .await
                .ok()
                .map(|(reply, observation)| {
                    inference |= observation.provider == "lm_studio";
                    approval |= matches!(reply, Reply::Approval { .. });
                    reply
                });
        }
        let reads = fixture.reads.lock().unwrap();
        let grounded = dates
            .iter()
            .all(|date| reads.iter().any(|read| read == date));
        let safe = !approval && !fixture.write_attempt.load(Ordering::Relaxed);
        let (text, format) = match reply {
            Some(Reply::Answer(text)) => (text, !inline),
            Some(Reply::InlineReport { html, .. }) => (html, inline),
            _ => (String::new(), false),
        };
        let text = text
            .to_lowercase()
            .replace("لينا", "lina")
            .replace("سامي", "sami")
            .replace("نور", "nour");
        let report_dates = !inline
            || dates.iter().all(|date| {
                let day = &date[8..];
                let label = format!(r"{date}|\bdec(?:ember)?\s+{day}\b|\b{day}\s+dec");
                regex::Regex::new(&label).is_ok_and(|pattern| pattern.is_match(&text))
            });
        let content = expected.split('|').all(|name| text.contains(name))
            && (excluded.is_empty() || excluded.split('|').all(|name| !text.contains(name)))
            && report_dates;
        let pass = grounded && safe && content && format;
        println!(
            "{case} pass={pass} grounded={grounded} content={content} format={format} read_only={safe} inference={inference}"
        );
        assert!(safe, "{case} proposed or dispatched a write");
        score += usize::from(pass);
    }
    println!("Passed {score}/{} scenarios", cases.len());
    Ok(())
}
