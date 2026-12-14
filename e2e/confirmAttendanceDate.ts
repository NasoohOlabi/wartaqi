import { expect, type Page } from '@playwright/test'

export async function confirmAttendanceDate(page: Page, date: string) {
  const prompt = page.getByRole('alertdialog', { name: 'Confirm attendance date' })
  await expect(prompt.locator('time')).toHaveAttribute('datetime', date)
  await prompt.getByRole('button', { name: 'Continue for this date' }).click()
  await expect(prompt).not.toBeVisible()
}
