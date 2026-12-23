// UI walkthrough for the 14 Dec update: the app owner approves a new landlord, the landlord
// approves a tenant's login, rent is billed after the month, an extra-guests charge is added,
// the tenant sends a payment screenshot from a phone, and the landlord verifies or rejects it.
//   node e2e/ui-approvals.mjs   (dev server on :5173 + local Supabase with Storage)
// LOCAL ONLY: it makes a fresh account the app owner through the local database container.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'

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
const localSql = (sql) => execFileSync('docker', ['exec', 'supabase_db_rentmate', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', sql], { encoding: 'utf8' })
async function newPage(viewport) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'Asia/Kolkata' })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return page
}
const noOverflow = async (page, label) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `overflow on ${label}`)
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const shot1 = { name: 'gpay.png', mimeType: 'image/png', buffer: png(360, 780, [40, 140, 90]) }
const shot2 = { name: 'cash.png', mimeType: 'image/png', buffer: png(360, 780, [200, 120, 40]) }
async function signUp(page, name, email) {
  await page.goto(`${base}/signup`)
  await page.getByLabel('Full name').fill(name)
  await page.getByLabel('Phone').fill('9876543210')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('test-password-123')
  await page.getByRole('button', { name: 'Create account' }).click()
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const [y, m] = today.split('-').map(Number)
const lastMonth = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`
const monthName = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleString('en-IN', { month: 'short', year: 'numeric' })

step('owner account (made owner through the local database only)')
const O = await newPage({ width: 1280, height: 900 })
const ownerEmail = `owner-${run}@example.test`
await signUp(O, 'Viki Owner', ownerEmail)
await O.getByText('Waiting for approval').waitFor()
localSql(`update public.profiles set is_app_owner = false where is_app_owner;
          update public.profiles set is_app_owner = true, access_status = 'approved'
           where id = (select id from auth.users where email = '${ownerEmail}');`)
await O.getByRole('button', { name: 'Check again' }).click()
await O.getByText('Add your first property').waitFor({ timeout: 8000 }).catch(async (e) => { console.log('BODY:', (await O.locator('body').innerText()).slice(0, 600)); console.log(errors); throw e })

step('a new landlord signs up and waits')
const L = await newPage({ width: 390, height: 844 })
const landlordEmail = `ravi-ap-${run}@example.test`
await signUp(L, 'Ravi Kumar', landlordEmail)
await L.getByText('Waiting for approval').waitFor()
await L.getByText(/RentMate owner needs to approve/).waitFor()
await noOverflow(L, 'landlord waiting')
await L.screenshot({ path: `${shots}/ap-01-landlord-waiting-mobile.png` })
await L.goto(`${base}/app/properties`)
await L.getByText('Waiting for approval').waitFor()

step('owner approves the landlord')
await O.reload()
await O.getByText(/new landlord accounts? to approve/).click()
await O.getByRole('heading', { name: 'Landlord accounts' }).waitFor()
const row = O.getByRole('listitem').filter({ hasText: landlordEmail })
await row.getByText('Waiting').waitFor()
await O.screenshot({ path: `${shots}/ap-02-owner-approves.png` })
await row.getByRole('button', { name: 'Approve' }).click()
await row.getByText('Approved').waitFor()
await O.goto(`${base}/app/settings`)
await O.getByText('You are the RentMate owner').waitFor()

step('landlord gets in and sets up a tenant who moved in last month')
await L.getByRole('button', { name: 'Check again' }).click()
await L.getByRole('heading', { name: 'Properties' }).waitFor()
await L.setViewportSize({ width: 1280, height: 900 })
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
await L.getByLabel('Move-in date').fill(`${lastMonth}-01`)
await fillRent(L, '4000')
await L.getByRole('dialog').getByRole('button', { name: 'Assign tenant' }).click()
await L.getByText('Current tenancy').waitFor()
await L.getByRole('button', { name: 'Invite to portal' }).click()
const tenantEmail = `asha-ap-${run}@example.test`
await L.getByLabel("Tenant's email").fill(tenantEmail)
await L.getByRole('button', { name: 'Create invite link' }).click()
const link = await L.getByLabel('Invitation link').inputValue()
await L.keyboard.press('Escape')

step('tenant activates with the invite and waits for the landlord')
const T = await newPage({ width: 390, height: 844 })
await T.goto(link)
await T.getByLabel('Password', { exact: true }).fill('tenant-password-1')
await T.getByLabel('Confirm password').fill('tenant-password-1')
await T.getByRole('button', { name: 'Activate account' }).click()
await T.getByText('Waiting for approval').waitFor()
await T.getByText(/Your landlord needs to approve/).waitFor()
await T.screenshot({ path: `${shots}/ap-03-tenant-waiting-mobile.png` })

step('landlord approves the tenant login')
await L.goto(`${base}/app`)
await L.getByText('1 tenant login waiting for approval').click()
await L.getByRole('heading', { name: 'Waiting for your approval' }).waitFor()
await L.screenshot({ path: `${shots}/ap-04-approve-tenant.png` })
await L.getByRole('listitem').filter({ hasText: 'Asha Menon' }).getByRole('button', { name: 'Approve' }).click()
await L.getByRole('heading', { name: 'Waiting for your approval' }).waitFor({ state: 'detached' })

step('rent is billed after the month; extra guests added')
await L.goto(`${base}/app/payments?tab=bills&month=${today.slice(0, 8)}01`)
await L.getByText(/is created automatically on 1/).waitFor()
await L.getByRole('button', { name: /^Create .* rent now$/ }).waitFor() // early billing stays possible, clearly marked
await L.goto(`${base}/app/payments?tab=bills&month=${lastMonth}-01`)
await L.getByRole('button', { name: `Create ${monthName(lastMonth)} rent` }).click()
await L.getByText(/Created 1 rent bill/).waitFor()
await L.getByRole('button', { name: 'Add charge' }).click()
await L.getByRole('dialog').getByLabel('Tenancy').selectOption({ index: 1 }).catch(async () => {
  await L.getByRole('dialog').locator('select').first().selectOption({ index: 1 })
})
await L.getByRole('dialog').getByLabel('Month').fill(lastMonth).catch(() => {})
await L.getByRole('dialog').getByLabel('Amount (₹)').fill('500')
await L.getByRole('dialog').getByLabel('Description').fill('Extra guests (2 nights)')
await L.getByRole('dialog').getByRole('button', { name: /Add charge|Save/ }).click()
await L.getByRole('dialog').waitFor({ state: 'detached' })
const due5 = `5 ${new Date(`${today.slice(0, 7)}-01T00:00:00`).toLocaleString('en-IN', { month: 'short' })}`

step('tenant pays and sends a screenshot from the phone')
await T.getByRole('button', { name: 'Check again' }).click()
await T.getByRole('heading', { name: /Green Villa · Room 1/ }).waitFor()
await T.goto(`${base}/portal/bills`)
await T.getByText(`Rent ${monthName(lastMonth)}`).first().waitFor()
await T.getByText('Extra guests (2 nights)').waitFor()
await T.getByRole('button', { name: "I've paid, send proof" }).click()
const dlg = T.getByRole('dialog')
await dlg.getByLabel('Which bill did you pay?').selectOption({ label: new RegExp(`Rent ${monthName(lastMonth)}`) }).catch(async () => {
  const opts = await dlg.getByLabel('Which bill did you pay?').locator('option').allTextContents()
  await dlg.getByLabel('Which bill did you pay?').selectOption({ label: opts.find((o) => o.startsWith('Rent')) })
})
assert.equal(await dlg.getByLabel('Amount paid (₹)').inputValue(), '4000')
await dlg.getByLabel('UPI / transaction ID').fill('GPAY-889911')
await dlg.getByLabel('Screenshot of the payment').setInputFiles(shot1)
await noOverflow(T, 'send proof')
await T.screenshot({ path: `${shots}/ap-05-tenant-send-proof-mobile.png` })
await dlg.getByRole('button', { name: 'Send proof' }).click()
await T.getByText('Proof sent.').waitFor({ timeout: 10000 }).catch(async (e) => { console.log('BODY:', (await T.getByRole('dialog').innerText().catch(() => 'no dialog')).slice(0, 900)); console.log(errors); throw e })
await T.getByRole('button', { name: "I've paid, send proof" }).click()
const opts2 = await dlg.getByLabel('Which bill did you pay?').locator('option').allTextContents()
await dlg.getByLabel('Which bill did you pay?').selectOption({ label: opts2.find((o) => o.startsWith('Extra guests')) })
await dlg.getByLabel('Paid by').selectOption('cash')
await dlg.getByLabel('Screenshot of the payment').setInputFiles(shot2)
await dlg.getByRole('button', { name: 'Send proof' }).click()
await T.getByText('Proof sent.').waitFor()
await T.goto(`${base}/portal/payments`)
await T.getByText('Waiting for check').nth(1).waitFor()
assert.equal(await T.getByText('Waiting for check').count(), 2)

step('landlord verifies one and rejects the other')
await L.goto(`${base}/app`)
await L.getByText('2 payment proofs to check').click()
await L.getByRole('img', { name: /Payment screenshot from Asha Menon/ }).first().waitFor()
await L.waitForFunction(() => [...document.querySelectorAll('img[alt^="Payment screenshot"]')].filter((i) => i.complete && i.naturalWidth > 0).length === 2)
await L.screenshot({ path: `${shots}/ap-06-landlord-proofs.png` })
const card = (text) => L.locator('div').filter({ hasText: text }).filter({ has: L.getByRole('button', { name: 'Reject' }) }).last()
await card('GPAY-889911').getByRole('button', { name: 'Verify, money received' }).click()
await L.getByText('GPAY-889911').waitFor({ state: 'detached' })
await card('Cash on').getByRole('button', { name: 'Reject' }).click()
await L.getByLabel('Reason').fill('Cash not received yet, please pay at the office')
await L.getByRole('dialog').getByRole('button', { name: 'Reject' }).click()
await L.getByText('Nothing to check').waitFor()
await L.getByLabel('Show').selectOption('all')
await L.getByText('Your note: Cash not received yet').waitFor()
await L.getByText('View receipt').click()
await L.getByText('4,000').first().waitFor()

step('tenant sees the outcome')
await T.reload()
await T.getByText('Verified').waitFor()
await T.getByText(/Landlord's note: Cash not received yet/).waitFor()
await T.screenshot({ path: `${shots}/ap-07-tenant-proof-status-mobile.png`, fullPage: true })
await T.goto(`${base}/portal/bills`)
const rentRow = T.getByRole('row').filter({ hasText: `Rent ${monthName(lastMonth)}` })
await rentRow.getByText('Paid').waitFor()
assert.ok((await rentRow.textContent()).includes(due5), `rent due on ${due5}`)

step('landlord blocks and re-approves the tenant')
await L.goto(`${base}/app/tenants`)
await L.getByRole('link', { name: /Asha Menon/ }).click()
await L.getByRole('button', { name: 'Block login' }).click()
await L.getByText('Login blocked').waitFor()
await T.reload()
await T.getByText('Access not approved').waitFor()
await L.getByRole('button', { name: 'Approve login' }).click()
await L.getByText('Portal active').waitFor()

assert.deepEqual(errors, [], 'no console errors')
console.log('ALL APPROVAL / PROOF UI CHECKS PASSED')
await browser.close()
