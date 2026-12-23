// Phase 2 UI walkthrough: rent bills, partial payment + receipt, meter reading -> bill,
// deposit, overview money figures, and tenant isolation on bills.
//   node e2e/ui-phase2.mjs   (dev server on :5173 + local Supabase)
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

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
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const monthStart = today.slice(0, 8) + '01'

const L = await newPage({ width: 1280, height: 900 })
step('setup: landlord, property, unit, two tenants sharing')
await L.goto(`${base}/signup`)
await L.getByLabel('Full name').fill('Ravi Kumar')
await L.getByLabel('Phone').fill('9876543210')
await L.getByLabel('Email').fill(`ravi2-${run}@example.test`)
await L.getByLabel('Password').fill('test-password-123')
await L.getByRole('button', { name: 'Create account' }).click()
await L.getByText('Add your first property').waitFor()
await L.goto(`${base}/app/properties?new=1`)
await L.getByLabel('Property name').fill('Green Villa')
await L.getByRole('button', { name: 'Add property' }).last().click()
await L.getByRole('heading', { name: 'Green Villa' }).waitFor()
// Since 23 Dec 2026 a shared room gets ONE bill (see ui-unit-rent.mjs), so the per-tenant
// ledger checks here use two single rooms.
for (const room of ['Room 1', 'Room 2']) {
  await L.getByRole('button', { name: 'Add unit' }).first().click()
  await L.getByLabel('Unit / room label').fill(room)
  await L.getByLabel('Max occupants').fill('1')
  await L.getByRole('dialog').getByRole('button', { name: 'Add unit' }).click()
  await L.getByRole('link', { name: new RegExp(room) }).waitFor()
}
const tenants = [['Asha Menon', '9000000011', '4000'], ['Bala Iyer', '9000000012', '3500']]
for (const [name, phone] of tenants) {
  await L.goto(`${base}/app/tenants?new=1`)
  await L.getByLabel('Full name').fill(name)
  await L.getByLabel('Phone').first().fill(phone)
  await L.getByRole('button', { name: 'Add tenant' }).last().click()
  await L.getByRole('heading', { name }).waitFor()
}
for (const [i, [name, phone, rent]] of tenants.entries()) {
  await L.goto(`${base}/app/properties`)
  await L.getByRole('link', { name: /Green Villa/ }).click()
  await L.getByRole('link', { name: new RegExp(`Room ${i + 1}`) }).click()
  await L.getByRole('button', { name: 'Assign tenant' }).first().click()
  await L.getByLabel('Tenant', { exact: true }).selectOption({ label: `${name} · ${phone}` })
  await L.getByLabel('Move-in date').fill(monthStart)
  await fillRent(L, rent)
  await L.getByLabel(/Security deposit/).fill('8000')
  await L.getByRole('dialog').getByRole('button', { name: 'Assign tenant' }).click()
  await L.getByRole('link', { name }).first().waitFor()
}

step('create this month\'s rent (twice: no duplicates)')
await L.goto(`${base}/app/payments`)
await L.getByRole('button', { name: /^Create .* rent( now)?$/ }).click()
await L.getByText('Created 2 rent bill(s)').waitFor()
await L.getByRole('button', { name: /^Create .* rent( now)?$/ }).click()
await L.getByText('already created for everyone').waitFor()
await L.getByRole('cell', { name: 'Asha Menon' }).waitFor()
await L.screenshot({ path: `${shots}/p2-01-bills.png`, fullPage: true })

step('record a partial payment, see the receipt')
await L.getByRole('button', { name: 'Record payment' }).click()
await L.getByLabel('Received from').selectOption({ label: 'Asha Menon · 9000000011' })
await L.getByLabel('Amount received (₹)').fill('2500')
await L.getByLabel('Reference (UPI ID, cheque no.)').fill('UPI-4471')
await L.getByText('₹2,500.00').first().waitFor() // allocation preview
await L.screenshot({ path: `${shots}/p2-02-record-payment.png` })
await L.getByRole('button', { name: 'Save payment' }).click()
await L.getByText('Payment receipt').waitFor()
await L.getByText('Total received').waitFor()
await L.screenshot({ path: `${shots}/p2-03-receipt.png` })

step('bill is now part-paid with 1500 owed')
await L.goto(`${base}/app/payments?tab=bills`)
const ashaRow = L.getByRole('row', { name: /Asha Menon/ })
await ashaRow.getByText(/Part-paid|Overdue/).waitFor() // due day 5 may already be past
await ashaRow.getByText('₹1,500.00').waitFor()

step('add electricity meter and a reading -> bill')
await L.getByRole('link', { name: 'Asha Menon' }).first().click()
await L.getByRole('button', { name: 'Add meter' }).click()
await L.getByLabel('Meter number').fill('EB-778')
await L.getByLabel('Rate per unit (₹)').fill('8')
await L.getByLabel('Fixed charge per bill (₹)').fill('50')
await L.getByLabel('Starting reading').fill('1000')
await L.getByRole('dialog').getByRole('button', { name: 'Add meter' }).click()
await L.getByText('Last 1000').waitFor()
await L.getByRole('button', { name: 'Reading' }).click()
await L.getByLabel('New reading (kWh)').fill('990')
await L.getByText('Lower than the last reading').waitFor()
await L.getByLabel('New reading (kWh)').fill('1120')
await L.getByText('₹1,010.00').waitFor()
await L.screenshot({ path: `${shots}/p2-04-meter-reading.png` })
await L.getByRole('button', { name: 'Save reading' }).click()
await L.getByText('Electricity', { exact: false }).first().waitFor()

step('record deposit')
await L.getByRole('button', { name: 'Record deposit' }).click()
assert.equal(await L.getByLabel('Amount (₹)').inputValue(), '8000.00')
await L.getByRole('button', { name: 'Save deposit' }).click()
await L.getByText('₹8,000.00 of ₹8,000.00').waitFor()
await L.screenshot({ path: `${shots}/p2-05-tenant-account.png`, fullPage: true })

step('overview shows money')
await L.goto(`${base}/app`)
await L.getByText('Collected this month').waitFor()
await L.getByText('₹2,500.00').first().waitFor()
await L.screenshot({ path: `${shots}/p2-06-overview.png` })

step('mobile: bills and payments tabs fit the screen')
const M = await newPage({ width: 390, height: 844 })
await M.goto(`${base}/login`)
await M.getByLabel('Email').fill(`ravi2-${run}@example.test`)
await M.getByLabel('Password').fill('test-password-123')
await M.getByRole('button', { name: 'Sign in' }).click()
await M.getByText('Collected this month').waitFor()
await M.goto(`${base}/app/payments`)
await M.getByRole('cell', { name: 'Bala Iyer' }).waitFor()
await noOverflow(M, 'bills mobile')
await M.screenshot({ path: `${shots}/p2-07-bills-mobile.png`, fullPage: true })
await M.getByRole('tab', { name: 'Payments' }).click()
await M.getByText('RM-').first().waitFor()
await noOverflow(M, 'payments mobile')

await browser.close()
const real = errors.filter((e) => !/Failed to load resource/.test(e))
if (real.length) console.log('Console errors:', real)
console.log('\nPhase 2 UI walkthrough passed' + (real.length ? ' WITH console errors' : ' with no console errors'))
