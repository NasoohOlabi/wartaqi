import { describe, expect, it } from 'vitest-runner'
import { inlineReportText, parseAssistantInlineReport } from '../src/assistantInlineReportParser'

describe('inline assistant reports', () => {
  it('parses semantic report elements and preserves Arabic text', () => {
    const report = parseAssistantInlineReport(
      '<article><h2>الحضور</h2><table><caption>النتائج</caption><thead><tr><th>الطالب</th><th>الحالة</th></tr></thead><tbody><tr><th>ليلى</th><td>حاضر</td></tr></tbody></table><p><meter value="75">نسبة الحضور</meter></p></article>',
    )!
    expect(report).toMatchObject([
      {
        tag: 'article',
        children: [
          { tag: 'h2', children: ['الحضور'] },
          { tag: 'table' },
          { tag: 'p', children: [{ tag: 'meter', value: 75, children: ['نسبة الحضور'] }] },
        ],
      },
    ])
    expect(inlineReportText(report, 'ar')).toContain('ليلى | حاضر')
  })

  it('copies headings, rows, ordered lists, breaks and meter values as readable text', () => {
    const report = parseAssistantInlineReport(
      '<h2>Results</h2><p>A &amp; B<br>12 students</p><table><tr><td>Student</td><td>Mark</td></tr><tr><td>Lina</td><td>Present</td></tr></table><ol><li>Follow up</li><li>Review <strong>next week</strong></li></ol><p><meter value="75">Participation</meter></p>',
    )!
    expect(inlineReportText(report, 'en')).toBe(
      'Results\n\nA & B\n12 students\n\nStudent | Mark\nLina | Present\n\n1. Follow up\n2. Review next week\n\nParticipation (75%)',
    )
  })

  it('decodes supported entities once and keeps them as text nodes', () => {
    const report = parseAssistantInlineReport(
      '<p>&lt;img src=&quot;https://example.test/x&quot;&gt; &amp; &#39; &amp;lt;</p>',
    )!
    expect(inlineReportText(report, 'en')).toBe('<img src="https://example.test/x"> & \' &lt;')
    expect(report).toEqual([
      { tag: 'p', children: ['<img src="https://example.test/x"> & \' &lt;'] },
    ])
  })

  it.each([
    'ordinary text',
    'loose text <p>Report</p>',
    '<!-- comment --><p>Report</p>',
    '<!DOCTYPE html><p>Report</p>',
    '<H2>Report</H2>',
    '<p style="color:red">Report</p>',
    '<p onclick="alert(1)">Report</p>',
    '<p><script>alert(1)</script></p>',
    '<p><a href="/">Link</a></p>',
    '<img src="https://example.test/image">',
    '<svg><title>Report</title></svg>',
    '<iframe></iframe>',
    '<p>Report',
    '<p><strong>Report</p></strong>',
    '<p>One<br/>Two</p>',
    '<p>One<br></br>Two</p>',
    '<p>Unexpected &nbsp; entity</p>',
    '<p>Unescaped & text</p>',
    '<p>Control \u0000 character</p>',
    '<p>Override \u202E character</p>',
    '<p><h2>Misplaced heading</h2></p>',
    '<ul><p>Misplaced paragraph</p></ul>',
    '<table><tr>Loose text<td>Data</td></tr></table>',
    '<table><tbody></tbody><thead></thead></table>',
    '<table><caption>A</caption><caption>B</caption></table>',
    '<header><section><footer>Misplaced footer</footer></section></header>',
    '<meter>75%</meter>',
    "<meter value='75'>75%</meter>",
    '<meter value="75" max="90">75%</meter>',
    '<meter value="0" value="1">0%</meter>',
    '<meter value="-1">-1%</meter>',
    '<meter value="00">0%</meter>',
    '<meter value="1.5">1.5%</meter>',
    '<meter value="101">101%</meter>',
    '<meter value="1"><strong><meter value="2">2%</meter></strong></meter>',
  ])('rejects invalid fragments %j', (html) => {
    expect(parseAssistantInlineReport(html)).toBeNull()
  })

  it('enforces byte, depth and element limits at their exact edges', () => {
    const byteEdge = `<p>${'ن'.repeat(11_996)}a</p>`
    expect(parseAssistantInlineReport(byteEdge)).not.toBeNull()
    expect(parseAssistantInlineReport(`${byteEdge} `)).toBeNull()
    const nested = (depth: number) =>
      `${'<section>'.repeat(depth)}Report${'</section>'.repeat(depth)}`
    expect(parseAssistantInlineReport(nested(16))).not.toBeNull()
    expect(parseAssistantInlineReport(nested(17))).toBeNull()
    expect(parseAssistantInlineReport('<br>'.repeat(1200))).toHaveLength(1200)
    expect(parseAssistantInlineReport('<hr>'.repeat(1201))).toBeNull()
  })
})
