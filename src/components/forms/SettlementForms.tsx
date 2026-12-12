import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { friendlyError } from '../../lib/errors'
import { formatMoney, todayISO } from '../../lib/format'
import { moneyString } from '../../lib/validation'
import { DEDUCTION_LABEL, METHOD_LABEL, toPaise } from '../../lib/money'
import type { PaymentMethod } from '../../lib/types'
import { addDeduction, approveSettlement, recordRefund } from '../../services/settlement'
import { Button, ErrorBanner, Field, Input, Select, Textarea } from '../ui'

const categories = ['damage', 'cleaning', 'repair', 'missing_item', 'other'] as const
const methods: PaymentMethod[] = ['upi', 'cash', 'bank_transfer', 'cheque', 'other']

function Actions({ onCancel, label, loading, danger }: { onCancel: () => void; label: string; loading: boolean; danger?: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
      <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={loading}>{label}</Button>
    </div>
  )
}

const deductionSchema = z.object({
  category: z.enum(categories),
  amount: moneyString.refine((v) => toPaise(v) > 0, 'Must be more than zero'),
  reason: z.string().trim().min(3, 'Say what the deduction is for').max(500),
  evidence: z.string().trim().max(500),
})
type DeductionValues = z.infer<typeof deductionSchema>

export function DeductionForm({ occupancyId, onDone, onCancel }: { occupancyId: string; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<DeductionValues>({
    resolver: zodResolver(deductionSchema),
    defaultValues: { category: 'cleaning', amount: '', reason: '', evidence: '' },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await addDeduction({ occupancyId, category: v.category, amount: v.amount, reason: v.reason, evidence: v.evidence })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-600">Unpaid bills are already included automatically. Add only extra costs such as damage or cleaning. The tenant can see each deduction and its reason.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Type" htmlFor="sd-cat">
          <Select id="sd-cat" {...register('category')}>{categories.map((c) => <option key={c} value={c}>{DEDUCTION_LABEL[c]}</option>)}</Select>
        </Field>
        <Field label="Amount (₹)" htmlFor="sd-amount" error={e.amount?.message}><Input id="sd-amount" inputMode="decimal" aria-invalid={!!e.amount} {...register('amount')} /></Field>
      </div>
      <Field label="Reason" htmlFor="sd-reason" error={e.reason?.message}><Input id="sd-reason" aria-invalid={!!e.reason} placeholder="e.g. Broken window pane in bedroom" {...register('reason')} /></Field>
      <Field label="Evidence (optional)" htmlFor="sd-ev" hint="e.g. photo taken on move-out day, repair bill number"><Input id="sd-ev" {...register('evidence')} /></Field>
      <Actions onCancel={onCancel} label="Add deduction" loading={formState.isSubmitting} />
    </form>
  )
}

export function ApproveForm({ occupancyId, tenantName, refundDue, tenantPayable, onDone, onCancel }: {
  occupancyId: string; tenantName: string; refundDue: number; tenantPayable: number; onDone: () => void; onCancel: () => void
}) {
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="space-y-4"
      onSubmit={async (ev) => {
        ev.preventDefault()
        setError(null)
        setBusy(true)
        try {
          await approveSettlement(occupancyId, note)
          onDone()
        } catch (err) {
          setError(friendlyError(err))
        } finally {
          setBusy(false)
        }
      }}
    >
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-700">
        This finalises {tenantName}'s deposit. The deposit pays the unpaid bills, the deductions are recorded, and the statement is locked. It cannot be changed afterwards.
      </p>
      <p className="rounded-lg bg-slate-50 p-3 text-sm">
        {refundDue > 0 ? <>You will refund <strong>{formatMoney(refundDue)}</strong> to the tenant.</>
          : tenantPayable > 0 ? <>The tenant will still owe <strong>{formatMoney(tenantPayable)}</strong>, added as a bill.</>
          : <>Nothing is left to refund or collect.</>}
      </p>
      <Field label="Note for the statement (optional)" htmlFor="ap-note"><Textarea id="ap-note" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <Actions onCancel={onCancel} label="Approve settlement" loading={busy} />
    </form>
  )
}

const refundSchema = z.object({
  date: z.iso.date('Choose a date').refine((d) => d <= todayISO(), 'Cannot be in the future'),
  method: z.enum(['cash', 'bank_transfer', 'upi', 'cheque', 'other']),
  reference: z.string().trim().max(120),
})
type RefundValues = z.infer<typeof refundSchema>

export function RefundForm({ settlementId, amount, onDone, onCancel }: { settlementId: string; amount: string; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<RefundValues>({
    resolver: zodResolver(refundSchema),
    defaultValues: { date: todayISO(), method: 'upi', reference: '' },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await recordRefund({ settlementId, date: v.date, method: v.method, reference: v.reference })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-700">Record that you paid back <strong>{formatMoney(amount)}</strong>. RentMate does not send money; this is your record.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Date paid" htmlFor="rf-date" error={e.date?.message}><Input id="rf-date" type="date" max={todayISO()} {...register('date')} /></Field>
        <Field label="Method" htmlFor="rf-method"><Select id="rf-method" {...register('method')}>{methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Select></Field>
        <Field label="Reference" htmlFor="rf-ref"><Input id="rf-ref" placeholder="UPI / UTR no." {...register('reference')} /></Field>
      </div>
      <Actions onCancel={onCancel} label="Save refund" loading={formState.isSubmitting} />
    </form>
  )
}
