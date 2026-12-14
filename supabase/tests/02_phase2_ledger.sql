-- Phase 2 ledger tests (AC-08, AC-09, FR-010..FR-013, BRD 5.2-5.4).
-- Runs after 01_phase1_rls.sql in the same database and reuses its data:
--   Asha: Room 1 Jan 1 - Jun 30 (vacated, rent 4000), Room 2 from Jun 30 (rent 4200, due 5th)
--   Bala: Room 1 from Feb 1 (rent 3500, due 5th); Chitra: no tenancy yet.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table ids as
  select (select id from public.tenants where full_name = 'Asha Tenant') as asha,
         (select id from public.tenants where full_name = 'Bala Tenant') as bala,
         (select id from public.tenants where full_name = 'Chitra Tenant') as chitra,
         (select id from public.occupancies where status = 'active' and tenant_id =
            (select id from public.tenants where full_name = 'Asha Tenant')) as asha_occ,
         (select id from public.occupancies where status = 'active' and tenant_id =
            (select id from public.tenants where full_name = 'Bala Tenant')) as bala_occ,
         (select id from public.units where label = 'Room 1') as room1;
grant select on ids to authenticated;

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;

-- ------------------------------------------------------------ rent generation
select test.ok(public.generate_rent_charges('2026-07-01') = 2, 'FR-011 July rent generated for 2 active tenancies');
select test.ok(public.generate_rent_charges('2026-07-15') = 0, 'Rent generation is idempotent (no duplicates)');
select test.ok((select amount = 4200 from public.charges c, ids where c.tenant_id = ids.asha and c.billing_period = '2026-07-01'),
  'Full month charged at agreed rent');
select test.ok((select due_date = '2026-08-05' from public.charges c, ids where c.tenant_id = ids.bala and c.billing_period = '2026-07-01'),
  'Due date is the tenancy due day of the following month (rent in arrears)');

select test.ok(public.generate_rent_charges('2026-06-01') = 3, 'June rent: both of Asha''s stays + Bala');
select test.ok((select amount = 3866.67 from public.charges c join public.occupancies o on o.id = c.occupancy_id, ids
                 where c.tenant_id = ids.asha and c.billing_period = '2026-06-01' and o.status = 'vacated'),
  'Prorated: moved out 30 Jun = 29 of 30 days x 4000 = 3866.67');
select test.ok((select amount = 140.00 from public.charges c, ids where c.occupancy_id = ids.asha_occ and c.billing_period = '2026-06-01'),
  'Prorated: moved in 30 Jun = 1 of 30 days x 4200 = 140.00');
select test.fails($$select public.generate_rent_charges('2027-06-01')$$, 'Cannot generate rent far in the future', 'future months');

-- Mid-month move-in: Chitra joins Room 1 on 21 Jul at 3000.
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  select room1, chitra, date '2026-07-21', 3000, 5 from ids;
select test.ok(public.generate_rent_charges('2026-07-01') = 1, 'Re-running July picks up only the new tenancy');
select test.ok((select amount = 1064.52 from public.charges c, ids where c.tenant_id = ids.chitra),
  'Prorated move-in: 11 of 31 days x 3000 = 1064.52');

-- ------------------------------------------------------------ payments
select public.record_payment((select bala from ids), date '2026-07-03', 2000, 'upi', 'UPI-1', '', null);
select test.ok((select outstanding = 1500 and payment_status in ('part_paid', 'overdue') from public.charge_balances b, ids
                 where b.tenant_id = ids.bala and b.billing_period = '2026-06-01'),
  'AC-08 partial payment reduces only the allocated amount (oldest charge first)');
select test.ok((select outstanding = 3500 from public.charge_balances b, ids where b.tenant_id = ids.bala and b.billing_period = '2026-07-01'),
  'AC-08 the next charge is untouched');

select test.fails(format($$select public.record_payment(%L, date '2026-07-04', 100, 'cash', '', '',
  jsonb_build_array(jsonb_build_object('charge_id', %L, 'amount', '100')))$$,
  (select bala from ids), (select id from public.charges c, ids where c.tenant_id = ids.asha limit 1)),
  'Payment cannot be applied to another tenant''s charge', 'own charges');
select test.fails(format($$select public.record_payment(%L, date '2026-07-04', 9000, 'cash', '', '',
  jsonb_build_array(jsonb_build_object('charge_id', %L, 'amount', '9000')))$$,
  (select bala from ids), (select id from public.charges c, ids where c.tenant_id = ids.bala and c.billing_period = '2026-07-01')),
  'Allocation cannot exceed the charge outstanding', 'outstanding');
select test.fails(format($$select public.record_payment(%L, date '2099-01-01', 10, 'cash')$$, (select bala from ids)),
  'Payment date cannot be in the future', 'future');
select test.fails(format($$select public.record_payment(%L, date '2026-07-04', 10.555, 'cash')$$, (select bala from ids)),
  'Amounts keep 2 decimals', 'decimals');

select public.record_payment((select bala from ids), date '2026-07-05', 5100, 'cash', '', 'June balance + July + advance', null);
select test.ok((select sum(outstanding) = 0 from public.charge_balances b, ids where b.tenant_id = ids.bala),
  'Overpayment clears all of Bala''s charges');
select test.ok((select unallocated = 100 from public.payment_balances p, ids where p.payer_tenant_id = ids.bala and p.amount = 5100),
  'Excess is kept as unallocated advance, not lost');

create temp table pay as select id from public.payments p, ids where p.payer_tenant_id = ids.bala and p.amount = 5100;
grant select on pay to authenticated;
select public.reverse_payment((select id from pay), 'Cheque bounced');
select test.ok((select sum(outstanding) = 5000 from public.charge_balances b, ids where b.tenant_id = ids.bala),
  'Reversing a payment restores the balance (1500 + 3500)');
select test.fails($$select public.reverse_payment((select id from pay), 'again')$$, 'A payment cannot be reversed twice', 'already reversed');
select test.fails($$select public.reverse_payment((select id from pay), '')$$, 'Reversal needs a reason');
select test.fails($$update public.payments set amount = 1$$, 'Payments cannot be edited directly', 'permission denied');
select test.fails($$delete from public.charges$$, 'Charges cannot be deleted', 'permission denied');
select test.fails($$insert into public.payment_allocations (owner_id, payment_id, charge_id, tenant_id, allocated_amount, created_by)
  select owner_id, id, id, payer_tenant_id, 1, owner_id from public.payments limit 1$$,
  'Allocations cannot be inserted directly', 'permission denied');

-- ------------------------------------------------------------ void and credit
select test.fails(format($$select public.void_charge(%L, 'mistake')$$,
  (select id from public.charges c, ids where c.tenant_id = ids.bala and c.billing_period = '2026-06-01')),
  'Cannot void a charge that has payments applied', 'reverse those payments');
select public.credit_charge((select id from public.charges c, ids where c.tenant_id = ids.bala and c.billing_period = '2026-07-01'), 500, 'Repair discount');
select test.ok((select outstanding = 3000 and credited = 500 from public.charge_balances b, ids where b.tenant_id = ids.bala and b.billing_period = '2026-07-01'),
  'Credit reduces outstanding with a reason');
select test.fails(format($$select public.credit_charge(%L, 99999, 'too much')$$,
  (select id from public.charges c, ids where c.tenant_id = ids.bala and c.billing_period = '2026-07-01')),
  'Credit cannot exceed outstanding', 'at most');
select public.add_charge((select asha_occ from ids), 'other', date '2026-07-01', 250, 'Key replacement');
select public.void_charge((select id from public.charges where description = 'Key replacement'), 'Entered by mistake');
select test.ok((select b.status = 'void' and b.outstanding = 0 from public.charge_balances b join public.charges c on c.id = b.charge_id
                 where c.description = 'Key replacement'), 'Unpaid charge can be voided with a reason; history kept');

-- ------------------------------------------------------------ meters (AC-09, FR-010, FR-012)
create temp table m as select public.add_meter((select asha_occ from ids), 'electricity', 'EB-778', 'kWh', 8, 50, 1000, date '2026-06-30') as id;
grant select on m to authenticated;
select test.fails(format($$select public.add_meter(%L, 'electricity', 'EB-2', 'kWh', 8, 0, 0, date '2026-07-01')$$, (select asha_occ from ids)),
  'Only one active electricity meter per tenancy', 'already has an active');
select public.add_meter((select asha_occ from ids), 'water', 'W-1', 'KL', 40, 0, 10, date '2026-06-30');
select test.ok((select count(*) = 2 from public.meters m2, ids where m2.tenant_id = ids.asha), 'Separate electricity and water meters per tenant');

select public.record_meter_reading((select id from m), date '2026-07-31', 1120);
select test.ok((select consumption = 120 and previous_reading_snapshot = 1000 from public.meter_readings where reading_value = 1120),
  'FR-010 consumption = current - previous (120 kWh)');
select test.ok((select amount = 1010.00 and billing_period = '2026-07-01' and calculation_snapshot ->> 'rate' = '8.0000'
                 from public.charges where charge_type = 'electricity'),
  'FR-012 bill = 120 x 8 + 50 = 1010.00 for July, inputs stored');
select test.fails($$select public.record_meter_reading((select id from m), date '2026-08-31', 1100)$$,
  'AC-09 a lower reading is rejected', 'lower than the previous');
select test.fails($$select public.record_meter_reading((select id from m), date '2026-07-15', 1130)$$,
  'Readings must be in date order', 'date order');
select test.fails($$select public.record_meter_reading((select id from m), date '2026-08-31', 50, '', true, null, 'x', 80)$$,
  'Correction needs a real reason', 'meter_readings_correction_reason');
select public.record_meter_reading((select id from m), date '2026-08-31', 50, '', true, null, 'Meter replaced on 20 Aug', 85);
select test.ok((select consumption = 85 and is_correction from public.meter_readings where reading_value = 50),
  'AC-09 documented correction (meter replaced) is accepted with stated usage');
select test.ok((select amount = 730.00 from public.charges where charge_type = 'electricity' and billing_period = '2026-08-01'),
  'Corrected reading bills 85 x 8 + 50 = 730.00');
select test.fails($$select public.record_meter_reading((select id from m), date '2026-09-01', 60)$$,
  'Second electricity bill for the same month is rejected', 'already exists');
select public.record_meter_reading((select id from m), date '2026-09-01', 60, 'checked', false);
select test.ok((select count(*) = 3 from public.meter_readings), 'Reading can be saved without creating a bill');

-- ------------------------------------------------------------ deposits (FR-013)
create temp table dep as select public.record_deposit((select asha_occ from ids), 'received', 8000, date '2026-06-30', 'bank_transfer', 'NEFT-9') as id;
grant select on dep to authenticated;
select test.ok((select received = 8000 and held = 8000 from public.deposit_balances b, ids where b.occupancy_id = ids.asha_occ),
  'Deposit received is recorded in the ledger');
select test.fails(format($$select public.record_deposit(%L, 'deduction', 100, date '2026-07-01', 'cash')$$, (select asha_occ from ids)),
  'Deductions are not possible outside settlement', 'settlement');
select public.reverse_deposit_transaction((select id from dep), 'Entered against the wrong tenant');
select test.ok((select held = 0 from public.deposit_balances b, ids where b.occupancy_id = ids.asha_occ),
  'Reversal cancels the entry; both rows stay in history');
select test.ok((select count(*) = 2 from public.deposit_transactions), 'Deposit history keeps both entries');
select test.fails($$select public.reverse_deposit_transaction((select id from dep), 'again')$$, 'Deposit entry cannot be reversed twice', 'already been reversed');

-- ------------------------------------------------------------ move-out proration
update public.occupancies set status = 'vacated', move_out_date = date '2026-07-25' where tenant_id = (select chitra from ids);
select test.ok((select amount - credited = 387.10 from public.charge_balances b, ids where b.tenant_id = ids.chitra),
  'Move-out on 25 Jul credits rent down to 4 of 31 days x 3000 = 387.10');

-- ------------------------------------------------------------ summary
select test.ok((select rent_billed = 4200 + 3000 + 387.10 from public.landlord_month_summary('2026-07-01')),
  'FR-015 month summary: July rent billed net of credits');

-- ------------------------------------------------------------ isolation
reset role;
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
set role authenticated;
select test.ok((select count(*) > 0 and bool_and(tenant_id = public.my_tenant_id()) from public.charges), 'AC-07 tenant A sees only own charges');
select test.ok((select count(*) = 0 from public.payments), 'AC-07 tenant A sees none of Bala''s payments');
select test.ok((select count(*) = 2 from public.meters), 'Tenant A sees own meters');
select test.ok((select count(*) = 3 from public.meter_readings), 'Tenant A sees own readings');
select test.ok((select count(*) = 0 from public.charge_balances where tenant_id <> public.my_tenant_id()), 'Balance view respects tenant isolation');
select test.fails(format($$select public.record_payment(%L, date '2026-07-01', 100, 'cash')$$, (select asha from ids)),
  'Tenant cannot mark own payment as received', 'only landlords');
select test.fails($$select public.generate_rent_charges('2026-07-01')$$, 'Tenant cannot create charges', 'only landlords');
select test.fails($$select public.credit_charge((select id from public.charges limit 1), 1, 'please')$$, 'Tenant cannot credit own charges', 'only landlords');

reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select count(*) > 0 and bool_and(payer_tenant_id = public.my_tenant_id()) from public.payments), 'Tenant B sees only own receipts');
select test.ok((select count(*) = 0 from public.meters), 'Tenant B cannot see tenant A''s meters');

reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.charges), 'AC-02 landlord B sees no charges of A');
select test.ok((select count(*) = 0 from public.payment_balances), 'AC-02 landlord B sees no payments of A');
select test.ok(public.generate_rent_charges('2026-07-01') = 0, 'Landlord B generating rent touches nothing of A');
select test.fails(format($$select public.record_payment(%L, date '2026-07-01', 100, 'cash')$$, (select bala from ids)),
  'AC-02 landlord B cannot record a payment for A''s tenant', 'not found');
select test.fails(format($$select public.record_meter_reading(%L, date '2026-10-01', 2000)$$, (select id from m)),
  'AC-02 landlord B cannot enter readings on A''s meter', 'not found');
select test.fails(format($$select public.void_charge(%L, 'sabotage')$$, (select id from public.charges limit 1)),
  'AC-02 landlord B cannot void A''s charges');

reset role;
select test.ok((select count(*) > 10 from public.audit_logs where entity_type in ('charges', 'payments', 'payment_allocations', 'meter_readings', 'deposit_transactions')),
  'FR-018 financial postings are audited');
\echo 'All Phase 2 database tests passed.'
