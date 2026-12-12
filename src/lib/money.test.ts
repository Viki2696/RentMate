import { describe, expect, it } from 'vitest'
import { addMonths, formatPeriod, fromPaise, receiptNo, sumMoney, toPaise } from './money'

describe('money helpers', () => {
  it('adds amounts exactly (no float drift)', () => {
    expect(sumMoney(['0.10', '0.20'])).toBe('0.30')
    expect(sumMoney(['3866.67', '140.00', '3500'])).toBe('7506.67')
  })
  it('round-trips paise', () => {
    expect(toPaise('4500.5')).toBe(450050)
    expect(fromPaise(-12345)).toBe('-123.45')
  })
  it('formats periods and months', () => {
    expect(formatPeriod('2026-07-01')).toBe('Jul 2026')
    expect(addMonths('2026-12-01', 1)).toBe('2027-01-01')
    expect(addMonths('2026-01-01', -1)).toBe('2025-12-01')
  })
  it('formats receipt numbers', () => expect(receiptNo(42)).toBe('RM-000042'))
})
