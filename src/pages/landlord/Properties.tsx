import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Building2, ChevronRight, Plus, Search } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { createProperty, listProperties } from '../../services/properties'
import { listUnits } from '../../services/units'
import type { RecordStatus } from '../../lib/types'
import { Button, Card, EmptyState, ErrorBanner, Input, Modal, PageHeader, Select, Spinner, StatusBadge } from '../../components/ui'
import { PropertyForm } from '../../components/forms/PropertyForm'

export default function Properties() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const [status, setStatus] = useState<RecordStatus | 'all'>('active')
  const [search, setSearch] = useState('')
  const adding = params.get('new') === '1'
  const { data, error, loading, reload } = useAsync(async () => {
    const [props, units] = await Promise.all([listProperties(status), listUnits()])
    return props.map((p) => {
      const us = units.filter((u) => u.property_id === p.id && u.status === 'active')
      return { ...p, unitCount: us.length, occupied: us.filter((u) => u.active_occupants > 0).length }
    })
  }, [status])

  const filtered = (data ?? []).filter((p) =>
    `${p.name} ${p.address}`.toLowerCase().includes(search.trim().toLowerCase()),
  )

  return (
    <>
      <PageHeader
        title="Properties"
        description="Your houses and buildings."
        actions={<Button onClick={() => setParams({ new: '1' })}><Plus className="size-4" /> Add property</Button>}
      />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <Input aria-label="Search properties" placeholder="Search by name or address" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select aria-label="Status filter" value={status} onChange={(e) => setStatus(e.target.value as RecordStatus | 'all')} className="sm:w-40">
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </Select>
      </div>

      {loading && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && filtered.length === 0 && (
        <EmptyState
          icon={<Building2 className="size-10" />}
          title={data.length === 0 ? 'No properties yet' : 'No matches'}
          description={data.length === 0 ? 'Add your first house to start adding rooms and tenants.' : 'Try a different search or filter.'}
          action={data.length === 0 ? <Button onClick={() => setParams({ new: '1' })}><Plus className="size-4" /> Add property</Button> : undefined}
        />
      )}
      {filtered.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((p) => (
            <li key={p.id}>
              <Link to={`/app/properties/${p.id}`} className="block h-full">
                <Card className="flex h-full items-start gap-3 p-4 transition hover:border-brand-600">
                  <div className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700"><Building2 className="size-5" /></div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-medium">{p.name}</p>
                      {p.status !== 'active' && <StatusBadge status={p.status} />}
                    </div>
                    <p className="truncate text-sm text-slate-500">{p.address || 'No address'}</p>
                    <p className="mt-2 text-xs text-slate-600">{p.unitCount} units · {p.occupied} occupied</p>
                  </div>
                  <ChevronRight className="size-5 text-slate-400" />
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Modal open={adding} onClose={() => setParams({})} title="Add property">
        <PropertyForm
          onCancel={() => setParams({})}
          onSubmit={async (v) => {
            const p = await createProperty(v)
            navigate(`/app/properties/${p.id}`)
          }}
        />
      </Modal>
    </>
  )
}
