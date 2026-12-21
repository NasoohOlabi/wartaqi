import { useLayoutEffect, type RefObject } from 'react'

export function watchChatViewport(
  element: HTMLElement,
  surface: HTMLElement = element,
  enabled = () => true,
) {
  const viewport = window.visualViewport
  if (!viewport) return

  function clear() {
    element.removeAttribute('data-chat-keyboard')
    surface.style.removeProperty('--chat-viewport-height')
    surface.style.removeProperty('--chat-viewport-top')
  }

  function resize() {
    if (
      !viewport ||
      !enabled() ||
      viewport.scale !== 1 ||
      window.innerHeight - viewport.height <= 100
    ) {
      clear()
      return
    }
    element.setAttribute('data-chat-keyboard', '')
    surface.style.setProperty('--chat-viewport-height', `${viewport.height}px`)
    surface.style.setProperty('--chat-viewport-top', `${viewport.offsetTop}px`)
  }

  resize()
  viewport.addEventListener('resize', resize)
  viewport.addEventListener('scroll', resize)
  window.addEventListener('resize', resize)
  return () => {
    viewport.removeEventListener('resize', resize)
    viewport.removeEventListener('scroll', resize)
    window.removeEventListener('resize', resize)
    clear()
  }
}

export function useChatViewport(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    if (ref.current) return watchChatViewport(ref.current)
  }, [ref])
}
