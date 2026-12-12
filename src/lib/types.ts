// Row shapes mirroring supabase/migrations. Amounts are strings (PostgreSQL numeric).
export type UserRole = 'landlord' | 'tenant'
export type RecordStatus = 'active' | 'archived'
export type OccupancyStatus = 'active' | 'vacated'
export type UnitType = 'room' | 'apartment' | 'house' | 'shop' | 'other'

export interface Profile {
  id: string
  role: UserRole
  full_name: string
  phone: string | null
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
  unit: Pick<Unit, 'id' | 'label' | 'property_id'> & { property: Pick<Property, 'id' | 'name' | 'address'> }
}

// ---------------------------------------------------------------- Phase 2
export type ChargeType = 'rent' | 'electricity' | 'water' | 'other'
export type PaymentMethod = 'cash' | 'bank_transfer' | 'upi' | 'cheque' | 'other'
export type MeterType = 'electricity' | 'water'
export type BalanceStatus = 'due' | 'part_paid' | 'paid' | 'overdue' | 'void'

export interface ChargeBalance {
  charge_id: string
  owner_id: string
  occupancy_id: string
  tenant_id: string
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
