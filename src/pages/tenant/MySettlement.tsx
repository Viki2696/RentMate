import { Link, useParams } from 'react-router'
import { ChevronLeft, Printer } from 'lucide-react'
import { useAsync } from '../../lib/useAsync'
import { listDepositTransactions } from '../../services/billing'
import { getMyLandlordContacts } from '../../services/tenantPortal'
import { getSettlement, getSettlementPreview, getTenancyHeader } from '../../services/settlement'
import { Button, ErrorBanner, Spinner } from '../../components/ui'
import { SettlementStatement } from '../../components/SettlementStatement'

/** Tenant: read-only move-out statement (draft until the landlord approves). */
export default function MySettlement() {
  const { occupancyId = '' } = useParams()
  const { data, error, loading, reload } = useAsync(async () => {
    const [tenancy, preview, settlement, txns, landlords] = await Promise.all([
      getTenancyHeader(occupancyId), getSettlementPreview(occupancyId), getSettlement(occupancyId),
      listDepositTransactions(occupancyId), getMyLandlordContacts(),
    ])
    return { tenancy, preview, settlement, txns, landlord: (landlords.find((l) => l.landlord_id === settlement?.owner_id) ?? landlords[0])?.full_name ?? null }
  }, [occupancyId])
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  const { tenancy, preview, settlement, txns, landlord } = data!
  const refund = settlement?.refund_txn_id ? txns.find((t) => t.id === settlement.refund_txn_id) ?? null : null
  return (
    <>
      <div className="mb-4 flex items-center justify-between print:hidden">
        <Link to="/portal/payments" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ChevronLeft className="size-4" /> Payments</Link>
        <Button variant="secondary" onClick={() => window.print()}><Printer className="size-4" /> Print / save PDF</Button>
      </div>
      <div className="mx-auto max-w-2xl">
        <SettlementStatement tenancy={tenancy} preview={preview} settlement={settlement} refund={refund} landlordName={landlord} />
        <p className="mt-3 text-xs text-slate-500">Questions about a deduction? Contact your landlord. Every entry here is recorded with its reason and cannot be silently changed.</p>
      </div>
    </>
  )
}
