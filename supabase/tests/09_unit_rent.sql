-- Tests for the 2026-12-23 update: rent on the unit, one shared bill per unit, edit/delete bills.
-- Landlord A (1111…) adds "Shared Room" (₹10,000) with Esha (7777…) and Farid (8888…). Runs after 08.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s9 (k text primary key, id uuid);
grant select, insert, update on s9 to authenticated;

-- ------------------------------------------------------------ setup
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
insert into public.units (property_id, label, max_occupants)
  select id, 'Shared Room', 3 from public.properties where name = 'House 1';
insert into s9 select 'unit', id from public.units where label = 'Shared Room';
insert into public.tenants (full_name, phone, email) values
  ('Esha Sharer', '9000000071', 'esha@example.test'), ('Farid Sharer', '9000000081', 'farid@example.test');
insert into s9 select 'esha', id from public.tenants where full_name = 'Esha Sharer';
insert into s9 select 'farid', id from public.tenants where full_name = 'Farid Sharer';
create temp table inv9 as
  select 'esha' as who, token from public.create_tenant_invitation((select id from s9 where k = 'esha'), 'esha@example.test')
  union all
  select 'farid', token from public.create_tenant_invitation((select id from s9 where k = 'farid'), 'farid@example.test');
reset role;
insert into auth.users (id, email, raw_user_meta_data)
  select '77777777-7777-7777-7777-777777777777', 'esha@example.test', jsonb_build_object('invite_token', token) from inv9 where who = 'esha';
insert into auth.users (id, email, raw_user_meta_data)
  select '88888888-8888-8888-8888-888888888888', 'farid@example.test', jsonb_build_object('invite_token', token) from inv9 where who = 'farid';
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select public.set_tenant_login_access((select id from s9 where k = 'esha'), 'approved');
select public.set_tenant_login_access((select id from s9 where k = 'farid'), 'approved');

-- ------------------------------------------------------------ unit rent, asked once
select test.fails($$select public.set_unit_rent((select id from s9 where k = 'unit'), 0)$$, 'Unit rent must be more than zero', 'more than zero');
select public.set_unit_rent((select id from s9 where k = 'unit'), 10000, 5);
select test.ok((select unit_rent = 10000 and rent_due_day = 5 from public.units where id = (select id from s9 where k = 'unit')),
  'First tenant: landlord sets the whole unit''s rent');
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
  select (select id from s9 where k = 'unit'), (select id from s9 where k = 'esha'), date '2026-09-01', 0, 5, 0;
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
  select (select id from s9 where k = 'unit'), (select id from s9 where k = 'farid'), date '2026-09-16', 0, 5, 0;

select public.generate_rent_charges(date '2026-09-01');
insert into s9 select 'sep', id from public.charges where unit_id = (select id from s9 where k = 'unit') and billing_period = '2026-09-01';
select test.ok((select count(*) = 1 from public.charges where unit_id = (select id from s9 where k = 'unit') and billing_period = '2026-09-01')
           and (select amount = 10000 and tenant_id is null and due_date = '2026-10-05' from public.charges where id = (select id from s9 where k = 'sep')),
  'One shared bill of ₹10,000 for the unit, due on the 5th of the next month');
select test.ok((select count(*) = 0 from public.charges where tenant_id in (select id from s9 where k in ('esha', 'farid')) and charge_type = 'rent'),
  'No separate rent bill per sharer');
select public.generate_rent_charges(date '2026-09-01');
select test.ok((select count(*) = 1 from public.charges where unit_id = (select id from s9 where k = 'unit') and billing_period = '2026-09-01'),
  'Running the month again never doubles the bill');
select test.fails($$insert into public.charges (owner_id, unit_id, charge_type, billing_period, issue_date, due_date, amount, created_by)
                   values (auth.uid(), (select id from s9 where k = 'unit'), 'rent', '2026-09-01', current_date, current_date, 1, auth.uid())$$,
  'Bills cannot be written directly', 'permission denied');

-- ------------------------------------------------------------ both sharers pay the same bill
select public.record_payment((select id from s9 where k = 'esha'), date '2026-10-03', 6000, 'upi', 'UPI-E1', '');
select test.ok((select paid = 6000 and outstanding = 4000 from public.charge_balances where charge_id = (select id from s9 where k = 'sep')),
  'Esha''s payment goes to the shared bill');

reset role;
select set_config('request.jwt.claim.sub', '88888888-8888-8888-8888-888888888888', false);
set role authenticated;
select test.ok((select count(*) = 1 from public.charges where id = (select id from s9 where k = 'sep')), 'Farid sees the shared bill');
select test.ok((select paid = 6000 and outstanding = 4000 from public.charge_balances where charge_id = (select id from s9 where k = 'sep')),
  'Farid sees the bill''s total paid and balance');
select test.ok((select count(*) = 0 from public.payments) and (select count(*) = 0 from public.payment_allocations),
  'Farid does not see Esha''s payment');
select test.ok((select unit_rent = 10000 from public.units where id = (select id from s9 where k = 'unit')), 'Tenant sees their unit''s rent');
select test.ok((select count(*) = 1 from public.units), 'Tenant sees no other unit');
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'payment-proofs', (select id from s9 where k = 'farid') || '/farid-upi.png', auth.uid()::text, '{"mimetype": "image/png", "size": 100000}';
insert into s9 select 'proof', public.submit_payment_proof((select id from s9 where k = 'farid') || '/farid-upi.png', 4000, date '2026-10-04', 'upi', 'UPI-F1', '',
  (select id from s9 where k = 'sep'));
select test.ok((select count(*) = 1 from public.payment_proofs where id = (select id from s9 where k = 'proof')), 'Farid sends proof for the shared bill');
select test.fails($$select public.edit_charge((select id from s9 where k = 'sep'), 1, '', current_date, 'cheaper')$$, 'Tenants cannot edit bills', 'only landlords');

reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.charge_balances where unit_id = (select id from s9 where k = 'unit')),
  'Someone from another room cannot see the shared bill');

reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select public.verify_payment_proof((select id from s9 where k = 'proof'));
select test.ok((select paid = 10000 and outstanding = 0 and payment_status = 'paid' from public.charge_balances where charge_id = (select id from s9 where k = 'sep')),
  'Farid''s verified proof completes the shared bill');
select test.ok((select count(distinct tenant_id) = 2 from public.payment_allocations where charge_id = (select id from s9 where k = 'sep')),
  'Landlord sees who paid what');
select test.ok((select count(*) = 1 from public.tenant_charges((select id from s9 where k = 'farid')) where charge_id = (select id from s9 where k = 'sep')),
  'The shared bill is listed on each sharer''s account');

-- ------------------------------------------------------------ edit and delete bills
select public.generate_rent_charges(date '2026-10-01');
insert into s9 select 'oct', id from public.charges where unit_id = (select id from s9 where k = 'unit') and billing_period = '2026-10-01';
select test.fails($$select public.edit_charge((select id from s9 where k = 'sep'), 9000, '', date '2026-10-05', 'Discount')$$,
  'A bill cannot be lowered below what is already paid', 'cannot be lower');
select test.fails($$select public.edit_charge((select id from s9 where k = 'oct'), 9500, '', date '2026-11-05', 'no')$$, 'Editing needs a reason', 'reason');
select public.edit_charge((select id from s9 where k = 'oct'), 9500, 'Room rent Oct 2026 (shared, fan broken)', date '2026-11-07', 'Discount for broken fan');
select test.ok((select amount = 9500 and due_date = '2026-11-07' and description like '%fan broken%'
                       and jsonb_array_length(calculation_snapshot -> 'edits') = 1
                       and (calculation_snapshot -> 'edits' -> 0 ->> 'old_amount')::numeric = 10000
                  from public.charges where id = (select id from s9 where k = 'oct')),
  'Landlord edits a bill; the old values are kept');
select test.ok((select count(*) >= 1 from public.reminder_candidates(31) where tenant_id = (select id from s9 where k = 'farid') and amount_due >= 9500),
  'Every current sharer is reminded about the unpaid shared bill');

reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.fails($$select public.edit_charge((select id from s9 where k = 'oct'), 1, '', current_date, 'mine now')$$, 'Another landlord cannot edit the bill', 'not found');
select test.fails($$select public.set_unit_rent((select id from s9 where k = 'unit'), 1)$$, 'Another landlord cannot change the unit rent', 'not found');

reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select public.void_charge((select id from s9 where k = 'oct'), 'Entered by mistake');
select test.ok((select status = 'void' from public.charges where id = (select id from s9 where k = 'oct')), 'Landlord deletes a wrong bill (kept as Void)');
select test.fails($$select public.void_charge((select id from s9 where k = 'sep'), 'oops')$$, 'A paid bill cannot be deleted', 'Reverse those payments first');
select public.generate_rent_charges(date '2026-10-01');
select test.ok((select count(*) = 1 from public.charges where unit_id = (select id from s9 where k = 'unit') and billing_period = '2026-10-01' and status = 'posted'),
  'A deleted month can be billed again');

-- ------------------------------------------------------------ part months
update public.occupancies set status = 'vacated', move_out_date = date '2026-11-11' where tenant_id = (select id from s9 where k = 'esha') and status = 'active';
select public.generate_rent_charges(date '2026-11-01');
insert into s9 select 'nov', id from public.charges where unit_id = (select id from s9 where k = 'unit') and billing_period = '2026-11-01';
select test.ok((select amount = 10000 from public.charges where id = (select id from s9 where k = 'nov')),
  'One sharer leaving does not change the unit''s rent while others still live there');
select test.ok((select (public.settlement_preview(o.id) ->> 'unpaid_total')::numeric = 0 from public.occupancies o
                  where o.tenant_id = (select id from s9 where k = 'esha')),
  'A sharer who leaves while others stay is not charged the room''s shared bills at settlement');
select public.record_payment((select id from s9 where k = 'farid'), date '2026-11-20', 10000, 'upi', 'UPI-F2', '',
  jsonb_build_array(jsonb_build_object('charge_id', (select id from s9 where k = 'nov'), 'amount', 10000)));
update public.occupancies set status = 'vacated', move_out_date = date '2026-11-21' where tenant_id = (select id from s9 where k = 'farid') and status = 'active';
select test.ok((select credited = 0 and outstanding = 0 from public.charge_balances where charge_id = (select id from s9 where k = 'nov'))
           and (select (p ->> 'rent_overpaid_total')::numeric = 3333.33 and (p ->> 'unpaid_total')::numeric = 10000
                  from (select public.settlement_preview(o.id) p from public.occupancies o where o.tenant_id = (select id from s9 where k = 'farid')) x),
  'Last sharer to leave: rent paid for the empty days (21-30 Nov) comes back, and the room''s unpaid October bill is settled');
-- Same check when the shared bill was not paid yet: the bill itself is reduced.
select public.generate_rent_charges(date '2026-11-01');
select test.ok((select count(*) = 1 from public.charges where unit_id = (select id from s9 where k = 'unit') and billing_period = '2026-11-01' and status = 'posted'),
  'No second November bill after everyone left');

-- ------------------------------------------------------------ switching an older unit
-- Room 2 already has per-tenant rent bills; setting a unit rent never adds a second bill for those months.
create temp table r2 as select c.billing_period from public.charges c join public.occupancies o on o.id = c.occupancy_id
  join public.units u on u.id = o.unit_id where u.label = 'Room 2' and c.charge_type = 'rent' and c.status = 'posted' limit 1;
select public.set_unit_rent((select id from public.units where label = 'Room 2'), 5000);
select public.generate_rent_charges((select billing_period from r2));
select test.ok((select count(*) = 0 from public.charges where unit_id = (select id from public.units where label = 'Room 2')),
  'Months already billed per tenant are not billed again for the unit');

reset role;
set role anon;
select test.fails($$select public.set_unit_rent(gen_random_uuid(), 100)$$, 'Anonymous users cannot set rent', 'permission denied');
select test.fails($$select * from public.charge_balances$$, 'Anonymous users cannot read bills', 'permission denied');
reset role;
\echo 'All unit rent and shared bill tests passed.'
