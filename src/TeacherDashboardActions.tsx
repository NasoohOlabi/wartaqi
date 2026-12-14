import { ArrowLeft, ChevronRight, StickyNote, UserRound, X } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { normalizedNoteTags, type Payload } from '../shared/ledger'
import type { NeonRosterStudent } from '../shared/neon'
import { createStaffStudentSearch } from './studentSearch'
import { useLanguage } from './useLanguage'
import { useStudentSearchChoices } from './useStudentSearchChoices'

export type TeacherDashboardContext = {
  searchScope: string
  canWrite: boolean
  saveError: string
  save: (payloads: Payload[]) => Promise<boolean>
}

export function TeacherDashboardSearch({
  students,
  scope,
  studentLabel,
  onStudent,
}: {
  students: NeonRosterStudent[]
  scope: string
  studentLabel: (student: NeonRosterStudent) => string
  onStudent: (studentId: string, trigger: HTMLElement) => void
}) {
  const { language, t } = useLanguage()
  const [query, setQuery] = useState('')
  const { choices, recordChoice } = useStudentSearchChoices(scope, query)
  const search = useMemo(() => createStaffStudentSearch(students), [students])
  const results = query.trim() ? search(query, choices) : []
  const label = t('Find a student')
  return (
    <section className="panel min-w-0">
      <label>
        {label}
        <input
          className="min-h-11 w-full"
          type="search"
          dir="auto"
          enterKeyHint="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {results.length ? (
        <ul className="mt-2 grid max-h-64 gap-1 overflow-y-auto" aria-label={label} role="list">
          {results.map((student) => (
            <li key={student.studentId} className="min-w-0">
              <button
                type="button"
                className="secondary flex min-h-11 w-full items-center justify-between gap-2 text-start"
                aria-haspopup="dialog"
                onClick={(event) => {
                  recordChoice(student.studentId)
                  onStudent(student.studentId, event.currentTarget)
                }}
              >
                <bdi className="min-w-0 wrap-anywhere">{studentLabel(student)}</bdi>
                <ChevronRight className="icon-directional shrink-0" size={18} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : query.trim() ? (
        <p className="muted mt-2" role="status">
          {language === 'ar' ? 'لا يوجد طلاب مطابقون.' : 'No matching students.'}
        </p>
      ) : null}
    </section>
  )
}

export function TeacherStudentActions({
  studentId,
  studentName,
  date,
  context,
  onClose,
  onProfile,
}: {
  studentId: string
  studentName: string
  date: string
  context: TeacherDashboardContext
  onClose: () => void
  onProfile: () => void
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [addingNote, setAddingNote] = useState(false)
  const [note, setNote] = useState('')
  const [tags, setTags] = useState('')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const noteInput = useRef<HTMLTextAreaElement>(null)
  const addNoteButton = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const closeLabel = ar ? 'إغلاق' : 'Close'
  const backLabel = ar ? 'رجوع' : 'Back'
  const profileLabel = ar ? 'عرض الملف الكامل' : 'View full profile'

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useLayoutEffect(() => {
    if (addingNote) noteInput.current?.focus()
  }, [addingNote])

  function close() {
    if (!dialog.current?.open) return
    dialog.current.close()
    onClose()
  }

  function backToActions() {
    setAddingNote(false)
    setFailed(false)
    requestAnimationFrame(() => addNoteButton.current?.focus())
  }

  return (
    <dialog
      ref={dialog}
      className="grade-dialog rounded-xl wrap-anywhere"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        if (saving) return
        if (addingNote) backToActions()
        else close()
      }}
    >
      <header className="mb-3 flex items-center gap-2">
        {addingNote && (
          <button
            type="button"
            className="icon-button size-11 shrink-0"
            disabled={saving}
            aria-label={backLabel}
            title={backLabel}
            onClick={backToActions}
          >
            <ArrowLeft className="icon-directional" size={20} aria-hidden="true" />
          </button>
        )}
        <h2 id={titleId} className="title me-auto min-w-0">
          <bdi>{studentName}</bdi>
        </h2>
        <button
          type="button"
          className="icon-button size-11 shrink-0"
          disabled={saving}
          aria-label={closeLabel}
          title={closeLabel}
          onClick={close}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      {addingNote ? (
        <form
          className="grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault()
            if (saving || !context.canWrite || !note.trim()) return
            setSaving(true)
            setFailed(false)
            try {
              const saved = await context.save([
                {
                  kind: 'note',
                  studentId,
                  date,
                  tags: normalizedNoteTags(tags),
                  text: note,
                },
              ])
              if (saved) close()
              else setFailed(true)
            } finally {
              setSaving(false)
            }
          }}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 className="font-semibold">{t('Add note')}</h3>
            <time className="muted" dateTime={date}>
              {new Intl.DateTimeFormat(ar ? 'ar-SY' : 'en-GB', {
                dateStyle: 'medium',
                timeZone: 'UTC',
              }).format(new Date(`${date}T00:00:00Z`))}
            </time>
          </div>
          <label>
            {t('Note')}
            <textarea
              ref={noteInput}
              required
              maxLength={10000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              dir="auto"
            />
          </label>
          <label>
            {t('Tags, separated by commas')}
            <input value={tags} onChange={(event) => setTags(event.target.value)} dir="auto" />
          </label>
          {failed && (
            <p role="alert">
              {context.saveError || (ar ? 'تعذّر حفظ الملاحظة.' : 'Could not save the note.')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="primary"
              disabled={!context.canWrite || saving || !note.trim()}
            >
              {t('Save note')}
            </button>
            <button type="button" className="secondary" disabled={saving} onClick={backToActions}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      ) : (
        <div className="grid gap-2">
          <button
            ref={addNoteButton}
            type="button"
            className="secondary flex min-h-11 items-center gap-2 text-start"
            disabled={!context.canWrite}
            onClick={() => setAddingNote(true)}
          >
            <StickyNote size={20} className="shrink-0" aria-hidden="true" />
            {t('Add note')}
          </button>
          <button
            type="button"
            className="secondary flex min-h-11 items-center gap-2 text-start"
            onClick={() => {
              close()
              onProfile()
            }}
          >
            <UserRound size={20} className="shrink-0" aria-hidden="true" />
            {profileLabel}
          </button>
        </div>
      )}
    </dialog>
  )
}
