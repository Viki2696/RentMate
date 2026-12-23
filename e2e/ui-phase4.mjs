// Phase 4 UI walkthrough: tenant raises a request with photos on a phone, landlord
// triages, assigns, records the repair cost and resolves; tenant follows progress.
//   node e2e/ui-phase4.mjs   (dev server on :5173 + local Supabase with Storage)
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'

// Rent belongs to the unit (23 Dec 2026): the form asks for it only for a unit's first tenant.
async function fillRent(page, value) {
  const field = page.getByLabel('Monthly rent for the whole unit (₹)')
  if (await field.count()) await field.fill(value)
}

const base = process.env.BASE_URL ?? 'http://localhost:5173'
const shots = process.env.SHOTS ?? '/tmp/shots'
const run = Date.now()
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const errors = []
const step = (s) => console.log('STEP:', s)
async function newPage(viewport) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'Asia/Kolkata' })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return page
}
const noOverflow = async (page, label) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `overflow on ${label}`)
const photosLoaded = (page) => page.evaluate(() => [...document.querySelectorAll('img[alt^="Photo"]')].filter((i) => i.complete && i.naturalWidth > 0).length)

// A small solid-colour PNG, made here so the test needs no files.
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const photo1 = { name: 'tap.png', mimeType: 'image/png', buffer: png(400, 300, [30, 120, 200]) }
const photo2 = { name: 'floor.png', mimeType: 'image/png', buffer: png(300, 400, [200, 90, 40]) }

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const L = await newPage({ width: 1280, height: 900 })
step('setup: landlord, unit, tenant, invite')
await L.goto(`${base}/signup`)
await L.getByLabel('Full name').fill('Ravi Kumar')
await L.getByLabel('Phone').fill('9876543210')
await L.getByLabel('Email').fill(`ravi4-${run}@example.test`)
await L.getByLabel('Password').fill('test-password-123')
await L.getByRole('button', { name: 'Create account' }).click()
await L.getByText('Add your first property').waitFor()
await L.goto(`${base}/app/properties?new=1`)
await L.getByLabel('Property name').fill('Green Villa')
await L.getByRole('button', { name: 'Add property' }).last().click()
await L.getByRole('heading', { name: 'Green Villa' }).waitFor()
await L.getByRole('button', { name: 'Add unit' }).first().click()
await L.getByLabel('Unit / room label').fill('Room 1')
await L.getByRole('dialog').getByRole('button', { name: 'Add unit' }).click()
await L.getByRole('link', { name: /Room 1/ }).waitFor()
await L.goto(`${base}/app/tenants?new=1`)
await L.getByLabel('Full name').fill('Asha Menon')
await L.getByLabel('Phone').first().fill('9000000011')
await L.getByRole('button', { name: 'Add tenant' }).last().click()
await L.getByRole('heading', { name: 'Asha Menon' }).waitFor()
await L.getByRole('button', { name: 'Assign unit' }).click()
await L.getByLabel('Unit', { exact: true }).selectOption({ index: 1 })
await L.getByLabel('Move-in date').fill(today.slice(0, 8) + '01')
await fillRent(L, '4000')
await L.getByRole('dialog').getByRole('button', { name: 'Assign tenant' }).click()
await L.getByText('Current tenancy').waitFor()
await L.getByRole('button', { name: 'Invite to portal' }).click()
await L.getByLabel("Tenant's email").fill(`asha4-${run}@example.test`)
await L.getByRole('button', { name: 'Get a link instead' }).click()
const link = await L.getByLabel('Invitation link').inputValue()
await L.keyboard.press('Escape')

const T = await newPage({ width: 390, height: 844 })
await T.goto(link)
await T.getByLabel('Password', { exact: true }).fill('tenant-password-1')
await T.getByLabel('Confirm password').fill('tenant-password-1')
await T.getByRole('button', { name: 'Activate account' }).click()
await T.getByRole('heading', { name: /Green Villa · Room 1/ }).waitFor()

step('tenant raises a request with two photos on a phone')
await T.goto(`${base}/portal/maintenance`)
await T.getByText('No requests yet').waitFor()
await T.getByRole('button', { name: 'Raise request' }).first().click()
await T.getByLabel('What kind of problem?').selectOption('plumbing')
await T.getByLabel('Short title').fill('Kitchen tap leaking')
await T.getByLabel('Details (optional)').fill('Drips all night, floor gets wet.')
await T.getByLabel('Add photos').setInputFiles([photo1, photo2])
await T.getByRole('img', { name: 'Photo 2' }).waitFor()
await noOverflow(T, 'raise request')
await T.screenshot({ path: `${shots}/p4-01-tenant-raise-mobile.png`, fullPage: true })
await T.getByRole('button', { name: 'Send request' }).click()
await T.getByRole('heading', { name: 'Kitchen tap leaking' }).waitFor()
await T.getByText('You raised the request').waitFor()
await T.waitForFunction(() => [...document.querySelectorAll('img[alt^="Photo"]')].filter((i) => i.complete && i.naturalWidth > 0).length === 2)
await T.getByLabel('Reply').fill('Please come after 6 pm.')
await T.getByRole('button', { name: 'Send reply' }).click()
await T.getByText('Please come after 6 pm.').waitFor()
const ticketUrl = T.url()

step('landlord sees it on the overview and opens the photos')
await L.goto(`${base}/app`)
await L.getByText('1 open maintenance request').click()
await L.getByRole('link', { name: /Kitchen tap leaking/ }).click()
await L.getByText('Please come after 6 pm.').waitFor()
await L.waitForFunction(() => [...document.querySelectorAll('img[alt^="Photo"]')].filter((i) => i.complete && i.naturalWidth > 0).length === 2)

step('landlord triages, assigns and records the cost')
await L.getByLabel('Status').selectOption('in_progress')
await L.getByLabel('Priority').selectOption('high')
await L.getByLabel('Assigned to').fill('Raju (plumber) 98400 00000')
await L.getByRole('button', { name: 'Save changes' }).click()
await L.getByText('Assigned to Raju (plumber) 98400 00000').waitFor()
await L.getByRole('button', { name: 'Add expense' }).click()
await L.getByLabel('Amount paid (₹)').fill('1200')
await L.getByLabel('What for').fill('New tap and washer')
await L.getByRole('button', { name: 'Save expense' }).click()
await L.getByText('Total: ₹1,200.00').waitFor()

step('resolving needs a note')
await L.getByLabel('Status').selectOption('resolved')
await L.getByRole('button', { name: 'Save changes' }).click()
await L.getByText('Add a resolution note saying what was done.').waitFor()
await L.getByLabel('Resolution note (required)').fill('Replaced the tap and washer. No more leak.')
await L.getByRole('button', { name: 'Save changes' }).click()
await L.getByText('You changed the status: In progress → Resolved').waitFor()
await L.screenshot({ path: `${shots}/p4-02-landlord-ticket.png`, fullPage: true })

step('queue and expenses tabs')
await L.goto(`${base}/app/maintenance?view=all`)
await L.getByRole('link', { name: /Kitchen tap leaking/ }).waitFor()
await L.screenshot({ path: `${shots}/p4-03-landlord-queue.png` })
await L.getByRole('tab', { name: 'Repair expenses' }).click()
await L.getByText('New tap and washer').waitFor()

step('tenant follows progress')
await T.goto(ticketUrl)
await T.getByText('What was done:').waitFor()
await T.getByText('Being handled by').waitFor()
assert.equal(await T.getByLabel('Reply').count(), 0, 'no replies after resolution')
assert.equal(await T.getByText('New tap and washer').count(), 0, 'tenant never sees expenses')
await noOverflow(T, 'tenant ticket')
await T.screenshot({ path: `${shots}/p4-04-tenant-ticket-mobile.png`, fullPage: true })

step('tenant raises and cancels a second request')
await T.goto(`${base}/portal/maintenance`)
await T.getByRole('button', { name: 'Raise request' }).first().click()
await T.getByLabel('Short title').fill('Fan noisy')
await T.getByRole('button', { name: 'Send request' }).click()
await T.getByRole('button', { name: 'Cancel request' }).click()
await T.getByLabel('Reason').fill('Fixed itself')
await T.getByRole('dialog').getByRole('button', { name: 'Cancel request' }).click()
await T.getByText('Cancelled', { exact: true }).first().waitFor()

step('mobile landlord queue fits')
const M = await newPage({ width: 390, height: 844 })
await M.goto(`${base}/login`)
await M.getByLabel('Email').fill(`ravi4-${run}@example.test`)
await M.getByLabel('Password').fill('test-password-123')
await M.getByRole('button', { name: 'Sign in' }).click()
await M.getByText('Collected this month').waitFor()
await M.goto(`${base}/app/maintenance?view=all`)
await M.getByRole('link', { name: /Kitchen tap leaking/ }).waitFor()
await noOverflow(M, 'landlord queue mobile')

await browser.close()
const real = errors.filter((e) => !/Failed to load resource/.test(e))
if (real.length) console.log('Console errors:', real)
console.log('\nPhase 4 UI walkthrough passed' + (real.length ? ' WITH console errors' : ' with no console errors'))
