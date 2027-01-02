import { useState } from 'react'
import { InstallApp } from '../../components/InstallApp'
import { MyDocuments, MyDocumentsByLink } from '../../components/TenantDocuments'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useAuth } from '../../auth/AuthProvider'
import { useAsync } from '../../lib/useAsync'
import { friendlyError } from '../../lib/errors'
import { getMyTenantProfile, updateMyContact } from '../../services/tenantPortal'
import { Button, Card, DetailList, ErrorBanner, Field, Input, PageHeader, Spinner } from '../../components/ui'
import type { Tenant } from '../../lib/types'

const phone = z.string().trim().regex(/^[+0-9 -]{6,20}$/, 'Enter a valid phone number')
const schema = z.object({
  phone,
  emergency_contact_name: z.string().trim().max(120),
  emergency_contact_phone: z.union([z.literal(''), phone]),
})
type Values = z.infer<typeof schema>

export default function TenantProfile() {
  const { data, error, loading, reload } = useAsync(getMyTenantProfile, [])
  if (loading) return <Spinner />
  if (error) return <ErrorBanner message={error} onRetry={reload} />
  return <ProfileForm me={data!} />
}

function ProfileForm({ me }: { me: Tenant }) {
  const { session, profile, signOut } = useAuth()
  const byLink = !!profile?.private_link
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const { register, handleSubmit, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { phone: me.phone, emergency_contact_name: me.emergency_contact_name, emergency_contact_phone: me.emergency_contact_phone },
  })
  const onSubmit = handleSubmit(async (v) => {
    setMsg(null)
    try {
      await updateMyContact(v.phone, v.emergency_contact_name, v.emergency_contact_phone)
      setMsg({ ok: true, text: 'Saved.' })
    } catch (e) {
      setMsg({ ok: false, text: friendlyError(e) })
    }
  })
  return (
    <>
      <PageHeader title="Profile" />
      {/* On iPhone a home-screen app starts empty, without the link, so it is only offered with a login. */}
      {!(byLink && /iphone|ipad|ipod/i.test(navigator.userAgent)) && <div className="mb-4"><InstallApp /></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <DetailList items={byLink ? [['Name', me.full_name], ['Opened with', 'Private link and PIN']] : [['Name', me.full_name], ['Email', session?.user.email]]} />
          <p className="mt-3 text-xs text-slate-500">{byLink ? 'This phone is remembered. Sign out if it is not yours; to come back, open the link from your landlord and enter your PIN.' : 'To change your name or email, ask your landlord.'}</p>
          <Button variant="secondary" className="mt-4" onClick={() => void signOut()}>Sign out</Button>
        </Card>
        <Card className="p-4">
          <h2 className="mb-4 font-semibold">Contact details</h2>
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            {msg && (msg.ok ? <p className="text-sm text-emerald-700" role="status">{msg.text}</p> : <ErrorBanner message={msg.text} />)}
            <Field label="Phone" htmlFor="tp-phone" error={formState.errors.phone?.message}><Input id="tp-phone" type="tel" {...register('phone')} /></Field>
            <Field label="Emergency contact name" htmlFor="tp-ecn"><Input id="tp-ecn" {...register('emergency_contact_name')} /></Field>
            <Field label="Emergency contact phone" htmlFor="tp-ecp" error={formState.errors.emergency_contact_phone?.message}><Input id="tp-ecp" type="tel" {...register('emergency_contact_phone')} /></Field>
            <Button type="submit" loading={formState.isSubmitting}>Save</Button>
          </form>
        </Card>
      </div>
      <div className="mt-4">{byLink ? <MyDocumentsByLink tenantId={me.id} /> : <MyDocuments tenantId={me.id} />}</div>
    </>
  )
}
