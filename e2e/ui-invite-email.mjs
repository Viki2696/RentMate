// UI walkthrough for the 23 Dec update: the landlord types the tenant's email and the app emails the
// invite; the tenant opens it, chooses a password, the landlord approves.
//   node e2e/ui-invite-email.mjs   (dev server on :5173 + local Supabase with email confirmations ON;
//   reads the local test mailbox at :54324, never a real one)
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

async function signUp(page, name, email) {
  await page.goto(`${base}/signup`)
  await page.getByLabel('Full name').fill(name)
  await page.getByLabel('Phone').fill('9876543210')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('test-password-123')
  await page.getByRole('button', { name: 'Create account' }).click()
}

const mailApi = process.env.MAIL_API ?? 'http://127.0.0.1:54324/api/v1'
async function inviteLinkFor(email, count = 1) {
  for (let i = 0; i < 30; i++) {
    const list = await (await fetch(`${mailApi}/messages`)).json()
    const msg = list.messages.filter((m) => m.To.some((t) => t.Address === email)).sort((a, b) => b.Created.localeCompare(a.Created))[0]
    const n = list.messages.filter((m) => m.To.some((t) => t.Address === email)).length
    if (msg && n >= count) {
      const full = await (await fetch(`${mailApi}/message/${msg.ID}`)).json()
      const m = (full.Text + full.HTML).match(/https?:\/\/[^\s"'<>]+\/auth\/v1\/verify\?[^\s"'<>]+/)
      if (m) return { subject: msg.Subject, link: m[0].replaceAll('&amp;', '&') }
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`no email for ${email}`)
}

step('setup: approved landlord, a tenant without a login')
const L = await newPage({ width: 1280, height: 900 })
const landlordEmail = `ravi-inv-${run}@example.test`
await signUp(L, 'Ravi Kumar', landlordEmail)
await L.getByText('Check your email').waitFor()
localSql(`update auth.users set email_confirmed_at = now() where email = '${landlordEmail}';
          update public.profiles set access_status = 'approved' where id = (select id from auth.users where email = '${landlordEmail}');`)
await L.goto(`${base}/login`)
await L.getByLabel('Email').fill(landlordEmail)
await L.getByLabel('Password').fill('test-password-123')
await L.getByRole('button', { name: 'Sign in' }).click()
await L.getByText('Add your first property').waitFor()
await L.goto(`${base}/app/tenants?new=1`)
await L.getByLabel('Full name').fill('Hari Prasad')
await L.getByLabel('Phone').first().fill('9000000031')
await L.getByRole('button', { name: 'Add tenant' }).last().click()
await L.getByRole('heading', { name: 'Hari Prasad' }).waitFor()

step('landlord enters the email; the app sends the invite')
const tenantEmail = `hari-${run}@example.test`
await L.getByRole('button', { name: 'Invite to portal' }).click()
let dlg = L.getByRole('dialog')
await dlg.getByLabel("Tenant's email").fill(tenantEmail)
await L.screenshot({ path: `${shots}/inv-01-invite-dialog.png` })
await dlg.getByRole('button', { name: 'Send invite email' }).click()
await dlg.getByText(`Invite email sent to ${tenantEmail}`).waitFor()
await L.screenshot({ path: `${shots}/inv-02-invite-sent.png` })
await L.keyboard.press('Escape')
await L.getByText('Invite email sent, not opened yet').waitFor()
assert.equal(await L.getByRole('button', { name: 'Approve login' }).count(), 0, 'cannot approve before the email is opened')

step('tenant says it did not arrive: landlord sends it again to the same email')
await inviteLinkFor(tenantEmail)
await L.getByRole('button', { name: 'Re-invite' }).click()
dlg = L.getByRole('dialog')
await dlg.getByLabel("Tenant's email").fill(tenantEmail)
await dlg.getByRole('button', { name: 'Send invite email' }).click()
await dlg.getByText(`Invite email sent to ${tenantEmail}`).waitFor()
await L.keyboard.press('Escape')

step('tenant opens the email on a phone and chooses a password')
const { subject, link } = await inviteLinkFor(tenantEmail, 2)
console.log('email subject:', subject)
const T = await newPage({ width: 390, height: 844 })
await T.goto(link)
await T.getByText('Welcome to RentMate').waitFor()
await T.getByLabel('New password').fill('tenant-password-9')
await T.getByLabel('Confirm password').fill('tenant-password-9')
await noOverflow(T, 'welcome')
await T.screenshot({ path: `${shots}/inv-03-tenant-choose-password.png` })
await T.getByRole('button', { name: 'Save password' }).click()
await T.getByText('Waiting for approval').waitFor()

step('landlord approves; tenant is in')
await L.reload()
await L.getByText('Login waiting for approval').waitFor()
await L.getByRole('button', { name: 'Approve login' }).click()
await L.getByText('Portal active').waitFor()
await T.getByRole('button', { name: 'Check again' }).click()
await T.getByRole('heading', { name: /Hi, Hari/ }).waitFor()

step('tenant can sign in again with the new password')
const T2 = await newPage({ width: 390, height: 844 })
await T2.goto(`${base}/login`)
await T2.getByLabel('Email').fill(tenantEmail)
await T2.getByLabel('Password').fill('tenant-password-9')
await T2.getByRole('button', { name: 'Sign in' }).click()
await T2.getByRole('heading', { name: /Hi, Hari/ }).waitFor()

assert.deepEqual(errors, [], 'no console errors')
console.log('ALL INVITE EMAIL UI CHECKS PASSED')
await browser.close()
