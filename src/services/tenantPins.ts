import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import { appUrl } from '../lib/appUrl'
import type { DocStatus, DocType } from './documents'

/** The one short address every tenant uses. Knowing it lets nobody in: that takes a number and a PIN. */
export const tenantAddress = () => appUrl('/')

// ------------------------------------------------------------------ landlord
export interface PinStatus {
  allowed: boolean; phone_ok: boolean; state: 'none' | 'sent' | 'expired' | 'in_use' | 'locked'; last_used_at: string | null; phones: number
}

/** A new first PIN for a tenant, shown once. Their earlier PIN and remembered phones stop working. */
export async function issueTenantPin(tenantId: string): Promise<string> {
  return unwrap(await supabase.rpc('issue_tenant_pin', { p_tenant_id: tenantId })) as string
}

export async function cancelTenantPin(tenantId: string) {
  unwrap(await supabase.rpc('cancel_tenant_pin', { p_tenant_id: tenantId }))
}

export async function getPinStatus(tenantId: string): Promise<PinStatus | null> {
  return unwrap(await supabase.rpc('tenant_pin_status', { p_tenant_id: tenantId })) as PinStatus | null
}

export async function listTenantsWithPin(): Promise<Set<string>> {
  return new Set(unwrap(await supabase.rpc('tenants_with_pin')) as string[])
}

// ------------------------------------------------------------------ tenant
export interface SignInOption { tenant_id: string; landlord: string; name: string; place: string | null }
export interface SignInResult {
  status: 'ok' | 'wrong' | 'paused' | 'locked' | 'format' | 'weak' | 'same' | 'new_pin' | 'choose'
  first_name?: string
  options?: SignInOption[]
}

export async function tenantSignIn(phone: string, pin: string, more: { tenantId?: string; newPin?: string } = {}): Promise<SignInResult> {
  return unwrap(await supabase.rpc('tenant_sign_in', { p_phone: phone, p_pin: pin, p_tenant_id: more.tenantId ?? null, p_new_pin: more.newPin ?? null })) as SignInResult
}

export interface DocumentStatus { id: string; doc_type: DocType; status: DocStatus; review_note: string; added_by_landlord: boolean; created_at: string }

/** With a PIN, ID documents show only as "in" or "please upload again", never their details. */
export async function listMyDocumentStatus(): Promise<DocumentStatus[]> {
  return unwrap(await supabase.rpc('my_document_status')) as DocumentStatus[]
}

/** Tells the landlord that a receipt was saved. Never gets in the tenant's way if it fails. */
export async function noteReceiptDownload(paymentId: string) {
  await supabase.rpc('note_receipt_download', { p_payment_id: paymentId })
}
