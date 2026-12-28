import { useState } from 'react'
import { Navigate } from 'react-router'
import { Check, Copy, Mail, Plus, UserCog } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import { emailManagerInvite, listDeletedTenants, listManagers, managerInviteLink, removeManager, setManagerCanDelete, type Manager } from '../../services/managers'
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, Input, Modal, PageHeader, Spinner } from '../../components/ui'

/** Landlord only: add or remove managers and decide who may delete tenants. The database enforces this too. */
export default function Managers() {
  const { profile } = useAuth()
  const [inviting, setInviting] = useState<Manager | 'new' | null>(null)
  const [removing, setRemoving] = useState<Manager | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(async () => {
    const [managers, deleted] = await Promise.all([listManagers(), listDeletedTenants()])
    return { managers, deleted }
  }, [])
  if (profile?.role !== 'landlord') return <Navigate to="/app" replace />

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id); setActionError(null)
    try { await fn(); await reload() } catch (e) { setActionError(friendlyError(e)) } finally { setBusy(null) }
  }

  return (
    <>
      <PageHeader
        title="Managers"
        description="A manager signs in with their own login and does the daily work on your properties, tenants, bills and repairs. Only you can add managers or change what they may do."
        actions={<Button className="whitespace-nowrap" onClick={() => setInviting('new')}><Plus className="size-4" /> Add manager</Button>}
      />
      {actionError && <div className="mb-4"><ErrorBanner message={actionError} /></div>}
      {loading && !data && <Spinner />}
      {error && <ErrorBanner message={error} onRetry={reload} />}
      {data && data.managers.length === 0 && (
        <EmptyState icon={<UserCog className="size-10" />} title="No managers yet" description="Add someone you trust to help run your properties." />
      )}
      {data && data.managers.length > 0 && (
        <Card>
          <ul className="divide-y divide-slate-100">
            {data.managers.map((m) => (
              <li key={m.id} className="space-y-3 px-4 py-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-medium">{m.full_name} {m.status === 'active' ? <Badge tone="green">Active</Badge> : <Badge tone="amber">Invited, not opened yet</Badge>}</p>
                    <p className="truncate text-xs text-slate-500">{m.email}</p>
                  </div>
                  <div className="flex gap-2">
                    {m.status === 'invited' && <Button variant="secondary" onClick={() => setInviting(m)}>Send again</Button>}
                    <Button variant="danger" onClick={() => setRemoving(m)}>Remove</Button>
                  </div>
                </div>
                <label className="flex min-h-10 items-center gap-3">
                  <input type="checkbox" className="size-5 accent-brand-700" checked={m.can_delete_tenants} disabled={busy === m.id}
                    onChange={(e) => void act(m.id, () => setManagerCanDelete(m.id, e.target.checked))} />
                  <span>May permanently delete tenants and their history</span>
                </label>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {data && data.deleted.length > 0 && (
        <>
          <h2 className="mb-3 mt-8 font-semibold">Deleted tenants</h2>
          <Card>
            <ul className="divide-y divide-slate-100 text-sm">
              {data.deleted.map((d) => (
                <li key={d.id} className="flex flex-wrap justify-between gap-2 px-4 py-2">
                  <span className="font-medium">{d.full_name}</span>
                  <span className="text-slate-500">{formatDateTime(d.created_at)} by {d.deleted_by_name || 'you'}</span>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}

      <Modal open={!!inviting} onClose={() => { setInviting(null); void reload() }} title={inviting === 'new' ? 'Add manager' : 'Send the invite again'}>
        {inviting && <InviteForm initial={inviting === 'new' ? null : inviting} />}
      </Modal>
      <Modal open={!!removing} onClose={() => setRemoving(null)} title="Remove manager">
        {removing && (
          <div className="space-y-4 text-sm">
            <p><strong>{removing.full_name}</strong> loses access at once and their login is deleted. Everything they entered stays. You can invite them again later.</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setRemoving(null)}>Cancel</Button>
              <Button variant="danger" onClick={() => { const m = removing; setRemoving(null); void act(m.id, () => removeManager(m.id)) }}>Remove manager</Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}

function InviteForm({ initial }: { initial: Manager | null }) {
  const [fullName, setFullName] = useState(initial?.full_name ?? '')
  const [email, setEmail] = useState(initial?.email ?? '')
  const [canDelete, setCanDelete] = useState(initial?.can_delete_tenants ?? false)
  const [busy, setBusy] = useState<'email' | 'link' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [emailed, setEmailed] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  if (emailed)
    return (
      <div className="space-y-3 text-sm" role="status">
        <p className="rounded-lg bg-emerald-50 p-3 text-emerald-800">Invite email sent to <strong>{email}</strong>.</p>
        <p>Ask them to open the email (check Spam too), tap the link and choose a password. They can start straight away.</p>
      </div>
    )
  if (link)
    return (
      <div className="space-y-3 text-sm">
        <p>Share this link with {fullName}. It works once, only for <strong>{email}</strong>, and expires in 7 days.</p>
        <div className="flex gap-2">
          <Input readOnly value={link} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
          <Button variant="secondary" onClick={async () => { await navigator.clipboard.writeText(link); setCopied(true) }}>
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
        <a className="inline-block text-brand-700 underline" href={`https://wa.me/?text=${encodeURIComponent(`Your RentMate manager account: ${link}`)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a>
      </div>
    )

  const run = async (how: 'email' | 'link') => {
    setBusy(how); setError(null)
    const invite = { fullName, email, canDelete }
    try {
      if (how === 'link') setLink(await managerInviteLink(invite))
      else if (await emailManagerInvite(invite)) setEmailed(true)
      else setError('Email confirmation is switched off in Supabase, so no email was sent. Remove this manager and use "Get a link instead".')
    } catch (e) {
      setError(how === 'email' ? `${friendlyError(e)} If the email cannot be sent, use "Get a link instead".` : friendlyError(e))
    } finally { setBusy(null) }
  }

  return (
    <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); void run('email') }}>
      {error && <ErrorBanner message={error} />}
      <Field label="Manager's name" htmlFor="mg-name"><Input id="mg-name" required maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
      <Field label="Manager's email" htmlFor="mg-email" hint="Must not already be used for a RentMate login.">
        <Input id="mg-email" type="email" required readOnly={!!initial} value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-0.5 size-5 accent-brand-700" checked={canDelete} onChange={(e) => setCanDelete(e.target.checked)} />
        <span>May permanently delete tenants and their history. You can change this at any time.</span>
      </label>
      <p className="text-slate-600">They will see all your properties, tenants, ID documents, bills and reports.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" loading={busy === 'link'} disabled={!!busy || !fullName.trim() || !email.trim()} onClick={() => void run('link')}>Get a link instead</Button>
        <Button type="submit" loading={busy === 'email'} disabled={!!busy}><Mail className="size-4" /> Send invite email</Button>
      </div>
    </form>
  )
}
