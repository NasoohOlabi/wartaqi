import { ChartNoAxesColumn, ChevronDown } from 'lucide-react'
import { useId } from 'react'
import type { AssistantUsage } from './siteAssistantApi'
import type { Language } from './useLanguage'

const copy = {
  en: {
    cost: 'Estimated cost',
    hit: 'Cache hit rate',
    tracked: 'Cached / tracked input tokens',
    avg: 'Tokens per metered request',
    note: 'Estimate in USD at standard short-context rates. Input without cache data uses the full input rate. Actual charges can vary by mode and context length.',
    title: 'OpenAI token usage',
    period: 'Last 7 days · Damascus time',
    scope:
      'Wartaq site and Telegram only. Usage outside Wartaq is excluded. A standard API key cannot read organization-wide usage.',
    tokens: 'Total tokens',
    reasoning: 'Reasoning tokens',
    reasoningNote: 'Output includes reasoning tokens. Only metered requests report token counts.',
    metered: 'Metered / attempted requests',
    empty: 'No OpenAI requests recorded in this period.',
    daily: 'Daily token counts',
    date: 'Date',
    input: 'Input',
    output: 'Output',
    total: '7-day total',
    breakdown: 'Usage by model and channel',
    site: 'Wartaq site',
    telegram: 'Telegram',
  },
  ar: {
    cost: 'التكلفة التقديرية',
    hit: 'نسبة الاستفادة من التخزين المؤقت',
    tracked: 'رموز الإدخال المخزّنة مؤقتًا / المتتبّعة',
    avg: 'متوسط الرموز لكل طلب مقاس',
    note: 'تقدير بالدولار وفق الأسعار القياسية للسياق القصير. تُحسب رموز الإدخال التي لا تتوفر لها بيانات التخزين المؤقت بالسعر الكامل. قد تختلف التكلفة الفعلية حسب الوضع وطول السياق.',
    title: 'استخدام رموز OpenAI',
    period: 'آخر ٧ أيام · بتوقيت دمشق',
    scope:
      'لموقع وارتق وتيليغرام فقط. لا يشمل الاستخدام خارج وارتق. لا يستطيع مفتاح API عادي قراءة الاستخدام على مستوى المؤسسة.',
    tokens: 'إجمالي الرموز',
    reasoning: 'رموز الاستدلال',
    reasoningNote: 'تشمل رموز المخرجات رموز الاستدلال. تُسجَّل أعداد الرموز للطلبات المقاسة فقط.',
    metered: 'الطلبات المقاسة / المحاوَلة',
    empty: 'لم تُسجَّل طلبات OpenAI في هذه الفترة.',
    daily: 'أعداد الرموز اليومية',
    date: 'التاريخ',
    input: 'المدخلات',
    output: 'المخرجات',
    total: 'إجمالي ٧ أيام',
    breakdown: 'الاستخدام حسب النموذج والقناة',
    site: 'موقع وارتق',
    telegram: 'تيليغرام',
  },
}

// Standard short-context USD per million tokens, https://developers.openai.com/api/docs/pricing
const rates = new Map([
  ['gpt-6-luna', [0.1, 0.01, 0.5]],
  ['gpt-6.1-terra', [1, 0.05, 5]],
  ['gpt-6.2-sol', [2, 0.1, 10]],
  ['gpt-6.2-astra', [8, 0.4, 40]],
  ['gpt-6.3-astra', [8, 0.4, 40]],
])
function estimate(row: AssistantUsage) {
  if (!row.meteredRequests) return 0
  const rate = rates.get(row.model)
  if (!rate) return NaN
  const [input, cached, output] = rate
  return (
    ((row.inputTokens - row.cachedTokens) * input +
      row.cachedTokens * cached +
      row.outputTokens * output) /
    1e6
  )
}
function emptyCounts() {
  return { requests: 0, meteredRequests: 0, inputTokens: 0, outputTokens: 0, reasoningTokens: 0 }
}

type Counts = ReturnType<typeof emptyCounts>

function addCounts(group: Counts, row: Counts) {
  group.requests += row.requests
  group.meteredRequests += row.meteredRequests
  group.inputTokens += row.inputTokens
  group.outputTokens += row.outputTokens
  group.reasoningTokens += row.reasoningTokens
}

export function AssistantTokenUsage({
  today,
  usage,
  language,
}: {
  today: string
  usage: AssistantUsage[]
  language: Language
}) {
  const labels = copy[language]
  const titleId = useId()
  const number = new Intl.NumberFormat(language)
  const date = new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const days = new Map(
    Array.from({ length: 7 }, (_, index) => {
      // The server supplies a Damascus calendar date. Use UTC for calendar arithmetic only.
      const day = new Date(`${today}T00:00:00Z`)
      day.setUTCDate(day.getUTCDate() - 6 + index)
      return [day.toISOString().slice(0, 10), emptyCounts()] as const
    }),
  )
  let cost = 0
  let hits = 0
  let tracked = 0
  const totals = emptyCounts()
  const breakdown = new Map<string, Counts & Pick<AssistantUsage, 'channel' | 'model'>>()
  for (const row of usage) {
    const day = days.get(row.date)
    if (!day) continue
    cost += estimate(row)
    hits += row.cachedTokens
    tracked += row.cacheTrackedTokens
    addCounts(day, row)
    addCounts(totals, row)
    const key = `${row.channel}:${row.model}`
    const group = breakdown.get(key) ?? { channel: row.channel, model: row.model, ...emptyCounts() }
    addCounts(group, row)
    breakdown.set(key, group)
  }
  const tokens = totals.inputTokens + totals.outputTokens
  const percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 })
  const usd = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 4,
  })
  const maximum = Math.max(
    1,
    ...[...days.values()].map(({ inputTokens, outputTokens }) =>
      Math.max(inputTokens, outputTokens),
    ),
  )
  const groups = [...breakdown.values()].sort(
    (a, b) =>
      b.requests - a.requests ||
      a.model.localeCompare(b.model) ||
      a.channel.localeCompare(b.channel),
  )
  const metered = ({ meteredRequests, requests }: Counts) =>
    `${number.format(meteredRequests)} / ${number.format(requests)}`

  return (
    <section className="assistant-token-usage" aria-labelledby={titleId}>
      <header className="assistant-token-heading">
        <span className="assistant-settings-icon">
          <ChartNoAxesColumn size={20} aria-hidden="true" />
        </span>
        <div>
          <h3 id={titleId}>{labels.title}</h3>
          <p>{labels.period}</p>
        </div>
      </header>

      <dl className="assistant-token-totals">
        <div>
          <dt>{labels.cost}</dt>
          <dd>
            <bdi dir="ltr">
              {totals.meteredRequests && Number.isFinite(cost)
                ? cost > 0 && cost < 0.0001
                  ? '<$0.0001'
                  : usd.format(cost)
                : '—'}
            </bdi>
          </dd>
        </div>
        <div>
          <dt>{labels.hit}</dt>
          <dd>{tracked ? percent.format(hits / tracked) : '—'}</dd>
          {tracked > 0 && <progress aria-hidden="true" max={tracked} value={hits} />}
        </div>
        <div>
          <dt>{labels.tracked}</dt>
          <dd>
            <bdi dir="ltr">
              {number.format(hits)} / {number.format(tracked)}
            </bdi>
          </dd>
        </div>
        <div>
          <dt>{labels.avg}</dt>
          <dd>
            {totals.meteredRequests
              ? number.format(Math.round(tokens / totals.meteredRequests))
              : '—'}
          </dd>
        </div>
        <div>
          <dt>{labels.tokens}</dt>
          <dd>
            <bdi>{number.format(totals.inputTokens + totals.outputTokens)}</bdi>
          </dd>
        </div>
        <div>
          <dt>{labels.reasoning}</dt>
          <dd>
            <bdi>{number.format(totals.reasoningTokens)}</bdi>
          </dd>
        </div>
        <div>
          <dt>{labels.metered}</dt>
          <dd>
            <bdi dir="ltr">{metered(totals)}</bdi>
          </dd>
        </div>
      </dl>
      <p>{labels.note}</p>
      {totals.requests === 0 ? (
        <p className="assistant-token-empty" role="status">
          {labels.empty}
        </p>
      ) : (
        <>
          <details className="assistant-token-breakdown">
            <summary>
              {labels.daily}
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <p>{labels.reasoningNote}</p>
            <table className="assistant-token-daily">
              <caption className="sr-only">{labels.daily}</caption>
              <thead>
                <tr>
                  <th scope="col">{labels.date}</th>
                  <th scope="col" className="assistant-token-in">
                    {labels.input}
                  </th>
                  <th scope="col" className="assistant-token-out">
                    {labels.output}
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...days].map(([day, counts]) => (
                  <tr key={day}>
                    <th scope="row">
                      <time dateTime={day}>{date.format(new Date(day))}</time>
                    </th>
                    <td className="assistant-token-in">
                      <bdi>{number.format(counts.inputTokens)}</bdi>
                      <progress aria-hidden="true" max={maximum} value={counts.inputTokens} />
                    </td>
                    <td className="assistant-token-out">
                      <bdi>{number.format(counts.outputTokens)}</bdi>
                      <progress aria-hidden="true" max={maximum} value={counts.outputTokens} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{labels.total}</th>
                  <td>
                    <bdi>{number.format(totals.inputTokens)}</bdi>
                  </td>
                  <td>
                    <bdi>{number.format(totals.outputTokens)}</bdi>
                  </td>
                </tr>
              </tfoot>
            </table>
          </details>
          <details className="assistant-token-breakdown">
            <summary>
              {labels.breakdown}
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <ul>
              {groups.map((group) => (
                <li key={`${group.channel}:${group.model}`}>
                  <strong>
                    <bdi>{group.model}</bdi>
                  </strong>
                  <span>{labels[group.channel]}</span>
                  <dl>
                    <div>
                      <dt>{labels.tokens}</dt>
                      <dd>
                        <bdi>{number.format(group.inputTokens + group.outputTokens)}</bdi>
                      </dd>
                    </div>
                    <div>
                      <dt>{labels.metered}</dt>
                      <dd>
                        <bdi dir="ltr">{metered(group)}</bdi>
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      <p>{labels.scope}</p>
    </section>
  )
}
