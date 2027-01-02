// RentMate "phone-alerts": sends alerts to landlords' phones, also when the app is closed (web push).
//   GET   returns the public key a phone needs to switch alerts on. The first call creates the keys.
//   POST  sends the alerts that are waiting. The database calls this after each new alert.
// Neither takes any input, so a stranger calling it can't read, change or send anything of their own.
// One file without imports, so it can also be pasted into the Supabase dashboard as it is.

type Bytes = Uint8Array<ArrayBuffer>
const utf8 = (s: string) => new TextEncoder().encode(s) as Bytes
const join = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
export const toB64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const fromB64url = (s: string): Bytes => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8))
}

/** Encrypts a message so that only the subscribed phone can read it (RFC 8291). `fixed` is for tests. */
export async function encrypt(message: string, p256dh: string, auth: string, fixed?: { keys: CryptoKeyPair; salt: Bytes }): Promise<Bytes> {
  const ecdh = { name: 'ECDH', namedCurve: 'P-256' }
  const keys = fixed?.keys ?? (await crypto.subtle.generateKey(ecdh, true, ['deriveBits'])) as CryptoKeyPair
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const phoneRaw = fromB64url(p256dh)
  const ownRaw = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
  const phoneKey = await crypto.subtle.importKey('raw', phoneRaw, ecdh, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: phoneKey }, keys.privateKey, 256))
  const ikm = await hkdf(fromB64url(auth), shared, join(utf8('WebPush: info\0'), phoneRaw, ownRaw), 32)
  const contentKey = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12)
  const aes = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt'])
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, join(utf8(message), new Uint8Array([2]))))
  return join(salt, new Uint8Array([0, 0, 16, 0, ownRaw.length]), ownRaw, sealed)
}

/** Proves to the push service that the message comes from this app (VAPID, RFC 8292). */
export async function vapidHeader(endpoint: string, publicKey: string, privateJwk: string, subject: string): Promise<string> {
  const part = (o: unknown) => toB64url(utf8(JSON.stringify(o)))
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`
  const key = await crypto.subtle.importKey('jwk', JSON.parse(privateJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned)))
  return `vapid t=${unsigned}.${toB64url(signature)}, k=${publicKey}`
}

declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Promise<Response>): void }

async function rpc(name: string, args: object = {}) {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const res = await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args),
  })
  if (!res.ok) throw new Error(`${name}: ${res.status} ${await res.text()}`)
  return res.status === 204 ? null : res.json()
}

/** The app's own key pair: made once, then always read back from the database. */
async function setup(): Promise<{ public_key: string; private_key: string }> {
  const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const rows = await rpc('push_setup', {
    p_function_url: `${Deno.env.get('SUPABASE_URL')}/functions/v1/phone-alerts`,
    p_anon_key: Deno.env.get('SUPABASE_ANON_KEY'),
    p_public_key: toB64url(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))),
    p_private_key: JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey)),
  })
  return rows[0]
}

interface Waiting { subscription_id: string; endpoint: string; p256dh: string; auth: string; alert_id: string; title: string; body: string; link: string }

async function sendWaiting() {
  const batch = (await rpc('claim_push_batch')) as Waiting[]
  if (batch.length === 0) return 0
  const keys = await setup()
  const results = await Promise.allSettled(batch.map(async (w) => {
    const res = await fetch(w.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: await vapidHeader(w.endpoint, keys.public_key, keys.private_key, 'https://viki2696.github.io/RentMate/'),
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high',
      },
      body: await encrypt(JSON.stringify({ id: w.alert_id, title: w.title, body: w.body, link: w.link }), w.p256dh, w.auth),
    })
    // The phone switched alerts off or removed the app.
    if (res.status === 404 || res.status === 410) await rpc('drop_push_subscription', { p_id: w.subscription_id })
    else if (!res.ok) throw new Error(`push service answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
  }))
  for (const r of results) if (r.status === 'rejected') console.error(String(r.reason))
  return results.filter((r) => r.status === 'fulfilled').length
}

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' }

async function handle(req: Request): Promise<Response> {
  const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  try {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
    if (req.method === 'GET') return reply(200, { publicKey: (await setup()).public_key })
    if (req.method === 'POST') return reply(200, { sent: await sendWaiting() })
    return reply(405, { error: 'Not allowed' })
  } catch (e) {
    console.error(e)
    return reply(500, { error: 'Alerts are not available right now' })
  }
}

if (typeof Deno !== 'undefined') Deno.serve(handle)
