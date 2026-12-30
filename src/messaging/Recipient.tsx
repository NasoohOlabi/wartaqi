import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import {
  prepareRecipientHandoff,
  type Action,
  type OutreachReceipt,
  type Person,
  type Purpose,
} from './outreach'
import { RecipientConsent } from './RecipientConsent'

type Language = 'ar' | 'en'

type Draft = {
  contactKey: string
  language: Language
  edits: Partial<Record<Language, string>>
}

type Props = {
  admin: boolean
  ar: boolean
  student: Person
  courseName: string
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
  courseName,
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
  const editorId = useId()
  const messageHeading = `${editorId}-message`
  const messageHelp = `${editorId}-draft-help`
  const copyHelp = `${editorId}-copy-help`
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
  const [savedDraft, saveDraft] = useState<Draft>()
  const contactKey = JSON.stringify([target?.field, target?.phone])
  const currentDraft = savedDraft?.contactKey === contactKey ? savedDraft : undefined
  const language = currentDraft?.language || target?.language || (ar ? 'ar' : 'en')
  const arabic = language === 'ar'
  const hasDraftEdits = Object.keys(savedDraft?.edits ?? {}).length > 0
  const [prepared, prepare] = useState<{
    result: NonNullable<Awaited<ReturnType<typeof prepareRecipientHandoff>>>
    field: string
  }>()
  const lifetime = useRef<AbortController | null>(null)
  const currentHandoff = useRef<AbortSignal | null>(null)
  const targetAllowed = !!target && allowed.includes(target)
  const invitationReady = purpose !== 'invite' || !!invitation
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
    if (!hasDraftEdits) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasDraftEdits])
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
    currentDraft?.edits[language] ??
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
  function setDraft(nextLanguage: Language, value?: string) {
    if (!target) return
    choose(target.field)
    const edits = currentDraft?.edits ?? {}
    saveDraft({
      contactKey,
      language: nextLanguage,
      edits: value === undefined ? edits : { ...edits, [nextLanguage]: value },
    })
  }
  async function handoff() {
    const signal = lifetime.current?.signal
    if (
      busy ||
      !target ||
      !targetAllowed ||
      !invitationReady ||
      !draft.trim() ||
      !signal ||
      currentHandoff.current === signal
    )
      return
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
        saveDraft(undefined)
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
  const consentStatus = target?.blocked
    ? labels.stop
    : targetAllowed
      ? t('Verified', 'تم التحقق')
      : t('Awaiting verification', 'بانتظار التحقق')
  const recipientContext = [
    ...new Set([courseName, student.roster, student.groupName].filter(Boolean)),
    pending || owned ? reasons[purpose] : '',
    purpose === 'absence' ? formattedDay : '',
  ].filter(Boolean)
  const handoffHint = !targetAllowed
    ? target?.blocked
      ? t(
          'Outreach to this number is stopped. An administrator must record fresh consent.',
          'تم إيقاف التواصل عبر هذا الرقم. يجب على المسؤول تسجيل موافقة جديدة.',
        )
      : admin
        ? t(
            'Save the recipient’s permission for this purpose to enable copying.',
            'احفظ موافقة المستلم لهذا الغرض لتتمكن من النسخ.',
          )
        : t(
            'Ask an administrator to verify permission for this purpose before copying.',
            'اطلب من المسؤول التحقق من الموافقة على هذا الغرض قبل النسخ.',
          )
    : !draft.trim()
      ? t('Enter a message to enable copying.', 'اكتب رسالة لتتمكن من النسخ.')
      : t('The recipient will see your WhatsApp number.', 'سيظهر رقم واتساب الخاص بك للمستلم.')
  return (
    <>
      <section className="wa-editor-card">
        <div className="wa-editor-row">
          <div>
            <h3>
              <bdi>{student.name}</bdi>
            </h3>
            {recipientContext.length > 0 && <small>{recipientContext.join(' · ')}</small>}
            {target && (
              <small>
                {fields[target.field]} · <bdi dir="ltr">••• {target.phone.slice(-4)}</bdi>
                {target.shared && ` · ${t('Shared family number', 'رقم مشترك للعائلة')}`}
              </small>
            )}
          </div>
          {target && (
            <span className="wa-editor-tag" data-unverified={!targetAllowed}>
              {consentStatus}
            </span>
          )}
        </div>
        {!pending && !owned && student.contacts.length > 1 && (
          <div role="group" aria-label={t('Choose a contact number', 'اختر رقم التواصل')}>
            {student.contacts.map((c) => (
              <button
                key={c.field}
                className="wa-item"
                aria-pressed={target === c}
                disabled={busy}
                onClick={() => {
                  if (target === c) return
                  if (
                    hasDraftEdits &&
                    !window.confirm(
                      t('Discard your edited message?', 'تجاهل التعديلات على الرسالة؟'),
                    )
                  )
                    return
                  choose(c.field)
                  saveDraft(undefined)
                }}
              >
                <span>
                  {fields[c.field]} · <bdi dir="ltr">••• {c.phone.slice(-4)}</bdi>
                  {c.shared && <small>{t('Shared family number', 'رقم مشترك للعائلة')}</small>}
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
      </section>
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
              {!target && (
                <p>
                  {student.contacts.length
                    ? t(
                        'Choose a contact number to prepare the message.',
                        'اختر رقم التواصل لإعداد الرسالة.',
                      )
                    : t(
                        'No valid phone. Verify the number with the family.',
                        'لا يوجد رقم صالح. تحقق من الرقم مع العائلة.',
                      )}
                </p>
              )}
              {target && (
                <>
                  {invitationReady ? (
                    <section className="wa-editor-card">
                      <div className="wa-editor-row">
                        <h3 id={messageHeading}>{t('Message text', 'نص الرسالة')}</h3>
                        <span className="wa-editor-tag">{reasons[purpose]}</span>
                      </div>
                      <div
                        className="wa-language"
                        role="group"
                        aria-label={t('Message language', 'لغة الرسالة')}
                      >
                        <button
                          type="button"
                          lang="ar"
                          aria-pressed={arabic}
                          disabled={busy || purpose === 'announcement'}
                          onClick={() => setDraft('ar')}
                        >
                          العربية
                        </button>
                        <button
                          type="button"
                          lang="en"
                          aria-pressed={!arabic}
                          disabled={busy || purpose === 'announcement'}
                          onClick={() => setDraft('en')}
                        >
                          English
                        </button>
                      </div>
                      <textarea
                        aria-labelledby={messageHeading}
                        aria-describedby={messageHelp}
                        placeholder={t('Write a message', 'اكتب رسالة')}
                        lang={language}
                        dir={arabic ? 'rtl' : 'ltr'}
                        maxLength={1800}
                        rows={4}
                        disabled={busy}
                        value={draft}
                        onChange={(e) => setDraft(language, e.target.value)}
                      />
                      <small id={messageHelp}>
                        {t(
                          'Edit the draft here, then send it yourself in WhatsApp.',
                          'عدّل النص كما تشاء، ثم أرسل الرسالة بنفسك عبر واتساب.',
                        )}
                      </small>
                      {purpose === 'invite' && (
                        <small>
                          {t(
                            'The current group link will be added after verification.',
                            'سيُضاف رابط المجموعة بعد التحقق.',
                          )}
                        </small>
                      )}
                      <button
                        type="button"
                        className="primary"
                        aria-describedby={copyHelp}
                        disabled={busy || !targetAllowed || !draft.trim()}
                        onClick={() => void handoff()}
                      >
                        <Copy size={18} aria-hidden="true" />
                        {t('Copy message to send', 'نسخ الرسالة للإرسال')}
                      </button>
                      <small id={copyHelp}>{handoffHint}</small>
                    </section>
                  ) : (
                    <p>
                      {t(
                        'Open the group again to prepare a current invitation.',
                        'أعد فتح المجموعة لإعداد دعوة حديثة.',
                      )}
                    </p>
                  )}
                  {admin && (
                    <RecipientConsent
                      key={JSON.stringify([contactKey, target.revision, target.blocked])}
                      ar={ar}
                      busy={busy}
                      studentName={student.name}
                      target={target}
                      purpose={purpose}
                      reasons={reasons}
                      targetAllowed={targetAllowed}
                      save={(fields) => {
                        choose(target.field)
                        return act('verify', { ...fields, ...contact, topic: 'permission' })
                      }}
                    />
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
