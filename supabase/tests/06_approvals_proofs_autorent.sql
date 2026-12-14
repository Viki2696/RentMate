-- Tests for the 2026-12-14 update: app-owner approval of landlords, landlord approval of
-- tenant logins, payment proofs, and rent billed in arrears automatically on the 1st.
-- Runs after 05. Landlord A (1111…) is the oldest account, so the app owner.
-- Bala (4444…) lives in Room 2 since 2026-09-01 at 4000, due day 5.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
-- From here on, new accounts start exactly as they would in the real app.
drop trigger zz_test_auto_approve on auth.users;

\set LA '''11111111-1111-1111-1111-111111111111'''
\set LB '''22222222-2222-2222-2222-222222222222'''
\set LC '''55555555-5555-5555-5555-555555555555'''
\set TC '''66666666-6666-6666-6666-666666666666'''

create temp table s6 as
  select (select id from public.tenants where full_name = 'Bala Tenant') as bala;
grant select on s6 to authenticated;
create temp table p6 (name text primary key, id uuid);
grant select, insert on p6 to authenticated;

select test.ok((select is_app_owner from public.profiles where id = :LA), 'Oldest landlord account is the app owner');
select test.ok((select not is_app_owner from public.profiles where id = :LB), 'Other landlords are not the app owner');
select test.ok((select bool_and(access_status = 'approved') from public.profiles), 'Accounts that existed before the update stay approved');

-- --------------------------------------------------------------- new landlord waits
insert into auth.users (id, email, raw_user_meta_data) values
  (:LC, 'landlord.c@example.test', '{"full_name":"Landlord C"}');
select test.ok((select role = 'landlord' and access_status = 'pending' and not is_app_owner from public.profiles where id = :LC),
  'A new landlord sign-up starts as pending');

select set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', false);
set role authenticated;
select test.ok((select access_status = 'pending' from public.profiles where id = auth.uid()), 'Pending landlord can see their own status');
select test.ok(not public.is_landlord(), 'Pending landlord is not treated as a landlord');
select test.fails($$insert into public.properties (name) values ('Sneaky House')$$,
  'Pending landlord cannot add a property', 'row-level security');
select test.fails($$select public.generate_rent_charges('2026-11-01')$$, 'Pending landlord cannot bill rent', 'only landlords');
select test.fails($$select * from public.owner_list_landlords()$$, 'Pending landlord cannot see the approval list', 'app owner');
select test.fails($$update public.profiles set access_status = 'approved' where id = auth.uid()$$,
  'Landlord cannot approve themselves', 'permission denied');

reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.fails($$select * from public.owner_list_landlords()$$, 'Other landlords cannot see the approval list', 'app owner');
select test.fails(format($$select public.owner_set_landlord_access(%L, 'approved')$$, '55555555-5555-5555-5555-555555555555'),
  'Other landlords cannot approve landlords', 'app owner');

reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.ok((select count(*) = 3 from public.owner_list_landlords()), 'App owner sees every landlord account');
select test.ok((select l.access_status = 'pending' and l.email = 'landlord.c@example.test'
                  from public.owner_list_landlords() l where l.id = :LC),
  'App owner sees the pending sign-up with its email');
select test.fails(format($$select public.owner_set_landlord_access(%L, 'rejected')$$, '11111111-1111-1111-1111-111111111111'),
  'App owner cannot lock themselves out', 'your own access');
select test.fails(format($$select public.owner_set_landlord_access(%L, 'approved')$$, '44444444-4444-4444-4444-444444444444'),
  'Tenant accounts are not landlord accounts', 'not found');
select public.owner_set_landlord_access(:LC, 'approved');

reset role;
select set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', false);
set role authenticated;
select test.ok(public.is_landlord(), 'Approved landlord can now work');
insert into public.properties (name) values ('C House');
select test.ok((select count(*) = 1 from public.properties), 'Approved landlord sees only their own property');

-- Rejecting (or later blocking) a landlord cuts off all access to their data.
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select public.owner_set_landlord_access(:LC, 'rejected');
reset role;
select set_config('request.jwt.claim.sub', '55555555-5555-5555-5555-555555555555', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.properties), 'Blocked landlord can no longer read their data');
reset role;
select test.ok((select count(*) = 1 from audit_logs where entity_type = 'profiles' and entity_id = :LC::uuid and action = 'update'
                  and after_data ->> 'access_status' = 'rejected'), 'Landlord approvals are in the audit log');

-- ---------------------------------------------------------------- tenant login waits
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
insert into public.tenants (full_name, phone, email) values ('Divya Tenant', '9000000099', 'divya@example.test');
create temp table divya_inv as
  select token from public.create_tenant_invitation((select id from public.tenants where full_name = 'Divya Tenant'), 'divya@example.test');
reset role;
insert into auth.users (id, email, raw_user_meta_data)
  select :TC, 'divya@example.test', jsonb_build_object('invite_token', token) from divya_inv;
select test.ok((select login_status = 'pending' and auth_user_id = :TC from public.tenants where full_name = 'Divya Tenant'),
  'Tenant who signs up with the invite link waits for the landlord');

select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
set role authenticated;
select test.ok(public.my_tenant_id() is null, 'Pending tenant is not linked yet');
select test.ok((select count(*) = 1 and bool_and(login_status = 'pending') from public.tenants), 'Pending tenant can see only their own waiting status');
select test.ok((select count(*) = 0 from public.charges) and (select count(*) = 0 from public.occupancies),
  'Pending tenant sees no bills or tenancy');
select test.fails($$select public.create_my_ticket('plumbing', 'Tap', '')$$, 'Pending tenant cannot raise requests');

reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.fails($$select public.set_tenant_login_access((select id from public.tenants where full_name = 'Divya Tenant'), 'approved')$$,
  'Another landlord cannot approve my tenant', 'not created a login');
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.fails($$select public.set_tenant_login_access((select id from public.tenants where full_name = 'Divya Tenant'), 'maybe')$$,
  'Only approve or reject', 'approve or reject');
select public.set_tenant_login_access((select id from public.tenants where full_name = 'Divya Tenant'), 'approved');
reset role;
select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
set role authenticated;
select test.ok(public.my_tenant_id() = (select id from public.tenants where full_name = 'Divya Tenant'), 'Approved tenant gets their dashboard');

-- ------------------------------------------------- rent in arrears, created on the 1st
reset role;
set role authenticated;
select test.fails($$select public.generate_monthly_rent_for_all()$$, 'Users cannot run the monthly job themselves', 'permission denied');
reset role;
create temp table autorun as select public.generate_monthly_rent_for_all() as n;
select test.ok((select n >= 1 from autorun), 'Monthly job bills last month''s rent');
select test.ok((select c.due_date = public.month_start((now() at time zone 'Asia/Kolkata')::date) + 4
                  from public.charges c, s6 where c.tenant_id = s6.bala and c.charge_type = 'rent' and c.status = 'posted'
                   and c.billing_period = public.month_start(public.month_start((now() at time zone 'Asia/Kolkata')::date) - 1)),
  'Last month''s rent is due on the 5th of this month');
select test.ok(public.generate_monthly_rent_for_all() = 0, 'Running the monthly job twice creates nothing new');
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.fails(format($$select public.generate_rent_charges(%L)$$, (now() + interval '1 month')::date),
  'Future months cannot be billed by hand', 'future months');

create temp table extra as select public.add_charge(
    (select o.id from public.occupancies o, s6 where o.tenant_id = s6.bala and o.status = 'active'),
    'other', public.month_start(public.month_start((now() at time zone 'Asia/Kolkata')::date) - 1), 500, 'Extra guests') as id;
select test.ok((select c.due_date = public.month_start((now() at time zone 'Asia/Kolkata')::date) + 4
                  from public.charges c where c.id = (select id from extra)),
  'Extra charge for last month (extra guests) is also due on the 5th of this month');

-- ------------------------------------------------------------------- payment proofs
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'payment-proofs', bala || '/upi1.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 200000}' from s6;
select test.fails($$insert into storage.objects (bucket_id, name, owner_id) values ('payment-proofs', '33333333-3333-3333-3333-333333333333/x.jpg', auth.uid()::text)$$,
  'Tenant cannot upload into another tenant''s folder', 'row-level security');
create temp table rentbill as
  select c.id from public.charges c, s6 where c.tenant_id = s6.bala and c.charge_type = 'rent' and c.status = 'posted'
   and c.billing_period = public.month_start(public.month_start((now() at time zone 'Asia/Kolkata')::date) - 1);
grant select on rentbill to authenticated;
insert into p6 select 'good', public.submit_payment_proof((select bala || '/upi1.jpg' from s6), 4000, (now() at time zone 'Asia/Kolkata')::date,
  'upi', 'UPI 1234', 'Paid via GPay', (select id from rentbill));
select test.ok((select status = 'pending' and owner_id = :LA and amount = 4000 from public.payment_proofs where id = (select id from p6 where name = 'good')),
  'Tenant sends a payment screenshot for their bill');
select test.fails($$select public.submit_payment_proof((select bala || '/upi1.jpg' from s6), 4000, current_date + 30, 'upi')$$,
  'Proof date cannot be in the future', 'future');
select test.fails($$select public.submit_payment_proof((select bala || '/missing.jpg' from s6), 100, current_date - 1, 'upi')$$,
  'Proof needs an uploaded screenshot', 'not found');
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'payment-proofs', bala || '/doc.pdf', auth.uid()::text, '{"mimetype": "application/pdf", "size": 2000}' from s6;
select test.fails($$select public.submit_payment_proof((select bala || '/doc.pdf' from s6), 100, current_date - 1, 'upi')$$,
  'Only images are accepted as proof', 'images');
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'payment-proofs', bala || '/upi2.png', auth.uid()::text, '{"mimetype": "image/png", "size": 100000}' from s6;
insert into p6 select 'bad', public.submit_payment_proof((select bala || '/upi2.png' from s6), 500, current_date - 1, 'cash');
select test.fails($$update public.payment_proofs set status = 'verified'$$, 'Tenant cannot mark their own proof verified', 'permission denied');

-- Other people cannot see it.
reset role;
select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.payment_proofs), 'Another tenant cannot see the proof');
select test.ok((select count(*) = 0 from storage.objects where bucket_id = 'payment-proofs'), 'Another tenant cannot open the screenshot');
reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.payment_proofs), 'Another landlord cannot see the proof');
select test.ok((select count(*) = 0 from storage.objects where bucket_id = 'payment-proofs'), 'Another landlord cannot open the screenshot');
select test.fails($$select public.verify_payment_proof((select id from p6 where name = 'good'))$$, 'Another landlord cannot verify it', 'not found');

-- The landlord checks it.
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.ok((select count(*) = 2 from public.payment_proofs where status = 'pending'), 'Landlord sees the proofs waiting for them');
select test.ok((select count(*) >= 2 from storage.objects where bucket_id = 'payment-proofs'), 'Landlord can open the screenshots');
create temp table verified as select public.verify_payment_proof((select id from p6 where name = 'good')) as payment_id;
select test.ok((select p.amount = 4000 and p.method = 'upi' and p.reference = 'UPI 1234' and p.status = 'recorded'
                  from public.payments p where p.id = (select payment_id from verified)),
  'Verifying records the payment with a receipt');
select test.ok((select b.outstanding = 0 from public.charge_balances b where b.charge_id = (select id from rentbill)),
  'The bill the tenant picked is now paid');
select test.ok((select status = 'verified' and payment_id = (select payment_id from verified) from public.payment_proofs
                 where id = (select id from p6 where name = 'good')), 'Proof is marked verified and linked to the payment');
select test.fails($$select public.verify_payment_proof((select id from p6 where name = 'good'))$$, 'A proof can be verified only once', 'already checked');
select test.fails($$select public.reject_payment_proof((select id from p6 where name = 'bad'), 'no')$$, 'Rejecting needs a reason', 'why');
select public.reject_payment_proof((select id from p6 where name = 'bad'), 'No such cash payment received');
select test.ok((select status = 'rejected' and review_note like 'No such%' from public.payment_proofs where id = (select id from p6 where name = 'bad')),
  'Rejected proof keeps the reason for the tenant');

reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select count(*) = 2 and count(*) filter (where status = 'rejected' and review_note <> '') = 1 from public.payment_proofs),
  'Tenant sees the outcome and the reason');

-- A blocked tenant can do nothing.
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select public.set_tenant_login_access((select bala from s6), 'rejected');
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.payment_proofs) and (select count(*) = 0 from public.charges),
  'Blocked tenant loses access to bills and proofs');
select test.fails($$select public.submit_payment_proof((select bala || '/upi2.png' from s6), 1, current_date, 'cash')$$,
  'Blocked tenant cannot send proofs', 'only tenants');
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select public.set_tenant_login_access((select bala from s6), 'approved');

reset role;
set role anon;
select test.fails($$select * from public.owner_list_landlords()$$, 'Anonymous users cannot list landlords', 'permission denied');
reset role;
\echo 'All approval, payment proof and monthly rent tests passed.'
