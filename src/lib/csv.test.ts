import { describe, expect, it } from 'vitest'
import { csvMoney, toCsv } from './csv'

describe('toCsv', () => {
  it('escapes commas, quotes and new lines', () => {
    const csv = toCsv([{ a: 'Room 1, Green Villa', b: 'He said "hi"\nbye' }], [
      { header: 'Unit', value: (r) => r.a },
      { header: 'Note', value: (r) => r.b },
    ])
    expect(csv).toBe('Unit,Note\r\n"Room 1, Green Villa","He said ""hi""\nbye"')
  })
  it('neutralises spreadsheet formulas but keeps negative numbers', () => {
    const csv = toCsv([{ x: '=HYPERLINK("http://evil")' }, { x: '-500.00' }, { x: '@SUM(A1)' }], [{ header: 'X', value: (r) => r.x }])
    expect(csv.split('\r\n')).toEqual(['X', `"'=HYPERLINK(""http://evil"")"`, '-500.00', "'@SUM(A1)"])
  })
  it('formats money as plain numbers', () => {
    expect(csvMoney('1234.5')).toBe('1234.50')
    expect(csvMoney(null)).toBe('')
  })
})
