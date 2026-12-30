import type { z } from 'zod'
import type { neonAdminBoardSchema } from '../shared/neon'

type Account = z.infer<typeof neonAdminBoardSchema>['accounts'][number]
type Status = 'active' | 'inactive' | 'expired'

export function accountStatus(account: Account, now: number): Status {
  if (!account.active) return 'inactive'
  return account.expiresAt && Date.parse(account.expiresAt) <= now ? 'expired' : 'active'
}

export function accountStatusLabels(ar: boolean): Record<Status, string> {
  return {
    active: ar ? 'نشط' : 'Active',
    inactive: ar ? 'غير نشط' : 'Inactive',
    expired: ar ? 'منتهي الصلاحية' : 'Expired',
  }
}
