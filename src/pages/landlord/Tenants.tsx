import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ChevronRight, Plus, Search, Users } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { canDeleteTenants } from '../../lib/roles'
import { removeDeletedFiles } from '../../services/deleteTenant'
import { useAsync } from '../../lib/useAsync'
import { createTenant, listTenants } from '../../services/tenants'
import { listTenantOccupancies } from '../../services/occupancies'
import type { RecordStatus } from '../../lib/types'
import { Badge, Button, Card, EmptyState, ErrorBanner, Input, Modal, PageHeader, Select, Spinner } from '../../components/ui'
import { TenantForm } from '../../components/forms/TenantForm'
import { setTenantLoginAccess } from '../../services/access'
import { supabase } from '../../lib/supabase'
import { friendlyError, unwrap } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'

/** Tenants who signed up with an invite link and wait for the landlord's yes. */
function PendingLogins({ onChanged }: { onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const { data, reload } = useAsync(async () =>
    unwrap(await supabase.from('tenants').select('id, full_name, phone, email, updated_at').eq('login_status', 'pending').order('updated_at')) as
      { id: string; full_name: string; phone: string; email: string | null; updated_at: string }[], [])
  if (!data || data.length === 0) return null
  const act = async (id: string, status: 'approved' | 'rejected') => {
    setBusy(id + status); setErr(null)
    try { await setTenantLoginAccess(id, status); await reload(); onChanged() } catch (e) { setErr(friendlyError(e)) } finally { setBusy(null) }
  }
  return (
    <Card className="mb-4 border-amber-300 bg-amber-50 p-4">
      <h2 className="font-semibold text-amber-900">Waiting for your approval</h2>
      <p className="mb-2 text-sm text-amber-900">These tenants created their login with your invite link. Approve to let them see their own bills and requests.</p>
      {err && <ErrorBanner message={err} />}
      <ul className="divide-y divide-amber-200">
        {data.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span><span className="font-medium">{t.full_name}</span> <span className="text-slate-600">· {t.email ?? t.phone} · signed up {formatDateTime(t.updated_at)}</span></span>
            <span className="flex gap-2">
              <Button loading={busy === t.id + 'approved'} onClick={() => act(t.id, 'approved')}>Approve</Button>
              <Button variant="secondary" loading={busy === t.id + 'rejected'} onClick={() => act(t.id, 'rejected')}>Reject</Button>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

export default function Tenants() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const { profile } = useAuth()
  const mayDelete = canDeleteTenants(profile)
  // Finish removing a deleted tenant's photos if that was interrupted earlier.
  useEffect(() => { if (mayDelete) removeDeletedFiles().catch(() => undefined) }, [mayDelete])
  const [status, setStatus] = useState<RecordStatus | 'all'>('active')
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250)
    return () => clearTimeout(t)
  }, [search])

  const { data, error, loading, reload } = useAsync(async () => {
    const [tenants, occs, docs] = await Promise.all([
      listTenants({ status, search: debounced }), listTenantOccupancies(),
      supabase.from('tenant_documents').select('tenant_id').eq('status', 'pending').then((r) => unwrap(r) as { tenant_id: string }[]),
    ])
    const docsToCheck = new Set(docs.map((d) => d.tenant_id))
    return tenants.map((t) => ({ ...t, docsToCheck: docsToCheck.has(t.id), current: occs.find((o) => o.tenant_id === t.id && o.status === 'active') }))
  }, [status, debounced])
  const adding = params.get('new') === '1'

  return (
    <>
      <PageHeader title="Tenants" description="Everyone who rents or has rented from you." actions={<Button onClick={() => setParams({ new: '1' })}><Plus className="size-4" /> Add tenant</Button>} />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input aria-label="Search tenants" placeholder="Search name, phone or email" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value as RecordStatus | 'all')} className="sm:w-40">
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </Select>
      </div>
      <PendingLogins onChanged={reload} />
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.length === 0 && (
        <EmptyState
          icon={<Users className="size-10" />}
          title={debounced ? 'No matches' : 'No tenants yet'}
          description={debounced ? 'Try another search.' : 'Add a tenant, then assign them to a unit.'}
          action={!debounced ? <Button onClick={() => setParams({ new: '1' })}><Plus className="size-4" /> Add tenant</Button> : undefined}
        />
      )}
      {data && data.length > 0 && (
        <Card>
          <ul className="divide-y divide-slate-100">
            {data.map((t) => (
              <li key={t.id}>
                <Link to={`/app/tenants/${t.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                  <div className="grid size-9 shrink-0 place-items-center rounded-full bg-slate-100 text-sm font-semibold text-slate-600">{t.full_name.slice(0, 1).toUpperCase()}</div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{t.full_name}</p>
                    <p className="truncate text-xs text-slate-500">{t.phone}{t.current ? ` · ${t.current.unit.property.name} ${t.current.unit.label}` : ''}</p>
                  </div>
                  <div className="hidden gap-1 sm:flex">
                    {t.status === 'archived' ? <Badge>Archived</Badge> : t.current ? <Badge tone="green">Living</Badge> : <Badge tone="amber">No unit</Badge>}
                    {t.auth_user_id && t.login_status === 'approved' && <Badge tone="blue">Portal</Badge>}
                    {t.login_status === 'rejected' && <Badge tone="red">Login blocked</Badge>}
                  </div>
                  {t.login_status === 'pending' && <Badge tone="amber">Login waiting</Badge>}
                  {t.login_status === 'invited' && <Badge>Invite sent</Badge>}
                  {t.docsToCheck && <Badge tone="amber">ID to check</Badge>}
                  <ChevronRight className="size-4 text-slate-400" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Modal open={adding} onClose={() => setParams({})} title="Add tenant">
        <TenantForm onCancel={() => setParams({})} onSubmit={async (v) => { const t = await createTenant(v); navigate(`/app/tenants/${t.id}`) }} />
      </Modal>
    </>
  )
}
