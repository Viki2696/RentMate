import { useState } from 'react'
import { Link } from 'react-router'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Check, ImageUp, X } from 'lucide-react'
import { useAsync } from '../lib/useAsync'
import { friendlyError } from '../lib/errors'
import { formatDate, formatDateTime, formatMoney, todayISO } from '../lib/format'
import { CHARGE_LABEL, formatPeriod, METHOD_LABEL, toPaise } from '../lib/money'
import { moneyString } from '../lib/validation'
import { PHOTO_TYPES } from '../lib/images'
import type { PaymentMethod, ProofStatus } from '../lib/types'
import type { ChargeRow } from '../services/billing'
import { listProofs, proofImageUrls, rejectProof, submitProof, verifyProof, type ProofRow } from '../services/proofs'
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, Input, Modal, Select, Spinner, Textarea } from './ui'

const methods: PaymentMethod[] = ['upi', 'bank_transfer', 'cash', 'cheque', 'other']

export function ProofStatusBadge({ status }: { status: ProofStatus }) {
  if (status === 'verified') return <Badge tone="green">Verified</Badge>
  if (status === 'rejected') return <Badge tone="red">Not accepted</Badge>
  return <Badge tone="amber">Waiting for check</Badge>
}

function billLabel(c: { description: string; charge_type: string; billing_period: string }) {
  return c.description || `${CHARGE_LABEL[c.charge_type as keyof typeof CHARGE_LABEL]} ${formatPeriod(c.billing_period)}`
}

// ------------------------------------------------------------------ tenant: send a proof
const schema = z.object({
  chargeId: z.string(),
  amount: moneyString.refine((v) => toPaise(v) > 0, 'Must be more than zero'),
  paidOn: z.iso.date('Choose a date').refine((d) => d <= todayISO(), 'Cannot be in the future'),
  method: z.enum(['cash', 'bank_transfer', 'upi', 'cheque', 'other']),
  reference: z.string().trim().max(120),
  note: z.string().trim().max(500),
})
type Values = z.infer<typeof schema>

export function SendProofForm({ tenantId, unpaid, chargeId, onDone, onCancel }: {
  tenantId: string; unpaid: ChargeRow[]; chargeId?: string; onDone: () => void; onCancel: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const first = unpaid.find((c) => c.charge_id === chargeId) ?? (chargeId === undefined ? unpaid[0] : undefined)
  const { register, handleSubmit, formState, setValue } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { chargeId: first?.charge_id ?? '', amount: first ? String(first.outstanding) : '', paidOn: todayISO(), method: 'upi', reference: '', note: '' },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    if (!file) { setFileError('Add a screenshot of your payment'); return }
    try {
      await submitProof({ tenantId, file, amount: v.amount, paidOn: v.paidOn, method: v.method as PaymentMethod, reference: v.reference, note: v.note, chargeId: v.chargeId || null })
      onDone()
    } catch (err) {
      setError(friendlyError(err))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <Field label="Which bill did you pay?" htmlFor="pf-bill">
        <Select id="pf-bill" {...register('chargeId', {
          onChange: (ev) => { const c = unpaid.find((x) => x.charge_id === ev.target.value); if (c) setValue('amount', String(c.outstanding)) },
        })}>
          {unpaid.map((c) => <option key={c.charge_id} value={c.charge_id}>{billLabel(c)} · {formatMoney(c.outstanding)} unpaid</option>)}
          <option value="">Not for one bill / advance</option>
        </Select>
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Amount paid (₹)" htmlFor="pf-amount" error={e.amount?.message}><Input id="pf-amount" inputMode="decimal" aria-invalid={!!e.amount} {...register('amount')} /></Field>
        <Field label="Date paid" htmlFor="pf-date" error={e.paidOn?.message}><Input id="pf-date" type="date" max={todayISO()} {...register('paidOn')} /></Field>
        <Field label="Paid by" htmlFor="pf-method">
          <Select id="pf-method" {...register('method')}>{methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Select>
        </Field>
        <Field label="UPI / transaction ID" htmlFor="pf-ref" hint="Optional"><Input id="pf-ref" {...register('reference')} /></Field>
      </div>
      <Field label="Screenshot of the payment" htmlFor="pf-file" error={fileError ?? undefined}>
        <Input id="pf-file" type="file" accept={PHOTO_TYPES.join(',')} aria-invalid={!!fileError}
          onChange={(ev) => { setFileError(null); setFile(ev.target.files?.[0] ?? null) }} />
      </Field>
      <Field label="Message to your landlord" htmlFor="pf-note" hint="Optional"><Textarea id="pf-note" rows={2} {...register('note')} /></Field>
      <p className="text-xs text-slate-500">Your landlord checks the screenshot. Once they verify it, the bill shows as paid and you get a receipt.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}><ImageUp className="size-4" /> Send proof</Button>
      </div>
    </form>
  )
}

/** Tenant: their own proofs and what happened to each. */
export function MyProofsList({ refresh }: { refresh: number }) {
  const { data, error, loading, reload } = useAsync(() => listProofs(), [refresh])
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  if (data!.length === 0) return <p className="mb-6 text-sm text-slate-500">You have not sent any payment proofs yet.</p>
  return (
    <Card className="mb-6">
      <ul className="divide-y divide-slate-100 text-sm">
        {data!.map((p) => (
          <li key={p.id} className="space-y-1 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{formatMoney(p.amount)} <span className="font-normal text-slate-600">· {METHOD_LABEL[p.method]} on {formatDate(p.paid_on)}</span></span>
              <ProofStatusBadge status={p.status} />
            </div>
            {p.charge && <p className="text-xs text-slate-500">For {billLabel(p.charge)}</p>}
            {p.status === 'rejected' && <p className="text-xs text-red-700">Landlord's note: {p.review_note}</p>}
            {p.status === 'verified' && p.payment_id && <Link to={`/portal/receipts/${p.payment_id}`} className="text-xs text-brand-700 underline">View receipt</Link>}
          </li>
        ))}
      </ul>
    </Card>
  )
}

// ------------------------------------------------------------------ landlord: check proofs
export function ProofsTab({ onChanged }: { onChanged?: () => void }) {
  const [show, setShow] = useState<ProofStatus | 'all'>('pending')
  const [refresh, setRefresh] = useState(0)
  const [rejecting, setRejecting] = useState<ProofRow | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(async () => {
    const proofs = await listProofs(show === 'all' ? undefined : show)
    const urls = await proofImageUrls(proofs.map((p) => p.storage_path))
    return { proofs, urls }
  }, [show, refresh])
  const changed = () => { setRefresh((n) => n + 1); onChanged?.() }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">Screenshots your tenants sent after paying. Verifying one records the payment and makes a receipt.</p>
        <Select aria-label="Show" value={show} onChange={(e) => setShow(e.target.value as ProofStatus | 'all')} className="sm:w-56">
          <option value="pending">Waiting for you</option>
          <option value="verified">Verified</option>
          <option value="rejected">Not accepted</option>
          <option value="all">All</option>
        </Select>
      </div>
      {actionError && <ErrorBanner message={actionError} />}
      {loading && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.proofs.length === 0 && (
        <EmptyState icon={<ImageUp className="size-10" />} title={show === 'pending' ? 'Nothing to check' : 'No proofs here'}
          description="When a tenant sends a payment screenshot, it shows up here." />
      )}
      {data && data.proofs.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {data.proofs.map((p) => {
            const url = data.urls.get(p.storage_path)
            return (
              <Card key={p.id} className="flex gap-3 p-3">
                {url ? (
                  <a href={url} target="_blank" rel="noreferrer" className="shrink-0" aria-label={`Open ${p.tenant.full_name}'s screenshot`}>
                    <img src={url} alt={`Payment screenshot from ${p.tenant.full_name}`} className="h-36 w-24 rounded-md border border-slate-200 object-cover" />
                  </a>
                ) : <div className="h-36 w-24 shrink-0 rounded-md bg-slate-100" />}
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-semibold">{p.tenant.full_name}</span>
                    <ProofStatusBadge status={p.status} />
                  </div>
                  <p className="text-lg font-semibold">{formatMoney(p.amount)}</p>
                  <p className="text-slate-600">{METHOD_LABEL[p.method]} on {formatDate(p.paid_on)}{p.reference && <> · Ref {p.reference}</>}</p>
                  <p className="text-xs text-slate-500">{p.charge ? `For ${billLabel(p.charge)}` : 'Not linked to one bill'} · sent {formatDateTime(p.created_at)}</p>
                  {p.note && <p className="text-xs text-slate-600">“{p.note}”</p>}
                  {p.status === 'rejected' && <p className="text-xs text-red-700">Your note: {p.review_note}</p>}
                  {p.status === 'verified' && p.payment_id && <Link to={`/app/receipts/${p.payment_id}`} className="text-xs text-brand-700 underline">View receipt</Link>}
                  {p.status === 'pending' && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button loading={busy === p.id} onClick={async () => {
                        setBusy(p.id); setActionError(null)
                        try { await verifyProof(p.id); changed() } catch (err) { setActionError(friendlyError(err)) } finally { setBusy(null) }
                      }}><Check className="size-4" /> Verify, money received</Button>
                      <Button variant="secondary" onClick={() => setRejecting(p)}><X className="size-4" /> Reject</Button>
                    </div>
                  )}
                </div>
              </Card>
            )
          })}
        </div>
      )}
      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject payment proof">
        {rejecting && <RejectForm proof={rejecting} onCancel={() => setRejecting(null)} onDone={() => { setRejecting(null); changed() }} />}
      </Modal>
    </>
  )
}

function RejectForm({ proof, onDone, onCancel }: { proof: ProofRow; onDone: () => void; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  return (
    <form className="space-y-4" onSubmit={async (e) => {
      e.preventDefault()
      setSaving(true); setError(null)
      try { await rejectProof(proof.id, reason); onDone() } catch (err) { setError(friendlyError(err)) } finally { setSaving(false) }
    }}>
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-600">{proof.tenant.full_name} will see your reason. Nothing is recorded as paid.</p>
      <Field label="Reason" htmlFor="rj-reason"><Textarea id="rj-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Money not received in my account" /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="danger" loading={saving}>Reject</Button>
      </div>
    </form>
  )
}
