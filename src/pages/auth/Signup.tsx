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
import { passwordRule } from '../../lib/validation'


const schema = z.object({
  full_name: z.string().trim().min(2, 'Enter your name').max(120),
  phone: z.string().trim().regex(/^[+0-9 -]{6,20}$/, 'Enter a valid phone number'),
  email: z.email('Enter a valid email address'),
  password: passwordRule,
})
type Values = z.infer<typeof schema>

/** Landlord self-registration. Tenants join only through a landlord's invitation link. */
export default function Signup() {
  const [error, setError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<Values>({ resolver: zodResolver(schema) })

  const onSubmit = handleSubmit(async (v) => {
    setError(null)
    const { data, error } = await supabase.auth.signUp({
      email: v.email,
      password: v.password,
      // Name and phone only; the role is decided by the database, not by this metadata.
      options: { data: { full_name: v.full_name, phone: v.phone }, emailRedirectTo: appUrl('/login') },
    })
    if (error) return setError(friendlyError(error))
    if (!data.session) setSentTo(v.email)
  })

  if (sentTo)
    return (
      <AuthCard title="Check your email" subtitle={`We sent a confirmation link to ${sentTo}. Open it to activate your account. The RentMate owner then approves new landlord accounts before you can start.`}>
        <Link to="/login" className="text-sm font-medium text-brand-700 underline">Back to sign in</Link>
      </AuthCard>
    )

  return (
    <AuthCard
      title="Create a landlord account"
      subtitle="New landlord accounts are approved by the RentMate owner. Tenants: please use the invitation link from your landlord instead."
      footer={<>Already have an account? <Link to="/login" className="font-medium text-brand-700 underline">Sign in</Link></>}
    >
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}
        <Field label="Full name" htmlFor="full_name" error={formState.errors.full_name?.message}>
          <Input id="full_name" autoComplete="name" aria-invalid={!!formState.errors.full_name} {...register('full_name')} />
        </Field>
        <Field label="Phone" htmlFor="phone" error={formState.errors.phone?.message}>
          <Input id="phone" type="tel" autoComplete="tel" aria-invalid={!!formState.errors.phone} {...register('phone')} />
        </Field>
        <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" aria-invalid={!!formState.errors.email} {...register('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={formState.errors.password?.message} hint="At least 8 characters">
          <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!formState.errors.password} {...register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>
          Create account
        </Button>
      </form>
    </AuthCard>
  )
}
