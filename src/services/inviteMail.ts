import { createClient } from '@supabase/supabase-js'
import { env } from '../lib/env'
import { appUrl } from '../lib/appUrl'

/**
 * Emails an invitation. Supabase Auth creates the account (linked by the one-time token in `metadata`)
 * and sends its confirmation email through the app's email sender (the owner's SMTP account). The person
 * opens it, lands on the app signed in and chooses a password. A separate client is used so the
 * landlord stays signed in. Returns false when Supabase did not need to send an email (confirmations off).
 */
export async function emailInvite(email: string, metadata: { invite_token: string } | { manager_token: string }): Promise<boolean> {
  const mailer = createClient(env.supabaseUrl!, env.supabaseAnonKey!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: 'implicit', storageKey: 'rentmate-invite-mailer' },
  })
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  const throwaway = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('') + 'Aa1!' // replaced by the invited person
  const { data, error } = await mailer.auth.signUp({
    email: email.trim().toLowerCase(),
    password: throwaway,
    options: { data: metadata, emailRedirectTo: appUrl('/welcome') },
  })
  if (error) throw error
  // Supabase answers without sending anything when the address already has an account.
  if (data.user && data.user.identities?.length === 0)
    throw new Error('This email already has a RentMate account')
  return !data.session
}
