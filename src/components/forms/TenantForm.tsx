import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { friendlyError } from '../../lib/errors'
import type { Tenant } from '../../lib/types'
import type { TenantInput } from '../../services/tenants'
import { Button, ErrorBanner, Field, Input, Textarea } from '../ui'

const phone = z.string().trim().regex(/^[+0-9 -]{6,20}$/, 'Enter a valid phone number')
const schema = z.object({
  full_name: z.string().trim().min(1, 'Enter the tenant\'s name').max(120),
  phone,
  email: z.union([z.literal(''), z.email('Enter a valid email address')]),
  emergency_contact_name: z.string().trim().max(120),
  emergency_contact_phone: z.union([z.literal(''), phone]),
  notes: z.string().trim().max(2000),
})
type Values = z.infer<typeof schema>

export function TenantForm({ initial, onSubmit, onCancel }: { initial?: Tenant; onSubmit: (v: TenantInput) => Promise<unknown>; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      full_name: initial?.full_name ?? '',
      phone: initial?.phone ?? '',
      email: initial?.email ?? '',
      emergency_contact_name: initial?.emergency_contact_name ?? '',
      emergency_contact_phone: initial?.emergency_contact_phone ?? '',
      notes: initial?.notes ?? '',
    },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await onSubmit({ ...v, email: v.email === '' ? null : v.email.toLowerCase() })
    } catch (e) {
      setError(friendlyError(e))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <Field label="Full name" htmlFor="t-name" error={e.full_name?.message}>
        <Input id="t-name" autoComplete="off" aria-invalid={!!e.full_name} {...register('full_name')} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Phone" htmlFor="t-phone" error={e.phone?.message}>
          <Input id="t-phone" type="tel" aria-invalid={!!e.phone} {...register('phone')} />
        </Field>
        <Field label="Email (optional)" htmlFor="t-email" error={e.email?.message} hint="Needed only to invite them to the portal">
          <Input id="t-email" type="email" aria-invalid={!!e.email} {...register('email')} />
        </Field>
        <Field label="Emergency contact name" htmlFor="t-ecn" error={e.emergency_contact_name?.message}>
          <Input id="t-ecn" {...register('emergency_contact_name')} />
        </Field>
        <Field label="Emergency contact phone" htmlFor="t-ecp" error={e.emergency_contact_phone?.message}>
          <Input id="t-ecp" type="tel" aria-invalid={!!e.emergency_contact_phone} {...register('emergency_contact_phone')} />
        </Field>
      </div>
      <Field label="Notes" htmlFor="t-notes" error={e.notes?.message} hint="Private to you. Tenants add their ID documents themselves from their profile.">
        <Textarea id="t-notes" rows={2} {...register('notes')} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}>{initial ? 'Save changes' : 'Add tenant'}</Button>
      </div>
    </form>
  )
}
