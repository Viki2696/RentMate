import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import { extensionFor, preparePhoto } from '../lib/images'
import type {
  PaymentMethod, RepairExpense, Ticket, TicketAttachment, TicketCategory, TicketEvent, TicketPriority, TicketStatus,
} from '../lib/types'

// Tickets are read through RLS (landlord: own properties; tenant: own tickets).
// Every change goes through a database function that also writes the history.

export const BUCKET = 'ticket-photos'
export type TicketRow = Ticket & {
  unit: { label: string; property: { name: string } }
  tenant: { id: string; full_name: string } | null
}

const ticketSelect = '*, unit:units(label, property:properties(name)), tenant:tenants(id, full_name)'

export async function listTickets(opts: { statuses?: TicketStatus[]; propertyId?: string; tenantId?: string } = {}): Promise<TicketRow[]> {
  let q = supabase.from('maintenance_tickets').select(ticketSelect).order('created_at', { ascending: false }).limit(200)
  if (opts.statuses?.length) q = q.in('status', opts.statuses)
  if (opts.propertyId) q = q.eq('property_id', opts.propertyId)
  if (opts.tenantId) q = q.eq('tenant_id', opts.tenantId)
  return unwrap(await q) as unknown as TicketRow[]
}

export type PhotoWithUrl = TicketAttachment & { url: string | null }

export async function getTicket(id: string) {
  const [ticket, events, attachments] = await Promise.all([
    supabase.from('maintenance_tickets').select(ticketSelect).eq('id', id).single(),
    supabase.from('ticket_events').select('*').eq('ticket_id', id).order('created_at'),
    supabase.from('ticket_attachments').select('*').eq('ticket_id', id).order('created_at'),
  ])
  const files = unwrap(attachments) as TicketAttachment[]
  let photos: PhotoWithUrl[] = files.map((f) => ({ ...f, url: null }))
  if (files.length) {
    // Private bucket: short-lived signed links, checked against the same access rules.
    const { data } = await supabase.storage.from(BUCKET).createSignedUrls(files.map((f) => f.storage_path), 3600)
    photos = files.map((f) => ({ ...f, url: data?.find((d) => d.path === f.storage_path)?.signedUrl ?? null }))
  }
  return { ticket: unwrap(ticket) as unknown as TicketRow, events: unwrap(events) as TicketEvent[], photos }
}

export async function createMyTicket(input: { category: TicketCategory; title: string; description: string }): Promise<string> {
  return unwrap(await supabase.rpc('create_my_ticket', { p_category: input.category, p_title: input.title, p_description: input.description })) as string
}

export async function createUnitTicket(input: {
  unitId: string; category: TicketCategory; title: string; description: string; priority: TicketPriority; tenantId: string | null
}): Promise<string> {
  return unwrap(
    await supabase.rpc('create_unit_ticket', {
      p_unit_id: input.unitId, p_category: input.category, p_title: input.title, p_description: input.description,
      p_priority: input.priority, p_tenant_id: input.tenantId,
    }),
  ) as string
}

export async function updateTicket(id: string, change: { status?: TicketStatus; priority?: TicketPriority; assignee?: string; resolutionNote?: string }) {
  unwrap(
    await supabase.rpc('update_ticket', {
      p_ticket_id: id, p_status: change.status ?? null, p_priority: change.priority ?? null,
      p_assignee: change.assignee ?? null, p_resolution_note: change.resolutionNote ?? null,
    }),
  )
}

export async function cancelMyTicket(id: string, reason: string) {
  unwrap(await supabase.rpc('cancel_my_ticket', { p_ticket_id: id, p_reason: reason }))
}

export async function addComment(id: string, message: string) {
  unwrap(await supabase.rpc('add_ticket_comment', { p_ticket_id: id, p_message: message }))
}

/** Shrinks, uploads to the ticket's private folder, then registers each photo. */
export async function uploadPhotos(ticketId: string, files: File[]) {
  for (const file of files) {
    const blob = await preparePhoto(file)
    const type = blob.type || file.type
    const path = `${ticketId}/${crypto.randomUUID()}.${extensionFor(type)}`
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: false })
    if (error) throw error
    unwrap(await supabase.rpc('add_ticket_attachment', { p_ticket_id: ticketId, p_storage_path: path }))
  }
}

// ---------------------------------------------------------------- expenses (landlord)
export type ExpenseRow = RepairExpense & { property: { name: string }; unit: { label: string } | null; ticket: { ticket_number: number; title: string } | null }

export async function listExpenses(opts: { ticketId?: string; from?: string; to?: string } = {}): Promise<ExpenseRow[]> {
  let q = supabase.from('repair_expenses')
    .select('*, property:properties(name), unit:units(label), ticket:maintenance_tickets(ticket_number, title)')
    .order('expense_date', { ascending: false }).limit(200)
  if (opts.ticketId) q = q.eq('ticket_id', opts.ticketId)
  if (opts.from) q = q.gte('expense_date', opts.from)
  if (opts.to) q = q.lt('expense_date', opts.to)
  return unwrap(await q) as unknown as ExpenseRow[]
}

export async function recordExpense(input: {
  propertyId: string | null; unitId: string | null; ticketId: string | null; date: string; amount: string
  description: string; vendor: string; method: PaymentMethod; reference: string
}) {
  return unwrap(
    await supabase.rpc('record_repair_expense', {
      p_property_id: input.propertyId, p_unit_id: input.unitId, p_ticket_id: input.ticketId, p_expense_date: input.date,
      p_amount: input.amount, p_description: input.description, p_vendor: input.vendor, p_method: input.method, p_reference: input.reference,
    }),
  ) as string
}

export async function voidExpense(id: string, reason: string) {
  unwrap(await supabase.rpc('void_repair_expense', { p_expense_id: id, p_reason: reason }))
}

export interface AttentionSummary { open_tickets: number; urgent_tickets: number; upcoming_move_outs: number; unsettled_move_outs: number }
export async function getAttentionSummary(): Promise<AttentionSummary> {
  const rows = unwrap(await supabase.rpc('landlord_attention_summary')) as AttentionSummary[]
  return rows[0]
}

export function ticketNo(n: number): string {
  return `T-${String(n).padStart(4, '0')}`
}
