import { useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { Lock, LinkIcon, ShieldCheck } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { friendlyError } from '../../lib/errors'
import { useAsync } from '../../lib/useAsync'
import { homeFor } from '../../lib/roles'
import { openTenantLink, previewTenantLink, type LinkPreview } from '../../services/tenantLinks'
import { Button, ErrorBanner, Field, Input, Spinner } from '../../components/ui'
import { AuthCard } from '../auth/AuthLayout'

/** Opened from the landlord's WhatsApp message: no email or password, just a 4-digit PIN. */
export default function TenantLink() {
  const [token, setToken] = useState(() => window.location.hash.slice(1))
  useEffect(() => {
    const onHash = () => setToken(window.location.hash.slice(1))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const { session, profile, loading: authLoading, signOut } = useAuth()
  const navigate = useNavigate()
  const { data, error, loading, reload } = useAsync(async () => ({ preview: token ? await previewTenantLink(token) : null }), [token])

  if (authLoading || (loading && !data)) return <Spinner />
  if (error) return <AuthCard title="Could not open the link"><ErrorBanner message={error} onRetry={reload} /></AuthCard>

  // A landlord trying the link on their own phone, or a tenant who already has a login.
  if (session && !session.user.is_anonymous)
    return (
      <AuthCard title="You are signed in" subtitle={`This phone is signed in to RentMate as ${profile?.full_name || session.user.email}. A tenant's private link is meant for the tenant's own phone.`}>
        <div className="space-y-2">
          <Button className="w-full" onClick={() => navigate(homeFor(profile?.role), { replace: true })}>Go to my account</Button>
          <Button variant="secondary" className="w-full" onClick={() => void signOut()}>Sign out and open the tenant's link</Button>
        </div>
      </AuthCard>
    )

  if (!data?.preview) return <LinkEnded />
  if (data.preview.state === 'open') return <Navigate to="/portal/bills" replace />
  if (data.preview.state === 'locked') return <LinkLocked landlord={data.preview.landlord_name} />
  return <PinForm key={token} token={token} preview={data.preview} onState={() => void reload()} />
}

function PinForm({ token, preview, onState }: { token: string; preview: LinkPreview; onState: () => void }) {
  const choosing = preview.state === 'choose_pin'
  const navigate = useNavigate()
  const { refreshProfile } = useAuth()
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 4)

  async function submit() {
    setError(null)
    if (pin.length !== 4) return setError('Enter 4 digits.')
    if (choosing && pin !== again) return setError('The two PINs are not the same. Type them again.')
    setBusy(true)
    try {
      // Each opening starts a fresh, empty phone session; the PIN check ties it to this tenant.
      if (!started.current) {
        await supabase.auth.signOut({ scope: 'local' })
        const { error: e } = await supabase.auth.signInAnonymously()
        if (e) throw e.code === 'anonymous_provider_disabled' ? new Error('Private links are not switched on yet. Please tell your landlord.') : e
        started.current = true
      }
      const res = await openTenantLink(token, pin)
      if (res.status === 'ok') {
        await refreshProfile()
        navigate('/portal/bills', { replace: true })
        return
      }
      if (res.status === 'locked' || res.status === 'invalid') return onState()
      setPin(''); setAgain('')
      setError(res.status === 'weak' ? 'That PIN is too easy to guess. Choose another, for example not 1234 or 1111.'
        : res.status === 'wrong' ? (choosing ? 'A PIN was already chosen for this link. Enter that PIN.' : `Wrong PIN. ${res.left} ${res.left === 1 ? 'try' : 'tries'} left before the link locks.`)
        : 'Enter 4 digits.')
      if (choosing && res.status === 'wrong') onState()
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const input = 'text-center text-2xl tracking-[0.5em]'
  return (
    <AuthCard title={`Hi ${preview.tenant_first_name}`}
      subtitle={choosing
        ? `${preview.landlord_name || 'Your landlord'} shared your rent page with you. Choose a 4-digit PIN to open it. No email or password needed.`
        : 'Enter your 4-digit PIN to open your rent page.'}
      footer={<span className="flex max-w-sm items-start gap-2 text-xs"><ShieldCheck className="size-4 shrink-0 text-emerald-700" aria-hidden /> Only you and your landlord can see your details. Don't forward this link or share your PIN. RentMate never asks for your bank PIN or OTP.</span>}>
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {error && <ErrorBanner message={error} />}
        <Field label={choosing ? 'Choose a PIN' : 'PIN'} htmlFor="pin" hint={choosing ? 'Not your bank or UPI PIN.' : undefined}>
          <Input id="pin" type="password" inputMode="numeric" autoComplete="off" autoFocus className={input} value={pin} onChange={(e) => setPin(digits(e.target.value))} />
        </Field>
        {choosing && (
          <Field label="Type it again" htmlFor="pin2">
            <Input id="pin2" type="password" inputMode="numeric" autoComplete="off" className={input} value={again} onChange={(e) => setAgain(digits(e.target.value))} />
          </Field>
        )}
        <Button type="submit" className="w-full" loading={busy}>Open my rent page</Button>
        {!choosing && <p className="text-center text-xs text-slate-500">Forgot your PIN? Ask your landlord to reset it.</p>}
      </form>
    </AuthCard>
  )
}

export function LinkEnded({ onSignOut }: { onSignOut?: () => void }) {
  return (
    <AuthCard title="This link is not active" subtitle="It may have been replaced, cancelled, or ended after a move-out. Please ask your landlord to send you a new link.">
      <div className="text-center"><LinkIcon className="mx-auto size-10 text-slate-400" aria-hidden />
        {onSignOut && <Button variant="secondary" className="mt-4" onClick={onSignOut}>Close</Button>}</div>
    </AuthCard>
  )
}

function LinkLocked({ landlord }: { landlord: string }) {
  return (
    <AuthCard title="Link locked" subtitle={`The PIN was wrong 5 times, so the link is locked to keep your details safe. ${landlord || 'Your landlord'} has been told. Ask them to reset your PIN and send a new link.`}>
      <Lock className="mx-auto size-10 text-amber-600" aria-hidden />
    </AuthCard>
  )
}
