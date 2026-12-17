// UI walkthrough for the 17 Dec update: tenant adds Aadhaar (last 4 digits only) and a student ID
// with photos from a phone; landlord verifies or asks for a new upload; private notes stay private.
//   node e2e/ui-documents.mjs   (dev server on :5173 + local Supabase with Storage)
// LOCAL ONLY: approves accounts through the local database container.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'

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


step('setup: approved landlord with a property, a tenant and an approved tenant login')
const L = await newPage({ width: 1280, height: 900 })
const landlordEmail = `ravi-doc-${run}@example.test`
await signUp(L, 'Ravi Kumar', landlordEmail)
await L.getByText('Waiting for approval').waitFor()
localSql(`update public.profiles set access_status = 'approved' where id = (select id from auth.users where email = '${landlordEmail}');`)
await L.getByRole('button', { name: 'Check again' }).click()
await L.getByText('Add your first property').waitFor()
await L.goto(`${base}/app/properties?new=1`)
await L.getByLabel('Property name').fill('Green Villa')
await L.getByLabel('Notes').fill('Private: spare keys with the watchman')
await L.getByRole('button', { name: 'Add property' }).last().click()
await L.getByRole('heading', { name: 'Green Villa' }).waitFor()
await L.getByText('Private: spare keys with the watchman').waitFor()
await L.getByRole('button', { name: 'Add unit' }).first().click()
await L.getByLabel('Unit / room label').fill('Room 1')
await L.getByRole('dialog').getByRole('button', { name: 'Add unit' }).click()
await L.getByRole('link', { name: /Room 1/ }).waitFor()
await L.goto(`${base}/app/tenants?new=1`)
await L.getByLabel('Full name').fill('Asha Menon')
await L.getByLabel('Phone').first().fill('9000000011')
await L.getByLabel('Notes').fill('Private: referred by Kumar')
await L.getByRole('button', { name: 'Add tenant' }).last().click()
await L.getByRole('heading', { name: 'Asha Menon' }).waitFor()
await L.getByText('Private: referred by Kumar').waitFor()
await L.getByRole('button', { name: 'Assign unit' }).click()
await L.getByLabel('Unit', { exact: true }).selectOption({ index: 1 })
await L.getByLabel('Move-in date').fill(`${today.slice(0, 8)}01`)
await L.getByLabel("This tenant's monthly rent (₹)").fill('4000')
await L.getByRole('dialog').getByRole('button', { name: 'Assign tenant' }).click()
await L.getByText('Current tenancy').waitFor()
await L.getByRole('button', { name: 'Edit' }).click()
assert.equal(await L.getByRole('dialog').getByLabel('Notes').inputValue(), 'Private: referred by Kumar', 'edit form keeps the private note')
await L.keyboard.press('Escape')
await L.getByRole('button', { name: 'Invite to portal' }).click()
const tenantEmail = `asha-doc-${run}@example.test`
await L.getByLabel("Tenant's email").fill(tenantEmail)
await L.getByRole('button', { name: 'Create invite link' }).click()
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
await T.getByRole('heading', { name: /Green Villa · Room 1/ }).waitFor()
assert.equal(await T.getByText(/Private:/).count(), 0, 'tenant never sees private notes')

step('tenant adds Aadhaar and a student ID from the phone')
await T.goto(`${base}/portal/profile`)
await T.getByRole('heading', { name: 'ID documents' }).waitFor()
await T.getByRole('button', { name: 'Add Aadhaar' }).click()
let dlg = T.getByRole('dialog')
await dlg.getByLabel('Aadhaar number').fill('1234 5678 9012')
await dlg.getByLabel('Name as on the card').fill('Asha Menon')
await dlg.getByLabel('Photo of the front').setInputFiles({ name: 'aadhaar.png', mimeType: 'image/png', buffer: png(640, 400, [230, 230, 240]) })
await noOverflow(T, 'aadhaar form')
await T.screenshot({ path: `${shots}/doc-01-tenant-add-aadhaar-mobile.png` })
await dlg.getByRole('button', { name: 'Save' }).click()
await dlg.waitFor({ state: 'detached' })
await T.getByText('XXXX XXXX 9012').waitFor()
assert.equal(localSql(`select id_number from public.tenant_documents d join auth.users u on u.id = d.submitted_by where u.email = '${tenantEmail}' and doc_type = 'aadhaar'`).trim(), '9012', 'only the last 4 digits are stored')
await T.getByRole('button', { name: 'Add student ID' }).click()
dlg = T.getByRole('dialog')
await dlg.getByLabel('ID number on the card').fill('STU-2026-114')
await dlg.getByLabel('Name as on the card').fill('Asha Menon')
await dlg.getByLabel('College / institute').fill('Anna University')
await dlg.getByLabel('Photo of the front').setInputFiles({ name: 'college.png', mimeType: 'image/png', buffer: png(640, 400, [40, 90, 160]) })
await dlg.getByLabel('Photo of the back').setInputFiles({ name: 'college-back.png', mimeType: 'image/png', buffer: png(640, 400, [90, 140, 200]) })
await dlg.getByRole('button', { name: 'Save' }).click()
await dlg.waitFor({ state: 'detached' })
await T.getByText('STU-2026-114').waitFor()
await T.waitForFunction(() => [...document.querySelectorAll('img[alt*="card"]')].filter((i) => i.complete && i.naturalWidth > 0).length === 3)
await T.screenshot({ path: `${shots}/doc-02-tenant-documents-mobile.png`, fullPage: true })

step('landlord checks the documents')
await L.goto(`${base}/app`)
await L.getByText('2 ID documents to check').click()
await L.getByRole('listitem').filter({ hasText: 'Asha Menon' }).getByText('ID to check').waitFor()
await L.getByRole('link', { name: /Asha Menon/ }).click()
await L.getByRole('heading', { name: 'ID documents' }).waitFor()
await L.waitForFunction(() => [...document.querySelectorAll('img[alt*="card"]')].filter((i) => i.complete && i.naturalWidth > 0).length === 3)
await L.screenshot({ path: `${shots}/doc-03-landlord-review.png`, fullPage: true })
const card = (text) => L.locator('div').filter({ hasText: text }).filter({ has: L.getByRole('button', { name: 'Mark as verified' }) }).last()
await card('XXXX XXXX 9012').getByRole('button', { name: 'Mark as verified' }).click()
await card('STU-2026-114').getByRole('button', { name: 'Ask to upload again' }).click()
await L.getByLabel('What should they fix?').fill('Photo is blurry, please upload a clearer one')
await L.getByRole('dialog').getByRole('button', { name: 'Send' }).click()
await L.getByText("Landlord's note: Photo is blurry").waitFor()

step('tenant sees the result and uploads again')
await T.reload()
await T.getByText('Verified').waitFor()
await T.getByText("Landlord's note: Photo is blurry").waitFor()
await T.getByRole('button', { name: 'Upload a new one' }).nth(1).click()
dlg = T.getByRole('dialog')
await dlg.getByLabel('ID number on the card').fill('STU-2026-114')
await dlg.getByLabel('Name as on the card').fill('Asha Menon')
await dlg.getByLabel('College / institute').fill('Anna University')
await dlg.getByLabel('Photo of the front').setInputFiles({ name: 'college2.png', mimeType: 'image/png', buffer: png(640, 400, [50, 100, 170]) })
await dlg.getByRole('button', { name: 'Save' }).click()
await dlg.waitFor({ state: 'detached' })
await T.getByText('Waiting for check').waitFor()
assert.equal(await T.getByText("Landlord's note").count(), 0)

assert.deepEqual(errors, [], 'no console errors')
console.log('ALL ID DOCUMENT UI CHECKS PASSED')
await browser.close()
