import { useState } from 'react'
import { Link } from 'react-router'
import { InstallApp } from '../../components/InstallApp'
import { PhoneAlerts } from '../../components/PhoneAlerts'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useAuth } from '../../auth/AuthProvider'
import { supabase } from '../../lib/supabase'
import { friendlyError } from '../../lib/errors'
import { Button, Card, DetailList, ErrorBanner, Field, Input, PageHeader } from '../../components/ui'

const schema = z.object({
  full_name: z.string().trim().min(1, 'Enter your name').max(120),
  phone: z.union([z.literal(''), z.string().trim().regex(/^[+0-9 -]{6,20}$/, 'Enter a valid phone number')]),
})
type Values = z.infer<typeof schema>

export default function Settings() {
  const { profile, session, refreshProfile } = useAuth()
  const isManager = profile?.role === 'manager'
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const { register, handleSubmit, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { full_name: profile?.full_name ?? '', phone: profile?.phone ?? '' },
  })
  const onSubmit = handleSubmit(async (v) => {
    setMsg(null)
    const { error } = await supabase.from('profiles').update({ full_name: v.full_name, phone: v.phone || null }).eq('id', profile!.id)
    if (error) return setMsg({ ok: false, text: friendlyError(error) })
    await refreshProfile()
    setMsg({ ok: true, text: 'Saved.' })
  })

  return (
    <>
      <PageHeader title="Settings" description={isManager ? `You are a manager for ${profile?.manager?.owner_name || 'your landlord'}.` : 'Your landlord profile and defaults.'} />
      <div className="mb-4"><InstallApp /></div>
      <PhoneAlerts />
      {profile?.is_app_owner && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h2 className="font-semibold">You are the RentMate owner</h2>
            <p className="text-sm text-slate-600">Approve or block other landlords who sign up.</p>
          </div>
          <Link to="/app/landlords" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-800">Landlord accounts</Link>
        </Card>
      )}
      {!isManager && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h2 className="font-semibold">Managers</h2>
            <p className="text-sm text-slate-600">Let someone help run your properties, and decide if they may delete tenants.</p>
          </div>
          <Link to="/app/managers" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand-700 px-4 py-2 text-sm font-medium text-white hover:bg-brand-800">Manage access</Link>
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <h2 className="mb-4 font-semibold">Profile</h2>
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            {msg && (msg.ok ? <p className="text-sm text-emerald-700" role="status">{msg.text}</p> : <ErrorBanner message={msg.text} />)}
            <Field label="Full name" htmlFor="s-name" error={formState.errors.full_name?.message}>
              <Input id="s-name" {...register('full_name')} />
            </Field>
            <Field label={isManager ? 'Phone' : 'Phone (shown to your tenants)'} htmlFor="s-phone" error={formState.errors.phone?.message}>
              <Input id="s-phone" type="tel" {...register('phone')} />
            </Field>
            <Button type="submit" loading={formState.isSubmitting}>Save</Button>
          </form>
        </Card>
        <Card className="p-4">
          <h2 className="mb-4 font-semibold">Account</h2>
          <DetailList items={[['Email', session?.user.email], ['Role', isManager ? 'Manager' : 'Landlord'], ['Currency', 'INR (₹)'], ['Timezone', 'Asia/Kolkata']]} />
          <p className="mt-4 text-xs text-slate-500">Rent defaults and notification preferences arrive with Phase 2 and Phase 5.</p>
        </Card>
      </div>
    </>
  )
}
