import { Link } from 'react-router'
import { Wallet } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { formatDate, formatMoney } from '../../lib/format'
import { depositLineIsOut, depositLineLabel, METHOD_LABEL, receiptNo } from '../../lib/money'
import { listDepositTransactions, listPayments } from '../../services/billing'
import { listTenantOccupancies } from '../../services/occupancies'
import { listSettlements } from '../../services/settlement'
import { supabase } from '../../lib/supabase'
import { unwrap } from '../../lib/errors'
import type { DepositBalance } from '../../lib/types'
import { Badge, Card, EmptyState, ErrorBanner, PageHeader, Spinner } from '../../components/ui'
import { MyProofsList } from '../../components/PaymentProofs'

/** Tenant: payment receipts, deposit ledger and move-out statements. */
export default function MyPayments() {
  const { data, error, loading, reload } = useAsync(async () => {
    const [payments, occupancies, settlements, balances] = await Promise.all([
      listPayments(), listTenantOccupancies(), listSettlements(),
      supabase.from('deposit_balances').select('*').then((r) => unwrap(r) as DepositBalance[]),
    ])
    const withDeposit = occupancies.filter((o) => {
      const b = balances.find((x) => x.occupancy_id === o.id)
      return o.status === 'active' || Number(b?.received ?? 0) > 0 || settlements.some((s) => s.occupancy_id === o.id)
    })
    const ledgers = await Promise.all(withDeposit.map((o) => listDepositTransactions(o.id)))
    return {
      payments,
      deposits: withDeposit.map((o, i) => ({
        occ: o, txns: ledgers[i], balance: balances.find((b) => b.occupancy_id === o.id),
        settlement: settlements.find((s) => s.occupancy_id === o.id),
      })),
    }
  }, [])
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { payments, deposits } = data!

  return (
    <>
      <PageHeader title="Payments" description="Payment proofs you sent, receipts for money your landlord has recorded, and your security deposit." />
      <h2 className="mb-3 font-semibold">Payment proofs you sent</h2>
      <p className="mb-3 text-sm text-slate-600">To send a new one, open <Link to="/portal/bills" className="text-brand-700 underline">My bills</Link> and tap "I've paid, send proof".</p>
      <MyProofsList refresh={0} />
      <h2 className="mb-3 font-semibold">Receipts</h2>
      {payments.length === 0 ? (
        <EmptyState icon={<Wallet className="size-10" />} title="No payments recorded yet" description="When your landlord records a payment, its receipt appears here." />
      ) : (
        <Card className="mb-6">
          <ul className="divide-y divide-slate-100 text-sm">
            {payments.map((p) => (
              <li key={p.id} className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2 ${p.status === 'reversed' ? 'text-slate-400' : ''}`}>
                <Link to={`/portal/receipts/${p.id}`} className="text-brand-700 underline">{receiptNo(p.receipt_number)}</Link>
                <span className="text-slate-600">{formatDate(p.payment_date)} · {p.source === 'deposit' ? 'From deposit' : METHOD_LABEL[p.method]}</span>
                <span className="flex items-center gap-2"><span className={`font-medium ${p.status === 'reversed' ? 'line-through' : ''}`}>{formatMoney(p.amount)}</span>{p.status === 'reversed' && <Badge tone="red">Reversed</Badge>}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <h2 className="mb-3 font-semibold">Security deposit</h2>
      {deposits.length === 0 ? <p className="text-sm text-slate-500">No deposit recorded.</p> : deposits.map(({ occ, txns, balance, settlement }) => {
        const reversed = new Set(txns.filter((t) => t.reverses_id).map((t) => t.reverses_id))
        return (
          <Card key={occ.id} className="mb-4 p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{occ.unit.property.name} · {occ.unit.label}</p>
              <p className="text-sm">Held now: <strong>{formatMoney(balance?.held ?? 0)}</strong> <span className="text-slate-500">of {formatMoney(occ.deposit_agreed)} agreed</span></p>
            </div>
            {txns.length === 0 ? <p className="text-sm text-slate-500">No deposit entries yet.</p> : (
              <ul className="divide-y divide-slate-100 text-sm">
                {txns.map((t) => (
                  <li key={t.id} className={`flex justify-between gap-2 py-1.5 ${reversed.has(t.id) ? 'text-slate-400 line-through' : ''}`}>
                    <span>{depositLineLabel(t)}{t.reason && <span className="block text-xs text-slate-500">{t.reason}</span>}</span>
                    <span className="whitespace-nowrap text-slate-600">{formatDate(t.transaction_date)}</span>
                    <span className="whitespace-nowrap font-medium">{depositLineIsOut(t.type) ? '−' : ''}{formatMoney(t.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            {occ.status === 'vacated' && (
              <p className="mt-3 text-sm">
                <Link to={`/portal/settlement/${occ.id}`} className="text-brand-700 underline">{settlement ? 'View move-out statement' : 'View draft move-out statement'}</Link>
                {settlement?.status === 'refund_pending' && <span className="ml-2"><Badge tone="blue">Refund of {formatMoney(settlement.refund_due)} pending</Badge></span>}
              </p>
            )}
          </Card>
        )
      })}
    </>
  )
}
