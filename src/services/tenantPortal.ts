import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { Tenant } from '../lib/types'

export async function getMyTenantProfile(): Promise<Tenant | null> {
  return unwrap(await supabase.from('tenants').select('*').maybeSingle())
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
