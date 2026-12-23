import { Link } from 'react-router'
import { Building2, CalendarClock, IndianRupee, DoorOpen, IdCard, ImageUp, Plus, ShieldCheck, UserCheck, Users, Wallet, Wrench } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/useAsync'
import { formatDate } from '../../lib/format'
import { getLandlordOverview } from '../../services/overview'
import { getMonthSummary } from '../../services/billing'
import { getAttentionSummary } from '../../services/maintenance'
import { addMonths, formatPeriod, monthStart } from '../../lib/money'
import { countPendingTenantLogins, listLandlordAccounts } from '../../services/access'
import { countPendingProofs } from '../../services/proofs'
import { countDocumentsToCheck } from '../../services/documents'
import { listUnitsNeedingRent } from '../../services/units'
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

function ActionCard({ to, icon, text, action }: { to: string; icon: ReactNode; text: string; action: string }) {
  return (
    <Link to={to} className="flex items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 hover:bg-amber-100">
      <span className="flex items-center gap-3">{icon}<span className="font-semibold text-amber-900">{text}</span></span>
      <span className="text-xs text-amber-900 underline">{action}</span>
    </Link>
  )
}

export default function Overview() {
  const { profile } = useAuth()
  const period = monthStart(todayISO())
  const { data, error, loading, reload } = useAsync(async () => {
    const [overview, money, attention, proofs, logins, landlords, documents, rentUnits] = await Promise.all([
      getLandlordOverview(), getMonthSummary(period), getAttentionSummary(), countPendingProofs(), countPendingTenantLogins(),
      profile?.is_app_owner ? listLandlordAccounts() : Promise.resolve([]), countDocumentsToCheck(), listUnitsNeedingRent(),
    ])
    return { ...overview, money, attention, rentUnits, approvals: { proofs, logins, documents, landlords: landlords.filter((l) => l.access_status === 'pending').length } }
  }, [period, profile?.is_app_owner])

  return (
    <>
      <PageHeader title={`Hello${profile?.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''}`} description="Your rentals at a glance." />
      {loading && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && (data.approvals.proofs > 0 || data.approvals.logins > 0 || data.approvals.landlords > 0 || data.approvals.documents > 0 || data.rentUnits.length > 0) && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.rentUnits.map((u) => (
            <ActionCard key={u.id} to={`/app/units/${u.id}`} icon={<IndianRupee className="size-5 text-amber-700" />} action="Confirm"
              text={`Confirm the total rent for ${u.label} (${u.active_occupants} tenants)`} />
          ))}
          {data.approvals.proofs > 0 && (
            <ActionCard to="/app/payments?tab=proofs" icon={<ImageUp className="size-5 text-amber-700" />} action="Check"
              text={`${data.approvals.proofs} payment ${data.approvals.proofs === 1 ? 'proof' : 'proofs'} to check`} />
          )}
          {data.approvals.logins > 0 && (
            <ActionCard to="/app/tenants?login=pending" icon={<UserCheck className="size-5 text-amber-700" />} action="Review"
              text={`${data.approvals.logins} tenant ${data.approvals.logins === 1 ? 'login' : 'logins'} waiting for approval`} />
          )}
          {data.approvals.documents > 0 && (
            <ActionCard to="/app/tenants?docs=pending" icon={<IdCard className="size-5 text-amber-700" />} action="Review"
              text={`${data.approvals.documents} ID ${data.approvals.documents === 1 ? 'document' : 'documents'} to check`} />
          )}
          {data.approvals.landlords > 0 && (
            <ActionCard to="/app/landlords" icon={<ShieldCheck className="size-5 text-amber-700" />} action="Review"
              text={`${data.approvals.landlords} new landlord ${data.approvals.landlords === 1 ? 'account' : 'accounts'} to approve`} />
          )}
        </div>
      )}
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
              {Number(data.money.rent_billed) === 0 && <p className="mt-3 text-xs text-slate-500">Rent for {formatPeriod(period)} is billed automatically on 1 {formatPeriod(addMonths(period, 1))}, due on the 5th.</p>}

            </Card>
          </div>
        </div>
      )}
    </>
  )
}
