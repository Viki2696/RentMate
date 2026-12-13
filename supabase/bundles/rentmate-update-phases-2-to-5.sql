-- =====================================================================
-- RentMate database update: Phases 2 to 5, in one go.
--   Phase 2  rent, payments, receipts, meters, deposits
--   Phase 3  move-out settlement and tenant statements
--   Phase 4  maintenance requests, private photo storage, repair expenses
--   Phase 5  reports and reminders
--
-- HOW TO USE: Supabase dashboard -> SQL Editor -> New query -> paste ALL of
-- this file -> Run. Run it ONCE, on a project that already has Phase 1.
-- Everything runs as one transaction: if anything fails, nothing changes.
-- It never deletes or changes your existing records.
-- =====================================================================
begin;

do $$
begin
  if to_regclass('public.occupancies') is null then
    raise exception 'RentMate Phase 1 is not set up in this project yet. Run rentmate-database-setup.sql first.';
  end if;
  if to_regclass('public.charges') is not null then
    raise exception 'This update has already been applied. Nothing was changed - you are all set.';
  end if;
end $$;


-- =====================================================================
-- 20261212000100_phase2_ledger.sql
-- =====================================================================
-- RentMate Phase 2: rent and utility charges, payments with explicit allocations,
-- credits, receipts, individual meters and readings, and the security-deposit ledger.
--
-- Ledger rules (BRD 5.2 - 5.4):
--   * Financial rows are append-only. There are no UPDATE/DELETE grants on them;
--     every write goes through a SECURITY DEFINER function that checks ownership,
--     runs in one transaction and is audited.
--   * Outstanding = posted charge - approved credits - allocations from recorded payments.
--     Balances are always computed (views below), never stored.
--   * Mistakes are corrected by voiding (charges), reversing (payments, deposits)
--     or crediting, each with a reason.

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.charge_type as enum ('rent', 'electricity', 'water', 'other');
create type public.charge_status as enum ('posted', 'void');
create type public.payment_method as enum ('cash', 'bank_transfer', 'upi', 'cheque', 'other');
create type public.payment_status as enum ('recorded', 'reversed');
create type public.meter_type as enum ('electricity', 'water');
create type public.deposit_txn_type as enum ('received', 'additional', 'deduction', 'refund', 'reversal');

-- ---------------------------------------------------------------------------
-- Meters and readings (individual meter per tenant per utility; decision D3)
-- ---------------------------------------------------------------------------
create table public.meters (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references public.profiles (id),
  occupancy_id     uuid not null references public.occupancies (id),
  tenant_id        uuid not null references public.tenants (id),
  meter_type       public.meter_type not null,
  meter_number     text not null default '' check (char_length(meter_number) <= 60),
  unit_of_measure  text not null check (char_length(btrim(unit_of_measure)) between 1 and 20),
  rate             numeric(10, 4) not null check (rate >= 0),
  fixed_charge     numeric(12, 2) not null default 0 check (fixed_charge >= 0),
  multiplier       numeric(10, 4) not null default 1 check (multiplier > 0),
  initial_reading  numeric(14, 3) not null check (initial_reading >= 0),
  active_from      date not null,
  active_to        date,
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  constraint meters_active_range check (active_to is null or active_to >= active_from)
);
-- One active meter per tenancy per utility.
create unique index meters_one_active_per_type on public.meters (occupancy_id, meter_type) where active_to is null;
create index meters_owner_idx on public.meters (owner_id);
create index meters_tenant_idx on public.meters (tenant_id);

create table public.meter_readings (
  id                         uuid primary key default gen_random_uuid(),
  owner_id                   uuid not null references public.profiles (id),
  meter_id                   uuid not null references public.meters (id),
  tenant_id                  uuid not null references public.tenants (id),
  reading_date               date not null,
  reading_value              numeric(14, 3) not null check (reading_value >= 0),
  previous_reading_snapshot  numeric(14, 3) not null,
  previous_reading_date      date,
  consumption                numeric(14, 3) not null check (consumption >= 0),
  is_correction              boolean not null default false,
  correction_reason          text not null default '' check (char_length(correction_reason) <= 500),
  note                       text not null default '' check (char_length(note) <= 500),
  entered_by                 uuid not null,
  created_at                 timestamptz not null default now(),
  constraint meter_readings_correction_reason
    check (not is_correction or char_length(btrim(correction_reason)) >= 3),
  constraint meter_readings_one_per_day unique (meter_id, reading_date)
);
create index meter_readings_meter_idx on public.meter_readings (meter_id, reading_date desc);
create index meter_readings_tenant_idx on public.meter_readings (tenant_id);

-- ---------------------------------------------------------------------------
-- Charges
-- ---------------------------------------------------------------------------
create table public.charges (
  id                    uuid primary key default gen_random_uuid(),
  owner_id              uuid not null references public.profiles (id),
  occupancy_id          uuid not null references public.occupancies (id),
  tenant_id             uuid not null references public.tenants (id),
  charge_type           public.charge_type not null,
  billing_period        date not null check (extract(day from billing_period) = 1),
  description           text not null default '' check (char_length(description) <= 200),
  issue_date            date not null,
  due_date              date not null,
  amount                numeric(12, 2) not null check (amount > 0),
  calculation_snapshot  jsonb not null default '{}'::jsonb,
  meter_reading_id      uuid references public.meter_readings (id),
  status                public.charge_status not null default 'posted',
  void_reason           text,
  voided_at             timestamptz,
  voided_by             uuid,
  created_by            uuid not null,
  created_at            timestamptz not null default now(),
  constraint charges_void_has_reason
    check (status = 'posted' or (char_length(btrim(coalesce(void_reason, ''))) >= 3 and voided_at is not null))
);
-- No duplicate rent/electricity/water bill for the same tenancy and month
-- (voided charges are excluded so a corrected bill can be re-issued).
create unique index charges_unique_per_period
  on public.charges (occupancy_id, charge_type, billing_period)
  where status = 'posted' and charge_type <> 'other';
create unique index charges_one_per_reading on public.charges (meter_reading_id) where status = 'posted';
create index charges_owner_period_idx on public.charges (owner_id, billing_period);
create index charges_tenant_idx on public.charges (tenant_id);
create index charges_occupancy_idx on public.charges (occupancy_id);

-- Approved reductions of a charge (e.g. a part-month discount), each with a reason.
create table public.charge_credits (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id),
  charge_id   uuid not null references public.charges (id),
  tenant_id   uuid not null references public.tenants (id),
  amount      numeric(12, 2) not null check (amount > 0),
  reason      text not null check (char_length(btrim(reason)) >= 3 and char_length(reason) <= 500),
  created_by  uuid not null,
  created_at  timestamptz not null default now()
);
create index charge_credits_charge_idx on public.charge_credits (charge_id);

-- ---------------------------------------------------------------------------
-- Payments and allocations
-- ---------------------------------------------------------------------------
create table public.payments (
  id                uuid primary key default gen_random_uuid(),
  receipt_number    bigint generated always as identity unique,
  owner_id          uuid not null references public.profiles (id),
  payer_tenant_id   uuid not null references public.tenants (id),
  payment_date      date not null,
  amount            numeric(12, 2) not null check (amount > 0),
  method            public.payment_method not null,
  reference         text not null default '' check (char_length(reference) <= 120),
  notes             text not null default '' check (char_length(notes) <= 500),
  status            public.payment_status not null default 'recorded',
  reversal_reason   text,
  reversed_at       timestamptz,
  reversed_by       uuid,
  received_by       uuid not null,
  created_at        timestamptz not null default now(),
  constraint payments_reversal_has_reason
    check (status = 'recorded' or (char_length(btrim(coalesce(reversal_reason, ''))) >= 3 and reversed_at is not null))
);
create index payments_owner_date_idx on public.payments (owner_id, payment_date desc);
create index payments_tenant_idx on public.payments (payer_tenant_id);

create table public.payment_allocations (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references public.profiles (id),
  payment_id        uuid not null references public.payments (id),
  charge_id         uuid not null references public.charges (id),
  tenant_id         uuid not null references public.tenants (id),
  allocated_amount  numeric(12, 2) not null check (allocated_amount > 0),
  created_by        uuid not null,
  created_at        timestamptz not null default now()
);
create index payment_allocations_payment_idx on public.payment_allocations (payment_id);
create index payment_allocations_charge_idx on public.payment_allocations (charge_id);

-- ---------------------------------------------------------------------------
-- Security deposit ledger
-- ---------------------------------------------------------------------------
create table public.deposit_transactions (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references public.profiles (id),
  occupancy_id      uuid not null references public.occupancies (id),
  tenant_id         uuid not null references public.tenants (id),
  type              public.deposit_txn_type not null,
  amount            numeric(12, 2) not null check (amount > 0),
  transaction_date  date not null,
  method            public.payment_method,
  reference         text not null default '' check (char_length(reference) <= 120),
  reason            text not null default '' check (char_length(reason) <= 500),
  reverses_id       uuid references public.deposit_transactions (id),
  approved_by       uuid,
  created_by        uuid not null,
  created_at        timestamptz not null default now(),
  constraint deposit_reversal_links check ((type = 'reversal') = (reverses_id is not null)),
  constraint deposit_reversal_reason check (type <> 'reversal' or char_length(btrim(reason)) >= 3)
);
create unique index deposit_one_reversal on public.deposit_transactions (reverses_id) where reverses_id is not null;
create index deposit_transactions_occupancy_idx on public.deposit_transactions (occupancy_id, transaction_date);
create index deposit_transactions_tenant_idx on public.deposit_transactions (tenant_id);

-- ---------------------------------------------------------------------------
-- Audit (reuses Phase 1's audit_row_change)
-- ---------------------------------------------------------------------------
create trigger audit_meters after insert or update or delete on public.meters
  for each row execute function public.audit_row_change();
create trigger audit_meter_readings after insert or update or delete on public.meter_readings
  for each row execute function public.audit_row_change();
create trigger audit_charges after insert or update or delete on public.charges
  for each row execute function public.audit_row_change();
create trigger audit_charge_credits after insert or update or delete on public.charge_credits
  for each row execute function public.audit_row_change();
create trigger audit_payments after insert or update or delete on public.payments
  for each row execute function public.audit_row_change();
create trigger audit_payment_allocations after insert or update or delete on public.payment_allocations
  for each row execute function public.audit_row_change();
create trigger audit_deposit_transactions after insert or update or delete on public.deposit_transactions
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------------------
-- Balance views (security_invoker: they obey the caller's RLS)
-- ---------------------------------------------------------------------------
create view public.charge_balances with (security_invoker = true) as
select
  c.id as charge_id,
  c.owner_id,
  c.occupancy_id,
  c.tenant_id,
  c.charge_type,
  c.billing_period,
  c.description,
  c.issue_date,
  c.due_date,
  c.amount,
  c.status,
  coalesce(cr.total, 0)::numeric(12, 2) as credited,
  coalesce(pa.total, 0)::numeric(12, 2) as paid,
  case when c.status = 'void' then 0
       else greatest(c.amount - coalesce(cr.total, 0) - coalesce(pa.total, 0), 0)
  end::numeric(12, 2) as outstanding,
  case
    when c.status = 'void' then 'void'
    when c.amount - coalesce(cr.total, 0) - coalesce(pa.total, 0) <= 0 then 'paid'
    when coalesce(pa.total, 0) > 0 and c.due_date < (now() at time zone 'Asia/Kolkata')::date then 'overdue'
    when coalesce(pa.total, 0) > 0 then 'part_paid'
    when c.due_date < (now() at time zone 'Asia/Kolkata')::date then 'overdue'
    else 'due'
  end as payment_status
from public.charges c
left join lateral (
  select sum(x.amount) as total from public.charge_credits x where x.charge_id = c.id
) cr on true
left join lateral (
  select sum(a.allocated_amount) as total
    from public.payment_allocations a
    join public.payments p on p.id = a.payment_id
   where a.charge_id = c.id and p.status = 'recorded'
) pa on true;

create view public.payment_balances with (security_invoker = true) as
select
  p.*,
  coalesce((select sum(a.allocated_amount) from public.payment_allocations a where a.payment_id = p.id), 0)::numeric(12, 2) as allocated,
  (p.amount - coalesce((select sum(a.allocated_amount) from public.payment_allocations a where a.payment_id = p.id), 0))::numeric(12, 2) as unallocated
from public.payments p;

create view public.deposit_balances with (security_invoker = true) as
select
  o.id as occupancy_id,
  o.owner_id,
  o.tenant_id,
  o.deposit_agreed,
  coalesce(sum(d.amount) filter (where d.type in ('received', 'additional') and r.id is null), 0)::numeric(12, 2) as received,
  coalesce(sum(d.amount) filter (where d.type = 'deduction' and r.id is null), 0)::numeric(12, 2) as deducted,
  coalesce(sum(d.amount) filter (where d.type = 'refund' and r.id is null), 0)::numeric(12, 2) as refunded,
  (coalesce(sum(d.amount) filter (where d.type in ('received', 'additional') and r.id is null), 0)
   - coalesce(sum(d.amount) filter (where d.type in ('deduction', 'refund') and r.id is null), 0))::numeric(12, 2) as held
from public.occupancies o
left join public.deposit_transactions d on d.occupancy_id = o.id and d.type <> 'reversal'
left join public.deposit_transactions r on r.reverses_id = d.id
group by o.id, o.owner_id, o.tenant_id, o.deposit_agreed;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
create or replace function public.require_landlord()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_landlord() then
    raise exception 'Only landlords can do this' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

-- Locks and returns an occupancy owned by the caller.
create or replace function public.owned_occupancy(p_occupancy_id uuid)
returns public.occupancies
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.occupancies%rowtype;
begin
  select * into v from public.occupancies o
   where o.id = p_occupancy_id and o.owner_id = auth.uid()
   for update;
  if not found then
    raise exception 'Tenancy not found' using errcode = 'P0002';
  end if;
  return v;
end;
$$;

create or replace function public.month_start(p_date date)
returns date
language sql
immutable
set search_path = ''
as $$ select date_trunc('month', p_date)::date $$;

-- Due date for a period: the tenancy's due day, clamped to the month length.
create or replace function public.due_date_for(p_period date, p_due_day int)
returns date
language sql
immutable
set search_path = ''
as $$
  select least(p_period + (p_due_day - 1), (p_period + interval '1 month - 1 day')::date)
$$;

-- ---------------------------------------------------------------------------
-- Rent
-- ---------------------------------------------------------------------------
-- Rent for one tenancy and one month, charged only for the days stayed
-- (owner decision, 2026-12-12). The move-out day is not counted, matching the
-- occupancy model where a tenant can move rooms on the same day.
create or replace function public.prorated_rent(
  p_agreed_rent numeric, p_move_in date, p_move_out date, p_period date
)
returns table (days_stayed int, days_in_month int, amount numeric)
language sql
immutable
set search_path = ''
as $$
  with m as (
    select p_period as s, (p_period + interval '1 month')::date as e
  ), d as (
    select greatest(0, least(coalesce(p_move_out, m.e), m.e) - greatest(p_move_in, m.s)) as stayed,
           (m.e - m.s) as dim
      from m
  )
  select d.stayed, d.dim, round(p_agreed_rent * d.stayed / d.dim, 2) from d;
$$;

-- Creates the month's rent charge for every tenancy that is active at any point
-- in that month. Idempotent: running it twice creates nothing new.
-- Amount = agreed rent x days stayed / days in month.
create or replace function public.generate_rent_charges(p_period date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_period date := public.month_start(p_period);
  v_end date := (public.month_start(p_period) + interval '1 month')::date;
  v_count integer;
begin
  if v_period > public.month_start((now() at time zone 'Asia/Kolkata')::date + 31) then
    raise exception 'Rent can be generated at most one month ahead' using errcode = '22023';
  end if;

  insert into public.charges (owner_id, occupancy_id, tenant_id, charge_type, billing_period, description,
                              issue_date, due_date, amount, calculation_snapshot, created_by)
  select o.owner_id, o.id, o.tenant_id, 'rent', v_period,
         'Rent ' || to_char(v_period, 'Mon YYYY'),
         (now() at time zone 'Asia/Kolkata')::date,
         public.due_date_for(v_period, o.rent_due_day),
         pr.amount,
         jsonb_build_object('rule', 'agreed rent x days stayed / days in month', 'agreed_rent', o.agreed_rent,
                            'days_stayed', pr.days_stayed, 'days_in_month', pr.days_in_month,
                            'rent_due_day', o.rent_due_day, 'move_in_date', o.move_in_date,
                            'move_out_date', o.move_out_date),
         v_owner
    from public.occupancies o
    cross join lateral public.prorated_rent(o.agreed_rent, o.move_in_date, o.move_out_date, v_period) pr
   where o.owner_id = v_owner
     and o.agreed_rent > 0
     and o.move_in_date < v_end
     and (o.move_out_date is null or o.move_out_date > v_period)
     and pr.amount > 0
  on conflict (occupancy_id, charge_type, billing_period) where status = 'posted' and charge_type <> 'other'
  do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- A one-off charge (e.g. a utility bill entered manually, or "other").
create or replace function public.add_charge(
  p_occupancy_id uuid,
  p_charge_type public.charge_type,
  p_billing_period date,
  p_amount numeric,
  p_description text,
  p_due_date date default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_occ public.occupancies%rowtype := public.owned_occupancy(p_occupancy_id);
  v_period date := public.month_start(p_billing_period);
  v_id uuid;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'Amount must be more than zero' using errcode = '22023';
  end if;
  insert into public.charges (owner_id, occupancy_id, tenant_id, charge_type, billing_period, description,
                              issue_date, due_date, amount, calculation_snapshot, created_by)
  values (v_owner, v_occ.id, v_occ.tenant_id, p_charge_type, v_period,
          coalesce(nullif(btrim(p_description), ''), initcap(p_charge_type::text) || ' ' || to_char(v_period, 'Mon YYYY')),
          (now() at time zone 'Asia/Kolkata')::date,
          coalesce(p_due_date, public.due_date_for(v_period, v_occ.rent_due_day)),
          round(p_amount, 2),
          jsonb_build_object('rule', 'manual', 'entered_amount', round(p_amount, 2)),
          v_owner)
  returning id into v_id;
  return v_id;
exception
  when unique_violation then
    raise exception 'A % charge for % already exists for this tenant. Void it first to replace it.',
      p_charge_type, to_char(v_period, 'Mon YYYY') using errcode = 'P0001';
end;
$$;

create or replace function public.void_charge(p_charge_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_charge public.charges%rowtype;
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for voiding this charge' using errcode = '22023';
  end if;
  select * into v_charge from public.charges c where c.id = p_charge_id and c.owner_id = v_owner for update;
  if not found then
    raise exception 'Charge not found' using errcode = 'P0002';
  end if;
  if v_charge.status = 'void' then
    raise exception 'This charge is already void' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.payment_allocations a join public.payments p on p.id = a.payment_id
              where a.charge_id = p_charge_id and p.status = 'recorded') then
    raise exception 'Payments are applied to this charge. Reverse those payments first, or give a credit instead.'
      using errcode = 'P0001';
  end if;
  update public.charges
     set status = 'void', void_reason = btrim(p_reason), voided_at = now(), voided_by = v_owner
   where id = p_charge_id;
end;
$$;

create or replace function public.credit_charge(p_charge_id uuid, p_amount numeric, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_charge public.charges%rowtype;
  v_outstanding numeric;
  v_id uuid;
begin
  select * into v_charge from public.charges c where c.id = p_charge_id and c.owner_id = v_owner for update;
  if not found or v_charge.status = 'void' then
    raise exception 'Charge not found' using errcode = 'P0002';
  end if;
  select outstanding into v_outstanding from public.charge_balances where charge_id = p_charge_id;
  if p_amount is null or p_amount <= 0 or round(p_amount, 2) > v_outstanding then
    raise exception 'Credit must be more than zero and at most the outstanding %', v_outstanding using errcode = '22023';
  end if;
  insert into public.charge_credits (owner_id, charge_id, tenant_id, amount, reason, created_by)
  values (v_owner, p_charge_id, v_charge.tenant_id, round(p_amount, 2), btrim(p_reason), v_owner)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------
-- Applies (part of) a payment to charges. p_allocations = [{"charge_id": "...", "amount": "500.00"}, ...].
-- With p_allocations null, applies the unallocated amount to the oldest outstanding charges first.
create or replace function public.allocate_payment(p_payment_id uuid, p_allocations jsonb default null)
returns numeric
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_pay public.payments%rowtype;
  v_left numeric;
  v_item jsonb;
  v_charge record;
  v_amount numeric;
begin
  select * into v_pay from public.payments p where p.id = p_payment_id and p.owner_id = v_owner for update;
  if not found or v_pay.status <> 'recorded' then
    raise exception 'Payment not found' using errcode = 'P0002';
  end if;
  v_left := v_pay.amount - coalesce((select sum(a.allocated_amount) from public.payment_allocations a where a.payment_id = p_payment_id), 0);

  if p_allocations is null then
    for v_charge in
      select b.charge_id, b.outstanding
        from public.charge_balances b
       where b.tenant_id = v_pay.payer_tenant_id and b.owner_id = v_owner
         and b.status = 'posted' and b.outstanding > 0
       order by b.due_date, b.billing_period, b.charge_type
    loop
      exit when v_left <= 0;
      perform 1 from public.charges c where c.id = v_charge.charge_id for update;
      v_amount := least(v_left, v_charge.outstanding);
      insert into public.payment_allocations (owner_id, payment_id, charge_id, tenant_id, allocated_amount, created_by)
      values (v_owner, p_payment_id, v_charge.charge_id, v_pay.payer_tenant_id, v_amount, v_owner);
      v_left := v_left - v_amount;
    end loop;
    return v_left;
  end if;

  if jsonb_typeof(p_allocations) <> 'array' then
    raise exception 'Allocations must be a list' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(p_allocations)
  loop
    v_amount := round((v_item ->> 'amount')::numeric, 2);
    if v_amount is null or v_amount <= 0 then
      raise exception 'Each allocation must be more than zero' using errcode = '22023';
    end if;
    select c.id, c.tenant_id, c.status into v_charge
      from public.charges c
     where c.id = (v_item ->> 'charge_id')::uuid and c.owner_id = v_owner
     for update;
    if not found or v_charge.status <> 'posted' then
      raise exception 'Charge not found' using errcode = 'P0002';
    end if;
    if v_charge.tenant_id <> v_pay.payer_tenant_id then
      raise exception 'A payment can only be applied to the paying tenant''s own charges' using errcode = 'P0001';
    end if;
    if v_amount > (select b.outstanding from public.charge_balances b where b.charge_id = v_charge.id) then
      raise exception 'Allocation is more than the charge''s outstanding amount' using errcode = 'P0001';
    end if;
    if v_amount > v_left then
      raise exception 'Allocations add up to more than the payment' using errcode = 'P0001';
    end if;
    insert into public.payment_allocations (owner_id, payment_id, charge_id, tenant_id, allocated_amount, created_by)
    values (v_owner, p_payment_id, v_charge.id, v_pay.payer_tenant_id, v_amount, v_owner);
    v_left := v_left - v_amount;
  end loop;
  return v_left;
end;
$$;

-- Records money received from a tenant and applies it, all in one transaction.
create or replace function public.record_payment(
  p_tenant_id uuid,
  p_payment_date date,
  p_amount numeric,
  p_method public.payment_method,
  p_reference text default '',
  p_notes text default '',
  p_allocations jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_id uuid;
begin
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = v_owner) then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be more than zero, with at most 2 decimals' using errcode = '22023';
  end if;
  if p_payment_date is null or p_payment_date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Payment date cannot be in the future' using errcode = '22023';
  end if;
  insert into public.payments (owner_id, payer_tenant_id, payment_date, amount, method, reference, notes, received_by)
  values (v_owner, p_tenant_id, p_payment_date, p_amount, p_method,
          btrim(coalesce(p_reference, '')), btrim(coalesce(p_notes, '')), v_owner)
  returning id into v_id;
  perform public.allocate_payment(v_id, p_allocations);
  return v_id;
end;
$$;

-- Marks a payment as reversed (e.g. bounced cheque, entered twice). Its
-- allocations stop counting, so the charges become outstanding again.
create or replace function public.reverse_payment(p_payment_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for reversing this payment' using errcode = '22023';
  end if;
  update public.payments
     set status = 'reversed', reversal_reason = btrim(p_reason), reversed_at = now(), reversed_by = v_owner
   where id = p_payment_id and owner_id = v_owner and status = 'recorded';
  if not found then
    raise exception 'Payment not found or already reversed' using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Meters
-- ---------------------------------------------------------------------------
create or replace function public.add_meter(
  p_occupancy_id uuid,
  p_meter_type public.meter_type,
  p_meter_number text,
  p_unit_of_measure text,
  p_rate numeric,
  p_fixed_charge numeric,
  p_initial_reading numeric,
  p_active_from date,
  p_multiplier numeric default 1
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_occ public.occupancies%rowtype := public.owned_occupancy(p_occupancy_id);
  v_id uuid;
begin
  if v_occ.status <> 'active' then
    raise exception 'Meters can only be added to a current tenancy' using errcode = 'P0001';
  end if;
  if p_active_from < v_occ.move_in_date then
    raise exception 'Meter start date cannot be before the move-in date' using errcode = '22023';
  end if;
  insert into public.meters (owner_id, occupancy_id, tenant_id, meter_type, meter_number, unit_of_measure, rate,
                             fixed_charge, multiplier, initial_reading, active_from, created_by)
  values (v_owner, v_occ.id, v_occ.tenant_id, p_meter_type, btrim(coalesce(p_meter_number, '')),
          btrim(p_unit_of_measure), p_rate, coalesce(p_fixed_charge, 0), coalesce(p_multiplier, 1),
          p_initial_reading, p_active_from, v_owner)
  returning id into v_id;
  return v_id;
exception
  when unique_violation then
    raise exception 'This tenant already has an active % meter. Close it before adding a new one.', p_meter_type
      using errcode = 'P0001';
end;
$$;

create or replace function public.close_meter(p_meter_id uuid, p_active_to date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  update public.meters
     set active_to = p_active_to
   where id = p_meter_id and owner_id = v_owner and active_to is null and p_active_to >= active_from;
  if not found then
    raise exception 'Meter not found, already closed, or date before its start' using errcode = 'P0002';
  end if;
end;
$$;

-- Records a reading. Readings must move forward in time and must not go down,
-- unless it is a documented correction (meter rollover or replacement), in which
-- case the landlord states the true consumption and a reason.
-- With p_create_charge, also bills the consumption for p_billing_period.
create or replace function public.record_meter_reading(
  p_meter_id uuid,
  p_reading_date date,
  p_reading_value numeric,
  p_note text default '',
  p_create_charge boolean default true,
  p_billing_period date default null,
  p_correction_reason text default null,
  p_corrected_consumption numeric default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_meter public.meters%rowtype;
  v_occ public.occupancies%rowtype;
  v_prev_value numeric;
  v_prev_date date;
  v_consumption numeric;
  v_is_correction boolean := p_correction_reason is not null and btrim(p_correction_reason) <> '';
  v_reading_id uuid;
  v_period date;
  v_amount numeric;
begin
  select * into v_meter from public.meters m where m.id = p_meter_id and m.owner_id = v_owner for update;
  if not found then
    raise exception 'Meter not found' using errcode = 'P0002';
  end if;
  if p_reading_date < v_meter.active_from or (v_meter.active_to is not null and p_reading_date > v_meter.active_to) then
    raise exception 'Reading date is outside the meter''s active dates' using errcode = '22023';
  end if;
  if p_reading_date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Reading date cannot be in the future' using errcode = '22023';
  end if;

  select r.reading_value, r.reading_date into v_prev_value, v_prev_date
    from public.meter_readings r
   where r.meter_id = p_meter_id
   order by r.reading_date desc
   limit 1;
  if not found then
    v_prev_value := v_meter.initial_reading;
    v_prev_date := v_meter.active_from;
  elsif p_reading_date <= v_prev_date then
    raise exception 'Readings must be entered in date order. The last reading was on %.', to_char(v_prev_date, 'DD Mon YYYY')
      using errcode = 'P0001';
  end if;

  if v_is_correction then
    if p_corrected_consumption is null or p_corrected_consumption < 0 then
      raise exception 'Enter the actual units used for a corrected reading' using errcode = '22023';
    end if;
    v_consumption := p_corrected_consumption;
  else
    if p_reading_value < v_prev_value then
      raise exception 'Reading % is lower than the previous reading %. If the meter was replaced or rolled over, record it as a correction.',
        p_reading_value, v_prev_value using errcode = 'P0001';
    end if;
    v_consumption := (p_reading_value - v_prev_value) * v_meter.multiplier;
  end if;

  insert into public.meter_readings (owner_id, meter_id, tenant_id, reading_date, reading_value, previous_reading_snapshot,
                                     previous_reading_date, consumption, is_correction, correction_reason, note, entered_by)
  values (v_owner, p_meter_id, v_meter.tenant_id, p_reading_date, p_reading_value, v_prev_value, v_prev_date,
          round(v_consumption, 3), v_is_correction, coalesce(btrim(p_correction_reason), ''), btrim(coalesce(p_note, '')), v_owner)
  returning id into v_reading_id;

  if p_create_charge then
    select * into v_occ from public.occupancies o where o.id = v_meter.occupancy_id;
    -- Default: the month the usage belongs to (a reading on 31 Jul or 1 Aug bills July).
    v_period := public.month_start(coalesce(p_billing_period, p_reading_date - 1));
    v_amount := round(round(v_consumption, 3) * v_meter.rate + v_meter.fixed_charge, 2);
    if v_amount > 0 then
      begin
        insert into public.charges (owner_id, occupancy_id, tenant_id, charge_type, billing_period, description, issue_date,
                                    due_date, amount, calculation_snapshot, meter_reading_id, created_by)
        values (v_owner, v_meter.occupancy_id, v_meter.tenant_id, v_meter.meter_type::text::public.charge_type, v_period,
                initcap(v_meter.meter_type::text) || ' ' || to_char(v_period, 'Mon YYYY'),
                (now() at time zone 'Asia/Kolkata')::date,
                greatest(public.due_date_for(public.month_start(p_reading_date), v_occ.rent_due_day), p_reading_date),
                v_amount,
                jsonb_build_object(
                  'rule', 'consumption x rate + fixed charge',
                  'meter_number', v_meter.meter_number, 'unit', v_meter.unit_of_measure,
                  'previous_reading', v_prev_value, 'previous_reading_date', v_prev_date,
                  'current_reading', p_reading_value, 'current_reading_date', p_reading_date,
                  'multiplier', v_meter.multiplier, 'consumption', round(v_consumption, 3),
                  'rate', v_meter.rate, 'fixed_charge', v_meter.fixed_charge,
                  'is_correction', v_is_correction, 'correction_reason', p_correction_reason),
                v_reading_id, v_owner);
      exception
        when unique_violation then
          raise exception 'A % bill for % already exists for this tenant. Void it first, or untick "create bill".',
            v_meter.meter_type, to_char(v_period, 'Mon YYYY') using errcode = 'P0001';
      end;
    end if;
  end if;
  return v_reading_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Deposits (Phase 2: money received; deductions and refunds come with settlement in Phase 3)
-- ---------------------------------------------------------------------------
create or replace function public.record_deposit(
  p_occupancy_id uuid,
  p_type public.deposit_txn_type,
  p_amount numeric,
  p_transaction_date date,
  p_method public.payment_method,
  p_reference text default '',
  p_reason text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_occ public.occupancies%rowtype := public.owned_occupancy(p_occupancy_id);
  v_id uuid;
begin
  if p_type not in ('received', 'additional') then
    raise exception 'Only deposits received can be recorded here; deductions and refunds are part of move-out settlement'
      using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be more than zero, with at most 2 decimals' using errcode = '22023';
  end if;
  if p_transaction_date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Date cannot be in the future' using errcode = '22023';
  end if;
  insert into public.deposit_transactions (owner_id, occupancy_id, tenant_id, type, amount, transaction_date, method,
                                           reference, reason, created_by)
  values (v_owner, v_occ.id, v_occ.tenant_id, p_type, p_amount, p_transaction_date, p_method,
          btrim(coalesce(p_reference, '')), btrim(coalesce(p_reason, '')), v_owner)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.reverse_deposit_transaction(p_transaction_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_txn public.deposit_transactions%rowtype;
  v_id uuid;
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for the reversal' using errcode = '22023';
  end if;
  select * into v_txn from public.deposit_transactions d
   where d.id = p_transaction_id and d.owner_id = v_owner for update;
  if not found or v_txn.type = 'reversal' then
    raise exception 'Deposit entry not found' using errcode = 'P0002';
  end if;
  insert into public.deposit_transactions (owner_id, occupancy_id, tenant_id, type, amount, transaction_date, reason,
                                           reverses_id, created_by)
  values (v_owner, v_txn.occupancy_id, v_txn.tenant_id, 'reversal', v_txn.amount,
          (now() at time zone 'Asia/Kolkata')::date, btrim(p_reason), v_txn.id, v_owner)
  returning id into v_id;
  return v_id;
exception
  when unique_violation then
    raise exception 'This entry has already been reversed' using errcode = 'P0001';
end;
$$;

-- ---------------------------------------------------------------------------
-- Dashboard summary for one month (runs with the caller's RLS)
-- ---------------------------------------------------------------------------
create or replace function public.landlord_month_summary(p_period date)
returns table (
  rent_billed numeric, rent_outstanding numeric,
  utilities_billed numeric, utilities_outstanding numeric,
  collected numeric, overdue_total numeric, overdue_tenants bigint, unallocated_total numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  with b as (
    select * from public.charge_balances where owner_id = auth.uid() and status = 'posted'
  )
  select
    coalesce((select sum(amount - credited) from b where charge_type = 'rent' and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(outstanding) from b where charge_type = 'rent' and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(amount - credited) from b where charge_type in ('electricity', 'water') and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(outstanding) from b where charge_type in ('electricity', 'water') and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(p.amount) from public.payments p
               where p.owner_id = auth.uid() and p.status = 'recorded'
                 and p.payment_date >= public.month_start(p_period)
                 and p.payment_date < (public.month_start(p_period) + interval '1 month')::date), 0),
    coalesce((select sum(outstanding) from b where payment_status = 'overdue'), 0),
    (select count(distinct tenant_id) from b where payment_status = 'overdue'),
    coalesce((select sum(unallocated) from public.payment_balances where owner_id = auth.uid() and status = 'recorded'), 0);
$$;

-- When a tenant moves out, reduce rent already charged for the move-out month
-- (and any later month) to the days actually stayed, with a credit. The credit
-- never exceeds what is still unpaid; anything already overpaid is shown in the
-- move-out settlement (Phase 3).
create or replace function public.occupancies_after_move_out()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v record;
  v_expected numeric;
  v_credit numeric;
begin
  if not (old.status = 'active' and new.status = 'vacated') then
    return null;
  end if;
  for v in
    select b.charge_id, b.amount, b.credited, b.outstanding, b.billing_period
      from public.charge_balances b
     where b.occupancy_id = new.id and b.charge_type = 'rent' and b.status = 'posted'
       and b.billing_period >= public.month_start(new.move_out_date)
  loop
    select pr.amount into v_expected
      from public.prorated_rent(new.agreed_rent, new.move_in_date, new.move_out_date, v.billing_period) pr;
    v_credit := least(v.amount - v.credited - v_expected, v.outstanding);
    if v_credit > 0 then
      insert into public.charge_credits (owner_id, charge_id, tenant_id, amount, reason, created_by)
      values (new.owner_id, v.charge_id, new.tenant_id, v_credit,
              'Part month: moved out on ' || to_char(new.move_out_date, 'DD Mon YYYY'), coalesce(auth.uid(), new.owner_id));
    end if;
  end loop;
  return null;
end;
$$;
create trigger occupancies_after_move_out after update of status on public.occupancies
  for each row execute function public.occupancies_after_move_out();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table public.meters enable row level security;
alter table public.meter_readings enable row level security;
alter table public.charges enable row level security;
alter table public.charge_credits enable row level security;
alter table public.payments enable row level security;
alter table public.payment_allocations enable row level security;
alter table public.deposit_transactions enable row level security;

-- Read-only for both roles; all writes go through the functions above.
create policy meters_select on public.meters for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
create policy meter_readings_select on public.meter_readings for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
create policy charges_select on public.charges for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
create policy charge_credits_select on public.charge_credits for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
create policy payments_select on public.payments for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or payer_tenant_id = public.my_tenant_id());
create policy payment_allocations_select on public.payment_allocations for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
create policy deposit_transactions_select on public.deposit_transactions for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());

revoke all on public.meters, public.meter_readings, public.charges, public.charge_credits, public.payments,
  public.payment_allocations, public.deposit_transactions,
  public.charge_balances, public.payment_balances, public.deposit_balances from anon, authenticated;
grant select on public.meters, public.meter_readings, public.charges, public.charge_credits, public.payments,
  public.payment_allocations, public.deposit_transactions,
  public.charge_balances, public.payment_balances, public.deposit_balances to authenticated;

revoke execute on all functions in schema public from public, anon, authenticated;
-- Re-grant Phase 1 functions (the blanket revoke above covers them too).
grant execute on function public.current_user_role() to authenticated;
grant execute on function public.is_landlord() to authenticated;
grant execute on function public.my_tenant_id() to authenticated;
grant execute on function public.create_tenant_invitation(uuid, text) to authenticated;
grant execute on function public.revoke_tenant_invitation(uuid) to authenticated;
grant execute on function public.update_my_contact(text, text, text) to authenticated;
grant execute on function public.get_my_landlord_contacts() to authenticated;
grant execute on function public.get_invitation_preview(text) to anon, authenticated;
grant execute on function public.hash_invite_token(text) to authenticated;
-- Phase 2
grant execute on function public.month_start(date) to authenticated;
grant execute on function public.prorated_rent(numeric, date, date, date) to authenticated;
grant execute on function public.due_date_for(date, int) to authenticated;
grant execute on function public.generate_rent_charges(date) to authenticated;
grant execute on function public.add_charge(uuid, public.charge_type, date, numeric, text, date) to authenticated;
grant execute on function public.void_charge(uuid, text) to authenticated;
grant execute on function public.credit_charge(uuid, numeric, text) to authenticated;
grant execute on function public.allocate_payment(uuid, jsonb) to authenticated;
grant execute on function public.record_payment(uuid, date, numeric, public.payment_method, text, text, jsonb) to authenticated;
grant execute on function public.reverse_payment(uuid, text) to authenticated;
grant execute on function public.add_meter(uuid, public.meter_type, text, text, numeric, numeric, numeric, date, numeric) to authenticated;
grant execute on function public.close_meter(uuid, date) to authenticated;
grant execute on function public.record_meter_reading(uuid, date, numeric, text, boolean, date, text, numeric) to authenticated;
grant execute on function public.record_deposit(uuid, public.deposit_txn_type, numeric, date, public.payment_method, text, text) to authenticated;
grant execute on function public.reverse_deposit_transaction(uuid, text) to authenticated;
grant execute on function public.landlord_month_summary(date) to authenticated;


-- =====================================================================
-- 20261212000200_phase3_settlement.sql
-- =====================================================================
-- RentMate Phase 3: move-out settlement (BRD 5.4, FR-017) and tenant-visible statements.
--
-- Flow: tenant moves out -> landlord records final readings -> landlord proposes
-- deductions (category, amount, reason, evidence) -> preview -> landlord approves
-- (locks everything, applies the deposit) -> landlord records the refund.
--
-- Settlement maths, each item counted once:
--   deposit held       H  (received + additional - reversals)
--   rent overpaid      O  (rent already paid for days after the move-out date; the
--                          move-out credit could not reduce a bill that was already paid)
--   unpaid dues        D  (outstanding charges of this tenancy)
--   deductions         X  (approved at settlement)
--   net = H + O - D - X  > 0: refund to tenant;  < 0: tenant still owes (never clamped to 0)
-- On approval O is credited on the rent bill and moved into the deposit (so it is
-- refunded with it), then the deposit pays the dues first (a "deposit" payment allocated to the
-- charges, mirrored by an "applied to dues" deposit deduction), then the deductions.
-- A deduction larger than what is left becomes a new charge to the tenant.

-- ---------------------------------------------------------------------------
-- Schema changes
-- ---------------------------------------------------------------------------
alter table public.payments
  add column source text not null default 'tenant' check (source in ('tenant', 'deposit'));

create type public.deduction_category as enum ('applied_to_dues', 'damage', 'cleaning', 'repair', 'missing_item', 'other');

alter table public.deposit_transactions
  add column category public.deduction_category,
  add column payment_id uuid references public.payments (id),
  add column from_charge_id uuid references public.charges (id),
  add constraint deposit_deduction_has_category check ((type = 'deduction') = (category is not null));

create table public.settlement_deductions (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles (id),
  occupancy_id   uuid not null references public.occupancies (id),
  tenant_id      uuid not null references public.tenants (id),
  category       public.deduction_category not null check (category <> 'applied_to_dues'),
  amount         numeric(12, 2) not null check (amount > 0),
  reason         text not null check (char_length(btrim(reason)) >= 3 and char_length(reason) <= 500),
  evidence_note  text not null default '' check (char_length(evidence_note) <= 500),
  status         text not null default 'proposed' check (status in ('proposed', 'approved', 'withdrawn')),
  created_by     uuid not null,
  created_at     timestamptz not null default now()
);
create index settlement_deductions_occupancy_idx on public.settlement_deductions (occupancy_id);

create table public.settlements (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references public.profiles (id),
  occupancy_id      uuid not null unique references public.occupancies (id),
  tenant_id         uuid not null references public.tenants (id),
  deposit_held      numeric(12, 2) not null,
  rent_overpaid     numeric(12, 2) not null default 0,
  unpaid_dues       numeric(12, 2) not null,
  deductions_total  numeric(12, 2) not null,
  applied_to_dues   numeric(12, 2) not null,
  extra_charged     numeric(12, 2) not null,
  refund_due        numeric(12, 2) not null check (refund_due >= 0),
  tenant_payable    numeric(12, 2) not null check (tenant_payable >= 0),
  net               numeric(12, 2) not null,
  statement         jsonb not null,
  status            text not null default 'refund_pending' check (status in ('refund_pending', 'closed')),
  approved_by       uuid not null,
  approved_at       timestamptz not null default now(),
  refund_txn_id     uuid references public.deposit_transactions (id),
  refunded_at       timestamptz,
  note              text not null default '' check (char_length(note) <= 1000),
  constraint settlements_net_consistent check (net = refund_due - tenant_payable)
);
create index settlements_owner_idx on public.settlements (owner_id);

create trigger audit_settlement_deductions after insert or update or delete on public.settlement_deductions
  for each row execute function public.audit_row_change();
create trigger audit_settlements after insert or update or delete on public.settlements
  for each row execute function public.audit_row_change();

-- Keep the balance view's column list stable (payments gained a column).
create or replace view public.payment_balances with (security_invoker = true) as
select
  p.id, p.receipt_number, p.owner_id, p.payer_tenant_id, p.payment_date, p.amount, p.method, p.reference, p.notes,
  p.status, p.reversal_reason, p.reversed_at, p.reversed_by, p.received_by, p.created_at,
  coalesce((select sum(a.allocated_amount) from public.payment_allocations a where a.payment_id = p.id), 0)::numeric(12, 2) as allocated,
  (p.amount - coalesce((select sum(a.allocated_amount) from public.payment_allocations a where a.payment_id = p.id), 0))::numeric(12, 2) as unallocated,
  p.source
from public.payments p;

-- ---------------------------------------------------------------------------
-- Guards: nothing about a tenancy's deposit changes after its settlement.
-- ---------------------------------------------------------------------------
create or replace function public.assert_not_settled(p_occupancy_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.settlements s where s.occupancy_id = p_occupancy_id) then
    raise exception 'This tenancy has already been settled' using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.deposit_transactions_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Settlement approval and refunds set this flag; everything else is blocked once settled.
  if coalesce(current_setting('rentmate.settling', true), '') <> 'on' then
    perform public.assert_not_settled(new.occupancy_id);
  end if;
  return new;
end;
$$;
create trigger deposit_transactions_guard before insert on public.deposit_transactions
  for each row execute function public.deposit_transactions_guard();

-- ---------------------------------------------------------------------------
-- Deductions (before approval only)
-- ---------------------------------------------------------------------------
create or replace function public.add_settlement_deduction(
  p_occupancy_id uuid,
  p_category public.deduction_category,
  p_amount numeric,
  p_reason text,
  p_evidence_note text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_occ public.occupancies%rowtype := public.owned_occupancy(p_occupancy_id);
  v_id uuid;
begin
  perform public.assert_not_settled(v_occ.id);
  if v_occ.status <> 'vacated' then
    raise exception 'Record the move-out before adding deductions' using errcode = 'P0001';
  end if;
  if p_category = 'applied_to_dues' then
    raise exception 'Unpaid bills are included automatically; do not add them as deductions' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be more than zero, with at most 2 decimals' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for the deduction' using errcode = '22023';
  end if;
  insert into public.settlement_deductions (owner_id, occupancy_id, tenant_id, category, amount, reason, evidence_note, created_by)
  values (v_owner, v_occ.id, v_occ.tenant_id, p_category, p_amount, btrim(p_reason), btrim(coalesce(p_evidence_note, '')), v_owner)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.withdraw_settlement_deduction(p_deduction_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_occ uuid;
begin
  select d.occupancy_id into v_occ from public.settlement_deductions d
   where d.id = p_deduction_id and d.owner_id = v_owner and d.status = 'proposed' for update;
  if not found then
    raise exception 'Deduction not found' using errcode = 'P0002';
  end if;
  perform public.assert_not_settled(v_occ);
  update public.settlement_deductions set status = 'withdrawn' where id = p_deduction_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Preview (read-only; also used by approval so both always agree)
-- ---------------------------------------------------------------------------
create or replace function public.settlement_preview(p_occupancy_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_occ public.occupancies%rowtype;
  v_dep record;
  v_dues jsonb;
  v_ded jsonb;
  v_d numeric;
  v_x numeric;
  v_net numeric;
  v_over jsonb;
  v_o numeric;
begin
  select * into v_occ from public.occupancies o
   where o.id = p_occupancy_id
     and ((o.owner_id = auth.uid() and public.is_landlord()) or o.tenant_id = public.my_tenant_id());
  if not found then
    raise exception 'Tenancy not found' using errcode = 'P0002';
  end if;

  select * into v_dep from public.deposit_balances b where b.occupancy_id = v_occ.id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'charge_id', b.charge_id, 'description', b.description, 'charge_type', b.charge_type,
           'billing_period', b.billing_period, 'due_date', b.due_date, 'outstanding', b.outstanding)
           order by b.due_date, b.charge_type), '[]'::jsonb),
         coalesce(sum(b.outstanding), 0)
    into v_dues, v_d
    from public.charge_balances b
   where b.occupancy_id = v_occ.id and b.status = 'posted' and b.outstanding > 0;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', d.id, 'category', d.category, 'amount', d.amount, 'reason', d.reason, 'evidence_note', d.evidence_note)
           order by d.created_at), '[]'::jsonb),
         coalesce(sum(d.amount), 0)
    into v_ded, v_x
    from public.settlement_deductions d
   where d.occupancy_id = v_occ.id and d.status in ('proposed', 'approved');

  -- Rent bills for the move-out month (or later) that were paid beyond the days stayed.
  select coalesce(jsonb_agg(jsonb_build_object(
           'charge_id', x.charge_id, 'description', x.description, 'billing_period', x.billing_period,
           'amount', x.excess) order by x.billing_period), '[]'::jsonb),
         coalesce(sum(x.excess), 0)
    into v_over, v_o
    from (
      select b.charge_id, b.description, b.billing_period,
             (b.amount - b.credited
              - (select pr.amount from public.prorated_rent(v_occ.agreed_rent, v_occ.move_in_date,
                                                            v_occ.move_out_date, b.billing_period) pr))::numeric(12, 2) as excess
        from public.charge_balances b
       where v_occ.status = 'vacated' and v_occ.move_out_date is not null
         and b.occupancy_id = v_occ.id and b.charge_type = 'rent' and b.status = 'posted'
         and b.billing_period >= public.month_start(v_occ.move_out_date)
    ) x
   where x.excess > 0;

  v_net := v_dep.held + v_o - v_d - v_x;
  return jsonb_build_object(
    'occupancy_id', v_occ.id,
    'tenant_id', v_occ.tenant_id,
    'move_in_date', v_occ.move_in_date,
    'move_out_date', v_occ.move_out_date,
    'status', v_occ.status,
    'deposit_agreed', v_occ.deposit_agreed,
    'deposit_received', v_dep.received,
    'deposit_held', v_dep.held,
    'rent_overpaid', v_over,
    'rent_overpaid_total', v_o,
    'advance_unallocated', coalesce((select sum(p.unallocated) from public.payment_balances p
                                      where p.payer_tenant_id = v_occ.tenant_id and p.owner_id = v_occ.owner_id
                                        and p.status = 'recorded'), 0),
    'unpaid_charges', v_dues,
    'unpaid_total', v_d,
    'deductions', v_ded,
    'deductions_total', v_x,
    'net', v_net,
    'refund_due', greatest(v_net, 0),
    'tenant_payable', greatest(-v_net, 0),
    'open_meters', (select count(*) from public.meters m where m.occupancy_id = v_occ.id and m.active_to is null),
    'settled', exists (select 1 from public.settlements s where s.occupancy_id = v_occ.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Approval
-- ---------------------------------------------------------------------------
create or replace function public.approve_settlement(p_occupancy_id uuid, p_note text default '')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_occ public.occupancies%rowtype := public.owned_occupancy(p_occupancy_id);
  v_preview jsonb;
  v_held numeric;
  v_over numeric;
  v_o record;
  v_dues numeric;
  v_avail numeric;
  v_apply numeric;
  v_payment uuid;
  v_ded record;
  v_from_dep numeric;
  v_extra numeric := 0;
  v_extra_total numeric := 0;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_id uuid;
begin
  perform public.assert_not_settled(v_occ.id);
  if v_occ.status <> 'vacated' then
    raise exception 'Record the move-out before settling' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.meters m where m.occupancy_id = v_occ.id and m.active_to is null) then
    raise exception 'Close the tenant''s meters (after the final reading) before settling' using errcode = 'P0001';
  end if;

  v_preview := public.settlement_preview(v_occ.id);
  v_held := (v_preview ->> 'deposit_held')::numeric;
  v_over := (v_preview ->> 'rent_overpaid_total')::numeric;
  v_dues := (v_preview ->> 'unpaid_total')::numeric;
  perform set_config('rentmate.settling', 'on', true);

  -- 0. Rent paid for days after move-out: credit the bill and move the money into the deposit.
  for v_o in
    select (e ->> 'charge_id')::uuid as charge_id, (e ->> 'amount')::numeric as amount, e ->> 'description' as description
      from jsonb_array_elements(v_preview -> 'rent_overpaid') e
  loop
    insert into public.charge_credits (owner_id, charge_id, tenant_id, amount, reason, created_by)
    values (v_owner, v_o.charge_id, v_occ.tenant_id, v_o.amount,
            'Part month: moved out on ' || to_char(v_occ.move_out_date, 'DD Mon YYYY') || ' (already paid; returned at settlement)',
            v_owner);
    insert into public.deposit_transactions (owner_id, occupancy_id, tenant_id, type, amount, transaction_date, reason,
                                             from_charge_id, approved_by, created_by)
    values (v_owner, v_occ.id, v_occ.tenant_id, 'additional', v_o.amount, v_today,
            left('Rent paid for days after move-out (' || v_o.description || ')', 500), v_o.charge_id, v_owner, v_owner);
  end loop;
  v_avail := v_held + v_over;

  -- 1. Deposit pays unpaid bills, oldest first.
  v_apply := least(v_dues, v_avail);
  if v_apply > 0 then
    insert into public.payments (owner_id, payer_tenant_id, payment_date, amount, method, reference, notes, received_by, source)
    values (v_owner, v_occ.tenant_id, v_today, v_apply, 'other', 'Security deposit',
            'Deposit applied to unpaid bills at move-out', v_owner, 'deposit')
    returning id into v_payment;
    perform public.allocate_payment_internal(v_payment, v_occ.id);
    insert into public.deposit_transactions (owner_id, occupancy_id, tenant_id, type, category, amount, transaction_date,
                                             reason, payment_id, approved_by, created_by)
    values (v_owner, v_occ.id, v_occ.tenant_id, 'deduction', 'applied_to_dues', v_apply, v_today,
            'Applied to unpaid bills', v_payment, v_owner, v_owner);
    v_avail := v_avail - v_apply;
  end if;

  -- 2. Approved deductions come out of what is left; any excess is billed to the tenant.
  for v_ded in
    select * from public.settlement_deductions d
     where d.occupancy_id = v_occ.id and d.status = 'proposed'
     order by d.created_at
     for update
  loop
    v_from_dep := least(v_ded.amount, v_avail);
    if v_from_dep > 0 then
      insert into public.deposit_transactions (owner_id, occupancy_id, tenant_id, type, category, amount, transaction_date,
                                               reason, approved_by, created_by)
      values (v_owner, v_occ.id, v_occ.tenant_id, 'deduction', v_ded.category, v_from_dep, v_today,
              v_ded.reason || case when v_ded.evidence_note <> '' then ' (evidence: ' || v_ded.evidence_note || ')' else '' end,
              v_owner, v_owner);
      v_avail := v_avail - v_from_dep;
    end if;
    v_extra := v_ded.amount - v_from_dep;
    if v_extra > 0 then
      insert into public.charges (owner_id, occupancy_id, tenant_id, charge_type, billing_period, description, issue_date,
                                  due_date, amount, calculation_snapshot, created_by)
      values (v_owner, v_occ.id, v_occ.tenant_id, 'other', public.month_start(v_today),
              left('Deduction beyond deposit: ' || v_ded.reason, 200), v_today, v_today + 7, v_extra,
              jsonb_build_object('rule', 'settlement deduction exceeding deposit', 'deduction_id', v_ded.id,
                                 'deduction_amount', v_ded.amount, 'covered_by_deposit', v_from_dep),
              v_owner);
      v_extra_total := v_extra_total + v_extra;
    end if;
    update public.settlement_deductions set status = 'approved' where id = v_ded.id;
  end loop;

  insert into public.settlements (owner_id, occupancy_id, tenant_id, deposit_held, rent_overpaid, unpaid_dues, deductions_total,
                                  applied_to_dues, extra_charged, refund_due, tenant_payable, net, statement,
                                  status, approved_by, note)
  values (v_owner, v_occ.id, v_occ.tenant_id, v_held, v_over, v_dues, (v_preview ->> 'deductions_total')::numeric,
          v_apply, v_extra_total, v_avail, (v_dues - v_apply) + v_extra_total,
          v_avail - ((v_dues - v_apply) + v_extra_total),
          v_preview, case when v_avail = 0 then 'closed' else 'refund_pending' end, v_owner, btrim(coalesce(p_note, '')))
  returning id into v_id;

  perform set_config('rentmate.settling', 'off', true);
  return v_id;
end;
$$;

-- Allocates a deposit payment to one tenancy's unpaid charges, oldest first.
create or replace function public.allocate_payment_internal(p_payment_id uuid, p_occupancy_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pay public.payments%rowtype;
  v_left numeric;
  v record;
  v_amount numeric;
begin
  select * into v_pay from public.payments p where p.id = p_payment_id for update;
  v_left := v_pay.amount;
  for v in
    select b.charge_id, b.outstanding from public.charge_balances b
     where b.occupancy_id = p_occupancy_id and b.status = 'posted' and b.outstanding > 0
     order by b.due_date, b.billing_period, b.charge_type
  loop
    exit when v_left <= 0;
    v_amount := least(v_left, v.outstanding);
    insert into public.payment_allocations (owner_id, payment_id, charge_id, tenant_id, allocated_amount, created_by)
    values (v_pay.owner_id, p_payment_id, v.charge_id, v_pay.payer_tenant_id, v_amount, v_pay.received_by);
    v_left := v_left - v_amount;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Refund (separate step, with date, method and reference)
-- ---------------------------------------------------------------------------
create or replace function public.record_settlement_refund(
  p_settlement_id uuid,
  p_date date,
  p_method public.payment_method,
  p_reference text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_set public.settlements%rowtype;
  v_txn uuid;
begin
  select * into v_set from public.settlements s where s.id = p_settlement_id and s.owner_id = v_owner for update;
  if not found then
    raise exception 'Settlement not found' using errcode = 'P0002';
  end if;
  if v_set.status <> 'refund_pending' or v_set.refund_due <= 0 then
    raise exception 'There is no refund to record for this settlement' using errcode = 'P0001';
  end if;
  if p_date is null or p_date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Refund date cannot be in the future' using errcode = '22023';
  end if;
  perform set_config('rentmate.settling', 'on', true);
  insert into public.deposit_transactions (owner_id, occupancy_id, tenant_id, type, amount, transaction_date, method,
                                           reference, reason, approved_by, created_by)
  values (v_owner, v_set.occupancy_id, v_set.tenant_id, 'refund', v_set.refund_due, p_date, p_method,
          btrim(coalesce(p_reference, '')), 'Deposit refund at move-out', v_owner, v_owner)
  returning id into v_txn;
  perform set_config('rentmate.settling', 'off', true);
  update public.settlements set status = 'closed', refund_txn_id = v_txn, refunded_at = now() where id = p_settlement_id;
  return v_txn;
end;
$$;

-- Settled tenancies' deposit entries can no longer be reversed (re-define Phase 2 function).
create or replace function public.reverse_deposit_transaction(p_transaction_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_txn public.deposit_transactions%rowtype;
  v_id uuid;
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for the reversal' using errcode = '22023';
  end if;
  select * into v_txn from public.deposit_transactions d
   where d.id = p_transaction_id and d.owner_id = v_owner for update;
  if not found or v_txn.type not in ('received', 'additional') or v_txn.from_charge_id is not null then
    raise exception 'Only deposits received can be reversed here' using errcode = 'P0002';
  end if;
  insert into public.deposit_transactions (owner_id, occupancy_id, tenant_id, type, amount, transaction_date, reason,
                                           reverses_id, created_by)
  values (v_owner, v_txn.occupancy_id, v_txn.tenant_id, 'reversal', v_txn.amount,
          (now() at time zone 'Asia/Kolkata')::date, btrim(p_reason), v_txn.id, v_owner)
  returning id into v_id;
  return v_id;
exception
  when unique_violation then
    raise exception 'This entry has already been reversed' using errcode = 'P0001';
end;
$$;

-- Deposit payments cannot be reversed like normal payments (re-define Phase 2 function).
create or replace function public.reverse_payment(p_payment_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for reversing this payment' using errcode = '22023';
  end if;
  update public.payments
     set status = 'reversed', reversal_reason = btrim(p_reason), reversed_at = now(), reversed_by = v_owner
   where id = p_payment_id and owner_id = v_owner and status = 'recorded' and source = 'tenant';
  if not found then
    raise exception 'Payment not found, already reversed, or part of a settlement' using errcode = 'P0002';
  end if;
end;
$$;

-- "Collected" counts only money received from tenants, not deposit applied to bills
-- (that money was already received as a deposit). Re-defines the Phase 2 function.
create or replace function public.landlord_month_summary(p_period date)
returns table (
  rent_billed numeric, rent_outstanding numeric,
  utilities_billed numeric, utilities_outstanding numeric,
  collected numeric, overdue_total numeric, overdue_tenants bigint, unallocated_total numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  with b as (
    select * from public.charge_balances where owner_id = auth.uid() and status = 'posted'
  )
  select
    coalesce((select sum(amount - credited) from b where charge_type = 'rent' and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(outstanding) from b where charge_type = 'rent' and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(amount - credited) from b where charge_type in ('electricity', 'water') and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(outstanding) from b where charge_type in ('electricity', 'water') and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(p.amount) from public.payments p
               where p.owner_id = auth.uid() and p.status = 'recorded' and p.source = 'tenant'
                 and p.payment_date >= public.month_start(p_period)
                 and p.payment_date < (public.month_start(p_period) + interval '1 month')::date), 0),
    coalesce((select sum(outstanding) from b where payment_status = 'overdue'), 0),
    (select count(distinct tenant_id) from b where payment_status = 'overdue'),
    coalesce((select sum(unallocated) from public.payment_balances where owner_id = auth.uid() and status = 'recorded'), 0);
$$;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
alter table public.settlement_deductions enable row level security;
alter table public.settlements enable row level security;

create policy settlement_deductions_select on public.settlement_deductions for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
create policy settlements_select on public.settlements for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());

revoke all on public.settlement_deductions, public.settlements, public.payment_balances from anon, authenticated;
grant select on public.settlement_deductions, public.settlements, public.payment_balances to authenticated;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.current_user_role() to authenticated;
grant execute on function public.is_landlord() to authenticated;
grant execute on function public.my_tenant_id() to authenticated;
grant execute on function public.create_tenant_invitation(uuid, text) to authenticated;
grant execute on function public.revoke_tenant_invitation(uuid) to authenticated;
grant execute on function public.update_my_contact(text, text, text) to authenticated;
grant execute on function public.get_my_landlord_contacts() to authenticated;
grant execute on function public.get_invitation_preview(text) to anon, authenticated;
grant execute on function public.hash_invite_token(text) to authenticated;
grant execute on function public.month_start(date) to authenticated;
grant execute on function public.prorated_rent(numeric, date, date, date) to authenticated;
grant execute on function public.due_date_for(date, int) to authenticated;
grant execute on function public.generate_rent_charges(date) to authenticated;
grant execute on function public.add_charge(uuid, public.charge_type, date, numeric, text, date) to authenticated;
grant execute on function public.void_charge(uuid, text) to authenticated;
grant execute on function public.credit_charge(uuid, numeric, text) to authenticated;
grant execute on function public.allocate_payment(uuid, jsonb) to authenticated;
grant execute on function public.record_payment(uuid, date, numeric, public.payment_method, text, text, jsonb) to authenticated;
grant execute on function public.reverse_payment(uuid, text) to authenticated;
grant execute on function public.add_meter(uuid, public.meter_type, text, text, numeric, numeric, numeric, date, numeric) to authenticated;
grant execute on function public.close_meter(uuid, date) to authenticated;
grant execute on function public.record_meter_reading(uuid, date, numeric, text, boolean, date, text, numeric) to authenticated;
grant execute on function public.record_deposit(uuid, public.deposit_txn_type, numeric, date, public.payment_method, text, text) to authenticated;
grant execute on function public.reverse_deposit_transaction(uuid, text) to authenticated;
grant execute on function public.landlord_month_summary(date) to authenticated;
-- Phase 3
grant execute on function public.add_settlement_deduction(uuid, public.deduction_category, numeric, text, text) to authenticated;
grant execute on function public.withdraw_settlement_deduction(uuid) to authenticated;
grant execute on function public.settlement_preview(uuid) to authenticated;
grant execute on function public.approve_settlement(uuid, text) to authenticated;
grant execute on function public.record_settlement_refund(uuid, date, public.payment_method, text) to authenticated;


-- =====================================================================
-- 20261212000300_phase4_maintenance.sql
-- =====================================================================
-- RentMate Phase 4: maintenance tickets (FR-014, AC-11), photo attachments in a
-- private storage bucket, status history, and repair expenses.
--
-- Who can do what:
--   tenant   : raise a ticket for their current unit, add photos and comments to own
--              open tickets, cancel own ticket while it is still open, read own tickets.
--   landlord : read tickets for own properties, raise tickets for own units, change
--              status / priority / assignee / resolution, comment, add photos,
--              record repair expenses (never visible to tenants).
-- Every change is written to ticket_events, which both sides can read.

-- ---------------------------------------------------------------------------
-- Types and tables
-- ---------------------------------------------------------------------------
create type public.ticket_category as enum ('plumbing', 'electrical', 'appliance', 'furniture', 'cleaning', 'pest_control', 'internet', 'other');
create type public.ticket_priority as enum ('low', 'normal', 'high', 'urgent');
create type public.ticket_status as enum ('open', 'in_progress', 'on_hold', 'resolved', 'closed', 'cancelled');

create table public.maintenance_tickets (
  id               uuid primary key default gen_random_uuid(),
  ticket_number    bigint generated always as identity unique,
  owner_id         uuid not null references public.profiles (id),
  property_id      uuid not null references public.properties (id),
  unit_id          uuid not null references public.units (id),
  occupancy_id     uuid references public.occupancies (id),
  tenant_id        uuid references public.tenants (id),
  category         public.ticket_category not null,
  title            text not null check (char_length(btrim(title)) between 3 and 120),
  description      text not null default '' check (char_length(description) <= 2000),
  priority         public.ticket_priority not null default 'normal',
  status           public.ticket_status not null default 'open',
  assignee         text not null default '' check (char_length(assignee) <= 120),
  resolution_note  text not null default '' check (char_length(resolution_note) <= 2000),
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  resolved_at      timestamptz,
  closed_at        timestamptz,
  constraint tickets_resolution_needed check (status not in ('resolved', 'closed') or char_length(btrim(resolution_note)) >= 3),
  constraint tickets_tenant_with_occupancy check ((tenant_id is null) = (occupancy_id is null))
);
create index maintenance_tickets_owner_status_idx on public.maintenance_tickets (owner_id, status, created_at desc);
create index maintenance_tickets_tenant_idx on public.maintenance_tickets (tenant_id, created_at desc);

create table public.ticket_events (
  id          uuid primary key default gen_random_uuid(),
  ticket_id   uuid not null references public.maintenance_tickets (id),
  owner_id    uuid not null references public.profiles (id),
  tenant_id   uuid references public.tenants (id),
  actor_id    uuid not null,
  actor_role  public.user_role not null,
  event_type  text not null check (event_type in ('created', 'status', 'priority', 'assignee', 'resolution', 'comment', 'photo')),
  from_value  text,
  to_value    text,
  message     text not null default '' check (char_length(message) <= 2000),
  created_at  timestamptz not null default now()
);
create index ticket_events_ticket_idx on public.ticket_events (ticket_id, created_at);

create table public.ticket_attachments (
  id            uuid primary key default gen_random_uuid(),
  ticket_id     uuid not null references public.maintenance_tickets (id),
  owner_id      uuid not null references public.profiles (id),
  tenant_id     uuid references public.tenants (id),
  storage_path  text not null unique check (char_length(storage_path) <= 300),
  file_type     text not null check (file_type in ('image/jpeg', 'image/png', 'image/webp')),
  file_size     bigint not null check (file_size > 0 and file_size <= 5242880),
  uploaded_by   uuid not null,
  created_at    timestamptz not null default now()
);
create index ticket_attachments_ticket_idx on public.ticket_attachments (ticket_id);

create table public.repair_expenses (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references public.profiles (id),
  property_id   uuid not null references public.properties (id),
  unit_id       uuid references public.units (id),
  ticket_id     uuid references public.maintenance_tickets (id),
  expense_date  date not null,
  amount        numeric(12, 2) not null check (amount > 0),
  vendor        text not null default '' check (char_length(vendor) <= 120),
  description   text not null check (char_length(btrim(description)) between 3 and 500),
  method        public.payment_method not null,
  reference     text not null default '' check (char_length(reference) <= 120),
  status        text not null default 'recorded' check (status in ('recorded', 'void')),
  void_reason   text,
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  constraint repair_expense_void_reason check (status = 'recorded' or char_length(btrim(coalesce(void_reason, ''))) >= 3)
);
create index repair_expenses_owner_date_idx on public.repair_expenses (owner_id, expense_date desc);
create index repair_expenses_ticket_idx on public.repair_expenses (ticket_id);

create trigger audit_maintenance_tickets after insert or update or delete on public.maintenance_tickets
  for each row execute function public.audit_row_change();
create trigger audit_ticket_attachments after insert or update or delete on public.ticket_attachments
  for each row execute function public.audit_row_change();
create trigger audit_repair_expenses after insert or update or delete on public.repair_expenses
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------------------
-- Access helpers (also used by the storage policies)
-- ---------------------------------------------------------------------------
create or replace function public.can_view_ticket(p_ticket_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.maintenance_tickets t
     where t.id = p_ticket_id
       and ((t.owner_id = auth.uid() and public.is_landlord()) or (t.tenant_id is not null and t.tenant_id = public.my_tenant_id()))
  );
$$;

-- Tenants may add to their own ticket only while it is not finished.
create or replace function public.can_add_to_ticket(p_ticket_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.maintenance_tickets t
     where t.id = p_ticket_id
       and ((t.owner_id = auth.uid() and public.is_landlord())
            or (t.tenant_id is not null and t.tenant_id = public.my_tenant_id()
                and t.status not in ('resolved', 'closed', 'cancelled')))
  );
$$;

-- Storage object names are "<ticket id>/<random>.<ext>". Bad names are simply refused.
create or replace function public.ticket_id_from_path(p_name text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  return split_part(p_name, '/', 1)::uuid;
exception
  when others then return null;
end;
$$;

create or replace function public.log_ticket_event(
  p_ticket public.maintenance_tickets, p_type text, p_from text, p_to text, p_message text default ''
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.ticket_events (ticket_id, owner_id, tenant_id, actor_id, actor_role, event_type, from_value, to_value, message)
  values (p_ticket.id, p_ticket.owner_id, p_ticket.tenant_id, auth.uid(), public.current_user_role(), p_type, p_from, p_to, coalesce(p_message, ''));
$$;

-- ---------------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------------
-- Tenant: raise a ticket for the unit they currently live in.
create or replace function public.create_my_ticket(p_category public.ticket_category, p_title text, p_description text default '')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := public.my_tenant_id();
  v_occ public.occupancies%rowtype;
  v_ticket public.maintenance_tickets;
  v_property uuid;
begin
  if v_tenant is null or public.current_user_role() <> 'tenant' then
    raise exception 'Only tenants can raise requests here' using errcode = '42501';
  end if;
  select * into v_occ from public.occupancies o
   where o.tenant_id = v_tenant and o.status = 'active'
   order by o.move_in_date desc limit 1;
  if not found then
    raise exception 'You need a current tenancy to raise a request' using errcode = 'P0001';
  end if;
  if char_length(btrim(coalesce(p_title, ''))) < 3 then
    raise exception 'Give the request a short title' using errcode = '22023';
  end if;
  select u.property_id into v_property from public.units u where u.id = v_occ.unit_id;
  insert into public.maintenance_tickets (owner_id, property_id, unit_id, occupancy_id, tenant_id, category, title, description, created_by)
  values (v_occ.owner_id, v_property, v_occ.unit_id, v_occ.id, v_tenant, p_category, btrim(p_title), btrim(coalesce(p_description, '')), auth.uid())
  returning * into v_ticket;
  perform public.log_ticket_event(v_ticket, 'created', null, 'open', '');
  return v_ticket.id;
end;
$$;

-- Landlord: raise a ticket for one of their units (e.g. found during an inspection).
-- If someone lives there and p_tenant_id is given, the ticket is shared with that tenant.
create or replace function public.create_unit_ticket(
  p_unit_id uuid, p_category public.ticket_category, p_title text, p_description text default '',
  p_priority public.ticket_priority default 'normal', p_tenant_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_unit public.units%rowtype;
  v_occ uuid;
  v_ticket public.maintenance_tickets;
begin
  select * into v_unit from public.units u where u.id = p_unit_id and u.owner_id = v_owner;
  if not found then
    raise exception 'Unit not found' using errcode = 'P0002';
  end if;
  if char_length(btrim(coalesce(p_title, ''))) < 3 then
    raise exception 'Give the request a short title' using errcode = '22023';
  end if;
  if p_tenant_id is not null then
    select o.id into v_occ from public.occupancies o
     where o.unit_id = v_unit.id and o.tenant_id = p_tenant_id and o.status = 'active';
    if not found then
      raise exception 'That tenant does not live in this unit now' using errcode = 'P0001';
    end if;
  end if;
  insert into public.maintenance_tickets (owner_id, property_id, unit_id, occupancy_id, tenant_id, category, title, description, priority, created_by)
  values (v_owner, v_unit.property_id, v_unit.id, v_occ, p_tenant_id, p_category, btrim(p_title), btrim(coalesce(p_description, '')), p_priority, v_owner)
  returning * into v_ticket;
  perform public.log_ticket_event(v_ticket, 'created', null, 'open', '');
  return v_ticket.id;
end;
$$;

-- Landlord: change any of status / priority / assignee / resolution note. Nulls mean "no change".
-- Closed and cancelled tickets are final.
create or replace function public.update_ticket(
  p_ticket_id uuid,
  p_status public.ticket_status default null,
  p_priority public.ticket_priority default null,
  p_assignee text default null,
  p_resolution_note text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  t public.maintenance_tickets;
  n public.maintenance_tickets;
begin
  select * into t from public.maintenance_tickets x where x.id = p_ticket_id and x.owner_id = v_owner for update;
  if not found then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if t.status in ('closed', 'cancelled') then
    raise exception 'This request is already % and cannot be changed', t.status using errcode = 'P0001';
  end if;
  if p_status = 'cancelled' then
    raise exception 'Only the tenant can cancel a request; close it with a note instead' using errcode = '22023';
  end if;
  if p_status in ('resolved', 'closed') and char_length(btrim(coalesce(p_resolution_note, t.resolution_note))) < 3 then
    raise exception 'Add a resolution note saying what was done' using errcode = '22023';
  end if;

  update public.maintenance_tickets x set
    status = coalesce(p_status, x.status),
    priority = coalesce(p_priority, x.priority),
    assignee = coalesce(btrim(p_assignee), x.assignee),
    resolution_note = coalesce(btrim(p_resolution_note), x.resolution_note),
    resolved_at = case when coalesce(p_status, x.status) in ('resolved', 'closed') then coalesce(x.resolved_at, now())
                       else null end,
    closed_at = case when p_status = 'closed' then now() else x.closed_at end,
    updated_at = now()
  where x.id = t.id
  returning * into n;

  if n.status <> t.status then perform public.log_ticket_event(n, 'status', t.status::text, n.status::text, ''); end if;
  if n.priority <> t.priority then perform public.log_ticket_event(n, 'priority', t.priority::text, n.priority::text, ''); end if;
  if n.assignee <> t.assignee then perform public.log_ticket_event(n, 'assignee', t.assignee, n.assignee, ''); end if;
  if n.resolution_note <> t.resolution_note then perform public.log_ticket_event(n, 'resolution', null, null, n.resolution_note); end if;
end;
$$;

-- Tenant: cancel own request while nobody has started on it.
create or replace function public.cancel_my_ticket(p_ticket_id uuid, p_reason text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.maintenance_tickets;
begin
  update public.maintenance_tickets x set status = 'cancelled', updated_at = now()
   where x.id = p_ticket_id and x.tenant_id = public.my_tenant_id() and x.status = 'open'
     and public.current_user_role() = 'tenant'
  returning * into t;
  if not found then
    raise exception 'Only your own open requests can be cancelled' using errcode = 'P0002';
  end if;
  perform public.log_ticket_event(t, 'status', 'open', 'cancelled', btrim(coalesce(p_reason, '')));
end;
$$;

-- Both sides: add a reply. Tenants cannot reply on finished tickets.
create or replace function public.add_ticket_comment(p_ticket_id uuid, p_message text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.maintenance_tickets;
begin
  if char_length(btrim(coalesce(p_message, ''))) < 1 or char_length(p_message) > 2000 then
    raise exception 'Write a message (up to 2000 characters)' using errcode = '22023';
  end if;
  if not public.can_add_to_ticket(p_ticket_id) then
    raise exception 'Request not found or already finished' using errcode = 'P0002';
  end if;
  select * into t from public.maintenance_tickets x where x.id = p_ticket_id;
  if t.status in ('closed', 'cancelled') then
    raise exception 'This request is already finished' using errcode = 'P0001';
  end if;
  perform public.log_ticket_event(t, 'comment', null, null, btrim(p_message));
  update public.maintenance_tickets set updated_at = now() where id = t.id;
end;
$$;

-- Registers a photo that the browser has just uploaded to the private bucket.
-- The file must exist, belong to the caller and be under the ticket's folder.
create or replace function public.add_ticket_attachment(p_ticket_id uuid, p_storage_path text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.maintenance_tickets;
  v_obj record;
  v_type text;
  v_size bigint;
  v_id uuid;
begin
  if not public.can_add_to_ticket(p_ticket_id) then
    raise exception 'Request not found or already finished' using errcode = 'P0002';
  end if;
  select * into t from public.maintenance_tickets x where x.id = p_ticket_id;
  if t.status in ('closed', 'cancelled') then
    raise exception 'This request is already finished' using errcode = 'P0001';
  end if;
  if public.ticket_id_from_path(p_storage_path) is distinct from t.id then
    raise exception 'Photo is not in this request''s folder' using errcode = '22023';
  end if;
  select o.metadata into v_obj from storage.objects o
   where o.bucket_id = 'ticket-photos' and o.name = p_storage_path
     and (o.owner_id = auth.uid()::text or o.owner = auth.uid());
  if not found then
    raise exception 'Uploaded photo not found' using errcode = 'P0002';
  end if;
  v_type := lower(coalesce(v_obj.metadata ->> 'mimetype', ''));
  v_size := coalesce((v_obj.metadata ->> 'size')::bigint, 0);
  if v_type not in ('image/jpeg', 'image/png', 'image/webp') then
    raise exception 'Only JPG, PNG or WebP photos are allowed' using errcode = '22023';
  end if;
  if v_size <= 0 or v_size > 5242880 then
    raise exception 'Each photo must be under 5 MB' using errcode = '22023';
  end if;
  if (select count(*) from public.ticket_attachments a where a.ticket_id = t.id) >= 6 then
    raise exception 'A request can have at most 6 photos' using errcode = 'P0001';
  end if;
  insert into public.ticket_attachments (ticket_id, owner_id, tenant_id, storage_path, file_type, file_size, uploaded_by)
  values (t.id, t.owner_id, t.tenant_id, p_storage_path, v_type, v_size, auth.uid())
  returning id into v_id;
  perform public.log_ticket_event(t, 'photo', null, null, '');
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Repair expenses (landlord only; corrections by voiding with a reason)
-- ---------------------------------------------------------------------------
create or replace function public.record_repair_expense(
  p_property_id uuid, p_unit_id uuid, p_ticket_id uuid, p_expense_date date, p_amount numeric,
  p_description text, p_vendor text default '', p_method public.payment_method default 'cash', p_reference text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_property uuid := p_property_id;
  v_unit uuid := p_unit_id;
  v_id uuid;
begin
  if p_ticket_id is not null then
    select t.property_id, t.unit_id into v_property, v_unit from public.maintenance_tickets t
     where t.id = p_ticket_id and t.owner_id = v_owner;
    if not found then
      raise exception 'Request not found' using errcode = 'P0002';
    end if;
  end if;
  if not exists (select 1 from public.properties p where p.id = v_property and p.owner_id = v_owner) then
    raise exception 'Property not found' using errcode = 'P0002';
  end if;
  if v_unit is not null and not exists (select 1 from public.units u where u.id = v_unit and u.property_id = v_property) then
    raise exception 'Unit not found in this property' using errcode = 'P0002';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be more than zero, with at most 2 decimals' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Expense date cannot be in the future' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_description, ''))) < 3 then
    raise exception 'Say what the expense was for' using errcode = '22023';
  end if;
  insert into public.repair_expenses (owner_id, property_id, unit_id, ticket_id, expense_date, amount, vendor, description, method, reference, created_by)
  values (v_owner, v_property, v_unit, p_ticket_id, p_expense_date, p_amount, btrim(coalesce(p_vendor, '')), btrim(p_description),
          p_method, btrim(coalesce(p_reference, '')), v_owner)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.void_repair_expense(p_expense_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason' using errcode = '22023';
  end if;
  update public.repair_expenses set status = 'void', void_reason = btrim(p_reason)
   where id = p_expense_id and owner_id = v_owner and status = 'recorded';
  if not found then
    raise exception 'Expense not found or already void' using errcode = 'P0002';
  end if;
end;
$$;

-- Dashboard counts (FR-015): open tickets and move-outs in the next 30 days.
create or replace function public.landlord_attention_summary()
returns table (open_tickets bigint, urgent_tickets bigint, upcoming_move_outs bigint, unsettled_move_outs bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    (select count(*) from public.maintenance_tickets t where t.owner_id = auth.uid() and t.status in ('open', 'in_progress', 'on_hold')),
    (select count(*) from public.maintenance_tickets t where t.owner_id = auth.uid() and t.status in ('open', 'in_progress', 'on_hold')
        and t.priority in ('high', 'urgent')),
    (select count(*) from public.occupancies o where o.owner_id = auth.uid() and o.status = 'active'
        and o.expected_move_out_date between (now() at time zone 'Asia/Kolkata')::date
                                         and (now() at time zone 'Asia/Kolkata')::date + 30),
    (select count(*) from public.occupancies o where o.owner_id = auth.uid() and o.status = 'vacated'
        and not exists (select 1 from public.settlements s where s.occupancy_id = o.id));
$$;

-- ---------------------------------------------------------------------------
-- Private photo bucket and its policies
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ticket-photos', 'ticket-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "ticket photos: upload to own tickets" on storage.objects;
drop policy if exists "ticket photos: view own tickets" on storage.objects;
create policy "ticket photos: upload to own tickets" on storage.objects for insert to authenticated
  with check (bucket_id = 'ticket-photos' and public.can_add_to_ticket(public.ticket_id_from_path(name)));
create policy "ticket photos: view own tickets" on storage.objects for select to authenticated
  using (bucket_id = 'ticket-photos' and public.can_view_ticket(public.ticket_id_from_path(name)));
-- No update or delete policies: photos are evidence and cannot be replaced or removed by users.

-- ---------------------------------------------------------------------------
-- RLS and grants (read-only tables; all writes through the functions above)
-- ---------------------------------------------------------------------------
alter table public.maintenance_tickets enable row level security;
alter table public.ticket_events enable row level security;
alter table public.ticket_attachments enable row level security;
alter table public.repair_expenses enable row level security;

create policy maintenance_tickets_select on public.maintenance_tickets for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or (tenant_id is not null and tenant_id = public.my_tenant_id()));
create policy ticket_events_select on public.ticket_events for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or (tenant_id is not null and tenant_id = public.my_tenant_id()));
create policy ticket_attachments_select on public.ticket_attachments for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or (tenant_id is not null and tenant_id = public.my_tenant_id()));
create policy repair_expenses_select on public.repair_expenses for select to authenticated
  using (owner_id = auth.uid() and public.is_landlord());

revoke all on public.maintenance_tickets, public.ticket_events, public.ticket_attachments, public.repair_expenses from anon, authenticated;
grant select on public.maintenance_tickets, public.ticket_events, public.ticket_attachments, public.repair_expenses to authenticated;

revoke execute on function public.can_view_ticket(uuid), public.can_add_to_ticket(uuid), public.ticket_id_from_path(text),
  public.log_ticket_event(public.maintenance_tickets, text, text, text, text), public.create_my_ticket(public.ticket_category, text, text),
  public.create_unit_ticket(uuid, public.ticket_category, text, text, public.ticket_priority, uuid),
  public.update_ticket(uuid, public.ticket_status, public.ticket_priority, text, text), public.cancel_my_ticket(uuid, text),
  public.add_ticket_comment(uuid, text), public.add_ticket_attachment(uuid, text),
  public.record_repair_expense(uuid, uuid, uuid, date, numeric, text, text, public.payment_method, text),
  public.void_repair_expense(uuid, text), public.landlord_attention_summary()
  from public, anon, authenticated;
-- The storage policies call these as the signed-in user.
grant execute on function public.can_view_ticket(uuid) to authenticated;
grant execute on function public.can_add_to_ticket(uuid) to authenticated;
grant execute on function public.ticket_id_from_path(text) to authenticated;
grant execute on function public.create_my_ticket(public.ticket_category, text, text) to authenticated;
grant execute on function public.create_unit_ticket(uuid, public.ticket_category, text, text, public.ticket_priority, uuid) to authenticated;
grant execute on function public.update_ticket(uuid, public.ticket_status, public.ticket_priority, text, text) to authenticated;
grant execute on function public.cancel_my_ticket(uuid, text) to authenticated;
grant execute on function public.add_ticket_comment(uuid, text) to authenticated;
grant execute on function public.add_ticket_attachment(uuid, text) to authenticated;
grant execute on function public.record_repair_expense(uuid, uuid, uuid, date, numeric, text, text, public.payment_method, text) to authenticated;
grant execute on function public.void_repair_expense(uuid, text) to authenticated;
grant execute on function public.landlord_attention_summary() to authenticated;


-- =====================================================================
-- 20261212000400_phase5_reports.sql
-- =====================================================================
-- RentMate Phase 5: reports (FR-015, FR-020) and rent reminders.
--
-- landlord_report(from, to) returns every figure for one date range as JSON. It runs
-- as the caller (security invoker), so row-level security still limits it to the
-- landlord's own rows; it also refuses tenants outright.
-- Reminders are prepared by RentMate and sent by the landlord from their own phone
-- (WhatsApp/SMS); reminder_log records who was reminded, when and how.

create table public.reminder_log (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id),
  tenant_id   uuid not null references public.tenants (id),
  channel     text not null check (channel in ('whatsapp', 'sms', 'copied')),
  amount_due  numeric(12, 2) not null check (amount_due >= 0),
  created_at  timestamptz not null default now()
);
create index reminder_log_owner_tenant_idx on public.reminder_log (owner_id, tenant_id, created_at desc);

create or replace function public.log_reminder(p_tenant_id uuid, p_channel text, p_amount_due numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = v_owner) then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  if p_channel is null or p_channel not in ('whatsapp', 'sms', 'copied') then
    raise exception 'Unknown reminder channel' using errcode = '22023';
  end if;
  -- At most one entry per tenant per minute (double taps).
  if exists (select 1 from public.reminder_log r where r.owner_id = v_owner and r.tenant_id = p_tenant_id
              and r.created_at > now() - interval '1 minute') then
    return;
  end if;
  insert into public.reminder_log (owner_id, tenant_id, channel, amount_due)
  values (v_owner, p_tenant_id, p_channel, greatest(coalesce(p_amount_due, 0), 0));
end;
$$;

-- Tenants who owe money now or whose bill is due within p_days, with their last reminder.
create or replace function public.reminder_candidates(p_days int default 3)
returns table (
  tenant_id uuid, full_name text, phone text, unit_label text, property_name text,
  amount_due numeric, overdue_amount numeric, next_due_date date, oldest_due_date date, last_reminded_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  with due as (
    select b.tenant_id,
           sum(b.outstanding) as amount_due,
           sum(b.outstanding) filter (where b.due_date < (now() at time zone 'Asia/Kolkata')::date) as overdue_amount,
           min(b.due_date) filter (where b.due_date >= (now() at time zone 'Asia/Kolkata')::date) as next_due_date,
           min(b.due_date) as oldest_due_date
      from public.charge_balances b
     where b.owner_id = auth.uid() and b.status = 'posted' and b.outstanding > 0
       and b.due_date <= (now() at time zone 'Asia/Kolkata')::date + greatest(least(coalesce(p_days, 3), 31), 0)
     group by b.tenant_id
  )
  select t.id, t.full_name, t.phone,
         (select u.label from public.occupancies o join public.units u on u.id = o.unit_id
           where o.tenant_id = t.id order by (o.status = 'active') desc, o.move_in_date desc limit 1),
         (select p.name from public.occupancies o join public.units u on u.id = o.unit_id join public.properties p on p.id = u.property_id
           where o.tenant_id = t.id order by (o.status = 'active') desc, o.move_in_date desc limit 1),
         d.amount_due::numeric(12, 2), coalesce(d.overdue_amount, 0)::numeric(12, 2), d.next_due_date, d.oldest_due_date,
         (select max(r.created_at) from public.reminder_log r where r.tenant_id = t.id and r.owner_id = auth.uid())
    from due d join public.tenants t on t.id = d.tenant_id
   where public.is_landlord()
   order by coalesce(d.overdue_amount, 0) desc, d.oldest_due_date;
$$;

create or replace function public.landlord_report(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- Runs as the caller so RLS applies; require_landlord() is not callable directly, so check here.
  v_owner uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_result jsonb;
begin
  if v_owner is null or not public.is_landlord() then
    raise exception 'Only landlords can do this' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a valid date range' using errcode = '22023';
  end if;
  if p_to - p_from > 731 then
    raise exception 'Choose a range of two years or less' using errcode = '22023';
  end if;

  with
  pay as (
    select p.* from public.payments p
     where p.owner_id = v_owner and p.status = 'recorded' and p.source = 'tenant'
       and p.payment_date between p_from and p_to
  ),
  bills as (
    select b.* from public.charge_balances b
     where b.owner_id = v_owner and b.status = 'posted'
       and b.billing_period between public.month_start(p_from) and p_to
  ),
  owed as (
    select b.tenant_id, sum(b.outstanding) as outstanding,
           sum(b.outstanding) filter (where b.due_date < v_today) as overdue,
           min(b.due_date) filter (where b.due_date < v_today) as oldest_overdue
      from public.charge_balances b
     where b.owner_id = v_owner and b.status = 'posted' and b.outstanding > 0
     group by b.tenant_id
  ),
  exp as (
    select x.* from public.repair_expenses x
     where x.owner_id = v_owner and x.status = 'recorded' and x.expense_date between p_from and p_to
  ),
  dep as (
    select d.* from public.deposit_transactions d
     where d.owner_id = v_owner and d.transaction_date between p_from and p_to
       and not exists (select 1 from public.deposit_transactions r where r.reverses_id = d.id)
  )
  select jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'collections', jsonb_build_object(
      'total', coalesce((select sum(amount) from pay), 0),
      'count', (select count(*) from pay),
      'by_method', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'amount', amt, 'count', n) order by amt desc)
                               from (select method, sum(amount) amt, count(*) n from pay group by method) m), '[]'::jsonb),
      'by_month', coalesce((select jsonb_agg(jsonb_build_object('month', mon, 'amount', amt) order by mon)
                              from (select public.month_start(payment_date) mon, sum(amount) amt from pay group by 1) m), '[]'::jsonb),
      'by_tenant', coalesce((select jsonb_agg(jsonb_build_object('tenant_id', t.id, 'name', t.full_name, 'amount', s.amt, 'count', s.n) order by s.amt desc)
                               from (select payer_tenant_id, sum(amount) amt, count(*) n from pay group by 1) s
                               join public.tenants t on t.id = s.payer_tenant_id), '[]'::jsonb)
    ),
    'billing', jsonb_build_object(
      'by_type', coalesce((select jsonb_agg(jsonb_build_object('type', charge_type, 'billed', billed, 'outstanding', outstanding) order by charge_type)
                             from (select charge_type, sum(amount - credited) billed, sum(outstanding) outstanding from bills group by 1) x), '[]'::jsonb),
      'billed', coalesce((select sum(amount - credited) from bills), 0),
      'outstanding', coalesce((select sum(outstanding) from bills), 0)
    ),
    'outstanding_now', jsonb_build_object(
      'total', coalesce((select sum(outstanding) from owed), 0),
      'overdue', coalesce((select sum(overdue) from owed), 0),
      'tenants', coalesce((select jsonb_agg(jsonb_build_object('tenant_id', t.id, 'name', t.full_name, 'phone', t.phone,
                                     'outstanding', o.outstanding, 'overdue', coalesce(o.overdue, 0),
                                     'days_overdue', case when o.oldest_overdue is null then 0 else v_today - o.oldest_overdue end)
                                   order by coalesce(o.overdue, 0) desc, o.outstanding desc)
                             from owed o join public.tenants t on t.id = o.tenant_id), '[]'::jsonb)
    ),
    'utilities', coalesce((
      select jsonb_agg(jsonb_build_object('type', m.meter_type, 'unit', m.unit_of_measure, 'consumption', x.consumption,
                                          'readings', x.n, 'billed', x.billed) order by m.meter_type)
        from (
          select r.meter_id, sum(r.consumption) consumption, count(*) n,
                 coalesce(sum((select c.amount from public.charges c where c.meter_reading_id = r.id and c.status = 'posted')), 0) billed
            from public.meter_readings r
           where r.owner_id = v_owner and r.reading_date between p_from and p_to
           group by r.meter_id
        ) x join public.meters m on m.id = x.meter_id
    ), '[]'::jsonb),
    'occupancy', jsonb_build_object(
      'units', (select count(*) from public.units u where u.owner_id = v_owner and u.status = 'active'),
      'occupied_units', (select count(distinct o.unit_id) from public.occupancies o where o.owner_id = v_owner and o.status = 'active'),
      'places', coalesce((select sum(u.max_occupants) from public.units u where u.owner_id = v_owner and u.status = 'active'), 0),
      'places_filled', (select count(*) from public.occupancies o where o.owner_id = v_owner and o.status = 'active'),
      'move_ins', (select count(*) from public.occupancies o where o.owner_id = v_owner and o.move_in_date between p_from and p_to),
      'move_outs', (select count(*) from public.occupancies o where o.owner_id = v_owner and o.status = 'vacated'
                      and o.move_out_date between p_from and p_to)
    ),
    'expenses', jsonb_build_object(
      'total', coalesce((select sum(amount) from exp), 0),
      'count', (select count(*) from exp),
      'by_property', coalesce((select jsonb_agg(jsonb_build_object('property', p.name, 'amount', s.amt) order by s.amt desc)
                                 from (select property_id, sum(amount) amt from exp group by 1) s
                                 join public.properties p on p.id = s.property_id), '[]'::jsonb)
    ),
    'deposits', jsonb_build_object(
      'received', coalesce((select sum(amount) from dep where type in ('received', 'additional') and from_charge_id is null), 0),
      'refunded', coalesce((select sum(amount) from dep where type = 'refund'), 0),
      'deducted', coalesce((select sum(amount) from dep where type = 'deduction'), 0),
      'held_now', coalesce((select sum(held) from public.deposit_balances b where b.owner_id = v_owner), 0)
    ),
    'settlements', jsonb_build_object(
      'count', (select count(*) from public.settlements s where s.owner_id = v_owner and (s.approved_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
      'refund_due', coalesce((select sum(s.refund_due) from public.settlements s where s.owner_id = v_owner
                                and (s.approved_at at time zone 'Asia/Kolkata')::date between p_from and p_to), 0),
      'deductions', coalesce((select sum(s.deductions_total) from public.settlements s where s.owner_id = v_owner
                                and (s.approved_at at time zone 'Asia/Kolkata')::date between p_from and p_to), 0),
      'pending_refunds', coalesce((select sum(s.refund_due) from public.settlements s where s.owner_id = v_owner and s.status = 'refund_pending'), 0)
    ),
    'maintenance', jsonb_build_object(
      'raised', (select count(*) from public.maintenance_tickets t where t.owner_id = v_owner
                   and (t.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
      'resolved', (select count(*) from public.maintenance_tickets t where t.owner_id = v_owner
                     and (t.resolved_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
      'open_now', (select count(*) from public.maintenance_tickets t where t.owner_id = v_owner and t.status in ('open', 'in_progress', 'on_hold'))
    )
  ) into v_result;
  return v_result;
end;
$$;

alter table public.reminder_log enable row level security;
create policy reminder_log_select on public.reminder_log for select to authenticated
  using (owner_id = auth.uid() and public.is_landlord());
revoke all on public.reminder_log from anon, authenticated;
grant select on public.reminder_log to authenticated;

revoke execute on function public.log_reminder(uuid, text, numeric), public.reminder_candidates(int),
  public.landlord_report(date, date) from public, anon, authenticated;
grant execute on function public.log_reminder(uuid, text, numeric) to authenticated;
grant execute on function public.reminder_candidates(int) to authenticated;
grant execute on function public.landlord_report(date, date) to authenticated;


commit;

-- If you can see "Success. No rows returned" below, the update worked.
