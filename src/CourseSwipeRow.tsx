import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent, ReactNode } from 'react'
import './CourseSwipeRow.css'

type CourseSwipeRowProps = {
  children: ReactNode
  expanded: boolean
  onToggle: () => void
  onRight?: () => void
  onLeft?: () => void
  rightLabel: string
  leftLabel: string
  tutorial: boolean
  details: ReactNode
}

type Swipe = { pointerId: number; x: number; y: number; horizontal: boolean }

const dragThreshold = 10
const actionThreshold = 72

export function CourseSwipeRow({
  children,
  expanded,
  onToggle,
  onRight,
  onLeft,
  rightLabel,
  leftLabel,
  tutorial,
  details,
}: CourseSwipeRowProps) {
  const detailsId = useId()
  const swipe = useRef<Swipe | null>(null)
  const suppressClick = useRef(false)
  const [offset, setOffset] = useState<number | null>(null)
  const [tutorialFinished, setTutorialFinished] = useState(false)
  const showTutorial = tutorial && !expanded && !tutorialFinished

  useEffect(() => {
    if (!showTutorial) return
    const listeners = new AbortController()
    const options = { capture: true, passive: true, signal: listeners.signal }
    const finish = () => setTutorialFinished(true)
    for (const event of ['pointerdown', 'keydown', 'click', 'scroll', 'wheel']) {
      window.addEventListener(event, finish, options)
    }
    return () => listeners.abort()
  }, [showTutorial])

  function startSwipe(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    suppressClick.current = false
    swipe.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      horizontal: false,
    }
  }

  function moveSwipe(event: PointerEvent<HTMLButtonElement>) {
    const gesture = swipe.current
    if (gesture?.pointerId !== event.pointerId) return

    const x = event.clientX - gesture.x
    const y = event.clientY - gesture.y
    if (!gesture.horizontal) {
      if (Math.max(Math.abs(x), Math.abs(y)) < dragThreshold) return
      // Suppress the click after a drag even when its direction has no action.
      suppressClick.current = true
      if (Math.abs(y) >= Math.abs(x)) {
        swipe.current = null
        return
      }
      if (Math.abs(x) < Math.abs(y) * 1.2) return
      gesture.horizontal = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }

    setOffset((x > 0 ? onRight : onLeft) ? x : 0)
  }

  function finishSwipe(event: PointerEvent<HTMLButtonElement>, commit = false) {
    const gesture = swipe.current
    if (gesture?.pointerId !== event.pointerId) return
    swipe.current = null
    setOffset(null)

    if (!commit || !gesture.horizontal) return
    const x = event.clientX - gesture.x
    if (x >= actionThreshold) onRight?.()
    if (x <= -actionThreshold) onLeft?.()
  }

  return (
    <div className="course-swipe-row">
      <div className="course-swipe-track" data-demo={showTutorial || undefined}>
        {(onRight || showTutorial) && (
          <div className="course-swipe-label course-swipe-label-right" aria-hidden="true">
            {rightLabel}
          </div>
        )}
        {(onLeft || showTutorial) && (
          <div className="course-swipe-label course-swipe-label-left" aria-hidden="true">
            {leftLabel}
          </div>
        )}
        <button
          type="button"
          className="course-swipe-header"
          aria-expanded={expanded}
          aria-controls={detailsId}
          data-dragging={offset !== null || undefined}
          style={{ '--course-swipe-offset': `${offset ?? 0}px` } as CSSProperties}
          onPointerDown={startSwipe}
          onPointerMove={moveSwipe}
          onPointerUp={(event) => finishSwipe(event, true)}
          onPointerCancel={finishSwipe}
          onLostPointerCapture={(event) => {
            // Touch can transfer implicit capture from a child to this button.
            if (event.target === event.currentTarget) finishSwipe(event)
          }}
          onPointerLeave={(event) => {
            if (!swipe.current?.horizontal && event.pointerType === 'mouse') finishSwipe(event)
          }}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setTutorialFinished(true)
          }}
          onClick={(event) => {
            if (event.detail !== 0 && suppressClick.current) {
              suppressClick.current = false
              return
            }
            onToggle()
          }}
        >
          {children}
        </button>
      </div>
      <div className="course-swipe-details" id={detailsId} hidden={!expanded}>
        {expanded && details}
      </div>
    </div>
  )
}
