import { describe, expect, it } from 'vitest'
import { aadhaarLast4 } from '../services/documents'

describe('aadhaarLast4', () => {
  it('keeps only the last 4 digits of a full number', () => {
    expect(aadhaarLast4('1234 5678 9012')).toBe('9012')
    expect(aadhaarLast4('123456789012')).toBe('9012')
  })
  it('accepts just the last 4 digits', () => expect(aadhaarLast4('9012')).toBe('9012'))
  it('rejects anything else', () => {
    expect(aadhaarLast4('12345')).toBeNull()
    expect(aadhaarLast4('abcd')).toBeNull()
  })
})
