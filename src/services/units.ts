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
  const unit = withNote('units', unwrap(await supabase.from('units').insert({ ...input, property_id: propertyId }).select(UNIT_COLS).single()) as Omit<Unit, 'notes'>)
  const u = await unit
  if (input.default_rent) await setUnitRent(u.id, input.default_rent)
  return u
}

export async function updateUnit(id: string, input: Partial<UnitInput> & { status?: RecordStatus }) {
  // The rent field of the unit form is the whole unit's rent (shared by everyone living there).
  if (input.default_rent) await setUnitRent(id, input.default_rent)
  return unwrap(await supabase.from('units').update(input).eq('id', id).select(UNIT_COLS).single())
}

/** Sets the whole unit's monthly rent (shared by everyone living there) and its due day. */
export async function setUnitRent(unitId: string, amount: string, dueDay?: number) {
  unwrap(await supabase.rpc('set_unit_rent', { p_unit_id: unitId, p_amount: amount, p_due_day: dueDay ?? null }))
}

/** Units with several current tenants but no unit rent yet (set up before rent moved to the unit). */
export async function listUnitsNeedingRent(): Promise<UnitWithCounts[]> {
  return (await listUnits()).filter((u) => u.status === 'active' && !u.unit_rent && u.active_occupants > 1)
}
