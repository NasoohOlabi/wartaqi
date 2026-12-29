import { ChartNoAxesColumn, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { Language } from '../useLanguage'
import type { MessagePoll } from './contracts'

type VoterGroups = { label: string; voters: string[] }[]
type Voters = { kind: 'loading' | 'failed' } | { kind: 'ready'; options: VoterGroups }

export function ChatPoll({
  poll,
  language,
  connected,
  vote,
  viewVoters,
}: {
  poll: MessagePoll
  language: Language
  connected: boolean
  vote: (choices: number[]) => Promise<void>
  viewVoters: () => Promise<VoterGroups>
}) {
  const ar = language === 'ar'
  const pollId = useId()
  const [selection, setSelection] = useState<number[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [voters, setVoters] = useState<Voters>({ kind: 'loading' })
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef(0)
  const submitting = useRef(false)
  const choices = selection ?? poll.selected
  const changed =
    choices.length !== poll.selected.length || choices.some((item) => !poll.selected.includes(item))
  const maximum = Math.max(1, ...poll.options.map(({ votes }) => votes))
  const number = new Intl.NumberFormat(language)
  const voterTitle = ar ? 'أصوات الاستطلاع' : 'Poll votes'

  async function submit(next: number[]) {
    if (submitting.current) return
    submitting.current = true
    setSaving(true)
    setFailed(false)
    try {
      await vote(next)
      setSelection(null)
    } catch {
      setFailed(true)
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  async function showVoters() {
    dialog.current?.showModal()
    setVoters({ kind: 'loading' })
    const current = ++request.current
    try {
      const options = await viewVoters()
      if (request.current === current) setVoters({ kind: 'ready', options })
    } catch {
      if (request.current === current) setVoters({ kind: 'failed' })
    }
  }

  return (
    <div className="chat-poll">
      <div className="chat-poll-label">
        <ChartNoAxesColumn size={17} aria-hidden="true" />
        {ar ? 'استطلاع' : 'Poll'}
      </div>
      <fieldset className="chat-poll-choices" disabled={saving || !connected}>
        <legend dir="auto">{poll.question}</legend>
        <p className="chat-poll-hint">
          {poll.multiple
            ? ar
              ? 'يمكنك اختيار أكثر من إجابة'
              : 'Multiple answers allowed'
            : ar
              ? 'اختر إجابة واحدة'
              : 'One answer allowed'}
        </p>
        {poll.options.map(({ label, votes }, index) => {
          const checked = choices.includes(index)
          return (
            <label className="chat-poll-choice" key={label}>
              {poll.canVote && (
                <input
                  type={poll.multiple ? 'checkbox' : 'radio'}
                  name={pollId}
                  checked={checked}
                  aria-label={label}
                  onChange={() =>
                    setSelection(
                      poll.multiple
                        ? checked
                          ? choices.filter((choice) => choice !== index)
                          : [...choices, index]
                        : [index],
                    )
                  }
                />
              )}
              <span className="chat-poll-meter">
                <span>
                  <bdi>{label}</bdi>
                  <span
                    aria-label={
                      ar ? `الأصوات ${number.format(votes)}` : `${number.format(votes)} votes`
                    }
                  >
                    {number.format(votes)}
                  </span>
                </span>
                <progress aria-hidden="true" max={maximum} value={votes} />
              </span>
            </label>
          )
        })}
      </fieldset>
      <div className="chat-poll-actions">
        {poll.canVote && (
          <>
            <button
              type="button"
              className="chat-text-button"
              disabled={!choices.length || !changed || saving || !connected}
              onClick={() => void submit(choices)}
            >
              {poll.selected.length
                ? ar
                  ? 'تحديث التصويت'
                  : 'Update vote'
                : ar
                  ? 'تصويت'
                  : 'Vote'}
            </button>
            {poll.selected.length > 0 && (
              <button
                type="button"
                className="chat-text-button"
                disabled={saving || !connected}
                onClick={() => void submit([])}
              >
                {ar ? 'إزالة التصويت' : 'Remove vote'}
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className="chat-text-button"
          disabled={!connected}
          onClick={() => void showVoters()}
        >
          {ar ? 'عرض الأصوات' : 'View votes'}
        </button>
      </div>
      {failed && <p role="alert">{ar ? 'تعذّر حفظ تصويتك.' : 'Could not save your vote.'}</p>}
      <dialog
        ref={dialog}
        className="chat-voters"
        aria-labelledby={`${pollId}-title`}
        onClose={() => ++request.current}
      >
        <form className="chat-composer-heading" method="dialog">
          <h2 id={`${pollId}-title`}>{voterTitle}</h2>
          <button
            type="submit"
            className="chat-icon"
            aria-label={ar ? 'إغلاق' : 'Close'}
            title={ar ? 'إغلاق' : 'Close'}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </form>
        <div className="chat-voter-list">
          {voters.kind === 'loading' && (
            <p role="status">{ar ? 'جارٍ تحميل الأصوات…' : 'Loading votes…'}</p>
          )}
          {voters.kind === 'failed' && (
            <p role="alert">{ar ? 'تعذّر تحميل الأصوات.' : 'Could not load votes.'}</p>
          )}
          {voters.kind === 'ready' && (
            <ul>
              {voters.options.map(({ label, voters: names }) => (
                <li key={label}>
                  <h3 dir="auto">{label}</h3>
                  {names.length ? (
                    <ul>
                      {names.map((name, index) => (
                        <li key={index} dir="auto">
                          {name}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>{ar ? 'لا أصوات' : 'No votes'}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </dialog>
    </div>
  )
}
