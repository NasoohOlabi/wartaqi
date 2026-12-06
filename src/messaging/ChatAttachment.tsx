import { Pause, Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Language } from '../useLanguage'
import { formatVoiceTime, type AttachmentFile } from './chatMedia'
import type { AttachmentKind } from './contracts'

export function ChatAttachment({
  kind,
  filename,
  source,
  language,
}: {
  kind: AttachmentKind
  filename: string
  source: string
  language: Language
}) {
  const ar = language === 'ar'
  return (
    <div className="chat-media" data-attachment-kind={kind}>
      {kind === 'image' ? (
        <a
          href={source}
          target="_blank"
          rel="noreferrer"
          aria-label={ar ? `فتح الصورة ${filename}` : `Open photo ${filename}`}
        >
          <img src={source} alt={filename} loading="lazy" decoding="async" />
        </a>
      ) : kind === 'video' ? (
        <video aria-label={filename} src={source} controls playsInline preload="none" />
      ) : (
        <audio
          aria-label={ar ? 'رسالة صوتية' : 'Voice message'}
          src={source}
          controls
          preload="none"
        />
      )}
    </div>
  )
}

function VoicePreview({
  source,
  recordedDuration,
  language,
}: {
  source: string
  recordedDuration?: number
  language: Language
}) {
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [metadata, setMetadata] = useState<{ duration: number | null }>()
  const [failed, setFailed] = useState(false)
  const ar = language === 'ar'
  const duration = metadata?.duration ?? recordedDuration
  const label = playing
    ? ar
      ? 'إيقاف معاينة التسجيل مؤقتًا'
      : 'Pause voice preview'
    : ar
      ? 'تشغيل معاينة التسجيل'
      : 'Play voice preview'

  function readMetadata(element: HTMLAudioElement) {
    setMetadata({ duration: Number.isFinite(element.duration) ? element.duration : null })
  }

  async function togglePlayback() {
    const element = audio.current
    if (!element) return
    if (!element.paused) {
      element.pause()
      return
    }
    setFailed(false)
    try {
      await element.play()
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setFailed(true)
    }
  }

  const position = formatVoiceTime(elapsed)
  const total = duration === undefined ? null : formatVoiceTime(duration)
  const Icon = playing ? Pause : Play
  return (
    <div className="chat-voice-preview">
      <audio
        hidden
        ref={audio}
        src={source}
        preload="metadata"
        onLoadedMetadata={(event) => readMetadata(event.currentTarget)}
        onDurationChange={(event) => readMetadata(event.currentTarget)}
        onTimeUpdate={(event) => setElapsed(event.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />
      <button
        type="button"
        className="chat-icon"
        aria-label={label}
        title={label}
        onClick={() => void togglePlayback()}
      >
        <Icon size={20} aria-hidden="true" />
      </button>
      <input
        className="chat-voice-seek"
        type="range"
        dir="ltr"
        aria-label={ar ? 'موضع معاينة التسجيل' : 'Voice preview position'}
        aria-valuetext={total ? `${position} / ${total}` : position}
        min={0}
        max={duration ?? 0}
        step="any"
        value={Math.min(elapsed, duration ?? 0)}
        disabled={!metadata || !duration || failed}
        onChange={(event) => {
          const element = audio.current
          if (!element) return
          element.currentTime = event.currentTarget.valueAsNumber
          setElapsed(element.currentTime)
        }}
      />
      <span className="chat-voice-position" dir="ltr" aria-hidden="true">
        {position}
        {total && ` / ${total}`}
      </span>
      {failed && (
        <p role="status">{ar ? 'تعذّر تشغيل التسجيل.' : 'Could not play this voice preview.'}</p>
      )}
    </div>
  )
}

export function AttachmentPreview({
  attachment,
  language,
}: {
  attachment: AttachmentFile
  language: Language
}) {
  const { file, media } = attachment
  const [preview, setPreview] = useState<{ file: File; source: string }>()
  useEffect(() => {
    let source: string | undefined
    const frame = requestAnimationFrame(() => {
      source = URL.createObjectURL(file)
      setPreview({ file, source })
    })
    return () => {
      cancelAnimationFrame(frame)
      if (source) URL.revokeObjectURL(source)
    }
  }, [file])

  if (preview?.file !== file) return null
  return media === 'voice' ? (
    <VoicePreview
      key={preview.source}
      source={preview.source}
      recordedDuration={attachment.durationSeconds}
      language={language}
    />
  ) : (
    <ChatAttachment kind={media} filename={file.name} source={preview.source} language={language} />
  )
}
