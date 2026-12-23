import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { Occupancy, OccupancyWithTenant, OccupancyWithUnit } from '../lib/types'
import { OCCUPANCY_COLS, withNote, withNotes } from './columns'

export interface AssignInput {
  unit_id: string
  tenant_id: string
  move_in_date: string
  expected_move_out_date: string | null
  agreed_rent: string
  rent_due_day: number
  deposit_agreed: string
  agreement_reference: string
  notes: string
}

export async function listUnitOccupancies(unitId: string): Promise<OccupancyWithTenant[]> {
  return withNotes('occupancies', unwrap(
    await supabase
      .from('occupancies')
      .select(`${OCCUPANCY_COLS}, tenant:tenants(id, full_name, phone)`)
      .eq('unit_id', unitId)
      .order('move_in_date', { ascending: false }),
  ) as unknown as Omit<OccupancyWithTenant, 'notes'>[])
}

export async function listTenantOccupancies(tenantId?: string): Promise<OccupancyWithUnit[]> {
  let q = supabase
    .from('occupancies')
    .select(`${OCCUPANCY_COLS}, unit:units(id, label, property_id, unit_rent, rent_due_day, property:properties(id, name, address))`)
    .order('move_in_date', { ascending: false })
  if (tenantId) q = q.eq('tenant_id', tenantId)
  return withNotes('occupancies', unwrap(await q) as unknown as Omit<OccupancyWithUnit, 'notes'>[])
}

/** Capacity, overlap and ownership are enforced by the database; this just submits. */
export async function assignTenant(input: AssignInput): Promise<Occupancy> {
  return withNote('occupancies', unwrap(await supabase.from('occupancies').insert(input).select(OCCUPANCY_COLS).single()) as Omit<Occupancy, 'notes'>)
}

export async function moveOut(occupancyId: string, moveOutDate: string, notes?: string): Promise<Occupancy> {
  const patch: Record<string, unknown> = { status: 'vacated', move_out_date: moveOutDate }
  if (notes !== undefined) patch.notes = notes
  return unwrap(await supabase.from('occupancies').update(patch).eq('id', occupancyId).select(OCCUPANCY_COLS).single())
}

export async function updateOccupancy(
  occupancyId: string,
  patch: Partial<Pick<Occupancy, 'expected_move_out_date' | 'agreed_rent' | 'rent_due_day' | 'deposit_agreed' | 'agreement_reference' | 'notes'>>,
) {
  return unwrap(await supabase.from('occupancies').update(patch).eq('id', occupancyId).select(OCCUPANCY_COLS).single())
}
