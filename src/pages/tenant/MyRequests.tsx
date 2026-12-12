import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Plus, Wrench } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { formatDate } from '../../lib/format'
import { listTickets, ticketNo } from '../../services/maintenance'
import { listTenantOccupancies } from '../../services/occupancies'
import { Button, Card, EmptyState, ErrorBanner, Modal, PageHeader, Spinner } from '../../components/ui'
import { CATEGORY_LABEL, TenantTicketForm, TicketStatusBadge } from '../../components/maintenance'

/** Tenant: own maintenance requests (RLS returns only theirs). */
export default function MyRequests() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const { data, error, loading, reload } = useAsync(async () => {
    const [tickets, occs] = await Promise.all([listTickets(), listTenantOccupancies()])
    return { tickets, canRaise: occs.some((o) => o.status === 'active') }
  }, [])
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { tickets, canRaise } = data!
  return (
    <>
      <PageHeader title="Maintenance" description="Report a problem in your room and follow its progress."
        actions={canRaise && <Button onClick={() => setOpen(true)}><Plus className="size-4" /> Raise request</Button>} />
      {tickets.length === 0 ? (
        <EmptyState icon={<Wrench className="size-10" />} title="No requests yet"
          description={canRaise ? 'Something broken or not working? Tell your landlord here, with photos.' : 'You can raise requests while you have a current tenancy.'}
          action={canRaise ? <Button onClick={() => setOpen(true)}><Plus className="size-4" /> Raise request</Button> : undefined} />
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {tickets.map((t) => (
              <li key={t.id}>
                <Link to={`/portal/maintenance/${t.id}`} className="flex items-center justify-between gap-2 px-4 py-3 hover:bg-slate-50">
                  <span className="min-w-0"><span className="font-medium">{t.title}</span>
                    <span className="block text-xs text-slate-500">{ticketNo(t.ticket_number)} · {CATEGORY_LABEL[t.category]} · {formatDate(t.created_at)}</span></span>
                  <TicketStatusBadge status={t.status} />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Raise a maintenance request">
        <TenantTicketForm onCancel={() => setOpen(false)} onDone={(id) => navigate(`/portal/maintenance/${id}`)} />
      </Modal>
    </>
  )
}
