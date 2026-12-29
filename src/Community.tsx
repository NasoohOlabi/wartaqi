import './community.css'
import { whatsappInvite } from '@nasooholabi/sanad-core/messaging'
import { whatsAppPages } from './whatsAppPages'
import { setQuery } from './queryState'
import {
  Smartphone,
  QrCode,
  RefreshCw,
  Copy,
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Unplug,
  UsersRound,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import type { Enrollment } from '../shared/neon'
import { NeonRequestError, request } from './neon'
import { communityDiff } from './communityDiff'
import { OutsideRoster } from './OutsideRoster'
import { internationalPhone } from './phoneFormat'

const group = z.object({
  id: z.string(),
  name: z.string(),
  phones: z.array(z.string()),
  hidden: z.number(),
  code: z
    .string()
    .regex(/^[\w-]{10,64}$/)
    .optional(),
})
const state = z.object({
  phase: z.enum(['off', 'pending', 'error', 'ready', 'expired', 'other']),
  generation: z.number().optional(),
  owner: z.boolean().optional(),
  fresh: z.boolean().optional(),
  updated: z.string().nullish(),
  mapping: z.record(z.string(), z.string()).optional(),
  qr: z.string().startsWith('data:image/png;base64,').nullish(),
  pairCode: z
    .string()
    .regex(/^[A-Za-z0-9]{8}$/)
    .nullish(),
  snapshot: z.object({ groups: z.array(group), unavailable: z.number().optional() }).nullish(),
})
type Props = {
  page: ReturnType<typeof whatsAppPages>[number]['destination']
  ar: boolean
  courseId: string
  canSwitchCourse: boolean
  userId: string
  students: Parameters<typeof communityDiff>[0]
  entries: (Pick<Enrollment, 'active' | 'studentId'> & { groupId: Enrollment['teacherId'] })[]
  navigate?: (page: Props['page']) => void
  invite?: (student: string, group: string, generation: number, name: string) => void
  catalog: Map<string, string>
  refreshContacts?: () => void
}
export function Community({
  page,
  ar,
  courseId,
  canSwitchCourse,
  userId,
  students,
  entries,
  catalog,
  refreshContacts,
  navigate,
  invite,
}: Props) {
  const [data, setData] = useState<z.infer<typeof state>>()
  const [selected, select] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [byNumber, setByNumber] = useState(true)
  const [phone, setPhone] = useState('')
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const groups = data?.snapshot?.groups ?? []
  const current = groups.find((g) => g.id === selected) ?? groups[0]
  const mapping = current
    ? (data?.mapping?.[current.id] ?? (current === groups[0] ? 'all' : ''))
    : ''
  const expected = new Set(
    entries
      .filter((e) => e.active && (mapping === 'all' || e.groupId === mapping))
      .map((e) => e.studentId),
  )
  const diff = communityDiff(students, expected, current?.phones ?? [])
  const pending = data?.phase === 'pending'
  const failed = t(
    'Unable to update. Check the connection and reopen.',
    'تعذر التحديث. تحقق من الاتصال وأعد الفتح.',
  )
  const [paused, setPaused] = useState(false)
  const polling = (!data || pending) && !paused
  useEffect(() => {
    if (!paused) return
    const resume = () => setPaused(false)
    window.addEventListener('online', resume)
    return () => window.removeEventListener('online', resume)
  }, [paused])
  useEffect(() => {
    if (!polling) return
    let cancelled = false
    let timer: number
    let failures = 0
    async function poll() {
      try {
        const result = state.parse(
          await request('/api/admin/whatsapp', userId, { courseId, action: 'status' }),
        )
        if (cancelled) return
        failures = 0
        setData(result)
        if (result.phase === 'pending') timer = window.setTimeout(poll, 4000)
      } catch (error) {
        if (cancelled) return
        setData((previous) => (previous ? { ...previous, qr: null, pairCode: null } : previous))
        // Only retry the cached status read. Never replay a WhatsApp command.
        const transient =
          error instanceof NeonRequestError ? error.status >= 500 : !(error instanceof z.ZodError)
        if (transient && failures < 2) {
          failures += 1
          timer = window.setTimeout(poll, 4000 * failures)
        } else setPaused(true)
      }
    }
    void poll()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [courseId, userId, polling])
  async function act(action: string, roster?: string) {
    const number = action === 'pair-code' ? internationalPhone(phone) : null
    if (action === 'pair-code' && !number) {
      setNotice(
        t(
          'Enter a mobile number with its country code or a Syrian 09 number.',
          'أدخل الرقم مع رمز الدولة أو رقماً سورياً يبدأ بـ 09.',
        ),
      )
      return
    }
    setBusy(true)
    setNotice('')
    try {
      setData(
        state.parse(
          await request('/api/admin/whatsapp', userId, {
            courseId,
            action,
            generation: data?.generation,
            group: current?.id,
            roster,
            phone: number?.slice(1),
          }),
        ),
      )
      setPaused(false)
      setPhone('')
    } catch {
      setNotice(failed)
    } finally {
      setBusy(false)
    }
  }
  async function copy(name: string) {
    const url = 'https://chat.whatsapp.com/' + current.code
    if (!navigator.onLine || !whatsappInvite(url)) return
    try {
      await navigator.clipboard.writeText(
        t(
          'Hello ' + name + ', please join ' + current.name + ' on WhatsApp.',
          'السلام عليكم ورحمة الله وبركاته\nأهلاً وسهلاً بكم، نرجو انضمام ' +
            name +
            ' إلى ' +
            current.name +
            ' على واتساب.',
        ) +
          '\n' +
          url,
      )
      setNotice(t('Invitation copied', 'تم نسخ الدعوة'))
    } catch {
      setNotice(t('Clipboard unavailable', 'تعذر النسخ'))
    }
  }
  const retry =
    data?.owner && !data.snapshot && (data.phase === 'error' || data.phase === 'expired')
  const setup = data?.phase === 'off' || retry
  const connected = data?.phase === 'ready' || !!data?.snapshot
  const phonePage = page === 'whatsapp'
  const invites = page === 'whatsapp-invites'
  const groupsPage = page === 'whatsapp-groups'
  const disabled = busy || pending
  const checkStatus = t('Check status again', 'إعادة التحقق من الحالة')
  const refreshMembership = t('Refresh membership', 'تحديث العضوية')
  const copyInvitation = t('Copy invitation', 'نسخ الدعوة')
  return (
    <section className="wa-flow" aria-label={t('WhatsApp membership', 'عضوية واتساب')}>
      {paused && (
        <div className="wa-retry" role="alert">
          <CircleAlert aria-hidden="true" />
          <div>
            <p>
              {t(
                'Could not check the latest status. You can check again without reconnecting your phone.',
                'تعذّر التحقق من الحالة. يمكنك إعادة المحاولة دون إعادة ربط الهاتف.',
              )}
            </p>
            <button
              className="icon-button"
              type="button"
              aria-label={checkStatus}
              title={checkStatus}
              disabled={busy}
              onClick={() => setPaused(false)}
            >
              <RefreshCw size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <div role="status">{notice || (!paused && !data ? t('Loading…', 'جار التحميل…') : '')}</div>
      {data?.phase === 'other' && (
        <p className="wa-note" role="status">
          {canSwitchCourse
            ? t(
                'Choose the course linked to WhatsApp to view its groups.',
                'اختر الدورة المرتبطة بواتساب لعرض مجموعاتها.',
              )
            : t(
                'WhatsApp is linked to another course that is unavailable here. Check course access in Courses.',
                'واتساب مرتبط بدورة أخرى غير متاحة هنا. تحقّق من حالة الدورة في صفحة الدورات.',
              )}
        </p>
      )}
      {connected && (
        <nav className="workspace-sections wa-nav" aria-label={t('WhatsApp', 'واتساب')}>
          {whatsAppPages(ar).map(({ destination, label }) => (
            <button
              type="button"
              key={destination}
              aria-current={page === destination ? 'page' : undefined}
              onClick={() => {
                setNotice('')
                if (navigate) navigate(destination)
                else setQuery({ courseView: destination })
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      {setup && (
        <div className="wa-setup">
          <div className="wa-intro">
            <span className="wa-symbol">
              <Smartphone size={30} />
            </span>
            <div>
              <h2>{t('Link your phone', 'ربط هاتفك بواتساب')}</h2>
              <p>
                {t(
                  'Compare Community members with students and copy invitations. Messages are never sent automatically.',
                  'قارن أعضاء المجتمع بطلاب الدورة وانسخ الدعوات. لن تُرسل الرسائل تلقائياً.',
                )}
              </p>
            </div>
          </div>
          {retry ? (
            <div className="wa-retry">
              <CircleAlert aria-hidden="true" />
              <div>
                <h3>{t('The last attempt didn’t finish', 'لم تكتمل المحاولة السابقة')}</h3>
                <p>
                  {t(
                    'If WhatsApp already lists this device, remove it before relinking.',
                    'إذا ظهر هذا الجهاز في الأجهزة المرتبطة بواتساب، أزل ارتباطه قبل المحاولة مجدداً.',
                  )}
                </p>
                <button
                  className="primary"
                  disabled={busy}
                  type="button"
                  onClick={() => void act('disconnect')}
                >
                  <RefreshCw size={18} />
                  {t('Reset and try again', 'إعادة ضبط الربط والمحاولة مجدداً')}
                </button>
                {data?.phase === 'error' && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void act('sync')}
                  >
                    {t('Already linked? Retry membership', 'مرتبط بالفعل؟ أعد تحديث العضوية')}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="wa-pair">
              <div className="wa-methods">
                <button
                  type="button"
                  className={byNumber ? 'primary' : 'secondary'}
                  aria-pressed={byNumber}
                  disabled={busy}
                  onClick={() => {
                    setByNumber(true)
                    setNotice('')
                  }}
                >
                  <Smartphone size={19} />
                  {t('Phone number', 'رقم الهاتف')}
                </button>
                <button
                  type="button"
                  className={!byNumber ? 'primary' : 'secondary'}
                  aria-pressed={!byNumber}
                  disabled={busy}
                  onClick={() => {
                    setByNumber(false)
                    setPhone('')
                    setNotice('')
                  }}
                >
                  <QrCode size={19} />
                  {t('QR code', 'رمز QR')}
                </button>
              </div>
              {byNumber ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    void act('pair-code')
                  }}
                >
                  <label>
                    {t('WhatsApp phone number', 'رقم هاتف واتساب')}
                    <input
                      dir="ltr"
                      type="tel"
                      inputMode="tel"
                      required
                      autoComplete="off"
                      maxLength={40}
                      value={phone}
                      placeholder="09XX XXX XXX"
                      onChange={(event) => setPhone(event.target.value)}
                    />
                  </label>
                  <p>
                    {t(
                      'Unofficial linking may put your WhatsApp account at risk.',
                      'الربط غير رسمي وقد يعرّض حسابك للتقييد.',
                    )}
                  </p>
                  <button className="primary" type="submit" disabled={busy}>
                    {t('Get pairing code', 'طلب رمز الربط')}
                  </button>
                </form>
              ) : (
                <div>
                  <p>
                    {t(
                      'Display the QR code on a second screen. In WhatsApp, choose Linked devices → Link a device.',
                      'اعرض الرمز على شاشة ثانية. في واتساب اختر الأجهزة المرتبطة ← ربط جهاز.',
                    )}
                  </p>
                  <button
                    className="primary"
                    type="button"
                    disabled={busy}
                    onClick={() => void act('pair')}
                  >
                    <QrCode size={20} />
                    {t('Show QR code', 'عرض رمز QR')}
                  </button>
                </div>
              )}
            </div>
          )}
          {!byNumber && (
            <p className="wa-note">
              {t(
                'This unofficial connection may put your WhatsApp account at risk. Only link an authorized number.',
                'هذا الربط غير رسمي وقد يعرّض حساب واتساب للتقييد. استخدم رقماً مصرحاً به فقط.',
              )}
            </p>
          )}
        </div>
      )}
      {data?.pairCode && (
        <div className="wa-code">
          <h2>{t('Enter this code in WhatsApp', 'أدخل هذا الرمز في واتساب')}</h2>
          <strong dir="ltr">
            {data.pairCode.slice(0, 4)}–{data.pairCode.slice(4)}
          </strong>
          <ol>
            <li>
              {t(
                'Open WhatsApp → Linked devices → Link a device.',
                'افتح واتساب ← الأجهزة المرتبطة ← ربط جهاز.',
              )}
            </li>
            <li>
              {t(
                'Choose Link with phone number instead and enter the eight characters.',
                'اختر الربط برقم الهاتف بدلاً من ذلك وأدخل الرموز الثمانية.',
              )}
            </li>
          </ol>
          <p>{t('Keep the code private.', 'لا تشارك الرمز مع أحد.')}</p>
        </div>
      )}
      {!paused && pending && !data?.pairCode && !data?.qr && (
        <p className="wa-wait" role="status">
          <LoaderCircle size={20} />
          {t(
            'Waiting for WhatsApp. This page updates automatically.',
            'بانتظار واتساب. ستتحدث الصفحة تلقائياً.',
          )}
        </p>
      )}
      {data?.qr && (
        <div className="wa-code">
          <h2>
            {t('Scan from Linked devices in WhatsApp', 'امسح الرمز من الأجهزة المرتبطة في واتساب')}
          </h2>
          <img src={data.qr} alt={t('Pairing QR code', 'رمز الربط')} />
        </div>
      )}
      {connected && (
        <div className="wa-connected">
          <CheckCircle2 />
          <div>
            <h2>{t('Linked phone', 'الهاتف مرتبط')}</h2>
            <p>
              {data?.snapshot
                ? t('Last checked', 'آخر تحقق') +
                  ' · ' +
                  (data.updated ? new Date(data.updated).toLocaleString(ar ? 'ar' : 'en') : '—')
                : t(
                    'Refresh membership to load your Community.',
                    'حدّث العضوية لتحميل مجموعات المجتمع.',
                  )}
            </p>
          </div>
          {data?.owner && !data.fresh && (
            <button
              className="icon-button"
              type="button"
              aria-label={refreshMembership}
              title={refreshMembership}
              disabled={disabled}
              onClick={() => void act('sync')}
            >
              <RefreshCw size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {!setup && (data?.phase === 'error' || data?.phase === 'expired') && (
        <p className="wa-note">
          {t(
            'The last request failed. Check permissions before trying again.',
            'تعذّر إكمال الطلب. تحقق من الصلاحيات قبل المحاولة مجدداً.',
          )}
        </p>
      )}
      {data?.snapshot && !data.fresh && (
        <p className="wa-note">
          {t(
            'Membership is outdated. Refresh before inviting anyone.',
            'بيانات العضوية قديمة. حدّثها قبل إرسال أي دعوة.',
          )}
        </p>
      )}
      {!!data?.snapshot?.unavailable && (
        <p>
          {t('Groups without accessible membership', 'مجموعات تعذر الوصول إلى أعضائها')} ·{' '}
          {data.snapshot.unavailable}
        </p>
      )}
      {connected && !data?.snapshot && !data?.owner && (
        <p>
          {t(
            'Ask the administrator who linked the phone to refresh membership.',
            'اطلب من المسؤول الذي ربط الهاتف تحديث العضوية.',
          )}
        </p>
      )}
      {data?.snapshot && !current && (
        <p>{t('No accessible groups found.', 'لم يتم العثور على مجموعات متاحة.')}</p>
      )}
      {current && !phonePage && (
        <>
          <h2 className="wa-heading">
            <UsersRound size={22} />
            {invites
              ? t('Copy an invitation for manual delivery', 'انسخ الدعوة لإرسالها يدوياً')
              : groupsPage
                ? t('Match each group to a halaqa', 'اربط كل مجموعة بحلقتها')
                : t('Compare membership', 'مقارنة العضوية')}
          </h2>
          <div className="wa-selectors">
            <label>
              {t('WhatsApp group', 'مجموعة واتساب')}
              <select
                className="w-full"
                value={current.id}
                onChange={(e) => {
                  select(e.target.value)
                  setNotice('')
                }}
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Compare with', 'المقارنة مع')}
              <select
                className="w-full"
                disabled={busy || pending || !data?.owner || current === groups[0]}
                value={mapping}
                onChange={(e) => void act('map', e.target.value)}
              >
                <option disabled value="">
                  {t('Choose a halaqa', 'اختر حلقة')}
                </option>
                <option value="all">{t('Entire course', 'كل الدورة')}</option>
                {[...catalog].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {current.hidden > 0 && (
            <p>
              {t(
                'Hidden participants. Missing matches are uncertain.',
                'أعضاء مخفيون، نتائج المطابقة غير مؤكدة.',
              )}{' '}
              ({current.hidden})
            </p>
          )}
          {groupsPage && (
            <p>
              {t('Visible phone numbers', 'أرقام الهاتف الظاهرة')} · {current.phones.length}
            </p>
          )}
          {(!mapping || (mapping !== 'all' && !catalog.has(mapping))) && (
            <p>
              {t(
                'Choose a halaqa above to compare membership.',
                'اختر حلقة أعلاه لمقارنة العضوية.',
              )}
            </p>
          )}
          {!groupsPage && mapping && (mapping === 'all' || catalog.has(mapping)) && (
            <>
              <div className="wa-matched">
                <strong>{t('Matched contacts', 'جهات اتصال مطابقة')}</strong>
                <bdi dir="ltr">
                  {diff.matched.length} / {expected.size}
                </bdi>
                <progress
                  className="workspace-progress"
                  aria-label={t('Matched contacts', 'جهات اتصال مطابقة')}
                  value={diff.matched.length}
                  max={Math.max(1, expected.size)}
                />
              </div>
              {invites && data?.owner && data.fresh && !current.code && (
                <button
                  type="button"
                  className="secondary"
                  disabled={pending || busy}
                  onClick={() => void act('invite')}
                >
                  {t('Fetch current invite link', 'جلب رابط الدعوة الحالي')}
                </button>
              )}
              <div className={invites ? '' : 'wa-lists'}>
                <section className="panel">
                  <h3>
                    {t('No WhatsApp match', 'بلا تطابق في واتساب')} · {diff.missing.length}
                  </h3>
                  {!diff.missing.length && (
                    <p>{t('No unmatched students', 'لا يوجد طلاب بلا تطابق')}</p>
                  )}
                  {diff.missing.map((s) => (
                    <div
                      key={s.studentId}
                      className="wa-result flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      {s.name}
                      {invites &&
                        current.code &&
                        data?.fresh &&
                        (!invite || current.hidden === 0) && (
                          <button
                            type="button"
                            className={invite ? 'secondary' : 'icon-button'}
                            aria-label={invite ? undefined : copyInvitation}
                            title={invite ? undefined : copyInvitation}
                            onClick={() =>
                              invite
                                ? invite(
                                    s.studentId,
                                    current.id,
                                    data.generation ?? 0,
                                    current.name,
                                  )
                                : void copy(s.name)
                            }
                          >
                            <Copy size={16} aria-hidden="true" />
                            {invite && t('Review invitation', 'مراجعة الدعوة')}
                          </button>
                        )}
                    </div>
                  ))}
                </section>
                {!invites && (
                  <OutsideRoster
                    key={JSON.stringify([current.id, mapping, data?.generation])}
                    extra={diff.extra}
                    courseId={courseId}
                    candidates={students.filter((s) => expected.has(s.studentId))}
                    refresh={refreshContacts}
                    userId={userId}
                    t={t}
                  />
                )}
              </div>
              {!invites && (
                <details className="panel">
                  <summary>
                    {t('Shared or missing numbers', 'أرقام مشتركة أو مفقودة')} ·{' '}
                    {diff.review.length}
                  </summary>
                  {diff.review.map((s) => (
                    <p key={s.studentId}>{s.name}</p>
                  ))}
                </details>
              )}
            </>
          )}
        </>
      )}
      {phonePage && data?.owner && !setup && (
        <div className="wa-disconnect">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  t(
                    'Clear cached members and links? Also unlink this device on your phone.',
                    'مسح الأعضاء والروابط المخزنة؟ ألغِ ارتباط الجهاز من هاتفك أيضاً.',
                  ),
                )
              )
                void act('disconnect')
            }}
          >
            <Unplug size={18} />
            {pending
              ? t('Cancel request and disconnect', 'إلغاء الطلب وفصل الهاتف')
              : t('Disconnect / switch phone', 'فصل أو تغيير الهاتف')}
          </button>
        </div>
      )}
    </section>
  )
}
