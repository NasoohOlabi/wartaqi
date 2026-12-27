import { expect, test } from 'vitest-runner'
import { neonAdminPasswordResetSchema } from '../shared/neon'

test('reset payload enforces the Better Auth password policy and confirmation', () => {
  const payload = {
    authUserId: 'synthetic-user',
    password: 'synthetic-password',
    passwordConfirmation: 'synthetic-password',
  }
  expect(neonAdminPasswordResetSchema.safeParse(payload).success).toBe(true)
  expect(
    neonAdminPasswordResetSchema.safeParse({ ...payload, passwordConfirmation: 'different' })
      .success,
  ).toBe(false)
  expect(
    neonAdminPasswordResetSchema.safeParse({
      ...payload,
      password: 'short',
      passwordConfirmation: 'short',
    }).success,
  ).toBe(false)
  expect(
    neonAdminPasswordResetSchema.safeParse({
      ...payload,
      password: 'x'.repeat(129),
      passwordConfirmation: 'x'.repeat(129),
    }).success,
  ).toBe(false)
})
