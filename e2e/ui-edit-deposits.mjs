// UI walkthrough for the 29 Dec update: edit and delete a tenant's agreed deposit and deposit entries,
// what the tenant sees, and fixing an entry while settling after move-out.
//   node e2e/ui-edit-deposits.mjs   (dev server on :5173 + local Supabase; ANON_KEY = its publishable key)
// LOCAL ONLY: sets up data through the local database container.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const base = process.env.BASE_URL ?? 'http://localhost:5173'
const shots = process.env.SHOTS ?? '/tmp/shots'
const run = Date.now()
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const errors = []
const step = (s) => console.log('STEP:', s)
const localSql = (sql) => execFileSync('docker', ['exec', 'supabase_db_rentmate', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', sql], { encoding: 'utf8' })
async function newPage(viewport) {
  const page = await (await browser.newContext({ viewport, deviceScaleFactor: 2, timezoneId: 'Asia/Kolkata' })).newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return page
}
const noOverflow = async (page, label) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `overflow on ${label}`)
const pass = 'test-password-123'
async function signIn(page, email) {
  await page.goto(`${base}/login`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(pass)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

step('setup: landlord, one room, Asha with an agreed deposit of 5000')
const landlordEmail = `ravi-dep-${run}@example.test`
const tenantEmail = `asha-dep-${run}@example.test`
const L = await newPage({ width: 390, height: 844 })
await L.goto(`${base}/signup`)
await L.getByLabel('Full name').fill('Ravi Kumar')
await L.getByLabel('Phone').fill('9876543210')
await L.getByLabel('Email').fill(landlordEmail)
await L.getByLabel('Password').fill(pass)
await L.getByRole('button', { name: 'Create account' }).click()
for (let i = 0; i < 30 && !localSql(`select 1 from auth.users where email = '${landlordEmail}'`).trim(); i++) await L.waitForTimeout(200)
localSql(`update public.profiles set access_status = 'approved' where id = (select id from auth.users where email = '${landlordEmail}')`)
const asOwner = (sql) => localSql(`begin; select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = '${landlordEmail}'))::text, true); ${sql} commit;`)
asOwner(`insert into public.properties (name, address) values ('Lake View', 'Anna Nagar');
  insert into public.units (property_id, label, max_occupants) select id, 'Room 1', 1 from public.properties where owner_id = auth.uid();
  insert into public.tenants (full_name, phone, email) values ('Asha Sharma', '9000000071', '${tenantEmail}');
  select public.set_unit_rent((select id from public.units where owner_id = auth.uid()), 10000, 5);
  insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
    select (select id from public.units where owner_id = auth.uid()), id, date '2026-12-01', 0, 5, 5000 from public.tenants where owner_id = auth.uid();`)
const tenantId = localSql(`select t.id from public.tenants t join auth.users u on u.id = t.owner_id where u.email = '${landlordEmail}'`).trim()
const balance = () => localSql(`select deposit_agreed || '/' || held from public.deposit_balances where tenant_id = '${tenantId}'`).trim()
const card = L.locator('div').filter({ has: L.getByRole('heading', { name: 'Security deposit' }) }).last().locator('..')

step('landlord edits the agreed amount')
await L.goto(`${base}/app/tenants/${tenantId}`)
await L.getByRole('button', { name: 'Edit agreed amount' }).click()
await L.getByLabel('Agreed deposit (₹)').fill('abc')
await L.getByRole('button', { name: 'Save changes' }).click()
await L.getByText('Enter an amount like 4500').waitFor()
await L.getByLabel('Agreed deposit (₹)').fill('20000')
await L.getByRole('button', { name: 'Save changes' }).click()
await card.getByText('₹20,000').waitFor()
assert.equal(balance(), '20000.00/0.00')
assert.ok(await L.getByText('₹20,000').count() >= 3, 'the tenancy card and the account total follow')

step('landlord records 2000 by mistake and edits it to 20000')
await L.getByRole('button', { name: 'Record deposit' }).click()
await L.getByLabel('Amount (₹)').fill('2000')
await L.getByRole('button', { name: 'Save deposit' }).click()
await card.getByText('₹2,000.00', { exact: true }).waitFor()
await card.getByRole('button', { name: 'Edit', exact: true }).click()
assert.equal(await L.getByLabel('Amount (₹)').inputValue(), '2000')
await L.getByLabel('Amount (₹)').fill('20000')
await L.getByRole('button', { name: 'Save changes' }).click()
await L.getByText('Please give a reason').waitFor()
await L.getByLabel('Reason for the change').fill('Missed a zero')
await L.screenshot({ path: `${shots}/dep-01-edit-entry-mobile.png` })
await L.getByRole('button', { name: 'Save changes' }).click()
await L.getByText(/was ₹2,000.00 on .*Missed a zero/).waitFor()
assert.equal(balance(), '20000.00/20000.00')

step('landlord records the same money twice and deletes one')
await L.getByRole('button', { name: 'Record deposit' }).click()
await L.getByLabel('Amount (₹)').fill('500')
await L.getByRole('button', { name: 'Save deposit' }).click()
await card.getByText('₹500.00', { exact: true }).waitFor()
await card.getByRole('listitem').filter({ hasText: '₹500' }).getByRole('button', { name: 'Delete' }).click()
await L.getByLabel('Reason').fill('Entered twice')
await L.screenshot({ path: `${shots}/dep-02-delete-entry-mobile.png` })
await L.getByRole('button', { name: 'Delete deposit' }).click()
await L.getByText(/Deleted .*Entered twice/).waitFor()
assert.equal(balance(), '20000.00/20000.00')
assert.equal(await card.getByRole('listitem').filter({ hasText: '₹500' }).getByRole('button').count(), 0, 'a deleted entry has no buttons')
await noOverflow(L, 'tenant page')
await card.scrollIntoViewIfNeeded()
await card.screenshot({ path: `${shots}/dep-03-deposit-card-mobile.png` })

step('landlord deletes the agreed amount')
await L.getByRole('button', { name: 'Delete agreed amount' }).click()
await L.getByText('You still hold ₹20,000').waitFor()
await L.getByRole('dialog').getByRole('button', { name: 'Delete agreed amount' }).click()
await L.getByRole('button', { name: 'Delete agreed amount' }).first().waitFor({ state: 'detached' })
assert.equal(balance(), '0.00/20000.00')

step('tenant sees the corrected deposit, without buttons')
const T = await newPage({ width: 390, height: 844 })
const invite = asOwner(`select 'TOKEN=' || token from public.create_tenant_invitation('${tenantId}', '${tenantEmail}');`).match(/TOKEN=(\S+)/)[1]
const signup = await fetch('http://127.0.0.1:54321/auth/v1/signup', { method: 'POST', headers: { apikey: process.env.ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email: tenantEmail, password: pass, data: { invite_token: invite } }) })
assert.ok(signup.ok, await signup.text())
localSql(`update public.tenants set login_status = 'approved' where id = '${tenantId}'`)
await signIn(T, tenantEmail)
await T.waitForURL(/\/portal/)
await T.goto(`${base}/portal/payments`)
await T.getByText(/Missed a zero/).waitFor()
await T.getByText(/Deleted .*Entered twice/).waitFor()
assert.equal(await T.getByRole('button', { name: /^(Edit|Delete)$/ }).count(), 0)
await noOverflow(T, 'tenant payments')
await T.getByText(/Missed a zero/).scrollIntoViewIfNeeded()
await T.screenshot({ path: `${shots}/dep-04-tenant-view-mobile.png` })

step('after move-out the entry can still be fixed on the settlement page, until it is approved')
const occ = localSql(`select id from public.occupancies where tenant_id = '${tenantId}'`).trim()
asOwner(`update public.occupancies set status = 'vacated', move_out_date = date '2026-12-20' where id = '${occ}';`)
await L.goto(`${base}/app/settlements/${occ}`)
await L.getByRole('heading', { name: 'Deposit received' }).waitFor()
assert.equal(await L.getByRole('button', { name: 'Edit agreed amount' }).count(), 0, 'agreed amount is locked after move-out')
await L.getByRole('button', { name: 'Edit', exact: true }).click()
await L.getByLabel('Amount (₹)').fill('19000')
await L.getByLabel('Reason for the change').fill('Counted again')
await L.getByRole('button', { name: 'Save changes' }).click()
await L.getByText(/was ₹20,000.00 on .*Counted again/).waitFor()
await L.getByText('₹19,000').nth(1).waitFor()
await noOverflow(L, 'settlement')
await L.getByRole('heading', { name: 'Deposit received' }).scrollIntoViewIfNeeded()
await L.screenshot({ path: `${shots}/dep-05-settlement-mobile.png` })
await L.getByRole('button', { name: 'Approve settlement' }).click()
await L.getByRole('dialog').getByRole('button', { name: /Approve/ }).click()
await L.getByRole('button', { name: 'Record refund paid' }).waitFor()
assert.equal(await L.getByRole('button', { name: 'Edit', exact: true }).count(), 0, 'nothing to edit once settled')

console.log('console errors:', errors)
assert.deepEqual(errors.filter((e) => !/40[013]/.test(e)), [], 'no unexpected console errors')
console.log('ALL DEPOSIT EDIT CHECKS PASSED')
await browser.close()
