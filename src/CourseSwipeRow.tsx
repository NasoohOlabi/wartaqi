import { BookOpen, UserPlus, UserRoundCog } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent, ReactNode } from 'react'
import './CourseSwipeRow.css'

type CourseSwipeRowProps = {
  children: ReactNode
  expanded: boolean
  onToggle: () => void
  revealed: boolean
  onRevealChange: (open: boolean) => void
  actions: { label: string; onClick?: () => void }[]
  tutorial: boolean
  details: ReactNode
}

type Swipe = { pointerId: number; x: number; y: number; horizontal: boolean }

const dragThreshold = 10
const revealThreshold = 48
const actionIcons = [UserPlus, BookOpen, UserRoundCog]

export function CourseSwipeRow({
  children,
  expanded,
  onToggle,
  revealed,
  onRevealChange,
  actions,
  tutorial,
  details,
}: CourseSwipeRowProps) {
  const detailsId = useId()
  const track = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLButtonElement>(null)
  const actionGroup = useRef<HTMLDivElement>(null)
  const swipe = useRef<Swipe | null>(null)
  const suppressClick = useRef(false)
  const [offset, setOffset] = useState<number | null>(null)
  const [tutorialFinished, setTutorialFinished] = useState(false)
  const showTutorial = tutorial && !expanded && !revealed && !tutorialFinished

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

  useEffect(() => {
    if (!revealed) return

    function dismissOutside(event: globalThis.PointerEvent) {
      if (event.target instanceof Node && !track.current?.contains(event.target)) {
        onRevealChange(false)
      }
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (actionGroup.current?.contains(document.activeElement)) header.current?.focus()
      onRevealChange(false)
    }

    document.addEventListener('pointerdown', dismissOutside, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [revealed, onRevealChange])

  function startSwipe(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return
    suppressClick.current = false
    swipe.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      horizontal: false,
    }
  }

  function moveSwipe(event: PointerEvent<HTMLDivElement>) {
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

    setOffset(x)
  }

  function finishSwipe(event: PointerEvent<HTMLDivElement>, commit = false) {
    const gesture = swipe.current
    if (gesture?.pointerId !== event.pointerId) return
    swipe.current = null
    setOffset(null)

    if (!commit || !gesture.horizontal) return
    const x = event.clientX - gesture.x
    if (!revealed && x <= -revealThreshold) onRevealChange(true)
    if (revealed && x >= revealThreshold) onRevealChange(false)
  }

  return (
    <div className="course-swipe-row">
      <div
        ref={track}
        className="course-swipe-track"
        data-demo={showTutorial || undefined}
        data-revealed={revealed || undefined}
        data-dragging={offset !== null || undefined}
        style={{ '--course-swipe-drag': `${offset ?? 0}px` } as CSSProperties}
        onPointerDown={startSwipe}
        onPointerMove={moveSwipe}
        onPointerUp={(event) => finishSwipe(event, true)}
        onPointerCancel={finishSwipe}
        onLostPointerCapture={(event) => {
          // Ignore capture transferred from the touched control to the track.
          if (event.target === event.currentTarget) finishSwipe(event)
        }}
        onPointerLeave={(event) => {
          if (!swipe.current?.horizontal && event.pointerType === 'mouse') finishSwipe(event)
        }}
        onClickCapture={(event) => {
          if (event.detail === 0 || !suppressClick.current) return
          suppressClick.current = false
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        <button
          ref={header}
          type="button"
          className="course-swipe-header"
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-keyshortcuts="ArrowLeft ArrowRight"
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' && !revealed) {
              event.preventDefault()
              onRevealChange(true)
            }
            if (event.key === 'ArrowRight' && revealed) {
              event.preventDefault()
              onRevealChange(false)
            }
          }}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setTutorialFinished(true)
          }}
          onClick={onToggle}
        >
          {children}
        </button>
        <div ref={actionGroup} className="course-swipe-actions" inert={!revealed}>
          {actionIcons.map((Icon, index) => {
            const action = actions[index]
            if (!action) return null
            return (
              <button
                key={index}
                type="button"
                aria-label={action.label}
                title={action.label}
                disabled={!action.onClick}
                onClick={action.onClick}
              >
                <span className="course-swipe-action-icon">
                  <Icon size={20} aria-hidden="true" />
                </span>
                <span>{action.label}</span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="course-swipe-details" id={detailsId} hidden={!expanded}>
        {expanded && details}
      </div>
    </div>
  )
}
