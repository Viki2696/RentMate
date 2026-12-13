import { useState } from 'react'
import { Link } from 'react-router'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase } from '../../lib/supabase'
import { appUrl } from '../../lib/appUrl'
import { friendlyError } from '../../lib/errors'
import { Button, ErrorBanner, Field, Input } from '../../components/ui'
import { AuthCard } from './AuthLayout'

const schema = z.object({ email: z.email('Enter a valid email address') })

export default function ForgotPassword() {
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const { register, handleSubmit, formState } = useForm<{ email: string }>({ resolver: zodResolver(schema) })

  const onSubmit = handleSubmit(async ({ email }) => {
    setError(null)
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: appUrl('/reset-password') })
    if (error) return setError(friendlyError(error))
    setSent(true)
  })

  return (
    <AuthCard title="Reset your password" footer={<Link to="/login" className="font-medium text-brand-700 underline">Back to sign in</Link>}>
      {sent ? (
        <p className="text-sm text-slate-700">If an account exists for that email, a reset link is on its way.</p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {error && <ErrorBanner message={error} />}
          <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
            <Input id="email" type="email" autoComplete="email" aria-invalid={!!formState.errors.email} {...register('email')} />
          </Field>
          <Button type="submit" className="w-full" loading={formState.isSubmitting}>Send reset link</Button>
        </form>
      )}
    </AuthCard>
  )
}
