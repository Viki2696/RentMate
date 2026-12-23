import { useState } from 'react'
import { Link, useParams, useNavigate } from 'react-router'
import { Archive, ArchiveRestore, ChevronLeft, LogOut, Pencil, UserPlus, Users } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { formatDate, formatMoney, ordinal } from '../../lib/format'
import type { OccupancyWithTenant } from '../../lib/types'
import { getUnit, setUnitRent, updateUnit } from '../../services/units'
import { listUnitOccupancies } from '../../services/occupancies'
import { Badge, Button, Card, DetailList, EmptyState, ErrorBanner, Field, Input, Modal, PageHeader, Spinner, StatusBadge } from '../../components/ui'
import { sumMoney } from '../../lib/money'
import { UnitForm } from '../../components/forms/UnitForm'
import { AssignForm } from '../../components/forms/AssignForm'
import { MoveOutForm } from '../../components/forms/MoveOutForm'

export default function UnitDetail() {
  const navigate = useNavigate()
  const { unitId = '' } = useParams()
  const [modal, setModal] = useState<'edit' | 'assign' | 'rent' | null>(null)
  const [movingOut, setMovingOut] = useState<OccupancyWithTenant | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(
    async () => ({ unit: await getUnit(unitId), occupancies: await listUnitOccupancies(unitId) }),
    [unitId],
  )

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  if (!data) return null
  const { unit, occupancies } = data
  const current = occupancies.filter((o) => o.status === 'active')
  const history = occupancies.filter((o) => o.status !== 'active')
  const hasSpace = current.length < unit.max_occupants && unit.status === 'active' && unit.property.status === 'active'

  async function toggleArchive() {
    setActionError(null)
    try {
      await updateUnit(unit.id, { status: unit.status === 'active' ? 'archived' : 'active' })
      await reload()
    } catch (e) {
      setActionError(friendlyError(e))
    }
  }

  return (
    <>
      <Link to={`/app/properties/${unit.property_id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900">
        <ChevronLeft className="size-4" /> {unit.property.name}
      </Link>
      <PageHeader
        title={unit.label}
        description={<span className="flex flex-wrap items-center gap-2">{unit.property.name} <StatusBadge status={unit.status} /> <Badge tone={current.length === 0 ? 'amber' : 'blue'}>{current.length}/{unit.max_occupants} occupied</Badge></span>}
        actions={
          <>
            <Button variant="secondary" onClick={() => setModal('edit')}><Pencil className="size-4" /> Edit</Button>
            <Button variant="secondary" onClick={toggleArchive}>
              {unit.status === 'active' ? <><Archive className="size-4" /> Archive</> : <><ArchiveRestore className="size-4" /> Restore</>}
            </Button>
            {hasSpace && <Button onClick={() => setModal('assign')}><UserPlus className="size-4" /> Assign tenant</Button>}
          </>
        }
      />
      {actionError && <div className="mb-4"><ErrorBanner message={actionError} /></div>}

      <Card className="mb-6 p-4">
        <DetailList
          items={[
            ['Type', <span key="t" className="capitalize">{unit.unit_type}</span>],
            ['Floor', unit.floor],
            ['Capacity', `${unit.max_occupants} tenant(s)`],
            ['Unit rent', unit.unit_rent
              ? <span key="r">{formatMoney(unit.unit_rent)} a month, one shared bill, due on the {ordinal(unit.rent_due_day ?? 5)} <button type="button" className="ml-2 text-sm text-brand-700 underline" onClick={() => setModal('rent')}>Change</button></span>
              : <button key="r" type="button" className="text-sm text-brand-700 underline" onClick={() => setModal('rent')}>Set unit rent</button>],
          ]}
        />
      </Card>
      {!unit.unit_rent && current.length > 1 && (
        <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" role="alert">
          <p className="font-semibold">Please confirm this unit's total monthly rent</p>
          <p className="mt-1">
            Rent is now one shared bill per unit. The {current.length} tenants here were added with separate rents
            ({current.map((o) => formatMoney(o.agreed_rent)).join(' and ')}). Enter what the whole unit pays each month:
            for example {formatMoney(sumMoney(current.map((o) => o.agreed_rent)))} if those are each person's share, or {formatMoney(current[0].agreed_rent)} if each was entered with the full rent.
            Until you confirm, they keep getting separate bills.
          </p>
          <Button className="mt-3" onClick={() => setModal('rent')}>Confirm unit rent</Button>
        </div>
      )}

      <h2 className="mb-3 font-semibold">Current occupants</h2>
      {current.length === 0 ? (
        <EmptyState
          icon={<Users className="size-10" />}
          title="This unit is vacant"
          action={hasSpace ? <Button onClick={() => setModal('assign')}><UserPlus className="size-4" /> Assign tenant</Button> : undefined}
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {current.map((o) => (
            <Card key={o.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <Link to={`/app/tenants/${o.tenant.id}`} className="font-medium text-brand-700 underline">{o.tenant.full_name}</Link>
                <Button variant="danger" className="min-h-8 px-2 py-1 text-xs" onClick={() => setMovingOut(o)}><LogOut className="size-3.5" /> Move out</Button>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <div><dt className="text-xs text-slate-500">Moved in</dt><dd>{formatDate(o.move_in_date)}</dd></div>
                <div><dt className="text-xs text-slate-500">Expected out</dt><dd>{formatDate(o.expected_move_out_date)}</dd></div>
                <div><dt className="text-xs text-slate-500">Rent</dt><dd>{unit.unit_rent ? 'Shares the unit rent' : formatMoney(o.agreed_rent)}</dd></div>
                <div><dt className="text-xs text-slate-500">Due</dt><dd>{ordinal(unit.unit_rent ? unit.rent_due_day ?? 5 : o.rent_due_day)} of month</dd></div>
                <div><dt className="text-xs text-slate-500">Deposit agreed</dt><dd>{formatMoney(o.deposit_agreed)}</dd></div>
                <div><dt className="text-xs text-slate-500">Phone</dt><dd>{o.tenant.phone}</dd></div>
              </dl>
            </Card>
          ))}
        </div>
      )}

      <h2 className="mb-3 mt-8 font-semibold">Occupancy history</h2>
      {history.length === 0 ? (
        <p className="text-sm text-slate-500">No past tenants yet.</p>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr><th className="px-4 py-2">Tenant</th><th className="px-4 py-2">Moved in</th><th className="px-4 py-2">Moved out</th><th className="hidden px-4 py-2 text-right sm:table-cell">Rent</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-2"><Link to={`/app/tenants/${o.tenant.id}`} className="text-brand-700 underline">{o.tenant.full_name}</Link></td>
                  <td className="whitespace-nowrap px-4 py-2">{formatDate(o.move_in_date)}</td>
                  <td className="whitespace-nowrap px-4 py-2">{formatDate(o.move_out_date)}</td>
                  <td className="hidden px-4 py-2 text-right sm:table-cell">{formatMoney(o.agreed_rent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={modal === 'rent'} onClose={() => setModal(null)} title={`Monthly rent for ${unit.label}`}>
        <UnitRentForm unitId={unit.id} amount={unit.unit_rent ?? ''} dueDay={unit.rent_due_day ?? 5} onCancel={() => setModal(null)} onDone={() => { setModal(null); void reload() }} />
      </Modal>
      <Modal open={modal === 'edit'} onClose={() => setModal(null)} title="Edit unit">
        <UnitForm initial={unit} onCancel={() => setModal(null)} onSubmit={async (v) => { await updateUnit(unit.id, v); setModal(null); await reload() }} />
      </Modal>
      <Modal open={modal === 'assign'} onClose={() => setModal(null)} title={`Assign tenant to ${unit.label}`}>
        <AssignForm unitId={unit.id} onCancel={() => setModal(null)} onDone={() => { setModal(null); void reload() }} />
      </Modal>
      <Modal open={!!movingOut} onClose={() => setMovingOut(null)} title="Move out tenant">
        {movingOut && (
          <MoveOutForm occupancy={movingOut} tenantName={movingOut.tenant.full_name} onCancel={() => setMovingOut(null)} onDone={(id) => { setMovingOut(null); navigate(`/app/settlements/${id}`) }} />
        )}
      </Modal>
    </>
  )
}

function UnitRentForm({ unitId, amount: initialAmount, dueDay: initialDue, onDone, onCancel }: {
  unitId: string; amount: string; dueDay: number; onDone: () => void; onCancel: () => void
}) {
  const [amount, setAmount] = useState(initialAmount)
  const [dueDay, setDueDay] = useState(String(initialDue))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  return (
    <form className="space-y-4" noValidate onSubmit={async (e) => {
      e.preventDefault()
      setError(null)
      if (!/^\d{1,10}(\.\d{1,2})?$/.test(amount.trim()) || Number(amount) <= 0) return setError('Enter the monthly rent, like 10000')
      const day = Number(dueDay)
      if (!Number.isInteger(day) || day < 1 || day > 28) return setError('Due day must be 1 to 28')
      setSaving(true)
      try { await setUnitRent(unitId, amount.trim(), day); onDone() } catch (err) { setError(friendlyError(err)) } finally { setSaving(false) }
    }}>
      {error && <ErrorBanner message={error} />}
      <Field label="Monthly rent for the whole unit (₹)" htmlFor="ur-amount" hint="Everyone living here shares this as one bill. Applies to bills made from now on; edit older bills from Payments > Bills.">
        <Input id="ur-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <Field label="Rent due day of month" htmlFor="ur-due" hint="1 to 28. The bill for a month is made on the 1st of the next month.">
        <Input id="ur-due" type="number" min={1} max={28} inputMode="numeric" value={dueDay} onChange={(e) => setDueDay(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={saving}>Save</Button>
      </div>
    </form>
  )
}
