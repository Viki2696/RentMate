import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ChevronRight, Plus, Search, Users } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { createTenant, listTenants } from '../../services/tenants'
import { listTenantOccupancies } from '../../services/occupancies'
import type { RecordStatus } from '../../lib/types'
import { Badge, Button, Card, EmptyState, ErrorBanner, Input, Modal, PageHeader, Select, Spinner } from '../../components/ui'
import { TenantForm } from '../../components/forms/TenantForm'

export default function Tenants() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const [status, setStatus] = useState<RecordStatus | 'all'>('active')
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250)
    return () => clearTimeout(t)
  }, [search])

  const { data, error, loading, reload } = useAsync(async () => {
    const [tenants, occs] = await Promise.all([listTenants({ status, search: debounced }), listTenantOccupancies()])
    return tenants.map((t) => ({ ...t, current: occs.find((o) => o.tenant_id === t.id && o.status === 'active') }))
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
                    {t.auth_user_id && <Badge tone="blue">Portal</Badge>}
                  </div>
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
