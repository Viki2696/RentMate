import { describe, expect, it } from 'vitest'
import { formatDate, formatMoney, ordinal } from './format'

describe('formatMoney', () => {
  it('formats INR with Indian digit grouping', () => {
    expect(formatMoney('125000')).toBe('₹1,25,000.00')
    expect(formatMoney('4500.5')).toBe('₹4,500.50')
  })
  it('shows a dash for missing values instead of ₹0', () => {
    expect(formatMoney(null)).toBe('—')
    expect(formatMoney('')).toBe('—')
  })
})

describe('formatDate', () => {
  it('does not shift calendar dates across timezones', () => {
    expect(formatDate('2026-01-01')).toBe('1 Jan 2026')
    expect(formatDate('2026-12-31')).toBe('31 Dec 2026')
  })
})

describe('ordinal', () => {
  it.each([[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [21, '21st'], [28, '28th']])('%i -> %s', (n, s) => {
    expect(ordinal(n)).toBe(s)
  })
})
