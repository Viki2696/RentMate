import { describe, expect, it } from 'vitest'
import { moneyString, phoneRule } from './validation'

describe('moneyString', () => {
  it.each(['0', '4500', '4500.5', '4500.50'])('accepts %s', (v) => expect(moneyString.safeParse(v).success).toBe(true))
  it.each(['-1', '4500.555', 'abc', '', '1e5'])('rejects %s', (v) => expect(moneyString.safeParse(v).success).toBe(false))
})

describe('phoneRule', () => {
  it('accepts Indian mobile formats', () => {
    expect(phoneRule.safeParse('+91 98765 43210').success).toBe(true)
    expect(phoneRule.safeParse('9876543210').success).toBe(true)
  })
  it('rejects letters', () => expect(phoneRule.safeParse('call me').success).toBe(false))
})
