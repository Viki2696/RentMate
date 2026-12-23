import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import { extensionFor, preparePhoto } from '../lib/images'

const BUCKET = 'tenant-documents'

export type DocType = 'aadhaar' | 'student_id' | 'employee_id'
export type DocStatus = 'pending' | 'verified' | 'rejected' | 'replaced'
export const DOC_LABEL: Record<DocType, string> = { aadhaar: 'Aadhaar card', student_id: 'Student ID card', employee_id: 'Employee ID card' }

export interface TenantDocument {
  id: string
  owner_id: string
  tenant_id: string
  doc_type: DocType
  id_number: string
  name_on_card: string
  organisation: string
  valid_until: string | null
  front_path: string
  back_path: string | null
  status: DocStatus
  review_note: string
  reviewed_at: string | null
  created_at: string
  /** Missing before the 2026-12-23 database update. */
  added_by_landlord?: boolean
}

/** Current documents (not replaced) of one tenant; RLS limits this to the tenant or their landlord. */
export async function listDocuments(tenantId?: string): Promise<TenantDocument[]> {
  let q = supabase.from('tenant_documents').select('*').neq('status', 'replaced').order('doc_type')
  if (tenantId) q = q.eq('tenant_id', tenantId)
  return unwrap(await q) as TenantDocument[]
}

export async function countDocumentsToCheck(): Promise<number> {
  const { count, error } = await supabase.from('tenant_documents').select('id', { count: 'exact', head: true }).eq('status', 'pending')
  if (error) throw error
  return count ?? 0
}

export async function documentPhotoUrls(docs: TenantDocument[]): Promise<Map<string, string>> {
  const paths = docs.flatMap((d) => [d.front_path, d.back_path].filter((p): p is string => !!p))
  if (paths.length === 0) return new Map()
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 3600)
  if (error) throw error
  return new Map((data ?? []).filter((d) => d.signedUrl && d.path).map((d) => [d.path as string, d.signedUrl as string]))
}

async function upload(tenantId: string, file: File): Promise<string> {
  const blob = await preparePhoto(file, 2000)
  const type = blob.type || file.type
  const path = `${tenantId}/${crypto.randomUUID()}.${extensionFor(type)}`
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: false })
  if (error) throw error
  return path
}

/** For Aadhaar, only the last 4 digits ever leave the phone. */
export function aadhaarLast4(input: string): string | null {
  const digits = input.replace(/\s|-/g, '')
  if (/^\d{12}$/.test(digits) || /^\d{4}$/.test(digits)) return digits.slice(-4)
  return null
}

/** Saves a document. `byLandlord` = the landlord adds it for their tenant (it counts as checked). */
export async function submitDocument(input: {
  tenantId: string; type: DocType; idNumber: string; nameOnCard: string; organisation: string
  validUntil: string | null; front: File; back: File | null; byLandlord?: boolean
}): Promise<string> {
  const number = input.type === 'aadhaar' ? aadhaarLast4(input.idNumber) : input.idNumber.trim()
  if (!number) throw new Error('Enter the 12-digit Aadhaar number or its last 4 digits')
  const front = await upload(input.tenantId, input.front)
  const back = input.back ? await upload(input.tenantId, input.back) : null
  const args = {
    p_doc_type: input.type, p_id_number: number, p_name_on_card: input.nameOnCard, p_organisation: input.organisation,
    p_valid_until: input.validUntil, p_front_path: front, p_back_path: back,
  }
  if (input.byLandlord) {
    return unwrap(await supabase.rpc('landlord_submit_tenant_document', { p_tenant_id: input.tenantId, ...args })) as string
  }
  return unwrap(await supabase.rpc('submit_tenant_document', args)) as string
}

export async function reviewDocument(id: string, status: 'verified' | 'rejected', note = '') {
  unwrap(await supabase.rpc('review_tenant_document', { p_document_id: id, p_status: status, p_note: note }))
}
