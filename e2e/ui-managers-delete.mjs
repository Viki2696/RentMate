// UI walkthrough for the 28 Dec update: landlord adds a manager by email, allows deleting, the manager
// deletes a tenant who shared a room; photos go, the room-mate's balance stays; access is taken away.
//   node e2e/ui-managers-delete.mjs   (dev server on :5173 + local Supabase with email confirmations ON)
// LOCAL ONLY: sets up data through the local database container.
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
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, timezoneId: 'Asia/Kolkata' })
  const page = await ctx.newPage()
  page.setDefaultTimeout(8000)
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


const pass = 'test-password-123'
async function signIn(page, email, password = pass) {
  await page.goto(`${base}/login`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}
const landlordEmail = `ravi-mgr-${run}@example.test`
const managerEmail = `mohan-${run}@example.test`

step('setup: landlord, a room shared by Esha and Farid, one shared bill they both paid, Esha\'s ID photos')
const L = await newPage({ width: 1280, height: 1000 })
await signUp(L, 'Ravi Kumar', landlordEmail)
await L.getByText('Check your email').waitFor()
localSql(`update auth.users set email_confirmed_at = now() where email = '${landlordEmail}';
          update public.profiles set access_status = 'approved' where id = (select id from auth.users where email = '${landlordEmail}');`)
await signIn(L, landlordEmail)
await L.getByText('Add your first property').waitFor()
const asOwner = (sql) => localSql(`begin; select set_config('request.jwt.claim.sub', (select id::text from auth.users where email = '${landlordEmail}'), true); select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = '${landlordEmail}'))::text, true); ${sql} commit;`)
asOwner(`insert into public.properties (name, address) values ('Lake View', 'Anna Nagar');
  insert into public.units (property_id, label, max_occupants) select id, 'Room 1', 3 from public.properties where name = 'Lake View' and owner_id = auth.uid();
  insert into public.tenants (full_name, phone) values ('Esha Sharma', '9000000071'), ('Farid Khan', '9000000081');
  select public.set_unit_rent((select id from public.units where label = 'Room 1' and owner_id = auth.uid()), 10000, 5);
  insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
    select (select id from public.units where label = 'Room 1' and owner_id = auth.uid()), id, date '2026-11-01', 0, 5, 5000 from public.tenants where owner_id = auth.uid();
  select public.generate_rent_charges(date '2026-11-01');
  select public.record_payment((select id from public.tenants where full_name = 'Esha Sharma' and owner_id = auth.uid()), date '2026-12-03', 6000, 'upi', 'E1', '');
  select public.record_payment((select id from public.tenants where full_name = 'Farid Khan' and owner_id = auth.uid()), date '2026-12-04', 3000, 'upi', 'F1', '');
  select public.record_deposit(o.id, 'received', 5000, date '2026-11-01', 'upi', '', '') from public.occupancies o join public.tenants t on t.id = o.tenant_id where t.full_name = 'Esha Sharma' and t.owner_id = auth.uid();`)
const tid = (name) => localSql(`select t.id from public.tenants t join auth.users u on u.id = t.owner_id where t.full_name = '${name}' and u.email = '${landlordEmail}'`).trim()
const esha = tid('Esha Sharma')
await L.goto(`${base}/app/tenants/${esha}`)
await L.getByRole('heading', { name: 'Esha Sharma' }).waitFor()
await L.getByRole('button', { name: /Add Aadhaar/i }).click()
const dlg = L.getByRole('dialog')
await dlg.getByLabel('Aadhaar number').fill('4321')
await dlg.getByLabel('Name as on the card').fill('Esha Sharma')
await dlg.getByLabel('Photo of the front').setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: png(600, 380, [60, 110, 170]) })
await dlg.getByLabel('Photo of the back').setInputFiles({ name: 'back.png', mimeType: 'image/png', buffer: png(600, 380, [90, 90, 90]) })
await dlg.getByRole('button', { name: 'Save' }).click()
await L.getByText('by landlord').waitFor()
const photos = () => Number(localSql(`select count(*) from storage.objects where name like '${esha}/%'`))
assert.ok(photos() === 2, 'ID photos are stored')

step('landlord adds a manager by email, without delete permission')
await L.goto(`${base}/app/settings`)
await L.getByRole('link', { name: 'Manage access' }).click()
await L.getByRole('button', { name: 'Add manager' }).first().click()
await L.getByLabel("Manager's name").fill('Mohan Das')
await L.getByLabel("Manager's email").fill(managerEmail)
await L.screenshot({ path: `${shots}/mgr-01-add-manager.png` })
await L.getByRole('button', { name: 'Send invite email' }).click()
await L.getByText(`Invite email sent to ${managerEmail}`).waitFor()
await L.keyboard.press('Escape')
await L.getByText('Invited, not opened yet').waitFor()

step('manager opens the email on a phone, chooses a password and is in')
const { link } = await inviteLinkFor(managerEmail)
const M = await newPage({ width: 390, height: 844 })
await M.goto(link)
await M.getByText('You are a manager for Ravi Kumar').waitFor()
await M.getByLabel('New password').fill(pass)
await M.getByLabel('Confirm password').fill(pass)
await noOverflow(M, 'manager welcome')
await M.getByRole('button', { name: 'Save password' }).click()
await M.goto(`${base}/app/tenants`)
await M.getByText('Farid Khan').waitFor()
await M.goto(`${base}/app/tenants/${esha}`)
await M.getByRole('heading', { name: 'Esha Sharma' }).waitFor()
assert.equal(await M.getByRole('button', { name: 'Delete', exact: true }).count(), 0, 'no Delete button without permission')
await M.goto(`${base}/app/managers`)
await M.waitForURL(/\/app$/)
await M.goto(`${base}/app/settings`)
await M.getByText('You are a manager for Ravi Kumar').waitFor()
await noOverflow(M, 'manager settings')
await M.screenshot({ path: `${shots}/mgr-02-manager-settings-mobile.png` })
await M.goto(`${base}/app/tenants/${tid('Farid Khan')}`)
await M.getByText('₹1,000').first().waitFor()

step('landlord allows deleting')
await L.reload()
await L.getByText('Active', { exact: true }).waitFor()
await L.getByLabel('May permanently delete tenants and their history').click()
for (let i = 0; i < 20 && localSql(`select can_delete_tenants from public.managers where email = '${managerEmail}'`).trim() !== 't'; i++) await L.waitForTimeout(200)
await L.waitForTimeout(500)
await L.screenshot({ path: `${shots}/mgr-03-managers.png` })

step('manager deletes Esha, who shared the room with Farid')
await M.goto(`${base}/app/tenants/${esha}`)
await M.getByRole('button', { name: 'Delete', exact: true }).click()
await M.getByText('still lives in').waitFor()
await M.getByText('1 shared room bill').waitFor()
const go = M.getByRole('button', { name: 'Delete for ever' })
assert.equal(await go.isDisabled(), true, 'name must be typed first')
await noOverflow(M, 'delete dialog')
await M.screenshot({ path: `${shots}/mgr-04-delete-tenant-mobile.png` })
await M.getByLabel(/to confirm/).fill('Esha Sharma')
await go.click()
await M.waitForURL(/\/app\/tenants$/)
await M.getByText('Farid Khan').waitFor()
assert.equal(await M.getByText('Esha Sharma').count(), 0)
for (let i = 0; i < 20 && photos() > 0; i++) await M.waitForTimeout(250)
assert.equal(photos(), 0, 'photos are removed from Storage')
assert.equal(localSql('select count(*) from public.file_deletions').trim(), '0', 'nothing left to clean up')

step('the shared bill still shows the same balance; landlord sees who deleted')
await L.goto(`${base}/app/tenants/${tid('Farid Khan')}`)
await L.getByText('₹1,000').first().waitFor()
await L.goto(`${base}/app/managers`)
await L.getByText(/by Mohan Das/).waitFor()
await L.screenshot({ path: `${shots}/mgr-05-deleted-list.png` })

step('landlord removes the manager; access ends at once')
await L.getByRole('button', { name: 'Remove' }).click()
await L.getByRole('button', { name: 'Remove manager' }).click()
await L.getByText('No managers yet').waitFor()
await M.reload()
await M.waitForTimeout(1500)
assert.equal(await M.getByText('Farid Khan').count(), 0, 'removed manager sees nothing')

step('link instead of email')
await L.getByRole('button', { name: 'Add manager' }).first().click()
await L.getByLabel("Manager's name").fill('Mohan Das')
await L.getByLabel("Manager's email").fill(managerEmail)
await L.getByRole('button', { name: 'Get a link instead' }).click()
const url = await L.getByLabel('Invitation link').inputValue()
const N = await newPage({ width: 390, height: 844 })
await N.goto(url)
await N.getByText('Welcome, Mohan Das').waitFor()
await N.getByText('Ravi Kumar invited you').waitFor()

console.log('console errors:', errors)
assert.deepEqual(errors.filter((e) => !/40[013]/.test(e)), [], 'no unexpected console errors')
console.log('ALL MANAGER AND DELETE UI CHECKS PASSED')
await browser.close()
