import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { friendlyError } from '../../lib/errors'
import type { Unit } from '../../lib/types'
import type { UnitInput } from '../../services/units'
import { Button, ErrorBanner, Field, Input, Select, Textarea } from '../ui'
import { moneyString } from '../../lib/validation'


const schema = z.object({
  label: z.string().trim().min(1, 'Enter a label').max(60),
  floor: z.string().trim().max(20),
  unit_type: z.enum(['room', 'apartment', 'house', 'shop', 'other']),
  max_occupants: z.coerce.number<number>().int().min(1, 'At least 1').max(20, 'At most 20'),
  default_rent: z.union([z.literal(''), moneyString]),
  notes: z.string().trim().max(2000),
})
type Values = z.infer<typeof schema>

export function UnitForm({ initial, onSubmit, onCancel }: { initial?: Unit; onSubmit: (v: UnitInput) => Promise<unknown>; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const { register, handleSubmit, formState } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      label: initial?.label ?? '',
      floor: initial?.floor ?? '',
      unit_type: initial?.unit_type ?? 'room',
      max_occupants: initial?.max_occupants ?? 1,
      default_rent: initial ? initial.unit_rent ?? '' : '',
      notes: initial?.notes ?? '',
    },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await onSubmit({ ...v, default_rent: v.default_rent === '' ? null : v.default_rent })
    } catch (e) {
      setError(friendlyError(e))
    }
  })
  const e = formState.errors
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Unit / room label" htmlFor="u-label" error={e.label?.message}>
          <Input id="u-label" placeholder="e.g. Room 3" aria-invalid={!!e.label} {...register('label')} />
        </Field>
        <Field label="Floor" htmlFor="u-floor" error={e.floor?.message}>
          <Input id="u-floor" placeholder="e.g. 1st" {...register('floor')} />
        </Field>
        <Field label="Type" htmlFor="u-type">
          <Select id="u-type" {...register('unit_type')}>
            <option value="room">Room</option>
            <option value="apartment">Apartment</option>
            <option value="house">House</option>
            <option value="shop">Shop</option>
            <option value="other">Other</option>
          </Select>
        </Field>
        <Field label="Max occupants" htmlFor="u-max" error={e.max_occupants?.message} hint="How many tenants can share">
          <Input id="u-max" type="number" min={1} max={20} inputMode="numeric" aria-invalid={!!e.max_occupants} {...register('max_occupants')} />
        </Field>
      </div>
      <Field label="Monthly rent for the whole unit (₹, optional)" htmlFor="u-rent" error={e.default_rent?.message} hint="Everyone living here shares this as one bill. A change applies to bills made from now on.">
        <Input id="u-rent" inputMode="decimal" aria-invalid={!!e.default_rent} {...register('default_rent')} />
      </Field>
      <Field label="Notes" htmlFor="u-notes" error={e.notes?.message}>
        <Textarea id="u-notes" rows={2} {...register('notes')} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}>{initial ? 'Save changes' : 'Add unit'}</Button>
      </div>
    </form>
  )
}
