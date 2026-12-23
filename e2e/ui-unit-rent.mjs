// UI walkthrough for the 23 Dec update: rent belongs to the unit (asked once, for the first tenant),
// one shared monthly bill per unit, edit/delete bills; sharers see the bill but only their own payments.
//   node e2e/ui-unit-rent.mjs   (dev server on :5173 + local Supabase with Storage)
// LOCAL ONLY: approves accounts through the local database container.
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



step('setup: landlord on a phone, a property and a 2-person room with no rent yet')
const L = await newPage({ width: 390, height: 844 })
const landlordEmail = `ravi-rent-${run}@example.test`
await signUp(L, 'Ravi Kumar', landlordEmail)
await L.getByText('Waiting for approval').waitFor()
localSql(`update public.profiles set access_status = 'approved' where id = (select id from auth.users where email = '${landlordEmail}');`)
await L.getByRole('button', { name: 'Check again' }).click()
await L.getByText('Add your first property').waitFor()
await L.goto(`${base}/app/properties?new=1`)
await L.getByLabel('Property name').fill('Green Villa')
await L.getByRole('button', { name: 'Add property' }).last().click()
await L.getByRole('heading', { name: 'Green Villa' }).waitFor()
await L.getByRole('button', { name: 'Add unit' }).first().click()
await L.getByLabel('Unit / room label').fill('Room 1')
await L.getByLabel('Max occupants').fill('2')
await L.getByRole('dialog').getByRole('button', { name: 'Add unit' }).click()
await L.getByRole('link', { name: /Room 1/ }).waitFor()
await L.getByText('Unit rent not set').waitFor()
for (const [name, phone] of [['Asha Menon', '9000000011'], ['Bala Iyer', '9000000012']]) {
  await L.goto(`${base}/app/tenants?new=1`)
  await L.getByLabel('Full name').fill(name)
  await L.getByLabel('Phone').first().fill(phone)
  await L.getByRole('button', { name: 'Add tenant' }).last().click()
  await L.getByRole('heading', { name }).waitFor()
}

step('first tenant: the form asks for the whole unit\'s rent')
await L.goto(`${base}/app/properties`)
await L.getByRole('link', { name: /Green Villa/ }).click()
await L.getByRole('link', { name: /Room 1/ }).click()
await L.getByRole('button', { name: 'Assign tenant' }).first().click()
let dlg = L.getByRole('dialog')
await dlg.getByLabel('Tenant', { exact: true }).selectOption({ label: 'Asha Menon · 9000000011' })
await dlg.getByLabel('Move-in date').fill(`${lastMonth}-01`)
await dlg.getByLabel('Monthly rent for the whole unit (₹)').fill('10000')
await noOverflow(L, 'assign first tenant')
await L.screenshot({ path: `${shots}/rent-01-first-tenant-asks-unit-rent.png` })
await dlg.getByRole('button', { name: 'Assign tenant' }).click()
await dlg.waitFor({ state: 'detached' })
await L.getByText('₹10,000.00 a month, one shared bill').waitFor()

step('second tenant: rent is NOT asked again')
await L.getByRole('button', { name: 'Assign tenant' }).first().click()
dlg = L.getByRole('dialog')
await dlg.getByLabel('Tenant', { exact: true }).selectOption({ label: 'Bala Iyer · 9000000012' })
await dlg.getByLabel('Move-in date').fill(`${lastMonth}-10`)
assert.equal(await dlg.getByLabel('Monthly rent for the whole unit (₹)').count(), 0, 'no rent field for the second tenant')
await dlg.getByText(/It is shared with the 1 tenant\(s\) already living here/).waitFor()
await L.screenshot({ path: `${shots}/rent-02-second-tenant-inherits.png` })
await dlg.getByRole('button', { name: 'Assign tenant' }).click()
await dlg.waitFor({ state: 'detached' })
await L.getByText('2/2 occupied').waitFor()
assert.equal(await L.getByText('Shares the unit rent').count(), 2)
await L.screenshot({ path: `${shots}/rent-03-unit-page.png`, fullPage: true })

step('one shared bill for the month')
await L.goto(`${base}/app/payments`)
await L.getByRole('button', { name: 'Previous month' }).click()
await L.getByRole('button', { name: /^Create .* rent( now)?$/ }).click()
await L.getByText('Created 1 rent bill(s)').waitFor()
await L.getByRole('link', { name: 'Room 1 (shared)' }).waitFor()
await L.getByText('₹10,000.00').first().waitFor()

step('edit the bill to fix a mistake')
await L.getByRole('button', { name: 'Edit' }).first().click()
dlg = L.getByRole('dialog')
await dlg.getByLabel('Amount (₹)').fill('9500')
await dlg.getByLabel('Reason for the change').fill('Discount for broken fan')
await L.screenshot({ path: `${shots}/rent-04-edit-bill.png` })
await dlg.getByRole('button', { name: 'Save changes' }).click()
await dlg.waitFor({ state: 'detached' })
await L.getByText('₹9,500.00').first().waitFor()
await L.evaluate(() => document.querySelectorAll('.overflow-x-auto').forEach((e) => { e.scrollLeft = 0 }))
await L.screenshot({ path: `${shots}/rent-05-bills-shared.png`, fullPage: true })

step('Asha pays part; payment goes to the shared bill')
await L.getByRole('button', { name: 'Record payment' }).click()
await L.getByLabel('Received from').selectOption({ label: 'Asha Menon · 9000000011' })
await L.getByLabel('Amount received (₹)').fill('5000')
await L.getByRole('button', { name: 'Save payment' }).click()
await L.getByText('Payment receipt').waitFor().catch(async (e) => { await L.screenshot({ path: '/tmp/dbg.png', fullPage: true }); throw e })

step('add a wrong extra charge to Bala, then delete it')
await L.goto(`${base}/app/tenants`)
await L.getByRole('link', { name: /Bala Iyer/ }).click()
await L.getByRole('button', { name: 'Add charge' }).click()
dlg = L.getByRole('dialog')
await dlg.getByLabel('Amount (₹)').fill('700')
await dlg.getByLabel('Description').fill('Extra guests (typo)')
await dlg.getByRole('button', { name: /Add charge|Save/ }).click()
await dlg.waitFor({ state: 'detached' })
const guestRow = L.getByRole('listitem').filter({ hasText: 'Extra guests (typo)' })
await guestRow.getByRole('button', { name: 'Delete' }).click()
dlg = L.getByRole('dialog')
await dlg.getByRole('textbox').fill('Entered by mistake')
await dlg.getByRole('button', { name: 'Delete bill' }).click()
await dlg.waitFor({ state: 'detached' })
await L.getByText('Extra guests (typo)').waitFor({ state: 'detached' }) // deleted bill no longer owed
await L.getByRole('listitem').filter({ hasText: 'Room rent' }).getByText('₹4,500.00').waitFor()
await L.screenshot({ path: `${shots}/rent-06-tenant-account-shared.png`, fullPage: true })

step('Bala (tenant) sees the shared bill and its balance, not Asha\'s payment')
await L.getByRole('button', { name: 'Invite to portal' }).click()
const tenantEmail = `bala-rent-${run}@example.test`
await L.getByLabel("Tenant's email").fill(tenantEmail)
await L.getByRole('button', { name: 'Get a link instead' }).click()
const link = await L.getByLabel('Invitation link').inputValue()
await L.keyboard.press('Escape')
const T = await newPage({ width: 390, height: 844 })
await T.goto(link)
await T.getByLabel('Password', { exact: true }).fill('tenant-password-1')
await T.getByLabel('Confirm password').fill('tenant-password-1')
await T.getByRole('button', { name: 'Activate account' }).click()
await T.getByText('Waiting for approval').waitFor()
await L.reload()
await L.getByRole('button', { name: 'Approve login' }).click()
await L.getByText('Portal active').waitFor()
await T.getByRole('button', { name: 'Check again' }).click()
await T.getByText('₹10,000.00 for the whole room').waitFor()
await T.screenshot({ path: `${shots}/rent-07-tenant-home.png`, fullPage: true })
await T.goto(`${base}/portal/bills`)
await T.getByText(/One bill shared by everyone in Room 1/).waitFor()
await T.getByText('₹4,500.00').first().waitFor()
await noOverflow(T, 'tenant bills')
await T.screenshot({ path: `${shots}/rent-08-tenant-shared-bill.png`, fullPage: true })
await T.goto(`${base}/portal/payments`)
await T.getByText(/No payments/i).first().waitFor()

step('a room set up before this update with 2 tenants: landlord is asked to confirm the total (LOCAL data change)')
localSql(`update public.units set unit_rent = null where label = 'Room 1' and owner_id = (select id from auth.users where email = '${landlordEmail}');
          update public.occupancies set agreed_rent = 10000 where owner_id = (select id from auth.users where email = '${landlordEmail}');`)
await L.goto(`${base}/app`)
await L.getByText('Confirm the total rent for Room 1 (2 tenants)').click()
await L.getByText("Please confirm this unit's total monthly rent").waitFor()
await L.screenshot({ path: `${shots}/rent-09-confirm-old-shared-room.png` })
await L.getByRole('button', { name: 'Confirm unit rent' }).click()
dlg = L.getByRole('dialog')
await dlg.getByLabel('Monthly rent for the whole unit (₹)').fill('10000')
await dlg.getByRole('button', { name: 'Save' }).click()
await dlg.waitFor({ state: 'detached' })
await L.getByText('₹10,000.00 a month, one shared bill').waitFor()
assert.equal(await L.getByText("Please confirm this unit's total monthly rent").count(), 0)

assert.deepEqual(errors, [], 'no console errors')
console.log('ALL UNIT RENT UI CHECKS PASSED')
await browser.close()
