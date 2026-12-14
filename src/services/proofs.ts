import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import { extensionFor, preparePhoto } from '../lib/images'
import type { PaymentMethod, PaymentProof, ProofStatus } from '../lib/types'

const BUCKET = 'payment-proofs'

export type ProofRow = PaymentProof & {
  tenant: { full_name: string }
  charge: { description: string; charge_type: string; billing_period: string } | null
}

export async function listProofs(status?: ProofStatus): Promise<ProofRow[]> {
  let q = supabase.from('payment_proofs')
    .select('*, tenant:tenants(full_name), charge:charges(description, charge_type, billing_period)')
    .order('created_at', { ascending: false }).limit(200)
  if (status) q = q.eq('status', status)
  return unwrap(await q) as unknown as ProofRow[]
}

export async function countPendingProofs(): Promise<number> {
  const { count, error } = await supabase.from('payment_proofs').select('id', { count: 'exact', head: true }).eq('status', 'pending')
  if (error) throw error
  return count ?? 0
}

/** Short-lived links to the private screenshots. */
export async function proofImageUrls(paths: string[]): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map()
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 3600)
  if (error) throw error
  return new Map((data ?? []).filter((d) => d.signedUrl && d.path).map((d) => [d.path as string, d.signedUrl as string]))
}

/** Tenant: shrink (keeping text readable), upload to their private folder, then submit. */
export async function submitProof(input: {
  tenantId: string; file: File; amount: string; paidOn: string; method: PaymentMethod
  reference: string; note: string; chargeId: string | null
}): Promise<string> {
  const blob = await preparePhoto(input.file, 2400)
  const type = blob.type || input.file.type
  const path = `${input.tenantId}/${crypto.randomUUID()}.${extensionFor(type)}`
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: false })
  if (error) throw error
  return unwrap(await supabase.rpc('submit_payment_proof', {
    p_storage_path: path, p_amount: input.amount, p_paid_on: input.paidOn, p_method: input.method,
    p_reference: input.reference, p_note: input.note, p_charge_id: input.chargeId,
  })) as string
}

/** Landlord: confirms the money arrived; returns the new payment (receipt) id. */
export async function verifyProof(id: string, amount?: string): Promise<string> {
  return unwrap(await supabase.rpc('verify_payment_proof', { p_proof_id: id, p_amount: amount ?? null })) as string
}

export async function rejectProof(id: string, reason: string) {
  unwrap(await supabase.rpc('reject_payment_proof', { p_proof_id: id, p_reason: reason }))
}
