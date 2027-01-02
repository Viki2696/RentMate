import { supabase } from '../lib/supabase'
import { env } from '../lib/env'
import { unwrap } from '../lib/errors'

export type AlertKind = 'payment_proof' | 'request' | 'document' | 'receipt' | 'contact' | 'sign_in'
export interface LandlordAlert { id: string; tenant_id: string; kind: AlertKind; title: string; body: string; link: string; created_at: string }

export async function listAlerts(limit = 100): Promise<LandlordAlert[]> {
  return unwrap(await supabase.from('landlord_alerts').select('id, tenant_id, kind, title, body, link, created_at')
    .order('created_at', { ascending: false }).limit(limit)) as LandlordAlert[]
}

export async function countUnseenAlerts(): Promise<number> {
  return unwrap(await supabase.rpc('count_unseen_alerts')) as number
}

/** Returns when the alerts were last looked at before now. */
export async function markAlertsSeen(): Promise<string | null> {
  return unwrap(await supabase.rpc('mark_alerts_seen')) as string | null
}

// ------------------------------------------------------------------ alerts on this phone
export type PhoneAlertState = 'on' | 'off' | 'blocked' | 'unsupported' | 'needs_install'

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!supported()) return null
  const reg = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
  return (await reg?.pushManager.getSubscription()) ?? null
}

export async function phoneAlertState(): Promise<PhoneAlertState> {
  if (!supported()) return /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'needs_install' : 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  const sub = await currentSubscription()
  if (!sub || Notification.permission !== 'granted') return 'off'
  await saveSubscription(sub) // this phone may have been used by someone else since
  return 'on'
}

async function saveSubscription(sub: PushSubscription) {
  const j = sub.toJSON()
  unwrap(await supabase.rpc('save_push_subscription', { p_endpoint: sub.endpoint, p_p256dh: j.keys?.p256dh, p_auth: j.keys?.auth }))
}

/** Call straight from a tap: browsers only show the permission question then. */
export async function turnOnPhoneAlerts() {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Alerts were not allowed on this phone.')
  const res = await fetch(`${env.supabaseUrl}/functions/v1/phone-alerts`, { headers: { Authorization: `Bearer ${env.supabaseAnonKey}`, apikey: env.supabaseAnonKey! } }).catch(() => null)
  if (!res?.ok) throw new Error('Phone alerts are not set up for RentMate yet. Alerts still show here in the app.')
  const { publicKey } = (await res.json()) as { publicKey: string }
  const reg = await navigator.serviceWorker.ready
  await saveSubscription(await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }))
}

export async function turnOffPhoneAlerts() {
  const sub = await currentSubscription()
  if (!sub) return
  await supabase.rpc('remove_push_subscription', { p_endpoint: sub.endpoint })
  await sub.unsubscribe()
}
