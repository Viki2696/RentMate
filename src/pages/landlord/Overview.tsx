import { Link } from 'react-router'
import { Building2, CalendarClock, DoorOpen, Plus, Users, Wallet, Wrench } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/useAsync'
import { formatDate } from '../../lib/format'
import { getLandlordOverview } from '../../services/overview'
import { Card, EmptyState, ErrorBanner, PageHeader, Spinner } from '../../components/ui'

function Stat({ label, value, sub, icon }: { label: string; value: ReactNode; sub?: string; icon: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between text-slate-500">
        <span className="text-xs font-medium uppercase tracking-wide">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-2xl font-semibold text-slate-900">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
    </Card>
  )
}

export default function Overview() {
  const { profile } = useAuth()
  const { data, error, loading, reload } = useAsync(getLandlordOverview, [])

  return (
    <>
      <PageHeader title={`Hello${profile?.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''}`} description="Your rentals at a glance." />
      {loading && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.properties === 0 && (
        <EmptyState
          icon={<Building2 className="size-10" />}
          title="Add your first property"
          description="Start by adding a house, then its rooms or units, then your tenants."
          action={<Link to="/app/properties?new=1" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-800"><Plus className="size-4" /> Add property</Link>}
        />
      )}
      {data && data.properties > 0 && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Properties" value={data.properties} sub={`${data.units} units`} icon={<Building2 className="size-4" />} />
            <Stat label="Occupied units" value={`${data.occupiedUnits}/${data.units}`} sub={`${data.vacantUnits} vacant`} icon={<DoorOpen className="size-4" />} />
            <Stat label="Places filled" value={`${data.bedsFilled}/${data.bedsTotal}`} sub="Across shared units" icon={<Users className="size-4" />} />
            <Stat label="Active tenants" value={data.activeTenants} icon={<Users className="size-4" />} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-4">
              <h2 className="flex items-center gap-2 font-semibold"><CalendarClock className="size-4 text-slate-500" /> Move-outs in the next 30 days</h2>
              {data.upcomingMoveOuts.length === 0 ? (
                <p className="mt-3 text-sm text-slate-500">None planned. Set an expected move-out date on a tenancy to see it here.</p>
              ) : (
                <ul className="mt-3 divide-y divide-slate-100">
                  {data.upcomingMoveOuts.map((m) => (
                    <li key={m.id} className="flex justify-between gap-3 py-2 text-sm">
                      <span>{m.tenant} <span className="text-slate-500">· {m.property} {m.unit}</span></span>
                      <span className="shrink-0 font-medium">{formatDate(m.date)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="p-4">
              <h2 className="font-semibold">Coming next</h2>
              <ul className="mt-3 space-y-2 text-sm text-slate-600">
                <li className="flex gap-2"><Wallet className="size-4 shrink-0 text-slate-400" /> Rent collected, due and overdue (Phase 2)</li>
                <li className="flex gap-2"><Wallet className="size-4 shrink-0 text-slate-400" /> Electricity and water dues (Phase 2)</li>
                <li className="flex gap-2"><Wrench className="size-4 shrink-0 text-slate-400" /> Open maintenance tickets (Phase 4)</li>
              </ul>
            </Card>
          </div>
        </div>
      )}
    </>
  )
}
