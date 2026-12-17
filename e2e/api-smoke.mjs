// End-to-end API check against a LOCAL Supabase stack (npx supabase start).
// Uses only the public anon key, exactly like the browser app.
//   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=... node e2e/api-smoke.mjs
import { createClient } from '@supabase/supabase-js'
import assert from 'node:assert/strict'

const url = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321'
const key = process.env.SUPABASE_ANON_KEY
if (!key) throw new Error('Set SUPABASE_ANON_KEY')
const run = Date.now()
const client = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
let passed = 0
const ok = (label) => { passed++; console.log('PASS:', label) }

async function signUp(email, data = {}) {
  const c = client()
  const res = await c.auth.signUp({ email, password: 'test-password-123', options: { data } })
  return { c, res }
}

// Landlords
const { c: la, res: laRes } = await signUp(`la-${run}@example.test`, { full_name: 'Landlord A', phone: '9000000001', role: 'tenant' })
assert.ifError(laRes.error)
const { data: laProfile } = await la.from('profiles').select('*').single()
assert.equal(laProfile.role, 'landlord'); ok('Landlord signup gets landlord role (client "role" ignored)')

const { c: lb } = await signUp(`lb-${run}@example.test`, { full_name: 'Landlord B' })

const { data: prop, error: pe } = await la.from('properties').insert({ name: 'Green Villa', address: 'MG Road' }).select('id').single()
assert.ifError(pe); ok('Landlord A creates property')
const { data: unit } = await la.from('units').insert({ property_id: prop.id, label: 'Room 1', max_occupants: 2, default_rent: '4000' }).select('id').single()
ok('Landlord A creates unit')
const mk = async (name, phone) => (await la.from('tenants').insert({ full_name: name, phone }).select('id').single()).data
const asha = await mk('Asha', '9000000011'), bala = await mk('Bala', '9000000012'), chitra = await mk('Chitra', '9000000013')

const assign = (t) => la.from('occupancies').insert({ unit_id: unit.id, tenant_id: t.id, move_in_date: '2026-01-01', agreed_rent: '4000.00', rent_due_day: 5, deposit_agreed: '8000' }).select('id').single()
assert.ifError((await assign(asha)).error); assert.ifError((await assign(bala)).error); ok('Two tenants share a unit (capacity 2)')
const third = await assign(chitra)
assert.match(third.error?.message ?? '', /full/); ok('Third assignment rejected: ' + third.error.message)

// Concurrency: two simultaneous assignments for the last place
const { data: unit2 } = await la.from('units').insert({ property_id: prop.id, label: 'Room 2', max_occupants: 1 }).select('id').single()
const d1 = await mk('Deepa', '9000000014'), d2 = await mk('Esha', '9000000015')
const race = await Promise.all([d1, d2].map((t) => la.from('occupancies').insert({ unit_id: unit2.id, tenant_id: t.id, move_in_date: '2026-01-01', agreed_rent: '1', rent_due_day: 1 })))
assert.equal(race.filter((r) => !r.error).length, 1); ok('Simultaneous assignments to the last place: exactly one succeeds')

// Landlord B isolation
assert.equal((await lb.from('properties').select('id')).data.length, 0); ok('Landlord B sees none of A\'s properties')
assert.equal((await lb.from('tenants').select('id')).data.length, 0); ok('Landlord B sees none of A\'s tenants')
const upd = await lb.from('properties').update({ name: 'Hacked' }).eq('id', prop.id).select('id')
assert.equal(upd.data?.length ?? 0, 0); ok('Landlord B cannot update A\'s property by id')
const del = await la.from('occupancies').delete().eq('tenant_id', asha.id)
assert.ok(del.error); ok('Even the owner cannot delete tenancy history')

// Invite Asha and Bala
const inv = async (t, email) => (await la.rpc('create_tenant_invitation', { p_tenant_id: t.id, p_email: email })).data[0].token
const ashaEmail = `asha-${run}@example.test`, balaEmail = `bala-${run}@example.test`
const ashaToken = await inv(asha, ashaEmail), balaToken = await inv(bala, balaEmail)
ok('Landlord creates invite links')
const preview = (await client().rpc('get_invitation_preview', { p_token: ashaToken })).data[0]
assert.equal(preview.valid, true); assert.equal(preview.email, ashaEmail); ok('Anonymous invite preview works with the token')

const wrong = await signUp(`someone-${run}@example.test`, { invite_token: ashaToken })
assert.ok(wrong.res.error); ok('Invite rejected for a different email: ' + wrong.res.error.message)

const { c: ta } = await signUp(ashaEmail, { invite_token: ashaToken })
const { c: tb } = await signUp(balaEmail, { invite_token: balaToken })
assert.equal((await ta.from('profiles').select('role').single()).data.role, 'tenant'); ok('Invited signup gets tenant role')

const taTenants = (await ta.from('tenants').select('full_name')).data
assert.deepEqual(taTenants.map((t) => t.full_name), ['Asha']); ok('Tenant A sees only own tenant profile')
const taOcc = (await ta.from('occupancies').select('tenant_id')).data
assert.ok(taOcc.length === 1 && taOcc[0].tenant_id === asha.id); ok('Tenant A sees only own tenancy, not roommate Bala\'s')
assert.equal((await tb.from('tenants').select('full_name')).data[0].full_name, 'Bala'); ok('Tenant B sees only Bala')
const rentHack = await ta.from('occupancies').update({ agreed_rent: '1' }).eq('tenant_id', asha.id).select('id')
assert.equal(rentHack.data?.length ?? 0, 0); ok('Tenant cannot change own rent')
const roleHack = await ta.from('profiles').update({ role: 'landlord' }).eq('id', (await ta.auth.getUser()).data.user.id)
assert.ok(roleHack.error); ok('Tenant cannot self-escalate to landlord')
const propHack = await ta.from('properties').insert({ name: 'x' })
assert.ok(propHack.error); ok('Tenant cannot create properties')
assert.ifError((await la.from('tenants').update({ notes: 'Private landlord note' }).eq('id', asha.id)).error)
assert.ok((await ta.from('tenants').select('notes')).error); ok('Tenant cannot read the landlord\'s private notes')
assert.equal((await la.rpc('landlord_notes', { p_kind: 'tenants', p_ids: [asha.id] })).data[0].notes, 'Private landlord note'); ok('Landlord reads own notes')
assert.equal((await ta.rpc('landlord_notes', { p_kind: 'tenants', p_ids: [asha.id] })).data.length, 0); ok('Tenant gets no notes from the notes function')
const contacts = (await ta.rpc('get_my_landlord_contacts')).data
assert.equal(contacts[0].full_name, 'Landlord A'); ok('Tenant sees landlord contact')

// Move-out keeps history
const ashaOcc = (await la.from('occupancies').select('id').eq('tenant_id', asha.id).single()).data
assert.ifError((await la.from('occupancies').update({ status: 'vacated', move_out_date: '2026-06-30' }).eq('id', ashaOcc.id)).error)
const after = (await ta.from('occupancies').select('status, move_out_date')).data[0]
assert.equal(after.status, 'vacated'); ok('Move-out recorded; tenant still sees own history')
const anon = await client().from('tenants').select('id')
assert.ok(anon.error || anon.data.length === 0); ok('Anonymous visitors see no tenant data')

console.log(`\nAll ${passed} API checks passed against ${url}`)
