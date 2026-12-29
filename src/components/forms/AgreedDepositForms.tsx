import { useState } from 'react'
import { friendlyError } from '../../lib/errors'
import { formatMoney } from '../../lib/format'
import { toPaise } from '../../lib/money'
import { moneyString } from '../../lib/validation'
import { Button, ErrorBanner, Field, Input } from '../ui'

/** The deposit the landlord and tenant agreed on. Money actually received is recorded separately. */
export function AgreedDepositForm({ agreed, onSubmit, onCancel }: { agreed: string; onSubmit: (amount: string) => Promise<void>; onCancel: () => void }) {
  const [amount, setAmount] = useState(agreed)
  const [invalid, setInvalid] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault()
        const parsed = moneyString.safeParse(amount)
        setInvalid(parsed.success ? undefined : parsed.error.issues[0].message)
        if (!parsed.success) return
        setError(null); setBusy(true)
        try { await onSubmit(parsed.data) } catch (err) { setError(friendlyError(err)); setBusy(false) }
      }}
    >
      {error && <ErrorBanner message={error} />}
      <Field label="Agreed deposit (₹)" htmlFor="ag-amount" error={invalid} hint="This is what you agreed with the tenant. It does not change the money already received.">
        <Input id="ag-amount" inputMode="decimal" aria-invalid={!!invalid} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={busy}>Save changes</Button>
      </div>
    </form>
  )
}

export function RemoveAgreedDeposit({ agreed, held, onConfirm, onCancel }: {
  agreed: string | number; held: string | number; onConfirm: () => Promise<void>; onCancel: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <div className="space-y-4 text-sm">
      {error && <ErrorBanner message={error} />}
      <p>The agreed deposit of <strong>{formatMoney(agreed)}</strong> is removed, so no deposit is expected from this tenant.</p>
      {toPaise(held) > 0 && <p>You still hold {formatMoney(held)}. To remove that too, delete the entry in the deposit list.</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="button" variant="danger" loading={busy} onClick={async () => {
          setError(null); setBusy(true)
          try { await onConfirm() } catch (err) { setError(friendlyError(err)); setBusy(false) }
        }}>Delete agreed amount</Button>
      </div>
    </div>
  )
}
