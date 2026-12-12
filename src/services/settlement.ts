import { supabase } from '../lib/supabase'
import { unwrap } from '../lib/errors'
import type { DeductionCategory, PaymentMethod, Settlement, SettlementDeduction, SettlementPreview } from '../lib/types'

// Move-out settlement. The database does every calculation (settlement_preview)
// and approval runs as one transaction, so the screen can never disagree with the ledger.

export async function getSettlementPreview(occupancyId: string): Promise<SettlementPreview> {
  return unwrap(await supabase.rpc('settlement_preview', { p_occupancy_id: occupancyId })) as SettlementPreview
}

export async function getSettlement(occupancyId: string): Promise<Settlement | null> {
  return unwrap(await supabase.from('settlements').select('*').eq('occupancy_id', occupancyId).maybeSingle())
}

export async function listSettlements(): Promise<Settlement[]> {
  return unwrap(await supabase.from('settlements').select('*').order('approved_at', { ascending: false }))
}

export async function listDeductions(occupancyId: string): Promise<SettlementDeduction[]> {
  return unwrap(await supabase.from('settlement_deductions').select('*').eq('occupancy_id', occupancyId).order('created_at'))
}

export async function addDeduction(input: { occupancyId: string; category: Exclude<DeductionCategory, 'applied_to_dues'>; amount: string; reason: string; evidence: string }) {
  return unwrap(
    await supabase.rpc('add_settlement_deduction', {
      p_occupancy_id: input.occupancyId, p_category: input.category, p_amount: input.amount,
      p_reason: input.reason, p_evidence_note: input.evidence,
    }),
  ) as string
}

export async function withdrawDeduction(id: string) {
  unwrap(await supabase.rpc('withdraw_settlement_deduction', { p_deduction_id: id }))
}

export async function approveSettlement(occupancyId: string, note: string): Promise<string> {
  return unwrap(await supabase.rpc('approve_settlement', { p_occupancy_id: occupancyId, p_note: note })) as string
}

export async function recordRefund(input: { settlementId: string; date: string; method: PaymentMethod; reference: string }) {
  return unwrap(
    await supabase.rpc('record_settlement_refund', {
      p_settlement_id: input.settlementId, p_date: input.date, p_method: input.method, p_reference: input.reference,
    }),
  ) as string
}

/** Tenancies that have moved out but whose deposit is not yet settled (landlord). */
export async function listUnsettledMoveOuts() {
  const [occs, settled] = await Promise.all([
    supabase.from('occupancies')
      .select('id, move_out_date, tenant:tenants(id, full_name), unit:units(label, property:properties(name))')
      .eq('status', 'vacated').order('move_out_date', { ascending: false }),
    supabase.from('settlements').select('occupancy_id'),
  ])
  type O = { id: string; move_out_date: string; tenant: { id: string; full_name: string }; unit: { label: string; property: { name: string } } }
  const done = new Set((unwrap(settled) as { occupancy_id: string }[]).map((s) => s.occupancy_id))
  return (unwrap(occs) as unknown as O[]).filter((o) => !done.has(o.id))
}

export interface TenancyHeader {
  id: string
  move_in_date: string
  move_out_date: string | null
  status: string
  agreed_rent: string
  tenant: { id: string; full_name: string; phone: string }
  unit: { id: string; label: string; property: { name: string; address: string } }
}

export async function getTenancyHeader(occupancyId: string): Promise<TenancyHeader> {
  return unwrap(
    await supabase.from('occupancies')
      .select('id, move_in_date, move_out_date, status, agreed_rent, tenant:tenants(id, full_name, phone), unit:units(id, label, property:properties(name, address))')
      .eq('id', occupancyId).single(),
  ) as unknown as TenancyHeader
}
