import { useAuth } from '../auth/AuthProvider'
import { useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Camera, ImageOff, MessageSquare, X } from 'lucide-react'
import { friendlyError, unwrap } from '../lib/errors'
import { formatDateTime, todayISO } from '../lib/format'
import { MAX_PHOTOS } from '../lib/images'
import { METHOD_LABEL, toPaise } from '../lib/money'
import { moneyString } from '../lib/validation'
import { useAsync } from '../lib/useAsync'
import { supabase } from '../lib/supabase'
import type { PaymentMethod, TicketCategory, TicketEvent, TicketPriority, TicketStatus } from '../lib/types'
import { addComment, createMyTicket, createUnitTicket, recordExpense, updateTicket, uploadPhotos, type PhotoWithUrl, type TicketRow } from '../services/maintenance'
import { Badge, Button, ErrorBanner, Field, Input, Select, Spinner, Textarea } from './ui'

export const CATEGORY_LABEL: Record<TicketCategory, string> = {
  plumbing: 'Plumbing / water', electrical: 'Electrical', appliance: 'Appliance', furniture: 'Furniture / fittings',
  cleaning: 'Cleaning', pest_control: 'Pest control', internet: 'Internet / TV', other: 'Other',
}
export const STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'Open', in_progress: 'In progress', on_hold: 'On hold', resolved: 'Resolved', closed: 'Closed', cancelled: 'Cancelled',
}
export const PRIORITY_LABEL: Record<TicketPriority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
const categories = Object.keys(CATEGORY_LABEL) as TicketCategory[]
const priorities = Object.keys(PRIORITY_LABEL) as TicketPriority[]
export const OPEN_STATUSES: TicketStatus[] = ['open', 'in_progress', 'on_hold']

export function TicketStatusBadge({ status }: { status: TicketStatus }) {
  const tone = ({ open: 'amber', in_progress: 'blue', on_hold: 'slate', resolved: 'green', closed: 'slate', cancelled: 'slate' } as const)[status]
  return <Badge tone={tone}>{STATUS_LABEL[status]}</Badge>
}
export function PriorityBadge({ priority }: { priority: TicketPriority }) {
  if (priority === 'normal') return null
  const tone = ({ low: 'slate', normal: 'slate', high: 'amber', urgent: 'red' } as const)[priority]
  return <Badge tone={tone}>{PRIORITY_LABEL[priority]}</Badge>
}

// ---------------------------------------------------------------- photos
export function PhotoPicker({ files, setFiles, max = MAX_PHOTOS }: { files: File[]; setFiles: (f: File[]) => void; max?: number }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div>
      <input
        ref={input} type="file" accept="image/*" multiple className="sr-only" aria-label="Add photos"
        onChange={(e) => { setFiles([...files, ...Array.from(e.target.files ?? [])].slice(0, max)); e.target.value = '' }}
      />
      <div className="flex flex-wrap gap-2">
        {files.map((f, i) => (
          <div key={i} className="relative size-20 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
            <img src={URL.createObjectURL(f)} alt={`Photo ${i + 1}`} className="size-full object-cover" />
            <button type="button" aria-label={`Remove photo ${i + 1}`} className="absolute right-0.5 top-0.5 rounded-full bg-white/90 p-0.5" onClick={() => setFiles(files.filter((_, j) => j !== i))}><X className="size-3.5" /></button>
          </div>
        ))}
        {files.length < max && (
          <button type="button" onClick={() => input.current?.click()} className="flex size-20 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 text-xs text-slate-600 hover:bg-slate-50">
            <Camera className="size-5" /> Add photo
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-slate-500">Up to {max} photos. Large photos are shrunk automatically.</p>
    </div>
  )
}

export function PhotoGrid({ photos }: { photos: PhotoWithUrl[] }) {
  if (photos.length === 0) return <p className="text-sm text-slate-500">No photos.</p>
  return (
    <div className="flex flex-wrap gap-2">
      {photos.map((p, i) => p.url ? (
        <a key={p.id} href={p.url} target="_blank" rel="noreferrer" className="block size-24 overflow-hidden rounded-lg border border-slate-200">
          <img src={p.url} alt={`Photo ${i + 1}`} className="size-full object-cover" loading="lazy" />
        </a>
      ) : (
        <div key={p.id} className="flex size-24 items-center justify-center rounded-lg border border-slate-200 text-slate-400"><ImageOff className="size-5" aria-label="Photo unavailable" /></div>
      ))}
    </div>
  )
}

export function AddPhotos({ ticketId, current, onDone }: { ticketId: string; current: number; onDone: () => void }) {
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (current >= MAX_PHOTOS) return null
  return (
    <div className="mt-3 space-y-2">
      {error && <ErrorBanner message={error} />}
      <PhotoPicker files={files} setFiles={setFiles} max={MAX_PHOTOS - current} />
      {files.length > 0 && (
        <Button variant="secondary" loading={busy} onClick={async () => {
          setBusy(true); setError(null)
          try { await uploadPhotos(ticketId, files); setFiles([]); onDone() } catch (e) { setError(friendlyError(e)) } finally { setBusy(false) }
        }}>Upload {files.length} photo{files.length > 1 ? 's' : ''}</Button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- history
function describe(e: TicketEvent, myId: string | undefined): string {
  const who = e.actor_id === myId ? 'You' : e.actor_role === 'tenant' ? 'Tenant' : e.actor_role === 'manager' ? 'Manager' : 'Landlord'
  switch (e.event_type) {
    case 'created': return `${who} raised the request`
    case 'status': return `${who} changed the status: ${STATUS_LABEL[e.from_value as TicketStatus] ?? e.from_value} → ${STATUS_LABEL[e.to_value as TicketStatus] ?? e.to_value}`
    case 'priority': return `Priority: ${PRIORITY_LABEL[e.from_value as TicketPriority]} → ${PRIORITY_LABEL[e.to_value as TicketPriority]}`
    case 'assignee': return e.to_value ? `Assigned to ${e.to_value}` : 'Assignment removed'
    case 'resolution': return 'Resolution note'
    case 'photo': return `${who} added a photo`
    case 'comment': return who
  }
}

export function Timeline({ events }: { events: TicketEvent[] }) {
  const { profile } = useAuth()
  return (
    <ol className="space-y-3">
      {events.map((e) => (
        <li key={e.id} className={`text-sm ${e.event_type === 'comment' ? 'rounded-lg bg-slate-50 p-3' : ''}`}>
          <p className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="font-medium">{e.event_type === 'comment' && <MessageSquare className="mr-1 inline size-3.5" />}{describe(e, profile?.id)}</span>
            <span className="text-xs text-slate-500">{formatDateTime(e.created_at)}</span>
          </p>
          {e.message && <p className="mt-1 whitespace-pre-wrap text-slate-700">{e.message}</p>}
        </li>
      ))}
    </ol>
  )
}

export function CommentBox({ ticketId, onDone }: { ticketId: string; onDone: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <form className="mt-3 space-y-2" onSubmit={async (e) => {
      e.preventDefault()
      if (!text.trim()) return
      setBusy(true); setError(null)
      try { await addComment(ticketId, text.trim()); setText(''); onDone() } catch (err) { setError(friendlyError(err)) } finally { setBusy(false) }
    }}>
      {error && <ErrorBanner message={error} />}
      <Field label="Reply" htmlFor="tc-msg"><Textarea id="tc-msg" rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <div className="flex justify-end"><Button type="submit" variant="secondary" loading={busy} disabled={!text.trim()}>Send reply</Button></div>
    </form>
  )
}

// ---------------------------------------------------------------- forms
const ticketSchema = z.object({
  category: z.enum(categories as [TicketCategory, ...TicketCategory[]]),
  title: z.string().trim().min(3, 'Say in a few words what is wrong').max(120),
  description: z.string().trim().max(2000),
})
type TicketValues = z.infer<typeof ticketSchema>

/** Tenant: raise a request for their current unit, with optional photos. */
export function TenantTicketForm({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<TicketValues>({ resolver: zodResolver(ticketSchema), defaultValues: { category: 'plumbing', title: '', description: '' } })
  const submit = handleSubmit(async (v) => {
    setError(null)
    let id: string | null = null
    try {
      id = await createMyTicket(v)
      if (files.length) await uploadPhotos(id, files)
      onDone(id)
    } catch (e) {
      // The request itself was saved; only a photo failed. Open it so photos can be retried.
      if (id) onDone(id)
      else setError(friendlyError(e))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <Field label="What kind of problem?" htmlFor="t-cat"><Select id="t-cat" {...register('category')}>{categories.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></Field>
      <Field label="Short title" htmlFor="t-title" error={e.title?.message}><Input id="t-title" placeholder="e.g. Kitchen tap leaking" aria-invalid={!!e.title} {...register('title')} /></Field>
      <Field label="Details (optional)" htmlFor="t-desc" hint="Where it is, since when, best time to visit"><Textarea id="t-desc" rows={3} {...register('description')} /></Field>
      <div><p className="mb-1 text-sm font-medium text-slate-700">Photos (optional)</p><PhotoPicker files={files} setFiles={setFiles} /></div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}>Send request</Button>
      </div>
    </form>
  )
}

/** Landlord: raise a request for one of their units, optionally shared with the tenant living there. */
export function LandlordTicketForm({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const units = useAsync(async () => {
    type U = { id: string; label: string; property: { name: string }; occupancies: { tenant_id: string; status: string; tenant: { full_name: string } }[] }
    const rows = unwrap(await supabase.from('units').select('id, label, property:properties(name), occupancies(tenant_id, status, tenant:tenants(full_name))').eq('status', 'active')) as unknown as U[]
    return rows.sort((a, b) => `${a.property.name} ${a.label}`.localeCompare(`${b.property.name} ${b.label}`))
  }, [])
  const schema = ticketSchema.extend({ unit_id: z.string().min(1, 'Choose a unit'), priority: z.enum(priorities as [TicketPriority, ...TicketPriority[]]), tenant_id: z.string() })
  type V = z.infer<typeof schema>
  const { register, handleSubmit, formState, watch } = useForm<V>({ resolver: zodResolver(schema), defaultValues: { unit_id: '', category: 'other', title: '', description: '', priority: 'normal', tenant_id: '' } })
  const unitId = watch('unit_id')
  const residents = units.data?.find((u) => u.id === unitId)?.occupancies.filter((o) => o.status === 'active') ?? []
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      onDone(await createUnitTicket({ unitId: v.unit_id, category: v.category, title: v.title, description: v.description, priority: v.priority, tenantId: v.tenant_id || null }))
    } catch (err) { setError(friendlyError(err)) }
  })
  if (units.loading) return <Spinner />
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <Field label="Unit" htmlFor="lt-unit" error={e.unit_id?.message}>
        <Select id="lt-unit" aria-invalid={!!e.unit_id} {...register('unit_id')}>
          <option value="">Choose…</option>
          {units.data?.map((u) => <option key={u.id} value={u.id}>{u.property.name} · {u.label}</option>)}
        </Select>
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Type" htmlFor="lt-cat"><Select id="lt-cat" {...register('category')}>{categories.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></Field>
        <Field label="Priority" htmlFor="lt-pri"><Select id="lt-pri" {...register('priority')}>{priorities.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}</Select></Field>
      </div>
      <Field label="Short title" htmlFor="lt-title" error={e.title?.message}><Input id="lt-title" aria-invalid={!!e.title} {...register('title')} /></Field>
      <Field label="Details (optional)" htmlFor="lt-desc"><Textarea id="lt-desc" rows={2} {...register('description')} /></Field>
      <Field label="Share with tenant" htmlFor="lt-tenant" hint="Shared requests show in that tenant's portal; others stay private to you">
        <Select id="lt-tenant" {...register('tenant_id')}>
          <option value="">Keep private</option>
          {residents.map((r) => <option key={r.tenant_id} value={r.tenant_id}>{r.tenant.full_name}</option>)}
        </Select>
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}>Create request</Button>
      </div>
    </form>
  )
}

/** Landlord: change status, priority, assignee and resolution in one save. */
export function ManageTicketForm({ ticket, onDone }: { ticket: TicketRow; onDone: () => void }) {
  const [status, setStatus] = useState<TicketStatus>(ticket.status)
  const [priority, setPriority] = useState<TicketPriority>(ticket.priority)
  const [assignee, setAssignee] = useState(ticket.assignee)
  const [note, setNote] = useState(ticket.resolution_note)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const finishing = status === 'resolved' || status === 'closed'
  const dirty = status !== ticket.status || priority !== ticket.priority || assignee.trim() !== ticket.assignee || note.trim() !== ticket.resolution_note
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault()
      if (finishing && note.trim().length < 3) return setError('Add a resolution note saying what was done.')
      setBusy(true); setError(null); setSaved(false)
      try {
        await updateTicket(ticket.id, {
          status: status !== ticket.status ? status : undefined,
          priority: priority !== ticket.priority ? priority : undefined,
          assignee: assignee.trim() !== ticket.assignee ? assignee.trim() : undefined,
          resolutionNote: note.trim() !== ticket.resolution_note ? note.trim() : undefined,
        })
        setSaved(true)
        onDone()
      } catch (err) { setError(friendlyError(err)) } finally { setBusy(false) }
    }}>
      {error && <ErrorBanner message={error} />}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Status" htmlFor="mt-status">
          <Select id="mt-status" value={status} onChange={(e) => setStatus(e.target.value as TicketStatus)}>
            {(['open', 'in_progress', 'on_hold', 'resolved', 'closed'] as TicketStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </Select>
        </Field>
        <Field label="Priority" htmlFor="mt-pri">
          <Select id="mt-pri" value={priority} onChange={(e) => setPriority(e.target.value as TicketPriority)}>{priorities.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}</Select>
        </Field>
      </div>
      <Field label="Assigned to" htmlFor="mt-assignee" hint="e.g. plumber's name and phone"><Input id="mt-assignee" maxLength={120} value={assignee} onChange={(e) => setAssignee(e.target.value)} /></Field>
      <Field label={finishing ? 'Resolution note (required)' : 'Resolution note'} htmlFor="mt-note" hint="The tenant can read this"><Textarea id="mt-note" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {status === 'closed' && ticket.status !== 'closed' && <p className="text-xs text-amber-800">Closed requests are final and cannot be reopened.</p>}
      <div className="flex items-center justify-end gap-3">
        {saved && !dirty && <span className="text-sm text-emerald-700">Saved</span>}
        <Button type="submit" loading={busy} disabled={!dirty}>Save changes</Button>
      </div>
    </form>
  )
}

const methods: PaymentMethod[] = ['upi', 'cash', 'bank_transfer', 'cheque', 'other']
const expenseSchema = z.object({
  property_id: z.string(),
  date: z.iso.date('Choose a date').refine((d) => d <= todayISO(), 'Cannot be in the future'),
  amount: moneyString.refine((v) => toPaise(v) > 0, 'Must be more than zero'),
  description: z.string().trim().min(3, 'Say what it was for').max(500),
  vendor: z.string().trim().max(120),
  method: z.enum(['cash', 'bank_transfer', 'upi', 'cheque', 'other']),
  reference: z.string().trim().max(120),
})
type ExpenseValues = z.infer<typeof expenseSchema>

/** Landlord: record what a repair cost. Linked to a request, or to a property. */
export function ExpenseForm({ ticket, onDone, onCancel }: { ticket?: TicketRow; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const props = useAsync(async () => (ticket ? [] : unwrap(await supabase.from('properties').select('id, name').eq('status', 'active').order('name')) as { id: string; name: string }[]), [ticket?.id])
  const { register, handleSubmit, formState } = useForm<ExpenseValues>({
    resolver: zodResolver(expenseSchema.refine((v) => !!ticket || v.property_id !== '', { path: ['property_id'], message: 'Choose a property' })),
    defaultValues: { property_id: '', date: todayISO(), amount: '', description: ticket ? ticket.title : '', vendor: ticket?.assignee ?? '', method: 'upi', reference: '' },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await recordExpense({ propertyId: ticket ? null : v.property_id, unitId: null, ticketId: ticket?.id ?? null, date: v.date, amount: v.amount, description: v.description, vendor: v.vendor, method: v.method, reference: v.reference })
      onDone()
    } catch (err) { setError(friendlyError(err)) }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-600">Your own record of repair costs. Tenants never see expenses. To charge a tenant, add a charge on their page.</p>
      {!ticket && (
        <Field label="Property" htmlFor="ex-prop" error={e.property_id?.message}>
          <Select id="ex-prop" aria-invalid={!!e.property_id} {...register('property_id')}><option value="">Choose…</option>{props.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Amount paid (₹)" htmlFor="ex-amount" error={e.amount?.message}><Input id="ex-amount" inputMode="decimal" aria-invalid={!!e.amount} {...register('amount')} /></Field>
        <Field label="Date paid" htmlFor="ex-date" error={e.date?.message}><Input id="ex-date" type="date" max={todayISO()} {...register('date')} /></Field>
      </div>
      <Field label="What for" htmlFor="ex-desc" error={e.description?.message}><Input id="ex-desc" aria-invalid={!!e.description} {...register('description')} /></Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Paid to" htmlFor="ex-vendor"><Input id="ex-vendor" {...register('vendor')} /></Field>
        <Field label="Method" htmlFor="ex-method"><Select id="ex-method" {...register('method')}>{methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}</Select></Field>
        <Field label="Reference" htmlFor="ex-ref"><Input id="ex-ref" {...register('reference')} /></Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}>Save expense</Button>
      </div>
    </form>
  )
}

