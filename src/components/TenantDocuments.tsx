import { useState } from 'react'
import { BadgeCheck, IdCard, Plus } from 'lucide-react'
import { useAsync } from '../lib/useAsync'
import { friendlyError } from '../lib/errors'
import { formatDate, formatDateTime } from '../lib/format'
import { PHOTO_TYPES } from '../lib/images'
import {
  DOC_LABEL, documentPhotoUrls, listDocuments, reviewDocument, submitDocument, type DocStatus, type DocType, type TenantDocument,
} from '../services/documents'
import { listMyDocumentStatus } from '../services/tenantLinks'
import { Badge, Button, Card, ErrorBanner, Field, Input, Modal, Select, Spinner, Textarea } from './ui'

export function DocStatusBadge({ status }: { status: DocStatus }) {
  if (status === 'verified') return <Badge tone="green">Verified</Badge>
  if (status === 'rejected') return <Badge tone="red">Please upload again</Badge>
  return <Badge tone="amber">Waiting for check</Badge>
}

function numberLabel(d: TenantDocument) {
  return d.doc_type === 'aadhaar' ? `XXXX XXXX ${d.id_number}` : d.id_number
}

function DocCard({ doc, urls, children }: { doc: TenantDocument; urls: Map<string, string>; children?: React.ReactNode }) {
  const photos = [doc.front_path, doc.back_path].filter((p): p is string => !!p)
  return (
    <Card className="p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-semibold"><IdCard className="size-4 text-slate-500" aria-hidden /> {DOC_LABEL[doc.doc_type]}</span>
        <DocStatusBadge status={doc.status} />
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-500">Number</dt><dd className="font-medium">{numberLabel(doc)}</dd>
        <dt className="text-slate-500">Name on card</dt><dd>{doc.name_on_card}</dd>
        {doc.organisation && <><dt className="text-slate-500">{doc.doc_type === 'student_id' ? 'College' : 'Company'}</dt><dd>{doc.organisation}</dd></>}
        {doc.valid_until && <><dt className="text-slate-500">Valid until</dt><dd>{formatDate(doc.valid_until)}</dd></>}
        <dt className="text-slate-500">Added</dt><dd>{formatDateTime(doc.created_at)}{doc.added_by_landlord ? ' by landlord' : ''}</dd>
      </dl>
      {doc.status === 'rejected' && doc.review_note && <p className="mt-2 text-sm text-red-700">Landlord's note: {doc.review_note}</p>}
      <div className="mt-2 flex gap-2">
        {photos.map((p, i) => {
          const url = urls.get(p)
          return url ? (
            <a key={p} href={url} target="_blank" rel="noreferrer" aria-label={`Open ${DOC_LABEL[doc.doc_type]} photo ${i + 1}`}>
              <img src={url} alt={`${DOC_LABEL[doc.doc_type]} ${i === 0 ? 'front' : 'back'}`} className="h-24 w-36 rounded-md border border-slate-200 object-cover" />
            </a>
          ) : <div key={p} className="h-24 w-36 rounded-md bg-slate-100" />
        })}
      </div>
      {children}
    </Card>
  )
}

// ------------------------------------------------------------------ tenant
export function MyDocuments({ tenantId }: { tenantId: string }) {
  const [adding, setAdding] = useState<DocType | null>(null)
  const { data, error, loading, reload } = useAsync(async () => {
    const docs = await listDocuments()
    return { docs, urls: await documentPhotoUrls(docs) }
  }, [])
  const has = (t: DocType) => data?.docs.some((d) => d.doc_type === t)
  return (
    <Card className="p-4">
      <h2 className="font-semibold">ID documents</h2>
      <p className="mt-1 text-sm text-slate-600">Add your Aadhaar and your student or employee ID card. Only you and your landlord can see them.</p>
      {loading && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && (
        <div className="mt-3 space-y-3">
          {data.docs.map((d) => (
            <DocCard key={d.id} doc={d} urls={data.urls}>
              <button type="button" className="mt-2 text-sm text-brand-700 underline" onClick={() => setAdding(d.doc_type)}>Upload a new one</button>
            </DocCard>
          ))}
          <div className="flex flex-wrap gap-2">
            {!has('aadhaar') && <Button variant="secondary" onClick={() => setAdding('aadhaar')}><Plus className="size-4" /> Add Aadhaar</Button>}
            {!has('student_id') && !has('employee_id') && (
              <>
                <Button variant="secondary" onClick={() => setAdding('student_id')}><Plus className="size-4" /> Add student ID</Button>
                <Button variant="secondary" onClick={() => setAdding('employee_id')}><Plus className="size-4" /> Add employee ID</Button>
              </>
            )}
          </div>
        </div>
      )}
      <Modal open={adding !== null} onClose={() => setAdding(null)} title={adding ? `Add ${DOC_LABEL[adding]}` : ''}>
        {adding && <DocumentForm tenantId={tenantId} type={adding} onCancel={() => setAdding(null)} onDone={() => { setAdding(null); void reload() }} />}
      </Modal>
    </Card>
  )
}

/** On a private link: documents can be added, and only show as received. Details and photos stay hidden. */
export function MyDocumentsByLink({ tenantId }: { tenantId: string }) {
  const [adding, setAdding] = useState<DocType | null>(null)
  const { data, error, loading, reload } = useAsync(listMyDocumentStatus, [])
  const has = (t: DocType) => data?.some((d) => d.doc_type === t)
  return (
    <Card className="p-4">
      <h2 className="font-semibold">ID documents</h2>
      <p className="mt-1 text-sm text-slate-600">Add your Aadhaar and your student or employee ID card. Only your landlord can open them. To keep them safe, the photos are not shown on this link again.</p>
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && (
        <div className="mt-3 space-y-3">
          {data.map((d) => (
            <div key={d.id} className="rounded-lg border border-slate-200 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-semibold"><IdCard className="size-4 text-slate-500" aria-hidden /> {DOC_LABEL[d.doc_type]}</span>
                <DocStatusBadge status={d.status} />
              </div>
              <p className="mt-1 text-slate-600">Added {formatDateTime(d.created_at)}{d.added_by_landlord ? ' by landlord' : ''}</p>
              {d.status === 'rejected' && d.review_note && <p className="mt-1 text-red-700">Landlord's note: {d.review_note}</p>}
              <button type="button" className="mt-2 text-brand-700 underline" onClick={() => setAdding(d.doc_type)}>Upload a new one</button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {!has('aadhaar') && <Button variant="secondary" onClick={() => setAdding('aadhaar')}><Plus className="size-4" /> Add Aadhaar</Button>}
            {!has('student_id') && !has('employee_id') && (
              <>
                <Button variant="secondary" onClick={() => setAdding('student_id')}><Plus className="size-4" /> Add student ID</Button>
                <Button variant="secondary" onClick={() => setAdding('employee_id')}><Plus className="size-4" /> Add employee ID</Button>
              </>
            )}
          </div>
        </div>
      )}
      <Modal open={adding !== null} onClose={() => setAdding(null)} title={adding ? `Add ${DOC_LABEL[adding]}` : ''}>
        {adding && <DocumentForm tenantId={tenantId} type={adding} onCancel={() => setAdding(null)} onDone={() => { setAdding(null); void reload() }} />}
      </Modal>
    </Card>
  )
}

function DocumentForm({ tenantId, type: initialType, byLandlord = false, onDone, onCancel }: {
  tenantId: string; type: DocType; byLandlord?: boolean; onDone: () => void; onCancel: () => void
}) {
  const [type, setType] = useState<DocType>(initialType)
  const [idNumber, setIdNumber] = useState('')
  const [name, setName] = useState('')
  const [org, setOrg] = useState('')
  const [validUntil, setValidUntil] = useState('')
  const [front, setFront] = useState<File | null>(null)
  const [back, setBack] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const aadhaar = type === 'aadhaar'
  return (
    <form className="space-y-4" noValidate onSubmit={async (e) => {
      e.preventDefault()
      setError(null)
      if (!idNumber.trim() || !name.trim()) return setError('Fill in the number and the name on the card.')
      if (!aadhaar && org.trim().length < 2) return setError(`Enter the ${type === 'student_id' ? 'college' : 'company'} name.`)
      if (!front) return setError('Add a photo of the front of the card.')
      setSaving(true)
      try {
        await submitDocument({ tenantId, type, idNumber, nameOnCard: name, organisation: org, validUntil: validUntil || null, front, back, byLandlord })
        onDone()
      } catch (err) {
        setError(friendlyError(err))
      } finally {
        setSaving(false)
      }
    }}>
      {error && <ErrorBanner message={error} />}
      {initialType !== 'aadhaar' && (
        <Field label="Card type" htmlFor="doc-type">
          <Select id="doc-type" value={type} onChange={(e) => setType(e.target.value as DocType)}>
            <option value="student_id">Student ID card</option>
            <option value="employee_id">Employee ID card</option>
          </Select>
        </Field>
      )}
      <Field label={aadhaar ? 'Aadhaar number' : 'ID number on the card'} htmlFor="doc-number"
        hint={aadhaar ? 'Only the last 4 digits are saved. You can type just those.' : undefined}>
        <Input id="doc-number" inputMode={aadhaar ? 'numeric' : 'text'} autoComplete="off" value={idNumber} onChange={(e) => setIdNumber(e.target.value)} />
      </Field>
      <Field label="Name as on the card" htmlFor="doc-name"><Input id="doc-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {!aadhaar && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={type === 'student_id' ? 'College / institute' : 'Company'} htmlFor="doc-org"><Input id="doc-org" value={org} onChange={(e) => setOrg(e.target.value)} /></Field>
          <Field label="Valid until" htmlFor="doc-valid" hint="Optional"><Input id="doc-valid" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
        </div>
      )}
      <Field label="Photo of the front" htmlFor="doc-front">
        <Input id="doc-front" type="file" accept={PHOTO_TYPES.join(',')} onChange={(e) => setFront(e.target.files?.[0] ?? null)} />
      </Field>
      <Field label="Photo of the back" htmlFor="doc-back" hint="Optional">
        <Input id="doc-back" type="file" accept={PHOTO_TYPES.join(',')} onChange={(e) => setBack(e.target.files?.[0] ?? null)} />
      </Field>
      {aadhaar && (
        <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
          Please upload a <strong>masked Aadhaar</strong> (first 8 digits hidden). You can download one from the official UIDAI website or mAadhaar app, or cover the first 8 digits before taking the photo.
        </p>
      )}
      {byLandlord && <p className="text-xs text-slate-600">Documents you add are marked as verified. The tenant can see them and can upload a newer one.</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={saving}>Save</Button>
      </div>
    </form>
  )
}

// ------------------------------------------------------------------ landlord
export function TenantDocumentsReview({ tenantId }: { tenantId: string }) {
  const [adding, setAdding] = useState<DocType | null>(null)
  const [rejecting, setRejecting] = useState<TenantDocument | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(async () => {
    const docs = await listDocuments(tenantId)
    return { docs, urls: await documentPhotoUrls(docs) }
  }, [tenantId])
  return (
    <section className="mb-6">
      <h2 className="mb-3 font-semibold">ID documents</h2>
      {actionError && <ErrorBanner message={actionError} />}
      {loading && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.docs.length === 0 && <p className="text-sm text-slate-500">No ID documents yet. The tenant can add them from their Profile, or you can add them here.</p>}
      {data && data.docs.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {data.docs.map((d) => (
            <DocCard key={d.id} doc={d} urls={data.urls}>
              {d.status !== 'verified' && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button loading={busy === d.id} onClick={async () => {
                    setBusy(d.id); setActionError(null)
                    try { await reviewDocument(d.id, 'verified'); await reload() } catch (e) { setActionError(friendlyError(e)) } finally { setBusy(null) }
                  }}><BadgeCheck className="size-4" /> Mark as verified</Button>
                  {d.status === 'pending' && <Button variant="secondary" onClick={() => setRejecting(d)}>Ask to upload again</Button>}
                </div>
              )}
              <button type="button" className="mt-2 text-sm text-brand-700 underline" onClick={() => setAdding(d.doc_type)}>Upload a new one</button>
            </DocCard>
          ))}
        </div>
      )}
      {data && (
        <div className="mt-3 flex flex-wrap gap-2">
          {!data.docs.some((d) => d.doc_type === 'aadhaar') && <Button variant="secondary" onClick={() => setAdding('aadhaar')}><Plus className="size-4" /> Add Aadhaar</Button>}
          {!data.docs.some((d) => d.doc_type === 'student_id' || d.doc_type === 'employee_id') && (
            <>
              <Button variant="secondary" onClick={() => setAdding('student_id')}><Plus className="size-4" /> Add student ID</Button>
              <Button variant="secondary" onClick={() => setAdding('employee_id')}><Plus className="size-4" /> Add employee ID</Button>
            </>
          )}
        </div>
      )}
      <Modal open={adding !== null} onClose={() => setAdding(null)} title={adding ? `Add ${DOC_LABEL[adding]}` : ''}>
        {adding && <DocumentForm tenantId={tenantId} type={adding} byLandlord onCancel={() => setAdding(null)} onDone={() => { setAdding(null); void reload() }} />}
      </Modal>
      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Ask the tenant to upload again">
        {rejecting && <RejectDocForm doc={rejecting} onCancel={() => setRejecting(null)} onDone={() => { setRejecting(null); void reload() }} />}
      </Modal>
    </section>
  )
}

function RejectDocForm({ doc, onDone, onCancel }: { doc: TenantDocument; onDone: () => void; onCancel: () => void }) {
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  return (
    <form className="space-y-4" onSubmit={async (e) => {
      e.preventDefault(); setSaving(true); setError(null)
      try { await reviewDocument(doc.id, 'rejected', note); onDone() } catch (err) { setError(friendlyError(err)) } finally { setSaving(false) }
    }}>
      {error && <ErrorBanner message={error} />}
      <Field label="What should they fix?" htmlFor="doc-note"><Textarea id="doc-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Photo is blurry, please upload a clearer one" /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="danger" loading={saving}>Send</Button>
      </div>
    </form>
  )
}
