// Money helpers. Amounts are handled in paise (integers) so no floating-point
// rounding errors creep into totals. The database is still the source of truth.
export function toPaise(v: string | number | null | undefined): number {
  if (v === null || v === undefined || v === '') return 0
  const s = typeof v === 'number' ? v.toFixed(2) : v.trim()
  const neg = s.startsWith('-')
  const [i, f = ''] = s.replace('-', '').split('.')
  const paise = Number(i) * 100 + Number((f + '00').slice(0, 2))
  return neg ? -paise : paise
}

export function fromPaise(p: number): string {
  const neg = p < 0
  const a = Math.abs(p)
  return `${neg ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`
}

export function sumMoney(values: (string | number | null | undefined)[]): string {
  return fromPaise(values.reduce<number>((s, v) => s + toPaise(v), 0))
}

export const METHOD_LABEL: Record<string, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  upi: 'UPI',
  cheque: 'Cheque',
  other: 'Other',
}

export const CHARGE_LABEL: Record<string, string> = {
  rent: 'Rent',
  electricity: 'Electricity',
  water: 'Water',
  other: 'Other',
}

/** "2026-07-01" -> "Jul 2026" */
export function formatPeriod(period: string): string {
  const [y, m] = period.split('-').map(Number)
  return new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)))
}

export function monthStart(dateISO: string): string {
  return `${dateISO.slice(0, 7)}-01`
}

export function addMonths(period: string, n: number): string {
  const [y, m] = period.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return d.toISOString().slice(0, 10)
}

export function receiptNo(n: number): string {
  return `RM-${String(n).padStart(6, '0')}`
}
