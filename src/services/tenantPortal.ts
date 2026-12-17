import { TENANT_COLS } from './columns'
import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { Tenant } from '../lib/types'

export async function getMyTenantProfile(): Promise<Tenant | null> {
  const t = unwrap(await supabase.from('tenants').select(TENANT_COLS).maybeSingle()) as Omit<Tenant, 'notes'> | null
  return t ? { ...t, notes: '' } : null
}

export async function getMyLandlordContacts(): Promise<{ landlord_id: string; full_name: string; phone: string | null }[]> {
  return unwrap(await supabase.rpc('get_my_landlord_contacts'))
}

export async function updateMyContact(phone: string, emergencyName: string, emergencyPhone: string) {
  unwrap(
    await supabase.rpc('update_my_contact', {
      p_phone: phone,
      p_emergency_contact_name: emergencyName,
      p_emergency_contact_phone: emergencyPhone,
    }),
  )
}

/** The tenant's own meters with their readings (RLS limits both to the tenant). */
export async function listMyMeterReadings() {
  const meters = unwrap(await supabase.from('meters').select('*').order('meter_type')) as import('../lib/types').Meter[]
  if (meters.length === 0) return []
  const readings = unwrap(
    await supabase.from('meter_readings').select('*').in('meter_id', meters.map((m) => m.id)).order('reading_date', { ascending: false }),
  ) as import('../lib/types').MeterReading[]
  return meters.map((m) => ({ ...m, readings: readings.filter((r) => r.meter_id === m.id) }))
}
