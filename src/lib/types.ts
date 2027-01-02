// Row shapes mirroring supabase/migrations. Amounts are strings (PostgreSQL numeric).
export type UserRole = 'landlord' | 'manager' | 'tenant'
export type RecordStatus = 'active' | 'archived'
export type OccupancyStatus = 'active' | 'vacated'
export type UnitType = 'room' | 'apartment' | 'house' | 'shop' | 'other'

export interface Profile {
  id: string
  role: UserRole
  full_name: string
  phone: string | null
  created_at: string
  /** Landlords: set by the app owner. Tenants: always approved here; see tenant_login_status. */
  access_status: AccessStatus
  is_app_owner: boolean
  /** Filled in by AuthProvider for tenants: their landlord's approval of this login. */
  tenant_login_status?: AccessStatus | null
  /** Filled in by AuthProvider for a tenant who signed in with mobile number and PIN instead of an email login. */
  pin_access?: 'active' | 'ended'
  /** Filled in by AuthProvider for managers: whose manager they are and what that landlord allows. */
  manager?: { owner_name: string; active: boolean; can_delete_tenants: boolean }
}

/** 'invited' (tenants only): invite email sent, not opened yet. */
export type AccessStatus = 'invited' | 'pending' | 'approved' | 'rejected'

export type ProofStatus = 'pending' | 'verified' | 'rejected'
export interface PaymentProof {
  id: string
  owner_id: string
  tenant_id: string
  charge_id: string | null
  amount: string
  paid_on: string
  method: PaymentMethod
  reference: string
  note: string
  storage_path: string
  status: ProofStatus
  review_note: string
  payment_id: string | null
  reviewed_at: string | null
  created_at: string
}

export interface Property {
  id: string
  owner_id: string
  name: string
  address: string
  notes: string
  timezone: string
  currency: string
  status: RecordStatus
  created_at: string
}

export interface Unit {
  id: string
  owner_id: string
  property_id: string
  label: string
  floor: string
  unit_type: UnitType
  max_occupants: number
  default_rent: string | null
  /** Whole unit's monthly rent, shared by everyone living there (null = not set yet). */
  unit_rent?: string | null
  rent_due_day?: number
  notes: string
  status: RecordStatus
}

export interface Tenant {
  id: string
  owner_id: string
  auth_user_id: string | null
  full_name: string
  phone: string
  email: string | null
  emergency_contact_name: string
  emergency_contact_phone: string
  notes: string
  status: RecordStatus
  created_at: string
  login_status: AccessStatus | null
}

export interface Occupancy {
  id: string
  owner_id: string
  unit_id: string
  tenant_id: string
  move_in_date: string
  expected_move_out_date: string | null
  move_out_date: string | null
  status: OccupancyStatus
  agreed_rent: string
  rent_due_day: number
  deposit_agreed: string
  agreement_reference: string
  notes: string
}

export interface TenantInvitation {
  id: string
  tenant_id: string
  email: string
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
  created_at: string
}

export type OccupancyWithTenant = Occupancy & { tenant: Pick<Tenant, 'id' | 'full_name' | 'phone'> }
export type OccupancyWithUnit = Occupancy & {
  unit: Pick<Unit, 'id' | 'label' | 'property_id' | 'unit_rent' | 'rent_due_day'> & { property: Pick<Property, 'id' | 'name' | 'address'> }
}

// ---------------------------------------------------------------- Phase 2
export type ChargeType = 'rent' | 'electricity' | 'water' | 'other'
export type PaymentMethod = 'cash' | 'bank_transfer' | 'upi' | 'cheque' | 'other'
export type MeterType = 'electricity' | 'water'
export type BalanceStatus = 'due' | 'part_paid' | 'paid' | 'overdue' | 'void'

export interface ChargeBalance {
  charge_id: string
  owner_id: string
  /** Null for a unit's shared rent bill. */
  occupancy_id: string | null
  /** Null for a unit's shared rent bill (then unit_id is set). */
  tenant_id: string | null
  charge_type: ChargeType
  billing_period: string
  description: string
  issue_date: string
  due_date: string
  amount: string
  status: 'posted' | 'void'
  credited: string
  paid: string
  outstanding: string
  payment_status: BalanceStatus
  /** Set on a unit's shared rent bill. Missing before the 23 Dec 2026 database update. */
  unit_id?: string | null
}

export interface PaymentBalance {
  id: string
  receipt_number: number
  owner_id: string
  payer_tenant_id: string
  payment_date: string
  amount: string
  method: PaymentMethod
  reference: string
  notes: string
  status: 'recorded' | 'reversed'
  reversal_reason: string | null
  reversed_at: string | null
  created_at: string
  allocated: string
  unallocated: string
  /** 'deposit' = security deposit applied to bills at move-out settlement. */
  source: 'tenant' | 'deposit'
}

export interface Meter {
  id: string
  occupancy_id: string
  tenant_id: string
  meter_type: MeterType
  meter_number: string
  unit_of_measure: string
  rate: string
  fixed_charge: string
  multiplier: string
  initial_reading: string
  active_from: string
  active_to: string | null
}

export interface MeterReading {
  id: string
  meter_id: string
  reading_date: string
  reading_value: string
  previous_reading_snapshot: string
  previous_reading_date: string | null
  consumption: string
  is_correction: boolean
  correction_reason: string
  note: string
}

export interface DepositTransaction {
  id: string
  occupancy_id: string
  tenant_id: string
  type: 'received' | 'additional' | 'deduction' | 'refund' | 'reversal'
  amount: string
  transaction_date: string
  method: PaymentMethod | null
  reference: string
  reason: string
  reverses_id: string | null
  category: DeductionCategory | null
  payment_id: string | null
  /** Set when rent paid for days after move-out was moved into the deposit at settlement. */
  from_charge_id: string | null
  /** Earlier values of this entry, oldest first. */
  edits: { at: string; reason: string; old_amount: string; old_date: string }[]
  created_at: string
}

export interface DepositBalance {
  occupancy_id: string
  tenant_id: string
  deposit_agreed: string
  received: string
  deducted: string
  refunded: string
  held: string
}

// ---------------------------------------------------------------- Phase 3: settlement
export type DeductionCategory = 'applied_to_dues' | 'damage' | 'cleaning' | 'repair' | 'missing_item' | 'other'

export interface SettlementDeduction {
  id: string
  occupancy_id: string
  tenant_id: string
  category: Exclude<DeductionCategory, 'applied_to_dues'>
  amount: string
  reason: string
  evidence_note: string
  status: 'proposed' | 'approved' | 'withdrawn'
  created_at: string
}

/** Returned by settlement_preview(); numbers arrive as JSON numbers. */
export interface SettlementPreview {
  occupancy_id: string
  tenant_id: string
  move_in_date: string
  move_out_date: string | null
  status: OccupancyStatus
  deposit_agreed: number
  deposit_received: number
  deposit_held: number
  rent_overpaid: { charge_id: string; description: string; billing_period: string; amount: number }[]
  rent_overpaid_total: number
  advance_unallocated: number
  unpaid_charges: { charge_id: string; description: string; charge_type: ChargeType; billing_period: string; due_date: string; outstanding: number }[]
  unpaid_total: number
  deductions: { id: string; category: DeductionCategory; amount: number; reason: string; evidence_note: string }[]
  deductions_total: number
  net: number
  refund_due: number
  tenant_payable: number
  open_meters: number
  settled: boolean
}

export interface Settlement {
  id: string
  owner_id: string
  occupancy_id: string
  tenant_id: string
  deposit_held: string
  rent_overpaid: string
  unpaid_dues: string
  deductions_total: string
  applied_to_dues: string
  extra_charged: string
  refund_due: string
  tenant_payable: string
  net: string
  statement: SettlementPreview
  status: 'refund_pending' | 'closed'
  approved_at: string
  refund_txn_id: string | null
  refunded_at: string | null
  note: string
}

// ---------------------------------------------------------------- Phase 4: maintenance
export type TicketCategory = 'plumbing' | 'electrical' | 'appliance' | 'furniture' | 'cleaning' | 'pest_control' | 'internet' | 'other'
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent'
export type TicketStatus = 'open' | 'in_progress' | 'on_hold' | 'resolved' | 'closed' | 'cancelled'

export interface Ticket {
  id: string
  ticket_number: number
  owner_id: string
  property_id: string
  unit_id: string
  occupancy_id: string | null
  tenant_id: string | null
  category: TicketCategory
  title: string
  description: string
  priority: TicketPriority
  status: TicketStatus
  assignee: string
  resolution_note: string
  created_by: string
  created_at: string
  updated_at: string
  resolved_at: string | null
  closed_at: string | null
}

export interface TicketEvent {
  id: string
  ticket_id: string
  actor_id: string
  actor_role: UserRole
  event_type: 'created' | 'status' | 'priority' | 'assignee' | 'resolution' | 'comment' | 'photo'
  from_value: string | null
  to_value: string | null
  message: string
  created_at: string
}

export interface TicketAttachment {
  id: string
  ticket_id: string
  storage_path: string
  file_type: string
  file_size: number
  uploaded_by: string
  created_at: string
}

export interface RepairExpense {
  id: string
  property_id: string
  unit_id: string | null
  ticket_id: string | null
  expense_date: string
  amount: string
  vendor: string
  description: string
  method: PaymentMethod
  reference: string
  status: 'recorded' | 'void'
  void_reason: string | null
  created_at: string
}
