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

describe('deposit line labels', () => {
  it('names settlement lines plainly', async () => {
    const { depositLineLabel, depositLineIsOut } = await import('./money')
    expect(depositLineLabel({ type: 'received', category: null, from_charge_id: null })).toBe('Received')
    expect(depositLineLabel({ type: 'deduction', category: 'applied_to_dues', from_charge_id: null })).toBe('Deduction · Unpaid bills')
    expect(depositLineLabel({ type: 'deduction', category: 'missing_item', from_charge_id: null })).toBe('Deduction · Missing item')
    expect(depositLineLabel({ type: 'additional', category: null, from_charge_id: 'x' })).toBe('Rent paid for days after move-out')
    expect(depositLineIsOut('refund')).toBe(true)
    expect(depositLineIsOut('additional')).toBe(false)
  })
})

describe('whatsapp numbers', () => {
  it('adds the India code to 10-digit mobiles', async () => {
    const { whatsappNumber } = await import('../services/reports')
    expect(whatsappNumber('98765 43210')).toBe('919876543210')
    expect(whatsappNumber('+91 98765-43210')).toBe('919876543210')
    expect(whatsappNumber('098765 43210')).toBe('919876543210')
    expect(whatsappNumber('12345')).toBeNull()
  })
})
