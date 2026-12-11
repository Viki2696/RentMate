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
