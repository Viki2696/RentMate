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
