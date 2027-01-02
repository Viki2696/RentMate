import { useState } from 'react'
import { Check, Copy, KeyRound, MessageCircle, Smartphone, UserX } from 'lucide-react'
import { useAuth } from '../auth/AuthProvider'
import { landlordName } from '../lib/roles'
import { friendlyError } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import { useAsync } from '../lib/useAsync'
import { whatsappNumber } from '../services/reports'
import { cancelTenantPin, getPinStatus, issueTenantPin, tenantAddress, type PinStatus } from '../services/tenantPins'
import type { Tenant } from '../lib/types'
import { Badge, Button, Card, ErrorBanner, Modal } from './ui'

function Status({ state }: { state: PinStatus['state'] }) {
  if (state === 'none') return <Badge>Off</Badge>
  if (state === 'locked') return <Badge tone="red">Locked: too many wrong PINs</Badge>
  if (state === 'sent') return <Badge tone="amber">PIN given, not used yet</Badge>
  if (state === 'expired') return <Badge tone="amber">First PIN expired</Badge>
  return <Badge tone="green">In use</Badge>
}

/** Landlord: lets this tenant in with their mobile number and a PIN, no email login needed. */
export function TenantPinCard({ tenant }: { tenant: Tenant }) {
  const { profile } = useAuth()
  const { data: s, error, reload } = useAsync(() => getPinStatus(tenant.id), [tenant.id, tenant.status, tenant.phone])
  const [pin, setPin] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'reset' | 'stop' | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const first = tenant.full_name.split(' ')[0]

  async function run(fn: () => Promise<void>) {
    setBusy(true); setFailed(null)
    try { await fn(); setConfirm(null); await reload() } catch (e) { setFailed(friendlyError(e)) } finally { setBusy(false) }
  }
  const givePin = () => run(async () => setPin(await issueTenantPin(tenant.id)))
  if (error) return <div className="mb-6"><ErrorBanner message={error} onRetry={reload} /></div>
  if (!s || (!s.allowed && s.state === 'none')) return null

  return (
    <Card className="mb-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><Smartphone className="size-4" aria-hidden /> Sign-in with mobile number</h2>
        {s.allowed ? <Status state={s.state} /> : <Badge>Ended after move-out</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        {!s.allowed ? `${first}'s PIN stopped working when they moved out.`
          : !s.phone_ok ? `Add ${first}'s full mobile number (tap Edit above) to let them sign in with it.`
          : s.state === 'none' ? `${first} can't sign in until you give them a PIN. They then use ${tenant.phone} and the PIN. No email or password.`
          : s.state === 'locked' ? `Give ${first} a new PIN to unlock it.`
          : s.state === 'sent' ? `${first} signs in with ${tenant.phone} and the PIN you gave, then chooses their own.`
          : s.state === 'expired' ? `${first} did not use the first PIN within 7 days. Give a new one.`
          : `${first} signs in with ${tenant.phone} and their own PIN.`}
      </p>
      {s.last_used_at && <p className="mt-1 text-xs text-slate-500">Last signed in {formatDateTime(s.last_used_at)} · remembered on {s.phones} {s.phones === 1 ? 'phone' : 'phones'}</p>}
      {failed && !confirm && <div className="mt-3"><ErrorBanner message={failed} /></div>}
      {s.allowed && s.phone_ok && (
        <div className="mt-3 flex flex-wrap gap-2">
          {s.state === 'none' ? <Button loading={busy} onClick={givePin}><KeyRound className="size-4" /> Give a PIN</Button>
            : <Button variant={s.state === 'in_use' ? 'secondary' : 'primary'} onClick={() => setConfirm('reset')}><KeyRound className="size-4" /> Give a new PIN</Button>}
          {s.state !== 'none' && <Button variant="secondary" onClick={() => setConfirm('stop')}><UserX className="size-4" /> Stop access</Button>}
        </div>
      )}
      <Modal open={pin !== null} onClose={() => setPin(null)} title={`${first}'s first PIN`}>
        {pin && <FirstPin pin={pin} tenant={tenant} landlord={landlordName(profile)} />}
      </Modal>
      <Modal open={confirm !== null} onClose={() => setConfirm(null)} title={confirm === 'reset' ? 'Give a new PIN?' : 'Stop access?'}>
        <div className="space-y-4 text-sm">
          {failed && <ErrorBanner message={failed} />}
          <p>{confirm === 'reset'
            ? `${first}'s current PIN stops working and their phone is signed out. You get a new first PIN to send.`
            : `${first} can no longer sign in with a PIN, on any phone. Nothing in your records changes, and you can give a new PIN later.`}</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>Keep as it is</Button>
            {confirm === 'reset' ? <Button loading={busy} onClick={givePin}>Give a new PIN</Button>
              : <Button variant="danger" loading={busy} onClick={() => run(() => cancelTenantPin(tenant.id))}>Stop access</Button>}
          </div>
        </div>
      </Modal>
    </Card>
  )
}

function FirstPin({ pin, tenant, landlord }: { pin: string; tenant: Tenant; landlord: string }) {
  const [copied, setCopied] = useState(false)
  const first = tenant.full_name.split(' ')[0]
  const text = `Hi ${first}, this is ${landlord || 'your landlord'}. You can now see your rent bills and receipts on your phone. No email or password needed.\n\n1. Open ${tenantAddress()}\n2. Enter your mobile number ${tenant.phone} and this first PIN: ${pin}\n3. Choose your own PIN\n\nYou can also send payment screenshots and report repairs there. Please don't share your PIN.`
  const number = whatsappNumber(tenant.phone)
  return (
    <div className="space-y-4 text-sm">
      <p className="text-center text-3xl font-semibold tracking-[0.3em]" aria-label="First PIN">{pin}</p>
      <p>Send it only to {tenant.full_name}. It works for 7 days, and {first} then chooses their own PIN. It will not be shown again.</p>
      <p className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 text-slate-700">{text}</p>
      <div className="flex flex-wrap gap-2">
        <a className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-brand-700 px-4 py-2 font-medium text-white hover:bg-brand-800"
          href={`https://wa.me/${number ?? ''}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"><MessageCircle className="size-4" /> Send on WhatsApp</a>
        <Button variant="secondary" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true) }}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  )
}
