import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { friendlyError } from '../../lib/errors'
import { formatDate, todayISO } from '../../lib/format'
import type { Occupancy } from '../../lib/types'
import { moveOut } from '../../services/occupancies'
import { Button, ErrorBanner, Field, Input, Textarea } from '../ui'

export function MoveOutForm({ occupancy, tenantName, onDone, onCancel }: { occupancy: Occupancy; tenantName: string; onDone: (occupancyId: string) => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const schema = z.object({
    move_out_date: z.iso.date('Choose a date').refine((d) => d >= occupancy.move_in_date, 'Must be on or after the move-in date'),
    notes: z.string().trim().max(2000),
  })
  const { register, handleSubmit, formState } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { move_out_date: occupancy.expected_move_out_date ?? todayISO(), notes: occupancy.notes },
  })
  const submit = handleSubmit(async (v) => {
    setError(null)
    try {
      await moveOut(occupancy.id, v.move_out_date, v.notes)
      onDone(occupancy.id)
    } catch (e) {
      setError(friendlyError(e))
    }
  })
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      <p className="text-sm text-slate-700">
        {tenantName} moved in on {formatDate(occupancy.move_in_date)}. Moving out closes this tenancy as <strong>Vacated</strong>. The record stays in history and cannot be reopened.
      </p>
      <Field label="Move-out date" htmlFor="mo-date" error={formState.errors.move_out_date?.message}>
        <Input id="mo-date" type="date" aria-invalid={!!formState.errors.move_out_date} {...register('move_out_date')} />
      </Field>
      <Field label="Notes" htmlFor="mo-notes">
        <Textarea id="mo-notes" rows={2} {...register('notes')} />
      </Field>
      <p className="text-xs text-slate-500">Rent for this month is reduced to the days stayed (the move-out day is not counted). Next you will take final meter readings and settle the deposit.</p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="danger" loading={formState.isSubmitting}>Confirm move-out</Button>
      </div>
    </form>
  )
}
