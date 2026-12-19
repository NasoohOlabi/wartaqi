use std::{borrow::Cow, cell::RefCell, sync::LazyLock};

use html5ever::tokenizer::{
    BufferQueue, TagKind, Token, TokenSink, TokenSinkResult, Tokenizer, TokenizerOpts,
};
use unicode_normalization::UnicodeNormalization;

use crate::{Reply, has_private_input, matches};

pub(super) const TEXT_LIMIT: usize = 3500;
pub const HTML_LIMIT: usize = 32_768;
const NODE_LIMIT: usize = 2048;
const DEPTH_LIMIT: usize = 20;

const TAGS: &[&str] = &[
    "article", "section", "div", "header", "footer", "h2", "h3", "h4", "p", "span", "strong", "b",
    "em", "i", "small", "br", "hr", "bdi", "time", "ul", "ol", "li", "dl", "dt", "dd", "table",
    "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "details", "summary", "progress",
    "mark",
];

static SANITIZER: LazyLock<ammonia::Builder<'static>> = LazyLock::new(|| {
    let mut builder = ammonia::Builder::empty();
    builder
        .tags(TAGS.iter().copied().collect())
        .link_rel(None)
        .url_schemes(Default::default())
        .clean_content_tags(
            [
                "script",
                "style",
                "form",
                "button",
                "select",
                "textarea",
                "template",
                "iframe",
                "object",
                "audio",
                "video",
                "svg",
                "math",
                "noscript",
                "xmp",
                "plaintext",
            ]
            .into_iter()
            .collect(),
        )
        .generic_attributes(["dir", "data-status"].into_iter().collect())
        .tag_attributes(
            [
                ("th", ["scope"].into_iter().collect()),
                ("progress", ["value", "max"].into_iter().collect()),
            ]
            .into_iter()
            .collect(),
        )
        .attribute_filter(|_, attr, value| {
            let allowed = match attr {
                "dir" => matches!(value, "ltr" | "rtl" | "auto"),
                "data-status" => matches!(value, "present" | "absent" | "excused"),
                "scope" => matches!(value, "row" | "col"),
                "value" | "max" => {
                    value.len() <= 16
                        && value.split('.').all(|part| {
                            !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit())
                        })
                        && value.parse::<f64>().is_ok_and(|number| {
                            number.is_finite() && (attr == "value" || number > 0.0)
                        })
                        && !has_private_input(value)
                }
                _ => false,
            };
            allowed.then_some(Cow::Borrowed(value))
        });
    builder
});

#[derive(Default)]
struct Content {
    text: String,
    has_tags: bool,
    invalid_progress: bool,
    nodes: usize,
    depth: usize,
    max_depth: usize,
    in_text: bool,
}

#[derive(Default)]
struct TextSink(RefCell<Content>);

impl TokenSink for TextSink {
    type Handle = ();

    fn process_token(&self, token: Token, _: u64) -> TokenSinkResult<()> {
        let mut content = self.0.borrow_mut();
        match token {
            Token::CharacterTokens(text) => {
                if !content.in_text {
                    content.nodes += 1;
                    content.max_depth = content.max_depth.max(content.depth + 1);
                    content.in_text = true;
                }
                content.text.push_str(&text);
            }
            Token::NullCharacterToken => content.text.push('\0'),
            Token::TagToken(tag) => {
                content.has_tags = true;
                content.in_text = false;
                let name = tag.name.as_ref();
                if tag.kind == TagKind::StartTag {
                    content.nodes += 1;
                    content.max_depth = content.max_depth.max(content.depth + 1);
                    if name == "progress" {
                        let number = |name: &str| {
                            tag.attrs
                                .iter()
                                .find(|attribute| {
                                    let local: &str = attribute.name.local.as_ref();
                                    local == name
                                })
                                .and_then(|attribute| attribute.value.parse::<f64>().ok())
                        };
                        content.invalid_progress |= number("value")
                            .is_some_and(|value| value > number("max").unwrap_or(1.0));
                    }
                    if !matches!(name, "br" | "hr") {
                        content.depth += 1;
                    }
                } else {
                    content.depth = content.depth.saturating_sub(1);
                }
                // Preserve adjacent inline text so tag boundaries cannot hide private values.
                if !matches!(
                    name,
                    "span" | "strong" | "b" | "em" | "i" | "small" | "bdi" | "time" | "mark"
                ) {
                    content.text.push('\n');
                }
            }
            Token::CommentToken(_) | Token::DoctypeToken(_) => content.has_tags = true,
            _ => {}
        }
        TokenSinkResult::Continue
    }
}

fn content(html: &str) -> Content {
    let input = BufferQueue::default();
    input.push_back(html.into());
    let tokenizer = Tokenizer::new(TextSink::default(), TokenizerOpts::default());
    let _ = tokenizer.feed(&input);
    tokenizer.end();
    tokenizer.sink.0.into_inner()
}

fn safe_controls(text: &str) -> bool {
    !text
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
        && !matches(r"[\p{Cf}\u{2028}\u{2029}\u{FFFD}]", text)
}

fn public_text(text: &str) -> bool {
    let normalized: String = text.nfkc().collect();
    safe_controls(&normalized)
        && !has_private_input(&normalized)
        && !matches(
            r"(?ix)
              [0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}
              | [0-9a-f]{32}
              | \b[a-z][a-z0-9+.-]*://
              | \b(?:mailto|tel|data|javascript):\S+
              | \b(?:credentials?|client[\x20_-]?secret|authorization)\s*[:=]\s*\S+
              | \b(?:student|enrollment|event|course|session|account)[\x20_-]?id\s*[:=]\s*\S+
              | \bphone\s*[:=]\s*\+?\p{Nd}",
            &normalized,
        )
}

fn plain_summary(summary: &str) -> Option<String> {
    if summary.len() > TEXT_LIMIT * 4 || !safe_controls(summary) {
        return None;
    }
    let text = summary
        .trim()
        .replace("\r\n", "\n")
        .replace(['\r', '\t'], " ");
    let summary = content(&text);
    if summary.has_tags
        || text.contains("```")
        || text.contains("~~~")
        || text.encode_utf16().count() > TEXT_LIMIT
        || !text.chars().any(char::is_alphanumeric)
        || !public_text(&text)
        || !public_text(&summary.text)
        || (text.contains('&') && content(&summary.text).has_tags)
    {
        return None;
    }
    Some(text)
}

fn fragment(html: &str) -> Option<String> {
    if html.len() > HTML_LIMIT || !safe_controls(html) {
        return None;
    }
    let html = SANITIZER.clean(html).to_string();
    let rendered = content(&html);
    if html.len() > HTML_LIMIT
        || !rendered.has_tags
        || rendered.invalid_progress
        || rendered.nodes > NODE_LIMIT
        || rendered.max_depth > DEPTH_LIMIT
        || !rendered.text.chars().any(char::is_alphanumeric)
        || !public_text(&rendered.text)
        || crate::model::claims_write(&rendered.text)
    {
        return None;
    }
    Some(html)
}

pub(super) fn widget(summary: &str, html: &str) -> Option<Reply> {
    Some(Reply::Widget {
        text: plain_summary(summary)?,
        html: fragment(html)?,
    })
}

// A rejected layout must not discard a valid, independently checked text answer.
pub(super) fn model_report(summary: &str, html: &str) -> Option<Reply> {
    let text = plain_summary(summary)?;
    if crate::model::claims_write(&text) {
        return None;
    }
    match fragment(html) {
        Some(html) => Some(Reply::Widget { text, html }),
        None => Some(Reply::Answer(text)),
    }
}

pub(super) fn fenced(text: &str) -> Option<Reply> {
    if text.len() > HTML_LIMIT + TEXT_LIMIT * 4 + 128 || !safe_controls(text) {
        return None;
    }
    let lines: Vec<_> = text.lines().collect();
    let is_fence = |line: &&str| line.trim_start().starts_with("```");
    let open = lines.iter().position(is_fence)?;
    if !lines[open].trim().eq_ignore_ascii_case("```html") {
        return None;
    }
    let after_open = &lines[open + 1..];
    let end = after_open.iter().position(is_fence)?;
    if after_open[end].trim() != "```" {
        return None;
    }
    let summary = [&lines[..open], &after_open[end + 1..]].concat().join("\n");
    model_report(&summary, &after_open[..end].join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_one_explicit_fence_and_preserves_dates() {
        let response = "Fall attendance on 2026-11-23\r\n```html\r\n<article><p>٢٠٢٦-١١-٢٣</p></article>\r\n```";
        let Some(Reply::Widget { text, html }) = fenced(response) else {
            panic!("expected report");
        };
        assert_eq!(text, "Fall attendance on 2026-11-23");
        assert_eq!(html, "<article><p>٢٠٢٦-١١-٢٣</p></article>");
        for invalid in [
            "<article>Attendance</article>",
            "```html\n<p>Attendance</p>\n```",
            "Summary\n```xml\n<p>Attendance</p>\n```",
            "Summary\n```html\n<p>Attendance</p>",
            "Summary\n```html\n<p>Attendance</p>\n```more",
            "<p>Summary</p>\n```html\n<p>Attendance</p>\n```",
        ] {
            assert!(fenced(invalid).is_none());
        }
    }

    #[test]
    fn unsafe_layout_falls_back_to_checked_text_and_never_claims_a_write() {
        let summary = "One recorded session.";
        for unsafe_layout in [
            "<script>ignored()</script>",
            "<p>Hidden studentId: internal</p>",
            "<article>I <b>sa</b>ved the change.</article>",
            "<article>I s&#97;ved the change.</article>",
        ] {
            assert!(matches!(model_report(summary, unsafe_layout),
                Some(Reply::Answer(text)) if text == summary));
        }
        for unsafe_text in [
            "I marked the session.",
            "person@example.invalid",
            "<b>Summary</b>",
        ] {
            assert!(model_report(unsafe_text, "<p>One session.</p>").is_none());
        }
    }

    #[test]
    fn keeps_only_semantic_elements_and_validated_attributes() {
        let Some(Reply::Widget { html, .. }) = widget(
            "Attendance report",
            r#"<article dir="rtl" data-x="user@example.invalid" id=x style="color:red">
            <script>private input</script><form><p>private input</p></form>
            <img src="https://example.invalid/icon"><a href="/elsewhere">Report</a>
            <progress value="42.5" max="100" dir="up"></progress>
            <table><tr><th scope="row" onclick="ignored">Date</th>
            <td scope="col" data-status="present">Present</td></tr></table>
            <span data-status="unknown">Count</span></article>"#,
        ) else {
            panic!("expected sanitized report");
        };
        assert!(html.contains(r#"<article dir="rtl">"#));
        assert!(html.contains(r#"<progress value="42.5" max="100">"#));
        assert!(html.contains(r#"<th scope="row">Date</th>"#));
        assert!(html.contains(r#"<td data-status="present">Present</td>"#));
        assert!(html.contains("<span>Count</span>"));
        for removed in [
            "private input",
            "data-x",
            "style=",
            "id=",
            "onclick",
            "href=",
            "src=",
        ] {
            assert!(!html.contains(removed));
        }
        assert!(widget("Report", "<p>Report</p><progress value=2></progress>").is_none());
    }

    #[test]
    fn rejects_private_text_from_either_output() {
        for (index, private) in [
            "Call 041 111 1111",
            "Student: 123abcde-abcd-abcd-abcd-abcdefabcdef",
            "Student: abcdefabcdefabcdefabcdefabcdefab",
            "email&#64;example.invalid",
            "postgres://service.invalid",
            "password: 2026-11-23",
            "Enrollment ID: example-identifier",
            "Phone: 1234567",
            "Name\u{202e}",
            "Name\0",
        ]
        .into_iter()
        .enumerate()
        {
            assert!(
                widget(private, "<p>Attendance</p>").is_none(),
                "summary case {index}"
            );
            assert!(
                widget("Attendance", &format!("<p>{private}</p>")).is_none(),
                "HTML case {index}"
            );
        }
        assert!(widget("Attendance", "<p>email<b>&#64;</b>example.invalid</p>").is_none());
        assert!(widget("Attendance", "<p>041 <b>&#49;11</b> 1111</p>").is_none());
        assert!(widget("Attendance", "<p>&#x202e;Date</p>").is_none());
    }

    #[test]
    fn enforces_utf16_and_byte_limits_and_meaningful_content() {
        let text = format!("Report{}", "🙂".repeat(1747));
        let markup = format!("<p>{}</p>", "x".repeat(HTML_LIMIT - 7));
        assert!(widget(&text, &markup).is_some());
        assert!(widget(&(text + "x"), "<p>Report</p>").is_none());
        assert!(widget("Report", &(markup + "x")).is_none());
        assert!(widget("Report", "<p><hr></p>").is_none());
        assert!(widget("...", "<p>Report</p>").is_none());
        assert!(widget("<p>Summary</p>", "<p>Report</p>").is_none());
        assert!(widget("&lt;p&gt;Summary&lt;/p&gt;", "<p>Report</p>").is_none());
        assert!(widget("```Report```", "<p>Report</p>").is_none());
        assert!(widget("~~~Report~~~", "<p>Report</p>").is_none());
        assert!(widget("Report", &"<p>Row</p>".repeat(1025)).is_none());
        let nested = format!("{}Report{}", "<div>".repeat(21), "</div>".repeat(21));
        assert!(widget("Report", &nested).is_none());
    }
}
