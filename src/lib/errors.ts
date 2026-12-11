type MaybeError = { message?: string; code?: string; details?: string } | null | undefined

/** Turns Supabase/PostgreSQL errors into plain sentences for the user. */
export function friendlyError(err: unknown): string {
  const e = err as MaybeError
  const msg = e?.message ?? (typeof err === 'string' ? err : 'Something went wrong. Please try again.')
  if (e?.code === '23P01' || msg.includes('occupancies_no_tenant_overlap'))
    return 'This tenant already has a tenancy during those dates. Move them out first.'
  if (e?.code === '23505' && msg.includes('units_property_label_key'))
    return 'A unit with this label already exists in this property.'
  if (msg.includes('occupancies_move_out_after_move_in')) return 'Move-out date must be on or after the move-in date.'
  if (e?.code === '42501' || msg.includes('row-level security') || msg.includes('permission denied'))
    return 'You do not have permission to do that.'
  if (msg === 'Failed to fetch') return 'Cannot reach the server. Check your connection and try again.'
  if (msg.includes('Database error saving new user'))
    return 'Sign-up failed. If you used an invitation link, make sure the email matches the invitation and the link has not expired.'
  return msg
}

/** Supabase returns { data, error }; this throws so callers can use try/catch. */
export function unwrap<T>(res: { data: T | null; error: unknown }): T {
  if (res.error) throw res.error
  return res.data as T
}
