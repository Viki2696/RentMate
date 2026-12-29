import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type {
  ChargeBalance, ChargeType, DepositBalance, DepositTransaction, Meter, MeterReading, MeterType, PaymentBalance, PaymentMethod,
} from '../lib/types'

// All writes go through database functions (RPCs) that check ownership and run
// in one transaction. The browser never inserts ledger rows directly.

export interface TenantRef { id: string; full_name: string }
export interface UnitRef { id: string; label: string }
/** `tenant` is null for a unit's shared rent bill; then `unit` names the room. */
export type ChargeRow = ChargeBalance & { tenant: TenantRef | null; unit: UnitRef | null; sharers: TenantRef[] }
export type PaymentRow = PaymentBalance & { tenant: TenantRef }

async function unitMap(ids: (string | null | undefined)[]): Promise<Map<string, UnitRef>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))]
  if (unique.length === 0) return new Map()
  const rows = unwrap(await supabase.from('units').select('id, label').in('id', unique)) as UnitRef[]
  return new Map(rows.map((r) => [r.id, r]))
}

type Stay = { unit_id: string; move_in_date: string; move_out_date: string | null; tenant: TenantRef }

/** Landlord only: who lived in each unit, to name the sharers of a shared bill. */
async function unitStays(unitIds: (string | null | undefined)[]): Promise<Stay[]> {
  const unique = [...new Set(unitIds.filter((x): x is string => !!x))]
  if (unique.length === 0) return []
  return unwrap(await supabase.from('occupancies').select('unit_id, move_in_date, move_out_date, tenant:tenants(id, full_name)').in('unit_id', unique)) as unknown as Stay[]
}

async function withRefs(rows: ChargeBalance[], sharers = true): Promise<ChargeRow[]> {
  const [tenants, units, stays] = await Promise.all([
    tenantMap(rows.map((r) => r.tenant_id)), unitMap(rows.map((r) => r.unit_id)), sharers ? unitStays(rows.map((r) => r.unit_id)) : Promise.resolve([]),
  ])
  return rows.map((r) => {
    const next = addOneMonth(r.billing_period)
    return {
      ...r,
      tenant: r.tenant_id ? tenants.get(r.tenant_id) ?? { id: r.tenant_id, full_name: 'Tenant' } : null,
      unit: r.unit_id ? units.get(r.unit_id) ?? { id: r.unit_id, label: 'Room' } : null,
      sharers: r.unit_id
        ? stays.filter((s) => s.unit_id === r.unit_id && s.move_in_date < next && (!s.move_out_date || s.move_out_date > r.billing_period)).map((s) => s.tenant)
        : [],
    }
  })
}

function addOneMonth(period: string): string {
  const [y, m] = period.split('-').map(Number)
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
}

/** Who a bill is for, in words: the tenant, or "Asha, Bala · Room 1 (shared)". */
export function chargeOwnerLabel(c: ChargeRow): string {
  if (c.tenant) return c.tenant.full_name
  if (c.sharers.length === 1) return c.sharers[0].full_name
  const room = `${c.unit?.label ?? 'Room'} (shared)`
  return c.sharers.length ? `${c.sharers.map((s) => s.full_name).join(', ')} · ${room}` : room
}

async function tenantMap(ids: (string | null)[]): Promise<Map<string, TenantRef>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))]
  if (unique.length === 0) return new Map()
  const rows = unwrap(await supabase.from('tenants').select('id, full_name').in('id', unique)) as TenantRef[]
  return new Map(rows.map((r) => [r.id, r]))
}

/**
 * Bills. With tenantId, the tenant's own bills plus their room's shared rent bills
 * (database function tenant_charges); otherwise every bill the user may see.
 */
export async function listCharges(opts: { period?: string; tenantId?: string; occupancyId?: string; includeVoid?: boolean; sharers?: boolean } = {}): Promise<ChargeRow[]> {
  let q = opts.tenantId
    ? supabase.rpc('tenant_charges', { p_tenant_id: opts.tenantId }).select('*')
    : supabase.from('charge_balances').select('*')
  q = q.order('due_date', { ascending: false }).order('charge_type')
  if (opts.period) q = q.eq('billing_period', opts.period)
  if (opts.occupancyId) q = q.eq('occupancy_id', opts.occupancyId)
  if (!opts.includeVoid) q = q.eq('status', 'posted')
  return withRefs(unwrap(await q) as ChargeBalance[], opts.sharers ?? true)
}

/** Unpaid bills a tenant can pay towards: their own and their room's shared bills. */
export async function listOutstandingCharges(tenantId: string): Promise<ChargeRow[]> {
  return withRefs(unwrap(
    await supabase.rpc('tenant_charges', { p_tenant_id: tenantId }).select('*').eq('status', 'posted').gt('outstanding', 0)
      .order('due_date').order('charge_type'),
  ) as ChargeBalance[])
}

export async function editCharge(chargeId: string, input: { amount: string; description: string; dueDate: string; reason: string }) {
  unwrap(await supabase.rpc('edit_charge', {
    p_charge_id: chargeId, p_amount: input.amount, p_description: input.description, p_due_date: input.dueDate, p_reason: input.reason,
  }))
}

export async function getChargeDetail(chargeId: string) {
  const [charge, credits, allocations] = await Promise.all([
    supabase.from('charges').select('*').eq('id', chargeId).single(),
    supabase.from('charge_credits').select('*').eq('charge_id', chargeId).order('created_at'),
    supabase.from('payment_allocations').select('*, payment:payments(id, receipt_number, payment_date, status, method)').eq('charge_id', chargeId),
  ])
  return { charge: unwrap(charge), credits: unwrap(credits), allocations: unwrap(allocations) } as {
    charge: { calculation_snapshot: Record<string, unknown>; void_reason: string | null }
    credits: { id: string; amount: string; reason: string; created_at: string }[]
    allocations: { id: string; allocated_amount: string; payment: { id: string; receipt_number: number; payment_date: string; status: string; method: string } }[]
  }
}

export async function generateRent(period: string): Promise<number> {
  return unwrap(await supabase.rpc('generate_rent_charges', { p_period: period })) as number
}

export async function addCharge(input: { occupancyId: string; type: ChargeType; period: string; amount: string; description: string; dueDate?: string | null }) {
  return unwrap(
    await supabase.rpc('add_charge', {
      p_occupancy_id: input.occupancyId,
      p_charge_type: input.type,
      p_billing_period: input.period,
      p_amount: input.amount,
      p_description: input.description,
      p_due_date: input.dueDate || null,
    }),
  ) as string
}

export async function voidCharge(chargeId: string, reason: string) {
  unwrap(await supabase.rpc('void_charge', { p_charge_id: chargeId, p_reason: reason }))
}

export async function creditCharge(chargeId: string, amount: string, reason: string) {
  unwrap(await supabase.rpc('credit_charge', { p_charge_id: chargeId, p_amount: amount, p_reason: reason }))
}

// ---------------------------------------------------------------- payments
export async function listPayments(opts: { tenantId?: string; from?: string; to?: string } = {}): Promise<PaymentRow[]> {
  let q = supabase.from('payment_balances').select('*').order('payment_date', { ascending: false }).order('receipt_number', { ascending: false }).limit(200)
  if (opts.tenantId) q = q.eq('payer_tenant_id', opts.tenantId)
  if (opts.from) q = q.gte('payment_date', opts.from)
  if (opts.to) q = q.lt('payment_date', opts.to)
  const rows = unwrap(await q) as PaymentBalance[]
  const tenants = await tenantMap(rows.map((r) => r.payer_tenant_id))
  return rows.map((r) => ({ ...r, tenant: tenants.get(r.payer_tenant_id) ?? { id: r.payer_tenant_id, full_name: 'Tenant' } }))
}

export async function recordPayment(input: {
  tenantId: string; date: string; amount: string; method: PaymentMethod; reference: string; notes: string
  allocations: { charge_id: string; amount: string }[] | null
}): Promise<string> {
  return unwrap(
    await supabase.rpc('record_payment', {
      p_tenant_id: input.tenantId,
      p_payment_date: input.date,
      p_amount: input.amount,
      p_method: input.method,
      p_reference: input.reference,
      p_notes: input.notes,
      p_allocations: input.allocations,
    }),
  ) as string
}

export async function allocatePayment(paymentId: string) {
  unwrap(await supabase.rpc('allocate_payment', { p_payment_id: paymentId, p_allocations: null }))
}

export async function reversePayment(paymentId: string, reason: string) {
  unwrap(await supabase.rpc('reverse_payment', { p_payment_id: paymentId, p_reason: reason }))
}

export interface Receipt {
  payment: PaymentBalance
  tenant: { full_name: string; phone: string }
  landlord: { full_name: string; phone: string | null } | null
  lines: { charge_id: string; description: string; charge_type: ChargeType; billing_period: string; allocated_amount: string }[]
  unit: { label: string; property: { name: string; address: string } } | null
}

export async function getReceipt(paymentId: string): Promise<Receipt> {
  const payment = unwrap(await supabase.from('payment_balances').select('*').eq('id', paymentId).single()) as PaymentBalance
  const [tenant, allocs, landlord] = await Promise.all([
    supabase.from('tenants').select('full_name, phone').eq('id', payment.payer_tenant_id).single(),
    supabase.from('payment_allocations')
      .select('allocated_amount, charge:charges(id, description, charge_type, billing_period, occupancy:occupancies(unit:units(label, property:properties(name, address))), unit:units(label, property:properties(name, address)))')
      .eq('payment_id', paymentId),
    supabase.from('profiles').select('full_name, phone').eq('id', payment.owner_id).maybeSingle(),
  ])
  type A = { allocated_amount: string; charge: { id: string; description: string; charge_type: ChargeType; billing_period: string; occupancy: { unit: Receipt['unit'] } | null; unit: Receipt['unit'] } }
  const a = unwrap(allocs) as unknown as A[]
  let landlordRow = (landlord.data as Receipt['landlord']) ?? null
  if (!landlordRow) {
    // Tenants cannot read profiles; use the safe contact function instead.
    const contacts = unwrap(await supabase.rpc('get_my_landlord_contacts')) as { landlord_id: string; full_name: string; phone: string | null }[]
    const c = contacts.find((x) => x.landlord_id === payment.owner_id)
    landlordRow = c ? { full_name: c.full_name, phone: c.phone } : null
  }
  return {
    payment,
    tenant: unwrap(tenant) as Receipt['tenant'],
    landlord: landlordRow,
    unit: a[0] ? a[0].charge.occupancy?.unit ?? a[0].charge.unit ?? null : null,
    lines: a.map((x) => ({
      charge_id: x.charge.id, description: x.charge.description, charge_type: x.charge.charge_type,
      billing_period: x.charge.billing_period, allocated_amount: x.allocated_amount,
    })),
  }
}

// ---------------------------------------------------------------- meters
export type MeterWithLast = Meter & { last: MeterReading | null; tenant: TenantRef; unitLabel: string; propertyName: string }

export async function listMeters(opts: { tenantId?: string; occupancyId?: string; activeOnly?: boolean } = {}): Promise<MeterWithLast[]> {
  let q = supabase.from('meters')
    .select('*, tenant:tenants(id, full_name), occupancy:occupancies(unit:units(label, property:properties(name)))')
    .order('meter_type')
  if (opts.tenantId) q = q.eq('tenant_id', opts.tenantId)
  if (opts.occupancyId) q = q.eq('occupancy_id', opts.occupancyId)
  if (opts.activeOnly) q = q.is('active_to', null)
  type R = Meter & { tenant: TenantRef; occupancy: { unit: { label: string; property: { name: string } } } }
  const meters = unwrap(await q) as unknown as R[]
  if (meters.length === 0) return []
  const readings = unwrap(
    await supabase.from('meter_readings').select('*').in('meter_id', meters.map((m) => m.id)).order('reading_date', { ascending: false }),
  ) as MeterReading[]
  return meters.map(({ occupancy, ...m }) => ({
    ...m,
    last: readings.find((r) => r.meter_id === m.id) ?? null,
    unitLabel: occupancy.unit.label,
    propertyName: occupancy.unit.property.name,
  }))
}

export async function listReadings(meterId: string): Promise<MeterReading[]> {
  return unwrap(await supabase.from('meter_readings').select('*').eq('meter_id', meterId).order('reading_date', { ascending: false }))
}

export async function addMeter(input: {
  occupancyId: string; type: MeterType; number: string; unit: string; rate: string; fixedCharge: string; initialReading: string; activeFrom: string; multiplier: string
}) {
  return unwrap(
    await supabase.rpc('add_meter', {
      p_occupancy_id: input.occupancyId, p_meter_type: input.type, p_meter_number: input.number, p_unit_of_measure: input.unit,
      p_rate: input.rate, p_fixed_charge: input.fixedCharge || '0', p_initial_reading: input.initialReading,
      p_active_from: input.activeFrom, p_multiplier: input.multiplier || '1',
    }),
  ) as string
}

export async function closeMeter(meterId: string, activeTo: string) {
  unwrap(await supabase.rpc('close_meter', { p_meter_id: meterId, p_active_to: activeTo }))
}

export async function recordReading(input: {
  meterId: string; date: string; value: string; note: string; createCharge: boolean; period: string | null
  correctionReason: string | null; correctedConsumption: string | null
}) {
  return unwrap(
    await supabase.rpc('record_meter_reading', {
      p_meter_id: input.meterId, p_reading_date: input.date, p_reading_value: input.value, p_note: input.note,
      p_create_charge: input.createCharge, p_billing_period: input.period,
      p_correction_reason: input.correctionReason, p_corrected_consumption: input.correctedConsumption,
    }),
  ) as string
}

// ---------------------------------------------------------------- deposits
export async function getDepositBalance(occupancyId: string): Promise<DepositBalance | null> {
  return unwrap(await supabase.from('deposit_balances').select('*').eq('occupancy_id', occupancyId).maybeSingle())
}

export async function listDepositBalances(): Promise<DepositBalance[]> {
  return unwrap(await supabase.from('deposit_balances').select('*'))
}

export async function listDepositTransactions(occupancyId: string): Promise<DepositTransaction[]> {
  return unwrap(await supabase.from('deposit_transactions').select('*').eq('occupancy_id', occupancyId).order('transaction_date').order('created_at'))
}

export interface DepositInput { type: 'received' | 'additional'; amount: string; date: string; method: PaymentMethod; reference: string; note: string }

export async function recordDeposit(input: DepositInput & { occupancyId: string }) {
  return unwrap(
    await supabase.rpc('record_deposit', {
      p_occupancy_id: input.occupancyId, p_type: input.type, p_amount: input.amount, p_transaction_date: input.date,
      p_method: input.method, p_reference: input.reference, p_reason: input.note,
    }),
  ) as string
}

export async function editDeposit(transactionId: string, input: DepositInput & { reason: string }) {
  unwrap(await supabase.rpc('edit_deposit_transaction', {
    p_transaction_id: transactionId, p_type: input.type, p_amount: input.amount, p_transaction_date: input.date,
    p_method: input.method, p_reference: input.reference, p_note: input.note, p_reason: input.reason,
  }))
}

/** "Delete" in the app: the entry stops counting and stays in the history. */
export async function reverseDeposit(transactionId: string, reason: string) {
  unwrap(await supabase.rpc('reverse_deposit_transaction', { p_transaction_id: transactionId, p_reason: reason }))
}

// ---------------------------------------------------------------- summary
export interface MonthSummary {
  rent_billed: string; rent_outstanding: string; utilities_billed: string; utilities_outstanding: string
  collected: string; overdue_total: string; overdue_tenants: number; unallocated_total: string
}

export async function getMonthSummary(period: string): Promise<MonthSummary> {
  const rows = unwrap(await supabase.rpc('landlord_month_summary', { p_period: period })) as MonthSummary[]
  return rows[0]
}
