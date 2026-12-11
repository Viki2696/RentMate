import { describe, expect, it } from 'vitest'
import { friendlyError } from './errors'

describe('friendlyError', () => {
  it('explains overlapping tenancies', () => {
    expect(friendlyError({ code: '23P01', message: 'conflicting key value violates exclusion constraint "occupancies_no_tenant_overlap"' })).toMatch(/already has a tenancy/)
  })
  it('passes through capacity messages from the database', () => {
    expect(friendlyError({ code: 'P0001', message: 'This unit is full (capacity 2)' })).toBe('This unit is full (capacity 2)')
  })
  it('hides raw permission errors', () => {
    expect(friendlyError({ code: '42501', message: 'permission denied for table profiles' })).toBe('You do not have permission to do that.')
  })
  it('explains failed invite signups', () => {
    expect(friendlyError({ message: 'Database error saving new user' })).toMatch(/invitation/)
  })
})
