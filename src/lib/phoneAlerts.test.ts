// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { encrypt, fromB64url, toB64url, vapidHeader } from '../../supabase/functions/phone-alerts/index'

describe('phone alert messages', () => {
  it('encrypts exactly as the web push standard example (RFC 8291, section 5)', async () => {
    const pub = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
    const raw = fromB64url(pub)
    const jwk = { kty: 'EC', crv: 'P-256', x: toB64url(raw.slice(1, 33)), y: toB64url(raw.slice(33)) }
    const alg = { name: 'ECDH', namedCurve: 'P-256' }
    const keys = {
      publicKey: await crypto.subtle.importKey('jwk', jwk, alg, true, []),
      privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, alg, true, ['deriveBits']),
    }
    const out = await encrypt('When I grow up, I want to be a watermelon',
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
      { keys, salt: fromB64url('DGv6ra1nlYgDCS1FRnbzlw') })
    expect(toB64url(out)).toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
  })

  it('signs the request for the right push service', async () => {
    const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const header = await vapidHeader('https://fcm.googleapis.com/fcm/send/abc', 'PUB', JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey)), 'https://example.test/')
    const [, h, p, s] = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=PUB$/)!
    expect(JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))).aud).toBe('https://fcm.googleapis.com')
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, keys.publicKey, fromB64url(s), new TextEncoder().encode(`${h}.${p}`))).toBe(true)
  })
})
