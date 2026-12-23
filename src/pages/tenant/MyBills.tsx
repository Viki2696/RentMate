import { useState } from 'react'
import { Link } from 'react-router'
import { Download, Gauge, ImageUp, Receipt } from 'lucide-react'
import { SendProofForm } from '../../components/PaymentProofs'
import { getMyTenantProfile } from '../../services/tenantPortal'
import { csvMoney, downloadCsv, toCsv } from '../../lib/csv'
import { useAsync } from '../../lib/useAsync'
import { formatDate, formatMoney } from '../../lib/format'
import { CHARGE_LABEL, formatPeriod, sumMoney } from '../../lib/money'
import { listCharges } from '../../services/billing'
import { listMyMeterReadings } from '../../services/tenantPortal'
import { Button, Card, EmptyState, ErrorBanner, Modal, PageHeader, Spinner } from '../../components/ui'
import { BalanceBadge } from '../../components/forms/BillingForms'

/** Tenant: own bills and meter readings. RLS returns only this tenant's rows. */
export default function MyBills() {
  const { data, error, loading, reload } = useAsync(async () => {
    const [charges, meters, me] = await Promise.all([listCharges({ sharers: false }), listMyMeterReadings(), getMyTenantProfile()])
    return { charges, meters, me }
  }, [])
  const [proofFor, setProofFor] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { charges, meters, me } = data!
  const unpaid = charges.filter((c) => Number(c.outstanding) > 0)
  const owed = sumMoney(unpaid.map((c) => c.outstanding))
  const overdue = unpaid.some((c) => c.payment_status === 'overdue')

  return (
    <>
      <PageHeader title="My bills" description="Rent and utility bills from your landlord."
        actions={charges.length > 0 && <Button variant="secondary" onClick={() => downloadCsv('my-rentmate-bills', toCsv(charges, [
          { header: 'Bill', value: (c) => c.description || `${CHARGE_LABEL[c.charge_type]} ${formatPeriod(c.billing_period)}` },
          { header: 'Month', value: (c) => c.billing_period.slice(0, 7) }, { header: 'Due date', value: (c) => c.due_date },
          { header: 'Amount', value: (c) => csvMoney(c.amount) }, { header: 'Reduced by', value: (c) => csvMoney(c.credited) },
          { header: 'Paid', value: (c) => csvMoney(c.paid) }, { header: 'Unpaid', value: (c) => csvMoney(c.outstanding) }, { header: 'Status', value: (c) => c.payment_status },
        ]))}><Download className="size-4" /> Download CSV</Button>} />
      <Card className="mb-4 p-4">
        <p className="text-xs uppercase text-slate-500">You owe now</p>
        <p className={`text-2xl font-semibold ${Number(owed) > 0 ? (overdue ? 'text-red-700' : 'text-slate-900') : 'text-green-700'}`}>{formatMoney(owed)}</p>
        <p className="text-sm text-slate-600">{Number(owed) > 0 ? `${unpaid.length} unpaid ${unpaid.length === 1 ? 'bill' : 'bills'}${overdue ? ', some overdue' : ''}. Pay your landlord, then send them a screenshot of the payment.` : 'All paid up. Thank you!'}</p>
        {me && unpaid.length > 0 && <Button className="mt-3" onClick={() => { setSent(false); setProofFor('') }}><ImageUp className="size-4" /> I've paid, send proof</Button>}
        {sent && <p className="mt-2 text-sm text-emerald-700" role="status">Proof sent. Your landlord will check it. <Link to="/portal/payments" className="underline">See status</Link></p>}
      </Card>

      {charges.length === 0 ? (
        <EmptyState icon={<Receipt className="size-10" />} title="No bills yet" description="Your landlord has not issued any bills." />
      ) : (
        <Card className="mb-6 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr><th className="px-3 py-2">Bill</th><th className="hidden px-3 py-2 sm:table-cell">Due</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2 text-right">Unpaid</th><th className="px-3 py-2">Status</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {charges.map((c) => (
                <tr key={c.charge_id}>
                  <td className="px-3 py-2">{c.description || `${CHARGE_LABEL[c.charge_type]} ${formatPeriod(c.billing_period)}`}<span className="block text-xs text-slate-500 sm:hidden">Due {formatDate(c.due_date)}</span>{c.unit_id && <span className="block text-xs text-slate-500">One bill shared by everyone in {c.unit?.label ?? 'your room'}. Payments by any of you count.</span>}{Number(c.credited) > 0 && <span className="block text-xs text-slate-500">Reduced by {formatMoney(c.credited)}</span>}</td>
                  <td className="hidden whitespace-nowrap px-3 py-2 sm:table-cell">{formatDate(c.due_date)}</td>
                  <td className="px-3 py-2 text-right">{formatMoney(c.amount)}</td>
                  <td className="px-3 py-2 text-right font-medium">{formatMoney(c.outstanding)}</td>
                  <td className="px-3 py-2"><BalanceBadge status={c.payment_status} />{me && Number(c.outstanding) > 0 && <button type="button" className="mt-1 block text-xs text-brand-700 underline" onClick={() => { setSent(false); setProofFor(c.charge_id) }}>Send proof</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {meters.length > 0 && (
        <>
          <h2 className="mb-3 font-semibold">Meter readings</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {meters.map((m) => (
              <Card key={m.id} className="p-4">
                <p className="mb-2 flex items-center gap-2 font-medium capitalize"><Gauge className="size-4" /> {m.meter_type} <span className="font-normal normal-case text-slate-500">{m.meter_number} · ₹{Number(m.rate)}/{m.unit_of_measure}{m.active_to ? ` · closed ${formatDate(m.active_to)}` : ''}</span></p>
                {m.readings.length === 0 ? <p className="text-sm text-slate-500">Starting reading {m.initial_reading} on {formatDate(m.active_from)}.</p> : (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {m.readings.slice(0, 6).map((r) => (
                      <li key={r.id} className="flex justify-between gap-2 py-1.5">
                        <span>{formatDate(r.reading_date)}</span>
                        <span className="text-slate-600">{r.reading_value} <span className="text-xs">({Number(r.consumption)} used)</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>
        </>
      )}
      <Modal open={proofFor !== null} onClose={() => setProofFor(null)} title="Send payment proof">
        {me && proofFor !== null && <SendProofForm tenantId={me.id} unpaid={unpaid} chargeId={proofFor || undefined} onCancel={() => setProofFor(null)} onDone={() => { setProofFor(null); setSent(true) }} />}
      </Modal>
    </>
  )
}
