export function attendanceRate(present: number, recorded: number) {
  return recorded ? `${((present / recorded) * 100).toFixed(1)}%` : '—'
}
