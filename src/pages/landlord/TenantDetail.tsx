import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { Archive, ArchiveRestore, Check, ChevronLeft, Copy, Home, LogOut, Mail, Pencil, Trash2, UserCheck, UserX } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { canDeleteTenants } from '../../lib/roles'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { formatDate, formatDateTime, formatMoney, ordinal } from '../../lib/format'
import type { OccupancyWithUnit } from '../../lib/types'
import { setTenantLoginAccess } from '../../services/access'
import { TenantDocumentsReview } from '../../components/TenantDocuments'
import { createInvitation, getTenant, listInvitations, revokeInvitation, sendInviteEmail, updateTenant } from '../../services/tenants'
import { listTenantOccupancies } from '../../services/occupancies'
import { listSettlements } from '../../services/settlement'
import { Badge, Button, Card, DetailList, ErrorBanner, Field, Input, Modal, PageHeader, Spinner, StatusBadge } from '../../components/ui'
import { TenantForm } from '../../components/forms/TenantForm'
import { AssignForm } from '../../components/forms/AssignForm'
import { DeleteTenantForm } from '../../components/forms/DeleteTenantForm'
import { MoveOutForm } from '../../components/forms/MoveOutForm'
import { TenantLinkCard } from '../../components/TenantLinkCard'
import { TenantAccount } from '../../components/TenantAccount'

export default function TenantDetail() {
  const { tenantId = '' } = useParams()
  const navigate = useNavigate()
  const { profile } = useAuth()
  const [modal, setModal] = useState<'edit' | 'assign' | 'invite' | 'delete' | null>(null)
  const [movingOut, setMovingOut] = useState<OccupancyWithUnit | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const { data, error, loading, reload } = useAsync(
    async () => {
      const [tenant, occupancies, invitations, settlements] = await Promise.all([
        getTenant(tenantId), listTenantOccupancies(tenantId), listInvitations(tenantId), listSettlements(),
      ])
      return { tenant, occupancies, invitations, settlements: new Map(settlements.map((s) => [s.occupancy_id, s])) }
    },
    [tenantId],
  )

  if (loading && !data) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  if (!data) return null
  const { tenant, occupancies, invitations, settlements } = data
  const unsettled = occupancies.filter((o) => o.status === 'vacated' && !settlements.has(o.id))
  const current = occupancies.find((o) => o.status === 'active')
  const pending = invitations.find((i) => !i.accepted_at && !i.revoked_at && new Date(i.expires_at) > new Date())

  async function run(fn: () => Promise<unknown>) {
    setActionError(null)
    try {
      await fn()
      await reload()
    } catch (e) {
      setActionError(friendlyError(e))
    }
  }

  return (
    <>
      <Link to="/app/tenants" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ChevronLeft className="size-4" /> Tenants</Link>
      <PageHeader
        title={tenant.full_name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={tenant.status} />
            {tenant.auth_user_id
              ? tenant.login_status === 'approved' ? <Badge tone="blue">Portal active</Badge>
                : tenant.login_status === 'rejected' ? <Badge tone="red">Login blocked</Badge>
                : tenant.login_status === 'invited' ? <Badge tone="amber">Invite email sent, not opened yet</Badge>
                : <Badge tone="amber">Login waiting for approval</Badge>
              : pending ? <Badge tone="amber">Invite pending</Badge> : <Badge>No portal login</Badge>}
          </span>
        }
        actions={
          <>
            <Button variant="secondary" onClick={() => setModal('edit')}><Pencil className="size-4" /> Edit</Button>
            {tenant.auth_user_id && tenant.login_status !== 'approved' && tenant.login_status !== 'invited' && <Button onClick={() => run(() => setTenantLoginAccess(tenant.id, 'approved'))}><UserCheck className="size-4" /> Approve login</Button>}
            {tenant.auth_user_id && tenant.login_status === 'pending' && <Button variant="secondary" onClick={() => run(() => setTenantLoginAccess(tenant.id, 'rejected'))}><UserX className="size-4" /> Reject login</Button>}
            {tenant.auth_user_id && tenant.login_status === 'approved' && <Button variant="secondary" onClick={() => run(() => setTenantLoginAccess(tenant.id, 'rejected'))}><UserX className="size-4" /> Block login</Button>}
            {(!tenant.auth_user_id || tenant.login_status === 'invited') && tenant.status === 'active' && <Button variant="secondary" onClick={() => setModal('invite')}><Mail className="size-4" /> {pending || tenant.login_status === 'invited' ? 'Re-invite' : 'Invite to portal'}</Button>}
            <Button variant="secondary" onClick={() => run(() => updateTenant(tenant.id, { status: tenant.status === 'active' ? 'archived' : 'active' }))}>
              {tenant.status === 'active' ? <><Archive className="size-4" /> Archive</> : <><ArchiveRestore className="size-4" /> Restore</>}
            </Button>
            {canDeleteTenants(profile) && <Button variant="danger" onClick={() => setModal('delete')}><Trash2 className="size-4" /> Delete</Button>}
            {!current && tenant.status === 'active' && <Button onClick={() => setModal('assign')}><Home className="size-4" /> Assign unit</Button>}
          </>
        }
      />
      {actionError && <div className="mb-4"><ErrorBanner message={actionError} /></div>}

      <Card className="mb-6 p-4">
        <DetailList
          items={[
            ['Phone', <a key="p" href={`tel:${tenant.phone}`} className="text-brand-700 underline">{tenant.phone}</a>],
            ['Email', tenant.email],
            ['Emergency contact', [tenant.emergency_contact_name, tenant.emergency_contact_phone].filter(Boolean).join(' · ')],
            ['Added', formatDate(tenant.created_at)],
          ]}
        />
        {tenant.notes && <p className="mt-4 whitespace-pre-wrap text-sm text-slate-700">{tenant.notes}</p>}
      </Card>

      <TenantLinkCard key={current?.id ?? 'none'} tenant={tenant} />

      {unsettled.map((o) => (
        <Card key={o.id} className="mb-4 flex flex-wrap items-center justify-between gap-2 border-amber-300 bg-amber-50 p-4">
          <p className="text-sm text-amber-900">Moved out of {o.unit.property.name} · {o.unit.label} on {formatDate(o.move_out_date)}. The deposit is not settled yet.</p>
          <Link to={`/app/settlements/${o.id}`} className="inline-flex min-h-10 items-center rounded-lg bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800">Settle deposit</Link>
        </Card>
      ))}

      {current && (
        <>
          <h2 className="mb-3 font-semibold">Current tenancy</h2>
          <Card className="mb-6 p-4">
            <div className="flex items-start justify-between gap-2">
              <Link to={`/app/units/${current.unit.id}`} className="font-medium text-brand-700 underline">{current.unit.property.name} · {current.unit.label}</Link>
              <Button variant="danger" className="min-h-8 px-2 py-1 text-xs" onClick={() => setMovingOut(current)}><LogOut className="size-3.5" /> Move out</Button>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              <div><dt className="text-xs text-slate-500">Moved in</dt><dd>{formatDate(current.move_in_date)}</dd></div>
              <div><dt className="text-xs text-slate-500">Rent</dt><dd>{current.unit.unit_rent ? `Shares ${formatMoney(current.unit.unit_rent)} unit rent` : formatMoney(current.agreed_rent)}</dd></div>
              <div><dt className="text-xs text-slate-500">Due</dt><dd>{ordinal(current.unit.unit_rent ? current.unit.rent_due_day ?? 5 : current.rent_due_day)} of month</dd></div>
              <div><dt className="text-xs text-slate-500">Deposit agreed</dt><dd>{formatMoney(current.deposit_agreed)}</dd></div>
            </dl>
          </Card>
        </>
      )}

      <TenantAccount tenantId={tenant.id} current={current} onTenancyChanged={() => void reload()} />

      <h2 className="mb-3 font-semibold">Tenancy history</h2>
      {occupancies.length === 0 ? (
        <p className="mb-6 text-sm text-slate-500">Not assigned to any unit yet.</p>
      ) : (
        <Card className="mb-6 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr><th className="px-4 py-2">Unit</th><th className="px-4 py-2">In</th><th className="px-4 py-2">Out</th><th className="px-4 py-2">Status</th><th className="hidden px-4 py-2 text-right sm:table-cell">Rent</th><th className="px-4 py-2"><span className="sr-only">Deposit</span></th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {occupancies.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-2"><Link to={`/app/units/${o.unit.id}`} className="text-brand-700 underline">{o.unit.property.name} · {o.unit.label}</Link></td>
                  <td className="whitespace-nowrap px-4 py-2">{formatDate(o.move_in_date)}</td>
                  <td className="whitespace-nowrap px-4 py-2">{formatDate(o.move_out_date)}</td>
                  <td className="px-4 py-2"><StatusBadge status={o.status} /></td>
                  <td className="hidden px-4 py-2 text-right sm:table-cell">{formatMoney(o.agreed_rent)}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    {o.status === 'vacated' && (
                      <Link to={`/app/settlements/${o.id}`} className="text-xs text-brand-700 underline">
                        {settlements.has(o.id) ? (settlements.get(o.id)!.status === 'refund_pending' ? 'Refund pending' : 'Statement') : 'Settle deposit'}
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <TenantDocumentsReview tenantId={tenant.id} />

      {invitations.length > 0 && (
        <>
          <h2 className="mb-3 font-semibold">Portal invitations</h2>
          <Card>
            <ul className="divide-y divide-slate-100 text-sm">
              {invitations.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <span>{i.email} <span className="text-slate-500">· sent {formatDateTime(i.created_at)}</span></span>
                  {i.accepted_at ? <Badge tone="green">Accepted</Badge>
                    : i.revoked_at ? <Badge>Revoked</Badge>
                    : new Date(i.expires_at) < new Date() ? <Badge>Expired</Badge>
                    : <span className="flex items-center gap-2"><Badge tone="amber">Pending until {formatDateTime(i.expires_at)}</Badge><button type="button" className="text-xs text-red-700 underline" onClick={() => run(() => revokeInvitation(i.id))}>Revoke</button></span>}
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}

      <Modal open={modal === 'edit'} onClose={() => setModal(null)} title="Edit tenant">
        <TenantForm initial={tenant} onCancel={() => setModal(null)} onSubmit={async (v) => { await updateTenant(tenant.id, v); setModal(null); await reload() }} />
      </Modal>
      <Modal open={modal === 'assign'} onClose={() => setModal(null)} title={`Assign ${tenant.full_name} to a unit`}>
        <AssignForm tenantId={tenant.id} onCancel={() => setModal(null)} onDone={() => { setModal(null); void reload() }} />
      </Modal>
      <Modal open={modal === 'invite'} onClose={() => { setModal(null); void reload() }} title="Invite to tenant portal">
        <InviteDialog tenantId={tenant.id} defaultEmail={tenant.email ?? ''} />
      </Modal>
      <Modal open={modal === 'delete'} onClose={() => setModal(null)} title={`Delete ${tenant.full_name}?`}>
        <DeleteTenantForm tenantId={tenant.id} tenantName={tenant.full_name} onCancel={() => setModal(null)} onDone={() => navigate('/app/tenants', { replace: true })} />
      </Modal>
      <Modal open={!!movingOut} onClose={() => setMovingOut(null)} title="Move out tenant">
        {movingOut && <MoveOutForm occupancy={movingOut} tenantName={tenant.full_name} onCancel={() => setMovingOut(null)} onDone={(id) => { setMovingOut(null); navigate(`/app/settlements/${id}`) }} />}
      </Modal>
    </>
  )
}

/** Emails the invitation (or, as a fallback, makes a one-time link to share by WhatsApp or SMS). */
function InviteDialog({ tenantId, defaultEmail }: { tenantId: string; defaultEmail: string }) {
  const [email, setEmail] = useState(defaultEmail)
  const [link, setLink] = useState<string | null>(null)
  const [emailed, setEmailed] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'email' | 'link' | null>(null)
  const [copied, setCopied] = useState(false)

  if (emailed)
    return (
      <div className="space-y-3 text-sm" role="status">
        <p className="rounded-lg bg-emerald-50 p-3 text-emerald-800">Invite email sent to <strong>{emailed}</strong>.</p>
        <p>Ask the tenant to open the email (check Spam too) and tap the link. They choose a password, then you approve their login here.</p>
      </div>
    )

  if (link)
    return (
      <div className="space-y-3 text-sm">
        {notice && <p className="rounded-lg bg-amber-50 p-3 text-amber-900">{notice}</p>}
        <p>Share this link with the tenant. It works once, only for <strong>{email}</strong>, and expires in 7 days. It will not be shown again.</p>
        <div className="flex gap-2">
          <Input readOnly value={link} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
          <Button
            variant="secondary"
            onClick={async () => {
              await navigator.clipboard.writeText(link)
              setCopied(true)
            }}
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
        <a className="inline-block text-brand-700 underline" href={`https://wa.me/?text=${encodeURIComponent(`Your RentMate tenant account: ${link}`)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a>
      </div>
    )

  async function makeLink() {
    const res = await createInvitation(tenantId, email)
    setLink(res.link)
  }

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault()
        setError(null)
        setBusy('email')
        try {
          const sent = await sendInviteEmail(tenantId, email)
          if (sent) setEmailed(email.trim().toLowerCase())
          else setError('Email confirmation is switched off in Supabase, so no email was sent. The tenant can sign in with the email address; approve their login when it appears.')
        } catch (err) {
          // Email could not be sent (e.g. email sending not set up yet): fall back to a link to share.
          try {
            setNotice(`The email could not be sent (${friendlyError(err)}). Share this link instead.`)
            await makeLink()
          } catch (err2) {
            setError(friendlyError(err2))
          }
        } finally {
          setBusy(null)
        }
      }}
    >
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-600">The app emails the tenant an invitation link. They see only their own rental, bills and requests. Any earlier invite is cancelled.</p>
      <Field label="Tenant's email" htmlFor="inv-email">
        <Input id="inv-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" loading={busy === 'link'} disabled={!!busy} onClick={async () => {
          setError(null); setBusy('link')
          try { await makeLink() } catch (err) { setError(friendlyError(err)) } finally { setBusy(null) }
        }}>Get a link instead</Button>
        <Button type="submit" loading={busy === 'email'} disabled={!!busy}><Mail className="size-4" /> Send invite email</Button>
      </div>
    </form>
  )
}
