use crate::{has_private_input, matches};

use super::{MAX_DEPTH, MAX_ELEMENTS};

pub(super) const TAGS: &str = "h2 h3 h4 p strong em small ul ol li section article header footer table caption thead tbody tfoot tr th td blockquote hr br meter";

#[derive(Default)]
struct Frame<'a> {
    tag: &'a str,
    last_child: &'a str,
}

fn inline(tag: &str) -> bool {
    matches!(tag, "strong" | "em" | "small" | "br" | "meter")
}

fn structural(tag: &str) -> bool {
    matches!(
        tag,
        "" | "ul" | "ol" | "table" | "thead" | "tbody" | "tfoot" | "tr"
    )
}

impl Frame<'_> {
    fn allows(&self, child: &str) -> bool {
        match self.tag {
            "ul" | "ol" => child == "li",
            "thead" | "tbody" | "tfoot" => child == "tr",
            "tr" => matches!(child, "th" | "td"),
            "table" => match child {
                "caption" => self.last_child.is_empty(),
                "thead" => matches!(self.last_child, "" | "caption"),
                "tbody" => matches!(self.last_child, "" | "caption" | "thead" | "tbody"),
                "tr" => matches!(self.last_child, "" | "caption" | "thead" | "tr"),
                "tfoot" => self.last_child != "tfoot",
                _ => false,
            },
            "h2" | "h3" | "h4" | "p" | "caption" | "strong" | "em" | "small" | "meter" => {
                inline(child)
            }
            _ => !matches!(
                child,
                "li" | "caption" | "thead" | "tbody" | "tfoot" | "tr" | "th" | "td"
            ),
        }
    }
}

fn opening_tag(token: &str) -> Option<&str> {
    if let Some(value) = token
        .strip_prefix("meter value=\"")
        .and_then(|value| value.strip_suffix('"'))
    {
        let canonical = !value.starts_with('0') || value == "0";
        return (canonical
            && value.as_bytes().iter().all(u8::is_ascii_digit)
            && value.parse::<u8>().is_ok_and(|value| value <= 100))
        .then_some("meter");
    }
    (token != "meter" && TAGS.split_ascii_whitespace().any(|tag| tag == token)).then_some(token)
}

fn safe_chars(text: &str) -> bool {
    text.chars().all(|ch| {
        (!ch.is_control() || matches!(ch, '\t' | '\r' | '\n'))
            && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    })
}

fn private(text: &str) -> bool {
    // Detect encoded or inline-split URLs, identifiers and familiar credential formats
    // on the visible text rather than on the markup.
    let text: String = text
        .chars()
        .filter(|ch| {
            !matches!(
                ch,
                '\u{00ad}' | '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}'
            )
        })
        .collect();
    has_private_input(&text)
        || matches(
            r#"(?ix)
            \b[a-z][a-z0-9+.-]*://
            | //[\w.-]+(?:/|\.[\w-]+)
            | //\[[0-9a-f:.]+\]
            | \b(?:javascript|vbscript|data|mailto|file|tel|sms|blob):\S
            | \b(?:[a-z0-9-]+\.)+(?:com|org|net|edu|gov|io|app|dev|test|local|me|co|sy)(?:\b|/)
            | \b(?:[a-z0-9][a-z0-9-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)\b
            | \b(?:localhost|(?:[0-9]{1,3}\.){3}[0-9]{1,3})(?:/|:[0-9])
            | [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}
            | \b[0-9a-f]{24,128}\b
            | \b(?:student|enrollment|teacher|course|event|account|record|user|request|session)[_ -]?id"?\s*[:=]\s*\S+
            | \b(?:password|[a-z0-9_-]*token|[a-z0-9_-]*secret|[a-z0-9_-]*api[_ -]?key)"?\s*[:=]\s*\S+
            | \b(?:sk_live_|xox[baprs]-|AIza)[a-z0-9_-]{12,}\b"#,
            &text,
        )
}

pub(super) fn safe_summary(text: &str) -> bool {
    safe_chars(text) && !matches(r"<\s*(?:/?\s*[A-Za-z]|[!?])", text) && !private(text)
}

const ENTITIES: [(&str, char); 5] = [
    ("&amp;", '&'),
    ("&lt;", '<'),
    ("&gt;", '>'),
    ("&quot;", '"'),
    ("&#39;", '\''),
];

fn append_text(visible: &mut String, mut text: &str) -> Option<()> {
    while let Some(index) = text.find('&') {
        visible.push_str(&text[..index]);
        let entity = &text[index..];
        let (encoded, decoded) = ENTITIES.iter().find(|(code, _)| entity.starts_with(code))?;
        visible.push(*decoded);
        text = &entity[encoded.len()..];
    }
    visible.push_str(text);
    Some(())
}

pub(super) fn escape(output: &mut String, text: &str) {
    for ch in text.chars() {
        if let Some((encoded, _)) = ENTITIES.iter().find(|(_, decoded)| *decoded == ch) {
            output.push_str(encoded);
        } else {
            output.push(ch);
        }
    }
}

pub(super) fn valid(fragment: &str) -> bool {
    safe_chars(fragment) && visible_text(fragment).is_some_and(|visible| !private(&visible))
}

fn visible_text(mut remaining: &str) -> Option<String> {
    let mut stack = vec![Frame::default()];
    let mut count = 0;
    let mut visible = String::new();
    while !remaining.is_empty() {
        let index = remaining.find('<').unwrap_or(remaining.len());
        let (text, rest) = remaining.split_at(index);
        let depth = stack.len();
        let parent = stack.last_mut()?;
        if structural(parent.tag) {
            if !text
                .bytes()
                .all(|byte| matches!(byte, b' ' | b'\n' | b'\r' | b'\t'))
            {
                return None;
            }
        } else {
            append_text(&mut visible, text)?;
        }
        if rest.is_empty() {
            break;
        }
        let (token, rest) = rest[1..].split_once('>')?;
        remaining = rest;
        if let Some(closing) = token.strip_prefix('/') {
            if closing.is_empty() || closing != parent.tag {
                return None;
            }
            if !inline(closing) {
                visible.push_str(" | ");
            }
            stack.pop();
            continue;
        }

        let tag = opening_tag(token)?;
        count += 1;
        if count > MAX_ELEMENTS || depth > MAX_DEPTH || !parent.allows(tag) {
            return None;
        }
        parent.last_child = tag;
        if stack.iter().any(|ancestor| {
            tag == "meter" && ancestor.tag == "meter"
                || matches!(tag, "header" | "footer") && matches!(ancestor.tag, "header" | "footer")
        }) {
            return None;
        }
        if !inline(tag) || tag == "br" {
            visible.push_str(" | ");
        }
        if !matches!(tag, "br" | "hr") {
            stack.push(Frame {
                tag,
                last_child: "",
            });
        }
    }
    (count > 0 && stack.len() == 1).then_some(visible)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_semantic_fragments_and_supported_entities() {
        for html in [
            "  <article>\n<header><h2>Attendance</h2></header>\n<section><h3>Session</h3><h4>2026-12-14</h4> <p>A &amp; B: &lt; &gt; &quot; &#39;</p><hr><blockquote><p><strong>12</strong> <em>present</em><br><small>Course 8</small></p></blockquote></section><footer>End</footer></article> ",
            "<ol> <li>حاضر: ٢</li>\n<li>غائب: ١</li></ol><ul><li>معذور: ٠</li></ul>",
            "<table><caption>الحضور</caption><thead><tr><th>التاريخ</th><th>حاضر</th></tr></thead><tbody><tr><td>2026-12-14</td><td>10000</td></tr></tbody><tfoot><tr><td>الإجمالي</td><td>10000</td></tr></tfoot></table>",
            "<table><tr><td>One row</td></tr></table>",
            "<p>Present: 0% <meter value=\"0\">0%</meter>; 100% <meter value=\"100\">100%</meter></p>",
        ] {
            assert!(valid(html), "{html}");
        }
    }

    #[test]
    fn rejects_disallowed_markup_and_browser_repair() {
        for html in [
            "",
            "text only",
            "<!-- comment --><p>Test</p>",
            "<!DOCTYPE html><p>Test</p>",
            "<P>Test</P>",
            "<p onload=\"run()\">Test</p>",
            "<p style=\"color:red\">Test</p>",
            "<script>Test</script>",
            "<style>Test</style>",
            "<a href=\"/\">Test</a>",
            "<img src=\"/\" alt=\"\">",
            "<svg><title>Test</title></svg>",
            "<iframe></iframe>",
            "<p>A <strong>B</p></strong>",
            "<p>Test",
            "</p>",
            "<p>Test<br></br></p>",
            "<hr/>",
            "<p>Test\u{0000}</p>",
            "<p>&#x3C;script&gt;</p>",
            "<p>&nbsp;</p>",
            "<p>&amp</p>",
            "<p>A & B</p>",
            "<p><section>Test</section></p>",
            "<ul><p>Test</p></ul>",
            "<li>Test</li>",
            "<td>Test</td>",
            "<table><tr>Loose text<td>Test</td></tr></table>",
            "<table><tbody><td>Test</td></tbody></table>",
            "<table><tbody></tbody><thead></thead></table>",
            "<table><caption>A</caption><caption>B</caption></table>",
            "<table><tr><td>A</td></tr><tbody></tbody></table>",
            "<header><section><footer>Test</footer></section></header>",
        ] {
            assert!(!valid(html), "{html}");
        }
    }

    #[test]
    fn validates_meter_attributes_and_ancestor_rules() {
        for html in [
            "<meter>0%</meter>",
            "<meter value='0'>0%</meter>",
            "<meter value=\"0\" max=\"100\">0%</meter>",
            "<meter value=\"0\" value=\"1\">0%</meter>",
            "<meter  value=\"0\">0%</meter>",
            "<meter value=\"-1\">0%</meter>",
            "<meter value=\"00\">0%</meter>",
            "<meter value=\"101\">101%</meter>",
            "<meter value=\"1.5\">1.5%</meter>",
            "<meter value=\"1\"><strong><meter value=\"2\">2%</meter></strong></meter>",
        ] {
            assert!(!valid(html), "{html}");
        }
    }

    #[test]
    fn blocks_private_text_even_when_split_by_inline_markup() {
        for text in [
            "https://example.test/x",
            "ftp://example.test/x",
            "example.test",
            "example.xyz/x",
            "//[::1]/x",
            "127.0.0.1:8080",
            "h<strong>ttps</strong>://example.test/x",
            "https:\u{200b}//example.test/x",
            "data:text/html;base64,abc",
            "example@example.test",
            "89fb135f-5223-4605-b885-699dfea83715",
            "89fb135f-5223-<em>4605</em>-b885-699dfea83715",
            "studentId: test-value",
            "token: &quot;test-value&quot;",
            "&quot;session_token&quot;: &quot;test-value&quot;",
            "api key: <em>demo-value</em>",
            "عدد: ٠٩١٢٣٤٥٦٧٨",
        ] {
            assert!(!valid(&format!("<p>{text}</p>")), "{text}");
        }
    }

    #[test]
    fn enforces_element_and_depth_caps() {
        let nested = |n| format!("{}Report{}", "<section>".repeat(n), "</section>".repeat(n));
        assert!(valid(&nested(MAX_DEPTH)));
        assert!(!valid(&nested(MAX_DEPTH + 1)));
        assert!(valid(&"<br>".repeat(MAX_ELEMENTS)));
        assert!(!valid(&"<br>".repeat(MAX_ELEMENTS + 1)));
    }
}
