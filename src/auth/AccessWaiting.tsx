import { Clock, ShieldX } from 'lucide-react'
import { useState } from 'react'
import { useAuth } from './AuthProvider'
import { Button, Card } from '../components/ui'
import type { AccessStatus, UserRole } from '../lib/types'

/** Shown to an account that has signed in but is not (or no longer) approved. */
export function AccessWaiting({ role, status }: { role: UserRole; status: AccessStatus }) {
  const { signOut, refreshProfile } = useAuth()
  const [checking, setChecking] = useState(false)
  const rejected = status === 'rejected'
  const who = role === 'landlord' ? 'the RentMate owner' : 'your landlord'
  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 p-4">
      <Card className="w-full max-w-md p-6 text-center">
        {rejected ? <ShieldX className="mx-auto size-10 text-red-600" aria-hidden /> : <Clock className="mx-auto size-10 text-amber-600" aria-hidden />}
        <h1 className="mt-3 text-xl font-semibold">{rejected ? 'Access not approved' : role === 'manager' ? 'No access right now' : 'Waiting for approval'}</h1>
        <p className="mt-2 text-sm text-slate-600">
          {rejected
            ? `Your account has not been approved by ${who}. Please contact them if you think this is a mistake.`
            : role === 'manager' ? 'Your landlord has not switched on your access, or their own account is on hold. Please contact them.'
            : `Your account is created. ${role === 'landlord' ? 'The RentMate owner' : 'Your landlord'} needs to approve it before you can use RentMate. Please check again later.`}
        </p>
        <div className="mt-5 flex justify-center gap-2">
          {!rejected && (
            <Button disabled={checking} onClick={async () => { setChecking(true); await refreshProfile(); setChecking(false) }}>
              {checking ? 'Checking…' : 'Check again'}
            </Button>
          )}
          <Button variant="secondary" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </Card>
    </main>
  )
}
