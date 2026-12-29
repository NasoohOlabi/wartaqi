import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  prepareRecipientHandoff,
  purposes,
  type Action,
  type OutreachReceipt,
  type Person,
  type Purpose,
} from './outreach'

type Props = {
  admin: boolean
  ar: boolean
  student: Person
  topic: string
  busy: boolean
  latest: Action | undefined
  history: Action[]
  labels: Record<Action['action'], string>
  invitation: { group: string; generation: number; name: string } | undefined
  announcement: string
  act: (
    action: Action['action'],
    fields?: Record<string, unknown>,
  ) => Promise<OutreachReceipt | undefined>
  back: () => void
}

export function Recipient({
  admin,
  ar,
  student,
  topic,
  busy,
  latest,
  history,
  labels,
  invitation,
  announcement,
  act,
  back,
}: Props) {
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const purpose: Purpose =
    topic === 'general' || topic === 'invite' || topic === 'announcement' ? topic : 'absence'
  const reasons = {
    general: t('Check-in', 'اطمئنان'),
    announcement: t('Announcement', 'إعلان'),
    invite: t('Group invitation', 'دعوة إلى المجموعة'),
    absence: t('Absence follow-up', 'متابعة الغياب'),
  }
  const fields = {
    mother: t('Mother', 'الأم'),
    father: t('Father', 'الأب'),
    primary: t('WhatsApp', 'واتساب'),
    personal: t('Personal', 'شخصي'),
    other: t('Other', 'آخر'),
  }
  const allowed = student.contacts.filter((c) => !c.blocked && c.purposes.includes(purpose))
  const [choice, choose] = useState('')
  const target =
    student.contacts.find((c) => c.field === choice) ??
    (allowed.length === 1
      ? allowed[0]
      : student.contacts.length === 1
        ? student.contacts[0]
        : undefined)
  const [language, setLanguage] = useState('')
  const arabic = language ? language === 'ar' : target?.language ? target.language === 'ar' : ar
  const [edited, edit] = useState<string>()
  const [prepared, prepare] = useState<{
    result: NonNullable<Awaited<ReturnType<typeof prepareRecipientHandoff>>>
    field: string
  }>()
  const [confirm, approve] = useState(false)
  const lifetime = useRef<AbortController | null>(null)
  const currentHandoff = useRef<AbortSignal | null>(null)
  const targetAllowed = !!target && allowed.includes(target)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => {
      controller.abort()
      lifetime.current = null
    }
  }, [
    invitation,
    student.studentId,
    target?.field,
    target?.phone,
    target?.revision,
    targetAllowed,
    topic,
  ])
  useEffect(() => {
    if (edited === undefined) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [edited])
  const pending = latest?.action === 'handoff'
  const owned =
    latest && !latest.mine && ['claim', 'later', 'waiting', 'handoff'].includes(latest.action)
  const formattedDay =
    purpose === 'absence'
      ? new Date(topic + 'T12:00:00').toLocaleDateString(arabic ? 'ar-SY' : 'en-GB', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        })
      : topic
  const draft =
    edited ??
    (purpose === 'announcement'
      ? announcement
      : purpose === 'invite'
        ? (arabic
            ? 'السلام عليكم، ندعوكم للانضمام إلى مجموعة '
            : 'Assalamu alaykum. Please join ') + (invitation?.name ?? '')
        : purpose === 'absence'
          ? arabic
            ? 'السلام عليكم، افتقدنا ' +
              student.name +
              ' في الحلقة يوم ' +
              formattedDay +
              '. نرجو أن يكون بخير. هل يمكننا المساعدة؟'
            : 'Assalamu alaykum. We missed ' +
              student.name +
              ' at the halaqa on ' +
              formattedDay +
              '. Is everything well? Can we help?'
          : arabic
            ? 'السلام عليكم، معكم فريق وارتق. ما الوقت المناسب للتواصل معكم؟'
            : 'Assalamu alaykum. This is the Wartaq team. When would be a good time to speak?')
  const contact = { phone: target?.phone, revision: target?.revision, field: target?.field }
  async function handoff() {
    const signal = lifetime.current?.signal
    if (!target || !targetAllowed || !signal || currentHandoff.current === signal) return
    currentHandoff.current = signal
    try {
      const result = await prepareRecipientHandoff(
        {
          contact: target,
          purpose,
          draft,
          invitation: invitation && { group: invitation.group, generation: invitation.generation },
          signal,
          online: () => navigator.onLine,
          copy: (body) => navigator.clipboard.writeText(body),
        },
        (fields) => act('handoff', fields),
      )
      if (result && !signal.aborted) {
        prepare({ result, field: target.field })
        edit(undefined)
      }
    } finally {
      if (currentHandoff.current === signal) currentHandoff.current = null
    }
  }
  function action(kind: Action['action'], title: string) {
    return (
      <button
        disabled={busy}
        className="secondary"
        onClick={() =>
          void act(kind, { field: latest?.field ?? '' }).then((result) => {
            if (result) prepare(undefined)
          })
        }
      >
        {title}
      </button>
    )
  }
  const waiting =
    prepared &&
    target &&
    allowed.includes(target) &&
    target.field === prepared.field &&
    target.phone === prepared.result.phone &&
    target.revision === prepared.result.revision
  return (
    <>
      <p>
        {[
          student.roster,
          student.groupName,
          reasons[purpose],
          purpose === 'absence' ? formattedDay : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {latest && (
        <p className="wa-note">
          {labels[latest.action]} · {latest.owner} {latest.due}
        </p>
      )}
      {pending ? (
        <>
          {latest.mine && (
            <>
              {waiting && prepared && (
                <>
                  <p>
                    {prepared.result.copied
                      ? t(
                          'Message copied. Paste it in the correct chat.',
                          'تم النسخ. ألصق الرسالة في المحادثة الصحيحة.',
                        )
                      : t('Select and copy the message manually.', 'حدّد الرسالة وانسخها يدوياً.')}
                  </p>
                  <textarea
                    readOnly
                    onFocus={(e) => e.target.select()}
                    value={prepared.result.body}
                    aria-label={t('Message', 'الرسالة')}
                  />
                  <a
                    className="primary"
                    target="_blank"
                    rel="noreferrer"
                    href={prepared.result.href}
                  >
                    {t('Open WhatsApp', 'فتح واتساب')} ·{' '}
                    <bdi dir="ltr">{prepared.result.phone}</bdi>
                  </a>
                </>
              )}
              <h3>{t('What happened?', 'ماذا حدث؟')}</h3>
              <p>
                {t(
                  'Check WhatsApp before recording the delivery outcome.',
                  'تحقق من واتساب قبل تسجيل نتيجة التسليم.',
                )}
              </p>
              <div className="wa-actions">
                {action('sent', t('I sent it', 'أرسلت الرسالة'))}
                {action('cancel', t('I didn’t send it', 'لم أرسلها'))}
                {action('later', t('Remind me tomorrow', 'ذكّرني غداً'))}
              </div>
            </>
          )}
        </>
      ) : (
        <>
          {owned ? (
            <p>{t('Already assigned to another staff member.', 'يتابعها موظف آخر.')}</p>
          ) : (
            <>
              {!student.contacts.length ? (
                <p>
                  {t(
                    'No valid phone. Verify the number with the family.',
                    'لا يوجد رقم صالح. تحقق من الرقم مع العائلة.',
                  )}
                </p>
              ) : (
                <div className="panel">
                  {student.contacts.map((c) => (
                    <button
                      key={c.field}
                      className="wa-item"
                      aria-pressed={target === c}
                      disabled={busy}
                      onClick={() => {
                        if (target === c) return
                        if (
                          edited !== undefined &&
                          !window.confirm(
                            t('Discard your edited message?', 'تجاهل التعديلات على الرسالة؟'),
                          )
                        )
                          return
                        choose(c.field)
                        edit(undefined)
                        setLanguage('')
                        approve(false)
                      }}
                    >
                      <span>
                        {fields[c.field]} · <bdi dir="ltr">••• {c.phone.slice(-4)}</bdi>
                        <small>
                          {c.shared ? t('Shared family number', 'رقم مشترك للعائلة') : ''}
                        </small>
                      </span>
                      <strong>
                        {c.blocked
                          ? labels.stop
                          : allowed.includes(c)
                            ? t('Permitted', 'مسموح')
                            : labels.review}
                      </strong>
                    </button>
                  ))}
                </div>
              )}
              {target && (
                <>
                  {admin && (
                    <details key={target.field + target.revision} open={!allowed.includes(target)}>
                      <summary>
                        {t('Verify contact permission', 'التحقق من موافقة جهة الاتصال')}
                      </summary>
                      <form
                        className="wa-consent"
                        onSubmit={(e) => {
                          e.preventDefault()
                          const f = new FormData(e.currentTarget)
                          if (!f.has('purpose')) {
                            window.alert(
                              t('Choose at least one purpose.', 'اختر غرضاً واحداً على الأقل.'),
                            )
                            return
                          }
                          void act('verify', {
                            ...contact,
                            topic: 'permission',
                            source: f.get('source'),
                            language: f.get('language'),
                            purposes: f.getAll('purpose'),
                            previous: target.blocked ? 'renew' : '',
                          }).then((result) => {
                            if (result) approve(false)
                          })
                        }}
                      >
                        <bdi dir="ltr">{target.phone}</bdi>
                        <label>
                          {t('Verified through', 'طريقة التحقق')}
                          <select name="source" required defaultValue="">
                            <option value="">{t('Select', 'اختر')}</option>
                            <option value="inPerson">{t('In person', 'شخصياً')}</option>
                            <option value="phone">{t('Call', 'اتصال')}</option>
                            <option value="written">
                              {t('Written permission', 'موافقة خطية')}
                            </option>
                          </select>
                        </label>
                        <label>
                          {t('Preferred language', 'اللغة المفضلة')}
                          <select
                            name="language"
                            defaultValue={target.language || (ar ? 'ar' : 'en')}
                          >
                            <option value="ar">العربية</option>
                            <option value="en">English</option>
                          </select>
                        </label>
                        {purposes.map((p) => (
                          <label key={p}>
                            <input
                              type="checkbox"
                              name="purpose"
                              value={p}
                              defaultChecked={target.purposes.includes(p)}
                            />
                            {reasons[p]}
                          </label>
                        ))}
                        <label>
                          <input
                            required
                            type="checkbox"
                            checked={confirm}
                            onChange={(e) => approve(e.target.checked)}
                          />
                          {t(
                            'I verified the recipient and their permission for the selected purposes, including guardian approval where needed.',
                            'تحققت من المستلم وموافقته على الأغراض المحددة وموافقة ولي الأمر عند الحاجة.',
                          )}
                        </label>
                        <button disabled={busy || !confirm} className="primary">
                          {target.blocked
                            ? t('Record fresh opt-in', 'تسجيل موافقة جديدة')
                            : t('Save permission', 'حفظ الموافقة')}
                        </button>
                      </form>
                    </details>
                  )}
                  {allowed.includes(target) && (purpose !== 'invite' || invitation) && (
                    <>
                      <div className="wa-bar">
                        <b>{t('Message', 'الرسالة')}</b>
                        <button
                          className="secondary"
                          disabled={busy || edited !== undefined || purpose === 'announcement'}
                          onClick={() => setLanguage(arabic ? 'en' : 'ar')}
                        >
                          {arabic ? 'English' : 'العربية'}
                        </button>
                      </div>
                      <textarea
                        placeholder={t('Write a message', 'اكتب رسالة')}
                        aria-label={t('Message', 'الرسالة')}
                        dir={arabic ? 'rtl' : 'ltr'}
                        maxLength={1800}
                        disabled={busy}
                        value={draft}
                        onChange={(e) => edit(e.target.value)}
                      />
                      {purpose === 'invite' && (
                        <small>
                          {t(
                            'The current group link will be added after verification.',
                            'سيُضاف رابط المجموعة بعد التحقق.',
                          )}
                        </small>
                      )}
                      <p>
                        {t(
                          'They will see your WhatsApp number.',
                          'سيظهر رقم واتساب الخاص بك للمستلم.',
                        )}
                      </p>
                      <button
                        className="primary"
                        disabled={busy || !draft.trim()}
                        onClick={() => void handoff()}
                      >
                        {t('Copy message to send', 'نسخ الرسالة للإرسال')}
                      </button>
                    </>
                  )}
                  {!target.blocked && (
                    <div className="wa-actions">
                      {(['wrong', 'stop'] as const).map((kind) => (
                        <button
                          className="secondary"
                          key={kind}
                          disabled={busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                t(
                                  'Stop outreach to this number for every linked student?',
                                  'إيقاف التواصل عبر هذا الرقم لكل الطلاب المرتبطين به؟',
                                ),
                              )
                            )
                              void act(kind, { ...contact, topic: 'permission' })
                          }}
                        >
                          {kind === 'wrong'
                            ? labels.wrong
                            : t('Stop WhatsApp contact', 'إيقاف التواصل عبر واتساب')}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </>
          )}
          <div className="wa-actions">
            {(!owned || admin) &&
              action(
                'claim',
                owned ? t('Take over', 'استلام المتابعة') : t('Assign to me', 'إسناد إليّ'),
              )}
            {!owned && action('review', t('Request review', 'طلب مراجعة'))}
            {latest && !owned && (
              <>
                {action('reply', labels.reply)}
                {action('waiting', labels.waiting)}
                {action('close', t('Complete', 'إنهاء'))}
                {latest.mine && action('later', t('Remind me tomorrow', 'ذكّرني غداً'))}
              </>
            )}
          </div>
        </>
      )}
      {history.length > 0 && (
        <details>
          <summary>{t('Recent activity', 'آخر النشاطات')}</summary>
          {history.map((a) => (
            <p key={a.id}>
              {labels[a.action]} · {a.owner} · {new Date(a.at).toLocaleString(ar ? 'ar' : 'en')}
            </p>
          ))}
          <button className="secondary" onClick={back}>
            {t('Contact history', 'سجل التواصل')}
          </button>
        </details>
      )}
    </>
  )
}
