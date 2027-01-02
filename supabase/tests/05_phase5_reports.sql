-- Phase 5 report and reminder tests (FR-015, FR-020). Runs after 04_phase4_maintenance.sql.
-- Figures are checked against direct queries of the ledger, so the report can never
-- show something the underlying records do not.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s5 as
  select (select id from public.tenants where full_name = 'Bala Tenant') as bala,
         date '2026-01-01' as d_from, (now() at time zone 'Asia/Kolkata')::date as d_to;
grant select on s5 to authenticated;

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select public.generate_rent_charges('2026-09-01');
create temp table r as select public.landlord_report((select d_from from s5), (select d_to from s5)) as j;
grant select on r to authenticated;

select test.ok((select (j #>> '{collections,total}')::numeric
                   = (select coalesce(sum(amount), 0) from public.payments p, s5
                       where p.status = 'recorded' and p.source = 'tenant' and p.payment_date between d_from and d_to) from r),
  'Collections equal recorded tenant payments in the range');
select test.ok((select (j #>> '{collections,total}')::numeric
                   < (select sum(amount) from public.payments p where p.status = 'recorded') from r),
  'Deposit applied to bills is not counted as collected');
select test.ok((select (j #>> '{collections,total}')::numeric
                   = (select sum((x ->> 'amount')::numeric) from jsonb_array_elements(j #> '{collections,by_method}') x) from r),
  'By-method breakdown adds up to the total');
select test.ok((select (j #>> '{outstanding_now,total}')::numeric
                   = (select sum(outstanding) from public.charge_balances where status = 'posted') from r),
  'Outstanding equals the sum of unpaid bills');
select test.ok((select (j #>> '{outstanding_now,overdue}')::numeric >= 4000 from r), 'September rent shows as overdue');
select test.ok((select (j #>> '{billing,billed}')::numeric
                   = (select sum(amount - credited) from public.charge_balances b, s5
                       where status = 'posted' and billing_period between public.month_start(d_from) and d_to) from r),
  'Billed equals bills less credits for the period');
select test.ok((select (j #>> '{expenses,total}')::numeric = 800 from r), 'Expenses count only non-void repairs (800, not 1200 voided)');
select test.ok((select (j #>> '{occupancy,units}')::int = 2 and (j #>> '{occupancy,places_filled}')::int = 1 from r),
  'Occupancy: 2 units, 1 place filled');
select test.ok((select (j #>> '{occupancy,move_outs}')::int = 4 from r), 'Four move-outs this year');
select test.ok((select (j #>> '{settlements,count}')::int = 3 from r), 'Three settlements approved');
select test.ok((select (j #>> '{maintenance,raised}')::int = 4 from r), 'Four maintenance requests raised');
select test.ok((select jsonb_array_length(j -> 'utilities') >= 1 from r), 'Utility consumption is reported');
select test.ok((select (j #>> '{deposits,held_now}')::numeric = (select sum(held) from public.deposit_balances) from r),
  'Deposit held matches the deposit ledger');
select test.fails($$select public.landlord_report(date '2026-05-01', date '2026-04-01')$$, 'Report needs a valid range', 'valid date range');
select test.fails($$select public.landlord_report(date '2020-01-01', date '2026-01-01')$$, 'Report range is limited', 'two years');

-- reminders
select test.ok((select overdue_amount >= 4000 and last_reminded_at is null and phone <> ''
                 from public.reminder_candidates(3) where tenant_id = (select bala from s5)),
  'Bala appears in reminders with the overdue amount and phone');
select public.log_reminder((select bala from s5), 'whatsapp', 4000);
select public.log_reminder((select bala from s5), 'whatsapp', 4000);
select test.ok((select count(*) = 1 from public.reminder_log), 'Double taps are logged once');
select test.ok((select last_reminded_at is not null from public.reminder_candidates(3) where tenant_id = (select bala from s5)),
  'Last reminder time is shown');
select test.fails($$select public.log_reminder((select bala from s5), 'email', 1)$$, 'Only known reminder channels', 'unknown reminder channel');

-- isolation
reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.ok((select (j #>> '{collections,total}')::numeric = 0 and (j #>> '{occupancy,units}')::int = 0
                 from (select public.landlord_report(date '2026-01-01', (now() at time zone 'Asia/Kolkata')::date) j) x),
  'AC-02 landlord B''s report contains nothing of A');
select test.ok((select count(*) = 0 from public.reminder_candidates(31)), 'AC-02 landlord B gets no reminders for A''s tenants');
select test.ok((select count(*) = 0 from public.reminder_log), 'AC-02 landlord B cannot read A''s reminder log');
select test.fails($$select public.log_reminder((select bala from s5), 'sms', 1)$$, 'AC-02 landlord B cannot log reminders for A''s tenant', 'not found');

reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.fails($$select public.landlord_report(date '2026-01-01', date '2026-12-01')$$, 'Tenants cannot run landlord reports', 'only landlords');
select test.ok((select count(*) = 0 from public.reminder_candidates(31)), 'Tenants get no reminder list');
select test.ok((select count(*) = 0 from public.reminder_log), 'Tenants cannot read the reminder log');

reset role;
set role anon;
select test.fails($$select public.landlord_report(date '2026-01-01', date '2026-12-01')$$, 'Anonymous users cannot run reports', 'permission denied');

-- Security review: every table in public has row-level security, and anon can read none of them.
reset role;
select test.ok((select bool_and(c.relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relkind = 'r'),
  'Security review: row-level security is on for every table');
select test.ok((select count(*) = 0 from information_schema.role_table_grants
                 where table_schema = 'public' and grantee = 'anon'),
  'Security review: anonymous users have no table access at all');
select test.ok((select count(*) = 0 from information_schema.role_table_grants
                 where table_schema = 'public' and grantee = 'authenticated' and privilege_type in ('DELETE', 'TRUNCATE')),
  'Security review: no one can delete or truncate any table');
select test.ok((select count(*) = 0 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.prosecdef
                   and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  'Security review: every privileged function pins its search_path');
select test.ok((select count(*) = 0 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
                   and p.proname not in ('get_invitation_preview', 'get_manager_invitation_preview', 'tenant_link_preview')),
  'Security review: signed-out visitors can call only the invite and link previews');
\echo 'All Phase 5 database tests passed.'
