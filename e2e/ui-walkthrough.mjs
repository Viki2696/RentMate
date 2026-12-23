// UI walkthrough of the MVP flows against the dev server + local Supabase.
//   BASE_URL=http://localhost:5173 SHOTS=/tmp/shots node e2e/ui-walkthrough.mjs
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
  const ctx = await browser.newContext({ viewport })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  return page
}
const noOverflow = async (page, label) => {
  const over = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  assert.equal(over, false, `horizontal overflow on ${label}`)
}

// ---------------- Landlord on desktop
const L = await newPage({ width: 1280, height: 860 })
step('landlord signs up')
await L.goto(`${base}/signup`)
await L.getByLabel('Full name').fill('Ravi Kumar')
await L.getByLabel('Phone').fill('9876543210')
await L.getByLabel('Email').fill(`ravi-${run}@example.test`)
await L.getByLabel('Password').fill('test-password-123')
await L.getByRole('button', { name: 'Create account' }).click()
await L.getByText('Add your first property').waitFor()
await L.screenshot({ path: `${shots}/01-landlord-empty-overview.png` })

step('add property')
await L.getByRole('link', { name: 'Add property' }).click()
await L.getByLabel('Property name').fill('Green Villa')
await L.getByLabel('Address').fill('12 MG Road, Bengaluru')
await L.getByRole('button', { name: 'Add property' }).last().click()
await L.getByRole('heading', { name: 'Green Villa' }).waitFor()

step('add units')
for (const [label, max, rent] of [['Room 1', '2', '4000'], ['Room 2', '1', '6500']]) {
  await L.getByRole('button', { name: 'Add unit' }).first().click()
  await L.getByLabel('Unit / room label').fill(label)
  await L.getByLabel('Max occupants').fill(max)
  await L.getByLabel(/Monthly rent for the whole unit/).fill(rent)
  await L.getByRole('dialog').getByRole('button', { name: 'Add unit' }).click()
  await L.getByRole('link', { name: new RegExp(label) }).waitFor()
}
await L.screenshot({ path: `${shots}/02-property-units.png` })

step('add tenants')
for (const [name, phone] of [['Asha Menon', '9000000011'], ['Bala Iyer', '9000000012'], ['Chitra Rao', '9000000013']]) {
  await L.goto(`${base}/app/tenants?new=1`)
  await L.getByLabel('Full name').fill(name)
  await L.getByLabel('Phone').first().fill(phone)
  await L.getByRole('button', { name: 'Add tenant' }).last().click()
  await L.getByRole('heading', { name }).waitFor()
}

step('validation keeps typed data')
await L.goto(`${base}/app/tenants?new=1`)
await L.getByLabel('Full name').fill('No Phone Person')
await L.getByRole('button', { name: 'Add tenant' }).last().click()
await L.getByText('Enter a valid phone number').first().waitFor()
assert.equal(await L.getByLabel('Full name').inputValue(), 'No Phone Person')
await L.keyboard.press('Escape')

step('assign two tenants to Room 1, third is blocked by capacity')
await L.goto(`${base}/app/properties`)
await L.getByRole('link', { name: /Green Villa/ }).click()
await L.getByRole('link', { name: /Room 1/ }).click()
for (const [name, phone] of [['Asha Menon', '9000000011'], ['Bala Iyer', '9000000012']]) {
  await L.getByRole('button', { name: 'Assign tenant' }).first().click()
  await L.getByLabel('Tenant', { exact: true }).selectOption({ label: `${name} · ${phone}` })
  await fillRent(L, name.startsWith('Asha') ? '4000' : '3500')
  await L.getByLabel(/Security deposit/).fill('8000')
  await L.getByRole('dialog').getByRole('button', { name: 'Assign tenant' }).click()
  await L.getByRole('link', { name }).first().waitFor()
}
assert.equal(await L.getByRole('button', { name: 'Assign tenant' }).count(), 0)
await L.getByText('2/2 occupied').waitFor()
await L.screenshot({ path: `${shots}/03-unit-shared-full.png`, fullPage: true })

step('invite Asha to the portal')
await L.getByRole('link', { name: 'Asha Menon' }).first().click()
await L.getByRole('button', { name: 'Invite to portal' }).click()
const ashaEmail = `asha-${run}@example.test`
await L.getByLabel("Tenant's email").fill(ashaEmail)
await L.getByRole('button', { name: 'Create invite link' }).click()
const link = await L.getByLabel('Invitation link').inputValue()
assert.match(link, /accept-invite\?token=/)
await L.screenshot({ path: `${shots}/04-invite-link.png` })
await L.keyboard.press('Escape')

step('overview shows occupancy')
await L.goto(`${base}/app`)
await L.getByText('Places filled').waitFor()
await L.screenshot({ path: `${shots}/05-landlord-overview.png` })

// ---------------- Tenant on mobile
const T = await newPage({ width: 390, height: 844 })
step('tenant accepts invite on a phone')
await T.goto(link)
await T.getByText('Welcome, Asha').waitFor()
await T.screenshot({ path: `${shots}/06-tenant-accept-invite-mobile.png` })
await T.getByLabel('Password', { exact: true }).fill('tenant-password-1')
await T.getByLabel('Confirm password').fill('tenant-password-1')
await T.getByRole('button', { name: 'Activate account' }).click()
await T.getByRole('heading', { name: /Green Villa · Room 1/ }).waitFor()
await T.getByText('Ravi Kumar').waitFor()
assert.equal(await T.getByText('Bala Iyer').count(), 0, 'tenant must not see roommate')
await noOverflow(T, 'tenant home')
await T.screenshot({ path: `${shots}/07-tenant-home-mobile.png`, fullPage: true })

step('tenant cannot open landlord area')
await T.goto(`${base}/app/tenants`)
await T.getByRole('heading', { name: /Green Villa · Room 1/ }).waitFor()
assert.match(T.url(), /\/portal$/)

// ---------------- Landlord on mobile + move-out
const M = await newPage({ width: 390, height: 844 })
step('landlord on mobile: login, tenants list, move-out')
await M.goto(`${base}/login`)
await M.getByLabel('Email').fill(`ravi-${run}@example.test`)
await M.getByLabel('Password').fill('test-password-123')
await M.getByRole('button', { name: 'Sign in' }).click()
await M.getByText('Places filled').waitFor()
await noOverflow(M, 'overview mobile')
await M.screenshot({ path: `${shots}/08-landlord-overview-mobile.png`, fullPage: true })
await M.getByRole('navigation', { name: 'Landlord quick navigation' }).getByRole('link', { name: 'Tenants' }).click()
await M.getByText('Bala Iyer').waitFor()
await noOverflow(M, 'tenants mobile')
await M.screenshot({ path: `${shots}/09-tenants-mobile.png` })
await M.getByRole('link', { name: /Bala Iyer/ }).click()
await M.getByRole('button', { name: 'Move out' }).click()
await M.getByLabel('Move-out date').fill('2026-12-31')
await M.getByRole('button', { name: 'Confirm move-out' }).click()
await M.getByText('Vacated').waitFor()
await noOverflow(M, 'tenant detail mobile')
await M.screenshot({ path: `${shots}/10-moved-out-history-mobile.png`, fullPage: true })

await browser.close()
const real = errors.filter((e) => !/Failed to load resource/.test(e))
if (real.length) console.log('Console errors:', real)
console.log('\nUI walkthrough passed' + (real.length ? ' with console errors above' : ' with no console errors'))
