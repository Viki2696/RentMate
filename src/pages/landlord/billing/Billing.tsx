import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ChevronLeft, ChevronRight, Download, FilePlus2, Gauge, Plus, Receipt, Wallet } from 'lucide-react'
import { useAsync } from '../../../lib/useAsync'
import { friendlyError } from '../../../lib/errors'
import { formatDate, formatMoney, todayISO } from '../../../lib/format'
import { addMonths, CHARGE_LABEL, formatPeriod, METHOD_LABEL, monthStart, receiptNo, sumMoney } from '../../../lib/money'
import {
  allocatePayment, chargeOwnerLabel, generateRent, getMonthSummary, listCharges, listDepositBalances, listMeters, listPayments, reversePayment, voidCharge,
  type ChargeRow, type MeterWithLast,
} from '../../../services/billing'
import { Badge, Button, Card, cx, EmptyState, ErrorBanner, Modal, PageHeader, Select, Spinner } from '../../../components/ui'
import { AddChargeForm, BalanceBadge, CreditForm, EditChargeForm, MeterForm, PaymentForm, ReadingForm, ReasonForm } from '../../../components/forms/BillingForms'
import { supabase } from '../../../lib/supabase'
import { unwrap } from '../../../lib/errors'
import { listUnsettledMoveOuts } from '../../../services/settlement'
import { RemindersTab } from './Reminders'
import { ProofsTab } from '../../../components/PaymentProofs'
import { csvMoney, downloadCsv, toCsv } from '../../../lib/csv'

type Tab = 'bills' | 'payments' | 'proofs' | 'reminders' | 'meters' | 'deposits'
const tabs: { id: Tab; label: string }[] = [
  { id: 'bills', label: 'Bills' },
  { id: 'payments', label: 'Payments' },
  { id: 'proofs', label: 'Payment proofs' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'meters', label: 'Meters' },
  { id: 'deposits', label: 'Deposits' },
]

export default function Billing() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab) || 'bills'
  const period = params.get('month') ?? monthStart(todayISO())
  const set = (patch: Record<string, string>) => setParams({ tab, month: period, ...patch })
  const navigate = useNavigate()
  const [modal, setModal] = useState<'payment' | 'charge' | 'meter' | null>(null)
  const [refresh, setRefresh] = useState(0)
  const done = () => { setModal(null); setRefresh((n) => n + 1) }

  return (
    <>
      <PageHeader
        title="Payments & bills"
        description="Rent, electricity and water bills, money received, and deposits."
        actions={
          <>
            <Button variant="secondary" onClick={() => setModal('charge')}><FilePlus2 className="size-4" /> Add charge</Button>
            <Button onClick={() => setModal('payment')}><Wallet className="size-4" /> Record payment</Button>
          </>
        }
      />
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => set({ tab: t.id })}
            className={cx('min-h-10 shrink-0 border-b-2 px-4 text-sm font-medium', tab === t.id ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-600 hover:text-slate-900')}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'bills' && <BillsTab period={period} setPeriod={(m) => set({ month: m })} refresh={refresh} />}
      {tab === 'payments' && <PaymentsTab period={period} setPeriod={(m) => set({ month: m })} refresh={refresh} />}
      {tab === 'proofs' && <ProofsTab />}
      {tab === 'reminders' && <RemindersTab />}
      {tab === 'meters' && <MetersTab refresh={refresh} onAdd={() => setModal('meter')} />}
      {tab === 'deposits' && <DepositsTab />}

      <Modal open={modal === 'payment'} onClose={() => setModal(null)} title="Record payment">
        <PaymentForm onCancel={() => setModal(null)} onDone={(id) => { done(); navigate(`/app/receipts/${id}`) }} />
      </Modal>
      <Modal open={modal === 'charge'} onClose={() => setModal(null)} title="Add a charge">
        <AddChargeForm onCancel={() => setModal(null)} onDone={done} />
      </Modal>
      <Modal open={modal === 'meter'} onClose={() => setModal(null)} title="Add meter">
        <MeterForm onCancel={() => setModal(null)} onDone={done} />
      </Modal>
    </>
  )
}

function MonthPicker({ period, setPeriod }: { period: string; setPeriod: (p: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      <Button variant="ghost" className="px-2" aria-label="Previous month" onClick={() => setPeriod(addMonths(period, -1))}><ChevronLeft className="size-4" /></Button>
      <span className="min-w-24 text-center text-sm font-semibold">{formatPeriod(period)}</span>
      <Button variant="ghost" className="px-2" aria-label="Next month" onClick={() => setPeriod(addMonths(period, 1))}><ChevronRight className="size-4" /></Button>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'red' }) {
  return (
    <Card className="p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={cx('mt-1 text-lg font-semibold', tone === 'red' && 'text-red-700')}>{value}</p>
    </Card>
  )
}

function BillsTab({ period, setPeriod, refresh }: { period: string; setPeriod: (p: string) => void; refresh: number }) {
  const [filter, setFilter] = useState<'all' | 'unpaid' | 'overdue' | 'paid'>('all')
  const [generating, setGenerating] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [selected, setSelected] = useState<ChargeRow | null>(null)
  const [action, setAction] = useState<'void' | 'credit' | 'edit' | null>(null)
  const { data, error, loading, reload } = useAsync(
    async () => ({ charges: await listCharges({ period, includeVoid: true }), summary: await getMonthSummary(period) }),
    [period, refresh],
  )

  const rows = (data?.charges ?? []).filter((c) =>
    filter === 'all' ? true : filter === 'paid' ? c.payment_status === 'paid' : filter === 'overdue' ? c.payment_status === 'overdue' : ['due', 'part_paid', 'overdue'].includes(c.payment_status),
  )

  async function generate() {
    setNotice(null)
    setGenerating(true)
    try {
      const n = await generateRent(period)
      setNotice({ ok: true, text: n === 0 ? `Rent for ${formatPeriod(period)} was already created for everyone.` : `Created ${n} rent bill(s) for ${formatPeriod(period)}.` })
      await reload()
    } catch (e) {
      setNotice({ ok: false, text: friendlyError(e) })
    } finally {
      setGenerating(false)
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <MonthPicker period={period} setPeriod={setPeriod} />
        {period >= monthStart(todayISO()) && (
          <p className="text-xs text-slate-500">Rent for {formatPeriod(period)} is created automatically on 1 {formatPeriod(addMonths(period, 1))}, due on the 5th.</p>
        )}
        <div className="flex items-center gap-2">
          <Select aria-label="Filter bills" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} className="w-36">
            <option value="all">All bills</option>
            <option value="unpaid">Unpaid</option>
            <option value="overdue">Overdue</option>
            <option value="paid">Paid</option>
          </Select>
          {period < monthStart(todayISO())
            ? <Button onClick={generate} loading={generating} className="whitespace-nowrap"><Plus className="size-4" /> Create {formatPeriod(period)} rent</Button>
            : period === monthStart(todayISO()) && (
              <Button variant="secondary" onClick={generate} loading={generating} className="whitespace-nowrap" title="Only if you need this month's bills before the 1st, e.g. a tenant is leaving">
                <Plus className="size-4" /> Create {formatPeriod(period)} rent now
              </Button>
            )}
          <Button variant="secondary" aria-label="Download bills as CSV" disabled={rows.length === 0} onClick={() => downloadCsv(`rentmate-bills_${period.slice(0, 7)}`, toCsv(rows, [
            { header: 'Tenant', value: (r) => chargeOwnerLabel(r) }, { header: 'Bill', value: (r) => r.description || `${CHARGE_LABEL[r.charge_type]} ${formatPeriod(r.billing_period)}` },
            { header: 'Type', value: (r) => CHARGE_LABEL[r.charge_type] }, { header: 'Month', value: (r) => r.billing_period.slice(0, 7) },
            { header: 'Due date', value: (r) => r.due_date }, { header: 'Amount', value: (r) => csvMoney(r.amount) }, { header: 'Credited', value: (r) => csvMoney(r.credited) },
            { header: 'Paid', value: (r) => csvMoney(r.paid) }, { header: 'Unpaid', value: (r) => csvMoney(r.outstanding) }, { header: 'Status', value: (r) => r.payment_status },
          ]))}><Download className="size-4" /> CSV</Button>
        </div>
      </div>
      {notice && <div className="mb-3">{notice.ok ? <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{notice.text}</p> : <ErrorBanner message={notice.text} />}</div>}
      {data && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Rent billed" value={formatMoney(data.summary.rent_billed)} />
          <Stat label="Rent still due" value={formatMoney(data.summary.rent_outstanding)} />
          <Stat label="Utilities due" value={formatMoney(data.summary.utilities_outstanding)} />
          <Stat label="Overdue (all months)" value={formatMoney(data.summary.overdue_total)} tone={Number(data.summary.overdue_total) > 0 ? 'red' : undefined} />
        </div>
      )}
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && rows.length === 0 && (
        <EmptyState icon={<Receipt className="size-10" />} title={`No bills for ${formatPeriod(period)}`} description="Create this month's rent with one click. Electricity and water bills come from meter readings." />
      )}
      {rows.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Tenant</th><th className="px-3 py-2">Bill</th><th className="hidden px-3 py-2 sm:table-cell">Due</th>
                <th className="px-3 py-2 text-right">Amount</th><th className="hidden px-3 py-2 text-right sm:table-cell">Owes</th><th className="px-3 py-2">Status</th><th className="px-3 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((c) => (
                <tr key={c.charge_id} className={c.status === 'void' ? 'text-slate-400' : ''}>
                  <td className="px-3 py-2">{c.tenant || c.sharers.length === 1
                    ? <Link to={`/app/tenants/${c.tenant?.id ?? c.sharers[0].id}?tab=account`} className="text-brand-700 underline">{chargeOwnerLabel(c)}</Link>
                    : <Link to={`/app/units/${c.unit_id}`} className="text-brand-700 underline">{chargeOwnerLabel(c)}</Link>}</td>
                  <td className="px-3 py-2">{c.description || CHARGE_LABEL[c.charge_type]}{Number(c.credited) > 0 && <span className="block text-xs text-slate-500">credit {formatMoney(c.credited)}</span>}</td>
                  <td className="hidden whitespace-nowrap px-3 py-2 sm:table-cell">{formatDate(c.due_date)}</td>
                  <td className="px-3 py-2 text-right">{formatMoney(c.amount)}</td>
                  <td className="hidden px-3 py-2 text-right font-medium sm:table-cell">{formatMoney(c.outstanding)}</td>
                  <td className="px-3 py-2"><BalanceBadge status={c.payment_status} /></td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {c.status === 'posted' && (
                      <>
                        <button className="text-xs text-brand-700 underline" onClick={() => { setSelected(c); setAction('edit') }}>Edit</button>
                        {Number(c.outstanding) > 0 && <button className="ml-3 text-xs text-brand-700 underline" onClick={() => { setSelected(c); setAction('credit') }}>Credit</button>}
                        {Number(c.paid) === 0 && <button className="ml-3 text-xs text-red-700 underline" onClick={() => { setSelected(c); setAction('void') }}>Delete</button>}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-slate-50 text-sm font-medium">
              <tr>
                <td className="px-3 py-2" colSpan={3}>Total ({rows.filter((r) => r.status === 'posted').length} bills)</td>
                <td className="px-3 py-2 text-right">{formatMoney(sumMoney(rows.filter((r) => r.status === 'posted').map((r) => r.amount)))}</td>
                <td className="hidden px-3 py-2 text-right sm:table-cell">{formatMoney(sumMoney(rows.map((r) => r.outstanding)))}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </Card>
      )}
      <Modal open={action === 'edit'} onClose={() => setAction(null)} title="Edit bill">
        {selected && <EditChargeForm charge={selected} onCancel={() => setAction(null)} onDone={() => { setAction(null); void reload() }} />}
      </Modal>
      <Modal open={action === 'void'} onClose={() => setAction(null)} title="Delete bill">
        {selected && <ReasonForm intro={`Delete "${selected.description}" for ${chargeOwnerLabel(selected)}? It no longer counts as owed, and stays in the history marked Void.`} label="Reason" submitLabel="Delete bill" onCancel={() => setAction(null)} onSubmit={async (r) => { await voidCharge(selected.charge_id, r); setAction(null); await reload() }} />}
      </Modal>
      <Modal open={action === 'credit'} onClose={() => setAction(null)} title="Give a credit">
        {selected && <CreditForm chargeId={selected.charge_id} outstanding={selected.outstanding} onCancel={() => setAction(null)} onDone={() => { setAction(null); void reload() }} />}
      </Modal>
    </>
  )
}

function PaymentsTab({ period, setPeriod, refresh }: { period: string; setPeriod: (p: string) => void; refresh: number }) {
  const [reversing, setReversing] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(() => listPayments({ from: period, to: addMonths(period, 1) }), [period, refresh])
  const recorded = (data ?? []).filter((p) => p.status === 'recorded')
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <MonthPicker period={period} setPeriod={setPeriod} />
        <div className="flex items-center gap-3">
          <p className="text-sm text-slate-600">Received in {formatPeriod(period)}: <strong>{formatMoney(sumMoney(recorded.filter((p) => p.source === 'tenant').map((p) => p.amount)))}</strong></p>
          <Button variant="secondary" aria-label="Download payments as CSV" disabled={!data?.length} onClick={() => downloadCsv(`rentmate-payments_${period.slice(0, 7)}`, toCsv(data ?? [], [
            { header: 'Receipt', value: (p) => receiptNo(p.receipt_number) }, { header: 'Date', value: (p) => p.payment_date }, { header: 'Tenant', value: (p) => p.tenant.full_name },
            { header: 'Method', value: (p) => (p.source === 'deposit' ? 'From deposit' : METHOD_LABEL[p.method]) }, { header: 'Reference', value: (p) => p.reference },
            { header: 'Amount', value: (p) => csvMoney(p.amount) }, { header: 'Applied to bills', value: (p) => csvMoney(p.allocated) }, { header: 'Advance', value: (p) => csvMoney(p.unallocated) },
            { header: 'Status', value: (p) => p.status }, { header: 'Reversal reason', value: (p) => p.reversal_reason },
          ]))}><Download className="size-4" /> CSV</Button>
        </div>
      </div>
      {msg && <div className="mb-3"><ErrorBanner message={msg} /></div>}
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.length === 0 && <EmptyState icon={<Wallet className="size-10" />} title={`No payments in ${formatPeriod(period)}`} description="Record cash, UPI or bank payments as you receive them." />}
      {data && data.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr><th className="px-3 py-2">Receipt</th><th className="px-3 py-2">Tenant</th><th className="hidden px-3 py-2 sm:table-cell">Date</th><th className="hidden px-3 py-2 sm:table-cell">Method</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.map((p) => (
                <tr key={p.id} className={p.status === 'reversed' ? 'text-slate-400 line-through' : ''}>
                  <td className="px-3 py-2"><Link to={`/app/receipts/${p.id}`} className="text-brand-700 underline">{receiptNo(p.receipt_number)}</Link></td>
                  <td className="px-3 py-2">{p.tenant.full_name}</td>
                  <td className="hidden whitespace-nowrap px-3 py-2 sm:table-cell">{formatDate(p.payment_date)}</td>
                  <td className="hidden px-3 py-2 sm:table-cell">{p.source === 'deposit' ? 'From deposit' : METHOD_LABEL[p.method]}{p.reference && <span className="block text-xs text-slate-500">{p.reference}</span>}</td>
                  <td className="px-3 py-2 text-right">{formatMoney(p.amount)}{p.status === 'recorded' && Number(p.unallocated) > 0 && <span className="block text-xs text-amber-700 no-underline">{formatMoney(p.unallocated)} advance</span>}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {p.status === 'recorded' ? (
                      <>
                        {Number(p.unallocated) > 0 && <button className="text-xs text-brand-700 underline" onClick={async () => { setMsg(null); try { await allocatePayment(p.id); await reload() } catch (e) { setMsg(friendlyError(e)) } }}>Apply advance</button>}
                        {p.source === 'tenant' && <button className="ml-3 text-xs text-red-700 underline" onClick={() => setReversing(p.id)}>Reverse</button>}
                      </>
                    ) : <Badge>Reversed</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Modal open={!!reversing} onClose={() => setReversing(null)} title="Reverse payment">
        {reversing && <ReasonForm intro="Use this for a bounced cheque or a payment entered by mistake. The receipt stays in the history marked Reversed, and the bills it paid become unpaid again." label="Reason" submitLabel="Reverse payment" onCancel={() => setReversing(null)} onSubmit={async (r) => { await reversePayment(reversing, r); setReversing(null); await reload() }} />}
      </Modal>
    </>
  )
}

function MetersTab({ refresh, onAdd }: { refresh: number; onAdd: () => void }) {
  const [reading, setReading] = useState<MeterWithLast | null>(null)
  const { data, error, loading, reload } = useAsync(() => listMeters({ activeOnly: true }), [refresh])
  return (
    <>
      <div className="mb-4 flex justify-end"><Button variant="secondary" onClick={onAdd}><Plus className="size-4" /> Add meter</Button></div>
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.length === 0 && <EmptyState icon={<Gauge className="size-10" />} title="No meters yet" description="Add an electricity and a water meter for each tenant, with the rate per unit." action={<Button onClick={onAdd}><Plus className="size-4" /> Add meter</Button>} />}
      {data && data.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.map((m) => (
            <Card key={m.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium capitalize">{m.meter_type} <span className="font-normal text-slate-500">{m.meter_number}</span></p>
                  <p className="text-sm text-slate-600">{m.tenant.full_name} · {m.propertyName} {m.unitLabel}</p>
                </div>
                <Badge tone={m.meter_type === 'electricity' ? 'amber' : 'blue'}>₹{Number(m.rate)}/{m.unit_of_measure}</Badge>
              </div>
              <p className="mt-3 text-sm">Last reading: <strong>{m.last?.reading_value ?? m.initial_reading} {m.unit_of_measure}</strong> <span className="text-slate-500">on {formatDate(m.last?.reading_date ?? m.active_from)}</span></p>
              <Button className="mt-3 w-full" variant="secondary" onClick={() => setReading(m)}><Gauge className="size-4" /> Add reading</Button>
            </Card>
          ))}
        </div>
      )}
      <Modal open={!!reading} onClose={() => setReading(null)} title="Add meter reading">
        {reading && <ReadingForm meter={reading} onCancel={() => setReading(null)} onDone={() => { setReading(null); void reload() }} />}
      </Modal>
    </>
  )
}

function DepositsTab() {
  const pending = useAsync(() => listUnsettledMoveOuts(), [])
  return (
    <>
      {pending.data && pending.data.length > 0 && (
        <Card className="mb-4 p-4">
          <h2 className="mb-2 text-sm font-semibold">Moved out, deposit not settled</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {pending.data.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{o.tenant.full_name} <span className="text-slate-500">· {o.unit.property.name} {o.unit.label} · moved out {formatDate(o.move_out_date)}</span></span>
                <Link to={`/app/settlements/${o.id}`} className="text-brand-700 underline">Settle deposit</Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <DepositBalances />
    </>
  )
}

function DepositBalances() {
  const { data, error, loading, reload } = useAsync(async () => {
    const [balances, occs] = await Promise.all([
      listDepositBalances(),
      supabase.from('occupancies').select('id, status, tenant:tenants(id, full_name), unit:units(label, property:properties(name))').order('move_in_date', { ascending: false }),
    ])
    type O = { id: string; status: string; tenant: { id: string; full_name: string }; unit: { label: string; property: { name: string } } }
    const o = unwrap(occs) as unknown as O[]
    return o.filter((x) => x.status === 'active' || Number(balances.find((b) => b.occupancy_id === x.id)?.held ?? 0) !== 0)
      .map((x) => ({ ...x, bal: balances.find((b) => b.occupancy_id === x.id)! }))
  }, [])
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const rows = data ?? []
  return rows.length === 0 ? (
    <EmptyState title="No tenancies yet" description="Deposits appear here once tenants are assigned." />
  ) : (
    <Card className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs uppercase text-slate-500">
          <tr><th className="px-3 py-2">Tenant</th><th className="hidden px-3 py-2 sm:table-cell">Unit</th><th className="px-3 py-2 text-right">Agreed</th><th className="px-3 py-2 text-right">Held</th><th className="px-3 py-2" /></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => {
            const short = Number(r.bal.held) < Number(r.bal.deposit_agreed)
            return (
              <tr key={r.id}>
                <td className="px-3 py-2"><Link to={`/app/tenants/${r.tenant.id}?tab=account`} className="text-brand-700 underline">{r.tenant.full_name}</Link></td>
                <td className="hidden px-3 py-2 sm:table-cell">{r.unit.property.name} {r.unit.label}</td>
                <td className="px-3 py-2 text-right">{formatMoney(r.bal.deposit_agreed)}</td>
                <td className="px-3 py-2 text-right font-medium">{formatMoney(r.bal.held)}</td>
                <td className="px-3 py-2">{short && r.status === 'active' ? <Badge tone="amber">Not fully received</Badge> : r.status !== 'active' ? <Badge>Moved out</Badge> : <Badge tone="green">Received</Badge>}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot className="bg-slate-50 font-medium"><tr><td className="px-3 py-2">Total held</td><td className="hidden sm:table-cell" /><td /><td className="px-3 py-2 text-right">{formatMoney(sumMoney(rows.map((r) => r.bal.held)))}</td><td /></tr></tfoot>
      </table>
    </Card>
  )
}
