import { managedInbox } from '@nasooholabi/sanad-core/messaging'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { z } from 'zod'
import { messagingRequest } from './api'
const response = z.object({
  enabled: z.boolean(),
  sender: z.string(),
  cap: z.number(),
  templates: z.array(
    z.object({ name: z.string(), language: z.string(), body: z.string(), cost_micros: z.number() }),
  ),
  contacts: z.array(
    z.object({
      name: z.string(),
      phone: z.string(),
      revision: z.uuid(),
      language: z.string(),
      announce: z.boolean(),
    }),
  ),
  messages: z.array(
    z.object({
      id: z.uuid(),
      phone: z.string(),
      body: z.string(),
      batch: z.uuid().nullable(),
      at: z.string(),
      due: z.string(),
      mine: z.boolean(),
      unread: z.boolean(),
      closed: z.boolean(),
      state: z.enum([
        'received',
        'queued',
        'unknown',
        'submitted',
        'sent',
        'delivered',
        'read',
        'failed',
        'cancelled',
      ]),
    }),
  ),
})
export function Managed({
  userId,
  admin,
  course,
  ar,
}: {
  userId: string
  admin: boolean
  course: string
  ar: boolean
}) {
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const [data, save] = useState<z.infer<typeof response>>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState(false)
  const [phone, choose] = useState('')
  const [draft, edit] = useState('')
  const [template, pick] = useState('')
  const [due, schedule] = useState('')
  const [ids, select] = useState<string[]>([])
  const [filter, show] = useState('')
  const [now, setNow] = useState(Date.now)
  const lifetime = useRef<AbortController | null>(null)
  const actionRequest = useRef<AbortSignal | null>(null)
  const listRequest = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => {
      controller.abort()
      lifetime.current = null
    }
  }, [course, userId])
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(timer)
  }, [])
  const [tick, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    listRequest.current = controller
    void messagingRequest({ userId, signal: controller.signal }, 'organization', response, {
      action: 'list',
      course,
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          save(result)
          fail(false)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          fail(true)
          save(undefined)
        }
      })
    return () => {
      controller.abort()
      listRequest.current = null
    }
  }, [course, userId, tick])
  async function act(action: string, params: Record<string, unknown> = {}) {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || actionRequest.current === signal || !navigator.onLine) return
    actionRequest.current = signal
    listRequest.current?.abort()
    setBusy(true)
    try {
      const next = await messagingRequest({ userId, signal }, 'organization', response, {
        action,
        course,
        phone,
        ...params,
      })
      fail(false)
      save(next)
      if (action === 'queue') {
        edit('')
        pick('')
        select([])
        schedule('')
      }
    } catch {
      if (!signal.aborted) {
        save(undefined)
        fail(true)
      }
    } finally {
      if (actionRequest.current === signal) actionRequest.current = null
      if (!signal.aborted) setBusy(false)
    }
  }
  if (error)
    return (
      <div role="alert">
        {t('Check the latest status before retrying.', 'تحقق من الحالة قبل إعادة المحاولة.')}
        <button
          type="button"
          className="icon-button"
          aria-label={t('Refresh', 'تحديث')}
          title={t('Refresh', 'تحديث')}
          onClick={() => refresh(tick + 1)}
        >
          <RefreshCw size={20} aria-hidden="true" />
        </button>
      </div>
    )
  if (!data) return <p role="status">{t('Loading…', 'تحميل…')}</p>
  const statuses = {
    received: t('Incoming', 'واردة'),
    queued: t('Scheduled', 'مجدولة'),
    unknown: t('Unknown · Check before retry', 'غير معروف · تحقق قبل التكرار'),
    submitted: t('Submitted', 'تم التقديم'),
    sent: t('Sent', 'أرسلت'),
    delivered: t('Delivered', 'تم التسليم'),
    read: t('Read', 'قُرئت'),
    failed: t('Failed', 'فشلت'),
    cancelled: t('Cancelled', 'أُلغيت'),
  }
  const chosen = data.templates.find((x) => x.name + '-' + x.language === template)
  const contacts = data.contacts.filter(
    (c) => c.announce && chosen?.language.startsWith(c.language),
  )
  const thread = data.messages.filter((m) => m.phone === phone)
  const inbound = thread.find((m) => m.state === 'received')
  const recipient = data.contacts.find((c) => c.phone === phone)
  const cost = (chosen?.cost_micros ?? 0) * ids.length
  const { threads, batches: queued } = managedInbox(
    data.messages,
    new Set(data.contacts.map((contact) => contact.phone)),
    now,
  )
  const selectedThread = threads.find(({ latest }) => latest.phone === phone)
  return (
    <>
      <div className="wa-bar">
        <b>
          {t('Organization sender', 'رقم المؤسسة')} · <bdi>{data.sender}</bdi>
        </b>
        <button
          type="button"
          className="icon-button"
          aria-label={t('Refresh', 'تحديث')}
          title={t('Refresh', 'تحديث')}
          disabled={busy}
          onClick={() => void act('list')}
        >
          <RefreshCw size={20} aria-hidden="true" />
        </button>
      </div>
      {!data.enabled && <p>{t('Sending paused', 'تم تعليق الإرسال')}</p>}
      {phone ? (
        <>
          <div className="wa-thread-heading">
            <button
              type="button"
              className="icon-button"
              aria-label={t('All conversations', 'كل المحادثات')}
              title={t('All conversations', 'كل المحادثات')}
              onClick={() => {
                choose('')
                edit('')
              }}
            >
              <ArrowLeft className="icon-directional" size={20} aria-hidden="true" />
            </button>
            <h3>
              {recipient?.name ?? t('Needs review', 'يحتاج إلى مراجعة')} ·{' '}
              <bdi dir="ltr">••• {phone.slice(-4)}</bdi>
            </h3>
          </div>
          <div className="panel">
            {thread
              .slice()
              .reverse()
              .map((m) => (
                <div key={m.id} className="wa-item">
                  <span>
                    <small>
                      {statuses[m.state]} · {new Date(m.at).toLocaleString(ar ? 'ar' : 'en')}
                    </small>
                    <bdi>{m.body || t('Unsupported content', 'محتوى غير مدعوم')}</bdi>
                  </span>
                </div>
              ))}
          </div>
          {inbound && (
            <div className="wa-actions">
              <button disabled={busy} className="secondary" onClick={() => void act('claim')}>
                {t('Assign to me', 'إسناد إليّ')}
              </button>
              <button disabled={busy} className="secondary" onClick={() => void act('close')}>
                {t('Close', 'إغلاق')}
              </button>
            </div>
          )}
          {selectedThread?.latest.mine &&
            !selectedThread.latest.closed &&
            recipient &&
            data.enabled &&
            (selectedThread.canReply ? (
              <>
                <p>
                  {t('Reply until', 'يمكن الرد حتى')}{' '}
                  {new Date(selectedThread.replyUntil).toLocaleString(ar ? 'ar' : 'en')}
                </p>
                <textarea
                  placeholder={t('Write a reply', 'اكتب ردًا')}
                  value={draft}
                  maxLength={2000}
                  aria-label={t('Reply', 'الرد')}
                  onChange={(e) => edit(e.target.value)}
                />
                <button
                  className="primary"
                  disabled={busy || !draft.trim()}
                  onClick={() => void act('queue', { body: draft, batch: crypto.randomUUID() })}
                >
                  {t('Send from Wartaq', 'إرسال من وارتق')}
                </button>
              </>
            ) : (
              <p>
                {t(
                  'Reply window closed. Use an approved template.',
                  'انتهت مهلة الرد. استخدم قالباً معتمداً.',
                )}
              </p>
            ))}
        </>
      ) : (
        <>
          <select
            value={filter}
            onChange={(e) => show(e.target.value)}
            aria-label={t('Filter', 'تصفية')}
          >
            <option value="">{t('All', 'الكل')}</option>
            <option value="mine">{t('Mine', 'مسندة إليّ')}</option>
            <option value="unread">{t('Unread', 'غير مقروءة')}</option>
            <option value="review">{t('Needs review', 'يحتاج إلى مراجعة')}</option>
          </select>
          <div className="panel">
            {threads.length === 0 && <p>{t('No conversations yet.', 'لا توجد محادثات بعد.')}</p>}
            {threads.map(({ latest: item, unread, review }) => {
              const number = item.phone
              const contact = data.contacts.find((c) => c.phone === number)
              if (
                (filter === 'mine' && !item.mine) ||
                (filter === 'review' && !review) ||
                (filter === 'unread' && !unread)
              )
                return null
              return (
                <button key={number} className="wa-item" onClick={() => choose(number)}>
                  <span>
                    {contact?.name ?? t('Needs review', 'يحتاج إلى مراجعة')} ·{' '}
                    <bdi dir="ltr">••• {number.slice(-4)}</bdi>
                  </span>
                  <small>{item.closed ? t('Closed', 'مغلقة') : statuses[item.state]}</small>
                </button>
              )
            })}
          </div>
          {admin && data.enabled && (
            <details>
              <summary>{t('Schedule an approved template', 'جدولة قالب معتمد')}</summary>
              <div className="wa-consent">
                <select
                  aria-label={t('Template', 'القالب')}
                  value={template}
                  onChange={(e) => {
                    pick(e.target.value)
                    select([])
                  }}
                >
                  <option value="">{t('Choose template', 'اختر قالباً')}</option>
                  {data.templates.map((x) => (
                    <option key={x.name + x.language} value={x.name + '-' + x.language}>
                      {x.name} · {x.language}
                    </option>
                  ))}
                </select>
                {chosen && (
                  <>
                    <p>{chosen.body}</p>
                    <label>
                      {t(
                        'Send time on this device · Blank for now',
                        'وقت الإرسال على هذا الجهاز · اتركه فارغاً للإرسال الآن',
                      )}
                      <input
                        type="datetime-local"
                        value={due}
                        onChange={(e) => schedule(e.target.value)}
                      />
                    </label>
                    {contacts.map((c) => (
                      <label key={c.revision}>
                        <input
                          type="checkbox"
                          checked={ids.includes(c.revision)}
                          onChange={(e) =>
                            select(
                              e.target.checked
                                ? [...ids, c.revision]
                                : ids.filter((id) => id !== c.revision),
                            )
                          }
                        />
                        {c.name} · {c.phone.slice(-4)}
                      </label>
                    ))}
                    <p>
                      {t('Estimated USD / daily limit', 'التكلفة التقديرية بالدولار / الحد اليومي')}{' '}
                      · {cost / 1e6} / {data.cap / 1e6}
                    </p>
                    <button
                      className="primary"
                      disabled={
                        busy ||
                        !ids.length ||
                        ids.length > 100 ||
                        cost > data.cap ||
                        ids.some((id) => !contacts.some((c) => c.revision === id))
                      }
                      onClick={() => {
                        if (
                          window.confirm(
                            t(
                              'Confirm individual messages from Wartaq',
                              'تأكيد رسائل فردية من وارتق',
                            ) +
                              ' · ' +
                              ids.length,
                          )
                        )
                          void act('queue', {
                            batch: crypto.randomUUID(),
                            recipients: ids,
                            body: chosen.body,
                            template: chosen.name,
                            language: chosen.language,
                            due: due ? new Date(due).toISOString() : '',
                          })
                      }}
                    >
                      {t('Schedule messages', 'جدولة الرسائل')} · {ids.length}
                    </button>
                  </>
                )}
              </div>
            </details>
          )}
          {admin &&
            queued.map((batch) => {
              const pending = data.messages.filter((x) => x.batch === batch && x.state === 'queued')
              return (
                <button
                  className="secondary"
                  key={batch}
                  disabled={busy}
                  onClick={() => void act('cancel', { batch })}
                >
                  {t('Cancel remaining', 'إلغاء المتبقي')} · {pending.length} ·{' '}
                  {new Date(pending[0].due).toLocaleString(ar ? 'ar' : 'en')}
                </button>
              )
            })}
        </>
      )}
    </>
  )
}
