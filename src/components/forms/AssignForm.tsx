import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { supabase } from '../../lib/supabase'
import { friendlyError, unwrap } from '../../lib/errors'
import { todayISO } from '../../lib/format'
import { useAsync } from '../../lib/useAsync'
import { assignTenant } from '../../services/occupancies'
import { setUnitRent } from '../../services/units'
import { formatMoney, ordinal } from '../../lib/format'
import { Button, ErrorBanner, Field, Input, Select, Spinner, Textarea } from '../ui'
import { moneyString } from '../../lib/validation'

const schema = z
  .object({
    unit_id: z.string().min(1, 'Choose a unit'),
    tenant_id: z.string().min(1, 'Choose a tenant'),
    move_in_date: z.iso.date('Choose a move-in date'),
    expected_move_out_date: z.union([z.literal(''), z.iso.date()]),
    unit_rent: z.union([z.literal(''), moneyString]),
    rent_due_day: z.coerce.number<number>().int().min(1, '1 to 28').max(28, '1 to 28'),
    deposit_agreed: moneyString,
    agreement_reference: z.string().trim().max(120),
    notes: z.string().trim().max(2000),
  })
  .refine((v) => !v.expected_move_out_date || v.expected_move_out_date >= v.move_in_date, {
    message: 'Must be on or after move-in',
    path: ['expected_move_out_date'],
  })
type Values = z.infer<typeof schema>

interface UnitOption {
  id: string; label: string; max_occupants: number; default_rent: string | null; unit_rent: string | null; rent_due_day: number
  property: { name: string }; occupancies: { status: string }[]
}
interface TenantOption { id: string; full_name: string; phone: string; occupancies: { status: string }[] }

/**
 * Assign a tenant to a unit. The lists hide full units and already-housed tenants
 * for convenience, but the database is what actually enforces capacity and overlap.
 */
export function AssignForm({ unitId, tenantId, onDone, onCancel }: { unitId?: string; tenantId?: string; onDone: () => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null)
  const options = useAsync(async () => {
    const [units, tenants] = await Promise.all([
      supabase.from('units').select('id, label, max_occupants, default_rent, unit_rent, rent_due_day, property:properties!inner(name, status), occupancies(status)').eq('status', 'active').eq('property.status', 'active').order('label'),
      supabase.from('tenants').select('id, full_name, phone, occupancies(status)').eq('status', 'active').order('full_name'),
    ])
    const u = (unwrap(units) as unknown as UnitOption[]).filter(
      (x) => x.id === unitId || x.occupancies.filter((o) => o.status === 'active').length < x.max_occupants,
    )
    const t = (unwrap(tenants) as unknown as TenantOption[]).filter(
      (x) => x.id === tenantId || !x.occupancies.some((o) => o.status === 'active'),
    )
    return { units: u, tenants: t }
  }, [unitId, tenantId])

  const { register, handleSubmit, formState, setValue, watch } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      unit_id: unitId ?? '',
      tenant_id: tenantId ?? '',
      move_in_date: todayISO(),
      expected_move_out_date: '',
      unit_rent: '',
      rent_due_day: 5,
      deposit_agreed: '0',
      agreement_reference: '',
      notes: '',
    },
  })
  const selectedUnit = watch('unit_id')

  const submit = handleSubmit(async (v) => {
    setError(null)
    const u = options.data?.units.find((x) => x.id === v.unit_id)
    const needRent = !u?.unit_rent
    if (needRent && !(Number(v.unit_rent) > 0)) return setError("Enter the unit's monthly rent.")
    try {
      // Rent belongs to the unit: asked once (first tenant), then shared by everyone living there.
      if (needRent) await setUnitRent(v.unit_id, v.unit_rent, v.rent_due_day)
      const { unit_rent: _ignored, ...rest } = v
      void _ignored
      await assignTenant({
        ...rest, agreed_rent: '0', rent_due_day: needRent ? v.rent_due_day : u!.rent_due_day,
        expected_move_out_date: v.expected_move_out_date || null,
      })
      onDone()
    } catch (e) {
      setError(friendlyError(e))
    }
  })

  const activeIn = (u: UnitOption) => u.occupancies.filter((o) => o.status === 'active').length
  if (options.loading) return <Spinner />
  if (options.error) return <ErrorBanner message={options.error} onRetry={options.reload} />
  const { units, tenants } = options.data!
  const unit = units.find((u) => u.id === selectedUnit)
  const e = formState.errors

  if (!unitId && units.length === 0) return <ErrorBanner message="No unit has a free place. Add a unit or increase a unit's capacity first." />
  if (!tenantId && tenants.length === 0) return <ErrorBanner message="Every active tenant already has a unit. Add a new tenant first." />

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <ErrorBanner message={error} />}
      {!unitId && (
        <Field label="Unit" htmlFor="a-unit" error={e.unit_id?.message}>
          <Select
            id="a-unit"
            aria-invalid={!!e.unit_id}
            {...register('unit_id', {
              onChange: (ev) => {
                const u = units.find((x) => x.id === ev.target.value)
                if (u?.default_rent) setValue('unit_rent', u.default_rent)
              },
            })}
          >
            <option value="">Choose a unit…</option>
            {units.map((u) => {
              const used = u.occupancies.filter((o) => o.status === 'active').length
              return (
                <option key={u.id} value={u.id}>
                  {u.property.name} · {u.label} ({used}/{u.max_occupants} filled)
                </option>
              )
            })}
          </Select>
        </Field>
      )}
      {!tenantId && (
        <Field label="Tenant" htmlFor="a-tenant" error={e.tenant_id?.message} hint="Only tenants without a current unit are listed">
          <Select id="a-tenant" aria-invalid={!!e.tenant_id} {...register('tenant_id')}>
            <option value="">Choose a tenant…</option>
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>{t.full_name} · {t.phone}</option>
            ))}
          </Select>
        </Field>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Move-in date" htmlFor="a-in" error={e.move_in_date?.message}>
          <Input id="a-in" type="date" aria-invalid={!!e.move_in_date} {...register('move_in_date')} />
        </Field>
        <Field label="Expected move-out (optional)" htmlFor="a-exp" error={e.expected_move_out_date?.message}>
          <Input id="a-exp" type="date" aria-invalid={!!e.expected_move_out_date} {...register('expected_move_out_date')} />
        </Field>
        {unit && unit.unit_rent ? (
          <div className="rounded-lg bg-brand-50 p-3 text-sm text-slate-700 sm:col-span-2" role="note">
            Unit rent: <strong>{formatMoney(unit.unit_rent)}</strong> a month for the whole unit, due on the {ordinal(unit.rent_due_day)}.
            {activeIn(unit) > 0 ? ` It is shared with the ${activeIn(unit)} tenant(s) already living here, as one bill.` : ''} No need to enter rent again.
          </div>
        ) : (
          <>
            <Field
              label="Monthly rent for the whole unit (₹)"
              htmlFor="a-rent"
              error={e.unit_rent?.message}
              hint={unit && activeIn(unit) > 0
                ? `${activeIn(unit)} tenant(s) already live here with separate rents. Enter the unit's TOTAL rent; from the next bill, one shared bill replaces their separate ones.`
                : 'Everyone who lives in this unit shares this rent as one monthly bill. You set it once.'}
            >
              <Input id="a-rent" inputMode="decimal" aria-invalid={!!e.unit_rent} {...register('unit_rent')} />
            </Field>
            <Field label="Rent due day of month" htmlFor="a-due" error={e.rent_due_day?.message} hint="1 to 28">
              <Input id="a-due" type="number" min={1} max={28} inputMode="numeric" aria-invalid={!!e.rent_due_day} {...register('rent_due_day')} />
            </Field>
          </>
        )}
        <Field label="Security deposit agreed (₹)" htmlFor="a-dep" error={e.deposit_agreed?.message} hint="Record the deposit when you receive it, from the tenant's page">
          <Input id="a-dep" inputMode="decimal" aria-invalid={!!e.deposit_agreed} {...register('deposit_agreed')} />
        </Field>
        <Field label="Agreement reference (optional)" htmlFor="a-ref" error={e.agreement_reference?.message}>
          <Input id="a-ref" {...register('agreement_reference')} />
        </Field>
      </div>
      <Field label="Notes" htmlFor="a-notes">
        <Textarea id="a-notes" rows={2} {...register('notes')} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" loading={formState.isSubmitting}>Assign tenant</Button>
      </div>
    </form>
  )
}
