import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { Occupancy, OccupancyWithTenant, OccupancyWithUnit } from '../lib/types'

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
  return unwrap(
    await supabase
      .from('occupancies')
      .select('*, tenant:tenants(id, full_name, phone)')
      .eq('unit_id', unitId)
      .order('move_in_date', { ascending: false }),
  )
}

export async function listTenantOccupancies(tenantId?: string): Promise<OccupancyWithUnit[]> {
  let q = supabase
    .from('occupancies')
    .select('*, unit:units(id, label, property_id, property:properties(id, name, address))')
    .order('move_in_date', { ascending: false })
  if (tenantId) q = q.eq('tenant_id', tenantId)
  return unwrap(await q)
}

/** Capacity, overlap and ownership are enforced by the database; this just submits. */
export async function assignTenant(input: AssignInput): Promise<Occupancy> {
  return unwrap(await supabase.from('occupancies').insert(input).select().single())
}

export async function moveOut(occupancyId: string, moveOutDate: string, notes?: string): Promise<Occupancy> {
  const patch: Record<string, unknown> = { status: 'vacated', move_out_date: moveOutDate }
  if (notes !== undefined) patch.notes = notes
  return unwrap(await supabase.from('occupancies').update(patch).eq('id', occupancyId).select().single())
}

export async function updateOccupancy(
  occupancyId: string,
  patch: Partial<Pick<Occupancy, 'expected_move_out_date' | 'agreed_rent' | 'rent_due_day' | 'deposit_agreed' | 'agreement_reference' | 'notes'>>,
) {
  return unwrap(await supabase.from('occupancies').update(patch).eq('id', occupancyId).select().single())
}
