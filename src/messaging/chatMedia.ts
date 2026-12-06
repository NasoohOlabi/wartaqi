import { useEffect, useRef, useState } from 'react'
import type { AttachmentKind } from './contracts'

export const chatMedia = {
  image: {
    size: 8,
    types: {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
    },
  },
  video: {
    size: 24,
    types: { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' },
  },
  voice: {
    size: 4,
    types: { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' },
  },
}

export type AttachmentFile = { kind: 'attachment'; file: File } & (
  { media: 'voice'; durationSeconds?: number } | { media: Exclude<AttachmentKind, 'voice'> }
)

export function prepareAttachment(media: AttachmentKind, file: File): AttachmentFile | null {
  const { size, types } = chatMedia[media]
  if (!file.size || file.size > size * 1024 * 1024) return null
  const supplied = file.type.split(';')[0]
  const extension = file.name.split('.').at(-1)?.toLowerCase()
  const fallback = supplied === '' || supplied === 'application/octet-stream'
  const type = Object.entries(types).find(
    ([mime, ext]) =>
      supplied === mime ||
      (fallback && (ext === extension || (mime === 'image/jpeg' && extension === 'jpeg'))) ||
      (media === 'voice' && ext === 'm4a' && extension === 'm4a' && supplied === 'video/mp4'),
  )?.[0]
  if (!type) return null
  return {
    kind: 'attachment',
    media,
    file: file.type === type ? file : new File([file], file.name, { type }),
  }
}

type Capture =
  { kind: 'idle' | 'requesting' | 'processing' } | { kind: 'recording'; startedAt: number }
type CaptureError = 'unavailable' | 'permission' | 'failed' | 'size'

export function formatVoiceTime(seconds: number) {
  const whole = Math.floor(seconds)
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`
}

export function useVoiceRecording(
  onRecorded: (attachment: AttachmentFile) => void,
  onError: (error: CaptureError) => void,
) {
  const [capture, setCapture] = useState<Capture>({ kind: 'idle' })
  const active = useRef<AbortController | null>(null)
  const recorder = useRef<{ media: MediaRecorder; stoppedAt: number | null } | null>(null)

  useEffect(() => () => active.current?.abort(), [])

  function cancel() {
    active.current?.abort()
    active.current = null
    recorder.current = null
    setCapture({ kind: 'idle' })
  }

  function stop() {
    const take = recorder.current
    if (take?.media.state !== 'recording') return
    take.stoppedAt = performance.now()
    setCapture({ kind: 'processing' })
    take.media.stop()
  }

  async function start() {
    if (active.current) return
    const format = Object.entries(chatMedia.voice.types).find(
      ([type]) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type),
    )
    if (!format || !navigator.mediaDevices?.getUserMedia) {
      onError('unavailable')
      return
    }

    const [mimeType, extension] = format
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setCapture({ kind: 'requesting' })
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const release = () => stream.getTracks().forEach((track) => track.stop())
      if (signal.aborted) {
        release()
        return
      }

      signal.addEventListener('abort', release, { once: true })
      const recording = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48_000 })
      const take: NonNullable<typeof recorder.current> = { media: recording, stoppedAt: null }
      recorder.current = take
      const chunks: Blob[] = []
      const maximumBytes = chatMedia.voice.size * 1024 * 1024
      let bytes = 0
      let timer: number | undefined
      signal.addEventListener(
        'abort',
        () => {
          window.clearTimeout(timer)
          if (recording.state !== 'inactive') recording.stop()
          chunks.length = 0
        },
        { once: true },
      )
      recording.addEventListener('dataavailable', (event) => {
        if (signal.aborted || !event.data.size) return
        bytes += event.data.size
        if (bytes > maximumBytes) {
          cancel()
          onError('size')
          return
        }
        chunks.push(event.data)
      })
      recording.addEventListener('stop', () => {
        if (signal.aborted) return
        const durationSeconds = ((take.stoppedAt ?? performance.now()) - startedAt) / 1000
        const file = new File(chunks, `voice-message.${extension}`, { type: mimeType })
        cancel()
        if (file.size) onRecorded({ kind: 'attachment', media: 'voice', file, durationSeconds })
        else onError('failed')
      })
      recording.addEventListener('error', () => {
        if (signal.aborted) return
        cancel()
        onError('failed')
      })
      const startedAt = performance.now()
      recording.start(1000)
      timer = window.setTimeout(stop, 180_000)
      setCapture({ kind: 'recording', startedAt })
    } catch (cause) {
      if (signal.aborted) return
      cancel()
      onError(
        cause instanceof DOMException && cause.name === 'NotAllowedError' ? 'permission' : 'failed',
      )
    }
  }

  return { capture, cancel, stop, start }
}
