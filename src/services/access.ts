import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { AccessStatus } from '../lib/types'

export interface LandlordAccount {
  id: string
  full_name: string
  phone: string | null
  email: string
  access_status: AccessStatus
  is_app_owner: boolean
  created_at: string
  access_reviewed_at: string | null
}

/** App owner only: every landlord account, pending ones first. */
export async function listLandlordAccounts(): Promise<LandlordAccount[]> {
  return unwrap(await supabase.rpc('owner_list_landlords')) as LandlordAccount[]
}

export async function setLandlordAccess(userId: string, status: 'approved' | 'rejected') {
  unwrap(await supabase.rpc('owner_set_landlord_access', { p_user_id: userId, p_status: status }))
}

/** Landlord: approve, reject or block one of their own tenants' logins. */
export async function setTenantLoginAccess(tenantId: string, status: 'approved' | 'rejected') {
  unwrap(await supabase.rpc('set_tenant_login_access', { p_tenant_id: tenantId, p_status: status }))
}

export async function countPendingTenantLogins(): Promise<number> {
  const { count, error } = await supabase.from('tenants').select('id', { count: 'exact', head: true }).eq('login_status', 'pending')
  if (error) throw error
  return count ?? 0
}

/** Tenants who sign in with their own email, so they need no private link. */
export async function listTenantsWithLogin(): Promise<Set<string>> {
  const rows = unwrap(await supabase.from('tenants').select('id').eq('login_status', 'approved')) as { id: string }[]
  return new Set(rows.map((r) => r.id))
}
