import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Plus, Wrench } from 'lucide-react'
import { useAsync } from '../../../lib/useAsync'
import { formatDate, formatMoney } from '../../../lib/format'
import { METHOD_LABEL, sumMoney } from '../../../lib/money'
import type { TicketStatus } from '../../../lib/types'
import { listExpenses, listTickets, ticketNo, voidExpense } from '../../../services/maintenance'
import { Badge, Button, Card, cx, EmptyState, ErrorBanner, Modal, PageHeader, Select, Spinner } from '../../../components/ui'
import { ReasonForm } from '../../../components/forms/BillingForms'
import { CATEGORY_LABEL, ExpenseForm, LandlordTicketForm, OPEN_STATUSES, PriorityBadge, TicketStatusBadge } from '../../../components/maintenance'

type Tab = 'requests' | 'expenses'
const VIEWS: Record<string, { label: string; statuses?: TicketStatus[] }> = {
  open: { label: 'Not finished', statuses: OPEN_STATUSES },
  resolved: { label: 'Resolved', statuses: ['resolved'] },
  done: { label: 'Closed or cancelled', statuses: ['closed', 'cancelled'] },
  all: { label: 'All' },
}

export default function Maintenance() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab) || 'requests'
  const [modal, setModal] = useState<'ticket' | 'expense' | null>(null)
  const [refresh, setRefresh] = useState(0)
  const navigate = useNavigate()
  return (
    <>
      <PageHeader
        title="Maintenance"
        description="Requests from tenants and your own repair jobs."
        actions={tab === 'requests'
          ? <Button onClick={() => setModal('ticket')}><Plus className="size-4" /> New request</Button>
          : <Button onClick={() => setModal('expense')}><Plus className="size-4" /> Record expense</Button>}
      />
      <div role="tablist" className="mb-4 flex gap-1 border-b border-slate-200">
        {(['requests', 'expenses'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setParams({ tab: t })}
            className={cx('min-h-10 border-b-2 px-4 text-sm font-medium', tab === t ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-600 hover:text-slate-900')}>
            {t === 'requests' ? 'Requests' : 'Repair expenses'}
          </button>
        ))}
      </div>
      {tab === 'requests' ? <Requests view={params.get('view') ?? 'open'} setView={(v) => setParams({ tab, view: v })} /> : <Expenses refresh={refresh} />}
      <Modal open={modal === 'ticket'} onClose={() => setModal(null)} title="New maintenance request">
        <LandlordTicketForm onCancel={() => setModal(null)} onDone={(id) => navigate(`/app/maintenance/${id}`)} />
      </Modal>
      <Modal open={modal === 'expense'} onClose={() => setModal(null)} title="Record repair expense">
        <ExpenseForm onCancel={() => setModal(null)} onDone={() => { setModal(null); setRefresh((r) => r + 1) }} />
      </Modal>
    </>
  )
}

function Requests({ view, setView }: { view: string; setView: (v: string) => void }) {
  const { data, error, loading, reload } = useAsync(() => listTickets({ statuses: VIEWS[view]?.statuses }), [view])
  return (
    <>
      <div className="mb-3 flex items-center gap-2">
        <label htmlFor="mv" className="text-sm text-slate-600">Show</label>
        <Select id="mv" className="w-auto" value={view} onChange={(e) => setView(e.target.value)}>
          {Object.entries(VIEWS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
      </div>
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.length === 0 && <EmptyState icon={<Wrench className="size-10" />} title="No requests here" description="When a tenant reports a problem, it appears here." />}
      {data && data.length > 0 && (
        <Card>
          <ul className="divide-y divide-slate-100">
            {data.map((t) => (
              <li key={t.id}>
                <Link to={`/app/maintenance/${t.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-slate-50">
                  <span className="min-w-0">
                    <span className="font-medium text-slate-900">{t.title}</span>
                    <span className="block text-xs text-slate-500">{ticketNo(t.ticket_number)} · {CATEGORY_LABEL[t.category]} · {t.unit.property.name} {t.unit.label}{t.tenant ? ` · ${t.tenant.full_name}` : ''} · {formatDate(t.created_at)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5"><PriorityBadge priority={t.priority} /><TicketStatusBadge status={t.status} /></span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}

function Expenses({ refresh }: { refresh: number }) {
  const [voiding, setVoiding] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(() => listExpenses(), [refresh])
  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const rows = data ?? []
  if (rows.length === 0) return <EmptyState icon={<Wrench className="size-10" />} title="No repair expenses yet" description="Record what you pay plumbers, electricians and others." />
  return (
    <>
      <Card className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">What for</th><th className="hidden px-3 py-2 sm:table-cell">Where</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2" /></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((x) => (
              <tr key={x.id} className={x.status === 'void' ? 'text-slate-400' : ''}>
                <td className="whitespace-nowrap px-3 py-2">{formatDate(x.expense_date)}</td>
                <td className="px-3 py-2"><span className={x.status === 'void' ? 'line-through' : ''}>{x.description}</span>
                  <span className="block text-xs text-slate-500">{[x.vendor, METHOD_LABEL[x.method], x.reference].filter(Boolean).join(' · ')}{x.ticket && <> · <Link className="underline" to={`/app/maintenance/${x.ticket_id}`}>{ticketNo(x.ticket.ticket_number)}</Link></>}</span>
                  {x.status === 'void' && <span className="block text-xs">Void: {x.void_reason}</span>}</td>
                <td className="hidden px-3 py-2 sm:table-cell">{x.property.name}{x.unit ? ` ${x.unit.label}` : ''}</td>
                <td className={`whitespace-nowrap px-3 py-2 text-right ${x.status === 'void' ? 'line-through' : 'font-medium'}`}>{formatMoney(x.amount)}</td>
                <td className="px-3 py-2 text-right">{x.status === 'recorded' ? <button className="text-xs text-red-700 underline" onClick={() => setVoiding(x.id)}>Void</button> : <Badge>Void</Badge>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-medium"><tr><td className="px-3 py-2" colSpan={2}>Total spent</td><td className="hidden sm:table-cell" /><td className="whitespace-nowrap px-3 py-2 text-right">{formatMoney(sumMoney(rows.filter((r) => r.status === 'recorded').map((r) => r.amount)))}</td><td /></tr></tfoot>
        </table>
      </Card>
      <Modal open={!!voiding} onClose={() => setVoiding(null)} title="Void expense">
        {voiding && <ReasonForm intro="The expense stays in the list, crossed out, and stops counting in the total." label="Reason" submitLabel="Void expense" onCancel={() => setVoiding(null)} onSubmit={async (r) => { await voidExpense(voiding, r); setVoiding(null); await reload() }} />}
      </Modal>
    </>
  )
}
