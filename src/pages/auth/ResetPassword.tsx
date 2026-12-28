import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase } from '../../lib/supabase'
import { friendlyError } from '../../lib/errors'
import { useAuth } from '../../auth/AuthProvider'
import { Button, ErrorBanner, Field, Input, Spinner } from '../../components/ui'
import { AuthCard } from './AuthLayout'
import { passwordRule } from '../../lib/validation'

const schema = z
  .object({ password: passwordRule, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: 'Passwords do not match', path: ['confirm'] })
type Values = z.infer<typeof schema>

/** Reached from the reset email (or, with `welcome`, the tenant invite email); supabase-js turns the link into a session. */
export default function ResetPassword({ welcome = false }: { welcome?: boolean }) {
  const { session, profile, loading } = useAuth()
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<Values>({ resolver: zodResolver(schema) })

  const onSubmit = handleSubmit(async ({ password }) => {
    setError(null)
    const { error } = await supabase.auth.updateUser({ password })
    if (error) return setError(friendlyError(error))
    navigate('/', { replace: true })
  })

  if (loading) return <Spinner />
  if (!session)
    return welcome
      ? <AuthCard title="Link expired" subtitle="This invitation link is invalid or has expired. Ask your landlord to send a new invite." >{null}</AuthCard>
      : <AuthCard title="Link expired" subtitle="This reset link is invalid or has expired. Request a new one from the sign-in page." >{null}</AuthCard>

  return (
    <AuthCard
      title={welcome ? 'Welcome to RentMate' : 'Choose a new password'}
      subtitle={welcome ? `Your email ${session.user.email ?? ''} is confirmed. Choose a password. You will use it to sign in.${profile?.role === 'manager' ? ` You are a manager for ${profile.manager?.owner_name || 'your landlord'}.` : ' Your landlord then approves your login.'}` : undefined}
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}
        <Field label="New password" htmlFor="password" error={formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!formState.errors.password} {...register('password')} />
        </Field>
        <Field label="Confirm password" htmlFor="confirm" error={formState.errors.confirm?.message}>
          <Input id="confirm" type="password" autoComplete="new-password" aria-invalid={!!formState.errors.confirm} {...register('confirm')} />
        </Field>
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>Save password</Button>
      </form>
    </AuthCard>
  )
}
