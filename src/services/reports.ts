import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'

// Figures come from landlord_report(), which runs under row-level security.
export interface Report {
  from: string
  to: string
  collections: {
    total: number; count: number
    by_method: { method: string; amount: number; count: number }[]
    by_month: { month: string; amount: number }[]
    by_tenant: { tenant_id: string; name: string; amount: number; count: number }[]
  }
  billing: { billed: number; outstanding: number; by_type: { type: string; billed: number; outstanding: number }[] }
  outstanding_now: { total: number; overdue: number; tenants: { tenant_id: string; name: string; phone: string; outstanding: number; overdue: number; days_overdue: number }[] }
  utilities: { type: string; unit: string; consumption: number; readings: number; billed: number }[]
  occupancy: { units: number; occupied_units: number; places: number; places_filled: number; move_ins: number; move_outs: number }
  expenses: { total: number; count: number; by_property: { property: string; amount: number }[] }
  deposits: { received: number; refunded: number; deducted: number; held_now: number }
  settlements: { count: number; refund_due: number; deductions: number; pending_refunds: number }
  maintenance: { raised: number; resolved: number; open_now: number }
}

export async function getReport(from: string, to: string): Promise<Report> {
  return unwrap(await supabase.rpc('landlord_report', { p_from: from, p_to: to })) as Report
}

export interface ReminderCandidate {
  tenant_id: string; full_name: string; phone: string; unit_label: string | null; property_name: string | null
  amount_due: string; overdue_amount: string; next_due_date: string | null; oldest_due_date: string; last_reminded_at: string | null
}

export async function getReminderCandidates(days = 3): Promise<ReminderCandidate[]> {
  return unwrap(await supabase.rpc('reminder_candidates', { p_days: days })) as ReminderCandidate[]
}

export async function logReminder(tenantId: string, channel: 'whatsapp' | 'sms' | 'copied', amount: string) {
  unwrap(await supabase.rpc('log_reminder', { p_tenant_id: tenantId, p_channel: channel, p_amount_due: amount }))
}

/** Indian mobile numbers to WhatsApp's international form: 9876543210 -> 919876543210. */
export function whatsappNumber(phone: string): string | null {
  const d = phone.replace(/\D/g, '')
  if (d.length === 10) return `91${d}`
  if (d.length === 12 && d.startsWith('91')) return d
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`
  return d.length >= 11 ? d : null
}
