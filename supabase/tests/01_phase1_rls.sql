-- Phase 1 security and business-rule tests (AC-01 .. AC-07).
-- Run with scripts/test-db.sh. Uses two unrelated landlords (A, B) and two tenants.
\set ON_ERROR_STOP on
\set QUIET on

create schema test;
grant usage on schema test to authenticated, anon;

create function test.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception 'FAIL: %', label; end if;
  raise notice 'PASS: %', label;
end $$;

create function test.fails(stmt text, label text, expect text default null) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if expect is not null and position(lower(expect) in lower(sqlerrm)) = 0 then
      raise exception 'FAIL: % (wrong error: %)', label, sqlerrm;
    end if;
    raise notice 'PASS: % (rejected: %)', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL: % (statement was allowed)', label;
end $$;

-- Rows affected by an UPDATE (RLS silently filters rows, so 0 = blocked).
create function test.affected(stmt text) returns int language plpgsql as $$
declare n int;
begin
  execute stmt;
  get diagnostics n = row_count;
  return n;
end $$;

grant execute on all functions in schema test to authenticated, anon;

-- Accounts created by the Phase 1-5 tests are approved straight away, so those tests keep
-- testing what they were written for. 06_approvals_proofs_autorent.sql removes this
-- shortcut and tests the approval rules themselves.
create function test.auto_approve() returns trigger language plpgsql as $$
begin
  update public.profiles set access_status = 'approved' where id = new.id;
  update public.tenants set login_status = 'approved' where auth_user_id = new.id;
  return new;
end $$;
create trigger zz_test_auto_approve after insert on auth.users
  for each row execute function test.auto_approve();

\set LA  '''11111111-1111-1111-1111-111111111111'''
\set LB  '''22222222-2222-2222-2222-222222222222'''
\set TA  '''33333333-3333-3333-3333-333333333333'''
\set TB  '''44444444-4444-4444-4444-444444444444'''


-- ---------------------------------------------------------------- AC-01 signup
insert into auth.users (id, email, raw_user_meta_data) values
  (:LA, 'landlord.a@example.test', '{"full_name":"Landlord A","phone":"9000000001"}'),
  (:LB, 'landlord.b@example.test', '{"full_name":"Landlord B","role":"tenant"}');

select test.ok((select role = 'landlord' from public.profiles where id = :LA), 'AC-01 landlord signup creates landlord profile');
select test.ok((select role = 'landlord' from public.profiles where id = :LB), 'AC-01 client metadata "role" is ignored');

-- Landlord A data -------------------------------------------------------------
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;

select test.fails($$update public.profiles set role = 'tenant' where id = auth.uid()$$,
  'AC-01 landlord cannot change own role', 'permission denied');

insert into public.properties (name, address) values ('House 1', 'MG Road');
insert into public.units (property_id, label, max_occupants)
  select id, 'Room 1', 2 from public.properties where name = 'House 1';
insert into public.units (property_id, label, max_occupants)
  select id, 'Room 2', 1 from public.properties where name = 'House 1';
select test.ok((select count(*) = 2 from public.units), 'AC-03 landlord creates multiple units in a property');

insert into public.tenants (full_name, phone) values
  ('Asha Tenant', '9000000011'), ('Bala Tenant', '9000000012'), ('Chitra Tenant', '9000000013');

select test.fails($$insert into public.tenants (full_name) values ('No Phone')$$,
  'FR-005 tenant phone is required');

select test.fails($$insert into public.properties (owner_id, name) values ('22222222-2222-2222-2222-222222222222', 'Sneaky')$$,
  'Landlord cannot create a property for someone else', 'permission denied');

-- ---------------------------------------------------------------- AC-04 capacity
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
  select u.id, t.id, date '2026-01-01', 4000, 5, 8000
    from public.units u, public.tenants t where u.label = 'Room 1' and t.full_name = 'Asha Tenant';
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
  select u.id, t.id, date '2026-02-01', 3500, 5, 7000
    from public.units u, public.tenants t where u.label = 'Room 1' and t.full_name = 'Bala Tenant';
select test.ok((select count(*) = 2 from public.occupancies where status = 'active'),
  'AC-04 two tenants share a unit with capacity 2');

select test.fails($$insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  select u.id, t.id, date '2026-03-01', 3000, 5 from public.units u, public.tenants t
   where u.label = 'Room 1' and t.full_name = 'Chitra Tenant'$$,
  'AC-04 third tenant rejected when capacity is 2', 'full');

select test.fails($$update public.units set max_occupants = 1 where label = 'Room 1'$$,
  'Capacity cannot drop below current occupants', 'capacity');

-- ---------------------------------------------------------------- AC-05 overlap
select test.fails($$insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  select u.id, t.id, date '2026-06-01', 3000, 5 from public.units u, public.tenants t
   where u.label = 'Room 2' and t.full_name = 'Asha Tenant'$$,
  'AC-05 same tenant cannot hold two overlapping stays', 'occupancies_no_tenant_overlap');

-- ---------------------------------------------------------------- AC-06 move-out
update public.occupancies set status = 'vacated', move_out_date = date '2026-06-30'
 where tenant_id = (select id from public.tenants where full_name = 'Asha Tenant');
select test.ok((select count(*) = 1 from public.occupancies where status = 'vacated' and move_out_date = '2026-06-30'),
  'AC-06 move-out sets date and status, record kept');

select test.fails($$update public.occupancies set status = 'vacated', move_out_date = date '2025-12-01'
  where tenant_id = (select id from public.tenants where full_name = 'Bala Tenant')$$,
  'Move-out date cannot be before move-in');

select test.fails($$update public.occupancies set agreed_rent = 1 where status = 'vacated'$$,
  'Vacated tenancy terms are locked', 'locked');

select test.fails($$update public.occupancies set status = 'active', move_out_date = null where status = 'vacated'$$,
  'Vacated tenancy cannot be reopened', 'reopened');

-- Same-day room change is allowed (move-out day is exclusive).
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  select u.id, t.id, date '2026-06-30', 4200, 5 from public.units u, public.tenants t
   where u.label = 'Room 2' and t.full_name = 'Asha Tenant';
select test.ok((select count(*) = 2 from public.occupancies o join public.tenants t on t.id = o.tenant_id
                 where t.full_name = 'Asha Tenant'), 'AC-06 tenant history keeps both stays');

select test.fails($$delete from public.occupancies$$, 'History cannot be deleted', 'permission denied');
select test.fails($$delete from public.tenants$$, 'Tenants cannot be deleted', 'permission denied');
select test.fails($$update public.tenants set status = 'archived' where full_name = 'Asha Tenant'$$,
  'Tenant with active stay cannot be archived', 'move this tenant out');

-- Snapshot: changing unit default rent does not touch agreed rent.
update public.units set default_rent = 9999 where label = 'Room 2';
select test.ok((select agreed_rent = 4200 from public.occupancies where status = 'active'
                 and tenant_id = (select id from public.tenants where full_name = 'Asha Tenant')),
  'Rent terms are snapshotted on the tenancy');

-- Invite Asha (tenant A) and Bala (tenant B).
create temp table invite_tokens (who text, token text);
grant all on invite_tokens to authenticated;
insert into invite_tokens
  select 'asha', token from public.create_tenant_invitation(
    (select id from public.tenants where full_name = 'Asha Tenant'), 'asha@example.test');
insert into invite_tokens
  select 'bala', token from public.create_tenant_invitation(
    (select id from public.tenants where full_name = 'Bala Tenant'), 'bala@example.test');
select test.ok((select count(*) = 2 from public.tenant_invitations where accepted_at is null),
  'FR-006 landlord can invite tenants');
select test.ok((select bool_and(token_hash <> t.token) from public.tenant_invitations, invite_tokens t),
  'Invite tokens are stored only as hashes');

-- ---------------------------------------------------------------- AC-02 landlord isolation
reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;

insert into public.properties (name) values ('B House');
select test.ok((select count(*) = 1 from public.properties), 'AC-02 landlord B sees only own property');
select test.ok((select count(*) = 0 from public.units), 'AC-02 landlord B sees no units of A');
select test.ok((select count(*) = 0 from public.tenants), 'AC-02 landlord B sees no tenants of A');
select test.ok((select count(*) = 0 from public.occupancies), 'AC-02 landlord B sees no tenancies of A');
select test.ok((select count(*) = 0 from public.audit_logs where owner_id <> auth.uid()), 'AC-02 landlord B sees no audit rows of A');
select test.ok((select count(*) = 0 from public.tenant_invitations), 'AC-02 landlord B sees no invitations of A');

reset role;
create temp table a_ids as
  select (select id from public.properties where name = 'House 1') as property_id,
         (select id from public.units where label = 'Room 2') as unit_id,
         (select id from public.tenants where full_name = 'Chitra Tenant') as tenant_id;
grant select on a_ids to authenticated;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;

select test.ok(test.affected(format($$update public.properties set name = 'Hacked' where id = %L$$,
  (select property_id from a_ids))) = 0, 'AC-02 landlord B cannot update A''s property by id');
select test.fails(format($$insert into public.units (property_id, label) values (%L, 'B unit')$$,
  (select property_id from a_ids)), 'AC-02 landlord B cannot add a unit to A''s property', 'not found');
select test.fails(format($$insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  values (%L, %L, date '2026-07-01', 1, 1)$$, (select unit_id from a_ids), (select tenant_id from a_ids)),
  'AC-02 landlord B cannot assign A''s tenant to A''s unit');
select test.fails(format($$select public.create_tenant_invitation(%L, 'x@example.test')$$,
  (select tenant_id from a_ids)), 'AC-02 landlord B cannot invite A''s tenant', 'not found');

-- ---------------------------------------------------------------- tenant signup
reset role;
select test.fails($$insert into auth.users (email, raw_user_meta_data) values
  ('wrong@example.test', jsonb_build_object('invite_token', (select token from invite_tokens where who = 'asha')))$$,
  'Invite cannot be used with a different email', 'invalid');
select test.fails($$insert into auth.users (email, raw_user_meta_data) values
  ('asha@example.test', '{"invite_token":"forged-token"}')$$,
  'Forged invite token rejected', 'invalid');

insert into auth.users (id, email, raw_user_meta_data)
  select :TA, 'asha@example.test', jsonb_build_object('invite_token', token) from invite_tokens where who = 'asha';
insert into auth.users (id, email, raw_user_meta_data)
  select :TB, 'bala@example.test', jsonb_build_object('invite_token', token) from invite_tokens where who = 'bala';

select test.ok((select role = 'tenant' from public.profiles where id = :TA), 'Invited signup gets tenant role');
select test.ok((select auth_user_id = :TA from public.tenants where full_name = 'Asha Tenant'),
  'FR-006 tenant login linked to exactly the invited profile');
select test.fails($$insert into auth.users (email, raw_user_meta_data) values
  ('asha2@example.test', jsonb_build_object('invite_token', (select token from invite_tokens where who = 'asha')))$$,
  'Invite token cannot be reused', 'invalid');

-- ---------------------------------------------------------------- AC-07 tenant isolation
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
set role authenticated;

select test.ok((select count(*) = 1 from public.tenants), 'AC-07 tenant A sees only own tenant profile');
select test.ok((select full_name = 'Asha Tenant' from public.tenants), 'AC-07 ... and it is their own');
select test.ok((select count(*) = 2 from public.occupancies), 'AC-07 tenant A sees own stay history (2)');
select test.ok((select count(*) = 0 from public.occupancies o where o.tenant_id <> public.my_tenant_id()),
  'AC-07 tenant A cannot see roommate''s tenancy');
select test.ok((select count(*) = 2 from public.units), 'AC-07 tenant A sees only units they lived in');
select test.ok((select count(*) = 1 from public.properties), 'AC-07 tenant A sees only their property');
select test.ok((select count(*) = 0 from public.tenant_invitations), 'Tenant sees no invitations');
select test.ok((select count(*) = 0 from public.audit_logs), 'Tenant sees no audit log');
select test.ok((select count(*) = 1 from public.get_my_landlord_contacts()), 'Tenant can see landlord contact');

select test.ok(test.affected($$update public.occupancies set agreed_rent = 1$$) = 0,
  'Tenant cannot change rent');
select test.fails($$update public.profiles set role = 'landlord' where id = auth.uid()$$,
  'Tenant cannot self-escalate to landlord', 'permission denied');
select test.fails($$update public.tenants set auth_user_id = auth.uid()$$,
  'Tenant cannot relink login', 'permission denied');
select test.fails($$insert into public.properties (name) values ('Tenant property')$$,
  'Tenant cannot create properties', 'row-level security');
select test.fails($$select public.create_tenant_invitation(public.my_tenant_id(), 'x@example.test')$$,
  'Tenant cannot create invitations', 'only landlords');

select public.update_my_contact('9111111111', 'Mother', '9222222222');
select test.ok((select phone = '9111111111' from public.tenants), 'Tenant can update own contact details');

reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select count(*) = 1 from public.tenants where full_name = 'Bala Tenant'), 'AC-07 tenant B sees own profile');
select test.ok((select count(*) = 0 from public.tenants where full_name = 'Asha Tenant'), 'AC-07 tenant B cannot see tenant A');
select test.ok((select count(*) = 1 from public.units), 'AC-07 tenant B sees only shared Room 1');

-- ---------------------------------------------------------------- anon
reset role;
select set_config('request.jwt.claim.sub', '', false);
set role anon;
select test.fails($$select * from public.properties$$, 'Anonymous users cannot read properties', 'permission denied');
select test.fails($$select * from public.tenants$$, 'Anonymous users cannot read tenants', 'permission denied');
select test.ok((select count(*) = 0 from public.get_invitation_preview('nope')), 'Invite preview reveals nothing without a valid token');

-- ---------------------------------------------------------------- audit
reset role;
select test.ok((select count(*) > 0 from public.audit_logs where entity_type = 'occupancies' and actor_id = :LA),
  'FR-018 occupancy changes are audited with actor');
\echo 'All Phase 1 database tests passed.'
