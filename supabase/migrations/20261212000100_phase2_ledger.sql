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
