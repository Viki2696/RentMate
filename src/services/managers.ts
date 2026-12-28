import { supabase } from '../lib/supabase'
import { appUrl } from '../lib/appUrl'
import { unwrap } from '../lib/errors'
import { emailInvite } from './inviteMail'

export interface Manager {
  id: string
  full_name: string
  email: string
  status: 'invited' | 'active' | 'removed'
  can_delete_tenants: boolean
  created_at: string
}

export interface DeletedTenant { id: string; full_name: string; deleted_by_name: string; created_at: string }

export interface ManagerInvite { fullName: string; email: string; canDelete: boolean }

/** Landlord only: current and invited managers. */
export async function listManagers(): Promise<Manager[]> {
  return unwrap(
    await supabase.from('managers').select('id, full_name, email, status, can_delete_tenants, created_at').neq('status', 'removed').order('created_at'),
  ) as Manager[]
}

/** Landlord only: which tenants were deleted, when and by whom. */
export async function listDeletedTenants(): Promise<DeletedTenant[]> {
  return unwrap(
    await supabase.from('deleted_tenants').select('id, full_name, deleted_by_name, created_at').order('created_at', { ascending: false }),
  ) as DeletedTenant[]
}

async function createInvite(i: ManagerInvite): Promise<string> {
  const rows = unwrap(
    await supabase.rpc('create_manager_invitation', { p_full_name: i.fullName, p_email: i.email, p_can_delete_tenants: i.canDelete }),
  ) as { token: string }[]
  return rows[0].token
}

export async function emailManagerInvite(i: ManagerInvite): Promise<boolean> {
  return emailInvite(i.email, { manager_token: await createInvite(i) })
}

/** One-time link to share by hand when email does not work. */
export async function managerInviteLink(i: ManagerInvite): Promise<string> {
  return `${appUrl('/accept-invite')}?manager=${encodeURIComponent(await createInvite(i))}`
}

export async function setManagerCanDelete(id: string, allowed: boolean) {
  unwrap(await supabase.rpc('set_manager_can_delete', { p_manager_id: id, p_allowed: allowed }))
}

export async function removeManager(id: string) {
  unwrap(await supabase.rpc('remove_manager', { p_manager_id: id }))
}
