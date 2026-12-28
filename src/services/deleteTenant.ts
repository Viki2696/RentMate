import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'

export interface DeletePreview {
  living_in: string | null
  has_login: boolean
  stays: number
  payments: number
  payments_total: number
  deposit_held: number
  bills_deleted: number
  shared_bills_kept: number
  documents: number
  requests: number
}

export async function getDeletePreview(tenantId: string): Promise<DeletePreview> {
  return unwrap(await supabase.rpc('tenant_delete_preview', { p_tenant_id: tenantId })) as DeletePreview
}

/**
 * Removes the photos of deleted tenants from Storage. The database lists exactly which files may go;
 * anything left over (for example the connection dropped) is tried again next time.
 */
export async function removeDeletedFiles(): Promise<number> {
  const files = unwrap(await supabase.from('file_deletions').select('bucket_id, name').limit(1000)) as { bucket_id: string; name: string }[]
  if (files.length === 0) return 0
  for (const bucket of new Set(files.map((f) => f.bucket_id))) {
    const names = files.filter((f) => f.bucket_id === bucket).map((f) => f.name)
    for (let i = 0; i < names.length; i += 100) unwrap(await supabase.storage.from(bucket).remove(names.slice(i, i + 100)))
  }
  return unwrap(await supabase.rpc('finish_file_deletions')) as number
}

/** Deletes the tenant and their history, then their photos. Photo problems never undo the delete. */
export async function deleteTenantPermanently(tenantId: string, confirmName: string) {
  unwrap(await supabase.rpc('delete_tenant_permanently', { p_tenant_id: tenantId, p_confirm_name: confirmName }))
  await removeDeletedFiles().catch(() => undefined)
}
