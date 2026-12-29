import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { FilePlus2, Gauge, Plus, Wallet } from 'lucide-react'
import { useAsync } from '../lib/useAsync'
import { formatDate, formatMoney } from '../lib/format'
import { CHARGE_LABEL, formatPeriod, METHOD_LABEL, receiptNo, sumMoney } from '../lib/money'
import type { OccupancyWithUnit } from '../lib/types'
import {
  getDepositBalance, listCharges, listDepositTransactions, listMeters, listPayments, voidCharge, type ChargeRow, type MeterWithLast,
} from '../services/billing'
import { Badge, Button, Card, ErrorBanner, Modal, Spinner } from './ui'
import { DepositCard } from './DepositCard'
import { AddChargeForm, BalanceBadge, EditChargeForm, MeterForm, PaymentForm, ReadingForm, ReasonForm } from './forms/BillingForms'

/** Landlord view of one tenant's money: bills, payments, deposit and meters. */
export function TenantAccount({ tenantId, current, onTenancyChanged }: { tenantId: string; current?: OccupancyWithUnit; onTenancyChanged?: () => void }) {
  const navigate = useNavigate()
  const [modal, setModal] = useState<'payment' | 'charge' | 'meter' | null>(null)
  const [reading, setReading] = useState<MeterWithLast | null>(null)
  const [fixing, setFixing] = useState<{ charge: ChargeRow; mode: 'edit' | 'delete' } | null>(null)
  const { data, error, loading, reload } = useAsync(async () => {
    const [charges, payments, meters, deposit, depositTxns] = await Promise.all([
      listCharges({ tenantId }),
      listPayments({ tenantId }),
      listMeters({ tenantId, activeOnly: true }),
      current ? getDepositBalance(current.id) : Promise.resolve(null),
      current ? listDepositTransactions(current.id) : Promise.resolve([]),
    ])
    return { charges, payments, meters, deposit, depositTxns }
  }, [tenantId, current?.id])
  const done = () => { setModal(null); void reload() }

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { charges, payments, meters, deposit, depositTxns } = data!
  const unpaid = charges.filter((c) => Number(c.outstanding) > 0)
  const owed = sumMoney(unpaid.map((c) => c.outstanding))
  const advance = sumMoney(payments.filter((p) => p.status === 'recorded').map((p) => p.unallocated))

  return (
    <section aria-labelledby="account-h" className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="account-h" className="font-semibold">Account</h2>
        <div className="flex flex-wrap gap-2">
          {current && <Button variant="secondary" onClick={() => setModal('charge')}><FilePlus2 className="size-4" /> Add charge</Button>}
          <Button onClick={() => setModal('payment')}><Wallet className="size-4" /> Record payment</Button>
        </div>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Card className="p-3"><p className="text-xs uppercase text-slate-500">Owes now</p><p className={`text-lg font-semibold ${Number(owed) > 0 ? 'text-red-700' : ''}`}>{formatMoney(owed)}</p></Card>
        <Card className="p-3"><p className="text-xs uppercase text-slate-500">Advance paid</p><p className="text-lg font-semibold">{formatMoney(advance)}</p></Card>
        {deposit && <Card className="p-3"><p className="text-xs uppercase text-slate-500">Deposit held</p><p className="text-lg font-semibold">{formatMoney(deposit.held)}<span className="text-xs font-normal text-slate-500"> of {formatMoney(deposit.deposit_agreed)}</span></p></Card>}
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card className="p-4">
          <h3 className="mb-2 text-sm font-semibold">Unpaid bills</h3>
          {unpaid.length === 0 ? <p className="text-sm text-slate-500">All paid up.</p> : (
            <ul className="divide-y divide-slate-100 text-sm">
              {unpaid.map((c) => (
                <li key={c.charge_id} className="flex items-center justify-between gap-2 py-2">
                  <span>{c.description || `${CHARGE_LABEL[c.charge_type]} ${formatPeriod(c.billing_period)}`}<span className="block text-xs text-slate-500">Due {formatDate(c.due_date)}</span></span>
                  <span className="flex flex-col items-end gap-1">
                    <span className="flex items-center gap-2"><span className="font-medium">{formatMoney(c.outstanding)}</span><BalanceBadge status={c.payment_status} /></span>
                    <span className="flex gap-3 text-xs">
                      <button type="button" className="text-brand-700 underline" onClick={() => setFixing({ charge: c, mode: 'edit' })}>Edit</button>
                      {Number(c.paid) === 0 && <button type="button" className="text-red-700 underline" onClick={() => setFixing({ charge: c, mode: 'delete' })}>Delete</button>}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <Link to="/app/payments?tab=bills" className="mt-2 inline-block text-xs text-brand-700 underline">All bills</Link>
        </Card>

        <Card className="p-4">
          <h3 className="mb-2 text-sm font-semibold">Payments</h3>
          {payments.length === 0 ? <p className="text-sm text-slate-500">No payments recorded yet.</p> : (
            <ul className="divide-y divide-slate-100 text-sm">
              {payments.slice(0, 6).map((p) => (
                <li key={p.id} className={`flex items-center justify-between gap-2 py-2 ${p.status === 'reversed' ? 'text-slate-400 line-through' : ''}`}>
                  <Link to={`/app/receipts/${p.id}`} className="text-brand-700 underline">{receiptNo(p.receipt_number)}</Link>
                  <span className="text-slate-600">{formatDate(p.payment_date)} · {p.source === 'deposit' ? 'From deposit' : METHOD_LABEL[p.method]}</span>
                  <span className="font-medium">{formatMoney(p.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {current && deposit && (
          <DepositCard
            occupancyId={current.id} agreed={deposit.deposit_agreed} held={deposit.held} txns={depositTxns}
            onChanged={() => { void reload(); onTenancyChanged?.() }}
          />
        )}

        {current && (
          <Card className="p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Meters</h3>
              <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={() => setModal('meter')}><Plus className="size-3.5" /> Add meter</Button>
            </div>
            {meters.length === 0 ? <p className="text-sm text-slate-500">No meters. Add an electricity and a water meter to bill by reading.</p> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {meters.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-2 py-2">
                    <span><span className="capitalize">{m.meter_type}</span> <Badge>₹{Number(m.rate)}/{m.unit_of_measure}</Badge><span className="block text-xs normal-case text-slate-500">Last {m.last?.reading_value ?? m.initial_reading} on {formatDate(m.last?.reading_date ?? m.active_from)}</span></span>
                    <Button variant="secondary" className="min-h-8 px-2 text-xs" onClick={() => setReading(m)}><Gauge className="size-3.5" /> Reading</Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
      </div>

      <Modal open={modal === 'payment'} onClose={() => setModal(null)} title="Record payment">
        <PaymentForm tenantId={tenantId} onCancel={() => setModal(null)} onDone={(id) => { done(); navigate(`/app/receipts/${id}`) }} />
      </Modal>
      <Modal open={modal === 'charge'} onClose={() => setModal(null)} title="Add a charge">
        {current && <AddChargeForm occupancyId={current.id} onCancel={() => setModal(null)} onDone={done} />}
      </Modal>
      <Modal open={modal === 'meter'} onClose={() => setModal(null)} title="Add meter">
        {current && <MeterForm occupancyId={current.id} moveInDate={current.move_in_date} onCancel={() => setModal(null)} onDone={done} />}
      </Modal>
      <Modal open={!!reading} onClose={() => setReading(null)} title="Add meter reading">
        {reading && <ReadingForm meter={reading} onCancel={() => setReading(null)} onDone={() => { setReading(null); void reload() }} />}
      </Modal>
      <Modal open={fixing?.mode === 'edit'} onClose={() => setFixing(null)} title="Edit bill">
        {fixing && <EditChargeForm charge={fixing.charge} onCancel={() => setFixing(null)} onDone={() => { setFixing(null); void reload() }} />}
      </Modal>
      <Modal open={fixing?.mode === 'delete'} onClose={() => setFixing(null)} title="Delete bill">
        {fixing && <ReasonForm intro={`Delete "${fixing.charge.description}"? It no longer counts as owed, and stays in the history marked Void.`} label="Reason" submitLabel="Delete bill" onCancel={() => setFixing(null)} onSubmit={async (r) => { await voidCharge(fixing.charge.charge_id, r); setFixing(null); await reload() }} />}
      </Modal>
    </section>
  )
}
