import { Link, useParams } from 'react-router'
import { ChevronLeft, Printer } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { noteReceiptDownload } from '../services/tenantLinks'
import { useAsync } from '../lib/useAsync'
import { formatDate, formatDateTime, formatMoney } from '../lib/format'
import { CHARGE_LABEL, formatPeriod, METHOD_LABEL, receiptNo } from '../lib/money'
import { getReceipt } from '../services/billing'
import { Badge, Button, Card, ErrorBanner, Spinner } from '../components/ui'

/** Printable receipt. Shared by landlord and tenant; RLS decides who can open it. */
export default function ReceiptPage({ backTo, backLabel }: { backTo: string; backLabel: string }) {
  const { paymentId = '' } = useParams()
  const { profile } = useAuth()
  const { data, error, loading, reload } = useAsync(() => getReceipt(paymentId), [paymentId])
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { payment, tenant, landlord, lines, unit } = data!
  const reversed = payment.status === 'reversed'

  return (
    <>
      <div className="mb-4 flex items-center justify-between print:hidden">
        <Link to={backTo} className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ChevronLeft className="size-4" /> {backLabel}</Link>
        <Button variant="secondary" onClick={() => { if (profile?.role === 'tenant') void noteReceiptDownload(paymentId); window.print() }}><Printer className="size-4" /> {profile?.role === 'tenant' ? 'Download receipt' : 'Print / save PDF'}</Button>
      </div>
      <Card className="mx-auto max-w-xl p-6 print:border-0 print:shadow-none">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-500">Payment receipt</p>
            <h1 className="text-2xl font-semibold">{receiptNo(payment.receipt_number)}</h1>
            <p className="text-sm text-slate-600">{formatDate(payment.payment_date)}</p>
          </div>
          {reversed ? <Badge tone="red">Reversed</Badge> : <Badge tone="green">Received</Badge>}
        </div>
        <div className="grid grid-cols-2 gap-4 border-b border-slate-200 py-4 text-sm">
          <div>
            <p className="text-xs uppercase text-slate-500">Received from</p>
            <p className="font-medium">{tenant.full_name}</p>
            <p className="text-slate-600">{tenant.phone}</p>
            {unit && <p className="text-slate-600">{unit.property.name} · {unit.label}</p>}
          </div>
          <div>
            <p className="text-xs uppercase text-slate-500">Received by</p>
            <p className="font-medium">{landlord?.full_name || 'Landlord'}</p>
            {landlord?.phone && <p className="text-slate-600">{landlord.phone}</p>}
          </div>
        </div>
        <table className="my-4 w-full text-sm">
          <thead className="text-left text-xs uppercase text-slate-500"><tr><th className="py-1">For</th><th className="py-1 text-right">Amount</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l) => (
              <tr key={l.charge_id}><td className="py-2">{l.description || `${CHARGE_LABEL[l.charge_type]} ${formatPeriod(l.billing_period)}`}</td><td className="py-2 text-right">{formatMoney(l.allocated_amount)}</td></tr>
            ))}
            {Number(payment.unallocated) > 0 && <tr><td className="py-2">Advance (not yet applied)</td><td className="py-2 text-right">{formatMoney(payment.unallocated)}</td></tr>}
          </tbody>
          <tfoot className="border-t-2 border-slate-300 font-semibold"><tr><td className="py-2">Total received</td><td className="py-2 text-right">{formatMoney(payment.amount)}</td></tr></tfoot>
        </table>
        <p className="text-sm text-slate-600">{payment.source === 'deposit' ? 'Paid from the security deposit at move-out' : <>Paid by {METHOD_LABEL[payment.method]}{payment.reference ? ` · Ref ${payment.reference}` : ''}</>}</p>
        {payment.notes && <p className="mt-1 text-sm text-slate-600">{payment.notes}</p>}
        {reversed && <p className="mt-3 rounded bg-red-50 p-2 text-sm text-red-800">Reversed on {formatDateTime(payment.reversed_at)}: {payment.reversal_reason}</p>}
        <p className="mt-6 text-xs text-slate-400">Recorded in RentMate by the landlord. This receipt confirms the landlord recorded the payment; RentMate does not process payments.</p>
      </Card>
    </>
  )
}
