import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { RecordStatus, Unit, UnitType } from '../lib/types'

export interface UnitInput {
  label: string
  floor: string
  unit_type: UnitType
  max_occupants: number
  default_rent: string | null
  notes: string
}

export type UnitWithCounts = Unit & { active_occupants: number }

export async function listUnits(propertyId?: string): Promise<UnitWithCounts[]> {
  let q = supabase.from('units').select('*, occupancies(id, status)').order('label')
  if (propertyId) q = q.eq('property_id', propertyId)
  const rows = unwrap(await q) as (Unit & { occupancies: { status: string }[] })[]
  return rows.map(({ occupancies, ...u }) => ({
    ...u,
    active_occupants: occupancies.filter((o) => o.status === 'active').length,
  }))
}

export async function getUnit(id: string) {
  return unwrap(
    await supabase.from('units').select('*, property:properties(id, name, address, status)').eq('id', id).single(),
  ) as Unit & { property: { id: string; name: string; address: string; status: RecordStatus } }
}

export async function createUnit(propertyId: string, input: UnitInput): Promise<Unit> {
  return unwrap(await supabase.from('units').insert({ ...input, property_id: propertyId }).select().single())
}

export async function updateUnit(id: string, input: Partial<UnitInput> & { status?: RecordStatus }) {
  return unwrap(await supabase.from('units').update(input).eq('id', id).select().single())
}
