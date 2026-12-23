import { createClient } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { env } from '../lib/env'
import { appUrl } from '../lib/appUrl'
import { unwrap } from '../lib/errors'
import type { RecordStatus, Tenant, TenantInvitation } from '../lib/types'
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

/**
 * Emails the invitation to the tenant. Supabase Auth creates the tenant's account (linked to this
 * tenant by the one-time token, waiting for the landlord's approval) and sends its confirmation email
 * through the app's email sender (the owner's SMTP account). The tenant opens it, lands on the app
 * signed in and chooses a password. A separate client is used so the landlord stays signed in.
 * Returns false when Supabase did not need to send an email (confirmations switched off).
 */
export async function sendInviteEmail(tenantId: string, email: string): Promise<boolean> {
  const rows = unwrap(await supabase.rpc('create_tenant_invitation', { p_tenant_id: tenantId, p_email: email })) as { token: string }[]
  const mailer = createClient(env.supabaseUrl!, env.supabaseAnonKey!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: 'implicit', storageKey: 'rentmate-invite-mailer' },
  })
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  const throwaway = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('') + 'Aa1!' // replaced by the tenant
  const { data, error } = await mailer.auth.signUp({
    email: email.trim().toLowerCase(),
    password: throwaway,
    options: { data: { invite_token: rows[0].token }, emailRedirectTo: appUrl('/welcome') },
  })
  if (error) throw error
  // Supabase answers without sending anything when the address already has an account.
  if (data.user && data.user.identities?.length === 0)
    throw new Error('This email already has a RentMate account')
  return !data.session
}
