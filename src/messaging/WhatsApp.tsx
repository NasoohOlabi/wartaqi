import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Clock,
  MessageCircle,
  UsersRound,
  CalendarDays,
  Megaphone,
  ChevronRight,
  MessageSquarePlus,
  RefreshCw,
  Copy,
} from 'lucide-react'
import { today, openChildView, setQuery, useQueryState } from '../queryState'
import { Community } from '../Community'
import type { whatsAppPages } from '../whatsAppPages'
import { accessDenied, messagingRequest } from './api'
import {
  audience,
  findPeople,
  outreach,
  receipt,
  taskList,
  type Board,
  type Person,
  type Action,
} from './outreach'
import { Managed } from './Managed'
import { Recipient } from './Recipient'

type Props = { userId: string; admin: boolean; preferred: string; ar: boolean }
export default function WhatsApp({ userId, admin, preferred, ar }: Props) {
  const { waPage: page, waStudent, waCourse, waDate, waTask } = useQueryState()
  const followUp = page === 'follow-up'
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const [loaded, save] = useState<{ board: Board; course: string; day: string }>()
  const [reload, refresh] = useState(0)
  const [error, fail] = useState(false)
  const [search, searchFor] = useState('')
  const [group, selectGroup] = useState('')
  const [announcement, write] = useState('')
  const [notice, notify] = useState('')
  const [section, navigate] =
    useState<ReturnType<typeof whatsAppPages>[number]['destination']>('whatsapp-diff')
  const [invitation, invite] = useState<{ group: string; generation: number; name: string }>()
  const [busyView, setBusyView] = useState('')
  const [filter, setFilter] = useState('')
  const [processed, mark] = useState<string[]>([])
  const [session, changeSession] = useState(0)
  const lifetime = useRef<AbortController | null>(null)
  const actionRequest = useRef<AbortSignal | null>(null)
  const currentDay = today(),
    day = waDate || currentDay,
    course = waCourse || preferred
  const viewKey = JSON.stringify([course, day, page, userId, waStudent, waTask])
  const busy = viewKey === busyView
  const data = loaded?.course === course && loaded.day === day ? loaded.board : undefined
  const hasData = Boolean(data)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => {
      controller.abort()
      lifetime.current = null
    }
  }, [viewKey])

  useEffect(() => {
    const update = () => refresh((n) => n + 1)
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [])
  useEffect(() => {
    heading.current?.focus()
  }, [page, waStudent, hasData])
  useEffect(() => {
    const controller = new AbortController()
    void messagingRequest({ userId, signal: controller.signal }, 'whatsapp', outreach, {
      action: 'list',
      course,
      day,
    })
      .then((board) => {
        if (!controller.signal.aborted) {
          save({ board, course, day })
          fail(false)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          fail(true)
          save(undefined)
        }
      })
    return () => controller.abort()
  }, [userId, course, day, reload, page])
  function retry() {
    fail(false)
    refresh((x) => x + 1)
  }
  if (error)
    return (
      <div role="alert">
        {t(
          'Could not load contacts. Check your access and connection.',
          'تعذر تحميل جهات الاتصال. تحقق من الصلاحيات والاتصال.',
        )}{' '}
        <button className="secondary" onClick={retry}>
          {t('Try again', 'حاول مجدداً')}
        </button>
      </div>
    )
  if (!data) return <p role="status">{t('Loading contacts…', 'تحميل جهات الاتصال…')}</p>
  const { people, activity, courses, absent } = data
  const selected = data.course
  const courseName = courses.find((c) => c.id === selected)?.name ?? ''
  const student = people.find((p) => p.studentId === waStudent)
  const topic = waTask || 'general'
  const latest = activity.find((a) => a.student === waStudent && a.topic === topic)
  const tasks = taskList(activity)
  const open = tasks.filter((a) =>
    ['claim', 'handoff', 'later', 'review', 'waiting'].includes(a.action),
  )
  const due = open.filter((a) => (!a.due || a.due <= currentDay) && a.action !== 'waiting')
  const groups = new Map(
    people.flatMap((p) => (p.groupId ? [[p.groupId, p.groupName] as const] : [])),
  )
  const batch = audience(people, group)
  function go(next: string, id = '', task = '') {
    notify('')
    openChildView({ waPage: next, waCourse: selected, waStudent: id, waTask: task, waDate: day })
  }
  const labels = {
    claim: t('Claimed', 'قيد المتابعة'),
    later: t('Reminder', 'تذكير'),
    review: t('Needs review', 'يحتاج إلى مراجعة'),
    handoff: t('Outcome unknown', 'النتيجة غير معروفة'),
    cancel: t('Not sent', 'لم تُرسل'),
    sent: t('Reported sent · Delivery unknown', 'تم تسجيل الإرسال · التسليم غير معروف'),
    verify: t('Permission confirmed', 'تأكيد الموافقة'),
    stop: t('Contact stopped', 'تم إيقاف التواصل'),
    wrong: t('Wrong number', 'رقم خاطئ'),
    reply: t('Family replied', 'ردت الأسرة'),
    waiting: t('Waiting for reply', 'بانتظار الرد'),
    close: t('Completed', 'مكتملة'),
  }
  const reasons: Record<string, string> = {
    general: t('Check-in', 'اطمئنان'),
    announcement: t('Announcement', 'إعلان'),
    invite: t('Invitation', 'دعوة'),
    permission: t('Contact permission', 'إذن التواصل'),
  }
  function activityRow(a: Action) {
    const p = people.find((x) => x.studentId === a.student)
    if (!p) return null
    return (
      <button
        key={a.id}
        className="wa-item"
        onClick={() => go('contact', a.student, a.topic === 'permission' ? 'general' : a.topic)}
      >
        <span>
          <bdi>{p.name}</bdi>
          <small>
            {reasons[a.topic] ?? a.topic} · {a.owner} ·{' '}
            {a.due ?? new Date(a.at).toLocaleDateString(ar ? 'ar' : 'en')}
          </small>
        </span>
        <strong>{labels[a.action]}</strong>
      </button>
    )
  }
  function row(p: Person, task = 'general') {
    const status = activity.find((a) => a.student === p.studentId && a.topic === task)
    return (
      <button
        className="wa-item"
        key={p.studentId}
        onClick={() => go('contact', p.studentId, task)}
      >
        <span>
          <bdi>{p.name}</bdi>
          <small>{[p.roster, p.groupName].filter(Boolean).join(' · ')}</small>
        </span>
        <strong>
          {status
            ? labels[status.action]
            : p.contacts.length
              ? t('Review', 'مراجعة')
              : t('No number', 'بلا رقم')}
        </strong>
      </button>
    )
  }
  async function act(action: Action['action'], fields: Record<string, unknown> = {}) {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || actionRequest.current === signal || !navigator.onLine) return
    actionRequest.current = signal
    setBusyView(viewKey)
    notify('')
    try {
      const result = await messagingRequest({ userId, signal }, 'whatsapp', receipt, {
        id: crypto.randomUUID(),
        course: selected,
        student: waStudent,
        topic,
        previous: latest?.id ?? '',
        action,
        ...fields,
      })
      if (signal.aborted) return
      if (action === 'sent' && topic === 'announcement') mark((v) => [...v, waStudent])
      notify(labels[action])
      retry()
      return result
    } catch (error) {
      if (!signal.aborted) {
        if (accessDenied(error)) save(undefined)
        notify(
          t(
            'Could not confirm this change. Check the latest history before trying again.',
            'تعذر تأكيد التغيير. راجع السجل قبل إعادة المحاولة.',
          ),
        )
        retry()
      }
    } finally {
      if (actionRequest.current === signal) {
        actionRequest.current = null
        setBusyView((current) => (current === viewKey ? '' : current))
      }
    }
  }
  const titles: Record<string, string> = {
    conversations: t('Organization conversations', 'محادثات المؤسسة'),
    new: t('New message', 'رسالة جديدة'),
    tasks: t('Follow-ups', 'المتابعات'),
    history: t('Contact history', 'سجل التواصل'),
    contact: student?.name ?? t('Unavailable', 'غير متاح'),
    community: t('Community', 'المجتمع'),
    absences: t('Review absences', 'مراجعة الغياب'),
    announcement: t('Course announcement', 'إعلان للدورة'),
  }
  const empty = <p className="muted">{t('No matching records.', 'لا توجد سجلات مطابقة.')}</p>
  const list =
    page === 'history'
      ? activity
      : filter === 'mine'
        ? open.filter((a) => a.mine)
        : filter === 'review'
          ? open.filter((a) => a.action === 'review')
          : filter === 'waiting'
            ? open.filter((a) => a.action === 'waiting')
            : filter === 'closed'
              ? tasks.filter((a) => ['close', 'reply', 'sent'].includes(a.action))
              : open
  const visible = findPeople(people, search).filter(
    (p) => page !== 'absences' || absent.includes(p.studentId),
  )
  const tools = [
    ...(data.managed ? [{ id: 'conversations', icon: MessageCircle }] : []),
    { id: 'absences', icon: CalendarDays },
    { id: 'tasks', icon: MessageCircle },
    ...(admin
      ? [
          { id: 'community', icon: UsersRound },
          { id: 'announcement', icon: Megaphone },
        ]
      : []),
    { id: 'history', icon: Clock },
  ]
  const showCoursePicker = !page || (page === 'community' && admin && courses.length > 1)
  return (
    <section className="outreach">
      {!followUp && (
        <div className="wa-bar">
          {page && (
            <h2 ref={heading} tabIndex={-1}>
              {titles[page]}
            </h2>
          )}
          {showCoursePicker && (
            <label>
              {t('Course', 'الدورة')}
              <select
                value={selected}
                onChange={(e) => {
                  selectGroup('')
                  write('')
                  mark([])
                  searchFor('')
                  invite(undefined)
                  changeSession((x) => x + 1)
                  setQuery({ waCourse: e.target.value })
                }}
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!page && selected && (
            <button
              className="primary"
              aria-label={titles.new}
              title={titles.new}
              onClick={() => go('new')}
            >
              <MessageSquarePlus size={22} aria-hidden="true" />
            </button>
          )}
          {!showCoursePicker && <small>{courseName}</small>}
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {!selected ? (
        <p>{t('No open course.', 'لا توجد دورة مفتوحة.')}</p>
      ) : !page ? (
        <>
          <div className="wa-bar">
            <h3>
              {t('Due follow-ups', 'متابعات مستحقة')} · {due.length}
            </h3>
            <button
              type="button"
              className="icon-button"
              onClick={retry}
              aria-label={t('Refresh', 'تحديث')}
              title={t('Refresh', 'تحديث')}
            >
              <RefreshCw size={20} aria-hidden="true" />
            </button>
          </div>
          {due.length ? (
            <div className="panel">{due.slice(0, 3).map(activityRow)}</div>
          ) : (
            <p className="muted">
              {t(
                'No follow-ups due. Review a saved attendance date or start a message.',
                'لا متابعات مستحقة. راجع تاريخ حضور محفوظاً أو ابدأ رسالة.',
              )}
            </p>
          )}
          <div className="panel">
            {tools.map(({ id, icon: Icon }) => (
              <button key={id} className="wa-item" onClick={() => go(id)}>
                <Icon size={20} />
                <span>
                  {titles[id]}
                  {id === 'tasks' ? ' · ' + open.length : ''}
                </span>
                <ChevronRight size={18} className="wa-arrow" />
              </button>
            ))}
          </div>
        </>
      ) : page === 'conversations' && data.managed ? (
        <Managed key={selected} course={selected} userId={userId} ar={ar} admin={admin} />
      ) : page === 'community' && admin ? (
        <div className="wa-page">
          <Community
            canSwitchCourse={courses.length > 1}
            page={section}
            key={selected}
            ar={ar}
            courseId={selected}
            userId={userId}
            navigate={navigate}
            refreshContacts={retry}
            invite={(id, g, generation, name) => {
              invite({ group: g, generation, name })
              go('contact', id, 'invite')
            }}
            students={people.map((p) => ({
              studentId: p.studentId,
              name: p.name,
              groupName: p.roster,
              whatsapp: p.contacts.find((c) => c.field === 'primary')?.phone,
              ...Object.fromEntries(p.contacts.map((c) => [c.field + 'Phone', c.phone])),
            }))}
            entries={people.map((p) => ({ ...p, active: true }))}
            catalog={groups}
          />
        </div>
      ) : (page === 'contact' || followUp) && student ? (
        <Recipient
          key={[session, selected, waStudent, topic].join(':')}
          {...{ admin, student, topic, ar, busy, act, latest, labels, invitation, announcement }}
          courseName={courseName}
          history={activity.filter((a) => a.student === waStudent).slice(0, 5)}
          back={() => go('history')}
        />
      ) : followUp ? (
        <p role="status">{t('Student unavailable', 'الطالب غير متاح')}</p>
      ) : page === 'tasks' || page === 'history' ? (
        <>
          {page === 'tasks' && (
            <select
              value={filter}
              aria-label={titles.tasks}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">{t('Open', 'مفتوحة')}</option>
              <option value="mine">{t('My work', 'متابعاتي')}</option>
              <option value="review">{labels.review}</option>
              <option value="waiting">{labels.waiting}</option>
              <option value="closed">{labels.close}</option>
            </select>
          )}
          <div className="panel">{list.length ? list.map(activityRow) : empty}</div>
        </>
      ) : page === 'new' || page === 'absences' ? (
        <>
          {page === 'absences' && (
            <label>
              {t('Saved attendance date', 'تاريخ الحضور المحفوظ')}
              <input
                type="date"
                value={day}
                onChange={(e) => setQuery({ waDate: e.target.value })}
              />
            </label>
          )}
          <input
            type="search"
            value={search}
            onChange={(e) => searchFor(e.target.value)}
            placeholder={t('Student name or phone', 'اسم الطالب أو الهاتف')}
            aria-label={t('Search students', 'البحث عن طالب')}
          />
          <div className="panel">
            {visible.length
              ? visible.map((p) => row(p, page === 'absences' ? day : 'general'))
              : empty}
          </div>
        </>
      ) : page === 'announcement' && admin ? (
        <>
          <select
            aria-label={titles.announcement}
            value={group}
            onChange={(e) => {
              selectGroup(e.target.value)
              mark([])
            }}
          >
            <option value="">{t('Choose audience', 'اختر المستلمين')}</option>
            <option value="all">{t('Entire course', 'كل الدورة')}</option>
            {[...groups].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <label>
            {t('General notice · No personal information', 'إعلان عام دون بيانات شخصية')}
            <textarea
              placeholder={t('Write a general notice', 'اكتب إعلانًا عامًا')}
              value={announcement}
              maxLength={1500}
              onChange={(e) => {
                write(e.target.value)
                mark([])
              }}
            />
          </label>
          {group && (
            <>
              <button
                type="button"
                className="icon-button"
                aria-label={t('Copy group announcement', 'نسخ إعلان المجموعة')}
                title={t('Copy group announcement', 'نسخ إعلان المجموعة')}
                disabled={!announcement.trim()}
                onClick={() =>
                  void Promise.resolve()
                    .then(() => navigator.clipboard.writeText(announcement))
                    .then(
                      () => notify(t('Copied for manual posting', 'تم النسخ للنشر اليدوي')),
                      () => notify(t('Select and copy the text manually', 'حدّد النص وانسخه يدوياً')),
                    )
                }
              >
                <Copy size={20} aria-hidden="true" />
              </button>
              <h3>
                {t('Individual contacts', 'تواصل فردي')} · {batch.ready.length}
              </h3>
              <p>
                {t('Duplicates excluded', 'استُبعد التكرار')} · {batch.duplicates.length} ·{' '}
                {labels.review} · {batch.review.length}
              </p>
              {announcement.trim() && (
                <div className="panel">
                  {batch.ready
                    .filter((p) => !processed.includes(p.studentId))
                    .map((p) => row(p, 'announcement'))}
                </div>
              )}
              <details>
                <summary>{labels.review}</summary>
                {batch.review.map((p) => row(p))}
              </details>
            </>
          )}
        </>
      ) : (
        empty
      )}
    </section>
  )
}
