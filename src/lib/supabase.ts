import { createClient } from '@supabase/supabase-js'
import { env, isConfigured } from './env'

// When env vars are missing the app shows a setup screen instead of calling Supabase.
export const supabase = createClient(
  isConfigured ? env.supabaseUrl! : 'http://localhost:54321',
  isConfigured ? env.supabaseAnonKey! : 'not-configured',
  { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } },
)
