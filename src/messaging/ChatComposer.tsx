import {
  ChartNoAxesColumn,
  Image,
  Mic,
  Paperclip,
  Plus,
  Send,
  Square,
  Video,
  X,
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { Language } from '../useLanguage'
import { AttachmentPreview } from './ChatAttachment'
import { chatMedia, formatVoiceTime, prepareAttachment, useVoiceRecording } from './chatMedia'
import { maximumMessageLength, type AttachmentKind } from './contracts'
import { draftValidation, type Draft } from './draft'

function option() {
  return { id: crypto.randomUUID(), label: '' }
}

function RecordingTimer({ startedAt, language }: { startedAt: number; language: Language }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    let update: number
    function tick() {
      const elapsed = performance.now() - startedAt
      setSeconds(Math.floor(elapsed / 1000))
      update = window.setTimeout(tick, 1000 - (elapsed % 1000))
    }
    tick()
    return () => window.clearTimeout(update)
  }, [startedAt])

  return (
    <span
      role="timer"
      aria-live="off"
      aria-label={language === 'ar' ? 'مدة التسجيل' : 'Recording duration'}
      className="chat-recording-timer"
      dir="ltr"
    >
      {formatVoiceTime(seconds)}
    </span>
  )
}

function attachmentName(kind: AttachmentKind, language: Language) {
  if (kind === 'image') return language === 'ar' ? 'صورة' : 'Photo'
  if (kind === 'video') return language === 'ar' ? 'فيديو' : 'Video'
  return language === 'ar' ? 'ملف صوتي' : 'Audio file'
}

export function ChatComposer({
  allowExtras,
  draft,
  setDraft,
  send,
  sending,
  connectionLost,
  sendError,
  language,
}: {
  allowExtras: boolean
  draft: Draft | null
  setDraft: Dispatch<SetStateAction<Draft | null>>
  send: () => void
  sending: boolean
  connectionLost: boolean
  sendError: 'failed' | 'rate-limited' | 'format' | null
  language: Language
}) {
  const ar = language === 'ar'
  const text = draft?.text ?? ''
  const details = draft?.details
  const validation = draft ? draftValidation(draft) : null
  const [fileError, setFileError] = useState('')
  const [pollChecked, setPollChecked] = useState(false)
  const composerId = useId()
  const attachments = useRef<HTMLDetailsElement>(null)
  const recordedCaption = useRef('')
  const pollQuestion = useRef<HTMLInputElement>(null)
  const photoFile = useRef<HTMLInputElement>(null)
  const videoFile = useRef<HTMLInputElement>(null)
  const voiceFile = useRef<HTMLInputElement>(null)
  const messageLabel =
    details?.kind === 'attachment' ? (ar ? 'التعليق' : 'Caption') : ar ? 'الرسالة' : 'Message'
  const sendLabel = ar ? 'إرسال' : 'Send'
  const attachLabel = ar ? 'إضافة مرفق' : 'Add attachment'
  const recordLabel = ar ? 'تسجيل رسالة صوتية' : 'Record voice message'
  const stopLabel = ar ? 'إيقاف التسجيل' : 'Stop recording'
  const cancelLabel = ar ? 'إلغاء التسجيل' : 'Cancel recording'
  const removeAttachmentLabel = ar ? 'إزالة المرفق' : 'Remove attachment'

  const voice = useVoiceRecording(
    (attachment) => setDraft({ text: recordedCaption.current, details: attachment }),
    (error) =>
      setFileError(
        error === 'permission'
          ? ar
            ? 'اسمح باستخدام الميكروفون أو أرفق ملفاً صوتياً.'
            : 'Allow microphone access or attach an audio file.'
          : error === 'unavailable'
            ? ar
              ? 'التسجيل غير متاح في هذا المتصفح. يمكنك إرفاق ملف صوتي.'
              : 'Recording is unavailable in this browser. You can attach an audio file.'
            : error === 'size'
              ? ar
                ? 'حجم التسجيل يتجاوز 4 ميبيبايت.'
                : 'The recording exceeds 4 MiB.'
              : ar
                ? 'تعذّر تسجيل الرسالة الصوتية.'
                : 'Could not record a voice message.',
      ),
  )
  const capturing = voice.capture.kind !== 'idle'
  const editingPoll = details?.kind === 'poll'

  useEffect(() => {
    if (editingPoll) pollQuestion.current?.focus()
  }, [editingPoll])

  useEffect(() => {
    if (connectionLost) attachments.current?.removeAttribute('open')
  }, [connectionLost])

  function pickFile(kind: AttachmentKind, input: HTMLInputElement) {
    const file = input.files?.[0]
    input.value = ''
    if (!file || sending || connectionLost) return
    const attachment = prepareAttachment(kind, file)
    if (attachment) {
      setFileError('')
      setDraft({ text, details: attachment })
    } else {
      setFileError(
        ar
          ? `اختر ملفاً بالتنسيق المدعوم بحجم يصل إلى ${chatMedia[kind].size} ميبيبايت.`
          : `Choose a supported file up to ${chatMedia[kind].size} MiB.`,
      )
    }
  }

  function updateText(next: string) {
    setDraft({ text: next, details })
  }

  return (
    <form
      className="chat-composer"
      onSubmit={(event) => {
        event.preventDefault()
        if (editingPoll) setPollChecked(true)
        if (!capturing && !validation) send()
      }}
    >
      {details?.kind === 'poll' ? (
        <div className="chat-poll-editor">
          <div className="chat-composer-heading">
            <h2>{ar ? 'إنشاء استطلاع' : 'Create poll'}</h2>
            <button
              type="button"
              className="chat-icon"
              aria-label={ar ? 'إلغاء الاستطلاع' : 'Cancel poll'}
              title={ar ? 'إلغاء الاستطلاع' : 'Cancel poll'}
              disabled={sending}
              onClick={() => setDraft(text ? { text } : null)}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <fieldset disabled={sending} className="chat-poll-fields">
            <label>
              {ar ? 'سؤال الاستطلاع' : 'Poll question'}
              <input
                ref={pollQuestion}
                dir="auto"
                value={text}
                onChange={(event) => updateText(event.target.value)}
              />
            </label>
            {details.options.map(({ id, label }, index) => {
              const labelText = `${ar ? 'الخيار' : 'Option'} ${index + 1}`
              const removeLabel = `${ar ? 'إزالة الخيار' : 'Remove option'} ${index + 1}`
              return (
                <div className="chat-poll-option-edit" key={id}>
                  <label>
                    <span className="sr-only">{labelText}</span>
                    <input
                      dir="auto"
                      maxLength={200}
                      placeholder={labelText}
                      value={label}
                      onChange={(event) =>
                        setDraft({
                          text,
                          details: {
                            ...details,
                            options: details.options.map((entry) =>
                              entry.id === id ? { id, label: event.target.value } : entry,
                            ),
                          },
                        })
                      }
                    />
                  </label>
                  {details.options.length > 2 && (
                    <button
                      className="chat-icon"
                      type="button"
                      aria-label={removeLabel}
                      title={removeLabel}
                      onClick={() =>
                        setDraft({
                          text,
                          details: {
                            ...details,
                            options: details.options.filter((entry) => entry.id !== id),
                          },
                        })
                      }
                    >
                      <X size={17} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )
            })}
            <button
              type="button"
              className="chat-text-button"
              disabled={details.options.length === 12}
              onClick={() =>
                setDraft({ text, details: { ...details, options: [...details.options, option()] } })
              }
            >
              <Plus size={19} aria-hidden="true" />
              {ar ? 'إضافة خيار' : 'Add option'}
            </button>
            <label className="chat-check">
              <input
                type="checkbox"
                checked={details.multiple}
                onChange={(event) =>
                  setDraft({ text, details: { ...details, multiple: event.target.checked } })
                }
              />
              {ar ? 'السماح بإجابات متعددة' : 'Allow multiple answers'}
            </label>
          </fieldset>
          <button
            type="submit"
            className="primary chat-post-poll"
            disabled={sending || connectionLost}
          >
            {sending ? (ar ? 'جارٍ النشر…' : 'Posting…') : ar ? 'نشر الاستطلاع' : 'Post poll'}
          </button>
        </div>
      ) : (
        <>
          {details?.kind === 'attachment' && (
            <div className="chat-attachment-preview">
              <AttachmentPreview attachment={details} language={language} />
              {details.media !== 'voice' && <bdi>{details.file.name}</bdi>}
              <button
                type="button"
                className="chat-icon"
                aria-label={removeAttachmentLabel}
                title={removeAttachmentLabel}
                disabled={sending}
                onClick={() => setDraft(text ? { text } : null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          )}
          {capturing ? (
            <div className="chat-recording">
              <span className="chat-recording-label" role="status">
                {voice.capture.kind === 'recording' && <span aria-hidden="true" />}
                {voice.capture.kind === 'requesting'
                  ? ar
                    ? 'بانتظار إذن الميكروفون…'
                    : 'Waiting for microphone access…'
                  : voice.capture.kind === 'recording'
                    ? ar
                      ? 'جارٍ التسجيل…'
                      : 'Recording…'
                    : ar
                      ? 'جارٍ تجهيز التسجيل…'
                      : 'Preparing recording…'}
              </span>
              {voice.capture.kind === 'recording' && (
                <>
                  <RecordingTimer startedAt={voice.capture.startedAt} language={language} />
                  <button
                    type="button"
                    className="chat-icon chat-icon-accent"
                    aria-label={stopLabel}
                    title={stopLabel}
                    onClick={voice.stop}
                  >
                    <Square size={18} aria-hidden="true" />
                  </button>
                </>
              )}
              <button
                type="button"
                className="chat-icon"
                aria-label={cancelLabel}
                title={cancelLabel}
                onClick={voice.cancel}
              >
                <X size={22} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="chat-composer-row">
              {allowExtras && !details && (
                <details
                  className="chat-attachments"
                  ref={attachments}
                  onBlur={(event) => {
                    if (
                      event.relatedTarget instanceof Node &&
                      !event.currentTarget.contains(event.relatedTarget)
                    )
                      event.currentTarget.open = false
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && event.currentTarget.open) {
                      event.currentTarget.open = false
                      event.currentTarget.querySelector('summary')?.focus()
                    }
                  }}
                >
                  <summary className="chat-icon" aria-label={attachLabel} title={attachLabel}>
                    <Paperclip size={22} aria-hidden="true" />
                  </summary>
                  <div className="chat-attachment-menu">
                    {(
                      [
                        { kind: 'image', Icon: Image, input: photoFile },
                        { kind: 'video', Icon: Video, input: videoFile },
                        { kind: 'voice', Icon: Mic, input: voiceFile },
                      ] satisfies {
                        kind: AttachmentKind
                        Icon: typeof Image
                        input: typeof photoFile
                      }[]
                    ).map(({ kind, Icon, input }) => (
                      <button
                        key={kind}
                        type="button"
                        disabled={sending || connectionLost}
                        onClick={() => {
                          attachments.current?.removeAttribute('open')
                          input.current?.click()
                        }}
                      >
                        <Icon size={19} aria-hidden="true" />
                        {attachmentName(kind, language)}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={sending || connectionLost}
                      onClick={() => {
                        setFileError('')
                        setPollChecked(false)
                        setDraft({
                          text,
                          details: { kind: 'poll', options: [option(), option()], multiple: false },
                        })
                      }}
                    >
                      <ChartNoAxesColumn size={19} aria-hidden="true" />
                      {ar ? 'إنشاء استطلاع' : 'Create poll'}
                    </button>
                  </div>
                </details>
              )}
              <label htmlFor={composerId} className="sr-only">
                {messageLabel}
              </label>
              <textarea
                id={composerId}
                rows={1}
                dir="auto"
                placeholder={
                  details
                    ? ar
                      ? 'أضف تعليقاً'
                      : 'Add a caption'
                    : ar
                      ? 'اكتب رسالة'
                      : 'Write a message'
                }
                maxLength={maximumMessageLength * 2}
                value={text}
                readOnly={sending}
                aria-invalid={Boolean(validation) || undefined}
                aria-describedby={validation ? `${composerId}-validation` : undefined}
                onChange={(event) => updateText(event.target.value)}
              />
              {allowExtras && !details && (
                <button
                  className="chat-icon"
                  type="button"
                  aria-label={recordLabel}
                  title={recordLabel}
                  disabled={sending || connectionLost}
                  onClick={() => {
                    setFileError('')
                    recordedCaption.current = text
                    void voice.start()
                  }}
                >
                  <Mic size={22} aria-hidden="true" />
                </button>
              )}
              <button
                type="submit"
                className="chat-icon chat-icon-accent"
                aria-label={sendLabel}
                title={sendLabel}
                disabled={
                  sending || (!text.trim() && !details) || Boolean(validation) || connectionLost
                }
              >
                <Send size={20} aria-hidden="true" />
              </button>
            </div>
          )}
          {allowExtras && (
            <>
              <input
                ref={photoFile}
                className="sr-only"
                type="file"
                tabIndex={-1}
                aria-label={ar ? 'ملف الصورة' : 'Photo file'}
                accept={Object.keys(chatMedia.image.types).join(',')}
                onChange={(event) => pickFile('image', event.currentTarget)}
              />
              <input
                ref={videoFile}
                className="sr-only"
                type="file"
                tabIndex={-1}
                aria-label={ar ? 'ملف الفيديو' : 'Video file'}
                accept={Object.keys(chatMedia.video.types).join(',')}
                onChange={(event) => pickFile('video', event.currentTarget)}
              />
              <input
                ref={voiceFile}
                className="sr-only"
                type="file"
                tabIndex={-1}
                aria-label={ar ? 'ملف صوتي' : 'Audio file'}
                accept={Object.keys(chatMedia.voice.types).join(',')}
                onChange={(event) => pickFile('voice', event.currentTarget)}
              />
            </>
          )}
        </>
      )}
      {fileError && <p role="alert">{fileError}</p>}
      {sending && !editingPoll && (
        <span className="sr-only" role="status">
          {ar ? 'جارٍ الإرسال…' : 'Sending…'}
        </span>
      )}
      {validation && (validation !== 'poll' || pollChecked) && (
        <p id={`${composerId}-validation`} role="alert">
          {validation === 'length'
            ? ar
              ? 'الحد الأقصى ٢٬٠٠٠ حرف.'
              : 'Use 2,000 characters or fewer.'
            : validation === 'characters'
              ? ar
                ? 'احذف الرموز غير المدعومة.'
                : 'Remove unsupported characters.'
              : ar
                ? 'أدخل سؤالاً وخيارين مختلفين على الأقل.'
                : 'Enter a question and at least two different options.'}
        </p>
      )}
      {sendError && draft?.receipt && (
        <p role="alert">
          {sendError === 'rate-limited'
            ? ar
              ? 'أرسلت رسائل كثيرة. انتظر قليلاً ثم حاول مجدداً.'
              : 'Too many messages. Wait a moment and try again.'
            : sendError === 'format'
              ? ar
                ? 'تعذّر إرسال المسودة. تحقق من محتواها وحاول مجدداً.'
                : 'Could not send this draft. Check its contents and try again.'
              : ar
                ? 'تعذّر تأكيد الإرسال. حاول الإرسال مجدداً.'
                : 'Could not confirm delivery. Press Send to try again.'}
        </p>
      )}
    </form>
  )
}
