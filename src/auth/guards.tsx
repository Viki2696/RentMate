import { Navigate, Outlet, useLocation } from 'react-router'
import { useAuth } from './AuthProvider'
import { Spinner, ErrorBanner, Button } from '../components/ui'
import type { UserRole } from '../lib/types'
import { homeFor } from '../lib/roles'

/**
 * Route guard. This only decides which screens to show; the real protection is
 * row-level security in the database, which applies no matter what the UI does.
 */
export function RequireRole({ role }: { role: UserRole }) {
  const { session, profile, loading, profileError, signOut } = useAuth()
  const location = useLocation()
  if (loading) return <Spinner />
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (!profile) {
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
  if (profile.role !== role) return <Navigate to={homeFor(profile.role)} replace />
  return <Outlet />
}

/** For login/signup pages: signed-in users go to their home. */
export function RedirectIfSignedIn() {
  const { session, profile, loading } = useAuth()
  if (loading) return <Spinner />
  if (session && profile) return <Navigate to={homeFor(profile.role)} replace />
  return <Outlet />
}
