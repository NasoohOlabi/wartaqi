import { expect, type Locator, type Page } from '@playwright/test'

export async function mockChatViewport(page: Page) {
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), {
      height: innerHeight,
      offsetTop: 0,
      scale: 1,
    })
    Object.defineProperty(window, 'visualViewport', { value: viewport })
    window.addEventListener('test-chat-keyboard', () => {
      viewport.height = innerHeight - 260
      viewport.offsetTop = 16
      viewport.dispatchEvent(new Event('resize'))
    })
    window.addEventListener('test-chat-keyboard-close', () => {
      viewport.height = innerHeight
      viewport.offsetTop = 0
      viewport.dispatchEvent(new Event('resize'))
    })
  })
}

export async function expectComposerAboveKeyboard(page: Page, field: Locator, send: Locator) {
  await field.focus()
  await page.evaluate(() => window.dispatchEvent(new Event('test-chat-keyboard')))
  await expect(page.locator('[data-chat-keyboard]')).toHaveCount(1)
  await expect
    .poll(() =>
      send.evaluate((button) => {
        const viewport = window.visualViewport!
        return button.getBoundingClientRect().bottom <= viewport.offsetTop + viewport.height
      }),
    )
    .toBe(true)
  await expect(field).toBeFocused()
  await page.evaluate(() => window.dispatchEvent(new Event('test-chat-keyboard-close')))
  await expect(page.locator('[data-chat-keyboard]')).toHaveCount(0)
  await expect(field).toBeFocused()
}
