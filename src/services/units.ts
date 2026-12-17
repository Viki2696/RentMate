import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { RecordStatus, Unit, UnitType } from '../lib/types'
import { UNIT_COLS, withNote, withNotes } from './columns'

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
  let q = supabase.from('units').select(`${UNIT_COLS}, occupancies(id, status)`).order('label')
  if (propertyId) q = q.eq('property_id', propertyId)
  const rows = await withNotes('units', unwrap(await q) as unknown as (Omit<Unit, 'notes'> & { occupancies: { status: string }[] })[])
  return rows.map(({ occupancies, ...u }) => ({
    ...u,
    active_occupants: occupancies.filter((o) => o.status === 'active').length,
  }))
}

type UnitWithProperty = Unit & { property: { id: string; name: string; address: string; status: RecordStatus } }
export async function getUnit(id: string): Promise<UnitWithProperty> {
  const row = unwrap(
    await supabase.from('units').select(`${UNIT_COLS}, property:properties(id, name, address, status)`).eq('id', id).single(),
  ) as unknown as Omit<UnitWithProperty, 'notes'>
  return withNote('units', row)
}

export async function createUnit(propertyId: string, input: UnitInput): Promise<Unit> {
  return withNote('units', unwrap(await supabase.from('units').insert({ ...input, property_id: propertyId }).select(UNIT_COLS).single()) as Omit<Unit, 'notes'>)
}

export async function updateUnit(id: string, input: Partial<UnitInput> & { status?: RecordStatus }) {
  return unwrap(await supabase.from('units').update(input).eq('id', id).select(UNIT_COLS).single())
}
