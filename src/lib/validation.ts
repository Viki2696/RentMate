import { z } from 'zod'

export const passwordRule = z.string().min(8, 'Use at least 8 characters')
export const phoneRule = z.string().trim().regex(/^[+0-9 -]{6,20}$/, 'Enter a valid phone number')
/** Money as a decimal string (no floats): up to 10 digits and 2 decimals. */
export const moneyString = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'Enter an amount like 4500 or 4500.50')
