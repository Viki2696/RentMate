import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase } from '../../lib/supabase'
import { appUrl } from '../../lib/appUrl'
import { friendlyError, unwrap } from '../../lib/errors'
import { useAsync } from '../../lib/useAsync'
import { Button, ErrorBanner, Field, Input, Spinner } from '../../components/ui'
import { AuthCard } from './AuthLayout'
import { passwordRule } from '../../lib/validation'

const schema = z
  .object({ password: passwordRule, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: 'Passwords do not match', path: ['confirm'] })
type Values = z.infer<typeof schema>

/**
 * Activation for invited tenants (?token=) and managers (?manager=). The token is checked again by the database during signup,
 * which links this login to exactly one tenant profile and sets role = tenant.
 */
export default function AcceptInvite() {
  const [params] = useSearchParams()
  const managerToken = params.get('manager')
  const token = managerToken ?? params.get('token') ?? ''
  const [error, setError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const preview = useAsync(async () => {
    if (!token) return null
    if (managerToken) {
      const m = (unwrap(await supabase.rpc('get_manager_invitation_preview', { p_token: token })) as {
        email: string; manager_name: string; landlord_name: string; valid: boolean
      }[])[0]
      return m ? { email: m.email, name: m.manager_name, landlord: m.landlord_name, valid: m.valid } : null
    }
    const rows = unwrap(await supabase.rpc('get_invitation_preview', { p_token: token })) as {
      email: string
      tenant_first_name: string
      valid: boolean
    }[]
    return rows[0] ? { email: rows[0].email, name: rows[0].tenant_first_name, landlord: null, valid: rows[0].valid } : null
  }, [token, managerToken])
  const { register, handleSubmit, formState } = useForm<Values>({ resolver: zodResolver(schema) })

  if (preview.loading) return <Spinner />
  const inv = preview.data
  if (preview.error) return <AuthCard title="Something went wrong"><ErrorBanner message={preview.error} onRetry={preview.reload} /></AuthCard>
  if (!inv || !inv.valid)
    return (
      <AuthCard title="Invitation not valid" subtitle="This link is invalid, expired or already used. Ask your landlord to send a new invitation.">
        <Link to="/login" className="text-sm font-medium text-brand-700 underline">Go to sign in</Link>
      </AuthCard>
    )

  if (sentTo)
    return (
      <AuthCard title="Check your email" subtitle={`We sent a confirmation link to ${sentTo}. Open it, then sign in.${managerToken ? '' : ' Your landlord approves your login before you can see your rental.'}`}>
        <Link to="/login" className="text-sm font-medium text-brand-700 underline">Go to sign in</Link>
      </AuthCard>
    )

  const onSubmit = handleSubmit(async ({ password }) => {
    setError(null)
    const { data, error } = await supabase.auth.signUp({
      email: inv.email,
      password,
      options: { data: managerToken ? { manager_token: token } : { invite_token: token }, emailRedirectTo: appUrl('/login') },
    })
    if (error) return setError(friendlyError(error))
    if (!data.session) setSentTo(inv.email)
  })

  return (
    <AuthCard title={`Welcome, ${inv.name}`} subtitle={managerToken ? `${inv.landlord || 'A landlord'} invited you to help manage their properties. Set a password to activate your account.` : 'Your landlord invited you to RentMate. Set a password to activate your tenant account.'}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}
        <Field label="Email" htmlFor="email" hint="Invitations are tied to this email address.">
          <Input id="email" type="email" value={inv.email} readOnly className="bg-slate-50" />
        </Field>
        <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!formState.errors.password} {...register('password')} />
        </Field>
        <Field label="Confirm password" htmlFor="confirm" error={formState.errors.confirm?.message}>
          <Input id="confirm" type="password" autoComplete="new-password" aria-invalid={!!formState.errors.confirm} {...register('confirm')} />
        </Field>
        <Button type="submit" className="w-full" loading={formState.isSubmitting}>Activate account</Button>
      </form>
    </AuthCard>
  )
}
