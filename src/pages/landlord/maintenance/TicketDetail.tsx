import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { ChevronLeft, Plus } from 'lucide-react'
import { useAsync } from '../../../lib/useAsync'
import { formatDate, formatDateTime, formatMoney } from '../../../lib/format'
import { sumMoney } from '../../../lib/money'
import { getTicket, listExpenses, ticketNo } from '../../../services/maintenance'
import { Button, Card, DetailList, ErrorBanner, Modal, PageHeader, Spinner } from '../../../components/ui'
import { AddPhotos, CATEGORY_LABEL, CommentBox, ExpenseForm, ManageTicketForm, PhotoGrid, PriorityBadge, TicketStatusBadge, Timeline } from '../../../components/maintenance'

export default function TicketDetail() {
  const { ticketId = '' } = useParams()
  const [expenseOpen, setExpenseOpen] = useState(false)
  const { data, error, loading, reload } = useAsync(async () => {
    const [t, expenses] = await Promise.all([getTicket(ticketId), listExpenses({ ticketId })])
    return { ...t, expenses }
  }, [ticketId])
  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { ticket, events, photos, expenses } = data!
  const finished = ticket.status === 'closed' || ticket.status === 'cancelled'
  const spent = sumMoney(expenses.filter((x) => x.status === 'recorded').map((x) => x.amount))
  return (
    <>
      <Link to="/app/maintenance" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ChevronLeft className="size-4" /> Maintenance</Link>
      <PageHeader title={ticket.title} description={<span className="flex flex-wrap items-center gap-2">{ticketNo(ticket.ticket_number)} <TicketStatusBadge status={ticket.status} /><PriorityBadge priority={ticket.priority} /></span>} />
      <div className="grid gap-4 lg:grid-cols-[1fr_minmax(0,24rem)]">
        <div className="space-y-4">
          <Card className="p-4">
            <DetailList items={[
              ['Type', CATEGORY_LABEL[ticket.category]],
              ['Unit', `${ticket.unit.property.name} · ${ticket.unit.label}`],
              ['Tenant', ticket.tenant ? <Link key="t" to={`/app/tenants/${ticket.tenant.id}`} className="text-brand-700 underline">{ticket.tenant.full_name}</Link> : 'Private (not shared with a tenant)'],
              ['Raised', formatDateTime(ticket.created_at)],
              ['Resolved', ticket.resolved_at ? formatDateTime(ticket.resolved_at) : null],
            ]} />
            {ticket.description && <p className="mt-4 whitespace-pre-wrap text-sm text-slate-700">{ticket.description}</p>}
          </Card>
          <Card className="p-4">
            <h2 className="mb-2 font-semibold">Photos</h2>
            <PhotoGrid photos={photos} />
            {!finished && <AddPhotos ticketId={ticket.id} current={photos.length} onDone={reload} />}
          </Card>
          <Card className="p-4">
            <h2 className="mb-3 font-semibold">History and replies</h2>
            <Timeline events={events} viewer="landlord" />
            {!finished && <CommentBox ticketId={ticket.id} onDone={reload} />}
          </Card>
        </div>
        <div className="space-y-4">
          <Card className="p-4">
            <h2 className="mb-3 font-semibold">Manage</h2>
            {finished ? <p className="text-sm text-slate-600">This request is {ticket.status} and can no longer be changed.{ticket.resolution_note && <><br />Resolution: {ticket.resolution_note}</>}</p>
              : <ManageTicketForm key={ticket.updated_at} ticket={ticket} onDone={reload} />}
          </Card>
          <Card className="p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-semibold">Repair cost</h2>
              <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={() => setExpenseOpen(true)}><Plus className="size-3.5" /> Add expense</Button>
            </div>
            {expenses.length === 0 ? <p className="text-sm text-slate-500">No expenses recorded. Only you can see these.</p> : (
              <>
                <ul className="divide-y divide-slate-100 text-sm">
                  {expenses.map((x) => (
                    <li key={x.id} className={`flex justify-between gap-2 py-1.5 ${x.status === 'void' ? 'text-slate-400 line-through' : ''}`}>
                      <span>{x.description}<span className="block text-xs text-slate-500">{formatDate(x.expense_date)}{x.vendor ? ` · ${x.vendor}` : ''}</span></span>
                      <span className="whitespace-nowrap font-medium">{formatMoney(x.amount)}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-sm">Total: <strong>{formatMoney(spent)}</strong></p>
              </>
            )}
          </Card>
        </div>
      </div>
      <Modal open={expenseOpen} onClose={() => setExpenseOpen(false)} title="Record repair expense">
        <ExpenseForm ticket={ticket} onCancel={() => setExpenseOpen(false)} onDone={() => { setExpenseOpen(false); void reload() }} />
      </Modal>
    </>
  )
}
