import { Link } from 'react-router'
import { Building2, CalendarClock, DoorOpen, Plus, Users, Wallet, Wrench } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/useAsync'
import { formatDate } from '../../lib/format'
import { getLandlordOverview } from '../../services/overview'
import { getMonthSummary } from '../../services/billing'
import { getAttentionSummary } from '../../services/maintenance'
import { formatPeriod, monthStart } from '../../lib/money'
import { formatMoney, todayISO } from '../../lib/format'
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
  const period = monthStart(todayISO())
  const { data, error, loading, reload } = useAsync(async () => {
    const [overview, money, attention] = await Promise.all([getLandlordOverview(), getMonthSummary(period), getAttentionSummary()])
    return { ...overview, money, attention }
  }, [period])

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

          {(data.attention.open_tickets > 0 || data.attention.unsettled_move_outs > 0) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {data.attention.open_tickets > 0 && (
                <Link to="/app/maintenance" className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm hover:bg-slate-50">
                  <span className="flex items-center gap-3"><Wrench className="size-5 text-slate-500" /><span><span className="font-semibold">{data.attention.open_tickets} open maintenance {data.attention.open_tickets === 1 ? 'request' : 'requests'}</span>{data.attention.urgent_tickets > 0 && <span className="block text-xs text-red-700">{data.attention.urgent_tickets} high priority or urgent</span>}</span></span>
                  <span className="text-xs text-brand-700 underline">Open</span>
                </Link>
              )}
              {data.attention.unsettled_move_outs > 0 && (
                <Link to="/app/payments?tab=deposits" className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 hover:bg-amber-100">
                  <span className="flex items-center gap-3"><DoorOpen className="size-5 text-amber-700" /><span className="font-semibold text-amber-900">{data.attention.unsettled_move_outs} deposit {data.attention.unsettled_move_outs === 1 ? 'settlement' : 'settlements'} to finish</span></span>
                  <span className="text-xs text-amber-900 underline">Settle</span>
                </Link>
              )}
            </div>
          )}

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
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-semibold"><Wallet className="size-4 text-slate-500" /> Money for {formatPeriod(period)}</h2>
                <Link to="/app/payments" className="text-xs text-brand-700 underline">Open bills</Link>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-xs text-slate-500">Collected this month</dt><dd className="text-lg font-semibold text-emerald-700">{formatMoney(data.money.collected)}</dd></div>
                <div><dt className="text-xs text-slate-500">Rent still due</dt><dd className="text-lg font-semibold">{formatMoney(data.money.rent_outstanding)}</dd><dd className="text-xs text-slate-500">of {formatMoney(data.money.rent_billed)} billed</dd></div>
                <div><dt className="text-xs text-slate-500">Utilities due</dt><dd className="text-lg font-semibold">{formatMoney(data.money.utilities_outstanding)}</dd></div>
                <div><dt className="text-xs text-slate-500">Overdue, all months</dt><dd className={`text-lg font-semibold ${Number(data.money.overdue_total) > 0 ? 'text-red-700' : ''}`}>{formatMoney(data.money.overdue_total)}</dd>{data.money.overdue_tenants > 0 && <dd className="text-xs text-slate-500">{data.money.overdue_tenants} tenant(s)</dd>}</div>
              </dl>
              {Number(data.money.rent_billed) === 0 && <p className="mt-3 text-xs text-amber-700">This month's rent has not been created yet. <Link to="/app/payments" className="underline">Create it</Link>.</p>}

            </Card>
          </div>
        </div>
      )}
    </>
  )
}
