import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, DoorOpen, Pencil, Plus } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { formatMoney } from '../../lib/format'
import { getProperty, updateProperty } from '../../services/properties'
import { createUnit, listUnits } from '../../services/units'
import { Badge, Button, Card, EmptyState, ErrorBanner, Modal, PageHeader, Spinner, StatusBadge } from '../../components/ui'
import { PropertyForm } from '../../components/forms/PropertyForm'
import { UnitForm } from '../../components/forms/UnitForm'

export default function PropertyDetail() {
  const { propertyId = '' } = useParams()
  const [modal, setModal] = useState<'edit' | 'unit' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { data, error, loading, reload } = useAsync(
    async () => ({ property: await getProperty(propertyId), units: await listUnits(propertyId) }),
    [propertyId],
  )

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  if (!data) return null
  const { property, units } = data
  const activeUnits = units.filter((u) => u.status === 'active')
  const archivedUnits = units.filter((u) => u.status !== 'active')

  async function toggleArchive() {
    setActionError(null)
    setBusy(true)
    try {
      await updateProperty(property.id, { status: property.status === 'active' ? 'archived' : 'active' })
      await reload()
    } catch (e) {
      setActionError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Link to="/app/properties" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900">
        <ChevronLeft className="size-4" /> Properties
      </Link>
      <PageHeader
        title={property.name}
        description={<span className="flex flex-wrap items-center gap-2">{property.address || 'No address'} <StatusBadge status={property.status} /></span>}
        actions={
          <>
            <Button variant="secondary" onClick={() => setModal('edit')}><Pencil className="size-4" /> Edit</Button>
            <Button variant="secondary" onClick={toggleArchive} loading={busy}>
              {property.status === 'active' ? <><Archive className="size-4" /> Archive</> : <><ArchiveRestore className="size-4" /> Restore</>}
            </Button>
            {property.status === 'active' && <Button onClick={() => setModal('unit')}><Plus className="size-4" /> Add unit</Button>}
          </>
        }
      />
      {actionError && <div className="mb-4"><ErrorBanner message={actionError} /></div>}
      {property.notes && <Card className="mb-6 p-4 text-sm text-slate-700 whitespace-pre-wrap">{property.notes}</Card>}

      <h2 className="mb-3 font-semibold">Units / rooms</h2>
      {activeUnits.length === 0 ? (
        <EmptyState
          icon={<DoorOpen className="size-10" />}
          title="No units yet"
          description="Add each rentable room or unit, with how many tenants can share it."
          action={property.status === 'active' ? <Button onClick={() => setModal('unit')}><Plus className="size-4" /> Add unit</Button> : undefined}
        />
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {activeUnits.map((u) => {
              const full = u.active_occupants >= u.max_occupants
              return (
                <li key={u.id}>
                  <Link to={`/app/units/${u.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{u.label} <span className="text-sm font-normal capitalize text-slate-500">· {u.unit_type}{u.floor ? ` · Floor ${u.floor}` : ''}</span></p>
                      <p className="text-xs text-slate-500">{u.unit_rent ? `Unit rent ${formatMoney(u.unit_rent)}` : u.active_occupants > 1 ? 'Unit rent: please confirm' : 'Unit rent not set'}</p>
                    </div>
                    <Badge tone={u.active_occupants === 0 ? 'amber' : full ? 'green' : 'blue'}>
                      {u.active_occupants === 0 ? 'Vacant' : `${u.active_occupants}/${u.max_occupants} occupied`}
                    </Badge>
                    <ChevronRight className="size-4 text-slate-400" />
                  </Link>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
      {archivedUnits.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-slate-600">{archivedUnits.length} archived unit(s)</summary>
          <ul className="mt-2 space-y-1">
            {archivedUnits.map((u) => (
              <li key={u.id}><Link to={`/app/units/${u.id}`} className="text-brand-700 underline">{u.label}</Link></li>
            ))}
          </ul>
        </details>
      )}

      <Modal open={modal === 'edit'} onClose={() => setModal(null)} title="Edit property">
        <PropertyForm initial={property} onCancel={() => setModal(null)} onSubmit={async (v) => { await updateProperty(property.id, v); setModal(null); await reload() }} />
      </Modal>
      <Modal open={modal === 'unit'} onClose={() => setModal(null)} title="Add unit / room">
        <UnitForm onCancel={() => setModal(null)} onSubmit={async (v) => { await createUnit(property.id, v); setModal(null); await reload() }} />
      </Modal>
    </>
  )
}
