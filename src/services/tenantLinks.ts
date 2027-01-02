import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import { appUrl } from '../lib/appUrl'
import type { DocStatus, DocType } from './documents'

// The secret is after the #, which browsers never send to any server.
const linkFor = (token: string) => `${appUrl('/t')}#${token}`

export interface LinkStatus { allowed: boolean; shared: boolean; pin_set: boolean; locked: boolean; last_opened_at: string | null; phones: number }

// ------------------------------------------------------------------ landlord
/** A new private link for a tenant. `reset` also ends the old PIN, links and remembered phones. */
export async function shareTenantLink(tenantId: string, reset = false): Promise<string> {
  return linkFor(unwrap(await supabase.rpc('share_tenant_link', { p_tenant_id: tenantId, p_reset: reset })) as string)
}

export async function cancelTenantLink(tenantId: string) {
  unwrap(await supabase.rpc('cancel_tenant_link', { p_tenant_id: tenantId }))
}

export async function getLinkStatus(tenantId: string): Promise<LinkStatus | null> {
  return unwrap(await supabase.rpc('tenant_link_status', { p_tenant_id: tenantId })) as LinkStatus | null
}

// ------------------------------------------------------------------ tenant
export interface LinkPreview { state: 'open' | 'choose_pin' | 'enter_pin' | 'locked'; tenant_first_name: string; landlord_name: string }

/** Null when the link is wrong, cancelled or ended. */
export async function previewTenantLink(token: string): Promise<LinkPreview | null> {
  return (unwrap(await supabase.rpc('tenant_link_preview', { p_token: token })) as LinkPreview[])[0] ?? null
}

export interface OpenResult { status: 'ok' | 'wrong' | 'locked' | 'invalid' | 'format' | 'weak'; left?: number }

export async function openTenantLink(token: string, pin: string): Promise<OpenResult> {
  return unwrap(await supabase.rpc('open_tenant_link', { p_token: token, p_pin: pin })) as OpenResult
}

export interface DocumentStatus { id: string; doc_type: DocType; status: DocStatus; review_note: string; added_by_landlord: boolean; created_at: string }

/** On a private link, ID documents show only as "in" or "please upload again", never their details. */
export async function listMyDocumentStatus(): Promise<DocumentStatus[]> {
  return unwrap(await supabase.rpc('my_document_status')) as DocumentStatus[]
}

/** Tells the landlord that a receipt was saved. Never gets in the tenant's way if it fails. */
export async function noteReceiptDownload(paymentId: string) {
  await supabase.rpc('note_receipt_download', { p_payment_id: paymentId })
}
