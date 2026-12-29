-- Tests for the 2026-12-29 update: editing and deleting a tenant's deposit.
-- Landlord A (1111…), landlord B (2222…). Runs after 11.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s12 (k text primary key, id uuid);
grant select, insert on s12 to authenticated;
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
insert into public.properties (name) values ('Deposit House');
insert into public.units (property_id, label, max_occupants) select id, 'D1', 1 from public.properties where name = 'Deposit House';
insert into public.tenants (full_name, phone) values ('Divya Deposit', '9000000301');
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
  select (select id from public.units where label = 'D1'), id, date '2026-11-01', 0, 5, 5000 from public.tenants where full_name = 'Divya Deposit';
insert into s12 select 'occ', o.id from public.occupancies o join public.tenants t on t.id = o.tenant_id where t.full_name = 'Divya Deposit';
insert into s12 select 'dep', public.record_deposit((select id from s12 where k = 'occ'), 'received', 500, date '2026-11-01', 'cash', 'R1', 'first');

-- ------------------------------------------------------------ agreed amount
update public.occupancies set deposit_agreed = 6000 where id = (select id from s12 where k = 'occ');
select test.ok((select deposit_agreed = 6000 and held = 500 from public.deposit_balances where occupancy_id = (select id from s12 where k = 'occ')),
  'Agreed deposit can be edited; the money held does not change');
update public.occupancies set deposit_agreed = 0 where id = (select id from s12 where k = 'occ');
select test.ok((select deposit_agreed = 0 and held = 500 from public.deposit_balances where occupancy_id = (select id from s12 where k = 'occ')), 'Agreed deposit can be removed');

-- ------------------------------------------------------------ editing an entry
select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 5000, date '2026-11-02', 'upi', 'R2', 'typed wrong', 'Missed a zero');
select test.ok((select held = 5000 and received = 5000 from public.deposit_balances where occupancy_id = (select id from s12 where k = 'occ')), 'Edited amount counts towards the deposit held');
select test.ok((select transaction_date = '2026-11-02' and method = 'upi' and reference = 'R2' and reason = 'typed wrong'
                   and jsonb_array_length(edits) = 1 and edits #>> '{0,old_amount}' = '500.00' and edits #>> '{0,old_date}' = '2026-11-01' and edits #>> '{0,reason}' = 'Missed a zero'
                  from public.deposit_transactions where id = (select id from s12 where k = 'dep')), 'The entry keeps its old amount, old date and the reason');
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 10, date '2026-11-02', 'upi', '', '', ' ')$$, 'Editing needs a reason', 'reason');
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 0, date '2026-11-02', 'upi', '', '', 'mistake')$$, 'Edited amount must be more than zero', 'more than zero');
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 10, current_date + 5, 'upi', '', '', 'mistake')$$, 'Edited date cannot be in the future', 'future');
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'refund', 10, date '2026-11-02', 'upi', '', '', 'mistake')$$, 'An entry cannot be turned into a refund', 'only deposits received');
select test.fails($$update public.deposit_transactions set amount = 1$$, 'Entries still cannot be changed directly', 'permission denied');
select test.fails($$delete from public.deposit_transactions$$, 'Entries still cannot be erased directly', 'permission denied');

-- ------------------------------------------------------------ who may edit
reset role; select test.become('22222222-2222-2222-2222-222222222222'); set role authenticated;
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 10, date '2026-11-02', 'upi', '', '', 'mistake')$$, 'Another landlord cannot edit the deposit', 'not found');
update public.occupancies set deposit_agreed = 1 where id = (select id from s12 where k = 'occ');
reset role; select test.become('44444444-4444-4444-4444-444444444444'); set role authenticated;
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 10, date '2026-11-02', 'upi', '', '', 'mistake')$$, 'A tenant cannot edit a deposit', 'only landlords');
reset role; set role anon;
select test.fails($$select public.edit_deposit_transaction(gen_random_uuid(), 'received', 10, date '2026-11-02', 'upi', '', '', 'mistake')$$, 'Signed-out visitors cannot edit a deposit', 'permission denied');
reset role;
select test.ok((select deposit_agreed = 0 from public.occupancies where id = (select id from s12 where k = 'occ')), 'Another landlord cannot change the agreed amount');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
  values ('aaaaaaaa-0000-0000-0000-000000000013', 'dep-manager@example.test', '{"full_name":"Dep Manager"}', now());
update public.profiles set role = 'manager', access_status = 'approved' where id = 'aaaaaaaa-0000-0000-0000-000000000013';
insert into public.managers (owner_id, user_id, full_name, email, status) values ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000013', 'Dep Manager', 'dep-manager@example.test', 'active');
select test.become('aaaaaaaa-0000-0000-0000-000000000013'); set role authenticated;
select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 5500, date '2026-11-02', 'upi', '', '', 'Counted again');
select test.ok((select amount = 5500 and jsonb_array_length(edits) = 2 from public.deposit_transactions where id = (select id from s12 where k = 'dep')), 'A manager can edit their landlord''s deposits');
reset role;
select test.ok((select actor_id = 'aaaaaaaa-0000-0000-0000-000000000013' from public.audit_logs where entity_id = (select id from s12 where k = 'dep') and action = 'update' and after_data ->> 'amount' = '5500.00'),
  'The change history records who edited');

-- ------------------------------------------------------------ deleting an entry
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select public.reverse_deposit_transaction((select id from s12 where k = 'dep'), 'Entered twice');
select test.ok((select held = 0 from public.deposit_balances where occupancy_id = (select id from s12 where k = 'occ')), 'A deleted entry no longer counts');
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep'), 'received', 10, date '2026-11-02', 'upi', '', '', 'mistake')$$, 'A deleted entry cannot be edited', 'deleted deposit');

-- ------------------------------------------------------------ after move-out, and after settlement
insert into s12 select 'dep2', public.record_deposit((select id from s12 where k = 'occ'), 'received', 4000, date '2026-11-03', 'cash');
update public.occupancies set status = 'vacated', move_out_date = date '2026-12-01' where id = (select id from s12 where k = 'occ');
select test.fails($$update public.occupancies set deposit_agreed = 9 where id = (select id from s12 where k = 'occ')$$, 'Agreed amount is locked after move-out', 'locked');
select public.edit_deposit_transaction((select id from s12 where k = 'dep2'), 'received', 4200, date '2026-11-03', 'cash', '', '', 'Receipt says 4200');
select test.ok((select (public.settlement_preview((select id from s12 where k = 'occ')) ->> 'refund_due')::numeric = 4200), 'After move-out a wrong entry can still be fixed, and the refund follows');
select public.approve_settlement((select id from s12 where k = 'occ'));
select test.fails($$select public.edit_deposit_transaction((select id from s12 where k = 'dep2'), 'received', 10, date '2026-11-02', 'upi', '', '', 'mistake')$$, 'Nothing can be edited after settlement', 'already been settled');
reset role;
\echo 'All deposit editing tests passed.'
