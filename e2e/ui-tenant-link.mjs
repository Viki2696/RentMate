// UI walkthrough for the 2 Jan 2027 update: landlord shares a private link, the tenant opens it with a PIN,
// does everything a tenant does, and the landlord gets an alert for each, in the app and as a push message.
//   node e2e/ui-tenant-link.mjs   (BASE_URL = `npm run build && npx vite preview`, + local Supabase with edge runtime)
// LOCAL ONLY: sets up data through the local database container.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import http from 'node:http'
import { execFileSync } from 'node:child_process'

const base = process.env.BASE_URL ?? 'http://localhost:4173'
const shots = process.env.SHOTS ?? '/tmp/shots'
const gateway = process.env.DOCKER_GATEWAY ?? '172.17.0.1'
const run = Date.now()
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] })
const errors = []
const step = (s) => console.log('STEP:', s)
const localSql = (sql) => execFileSync('docker', ['exec', 'supabase_db_rentmate', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atqc', sql], { encoding: 'utf8' }).trim()
const phone = { width: 390, height: 844 }
async function newPage(viewport = phone) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, timezoneId: 'Asia/Kolkata', permissions: ['notifications', 'clipboard-read', 'clipboard-write'] })
  const page = await ctx.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return page
}
const shot = async (page, name, fullPage = false) => {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `overflow on ${name}`)
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage })
}
const photo = { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(await (await newPage()).screenshot()) }

step('setup: an approved landlord, a room and a bill')
const email = `ravi-link-${run}@example.test`
const L = await newPage()
await L.goto(`${base}/signup`)
await L.getByLabel('Full name').fill('Ravi Kumar'); await L.getByLabel('Phone').fill('9876543210')
await L.getByLabel('Email').fill(email); await L.getByLabel('Password').fill('test-password-123')
await L.getByRole('button', { name: 'Create account' }).click()
await L.getByText(/Waiting for approval|Add your first property|Check your email/).first().waitFor()
localSql(`update public.profiles set access_status = 'approved' where id = (select id from auth.users where email = '${email}')`)
const uid = localSql(`select id from auth.users where email = '${email}'`)
localSql(`begin; select set_config('request.jwt.claim.sub', '${uid}', true); select set_config('request.jwt.claims', '{"sub":"${uid}"}', true);
  insert into public.properties (name, address) values ('Lake View', 'Anna Nagar, Chennai');
  insert into public.units (property_id, label, max_occupants) select id, 'Room 2', 1 from public.properties where owner_id = auth.uid();
  insert into public.tenants (full_name, phone) values ('Priya Nair', '9000000071');
  insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
    select (select id from public.units where owner_id = auth.uid()), id, date '2026-11-01', 8500, 5, 17000 from public.tenants where owner_id = auth.uid();
  select public.generate_rent_charges(date '2026-11-01');
  select public.record_payment((select id from public.tenants where owner_id = auth.uid()), date '2026-12-03', 8500, 'upi', 'UPI123', '');
  select public.generate_rent_charges(date '2026-12-01'); commit;`)
const tenant = localSql(`select id from public.tenants where owner_id = '${uid}'`)

step('landlord shares the link')
await L.goto(`${base}/app/tenants/${tenant}`)
await L.getByText('Not shared yet').waitFor()
await shot(L, 'link-01-landlord-tenant-page')
await L.getByRole('button', { name: 'Share link' }).click()
await L.getByLabel('Private link').waitFor()
await shot(L, 'link-02-landlord-share')
const link = await L.getByLabel('Private link').inputValue()
assert.match(link, /\/t#[0-9a-f]{64}$/)
assert.match(await L.getByRole('link', { name: /Send on WhatsApp/ }).getAttribute('href'), /^https:\/\/wa\.me\/919000000071\?text=.*%2Ft%23[0-9a-f]{64}/)

step('the phone that gets push messages: a stand-in push service that decrypts what arrives')
const b64 = (b) => Buffer.from(b).toString('base64url')
const phoneKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
const phonePub = Buffer.from(await crypto.subtle.exportKey('raw', phoneKeys.publicKey)); const phoneAuth = crypto.getRandomValues(new Uint8Array(16))
const hkdf = async (salt, ikm, info, n) => Buffer.from(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8))
const pushed = []
const pushService = http.createServer(async (req, res) => {
  const body = Buffer.concat(await req.toArray())
  const salt = body.subarray(0, 16); const from = body.subarray(21, 21 + body[20]); const sealed = body.subarray(21 + body[20])
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', from, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, phoneKeys.privateKey, 256)
  const ikm = await hkdf(phoneAuth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), phonePub, from]), 32)
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt'])
  const plain = Buffer.from(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12) }, key, sealed))
  pushed.push({ auth: req.headers.authorization, ...JSON.parse(plain.subarray(0, -1)) })
  res.writeHead(201).end()
}).listen(0, '0.0.0.0')
await new Promise((r) => pushService.once('listening', r))
const api = process.env.API_URL ?? 'http://127.0.0.1:54321'
const { publicKey } = await (await fetch(`${api}/functions/v1/phone-alerts`, { headers: { Authorization: `Bearer ${process.env.ANON_KEY}` } })).json()
assert.equal((await (await fetch(`${api}/functions/v1/phone-alerts`, { headers: { Authorization: `Bearer ${process.env.ANON_KEY}` } })).json()).publicKey, publicKey, 'the key stays the same')
localSql(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ('${uid}', 'http://${gateway}:${pushService.address().port}/phone', '${b64(phonePub)}', '${b64(phoneAuth)}')`)

step('tenant opens the link and chooses a PIN')
const T = await newPage()
await T.goto(link)
await T.getByText('Hi Priya').waitFor()
await shot(T, 'link-03-tenant-choose-pin')
const pins = async (a, b) => { await T.getByLabel('Choose a PIN').fill(a); await T.getByLabel('Type it again').fill(b); await T.getByRole('button', { name: 'Open my rent page' }).click() }
await pins('2580', '2581'); await T.getByText('not the same').waitFor()
await pins('1234', '1234'); await T.getByText('too easy to guess').waitFor()
await pins('2580', '2580')
await T.getByText('You owe now').waitFor()
assert.ok(!T.url().includes('#'), 'the secret leaves the address bar')
await shot(T, 'link-04-tenant-bills')
await T.reload(); await T.getByText('You owe now').waitFor()
await T.goto('about:blank'); await T.goto(link); await T.getByText('You owe now').waitFor() // remembered: no PIN

step('tenant sends a payment screenshot')
await T.goto(`${base}/portal`); await T.getByText('Lake View · Room 2').waitFor()
await shot(T, 'link-05-tenant-rental')
await T.goto(`${base}/portal/bills`)
await T.getByRole('button', { name: "I've paid, send proof" }).click()
await T.locator('input[type=file]').setInputFiles(photo)
await shot(T, 'link-06-tenant-send-screenshot')
await T.getByRole('button', { name: 'Send proof' }).last().click()
await T.getByText('Proof sent.').waitFor()

step('tenant raises a request, adds an ID document, downloads a receipt')
await T.goto(`${base}/portal/maintenance`)
await T.getByRole('button', { name: 'Raise request' }).first().click()
await T.locator("#t-title").fill('Bathroom tap is leaking')
await T.getByRole('dialog').getByRole('button', { name: /Send|Raise|Submit/ }).click()
await T.getByRole('heading', { name: 'Bathroom tap is leaking' }).waitFor()
await T.goto(`${base}/portal/profile`)
await T.getByText('Private link and PIN').waitFor()
await T.getByRole('button', { name: 'Add Aadhaar' }).click()
await T.getByLabel('Aadhaar number').fill('9012'); await T.getByLabel('Name as on the card').fill('Priya Nair')
await T.getByLabel('Photo of the front').setInputFiles(photo)
await T.getByRole('button', { name: 'Save' }).last().click()
await T.getByText('Waiting for check').waitFor()
assert.equal(await T.getByText('9012').count(), 0, 'ID number is not shown on the link')
await T.getByText('ID documents', { exact: true }).scrollIntoViewIfNeeded()
await shot(T, 'link-07-tenant-document-added')
await T.evaluate(() => { window.print = () => {} })
await T.goto(`${base}/portal/payments`)
await T.getByRole('link', { name: /^R/ }).first().click()
await T.evaluate(() => { window.print = () => {} })
await T.getByRole('button', { name: 'Download receipt' }).waitFor()
await shot(T, 'link-08-tenant-receipt')
await T.getByRole('button', { name: 'Download receipt' }).click()

step('landlord sees an alert for each')
const want = ['Priya Nair opened their link and chose a PIN', 'Priya Nair sent a payment screenshot', 'Priya Nair raised a request', 'Priya Nair uploaded an ID document', 'Priya Nair downloaded a receipt']
for (let i = 0; i < 20 && pushed.length < want.length; i++) await new Promise((r) => setTimeout(r, 500))
assert.deepEqual(pushed.map((p) => p.title).sort(), [...want].sort(), 'one push message each')
assert.ok(pushed.every((p) => p.auth.endsWith(`k=${publicKey}`)))
await L.goto(`${base}/app`)
await L.getByLabel('Alerts, 5 new').waitFor()
await shot(L, 'link-09-landlord-bell')
await L.getByLabel('Alerts, 5 new').click()
for (const t of want) await L.getByText(t).waitFor()
await shot(L, 'link-10-landlord-alerts')
await L.getByText('sent a payment screenshot').click()
await L.getByText('Priya Nair').first().waitFor()

step('the phone shows a push message while the app is closed')
const cdp = await L.context().newCDPSession(L)
let registrationId
cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { registrationId = e.registrations.find((r) => r.scopeURL.startsWith(base))?.registrationId ?? registrationId })
await cdp.send('ServiceWorker.enable')
await L.waitForTimeout(500)
await cdp.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId, data: JSON.stringify(pushed.find((p) => p.title.includes('screenshot'))) })
await L.waitForTimeout(500)
const shown = await L.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body]))
assert.deepEqual(shown, [['Priya Nair sent a payment screenshot', '₹8,500 paid on ' + pushed.find((p) => p.title.includes('screenshot')).body.split('paid on ')[1]]])

step('someone else with the link: wrong PINs lock it')
const X = await newPage()
await X.goto(link)
for (let i = 4; i >= 1; i--) {
  await X.getByLabel('PIN', { exact: true }).fill('0009'); await X.getByRole('button', { name: 'Open my rent page' }).click()
  await X.getByText(`${i} ${i === 1 ? 'try' : 'tries'} left`).waitFor()
  if (i === 4) await shot(X, 'link-11-wrong-pin')
}
await X.getByLabel('PIN', { exact: true }).fill('0009'); await X.getByRole('button', { name: 'Open my rent page' }).click()
await X.getByText('Link locked').waitFor()
await shot(X, 'link-12-locked')
await X.goto(`${base}/portal`); await X.getByRole('button', { name: 'Sign in' }).waitFor()

step('landlord resets the PIN; the old link and phone stop, the new link works')
await L.goto(`${base}/app/tenants/${tenant}`)
await L.getByText('Locked: wrong PIN 5 times').waitFor()
await L.getByText('Private link', { exact: true }).scrollIntoViewIfNeeded()
await shot(L, 'link-13-landlord-locked')
await L.getByRole('button', { name: 'Reset PIN' }).click()
await L.getByRole('dialog').getByRole('button', { name: 'Reset PIN' }).click()
const link2 = await L.getByLabel('Private link').inputValue()
await T.goto(`${base}/portal`); await T.getByText('This link is not active').waitFor()
await T.goto('about:blank'); await T.goto(link); await T.getByText('This link is not active').waitFor()
await T.goto('about:blank'); await T.goto(link2); await pins('9137', '9137'); await T.getByText('You owe now').waitFor()

step('reminder carries a link; landlord opening a tenant link is not signed out')
await L.goto(`${base}/app/payments?tab=reminders`)
await L.getByText('+ their private link').waitFor()
await shot(L, 'link-14-reminder')
await L.getByRole('button', { name: 'Copy message' }).click()
await L.getByRole('button', { name: 'Copied' }).waitFor()
const copied = await L.evaluate(() => navigator.clipboard.readText())
const link3 = copied.match(/http\S+\/t#[0-9a-f]{64}$/)[0]
await T.goto('about:blank'); await T.goto(link3); await T.getByText('You owe now').waitFor()
await L.goto(link3); await L.getByText('You are signed in').waitFor()

step('cancel ends it')
await L.goto(`${base}/app/tenants/${tenant}`)
await L.getByText('In use').waitFor()
await L.getByRole('button', { name: 'Cancel link' }).click()
await L.getByRole('dialog').getByRole('button', { name: 'Cancel link' }).click()
await L.getByText('Not shared yet').waitFor()
await T.goto(`${base}/portal`); await T.getByText('This link is not active').waitFor()

pushService.close()
await browser.close()
assert.deepEqual(errors, [], 'no console errors')
console.log('ALL GOOD')
