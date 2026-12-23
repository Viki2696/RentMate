import { supabase } from '../lib/supabase'

// Tenants can read their own room and tenancy rows, but never the landlord's private notes, so
// the database does not let anyone read the `notes` columns directly. Screens ask for these
// columns, and landlords get their notes through landlord_notes().
export const PROPERTY_COLS = 'id, owner_id, name, address, timezone, currency, status, created_at, updated_at'
export const UNIT_COLS = 'id, owner_id, property_id, label, floor, unit_type, max_occupants, default_rent, unit_rent, rent_due_day, status, created_at, updated_at'
export const TENANT_COLS =
  'id, owner_id, auth_user_id, full_name, phone, email, emergency_contact_name, emergency_contact_phone, status, created_at, updated_at, login_status, login_reviewed_at'
export const OCCUPANCY_COLS =
  'id, owner_id, unit_id, tenant_id, move_in_date, expected_move_out_date, move_out_date, status, agreed_rent, rent_due_day, deposit_agreed, agreement_reference, created_at, updated_at'

type NotesKind = 'properties' | 'units' | 'tenants' | 'occupancies'

/** Adds the landlord's notes to rows (empty for tenants, who never receive them). */
export async function withNotes<T extends { id: string }>(kind: NotesKind, rows: T[]): Promise<(T & { notes: string })[]> {
  if (rows.length === 0) return []
  const { data } = await supabase.rpc('landlord_notes', { p_kind: kind, p_ids: rows.map((r) => r.id) })
  const notes = new Map(((data ?? []) as { id: string; notes: string }[]).map((n) => [n.id, n.notes]))
  return rows.map((r) => ({ ...r, notes: notes.get(r.id) ?? '' }))
}

export async function withNote<T extends { id: string }>(kind: NotesKind, row: T): Promise<T & { notes: string }> {
  return (await withNotes(kind, [row]))[0]
}
