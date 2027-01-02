import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { isConfigured } from '../lib/env'
import type { Profile } from '../lib/types'
import { turnOffPhoneAlerts } from '../services/alerts'

interface AuthState {
  session: Session | null
  profile: Profile | null
  loading: boolean
  profileError: string | null
  refreshProfile: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(isConfigured)
  const [profileError, setProfileError] = useState<string | null>(null)

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null)
      return
    }
    // Role comes from the database (set by the signup trigger), never from client metadata.
    const { data, error } = await supabase.from('profiles').select('*').eq('id', s.user.id).maybeSingle()
    let p = data as Profile | null
    if (s.user.is_anonymous) {
      // A phone let in by mobile number and PIN. Before the PIN is accepted it has no profile, which is not an error.
      if (p) {
        const t = await supabase.rpc('my_pin_tenant_id')
        p = { ...p, pin_access: t.error || t.data ? 'active' : 'ended' }
      }
      setProfileError(error ? error.message : null)
      setProfile(p)
      return
    }
    if (p?.role === 'tenant') {
      // A tenant's landlord approves their login; until then the database shows them nothing.
      const t = await supabase.from('tenants').select('login_status').eq('auth_user_id', s.user.id).maybeSingle()
      p = { ...p, tenant_login_status: t.error ? undefined : ((t.data?.login_status as Profile['tenant_login_status']) ?? null) }
    }
    if (p?.role === 'manager') {
      const m = await supabase.rpc('my_manager_access')
      const row = (m.data as NonNullable<Profile['manager']>[] | null)?.[0]
      p = { ...p, manager: row ?? { owner_name: '', active: false, can_delete_tenants: false } }
    }
    setProfileError(error ? error.message : data ? null : 'Your account profile was not found.')
    setProfile(p)
  }, [])

  useEffect(() => {
    if (!isConfigured) return
    let active = true
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return
      setSession(data.session)
      await loadProfile(data.session)
      if (active) setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s)
      // Defer DB calls out of the auth callback, as recommended by supabase-js.
      setTimeout(() => void loadProfile(s), 0)
    })
    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [loadProfile])

  const value: AuthState = {
    session,
    profile,
    loading,
    profileError,
    // Reads the session afresh: the caller may have signed in a moment ago.
    refreshProfile: async () => loadProfile((await supabase.auth.getSession()).data.session),
    signOut: async () => {
      // A signed-out phone must not keep getting the landlord's alerts.
      if (profile && profile.role !== 'tenant') await turnOffPhoneAlerts().catch(() => undefined)
      await supabase.auth.signOut()
      setProfile(null)
    },
  }
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
