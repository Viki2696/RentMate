import { useState } from 'react'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { formatMoney } from '../../lib/format'
import { deleteTenantPermanently, getDeletePreview } from '../../services/deleteTenant'
import { Button, ErrorBanner, Field, Input, Spinner } from '../ui'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Permanent delete: shows what will go and what stays, and asks for the tenant's name. */
export function DeleteTenantForm({ tenantId, tenantName, onDone, onCancel }: { tenantId: string; tenantName: string; onDone: () => void; onCancel: () => void }) {
  const { data: p, error: loadError, reload } = useAsync(() => getDeletePreview(tenantId), [tenantId])
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (loadError) return <ErrorBanner message={loadError} onRetry={reload} />
  if (!p) return <Spinner />
  const matches = typed.trim().toLowerCase() === tenantName.trim().toLowerCase()

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true); setError(null)
        try { await deleteTenantPermanently(tenantId, typed); onDone() } catch (err) { setError(friendlyError(err)); setBusy(false) }
      }}
    >
      {error && <ErrorBanner message={error} />}
      <p className="rounded-lg bg-red-50 p-3 text-red-800">This cannot be undone. To keep the records, use <strong>Move out</strong> and <strong>Archive</strong> instead.</p>
      {(p.living_in || p.deposit_held > 0) && (
        <ul className="list-disc space-y-1 rounded-lg bg-amber-50 p-3 pl-7 text-amber-900">
          {p.living_in && <li>{tenantName} still lives in <strong>{p.living_in}</strong>. Deleting frees the place at once.</li>}
          {p.deposit_held > 0 && <li>You still hold a deposit of <strong>{formatMoney(p.deposit_held)}</strong>. Its record is deleted too.</li>}
        </ul>
      )}
      <div>
        <p className="font-medium">Deleted for ever</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-700">
          <li>Personal details{p.has_login ? ', their login' : ''}{p.documents > 0 ? `, ${plural(p.documents, 'ID document')} with photos` : ''}</li>
          <li>{plural(p.stays, 'stay')}, {plural(p.bills_deleted, 'bill')}, {plural(p.requests, 'maintenance request')}</li>
          <li>{plural(p.payments, 'payment')} ({formatMoney(p.payments_total)}). Your income reports go down by this amount, so save the reports you need for tax first.</li>
        </ul>
      </div>
      <div>
        <p className="font-medium">Kept</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-700">
          {p.shared_bills_kept > 0 && <li>{plural(p.shared_bills_kept, 'shared room bill')}, because room-mates share {p.shared_bills_kept === 1 ? 'it' : 'them'}. Balances do not change.</li>}
          <li>Your repair costs, and a note of who was deleted, when and by whom</li>
        </ul>
      </div>
      <Field label={`Type "${tenantName}" to confirm`} htmlFor="del-name">
        <Input id="del-name" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="danger" loading={busy} disabled={!matches}>Delete for ever</Button>
      </div>
    </form>
  )
}
