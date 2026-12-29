import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { CheckCircle2, ChevronLeft, CircleAlert, Gauge, Plus, Printer, Undo2 } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { formatDate, formatMoney } from '../../lib/format'
import { DEDUCTION_LABEL } from '../../lib/money'
import { closeMeter, listDepositTransactions, listMeters, type MeterWithLast } from '../../services/billing'
import { getSettlement, getSettlementPreview, getTenancyHeader, listDeductions, withdrawDeduction } from '../../services/settlement'
import { Badge, Button, Card, ErrorBanner, Modal, PageHeader, Spinner } from '../../components/ui'
import { ReadingForm } from '../../components/forms/BillingForms'
import { ApproveForm, DeductionForm, RefundForm } from '../../components/forms/SettlementForms'
import { DepositCard } from '../../components/DepositCard'
import { SettlementStatement } from '../../components/SettlementStatement'

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <Card className="p-4">
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        {done ? <CheckCircle2 className="size-5 text-green-700" aria-label="Done" /> : <span className="flex size-5 items-center justify-center rounded-full bg-slate-200 text-xs">{n}</span>}
        {title}
      </h2>
      {children}
    </Card>
  )
}

/** Landlord: settle a moved-out tenant's deposit, step by step (BRD 5.4). */
export default function Settlement() {
  const { occupancyId = '' } = useParams()
  const [modal, setModal] = useState<'deduction' | 'approve' | 'refund' | null>(null)
  const [reading, setReading] = useState<MeterWithLast | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(async () => {
    const [tenancy, preview, deductions, meters, settlement, depositTxns] = await Promise.all([
      getTenancyHeader(occupancyId),
      getSettlementPreview(occupancyId),
      listDeductions(occupancyId),
      listMeters({ occupancyId, activeOnly: true }),
      getSettlement(occupancyId),
      listDepositTransactions(occupancyId),
    ])
    return { tenancy, preview, deductions, meters, settlement, depositTxns }
  }, [occupancyId])

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { tenancy, preview, deductions, meters, settlement, depositTxns } = data!
  const refund = settlement?.refund_txn_id ? depositTxns.find((d) => d.id === settlement.refund_txn_id) ?? null : null
  const back = <Link to={`/app/tenants/${tenancy.tenant.id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900 print:hidden"><ChevronLeft className="size-4" /> {tenancy.tenant.full_name}</Link>

  async function run(fn: () => Promise<unknown>) {
    setActionError(null)
    try {
      await fn()
      await reload()
    } catch (e) {
      setActionError(friendlyError(e))
    }
  }
  const done = () => { setModal(null); void reload() }

  if (tenancy.status !== 'vacated')
    return (
      <>
        {back}
        <PageHeader title="Deposit settlement" />
        <Card className="p-4 text-sm">Record the move-out first. Open the tenant and choose <strong>Move out</strong>; you will come back here to settle the deposit.</Card>
      </>
    )

  if (settlement)
    return (
      <>
        {back}
        <PageHeader
          title="Deposit settlement"
          description={`${tenancy.tenant.full_name} · moved out ${formatDate(tenancy.move_out_date)}`}
          actions={
            <span className="flex gap-2 print:hidden">
              {settlement.status === 'refund_pending' && <Button onClick={() => setModal('refund')}>Record refund paid</Button>}
              <Button variant="secondary" onClick={() => window.print()}><Printer className="size-4" /> Print / save PDF</Button>
            </span>
          }
        />
        <div className="mx-auto max-w-2xl">
          <SettlementStatement tenancy={tenancy} preview={preview} settlement={settlement} refund={refund} />
        </div>
        <Modal open={modal === 'refund'} onClose={() => setModal(null)} title="Record refund">
          <RefundForm settlementId={settlement.id} amount={settlement.refund_due} onCancel={() => setModal(null)} onDone={done} />
        </Modal>
      </>
    )

  const active = deductions.filter((d) => d.status === 'proposed')
  const withdrawn = deductions.filter((d) => d.status === 'withdrawn')
  return (
    <>
      {back}
      <PageHeader title="Settle deposit" description={`${tenancy.tenant.full_name} · ${tenancy.unit.property.name} ${tenancy.unit.label} · moved out ${formatDate(tenancy.move_out_date)}`} />
      {actionError && <div className="mb-4"><ErrorBanner message={actionError} /></div>}

      <div className="grid gap-4 lg:grid-cols-[1fr_minmax(0,28rem)]">
        <div className="space-y-4">
          <Step n={1} title="Final meter readings" done={meters.length === 0}>
            {meters.length === 0 ? <p className="text-sm text-slate-600">All meters are closed.</p> : (
              <>
                <p className="mb-2 text-sm text-slate-600">Enter the reading on the move-out day (this creates the last utility bill), then close the meter.</p>
                <ul className="divide-y divide-slate-100 text-sm">
                  {meters.map((m) => (
                    <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span><span className="capitalize">{m.meter_type}</span> {m.meter_number}<span className="block text-xs text-slate-500">Last {m.last?.reading_value ?? m.initial_reading} {m.unit_of_measure} on {formatDate(m.last?.reading_date ?? m.active_from)}</span></span>
                      <span className="flex gap-2">
                        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={() => setReading(m)}><Gauge className="size-3.5" /> Final reading</Button>
                        <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={() => run(() => closeMeter(m.id, tenancy.move_out_date!))}>Close meter</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Step>

          <Step n={2} title="Unpaid bills" done={preview.unpaid_total === 0}>
            {preview.unpaid_charges.length === 0 ? <p className="text-sm text-slate-600">No unpaid bills.</p> : (
              <p className="text-sm text-slate-600">{preview.unpaid_charges.length} unpaid {preview.unpaid_charges.length === 1 ? 'bill' : 'bills'} totalling <strong>{formatMoney(preview.unpaid_total)}</strong>. They are paid from the deposit when you approve.</p>
            )}
            {preview.advance_unallocated > 0 && (
              <p className="mt-2 flex gap-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900"><CircleAlert className="size-4 shrink-0" /> The tenant has {formatMoney(preview.advance_unallocated)} paid in advance that is not applied to any bill. Apply it on <Link to="/app/payments?tab=payments" className="underline">Payments</Link> first.</p>
            )}
          </Step>

          <Step n={3} title="Deposit received" done={false}>
            <p className="mb-2 text-sm text-slate-600">Check this is right. It cannot be changed after you approve.</p>
            <DepositCard bare agreedLocked occupancyId={occupancyId} agreed={preview.deposit_agreed} held={preview.deposit_held} txns={depositTxns} onChanged={() => void reload()} />
          </Step>

          <Step n={4} title="Deductions" done={false}>
            {active.length === 0 ? <p className="mb-2 text-sm text-slate-600">No deductions. Add one for damage, cleaning or missing items, with a reason.</p> : (
              <ul className="mb-2 divide-y divide-slate-100 text-sm">
                {active.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2 py-2">
                    <span><Badge>{DEDUCTION_LABEL[d.category]}</Badge> {d.reason}{d.evidence_note && <span className="block text-xs text-slate-500">Evidence: {d.evidence_note}</span>}</span>
                    <span className="flex items-center gap-2 whitespace-nowrap"><strong>{formatMoney(d.amount)}</strong><button className="text-xs text-red-700 underline" onClick={() => run(() => withdrawDeduction(d.id))}><Undo2 className="inline size-3" /> Remove</button></span>
                  </li>
                ))}
              </ul>
            )}
            {withdrawn.length > 0 && <p className="mb-2 text-xs text-slate-500">{withdrawn.length} removed {withdrawn.length === 1 ? 'deduction is' : 'deductions are'} kept in the history.</p>}
            <Button variant="secondary" onClick={() => setModal('deduction')}><Plus className="size-4" /> Add deduction</Button>
          </Step>
        </div>

        <div className="space-y-3">
          <SettlementStatement tenancy={tenancy} preview={preview} settlement={null} />
          {preview.open_meters > 0 && <p className="text-sm text-amber-800">Close the meters (step 1) before approving.</p>}
          <Button className="w-full" disabled={preview.open_meters > 0} onClick={() => setModal('approve')}>Approve settlement</Button>
        </div>
      </div>

      <Modal open={modal === 'deduction'} onClose={() => setModal(null)} title="Add deduction">
        <DeductionForm occupancyId={occupancyId} onCancel={() => setModal(null)} onDone={done} />
      </Modal>
      <Modal open={modal === 'approve'} onClose={() => setModal(null)} title="Approve settlement">
        <ApproveForm occupancyId={occupancyId} tenantName={tenancy.tenant.full_name} refundDue={preview.refund_due} tenantPayable={preview.tenant_payable} onCancel={() => setModal(null)} onDone={done} />
      </Modal>
      <Modal open={!!reading} onClose={() => setReading(null)} title="Final meter reading">
        {reading && <ReadingForm meter={reading} defaultDate={tenancy.move_out_date ?? undefined} onCancel={() => setReading(null)} onDone={() => { setReading(null); void reload() }} />}
      </Modal>
    </>
  )
}
