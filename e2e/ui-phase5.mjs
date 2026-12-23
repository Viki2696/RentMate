// Phase 5 UI walkthrough: reports + CSV, reminders with WhatsApp, bills CSV,
// accessibility scan (axe) and installable-app checks on a production build.
//   node e2e/ui-phase5.mjs   (dev server on :5173, `vite preview` on :4173, local Supabase)
import { chromium } from 'playwright'
import AxeBuilder from '@axe-core/playwright'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// Rent belongs to the unit (23 Dec 2026): the form asks for it only for a unit's first tenant.
async function fillRent(page, value) {
  const field = page.getByLabel('Monthly rent for the whole unit (₹)')
  if (await field.count()) await field.fill(value)
}

const base = process.env.BASE_URL ?? 'http://localhost:5173'
const prod = process.env.PROD_URL ?? 'http://localhost:4173'
const shots = process.env.SHOTS ?? '/tmp/shots'
const run = Date.now()
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const errors = []
const a11y = []
const step = (s) => console.log('STEP:', s)
async function newPage(viewport) {
  const ctx = await browser.newContext({ viewport, timezoneId: 'Asia/Kolkata', acceptDownloads: true })
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return page
}
async function scan(page, label) {
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
  for (const v of res.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    a11y.push(`${label}: ${v.id} (${v.impact}) ${v.nodes.length}x – ${v.nodes[0]?.target.join(' ')}`)
}
async function csvFrom(page, click) {
  const [dl] = await Promise.all([page.waitForEvent('download'), click()])
  return fs.readFileSync(await dl.path(), 'utf8')
}
const noOverflow = async (page, label) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `overflow on ${label}`)
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
const monthStart = today.slice(0, 8) + '01'

const L = await newPage({ width: 1280, height: 900 })
step('accessibility of sign-in and sign-up')
await L.goto(`${base}/login`)
await L.getByRole('button', { name: 'Sign in' }).waitFor()
await scan(L, 'login')
await L.goto(`${base}/signup`)
await L.getByLabel('Full name').waitFor()
await scan(L, 'signup')

step('setup: landlord, unit for two, two tenants, rent, one payment, one expense')
await L.getByLabel('Full name').fill('Ravi Kumar')
await L.getByLabel('Phone').fill('9876543210')
await L.getByLabel('Email').fill(`ravi5-${run}@example.test`)
await L.getByLabel('Password').fill('test-password-123')
await L.getByRole('button', { name: 'Create account' }).click()
await L.getByText('Add your first property').waitFor()
await L.goto(`${base}/app/properties?new=1`)
await L.getByLabel('Property name').fill('Green Villa')
await L.getByRole('button', { name: 'Add property' }).last().click()
await L.getByRole('heading', { name: 'Green Villa' }).waitFor()
for (const room of ['Room 1', 'Room 2']) { // one tenant each: per-tenant bills (shared rooms: ui-unit-rent.mjs)
  await L.getByRole('button', { name: 'Add unit' }).first().click()
  await L.getByLabel('Unit / room label').fill(room)
  await L.getByLabel('Max occupants').fill('1')
  await L.getByRole('dialog').getByRole('button', { name: 'Add unit' }).click()
  await L.getByRole('link', { name: new RegExp(room) }).waitFor()
}
const tenants = [['Asha Menon', '9000000011'], ['Bala Iyer', '9000000012']]
for (const [name, phone] of tenants) {
  await L.goto(`${base}/app/tenants?new=1`)
  await L.getByLabel('Full name').fill(name)
  await L.getByLabel('Phone').first().fill(phone)
  await L.getByRole('button', { name: 'Add tenant' }).last().click()
  await L.getByRole('heading', { name }).waitFor()
  await L.getByRole('button', { name: 'Assign unit' }).click()
  await L.getByLabel('Unit', { exact: true }).selectOption({ index: 1 })
  await L.getByLabel('Move-in date').fill(monthStart)
  await fillRent(L, '4000')
  await L.getByLabel('Rent due day of month').fill('1')
  await L.getByRole('dialog').getByRole('button', { name: 'Assign tenant' }).click()
  await L.getByText('Current tenancy').waitFor()
}
await L.goto(`${base}/app/payments`)
await L.getByRole('button', { name: /^Create .* rent( now)?$/ }).click()
await L.getByText('Created 2 rent bill(s)').waitFor()
await L.getByRole('button', { name: 'Record payment' }).click()
await L.getByLabel('Received from').selectOption({ label: 'Asha Menon · 9000000011' })
await L.getByLabel('Amount received (₹)').fill('4000')
await L.getByRole('button', { name: 'Save payment' }).click()
await L.getByText('Payment receipt').waitFor()
await L.goto(`${base}/app/maintenance?tab=expenses`)
await L.getByRole('button', { name: 'Record expense' }).click()
await L.getByLabel('Property').selectOption({ label: 'Green Villa' })
await L.getByLabel('Amount paid (₹)').fill('500')
await L.getByLabel('What for').fill('Gate hinge repair')
await L.getByRole('button', { name: 'Save expense' }).click()
await L.getByText('Gate hinge repair').waitFor()

step('bills and payments CSV')
await L.goto(`${base}/app/payments`)
await L.getByRole('cell', { name: 'Bala Iyer' }).waitFor()
const bills = await csvFrom(L, () => L.getByRole('button', { name: 'Download bills as CSV' }).click())
assert.match(bills, /^﻿Tenant,Bill,Type,Month,Due date,Amount,Credited,Paid,Unpaid,Status/)
assert.match(bills, /Bala Iyer,.*,4000\.00,0\.00,0\.00,4000\.00,due/) // this month's rent is due next month (billed in arrears)
await L.getByRole('tab', { name: 'Payments' }).click()
const pays = await csvFrom(L, () => L.getByRole('button', { name: 'Download payments as CSV' }).click())
assert.match(pays, /Asha Menon,UPI,,4000\.00,4000\.00,0\.00,recorded/)

step('reports: this month, CSV, print')
await L.goto(`${base}/app/reports`)
await L.getByRole('heading', { name: 'Cash summary' }).waitFor()
await L.getByText('₹4,000.00').first().waitFor()
await L.getByRole('heading', { name: 'Unpaid and overdue (as of today)' }).waitFor()
const byTenant = await csvFrom(L, () => L.getByRole('heading', { name: 'Collections by tenant' }).locator('..').getByRole('button', { name: 'CSV' }).click())
assert.match(byTenant, /Tenant,Payments,Collected\r\nAsha Menon,1,4000\.00/)
const cash = await csvFrom(L, () => L.getByRole('heading', { name: 'Cash summary' }).locator('..').getByRole('button', { name: 'CSV' }).click())
assert.match(cash, /Repair expenses paid,-500\.00/)
assert.match(cash, /Net cash for the period,3500\.00/)
await L.screenshot({ path: `${shots}/p5-01-reports.png`, fullPage: true })
await scan(L, 'reports')
await L.getByLabel('Period').selectOption('this_fy')
await L.getByText(/1 Apr 20\d\d to/).waitFor()

step('reminders: WhatsApp message for the tenant who owes')
await L.goto(`${base}/app/payments?tab=reminders`)
await L.getByLabel('Days ahead').selectOption('31') // rent is billed in arrears, so this month's bill is due next month
await L.getByText('Hello Bala').waitFor()
assert.equal(await L.getByText('Hello Asha').count(), 0, 'paid tenant is not reminded')
// Never really contact WhatsApp from a test: answer the link locally and keep its address.
let waUrl = ''
await L.context().route('https://wa.me/**', (r) => { waUrl = r.request().url(); return r.fulfill({ body: 'ok' }) })
const [popup] = await Promise.all([L.waitForEvent('popup'), L.getByRole('button', { name: 'WhatsApp' }).click()])
await popup.waitForLoadState()
await popup.close()
assert.match(decodeURIComponent(waUrl), /wa\.me\/919000000012\?text=Hello Bala, a friendly reminder from Ravi Kumar: ₹4,000\.00 is due/)
await L.getByText(/Last reminded/).waitFor()
await L.getByRole('button', { name: 'Copy message' }).click()
await L.getByRole('button', { name: 'Copied' }).waitFor()
await L.screenshot({ path: `${shots}/p5-02-reminders.png` })
await scan(L, 'reminders')

step('accessibility of main landlord screens')
for (const path of ['/app', '/app/properties', '/app/tenants', '/app/payments', '/app/maintenance', '/app/settings']) {
  await L.goto(`${base}${path}`)
  await L.getByRole('heading', { level: 1 }).waitFor()
  await L.waitForLoadState('networkidle')
  await scan(L, path)
}

step('phone: reports fit the screen')
const M = await newPage({ width: 390, height: 844 })
await M.goto(`${base}/login`)
await M.getByLabel('Email').fill(`ravi5-${run}@example.test`)
await M.getByLabel('Password').fill('test-password-123')
await M.getByRole('button', { name: 'Sign in' }).click()
await M.getByText('Collected this month').waitFor()
await M.goto(`${base}/app/reports`)
await M.getByRole('heading', { name: 'Cash summary' }).waitFor()
await noOverflow(M, 'reports mobile')
await M.goto(`${base}/app/payments?tab=reminders`)
await M.getByLabel('Days ahead').selectOption('31')
await M.getByText('Hello Bala').waitFor()
await noOverflow(M, 'reminders mobile')
await M.screenshot({ path: `${shots}/p5-03-reminders-mobile.png`, fullPage: true })

step('installable app on the production build')
const P = await newPage({ width: 390, height: 844 })
await P.goto(`${prod}/login`)
await P.getByRole('button', { name: 'Sign in' }).waitFor()
const manifest = await P.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json())
assert.equal(manifest.display, 'standalone')
assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'))
const swScope = await P.evaluate(async () => (await navigator.serviceWorker.ready).scope)
assert.equal(swScope, `${prod}/`)
for (const icon of manifest.icons) assert.equal((await P.request.get(new URL(icon.src, `${prod}/`).href)).status(), 200, icon.src)
await P.evaluate(() => new Promise((r) => setTimeout(r, 500)))
assert.equal(await P.evaluate(async () => (await caches.keys()).length), 1, 'one app-shell cache')
assert.equal(await P.evaluate(async () => {
  const c = await caches.open((await caches.keys())[0])
  return (await c.keys()).some((r) => !r.url.startsWith(location.origin))
}), false, 'no server data cached')

await browser.close()
const real = errors.filter((e) => !/Failed to load resource|ERR_|wa\.me/.test(e))
if (real.length) console.log('Console errors:', real)
if (a11y.length) { console.log('Accessibility problems:\n' + a11y.join('\n')); process.exitCode = 1 }
console.log('\nPhase 5 UI walkthrough ' + (a11y.length ? 'FOUND accessibility problems' : 'passed') + (real.length ? ' WITH console errors' : ' with no console errors'))
