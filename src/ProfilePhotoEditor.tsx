import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  constrainPhotoCrop,
  maximumPhotoZoom,
  maximumProfilePhotoLength,
  maximumProfilePhotoSide,
  minimumPhotoZoom,
  photoCropSide,
} from './profilePhotoCrop'
import './profilePhotoEditor.css'

const movement = new Map([
  ['ArrowLeft', [-1, 0]],
  ['ArrowRight', [1, 0]],
  ['ArrowUp', [0, -1]],
  ['ArrowDown', [0, 1]],
])

export function ProfilePhotoEditor({
  photo,
  trigger,
  ar,
  title,
  onCancel,
  onApply,
}: {
  photo: ImageBitmap
  trigger: HTMLElement
  ar: boolean
  title: string
  onCancel: () => void
  onApply: (image: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const titleId = useId()
  const hintId = useId()
  const [crop, setCrop] = useState({
    zoom: minimumPhotoZoom,
    x: photo.width / 2,
    y: photo.height / 2,
  })
  const [error, setError] = useState(false)
  const outputSide = Math.min(maximumProfilePhotoSide, photo.width, photo.height)

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    preview.current?.focus({ preventScroll: true })
    return () => element?.close()
  }, [])

  useLayoutEffect(() => {
    const context = preview.current?.getContext('2d')
    if (!context) return
    const side = photoCropSide(photo, crop.zoom)
    // The matte also becomes the background of transparent uploads in the JPEG.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, outputSide, outputSide)
    context.imageSmoothingQuality = 'high'
    context.drawImage(
      photo,
      crop.x - side / 2,
      crop.y - side / 2,
      side,
      side,
      0,
      0,
      outputSide,
      outputSide,
    )
  }, [crop, outputSide, photo])

  function move(x: number, y: number) {
    setCrop((current) => {
      const side = photoCropSide(photo, current.zoom)
      return constrainPhotoCrop(photo, {
        ...current,
        x: current.x - x * side,
        y: current.y - y * side,
      })
    })
  }

  function close() {
    dialog.current?.close()
    trigger.focus({ preventScroll: true })
  }

  function cancel() {
    close()
    onCancel()
  }

  function apply() {
    let image: string | undefined
    try {
      const canvas = preview.current
      if (canvas?.getContext('2d')) image = canvas.toDataURL('image/jpeg', 0.8)
    } catch {
      setError(true)
      return
    }
    if (!image?.startsWith('data:image/jpeg;base64,') || image.length > maximumProfilePhotoLength) {
      setError(true)
      return
    }
    close()
    onApply(image)
  }

  return (
    <dialog
      ref={dialog}
      className="profile-photo-editor panel"
      dir={ar ? 'rtl' : 'ltr'}
      aria-labelledby={titleId}
      aria-describedby={hintId}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }}
    >
      <h2 id={titleId} className="text-xl font-semibold">
        {title}
      </h2>
      <div className="profile-photo-editor-body">
        <canvas
          className="profile-photo-preview"
          ref={preview}
          width={outputSide}
          height={outputSide}
          role="img"
          aria-label={ar ? 'معاينة الصورة' : 'Photo preview'}
          aria-describedby={hintId}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          tabIndex={0}
          onKeyDown={(event) => {
            const offset = movement.get(event.key)
            if (!offset) return
            event.preventDefault()
            move(offset[0] / 32, offset[1] / 32)
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || drag.current) return
            event.currentTarget.focus({ preventScroll: true })
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
          }}
          onPointerMove={(event) => {
            const last = drag.current
            if (!last || last.pointerId !== event.pointerId) return
            const size = event.currentTarget.getBoundingClientRect().width
            move((event.clientX - last.x) / size, (event.clientY - last.y) / size)
            drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
          }}
          onLostPointerCapture={(event) => {
            if (drag.current?.pointerId === event.pointerId) drag.current = null
          }}
        />
        <div className="profile-photo-editor-controls">
          <p id={hintId} className="muted">
            {ar
              ? 'اسحب الصورة أو استخدم مفاتيح الأسهم لتحريكها. كبّرها لزيادة مساحة الحركة.'
              : 'Drag the photo or use the arrow keys to move it. Zoom in to move it further.'}
          </p>
          <label className="profile-photo-zoom">
            {ar ? 'التكبير' : 'Zoom'}
            <input
              type="range"
              min={minimumPhotoZoom}
              max={maximumPhotoZoom}
              step={5}
              value={crop.zoom}
              aria-valuetext={new Intl.NumberFormat(ar ? 'ar' : 'en', {
                style: 'percent',
              }).format(crop.zoom / 100)}
              onChange={(event) => {
                const zoom = event.currentTarget.valueAsNumber
                setCrop((current) => constrainPhotoCrop(photo, { ...current, zoom }))
              }}
            />
          </label>
          {error && (
            <p role="alert">
              {ar
                ? 'تعذر تطبيق التعديل. ألغِ التعديل واختر صورة جديدة أو التقطها.'
                : 'Could not apply the crop. Cancel and choose or take a new photo.'}
            </p>
          )}
          <div className="profile-photo-editor-actions">
            <button type="button" className="secondary" onClick={cancel}>
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="button" className="primary" onClick={apply}>
              {ar ? 'تطبيق' : 'Apply'}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  )
}
