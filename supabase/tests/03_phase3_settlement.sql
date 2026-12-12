-- Phase 3 move-out settlement tests (BRD 5.4, FR-017, AC-10).
-- Runs after 02_phase2_ledger.sql in the same database and reuses its data:
--   Bala:   Room 1 from Feb 1 (rent 3500), unpaid June 1500 + July 3000.
--   Chitra: Room 1 21-25 Jul (vacated), unpaid 387.10, no deposit.
--   Asha:   Room 2 from Jun 30 (rent 4200), with open electricity and water meters.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s3 as
  select (select id from public.tenants where full_name = 'Asha Tenant') as asha,
         (select id from public.tenants where full_name = 'Bala Tenant') as bala,
         (select id from public.tenants where full_name = 'Chitra Tenant') as chitra,
         (select o.id from public.occupancies o join public.tenants t on t.id = o.tenant_id
           where t.full_name = 'Bala Tenant') as bala_occ,
         (select o.id from public.occupancies o join public.tenants t on t.id = o.tenant_id
           where t.full_name = 'Chitra Tenant') as chitra_occ,
         (select o.id from public.occupancies o join public.tenants t on t.id = o.tenant_id
           where t.full_name = 'Asha Tenant' and o.status = 'active') as asha_occ;
grant select on s3 to authenticated;

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;

-- ------------------------------------------------------------ before move-out
select public.record_deposit((select bala_occ from s3), 'received', 7000, date '2026-02-01', 'cash', 'R-7', '');
select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'cleaning', 500, 'Deep clean')$$,
  'Deductions only after the move-out is recorded', 'move-out');
select test.fails($$select public.approve_settlement((select bala_occ from s3))$$,
  'Cannot settle an active tenancy', 'move-out');

-- ------------------------------------------------------------ Bala: refund case
update public.occupancies set status = 'vacated', move_out_date = date '2026-07-31' where id = (select bala_occ from s3);

select test.ok((select (p ->> 'deposit_held')::numeric = 7000 and (p ->> 'unpaid_total')::numeric = 4500
                   and (p ->> 'net')::numeric = 2500 and (p ->> 'refund_due')::numeric = 2500
                   and jsonb_array_length(p -> 'unpaid_charges') = 2
                 from (select public.settlement_preview((select bala_occ from s3)) p) x),
  'Preview: held 7000 - unpaid 4500 = refund 2500');

select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'applied_to_dues', 100, 'Rent')$$,
  'Unpaid bills cannot be entered again as a deduction (no double counting)', 'automatically');
select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'damage', 0, 'Broken tap')$$,
  'Deduction must be more than zero', 'more than zero');
select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'damage', 10.555, 'Broken tap')$$,
  'Deduction keeps 2 decimals', 'decimals');
select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'damage', 100, ' ')$$,
  'Deduction needs a reason', 'reason');

select public.add_settlement_deduction((select bala_occ from s3), 'cleaning', 600, 'Deep cleaning of room', 'Photo 1, cleaner bill');
create temp table wd as
  select public.add_settlement_deduction((select bala_occ from s3), 'damage', 900, 'Broken window') as id;
grant select on wd to authenticated;
select test.ok((select (public.settlement_preview((select bala_occ from s3)) ->> 'net')::numeric = 1000),
  'Preview updates with deductions: 7000 - 4500 - 600 - 900 = 1000');
select public.withdraw_settlement_deduction((select id from wd));
select test.ok((select (public.settlement_preview((select bala_occ from s3)) ->> 'net')::numeric = 1900),
  'Withdrawn deduction leaves the preview: net 1900');
select test.fails($$select public.withdraw_settlement_deduction((select id from wd))$$,
  'A deduction cannot be withdrawn twice', 'not found');

-- Tenant view before approval
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select (public.settlement_preview((select bala_occ from s3)) ->> 'net')::numeric = 1900),
  'Tenant sees own settlement preview');
select test.ok((select count(*) = 2 from public.settlement_deductions), 'Tenant sees proposed and withdrawn deductions');
select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'other', 1, 'Nope')$$,
  'Tenant cannot add deductions', 'only landlords');
select test.fails($$select public.approve_settlement((select bala_occ from s3))$$,
  'Tenant cannot approve the settlement', 'only landlords');
select test.fails($$select public.settlement_preview((select chitra_occ from s3))$$,
  'Tenant cannot preview another tenant''s settlement', 'not found');

reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.fails($$select public.settlement_preview((select bala_occ from s3))$$,
  'AC-02 landlord B cannot preview A''s settlement', 'not found');
select test.fails($$select public.approve_settlement((select bala_occ from s3))$$,
  'AC-02 landlord B cannot approve A''s settlement', 'not found');
select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'damage', 100, 'Sabotage')$$,
  'AC-02 landlord B cannot add deductions to A''s tenancy', 'not found');

reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;

create temp table st_b as select public.approve_settlement((select bala_occ from s3), 'Keys returned') as id;
grant select on st_b to authenticated;
select test.ok((select deposit_held = 7000 and unpaid_dues = 4500 and deductions_total = 600 and applied_to_dues = 4500
                   and extra_charged = 0 and refund_due = 1900 and tenant_payable = 0 and net = 1900
                   and status = 'refund_pending'
                 from public.settlements where id = (select id from st_b)),
  'AC-10 settlement: deposit pays 4500 dues, 600 cleaning, refund 1900');
select test.ok((select coalesce(sum(outstanding), 0) = 0 from public.charge_balances where occupancy_id = (select bala_occ from s3)),
  'Unpaid bills are marked paid by the deposit');
select test.ok((select held = 1900 and deducted = 5100 from public.deposit_balances where occupancy_id = (select bala_occ from s3)),
  'Deposit ledger: 4500 applied + 600 cleaning, 1900 still held');
select test.ok((select count(*) = 1 from public.payments where payer_tenant_id = (select bala from s3) and source = 'deposit' and amount = 4500),
  'One deposit payment covers the bills');
select test.fails($$select public.reverse_payment((select id from public.payments where source = 'deposit' limit 1), 'Undo')$$,
  'The deposit payment cannot be reversed like a normal payment', 'settlement');
select test.ok((select collected = 0 from public.landlord_month_summary(((now() at time zone 'Asia/Kolkata')::date))),
  'Deposit applied to bills is not counted as new money collected');

select test.fails($$select public.approve_settlement((select bala_occ from s3))$$, 'Cannot settle twice', 'already been settled');
select test.fails($$select public.add_settlement_deduction((select bala_occ from s3), 'damage', 100, 'Late find')$$,
  'No new deductions after approval', 'already been settled');
select test.fails(format($$select public.record_deposit(%L, 'additional', 100, date '2026-08-01', 'cash')$$, (select bala_occ from s3)),
  'No deposit entries after approval', 'already been settled');
select test.fails(format($$select public.reverse_deposit_transaction(%L, 'mistake')$$,
  (select id from public.deposit_transactions where occupancy_id = (select bala_occ from s3) and type = 'received')),
  'Deposit received cannot be reversed after settlement', 'already been settled');
select test.fails($$update public.settlements set refund_due = 0$$, 'Settlements cannot be edited directly', 'permission denied');
select test.fails($$delete from public.settlement_deductions$$, 'Deductions cannot be deleted', 'permission denied');

-- Refund
select test.fails($$select public.record_settlement_refund((select id from st_b), date '2099-01-01', 'upi', 'X')$$,
  'Refund date cannot be in the future', 'future');
select public.record_settlement_refund((select id from st_b), date '2026-08-02', 'upi', 'UPI-REF-1');
select test.ok((select status = 'closed' and refund_txn_id is not null from public.settlements where id = (select id from st_b)),
  'Refund recorded: settlement closed');
select test.ok((select held = 0 and refunded = 1900 from public.deposit_balances where occupancy_id = (select bala_occ from s3)),
  'Deposit fully accounted for: nothing left held');
select test.fails($$select public.record_settlement_refund((select id from st_b), date '2026-08-02', 'upi', 'again')$$,
  'Refund cannot be recorded twice', 'no refund');

-- ------------------------------------------------------------ Chitra: tenant owes
select public.add_settlement_deduction((select chitra_occ from s3), 'cleaning', 500, 'Cleaning after move-out');
select test.ok((select (p ->> 'net')::numeric = -887.10 and (p ->> 'tenant_payable')::numeric = 887.10
                   and (p ->> 'refund_due')::numeric = 0
                 from (select public.settlement_preview((select chitra_occ from s3)) p) x),
  'Preview not clamped: 0 - 387.10 - 500 = -887.10 owed by tenant');
create temp table st_c as select public.approve_settlement((select chitra_occ from s3)) as id;
grant select on st_c to authenticated;
select test.ok((select refund_due = 0 and tenant_payable = 887.10 and extra_charged = 500 and net = -887.10 and status = 'closed'
                 from public.settlements where id = (select id from st_c)),
  'Settlement with no deposit: tenant owes 887.10, nothing to refund');
select test.ok((select sum(outstanding) = 887.10 from public.charge_balances where occupancy_id = (select chitra_occ from s3)),
  'Deduction beyond the deposit becomes a bill; total owed matches the statement');
select test.fails($$select public.record_settlement_refund((select id from st_c), date '2026-08-02', 'cash')$$,
  'No refund when nothing is due', 'no refund');

-- ------------------------------------------------------------ Asha: rent paid for days after move-out
select test.ok(public.generate_rent_charges('2026-08-01') = 1, 'August rent for Asha (the only active tenancy)');
select public.record_payment((select asha from s3), date '2026-08-03', 4200, 'upi', 'AUG', '',
  jsonb_build_array(jsonb_build_object('charge_id',
    (select id from public.charges where occupancy_id = (select asha_occ from s3) and billing_period = '2026-08-01' and charge_type = 'rent'),
    'amount', '4200')));
select public.record_deposit((select asha_occ from s3), 'received', 5000, date '2026-08-03', 'cash', 'R-9', '');
update public.occupancies set status = 'vacated', move_out_date = date '2026-08-11' where id = (select asha_occ from s3);

create temp table pa as select public.settlement_preview((select asha_occ from s3)) as p;
grant select on pa to authenticated;
select test.ok((select (p ->> 'rent_overpaid_total')::numeric = 2845.16 from pa),
  'August paid in full but stayed 10 of 31 days: 2845.16 paid for days after move-out');
select test.ok((select (p ->> 'net')::numeric
                    = 5000 + 2845.16 - (p ->> 'unpaid_total')::numeric - (p ->> 'deductions_total')::numeric from pa),
  'Net includes the overpaid rent: held + overpaid - unpaid - deductions');
select test.ok((select (p ->> 'open_meters')::int = 2 from pa), 'Preview flags open meters');
select test.fails($$select public.approve_settlement((select asha_occ from s3))$$,
  'Cannot settle while meters are still open', 'meters');
select public.close_meter(id, date '2026-08-11') from public.meters where occupancy_id = (select asha_occ from s3);

create temp table st_a as select public.approve_settlement((select asha_occ from s3)) as id;
grant select on st_a to authenticated;
select test.ok((select s.rent_overpaid = 2845.16
                   and s.net = 5000 + 2845.16 - s.unpaid_dues - s.deductions_total
                   and s.tenant_payable = (select coalesce(sum(outstanding), 0) from public.charge_balances
                                            where occupancy_id = (select asha_occ from s3))
                 from public.settlements s where s.id = (select id from st_a)),
  'Settlement totals agree with the bills left unpaid');
select test.ok((select credited >= 2845.16 and outstanding = 0 from public.charge_balances
                 where occupancy_id = (select asha_occ from s3) and billing_period = '2026-08-01' and charge_type = 'rent'),
  'August rent reduced to the days stayed');
select test.ok((select held = (select refund_due from public.settlements where id = (select id from st_a))
                 from public.deposit_balances where occupancy_id = (select asha_occ from s3)),
  'Deposit held equals the refund due');
select test.fails(format($$select public.reverse_deposit_transaction(%L, 'mistake')$$,
  (select id from public.deposit_transactions where occupancy_id = (select asha_occ from s3) and from_charge_id is not null)),
  'The overpaid-rent transfer cannot be reversed');

-- ------------------------------------------------------------ visibility after approval
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select count(*) = 1 and bool_and(tenant_id = public.my_tenant_id()) from public.settlements),
  'Tenant B sees only own settlement');
select test.ok((select refund_due = 1900 and status = 'closed' from public.settlements), 'Tenant sees refund amount and status');
select test.ok((select count(*) = 2 from public.settlement_deductions where status in ('approved', 'withdrawn')),
  'Tenant sees approved and withdrawn deductions with reasons');

reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.settlements), 'AC-02 landlord B sees no settlements of A');
select test.ok((select count(*) = 0 from public.settlement_deductions), 'AC-02 landlord B sees no deductions of A');
select test.fails($$select public.record_settlement_refund((select id from st_a), date '2026-08-12', 'cash')$$,
  'AC-02 landlord B cannot record A''s refund', 'not found');

reset role;
set role anon;
select test.fails($$select * from public.settlements$$, 'Anonymous users cannot read settlements', 'permission denied');
select test.fails($$select public.settlement_preview(gen_random_uuid())$$, 'Anonymous users cannot preview', 'permission denied');

reset role;
select test.ok((select count(*) >= 3 from public.audit_logs where entity_type = 'settlements'),
  'FR-018 settlements are audited');
\echo 'All Phase 3 database tests passed.'
