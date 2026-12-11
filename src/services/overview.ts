import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import { todayISO } from '../lib/format'

export interface LandlordOverview {
  properties: number
  units: number
  occupiedUnits: number
  vacantUnits: number
  bedsTotal: number
  bedsFilled: number
  activeTenants: number
  upcomingMoveOuts: { id: string; tenant: string; unit: string; property: string; date: string }[]
}

export async function getLandlordOverview(): Promise<LandlordOverview> {
  const [props, units, occs] = await Promise.all([
    supabase.from('properties').select('id').eq('status', 'active'),
    supabase.from('units').select('id, max_occupants').eq('status', 'active'),
    supabase
      .from('occupancies')
      .select('id, unit_id, tenant_id, expected_move_out_date, tenant:tenants(full_name), unit:units(label, property:properties(name))')
      .eq('status', 'active'),
  ])
  const p = unwrap(props)
  const u = unwrap(units)
  const o = unwrap(occs) as unknown as {
    id: string
    unit_id: string
    tenant_id: string
    expected_move_out_date: string | null
    tenant: { full_name: string }
    unit: { label: string; property: { name: string } }
  }[]

  const occupied = new Set(o.map((x) => x.unit_id))
  const today = todayISO()
  const in30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)

  return {
    properties: p.length,
    units: u.length,
    occupiedUnits: u.filter((x) => occupied.has(x.id)).length,
    vacantUnits: u.filter((x) => !occupied.has(x.id)).length,
    bedsTotal: u.reduce((s, x) => s + x.max_occupants, 0),
    bedsFilled: o.length,
    activeTenants: new Set(o.map((x) => x.tenant_id)).size,
    upcomingMoveOuts: o
      .filter((x) => x.expected_move_out_date && x.expected_move_out_date >= today && x.expected_move_out_date <= in30)
      .sort((a, b) => a.expected_move_out_date!.localeCompare(b.expected_move_out_date!))
      .map((x) => ({
        id: x.id,
        tenant: x.tenant.full_name,
        unit: x.unit.label,
        property: x.unit.property.name,
        date: x.expected_move_out_date!,
      })),
  }
}
