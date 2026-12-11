import type { UserRole } from './types'

export function homeFor(role: UserRole | undefined) {
  return role === 'tenant' ? '/portal' : '/app'
}
