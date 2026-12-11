import { Navigate } from 'react-router'
import { useAuth } from './AuthProvider'
import { homeFor } from '../lib/roles'
import { Spinner } from '../components/ui'

export default function RootRedirect() {
  const { session, profile, loading } = useAuth()
  if (loading || (session && !profile)) return <Spinner />
  return <Navigate to={session ? homeFor(profile?.role) : '/login'} replace />
}
