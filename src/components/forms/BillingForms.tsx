import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase } from '../../lib/supabase'
import { friendlyError, unwrap } from '../../lib/errors'
import { formatDate, formatMoney, todayISO } from '../../lib/format'
import { useAsync } from '../../lib/useAsync'
import { moneyString } from '../../lib/validation'
import { CHARGE_LABEL, formatPeriod, fromPaise, METHOD_LABEL, toPaise } from '../../lib/money'
import type { ChargeType, DepositTransaction, MeterType, PaymentMethod } from '../../lib/types'
import {
  addCharge, addMeter, creditCharge, editCharge, editDeposit, listOutstandingCharges, recordDeposit, recordPayment, recordReading, type MeterWithLast,
} from '../../services/billing'
import { Badge, Button, ErrorBanner, Field, Input, Select, Spinner, Textarea } from '../ui'

const methods: PaymentMethod[] = ['upi', 'cash', 'bank_transfer', 'cheque', 'other']
const dateISO = z.iso.date('Choose a date')
const notFuture = (d: string) => d <= todayISO()

export function BalanceBadge({ status }: { status: string }) {
  const map: Record<string, ['green' | 'amber' | 'red' | 'blue' | 'slate', string]> = {
    paid: ['green', 'Paid'],
    part_paid: ['blue', 'Part-paid'],
    due: ['amber', 'Due'],
    overdue: ['red', 'Overdue'],
    void: ['slate', 'Void'],
  }
  const [tone, label] = map[status] ?? ['slate', status]
  return <Badge tone={tone}>{label}</Badge>
}

function FormActions({ onCancel, submitLabel, loading, danger }: { onCancel: () => void; submitLabel: string; loading: boolean; danger?: boolean }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
      <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={loading}>{submitLabel}</Button>
    </div>
  )
}

/** Active tenancies the landlord can bill, for pickers. */
function useActiveTenancies() {
  return useAsync(async () => {
    const rows = unwrap(
      await supabase.from('occupancies')
        .select('id, tenant_id, rent_due_day, tenant:tenants(full_name), unit:units(label, property:properties(name))')
        .eq('status', 'active'),
    ) as unknown as { id: string; tenant_id: string; tenant: { full_name: string }; unit: { label: string; property: { name: string } } }[]
    return rows.sort((a, b) => a.tenant.full_name.localeCompare(b.tenant.full_name))
  }, [])
}

// ---------------------------------------------------------------- record payment
const paymentSchema = z.object({
  tenant_id: z.string().min(1, 'Choose a tenant'),
  payment_date: dateISO.refine(notFuture, 'Cannot be in the future'),
  amount: moneyString.refine((v) => toPaise(v) > 0, 'Must be more than zero'),
  method: z.enum(['cash', 'bank_transfer', 'upi', 'cheque', 'other']),
  reference: z.string().trim().max(120),
  notes: z.string().trim().max(500),
})
type PaymentValues = z.infer<typeof paymentSchema>

export function PaymentForm({ tenantId, onDone, onCancel }: { tenantId?: string; onDone: (paymentId: string) => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<'auto' | 'manual'>('auto')
  const [manual, setManual] = useState<Record<string, string>>({})
  const tenants = useAsync(async () => {
    if (tenantId) return []
    return unwrap(await supabase.from('tenants').select('id, full_name, phone').eq('status', 'active').order('full_name')) as { id: string; full_name: string; phone: string }[]
  }, [tenantId])
  const { register, handleSubmit, formState, watch } = useForm<PaymentValues>({
    resolver: zodResolver(paymentSchema),
    defaultValues: { tenant_id: tenantId ?? '', payment_date: todayISO(), amount: '', method: 'upi', reference: '', notes: '' },
  })
  const selected = watch('tenant_id')
  const amount = watch('amount')
  const charges = useAsync(async () => (selected ? listOutstandingCharges(selected) : []), [selected])
  const totalDue = useMemo(() => fromPaise((charges.data ?? []).reduce((s, c) => s + toPaise(c.outstanding), 0)), [charges.data])

  // Preview of where an automatic allocation will go (oldest due first).
  const preview = useMemo(() => {
    let left = toPaise(amount || '0')
    return (charges.data ?? []).map((c) => {
      const take = Math.max(0, Math.min(left, toPaise(c.outstanding)))
      left -= take
      return { id: c.charge_id, take }
    })
  }, [amount, charges.data])
  const manualTotal = Object.values(manual).reduce((s, v) => s + (/^\d+(\.\d{1,2})?$/.test(v) ? toPaise(v) : 0), 0)
  const autoLeft = toPaise(amount || '0') - preview.reduce((s, p) => s + p.take, 0)

  const submit = handleSubmit(async (v) => {
    setError(null)
    let allocations: { charge_id: string; amount: string }[] | null = null
    if (mode === 'manual') {
      const bad = Object.values(manual).some((x) => x && !/^\d+(\.\d{1,2})?$/.test(x))
      if (bad) return setError('Enter amounts like 1500 or 1500.50')
      if (manualTotal > toPaise(v.amount)) return setError('Amounts applied add up to more than the payment.')
      allocations = Object.entries(manual).filter(([, x]) => toPaise(x) > 0).map(([charge_id, x]) => ({ charge_id, amount: x }))
    }
    try {
      const id = await recordPayment({ tenantId: v.tenant_id, date: v.payment_date, amount: v.amount, method: v.method, reference: v.reference, notes: v.notes, allocations })
      onDone(id)
    } catch (e) {
      setError(friendlyError(e))
    }
  })
  const e = formState.errors

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      {!tenantId && (
        <Field label="Received from" htmlFor="pay-tenant" error={e.tenant_id?.message}>
          {tenants.loading ? <Spinner /> : (
            <Select id="pay-tenant" aria-invalid={!!e.tenant_id} {...register('tenant_id')}>
              <option value="">Choose a tenant…</option>
              {(tenants.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.full_name} · {t.phone}</option>)}
            </Select>
          )}
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Amount received (₹)" htmlFor="pay-amount" error={e.amount?.message} hint={selected && charges.data ? `Total outstanding ${formatMoney(totalDue)}` : undefined}>
          <Input id="pay-amount" inputMode="decimal" aria-invalid={!!e.amount} {...register('amount')} />
        </Field>
        <Field label="Date received" htmlFor="pay-date" error={e.payment_date?.message}>
          <Input id="pay-date" type="date" max={todayISO()} aria-invalid={!!e.payment_date} {...register('payment_date')} />
        </Field>
        <Field label="Method" htmlFor="pay-method">
          <Select id="pay-method" {...register('method')}>
            {methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
          </Select>
        </Field>
        <Field label="Reference (UPI ID, cheque no.)" htmlFor="pay-ref" error={e.reference?.message}>
          <Input id="pay-ref" {...register('reference')} />
        </Field>
      </div>

      {selected && (
        <fieldset className="rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-sm font-medium">Apply to bills</legend>
          <div className="mb-3 flex gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" checked={mode === 'auto'} onChange={() => setMode('auto')} /> Oldest first</label>
            <label className="flex items-center gap-2"><input type="radio" checked={mode === 'manual'} onChange={() => setMode('manual')} /> Choose amounts</label>
          </div>
          {charges.loading ? <Spinner /> : (charges.data ?? []).length === 0 ? (
            <p className="text-sm text-slate-500">No unpaid bills. The amount will be kept as an advance and can be applied later.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {charges.data!.map((c, i) => (
                <li key={c.charge_id} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <span className="font-medium">{c.description || `${CHARGE_LABEL[c.charge_type]} ${formatPeriod(c.billing_period)}`}</span>
                    <span className="block text-xs text-slate-500">Due {formatDate(c.due_date)} · owes {formatMoney(c.outstanding)}</span>
                  </span>
                  {mode === 'auto' ? (
                    <span className={preview[i].take > 0 ? 'font-medium text-emerald-700' : 'text-slate-400'}>{preview[i].take > 0 ? formatMoney(fromPaise(preview[i].take)) : '—'}</span>
                  ) : (
                    <Input aria-label={`Amount for ${c.description}`} className="w-28 text-right" inputMode="decimal" value={manual[c.charge_id] ?? ''} onChange={(ev) => setManual({ ...manual, [c.charge_id]: ev.target.value })} />
                  )}
                </li>
              ))}
            </ul>
          )}
          {mode === 'auto' && autoLeft > 0 && <p className="mt-2 text-xs text-slate-600">{formatMoney(fromPaise(autoLeft))} will be kept as an advance.</p>}
          {mode === 'manual' && <p className="mt-2 text-xs text-slate-600">Applying {formatMoney(fromPaise(manualTotal))} of {formatMoney(amount || '0')}.</p>}
        </fieldset>
      )}
      <Field label="Notes" htmlFor="pay-notes"><Textarea id="pay-notes" rows={2} {...register('notes')} /></Field>
      <FormActions onCancel={onCancel} submitLabel="Save payment" loading={formState.isSubmitting} />
    </form>
  )
}

// ---------------------------------------------------------------- add charge
const chargeSchema = z.object({
  occupancy_id: z.string().min(1, 'Choose a tenant'),
  type: z.enum(['rent', 'electricity', 'water', 'other']),
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Choose a month'),
  amount: moneyString.refine((v) => toPaise(v) > 0, 'Must be more than zero'),
  description: z.string().trim().max(200),
  due_date: z.union([z.literal(''), dateISO]),
})
type ChargeValues = z.infer<typeof chargeSchema>

export function AddChargeForm({ occupancyId, onDone, onCancel }: { occupancyId?: string; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const tenancies = useActiveTenancies()
  const { register, handleSubmit, formState } = useForm<ChargeValues>({
    resolver: zodResolver(chargeSchema),
    defaultValues: { occupancy_id: occupancyId ?? '', type: 'other', period: todayISO().slice(0, 7), amount: '', description: '', due_date: '' },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await addCharge({ occupancyId: v.occupancy_id, type: v.type as ChargeType, period: `${v.period}-01`, amount: v.amount, description: v.description, dueDate: v.due_date || null })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      {!occupancyId && (
        <Field label="Tenant" htmlFor="ch-occ" error={e.occupancy_id?.message}>
          <Select id="ch-occ" aria-invalid={!!e.occupancy_id} {...register('occupancy_id')}>
            <option value="">Choose a tenant…</option>
            {(tenancies.data ?? []).map((o) => <option key={o.id} value={o.id}>{o.tenant.full_name} · {o.unit.property.name} {o.unit.label}</option>)}
          </Select>
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Type" htmlFor="ch-type" hint="Meter-based bills are created from readings instead">
          <Select id="ch-type" {...register('type')}>
            <option value="other">Other (repair, key, etc.)</option>
            <option value="electricity">Electricity (manual amount)</option>
            <option value="water">Water (manual amount)</option>
            <option value="rent">Rent (manual)</option>
          </Select>
        </Field>
        <Field label="For month" htmlFor="ch-period" error={e.period?.message}><Input id="ch-period" type="month" {...register('period')} /></Field>
        <Field label="Amount (₹)" htmlFor="ch-amount" error={e.amount?.message}><Input id="ch-amount" inputMode="decimal" aria-invalid={!!e.amount} {...register('amount')} /></Field>
        <Field label="Due date (optional)" htmlFor="ch-due" hint="Defaults to the rent due day of the next month (e.g. the 5th)"><Input id="ch-due" type="date" {...register('due_date')} /></Field>
      </div>
      <Field label="Description" htmlFor="ch-desc"><Input id="ch-desc" placeholder="e.g. Extra guests (2 nights)" {...register('description')} /></Field>
      <FormActions onCancel={onCancel} submitLabel="Add charge" loading={formState.isSubmitting} />
    </form>
  )
}

// ---------------------------------------------------------------- reason (void / reverse)
export function ReasonForm({ intro, label, submitLabel, onSubmit, onCancel }: {
  intro: string; label: string; submitLabel: string; onSubmit: (reason: string) => Promise<void>; onCancel: () => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="space-y-4"
      onSubmit={async (ev) => {
        ev.preventDefault()
        if (reason.trim().length < 3) return setError('Please give a short reason.')
        setError(null)
        setBusy(true)
        try {
          await onSubmit(reason.trim())
        } catch (err) {
          setError(friendlyError(err))
        } finally {
          setBusy(false)
        }
      }}
    >
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-700">{intro}</p>
      <Field label={label} htmlFor="reason"><Textarea id="reason" rows={2} value={reason} onChange={(ev) => setReason(ev.target.value)} /></Field>
      <FormActions onCancel={onCancel} submitLabel={submitLabel} loading={busy} danger />
    </form>
  )
}

export function CreditForm({ chargeId, outstanding, onDone, onCancel }: { chargeId: string; outstanding: string; onDone: () => void; onCancel: () => void }) {
  const schema = z.object({
    amount: moneyString.refine((v) => toPaise(v) > 0 && toPaise(v) <= toPaise(outstanding), `Between 0.01 and ${outstanding}`),
    reason: z.string().trim().min(3, 'Please give a reason').max(500),
  })
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { amount: '', reason: '' } })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await creditCharge(chargeId, v.amount, v.reason)
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-700">A credit lowers what the tenant owes on this bill (for example a discount). It is kept in the history with your reason.</p>
      <Field label="Credit amount (₹)" htmlFor="cr-amount" error={formState.errors.amount?.message} hint={`Still owed: ${formatMoney(outstanding)}`}>
        <Input id="cr-amount" inputMode="decimal" {...register('amount')} />
      </Field>
      <Field label="Reason" htmlFor="cr-reason" error={formState.errors.reason?.message}><Input id="cr-reason" {...register('reason')} /></Field>
      <FormActions onCancel={onCancel} submitLabel="Give credit" loading={formState.isSubmitting} />
    </form>
  )
}

/** Fix a bill: amount, description and due date, with a reason that is kept in the history. */
export function EditChargeForm({ charge, onDone, onCancel }: {
  charge: { charge_id: string; amount: string; description: string; due_date: string; paid: string; credited: string }
  onDone: () => void; onCancel: () => void
}) {
  const settled = toPaise(charge.paid) + toPaise(charge.credited)
  const schema = z.object({
    amount: moneyString.refine((v) => toPaise(v) > 0, 'More than zero').refine((v) => toPaise(v) >= settled, `At least ${fromPaise(settled)} (already paid or credited)`),
    description: z.string().trim().min(1, 'Enter a description').max(200),
    due_date: z.iso.date('Choose a due date'),
    reason: z.string().trim().min(3, 'Please give a reason').max(500),
  })
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { amount: charge.amount, description: charge.description, due_date: charge.due_date, reason: '' },
  })
  const e = formState.errors
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await editCharge(charge.charge_id, { amount: v.amount, description: v.description, dueDate: v.due_date, reason: v.reason })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <Field label="Amount (₹)" htmlFor="ed-amount" error={e.amount?.message} hint={settled > 0 ? `Already paid or credited: ${formatMoney(fromPaise(settled))}` : undefined}>
        <Input id="ed-amount" inputMode="decimal" {...register('amount')} />
      </Field>
      <Field label="Description" htmlFor="ed-desc" error={e.description?.message}><Input id="ed-desc" {...register('description')} /></Field>
      <Field label="Due date" htmlFor="ed-due" error={e.due_date?.message}><Input id="ed-due" type="date" {...register('due_date')} /></Field>
      <Field label="Reason for the change" htmlFor="ed-reason" error={e.reason?.message}><Input id="ed-reason" placeholder="e.g. Wrong amount entered" {...register('reason')} /></Field>
      <FormActions onCancel={onCancel} submitLabel="Save changes" loading={formState.isSubmitting} />
    </form>
  )
}

// ---------------------------------------------------------------- meters
const meterSchema = z.object({
  occupancy_id: z.string().min(1, 'Choose a tenant'),
  type: z.enum(['electricity', 'water']),
  number: z.string().trim().max(60),
  unit: z.string().trim().min(1, 'Enter a unit').max(20),
  rate: z.string().trim().regex(/^\d{1,6}(\.\d{1,4})?$/, 'Enter a rate like 8 or 7.50'),
  fixed_charge: z.union([z.literal(''), moneyString]),
  initial_reading: z.string().trim().regex(/^\d{1,11}(\.\d{1,3})?$/, 'Enter the meter reading'),
  active_from: dateISO,
  multiplier: z.string().trim().regex(/^\d{1,6}(\.\d{1,4})?$/, 'Usually 1'),
})
type MeterValues = z.infer<typeof meterSchema>

export function MeterForm({ occupancyId, moveInDate, onDone, onCancel }: { occupancyId?: string; moveInDate?: string; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const tenancies = useActiveTenancies()
  const { register, handleSubmit, formState, setValue } = useForm<MeterValues>({
    resolver: zodResolver(meterSchema),
    defaultValues: {
      occupancy_id: occupancyId ?? '', type: 'electricity', number: '', unit: 'kWh', rate: '', fixed_charge: '0',
      initial_reading: '', active_from: moveInDate ?? todayISO(), multiplier: '1',
    },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await addMeter({ occupancyId: v.occupancy_id, type: v.type as MeterType, number: v.number, unit: v.unit, rate: v.rate, fixedCharge: v.fixed_charge, initialReading: v.initial_reading, activeFrom: v.active_from, multiplier: v.multiplier })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      {!occupancyId && (
        <Field label="Tenant" htmlFor="m-occ" error={e.occupancy_id?.message}>
          <Select id="m-occ" aria-invalid={!!e.occupancy_id} {...register('occupancy_id')}>
            <option value="">Choose a tenant…</option>
            {(tenancies.data ?? []).map((o) => <option key={o.id} value={o.id}>{o.tenant.full_name} · {o.unit.property.name} {o.unit.label}</option>)}
          </Select>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Utility" htmlFor="m-type">
          <Select id="m-type" {...register('type', { onChange: (ev) => setValue('unit', ev.target.value === 'water' ? 'KL' : 'kWh') })}>
            <option value="electricity">Electricity</option>
            <option value="water">Water</option>
          </Select>
        </Field>
        <Field label="Meter number" htmlFor="m-num"><Input id="m-num" {...register('number')} /></Field>
        <Field label="Unit" htmlFor="m-unit" error={e.unit?.message}><Input id="m-unit" {...register('unit')} /></Field>
        <Field label="Rate per unit (₹)" htmlFor="m-rate" error={e.rate?.message}><Input id="m-rate" inputMode="decimal" aria-invalid={!!e.rate} {...register('rate')} /></Field>
        <Field label="Fixed charge per bill (₹)" htmlFor="m-fixed" error={e.fixed_charge?.message}><Input id="m-fixed" inputMode="decimal" {...register('fixed_charge')} /></Field>
        <Field label="Starting reading" htmlFor="m-init" error={e.initial_reading?.message}><Input id="m-init" inputMode="decimal" aria-invalid={!!e.initial_reading} {...register('initial_reading')} /></Field>
        <Field label="Start date" htmlFor="m-from" error={e.active_from?.message}><Input id="m-from" type="date" {...register('active_from')} /></Field>
        <Field label="Multiplier" htmlFor="m-mult" error={e.multiplier?.message} hint="Leave as 1 unless the meter uses a multiplying factor"><Input id="m-mult" inputMode="decimal" {...register('multiplier')} /></Field>
      </div>
      <FormActions onCancel={onCancel} submitLabel="Add meter" loading={formState.isSubmitting} />
    </form>
  )
}

export function ReadingForm({ meter, defaultDate, onDone, onCancel }: { meter: MeterWithLast; defaultDate?: string; onDone: () => void; onCancel: () => void }) {
  const prevValue = meter.last?.reading_value ?? meter.initial_reading
  const prevDate = meter.last?.reading_date ?? meter.active_from
  const [error, setError] = useState<string | null>(null)
  const [correction, setCorrection] = useState(false)
  const schema = z.object({
    date: dateISO.refine(notFuture, 'Cannot be in the future').refine((d) => d > prevDate, `Must be after ${formatDate(prevDate)}`),
    value: z.string().trim().regex(/^\d{1,11}(\.\d{1,3})?$/, 'Enter the reading'),
    create_charge: z.boolean(),
    period: z.string().regex(/^\d{4}-\d{2}$/, 'Choose a month'),
    note: z.string().trim().max(500),
    correction_reason: z.string().trim().max(500),
    corrected_consumption: z.string().trim(),
  })
  type V = z.infer<typeof schema>
  const today = defaultDate && defaultDate <= todayISO() ? defaultDate : todayISO()
  const defaultPeriod = (() => {
    const d = new Date(`${today}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() - 1)
    return d.toISOString().slice(0, 7)
  })()
  const { register, handleSubmit, formState, watch } = useForm<V>({
    resolver: zodResolver(schema),
    defaultValues: { date: today, value: '', create_charge: true, period: defaultPeriod, note: '', correction_reason: '', corrected_consumption: '' },
  })
  const value = watch('value')
  const corrected = watch('corrected_consumption')
  const createCharge = watch('create_charge')

  const units = correction
    ? Number(corrected || 0)
    : value ? (Number(value) - Number(prevValue)) * Number(meter.multiplier) : 0
  const lower = !correction && value !== '' && Number(value) < Number(prevValue)
  const estimate = units > 0 ? Math.round(units * Number(meter.rate) * 100 + toPaise(meter.fixed_charge)) : 0

  const submit = handleSubmit(async (v) => {
    setError(null)
    if (lower) return setError(`The reading is lower than the last one (${prevValue}). If the meter was replaced or reset, tick "Meter replaced or reset".`)
    if (correction && (v.correction_reason.length < 3 || !/^\d+(\.\d{1,3})?$/.test(v.corrected_consumption)))
      return setError('For a correction, enter the reason and the actual units used.')
    try {
      await recordReading({
        meterId: meter.id, date: v.date, value: v.value, note: v.note, createCharge: v.create_charge, period: `${v.period}-01`,
        correctionReason: correction ? v.correction_reason : null, correctedConsumption: correction ? v.corrected_consumption : null,
      })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <div className="rounded-lg bg-slate-50 p-3 text-sm">
        <p><span className="capitalize">{meter.meter_type}</span> meter {meter.meter_number || ''} · {meter.tenant.full_name}</p>
        <p className="text-slate-600">Last reading <strong>{prevValue} {meter.unit_of_measure}</strong> on {formatDate(prevDate)} · rate ₹{Number(meter.rate)} per {meter.unit_of_measure}{toPaise(meter.fixed_charge) > 0 ? ` + ₹${meter.fixed_charge} fixed` : ''}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Reading date" htmlFor="r-date" error={e.date?.message}><Input id="r-date" type="date" max={today} {...register('date')} /></Field>
        <Field label={`New reading (${meter.unit_of_measure})`} htmlFor="r-value" error={e.value?.message}><Input id="r-value" inputMode="decimal" aria-invalid={!!e.value || lower} {...register('value')} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={correction} onChange={(ev) => setCorrection(ev.target.checked)} /> Meter replaced or reset (reading went down)</label>
      {correction && (
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 sm:grid-cols-2">
          <Field label="What happened" htmlFor="r-reason"><Input id="r-reason" placeholder="e.g. Meter replaced on 20 Aug" {...register('correction_reason')} /></Field>
          <Field label={`Actual units used (${meter.unit_of_measure})`} htmlFor="r-cons"><Input id="r-cons" inputMode="decimal" {...register('corrected_consumption')} /></Field>
        </div>
      )}
      <div className="rounded-lg border border-slate-200 p-3 text-sm">
        {lower ? <p className="text-red-700">Lower than the last reading. Tick the box above if the meter was replaced or reset.</p> : (
          <p>Used: <strong>{units > 0 ? Number(units.toFixed(3)) : 0} {meter.unit_of_measure}</strong>{createCharge && estimate > 0 && <> · Bill: <strong>{formatMoney(fromPaise(estimate))}</strong></>}</p>
        )}
      </div>
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" {...register('create_charge')} /> Create the bill now</label>
        {createCharge && <Field label="Bill for month" htmlFor="r-period" error={e.period?.message}><Input id="r-period" type="month" {...register('period')} /></Field>}
      </div>
      <Field label="Note" htmlFor="r-note"><Input id="r-note" {...register('note')} /></Field>
      <FormActions onCancel={onCancel} submitLabel="Save reading" loading={formState.isSubmitting} />
    </form>
  )
}

// ---------------------------------------------------------------- deposit
const depositSchema = z.object({
  type: z.enum(['received', 'additional']),
  amount: moneyString.refine((v) => toPaise(v) > 0, 'Must be more than zero'),
  date: dateISO.refine(notFuture, 'Cannot be in the future'),
  method: z.enum(['cash', 'bank_transfer', 'upi', 'cheque', 'other']),
  reference: z.string().trim().max(120),
  note: z.string().trim().max(500),
  change_reason: z.string().trim().max(500),
})
const depositEditSchema = depositSchema.extend({ change_reason: z.string().trim().min(3, 'Please give a reason').max(500) })
type DepositValues = z.infer<typeof depositSchema>

/** Records a deposit, or corrects the entry passed as `editing`. */
export function DepositForm({ occupancyId, suggested, editing, onDone, onCancel }: { occupancyId: string; suggested?: string; editing?: DepositTransaction; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<DepositValues>({
    resolver: zodResolver(editing ? depositEditSchema : depositSchema),
    defaultValues: editing ? {
      type: editing.type === 'additional' ? 'additional' : 'received', amount: String(editing.amount), date: editing.transaction_date,
      method: editing.method ?? 'other', reference: editing.reference, note: editing.reason, change_reason: '',
    } : { type: 'received', amount: suggested && toPaise(suggested) > 0 ? suggested : '', date: todayISO(), method: 'upi', reference: '', note: '', change_reason: '' },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      const input = { type: v.type, amount: v.amount, date: v.date, method: v.method, reference: v.reference, note: v.note }
      if (editing) await editDeposit(editing.id, { ...input, reason: v.change_reason })
      else await recordDeposit({ occupancyId, ...input })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Type" htmlFor="d-type">
          <Select id="d-type" {...register('type')}>
            <option value="received">Deposit received</option>
            <option value="additional">Additional deposit</option>
          </Select>
        </Field>
        <Field label="Amount (₹)" htmlFor="d-amount" error={e.amount?.message}><Input id="d-amount" inputMode="decimal" aria-invalid={!!e.amount} {...register('amount')} /></Field>
        <Field label="Date received" htmlFor="d-date" error={e.date?.message}><Input id="d-date" type="date" max={todayISO()} {...register('date')} /></Field>
        <Field label="Method" htmlFor="d-method">
          <Select id="d-method" {...register('method')}>{methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Select>
        </Field>
        <Field label="Reference" htmlFor="d-ref"><Input id="d-ref" {...register('reference')} /></Field>
        <Field label="Note" htmlFor="d-note"><Input id="d-note" {...register('note')} /></Field>
      </div>
      {editing && (
        <Field label="Reason for the change" htmlFor="d-why" error={e.change_reason?.message} hint="The tenant can see the old amount and this reason.">
          <Input id="d-why" placeholder="e.g. Wrong amount entered" aria-invalid={!!e.change_reason} {...register('change_reason')} />
        </Field>
      )}
      <p className="text-xs text-slate-500">Deductions and refunds are handled when the tenant moves out, under Settle deposit.</p>
      <FormActions onCancel={onCancel} submitLabel={editing ? 'Save changes' : 'Save deposit'} loading={formState.isSubmitting} />
    </form>
  )
}

