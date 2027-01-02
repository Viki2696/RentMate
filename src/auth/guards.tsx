import { Navigate, Outlet, useLocation } from 'react-router'
import { useAuth } from './AuthProvider'
import { Spinner, ErrorBanner, Button } from '../components/ui'
import { homeFor } from '../lib/roles'
import { AccessWaiting } from './AccessWaiting'
import { SignedOutByLandlord } from '../pages/tenant/TenantSignIn'

/**
 * Route guard. This only decides which screens to show; the real protection is
 * row-level security in the database, which applies no matter what the UI does.
 */
export function RequireRole({ role }: { role: 'landlord' | 'tenant' }) {
  const { session, profile, loading, profileError, signOut } = useAuth()
  const location = useLocation()
  if (loading) return <Spinner />
  // A phone that has not got past the PIN counts as signed out.
  if (role === 'tenant' && (!session || (!profile && !profileError && session.user.is_anonymous))) return <Navigate to="/" replace />
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (!profile) {
    if (session.user.is_anonymous && !profileError) return <Navigate to="/login" replace />
    if (!profileError) return <Spinner />
    return (
      <div className="mx-auto max-w-md p-6">
        <ErrorBanner message={profileError} />
        <Button variant="secondary" className="mt-4" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    )
  }
  // Managers work in the landlord area; the database limits them to their landlord's records.
  if ((profile.role === 'manager' ? 'landlord' : profile.role) !== role) return <Navigate to={homeFor(profile.role)} replace />
  if (profile.pin_access === 'ended') return <SignedOutByLandlord onSignIn={() => void signOut()} />
  // The database decides access; this screen only explains it. (Missing values mean a database
  // without the approval update yet, which behaves as approved.)
  const status = profile.role === 'manager' ? (profile.manager?.active ? 'approved' : 'pending')
    : profile.role === 'landlord' ? (profile.access_status ?? 'approved') : (profile.tenant_login_status === undefined ? 'approved' : (profile.tenant_login_status ?? 'pending'))
  if (status !== 'approved') return <AccessWaiting role={profile.role} status={status} />
  return <Outlet />
}

/** For login/signup pages: signed-in users go to their home. */
export function RedirectIfSignedIn() {
  const { session, profile, loading } = useAuth()
  if (loading) return <Spinner />
  if (session && profile) return <Navigate to={homeFor(profile.role)} replace />
  return <Outlet />
}
