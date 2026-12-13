import { ArrowLeft, ArrowRight } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AssistantSettings } from './AssistantSettings'
import { readAssistantQuality, type AssistantQualitySummary } from './siteAssistantApi'
import type { Language } from './useLanguage'
import './siteAssistantQuality.css'

const copy = {
  en: {
    title: 'Assistant quality',
    back: 'Back to chat',
    scope: 'Website assistant · Last 7 days, Damascus time',
    turns: 'Turns',
    flagRate: 'Flag rate',
    helpful: 'Helpful',
    unhelpful: 'Unhelpful',
    trend: 'Daily trend',
    flagged: 'Flagged',
    dailyCounts: (flagged: string, turns: string) => `${flagged} flagged out of ${turns} turns`,
    problems: 'Common problems',
    noProblems: 'No problems recorded in this period.',
    empty: 'No assistant turns recorded in this period.',
    loading: 'Loading assistant quality…',
    error: 'Could not load assistant quality.',
    retry: 'Try again',
    other: 'Other signal',
    signals: {
      unsupported: 'Unsupported request',
      provider_failure: 'Provider failure',
      rate_limited: 'AI usage limit reached',
      denied: 'Access denied',
      no_evidence: 'No supporting records',
      clarification: 'Clarification requested',
      clarification_loop: 'Repeated clarification',
      repeat: 'Repeated question',
      likely_dissatisfaction: 'Likely dissatisfaction',
      wrong_tool: 'Wrong tool',
      invalid: 'Invalid request or result',
      unavailable: 'Unavailable',
      downvote: 'Unhelpful rating',
      downvotes: 'Unhelpful rating',
    },
  },
  ar: {
    title: 'جودة المساعد',
    back: 'العودة إلى المحادثة',
    scope: 'مساعد الموقع · آخر ٧ أيام بتوقيت دمشق',
    turns: 'جولات المحادثة',
    flagRate: 'نسبة الجولات المرصودة',
    helpful: 'مفيد',
    unhelpful: 'غير مفيد',
    trend: 'المؤشرات اليومية',
    flagged: 'جولات مرصودة',
    dailyCounts: (flagged: string, turns: string) => `${flagged} جولة مرصودة من أصل ${turns}`,
    problems: 'المشكلات الشائعة',
    noProblems: 'لم تُسجَّل مشكلات في هذه الفترة.',
    empty: 'لم تُسجَّل جولات للمساعد في هذه الفترة.',
    loading: 'جارٍ تحميل مؤشرات جودة المساعد…',
    error: 'تعذّر تحميل مؤشرات جودة المساعد.',
    retry: 'حاول مجددًا',
    other: 'مؤشر آخر',
    signals: {
      unsupported: 'طلب غير مدعوم',
      provider_failure: 'تعطّل مزوّد الخدمة',
      rate_limited: 'بلوغ حد استخدام الذكاء الاصطناعي',
      denied: 'رفض الوصول',
      no_evidence: 'غياب سجلات داعمة',
      clarification: 'طلب توضيح',
      clarification_loop: 'تكرار طلب التوضيح',
      repeat: 'تكرار السؤال',
      likely_dissatisfaction: 'عدم رضا محتمل',
      wrong_tool: 'أداة غير ملائمة',
      invalid: 'طلب أو نتيجة غير صالحة',
      unavailable: 'عدم التوفّر',
      downvote: 'تقييم غير مفيد',
      downvotes: 'تقييم غير مفيد',
    },
  },
}

export function SiteAssistantQuality({
  userId,
  language,
  onBack,
}: {
  userId: string
  language: Language
  onBack: () => void
}) {
  const labels = copy[language]
  const heading = useRef<HTMLHeadingElement>(null)
  const [attempt, setAttempt] = useState(0)
  const Back = language === 'ar' ? ArrowRight : ArrowLeft

  useLayoutEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <section className="site-assistant-quality" aria-labelledby="assistant-quality-title">
      <header className="site-assistant-header site-assistant-quality-header">
        <button
          type="button"
          className="site-assistant-icon"
          aria-label={labels.back}
          title={labels.back}
          onClick={onBack}
        >
          <Back size={20} aria-hidden="true" />
        </button>
        <h2 id="assistant-quality-title" ref={heading} tabIndex={-1}>
          {labels.title}
        </h2>
      </header>
      <div className="site-assistant-quality-scroll">
        <div className="site-assistant-quality-content">
          <p className="site-assistant-quality-scope">{labels.scope}</p>
          <AssistantSettings userId={userId} language={language} />
          <QualitySummary
            key={attempt}
            language={language}
            userId={userId}
            onRetry={() => {
              heading.current?.focus()
              setAttempt(attempt + 1)
            }}
          />
        </div>
      </div>
    </section>
  )
}

function QualitySummary({
  language,
  userId,
  onRetry,
}: {
  language: Language
  userId: string
  onRetry: () => void
}) {
  const labels = copy[language]
  const [result, setResult] = useState<AssistantQualitySummary | 'error' | null>(null)

  useEffect(() => {
    const request = new AbortController()
    void readAssistantQuality(userId, request.signal).then(setResult, () => {
      if (!request.signal.aborted) setResult('error')
    })
    return () => request.abort()
  }, [userId])

  if (result === null)
    return (
      <p className="site-assistant-quality-notice" role="status">
        {labels.loading}
      </p>
    )
  if (result === 'error')
    return (
      <div className="site-assistant-quality-notice">
        <p role="alert">{labels.error}</p>
        <button type="button" className="secondary" onClick={onRetry}>
          {labels.retry}
        </button>
      </div>
    )

  const number = new Intl.NumberFormat(language)
  const percent = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 })
  const date = new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const maximum = Math.max(1, ...result.daily.map((day) => day.turns))
  const metrics = [
    { label: labels.turns, value: number.format(result.turns) },
    {
      label: labels.flagRate,
      value: result.turns ? percent.format(result.flagged / result.turns) : '—',
    },
    { label: labels.helpful, value: number.format(result.up) },
    { label: labels.unhelpful, value: number.format(result.down) },
  ]
  const signalLabels: Readonly<Record<string, string>> = labels.signals
  const groups = new Map<string, number>()
  for (const { signal, count } of result.groups) {
    if (signal === 'ok' || count === 0) continue
    const label = Object.hasOwn(signalLabels, signal) ? signalLabels[signal] : labels.other
    groups.set(label, (groups.get(label) ?? 0) + count)
  }
  const problems = [...groups].sort((a, b) => b[1] - a[1])

  return (
    <>
      <dl className="site-assistant-quality-metrics">
        {metrics.map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {result.turns === 0 ? (
        <p className="site-assistant-quality-notice" role="status">
          {labels.empty}
        </p>
      ) : (
        <div className="site-assistant-quality-details">
          <section aria-labelledby="assistant-quality-trend">
            <h3 id="assistant-quality-trend">{labels.trend}</h3>
            <div className="site-assistant-quality-legend" aria-hidden="true">
              <span>{labels.flagged}</span>
              <span>{labels.turns}</span>
            </div>
            <ul className="site-assistant-quality-trend" role="list">
              {result.daily.map((day) => (
                <li key={day.date}>
                  <time dateTime={day.date}>{date.format(new Date(day.date))}</time>
                  <div className="site-assistant-quality-bars" aria-hidden="true">
                    <progress value={day.flagged} max={maximum} />
                    <progress value={day.turns} max={maximum} />
                  </div>
                  <bdi aria-hidden="true">
                    {number.format(day.flagged)} / {number.format(day.turns)}
                  </bdi>
                  <span className="sr-only">
                    {labels.dailyCounts(number.format(day.flagged), number.format(day.turns))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="assistant-quality-problems">
            <h3 id="assistant-quality-problems">{labels.problems}</h3>
            {problems.length === 0 ? (
              <p>{labels.noProblems}</p>
            ) : (
              <dl className="site-assistant-quality-problems">
                {problems.map(([reason, count]) => (
                  <div key={reason}>
                    <dt>{reason}</dt>
                    <dd>{number.format(count)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        </div>
      )}
    </>
  )
}
