import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { friendlyError } from '../../lib/errors'
import type { Property } from '../../lib/types'
import type { PropertyInput } from '../../services/properties'
import { Button, ErrorBanner, Field, Input, Textarea } from '../ui'

const schema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(120),
  address: z.string().trim().max(500),
  notes: z.string().trim().max(2000),
})

export function PropertyForm({ initial, onSubmit, onCancel }: { initial?: Property; onSubmit: (v: PropertyInput) => Promise<unknown>; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<PropertyInput>({
    resolver: zodResolver(schema),
    defaultValues: { name: initial?.name ?? '', address: initial?.address ?? '', notes: initial?.notes ?? '' },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await onSubmit(v)
    } catch (e) {
      setError(friendlyError(e)) // form values are kept so nothing is lost
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <Field label="Property name" htmlFor="p-name" error={e.name?.message}>
        <Input id="p-name" placeholder="e.g. Green Villa" aria-invalid={!!e.name} {...register('name')} />
      </Field>
      <Field label="Address" htmlFor="p-address" error={e.address?.message}>
        <Textarea id="p-address" rows={2} {...register('address')} />
      </Field>
      <Field label="Notes" htmlFor="p-notes" error={e.notes?.message}>
        <Textarea id="p-notes" rows={2} {...register('notes')} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}>{initial ? 'Save changes' : 'Add property'}</Button>
      </div>
    </form>
  )
}
