import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { ChevronLeft } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { formatDateTime } from '../../lib/format'
import { cancelMyTicket, getTicket, ticketNo } from '../../services/maintenance'
import { Button, Card, DetailList, ErrorBanner, Modal, PageHeader, Spinner } from '../../components/ui'
import { ReasonForm } from '../../components/forms/BillingForms'
import { AddPhotos, CATEGORY_LABEL, CommentBox, PhotoGrid, TicketStatusBadge, Timeline } from '../../components/maintenance'

export default function MyRequest() {
  const { ticketId = '' } = useParams()
  const [cancelling, setCancelling] = useState(false)
  const { data, error, loading, reload } = useAsync(() => getTicket(ticketId), [ticketId])
  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { ticket, events, photos } = data!
  const active = ['open', 'in_progress', 'on_hold'].includes(ticket.status)
  return (
    <>
      <Link to="/portal/maintenance" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ChevronLeft className="size-4" /> Maintenance</Link>
      <PageHeader title={ticket.title} description={<span className="flex items-center gap-2">{ticketNo(ticket.ticket_number)} <TicketStatusBadge status={ticket.status} /></span>}
        actions={ticket.status === 'open' && <Button variant="danger" onClick={() => setCancelling(true)}>Cancel request</Button>} />
      <div className="space-y-4">
        <Card className="p-4">
          <DetailList items={[
            ['Type', CATEGORY_LABEL[ticket.category]],
            ['Room', `${ticket.unit.property.name} · ${ticket.unit.label}`],
            ['Raised', formatDateTime(ticket.created_at)],
            ['Being handled by', ticket.assignee || null],
          ]} />
          {ticket.description && <p className="mt-4 whitespace-pre-wrap text-sm text-slate-700">{ticket.description}</p>}
          {ticket.resolution_note && <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900"><strong>What was done:</strong> {ticket.resolution_note}</p>}
        </Card>
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">Photos</h2>
          <PhotoGrid photos={photos} />
          {active && <AddPhotos ticketId={ticket.id} current={photos.length} onDone={reload} />}
        </Card>
        <Card className="p-4">
          <h2 className="mb-3 font-semibold">Updates</h2>
          <Timeline events={events} viewer="tenant" />
          {active ? <CommentBox ticketId={ticket.id} onDone={reload} /> : <p className="mt-3 text-xs text-slate-500">This request is finished. If the problem comes back, raise a new request or contact your landlord.</p>}
        </Card>
      </div>
      <Modal open={cancelling} onClose={() => setCancelling(false)} title="Cancel request">
        <ReasonForm intro="Cancel this request if it is no longer needed. It stays in your history." label="Reason" submitLabel="Cancel request"
          onCancel={() => setCancelling(false)} onSubmit={async (r) => { await cancelMyTicket(ticket.id, r); setCancelling(false); await reload() }} />
      </Modal>
    </>
  )
}
