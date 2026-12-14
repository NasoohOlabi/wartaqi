use serde::Deserialize;
use serde_json::{Value, json};

use crate::{Language, Reply, Result};

mod html;
mod session;

const MAX_HTML: usize = 24_000;
const MAX_TEXT: usize = 1_000;
const MAX_DEPTH: usize = 16;
const MAX_ELEMENTS: usize = 1_200;

pub(super) fn definition() -> Value {
    let description = format!(
        r#"Render current authorized records as an inline report. Omit internal IDs and contact details.
Use semantic nesting and only these lowercase tags: {}. Close all except hr and br.
The only attribute is value on meter, as in <meter value="75">75%</meter> (integer 0–100).
Escape text with &amp; &lt; &gt; &quot; &#39;.
HTML limits: {MAX_HTML} UTF-8 bytes, {MAX_ELEMENTS} elements, depth {MAX_DEPTH}."#,
        html::TAGS
    );
    json!({
        "type": "function",
        "function": {
            "name": "render_html_report",
            "description": description,
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string", "maxLength": MAX_TEXT,
                        "description": "Plain-text summary. Limit is 1000 UTF-8 bytes."
                    },
                    "html": {
                        "type": "string", "maxLength": MAX_HTML
                    }
                },
                "required": ["text", "html"],
                "additionalProperties": false
            }
        }
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    text: String,
    html: String,
}

pub(super) fn finish(arguments: &str) -> Result<Reply> {
    // A JSON escape takes at most six bytes for a single-byte decoded character.
    if arguments.len() > (MAX_HTML + MAX_TEXT) * 6 + 512 {
        return Err("report arguments too large".into());
    }
    let Arguments { text, html } =
        serde_json::from_str(arguments).map_err(|_| "invalid report arguments")?;
    reply(text, html).ok_or_else(|| "invalid inline report".into())
}

pub(super) fn from_answer(text: &str, lang: Language) -> Option<Reply> {
    let (text, html) = session::render(text, lang)?;
    reply(text, html)
}

fn reply(text: String, html: String) -> Option<Reply> {
    (text.len() <= MAX_TEXT
        && !text.trim().is_empty()
        && html::safe_summary(&text)
        && html.len() <= MAX_HTML
        && html::valid(&html))
    .then_some(Reply::InlineReport { text, html })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn definition_and_result_match_the_function_contract() {
        let definition = definition();
        let function = &definition["function"];
        assert_eq!(definition["type"], "function");
        assert_eq!(function["name"], "render_html_report");
        assert_eq!(function["parameters"]["required"], json!(["text", "html"]));
        assert_eq!(function["parameters"]["additionalProperties"], false);
        assert!(
            function["description"]
                .as_str()
                .unwrap()
                .contains(html::TAGS)
        );

        let text = "حضور دورة 7 — 2026-12-14";
        let html = "<section><h2>الحضور</h2> <p>حاضر: ٧ من ١٢ في ٢٠٢٦-١٢-١٤</p></section>";
        let reply = finish(&json!({"text": text, "html": html}).to_string());
        assert!(
            matches!(reply, Ok(Reply::InlineReport { text: got, html: body })
            if got == text && body == html)
        );
    }

    #[test]
    fn arguments_and_summary_are_bounded_and_plain() {
        let html = "<p>Results</p>";
        for text in [
            "",
            " <p>Results</p>",
            "Go to https://example.test",
            "Session 89fb135f-5223-4605-b885-699dfea83715",
            "secret: demo-value",
            "Unsafe\u{0000}summary",
        ] {
            assert!(finish(&json!({"text": text, "html": html}).to_string()).is_err());
        }
        for input in [
            r#"{"html":"<p>Results</p>"}"#,
            r#"{"text":"Results","html":4}"#,
            r#"{"text":"Results","html":"<p>Results</p>","other":true}"#,
            r#"{"text":"Results","text":"Changed","html":"<p>Results</p>"}"#,
        ] {
            assert!(finish(input).is_err());
        }
        let allowed = "ن".repeat(MAX_TEXT / 2);
        assert!(finish(&json!({"text": allowed, "html": html}).to_string()).is_ok());
        assert!(finish(&json!({"text": format!("{allowed}ن"), "html": html}).to_string()).is_err());
        let allowed_html = format!("<p>{}</p>", "a".repeat(MAX_HTML - 7));
        assert!(finish(&json!({"text":"Results","html":allowed_html}).to_string()).is_ok());
        assert!(
            finish(&json!({"text":"Results","html":format!("{allowed_html} ")}).to_string())
                .is_err()
        );
    }
}
