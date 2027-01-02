import { useState } from 'react'
import { Check, Copy, KeyRound, Link2, Link2Off, MessageCircle } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { landlordName } from '../lib/roles'
import { friendlyError } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import { useAsync } from '../lib/useAsync'
import { whatsappNumber } from '../services/reports'
import { cancelTenantLink, getLinkStatus, shareTenantLink, type LinkStatus } from '../services/tenantLinks'
import type { Tenant } from '../lib/types'
import { Badge, Button, Card, ErrorBanner, Input, Modal } from './ui'

function Status({ s }: { s: LinkStatus }) {
  if (!s.shared) return <Badge>Not shared yet</Badge>
  if (s.locked) return <Badge tone="red">Locked: wrong PIN 5 times</Badge>
  if (!s.pin_set) return <Badge tone="amber">Sent, not opened yet</Badge>
  return <Badge tone="green">In use</Badge>
}

/** Landlord: the tenant's private link (no login needed), on the tenant's page. */
export function TenantLinkCard({ tenant }: { tenant: Tenant }) {
  const { profile } = useAuth()
  const { data: s, error, reload } = useAsync(() => getLinkStatus(tenant.id), [tenant.id, tenant.status])
  const [link, setLink] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'reset' | 'cancel' | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const first = tenant.full_name.split(' ')[0]

  async function run(fn: () => Promise<void>) {
    setBusy(true); setFailed(null)
    try { await fn(); setConfirm(null); await reload() } catch (e) { setFailed(friendlyError(e)) } finally { setBusy(false) }
  }
  if (error) return <div className="mb-6"><ErrorBanner message={error} onRetry={reload} /></div>
  if (!s || (!s.allowed && !s.shared)) return null

  return (
    <Card className="mb-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><Link2 className="size-4" aria-hidden /> Private link</h2>
        {s.allowed ? <Status s={s} /> : <Badge>Ended after move-out</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        {!s.allowed ? `${first}'s link stopped working when they moved out.`
          : s.locked ? `Reset the PIN to send ${first} a new link.`
          : `${first} opens it from WhatsApp with a 4-digit PIN. No email or password.`}
      </p>
      {s.last_opened_at && <p className="mt-1 text-xs text-slate-500">Last opened with the PIN {formatDateTime(s.last_opened_at)} · remembered on {s.phones} {s.phones === 1 ? 'phone' : 'phones'}</p>}
      {failed && !confirm && <div className="mt-3"><ErrorBanner message={failed} /></div>}
      {s.allowed && (
        <div className="mt-3 flex flex-wrap gap-2">
          {!s.locked && <Button loading={busy && !confirm} onClick={() => run(async () => setLink(await shareTenantLink(tenant.id)))}><MessageCircle className="size-4" /> Share link</Button>}
          {(s.pin_set || s.locked) && <Button variant={s.locked ? 'primary' : 'secondary'} onClick={() => setConfirm('reset')}><KeyRound className="size-4" /> Reset PIN</Button>}
          {s.shared && <Button variant="secondary" onClick={() => setConfirm('cancel')}><Link2Off className="size-4" /> Cancel link</Button>}
        </div>
      )}
      <Modal open={link !== null} onClose={() => setLink(null)} title={`Share ${first}'s link`}>
        {link && <ShareLink link={link} tenant={tenant} landlord={landlordName(profile)} />}
      </Modal>
      <Modal open={confirm !== null} onClose={() => setConfirm(null)} title={confirm === 'reset' ? 'Reset the PIN?' : 'Cancel the link?'}>
        <div className="space-y-4 text-sm">
          {failed && <ErrorBanner message={failed} />}
          <p>{confirm === 'reset'
            ? `${first}'s old PIN and links stop working, and phones that were remembered are signed out. You get a new link to send, and ${first} chooses a new PIN.`
            : `${first} can no longer open their rent page, on any phone. Nothing in your records changes, and you can share a new link later.`}</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>Keep as it is</Button>
            {confirm === 'reset'
              ? <Button loading={busy} onClick={() => run(async () => setLink(await shareTenantLink(tenant.id, true)))}>Reset PIN</Button>
              : <Button variant="danger" loading={busy} onClick={() => run(() => cancelTenantLink(tenant.id))}>Cancel link</Button>}
          </div>
        </div>
      </Modal>
    </Card>
  )
}

export function linkMessage(firstName: string, landlord: string, link: string) {
  return `Hi ${firstName}, this is ${landlord || 'your landlord'}. Your rent bills and receipts are now on this private link. No app or password needed, just choose a 4-digit PIN. You can also send payment screenshots and report repairs here: ${link}\n\nPlease don't forward this link.`
}

function ShareLink({ link, tenant, landlord }: { link: string; tenant: Tenant; landlord: string }) {
  const [copied, setCopied] = useState(false)
  const text = linkMessage(tenant.full_name.split(' ')[0], landlord, link)
  const number = whatsappNumber(tenant.phone)
  return (
    <div className="space-y-4 text-sm">
      <p>Send it only to {tenant.full_name}. Whoever opens it first chooses the PIN, and you get an alert when that happens.</p>
      <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-slate-700">{text}</p>
      <a className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-brand-700 px-4 py-2 font-medium text-white hover:bg-brand-800"
        href={`https://wa.me/${number ?? ''}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"><MessageCircle className="size-4" /> Send on WhatsApp{number ? ` to ${tenant.phone}` : ''}</a>
      <div className="flex gap-2">
        <Input readOnly value={link} aria-label="Private link" onFocus={(e) => e.target.select()} />
        <Button variant="secondary" onClick={async () => { await navigator.clipboard.writeText(link); setCopied(true) }}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <p className="text-xs text-slate-500">If {tenant.full_name.split(' ')[0]} has not opened a link within 30 days, share it again.</p>
    </div>
  )
}
