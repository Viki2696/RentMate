import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase } from '../../lib/supabase'
import { friendlyError } from '../../lib/errors'
import { Button, ErrorBanner, Field, Input } from '../../components/ui'
import { AuthCard } from './AuthLayout'

const schema = z.object({
  email: z.email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
})
type Values = z.infer<typeof schema>

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<Values>({ resolver: zodResolver(schema) })

  const onSubmit = handleSubmit(async (v) => {
    setError(null)
    const { error } = await supabase.auth.signInWithPassword(v)
    if (error) return setError(error.message === 'Invalid login credentials' ? 'Email or password is incorrect.' : friendlyError(error))
    const from = (location.state as { from?: string } | null)?.from
    navigate(from ?? '/', { replace: true })
  })

  return (
    <AuthCard
      title="Sign in"
      subtitle="For landlords, managers, and tenants with an email login."
      footer={
        <>
          New landlord? <Link to="/signup" className="font-medium text-brand-700 underline">Create an account</Link>
          <span className="mt-2 block">Tenant with a PIN? <Link to="/" className="font-medium text-brand-700 underline">Use your mobile number</Link></span>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}
        <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" aria-invalid={!!formState.errors.email} {...register('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="current-password" aria-invalid={!!formState.errors.password} {...register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>
          Sign in
        </Button>
        <p className="text-center text-sm">
          <Link to="/forgot-password" className="text-brand-700 underline">Forgot password?</Link>
        </p>
      </form>
    </AuthCard>
  )
}
