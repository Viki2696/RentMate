import type { ReactNode } from 'react'
import { formatDate, formatDateTime, formatMoney } from '../lib/format'
import { CHARGE_LABEL, DEDUCTION_LABEL, formatPeriod, METHOD_LABEL } from '../lib/money'
import type { DepositTransaction, Settlement, SettlementPreview } from '../lib/types'
import type { TenancyHeader } from '../services/settlement'
import { Badge, Card } from './ui'

function Row({ label, amount, sign, strong, children }: { label: ReactNode; amount: number; sign?: '+' | '−'; strong?: boolean; children?: ReactNode }) {
  return (
    <>
      <tr className={strong ? 'font-semibold' : ''}>
        <td className="py-2 pr-2">{label}</td>
        <td className="whitespace-nowrap py-2 text-right">{sign === '−' && amount > 0 ? '− ' : ''}{formatMoney(amount)}</td>
      </tr>
      {children}
    </>
  )
}

function Sub({ label, amount, note }: { label: string; amount: number; note?: string }) {
  return (
    <tr className="text-slate-600">
      <td className="py-1 pl-4 pr-2 text-xs">{label}{note && <span className="block text-slate-500">{note}</span>}</td>
      <td className="whitespace-nowrap py-1 text-right text-xs">{formatMoney(amount)}</td>
    </tr>
  )
}

/**
 * The move-out statement. Before approval it shows the live preview (a draft);
 * afterwards it shows the snapshot saved at approval, so it never changes.
 */
export function SettlementStatement({ tenancy, preview, settlement, refund, landlordName }: {
  tenancy: TenancyHeader
  preview: SettlementPreview
  settlement: Settlement | null
  refund?: DepositTransaction | null
  landlordName?: string | null
}) {
  const p = settlement ? settlement.statement : preview
  const net = settlement ? Number(settlement.net) : p.net
  const extra = settlement ? Number(settlement.extra_charged) : 0
  return (
    <Card className="p-5 print:border-0 print:shadow-none">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-500">Move-out statement</p>
          <h2 className="text-xl font-semibold">{tenancy.tenant.full_name}</h2>
          <p className="text-sm text-slate-600">{tenancy.unit.property.name} · {tenancy.unit.label}</p>
          <p className="text-sm text-slate-600">Stayed {formatDate(tenancy.move_in_date)} to {formatDate(tenancy.move_out_date)}</p>
          {landlordName && <p className="text-sm text-slate-600">Landlord: {landlordName}</p>}
        </div>
        {!settlement ? <Badge tone="amber">Draft, not final</Badge>
          : settlement.status === 'refund_pending' ? <Badge tone="blue">Approved · refund pending</Badge>
          : <Badge tone="green">Settled</Badge>}
      </div>

      <table className="my-3 w-full text-sm">
        <tbody className="divide-y divide-slate-100">
          <Row label="Security deposit held" amount={p.deposit_held} />
          {p.rent_overpaid_total > 0 && (
            <Row label="Plus: rent already paid for days after move-out" amount={p.rent_overpaid_total} sign="+">
              {p.rent_overpaid.map((r) => <Sub key={r.charge_id} label={r.description || `Rent ${formatPeriod(r.billing_period)}`} amount={r.amount} />)}
            </Row>
          )}
          <Row label="Less: unpaid bills" amount={p.unpaid_total} sign="−">
            {p.unpaid_charges.map((c) => <Sub key={c.charge_id} label={c.description || `${CHARGE_LABEL[c.charge_type]} ${formatPeriod(c.billing_period)}`} amount={c.outstanding} note={`Due ${formatDate(c.due_date)}`} />)}
          </Row>
          <Row label="Less: deductions" amount={p.deductions_total} sign="−">
            {p.deductions.map((d) => <Sub key={d.id} label={`${DEDUCTION_LABEL[d.category]}: ${d.reason}`} amount={d.amount} note={d.evidence_note ? `Evidence: ${d.evidence_note}` : undefined} />)}
          </Row>
        </tbody>
        <tfoot className="border-t-2 border-slate-300">
          <tr className="text-base font-semibold">
            <td className="py-3">{net >= 0 ? 'Refund to tenant' : 'Tenant still owes'}</td>
            <td className={`py-3 text-right ${net < 0 ? 'text-red-700' : ''}`}>{formatMoney(Math.abs(net))}</td>
          </tr>
        </tfoot>
      </table>

      {extra > 0 && <p className="text-sm text-slate-600">Deductions beyond the deposit ({formatMoney(extra)}) were added as a bill to the tenant.</p>}
      {settlement && (
        <div className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-sm text-slate-600">
          <p>Approved on {formatDateTime(settlement.approved_at)}.</p>
          {settlement.note && <p>Note: {settlement.note}</p>}
          {refund && <p>Refund of {formatMoney(refund.amount)} paid on {formatDate(refund.transaction_date)}{refund.method ? ` by ${METHOD_LABEL[refund.method]}` : ''}{refund.reference ? ` · Ref ${refund.reference}` : ''}.</p>}
          {settlement.status === 'refund_pending' && <p className="text-amber-800">Refund of {formatMoney(settlement.refund_due)} not yet recorded as paid.</p>}
        </div>
      )}
      {!settlement && <p className="mt-3 text-xs text-slate-500">Draft: amounts can still change until the landlord approves the settlement.</p>}
    </Card>
  )
}
