import { useRef, useState } from 'react'
import { Link, Navigate } from 'react-router'
import { ChevronRight, LogOut, ShieldCheck } from 'lucide-react'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { friendlyError } from '../../lib/errors'
import { tenantHome } from '../../lib/roles'
import { tenantSignIn, type SignInOption } from '../../services/tenantPins'
import { Button, ErrorBanner, Field, Input, Spinner } from '../../components/ui'
import { AuthCard } from '../auth/AuthLayout'

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6)
const pinInput = 'text-center text-2xl tracking-[0.4em]'

/** The app's front door. Tenants: mobile number and PIN. Landlords (and tenants with an email login) go on to /login. */
export default function TenantSignIn() {
  const { session, profile, loading, refreshProfile } = useAuth()
  const [stage, setStage] = useState<'enter' | 'new' | 'choose'>('enter')
  const [phone, setPhone] = useState('')
  const [pin, setPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [again, setAgain] = useState('')
  const [name, setName] = useState('')
  const [options, setOptions] = useState<SignInOption[]>([])
  const [tenantId, setTenantId] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)

  async function go(more: { tenantId?: string; newPin?: string } = {}) {
    setError(null)
    setBusy(true)
    try {
      // Each visit starts a fresh, empty phone session; the PIN check ties it to one tenant.
      if (!started.current) {
        const { error: e } = await supabase.auth.signInAnonymously()
        if (e) throw e.code === 'anonymous_provider_disabled' ? new Error('Signing in with a PIN is not switched on yet. Please tell your landlord.') : e
        started.current = true
      }
      const res = await tenantSignIn(phone, pin, more)
      const restart = (message: string) => { setStage('enter'); setPin(''); setTenantId(undefined); setError(message) }
      switch (res.status) {
        case 'ok': await refreshProfile(); break // the redirect below takes over
        case 'new_pin': setName(res.first_name ?? ''); setNewPin(''); setAgain(''); setStage('new'); break
        case 'choose': setOptions(res.options ?? []); setStage('choose'); break
        case 'weak': setNewPin(''); setAgain(''); setError('That PIN is too easy to guess. Avoid repeats, 123456 and parts of your mobile number.'); break
        case 'same': setNewPin(''); setAgain(''); setError('Choose a PIN different from the one your landlord sent.'); break
        case 'format': setError('Enter your full mobile number and the 6-digit PIN.'); break
        case 'wrong': restart('The mobile number or PIN is not right.'); break
        case 'paused': restart('Too many wrong tries. Wait 15 minutes and try again, or ask your landlord for a new PIN.'); break
        case 'locked': restart('Too many wrong tries, so this number is locked. Ask your landlord for a new PIN.'); break
      }
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  if (loading || (session && !profile && !session.user.is_anonymous)) return <Spinner />
  if (session && profile) return <Navigate to={tenantHome(profile)} replace />

  const safe = (
    <span className="flex max-w-sm items-start gap-2 text-xs"><ShieldCheck className="size-4 shrink-0 text-emerald-700" aria-hidden />
      Only people your landlord has given a PIN can sign in. Don't share your PIN. RentMate never asks for your bank PIN or OTP.</span>
  )

  if (stage === 'choose')
    return (
      <AuthCard title="Which one?" subtitle="Your number is used for more than one rental." footer={safe}>
        {error && <div className="mb-3"><ErrorBanner message={error} /></div>}
        <ul className="space-y-2">
          {options.map((o) => (
            <li key={o.tenant_id}>
              <button type="button" disabled={busy} onClick={() => { setTenantId(o.tenant_id); void go({ tenantId: o.tenant_id }) }}
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 p-3 text-left text-sm hover:bg-slate-50">
                <span><span className="block font-medium">{o.place ?? o.name}</span><span className="text-slate-600">{o.place ? `${o.name} · ` : ''}Landlord {o.landlord}</span></span>
                <ChevronRight className="size-4 text-slate-400" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </AuthCard>
    )

  if (stage === 'new')
    return (
      <AuthCard title={name ? `Welcome, ${name}` : 'Welcome'} subtitle="Now choose your own 6-digit PIN. You'll use it from now on, and your landlord can't see it." footer={safe}>
        <form className="space-y-4" noValidate onSubmit={(e) => {
          e.preventDefault()
          if (newPin.length !== 6) return setError('Enter 6 digits.')
          if (newPin !== again) return setError('The two PINs are not the same. Type them again.')
          void go({ tenantId, newPin })
        }}>
          {error && <ErrorBanner message={error} />}
          <Field label="Your new PIN" htmlFor="new-pin" hint="Not your bank or UPI PIN.">
            <Input id="new-pin" type="password" inputMode="numeric" autoComplete="new-password" autoFocus className={pinInput} value={newPin} onChange={(e) => setNewPin(digits(e.target.value))} />
          </Field>
          <Field label="Type it again" htmlFor="new-pin2">
            <Input id="new-pin2" type="password" inputMode="numeric" autoComplete="new-password" className={pinInput} value={again} onChange={(e) => setAgain(digits(e.target.value))} />
          </Field>
          <Button type="submit" className="w-full" loading={busy}>Save and open my rent page</Button>
        </form>
      </AuthCard>
    )

  return (
    <AuthCard title="Open your rent page" subtitle="For tenants. No email or password needed." footer={safe}>
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void go() }}>
        {error && <ErrorBanner message={error} />}
        <Field label="Your mobile number" htmlFor="ts-phone">
          <Input id="ts-phone" type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="PIN" htmlFor="ts-pin" hint="First time? Use the 6-digit PIN your landlord sent you.">
          <Input id="ts-pin" type="password" inputMode="numeric" autoComplete="current-password" className={pinInput} value={pin} onChange={(e) => setPin(digits(e.target.value))} />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>Continue</Button>
        <p className="text-center text-xs text-slate-500">No PIN, or forgot it? Ask your landlord for a new one.</p>
      </form>
      <div className="mt-5 border-t border-slate-200 pt-4 text-center text-sm">
        <Link to="/login" className="font-medium text-brand-700 underline">Landlord? Sign in with email</Link>
      </div>
    </AuthCard>
  )
}

/** A remembered phone whose access ended: new PIN given, access stopped, moved out, or 180 days passed. */
export function SignedOutByLandlord({ onSignIn }: { onSignIn: () => void }) {
  return (
    <AuthCard title="Please sign in again" subtitle="This phone is no longer signed in. Use your mobile number and PIN. If your PIN doesn't work, ask your landlord for a new one.">
      <LogOut className="mx-auto size-10 text-slate-400" aria-hidden />
      <Button className="mt-5 w-full" onClick={onSignIn}>Sign in</Button>
    </AuthCard>
  )
}
