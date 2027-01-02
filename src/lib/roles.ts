import type { Profile, UserRole } from './types'

export function homeFor(role: UserRole | undefined) {
  return role === 'tenant' ? '/portal' : '/app'
}

/** Where the front door sends someone who is already in. Tenants with a PIN see their bills first. */
export function tenantHome(p: Profile) {
  return p.pin_access ? '/portal/bills' : homeFor(p.role)
}

/** Landlords, and managers whose landlord allows it. The database checks this again. */
export function canDeleteTenants(p: Profile | null) {
  return p?.role === 'landlord' || (p?.role === 'manager' && !!p.manager?.can_delete_tenants)
}

/** The landlord's name for messages to tenants, also when a manager sends them. */
export function landlordName(p: Profile | null) {
  return (p?.role === 'manager' ? p.manager?.owner_name : p?.full_name) ?? ''
}
