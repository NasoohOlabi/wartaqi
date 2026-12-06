import { useEffect, useState } from 'react'
import type { Language } from '../useLanguage'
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

export function AttachmentPreview({
  kind,
  file,
  language,
}: {
  kind: AttachmentKind
  file: File
  language: Language
}) {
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

  return preview?.file === file ? (
    <ChatAttachment kind={kind} filename={file.name} source={preview.source} language={language} />
  ) : null
}
