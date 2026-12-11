import { Link } from 'react-router'
import { AuthCard } from './auth/AuthLayout'

export default function NotFound() {
  return (
    <AuthCard title="Page not found" subtitle="That page does not exist or you do not have access to it.">
      <Link to="/" className="text-sm font-medium text-brand-700 underline">Go home</Link>
    </AuthCard>
  )
}
