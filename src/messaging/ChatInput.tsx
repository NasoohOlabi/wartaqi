import { SendHorizontal } from 'lucide-react'
import { useLayoutEffect, useRef, type ComponentProps, type RefObject } from 'react'
import './chat.css'

type Props = Omit<ComponentProps<'textarea'>, 'ref' | 'rows' | 'onChange'> & {
  label: string
  sendLabel: string
  sendDisabled: boolean
  value: string
  onChange: (value: string) => void
  inputRef?: RefObject<HTMLTextAreaElement | null>
  beforeInput?: React.ReactNode
  afterInput?: React.ReactNode
  status?: string
}

export function ChatInput({
  label,
  sendLabel,
  sendDisabled,
  value,
  onChange,
  inputRef,
  beforeInput,
  afterInput,
  status,
  ...field
}: Props) {
  const localInput = useRef<HTMLTextAreaElement>(null)
  const ref = inputRef ?? localInput

  useLayoutEffect(() => {
    const input = ref.current
    if (!input || CSS.supports('field-sizing', 'content')) return
    const fit = () => {
      input.style.height = '0px'
      input.style.height = `${input.scrollHeight}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [ref, value])

  return (
    <div className="chat-input">
      {status && (
        <div className="chat-input-status" role="status">
          {status}
        </div>
      )}
      <div className="chat-input-row">
        {beforeInput}
        <textarea
          {...field}
          ref={ref}
          aria-label={label}
          rows={1}
          dir={value.trim() ? 'auto' : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="off"
        />
        {afterInput}
        <button
          type="submit"
          className="chat-send"
          aria-label={sendLabel}
          title={sendLabel}
          disabled={sendDisabled}
        >
          <SendHorizontal size={21} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
