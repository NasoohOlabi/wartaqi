import { expect, type Locator } from '@playwright/test'

export async function expectIconOnlyAction(button: Locator, name: string, icon: string) {
  await expect(button).toHaveAccessibleName(name)
  await expect(button).toHaveAttribute('title', name)
  await expect(button).toHaveText('')
  await expect(button.locator(`svg.lucide-${icon}`)).toBeVisible()
  // A cached view can be replaced by the authorized response between assertions.
  await expect
    .poll(
      async () => {
        const box = await button.boundingBox()
        return box ? Math.min(box.width, box.height) : 0
      },
      { message: `${name} must have a target of at least 44 by 44 pixels` },
    )
    .toBeGreaterThanOrEqual(44)
}

export function recordActions(record: Locator) {
  return record.getByRole('button', { name: /^(Actions for |إجراءات )/ })
}

export async function clickRecordAction(record: Locator, name: string) {
  const action = record.getByRole('button', { name, exact: true })
  const trigger = recordActions(record)
  await expect(action.or(trigger).first()).toBeVisible()
  if (!(await action.isVisible())) await trigger.click()
  await action.click()
}
