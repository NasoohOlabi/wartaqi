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

export type AttachmentFile = { kind: 'attachment'; media: AttachmentKind; file: File }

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

type Capture = 'idle' | 'requesting' | 'recording' | 'processing'
type CaptureError = 'unavailable' | 'permission' | 'failed' | 'size'

export function useVoiceRecording(
  onRecorded: (attachment: AttachmentFile) => void,
  onError: (error: CaptureError) => void,
) {
  const [capture, setCapture] = useState<Capture>('idle')
  const active = useRef<AbortController | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)

  useEffect(() => () => active.current?.abort(), [])

  function cancel() {
    active.current?.abort()
    active.current = null
    recorder.current = null
    setCapture('idle')
  }

  function stop() {
    if (recorder.current?.state !== 'recording') return
    setCapture('processing')
    recorder.current.stop()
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
    setCapture('requesting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const release = () => stream.getTracks().forEach((track) => track.stop())
      if (signal.aborted) {
        release()
        return
      }

      signal.addEventListener('abort', release, { once: true })
      const recording = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48_000 })
      recorder.current = recording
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
        const file = new File(chunks, `voice-message.${extension}`, { type: mimeType })
        cancel()
        if (file.size) onRecorded({ kind: 'attachment', media: 'voice', file })
        else onError('failed')
      })
      recording.addEventListener('error', () => {
        if (signal.aborted) return
        cancel()
        onError('failed')
      })
      recording.start(1000)
      timer = window.setTimeout(stop, 180_000)
      setCapture('recording')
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
