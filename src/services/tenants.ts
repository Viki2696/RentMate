import { supabase } from '../lib/supabase'
import { appUrl } from '../lib/appUrl'
import { unwrap } from '../lib/errors'
import type { RecordStatus, Tenant, TenantInvitation } from '../lib/types'
import { emailInvite } from './inviteMail'
import { TENANT_COLS, withNote } from './columns'

export type TenantInput = Pick<
  Tenant,
  'full_name' | 'phone' | 'email' | 'emergency_contact_name' | 'emergency_contact_phone' | 'notes'
>

export async function listTenants(opts: { status?: RecordStatus | 'all'; search?: string } = {}): Promise<Tenant[]> {
  let q = supabase.from('tenants').select(TENANT_COLS).order('full_name')
  if (opts.status && opts.status !== 'all') q = q.eq('status', opts.status)
  const s = opts.search?.trim().replace(/[%,()]/g, '')
  if (s) q = q.or(`full_name.ilike.%${s}%,phone.ilike.%${s}%,email.ilike.%${s}%`)
  return (unwrap(await q) as Omit<Tenant, 'notes'>[]).map((t) => ({ ...t, notes: '' }))
}

export async function getTenant(id: string): Promise<Tenant> {
  return withNote('tenants', unwrap(await supabase.from('tenants').select(TENANT_COLS).eq('id', id).single()) as Omit<Tenant, 'notes'>)
}

export async function createTenant(input: TenantInput): Promise<Tenant> {
  return withNote('tenants', unwrap(await supabase.from('tenants').insert(input).select(TENANT_COLS).single()) as Omit<Tenant, 'notes'>)
}

export async function updateTenant(id: string, input: Partial<TenantInput> & { status?: RecordStatus }) {
  return unwrap(await supabase.from('tenants').update(input).eq('id', id).select(TENANT_COLS).single())
}

export async function listInvitations(tenantId: string): Promise<TenantInvitation[]> {
  return unwrap(
    await supabase.from('tenant_invitations').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: false }),
  )
}

/** Returns the one-time invite link. Only the token's hash is stored in the database. */
export async function createInvitation(tenantId: string, email: string): Promise<{ link: string; expiresAt: string }> {
  const rows = unwrap(
    await supabase.rpc('create_tenant_invitation', { p_tenant_id: tenantId, p_email: email }),
  ) as { token: string; expires_at: string }[]
  const { token, expires_at } = rows[0]
  return { link: `${appUrl('/accept-invite')}?token=${encodeURIComponent(token)}`, expiresAt: expires_at }
}

export async function revokeInvitation(invitationId: string) {
  unwrap(await supabase.rpc('revoke_tenant_invitation', { p_invitation_id: invitationId }))
}

/** Emails the invitation; the tenant opens it, chooses a password, then the landlord approves. False = no email was needed. */
export async function sendInviteEmail(tenantId: string, email: string): Promise<boolean> {
  const rows = unwrap(await supabase.rpc('create_tenant_invitation', { p_tenant_id: tenantId, p_email: email })) as { token: string }[]
  return emailInvite(email, { invite_token: rows[0].token })
}
