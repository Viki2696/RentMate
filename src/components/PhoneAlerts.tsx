import { useState } from 'react'
import { BellRing } from 'lucide-react'
import { friendlyError } from '../lib/errors'
import { useAsync } from '../lib/useAsync'
import { phoneAlertState, turnOffPhoneAlerts, turnOnPhoneAlerts } from '../services/alerts'
import { Badge, Button, Card, ErrorBanner } from './ui'

/** Landlord: alerts on this phone, also while RentMate is closed. */
export function PhoneAlerts() {
  const { data: state, error: loadError, reload } = useAsync(phoneAlertState, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(null)
    try { await fn() } catch (e) { setError(friendlyError(e)) } finally { await reload(); setBusy(false) }
  }
  if (!state && !loadError) return null
  return (
    <Card className="mb-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><BellRing className="size-4" aria-hidden /> Alerts on this phone</h2>
        {state === 'on' && <Badge tone="green">On</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        {state === 'on' ? 'This phone gets an alert when a tenant does something, even when RentMate is closed.'
          : state === 'needs_install' ? <>On iPhone, first add RentMate to your home screen: open it in <strong>Safari</strong>, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>. Open it from there and come back to this page.</>
          : state === 'blocked' ? 'Alerts are blocked for RentMate on this phone. Allow notifications for this site in your browser settings, then come back here.'
          : state === 'unsupported' ? 'This browser cannot show alerts. Open RentMate in Chrome.'
          : 'Get an alert when a tenant does something, even when RentMate is closed.'}
      </p>
      {(error || loadError) && <div className="mt-3"><ErrorBanner message={(error ?? loadError)!} /></div>}
      {state === 'off' && <Button className="mt-3" loading={busy} onClick={() => run(turnOnPhoneAlerts)}>Turn on alerts</Button>}
      {state === 'on' && <Button className="mt-3" variant="secondary" loading={busy} onClick={() => run(turnOffPhoneAlerts)}>Turn off</Button>}
    </Card>
  )
}
