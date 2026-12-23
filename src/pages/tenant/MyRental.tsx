import { Link } from 'react-router'
import { Home, Phone } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { formatDate, formatMoney, ordinal } from '../../lib/format'
import { listTenantOccupancies } from '../../services/occupancies'
import { getMyLandlordContacts, getMyTenantProfile } from '../../services/tenantPortal'
import { Card, DetailList, EmptyState, ErrorBanner, PageHeader, Spinner, StatusBadge } from '../../components/ui'

/** Tenant home. Every query here is limited by RLS to the signed-in tenant's own rows. */
export default function MyRental() {
  const { data, error, loading, reload } = useAsync(async () => {
    const [me, occupancies, landlords] = await Promise.all([getMyTenantProfile(), listTenantOccupancies(), getMyLandlordContacts()])
    return { me, occupancies, landlords }
  }, [])

  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { me, occupancies, landlords } = data!
  const current = occupancies.find((o) => o.status === 'active')
  const past = occupancies.filter((o) => o.status !== 'active')

  return (
    <>
      <PageHeader title={`Hi${me ? `, ${me.full_name.split(' ')[0]}` : ''}`} description="Your rental details." />
      {!current ? (
        <EmptyState icon={<Home className="size-10" />} title="No active tenancy" description="Your landlord has not assigned you to a unit yet, or your tenancy has ended." />
      ) : (
        <Card className="mb-6 p-4">
          <h2 className="mb-3 font-semibold">{current.unit.property.name} · {current.unit.label}</h2>
          <DetailList
            items={[
              ['Address', current.unit.property.address],
              ['Moved in', formatDate(current.move_in_date)],
              ['Monthly rent', current.unit.unit_rent
                ? `${formatMoney(current.unit.unit_rent)} for the whole room, one shared bill for everyone living here`
                : formatMoney(current.agreed_rent)],
              ['Rent due', `${ordinal(current.unit.unit_rent ? current.unit.rent_due_day ?? 5 : current.rent_due_day)} of the next month (billed after each month)`],
              ['Deposit agreed', formatMoney(current.deposit_agreed)],
              ['Expected move-out', formatDate(current.expected_move_out_date)],
            ]}
          />
        </Card>
      )}
      {landlords.length > 0 && (
        <Card className="mb-6 p-4">
          <h2 className="mb-2 font-semibold">Landlord contact</h2>
          {landlords.map((l) => (
            <p key={l.landlord_id} className="flex items-center gap-2 text-sm">
              {l.full_name || 'Your landlord'}
              {l.phone && <a href={`tel:${l.phone}`} className="inline-flex items-center gap-1 text-brand-700 underline"><Phone className="size-3.5" />{l.phone}</a>}
            </p>
          ))}
        </Card>
      )}
      {past.length > 0 && (
        <>
          <h2 className="mb-3 font-semibold">Previous tenancies</h2>
          <Card>
            <ul className="divide-y divide-slate-100 text-sm">
              {past.map((o) => (
                <li key={o.id} className="flex flex-wrap justify-between gap-2 px-4 py-2">
                  <span>{o.unit.property.name} · {o.unit.label}</span>
                  <span className="flex items-center gap-2 text-slate-600">{formatDate(o.move_in_date)} – {formatDate(o.move_out_date)} <StatusBadge status={o.status} /> <Link to={`/portal/settlement/${o.id}`} className="text-xs text-brand-700 underline">Move-out statement</Link></span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </>
  )
}
