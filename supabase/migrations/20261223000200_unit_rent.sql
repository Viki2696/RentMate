-- RentMate update (2026-12-23), requested by the owner: unit-based rent.
--   1. The landlord can edit a bill (amount, description, due date) or delete it (void) to fix mistakes.
--   2. Rent belongs to the unit: units.unit_rent is the whole unit's monthly rent, asked for when the
--      first tenant moves in. Later tenants of the same unit share it; their rent is never asked again.
--   3. One shared rent bill per unit per month (owner's choice). Any sharer's payment reduces the same
--      balance. Sharers see the bill's total, paid and balance, but only their OWN payments, proofs
--      and receipts (owner's privacy rule of 17 Dec 2026).
--   Existing data: a unit with exactly one current tenant takes that tenant's rent as the unit rent.
--   A unit with several current tenants keeps its per-tenant bills until the landlord confirms the
--   unit's total (it could be the sum, or each person may have been entered with the full rent).
--   Bills already created and all payments stay exactly as they are.

-- ---------------------------------------------------------------------------
-- 1. Unit rent
-- ---------------------------------------------------------------------------
alter table public.units
  add column if not exists unit_rent numeric(12, 2) check (unit_rent is null or unit_rent > 0),
  add column if not exists rent_due_day int not null default 5 check (rent_due_day between 1 and 28);

-- Units with exactly one current tenant: that tenant's rent becomes the unit rent.
update public.units u
   set unit_rent = o.agreed_rent, rent_due_day = o.rent_due_day
  from public.occupancies o
 where o.unit_id = u.id and o.status = 'active' and o.agreed_rent > 0 and u.unit_rent is null
   and (select count(*) from public.occupancies x where x.unit_id = u.id and x.status = 'active') = 1;

grant select (unit_rent, rent_due_day) on public.units to authenticated;

-- Landlord sets or changes a unit's monthly rent (whole unit) and due day. Affects bills created
-- from now on; bills already created are changed with edit_charge.
create or replace function public.set_unit_rent(p_unit_id uuid, p_amount numeric, p_due_day int default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Enter the unit''s monthly rent (more than zero)' using errcode = '22023';
  end if;
  if p_due_day is not null and p_due_day not between 1 and 28 then
    raise exception 'Due day must be 1 to 28' using errcode = '22023';
  end if;
  update public.units
     set unit_rent = p_amount, default_rent = p_amount, rent_due_day = coalesce(p_due_day, rent_due_day)
   where id = p_unit_id and owner_id = v_owner;
  if not found then
    raise exception 'Unit not found' using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Shared unit bills
-- ---------------------------------------------------------------------------
alter table public.charges
  alter column occupancy_id drop not null,
  alter column tenant_id drop not null,
  add column if not exists unit_id uuid references public.units (id);
alter table public.charges add constraint charges_tenant_or_unit check (
  (tenant_id is not null and occupancy_id is not null and unit_id is null)
  or (tenant_id is null and occupancy_id is null and unit_id is not null and charge_type = 'rent')
);
create unique index if not exists charges_unit_unique_per_period
  on public.charges (unit_id, charge_type, billing_period)
  where status = 'posted' and charge_type <> 'other' and unit_id is not null;
create index if not exists charges_unit_idx on public.charges (unit_id) where unit_id is not null;
alter table public.charge_credits alter column tenant_id drop not null;

-- True when the tenant lived in the unit for at least one day of that month.
create or replace function public.unit_member_in_period(p_unit_id uuid, p_tenant_id uuid, p_period date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_unit_id is not null and p_tenant_id is not null and exists (
    select 1 from public.occupancies o
     where o.unit_id = p_unit_id and o.tenant_id = p_tenant_id
       and o.move_in_date < (public.month_start(p_period) + interval '1 month')::date
       and (o.move_out_date is null or o.move_out_date > public.month_start(p_period))
  );
$$;

-- True when this tenant may pay towards this bill: their own bill, or their unit's shared bill
-- for a month they lived there.
create or replace function public.tenant_can_pay_charge(p_charge_id uuid, p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.charges c
     where c.id = p_charge_id
       and (c.tenant_id = p_tenant_id or public.unit_member_in_period(c.unit_id, p_tenant_id, c.billing_period))
  );
$$;

-- Days of the month on which at least one tenant lived in the unit.
create or replace function public.unit_days_occupied(p_unit_id uuid, p_period date)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int
    from generate_series(public.month_start(p_period), (public.month_start(p_period) + interval '1 month - 1 day')::date, interval '1 day') g(d)
   where exists (select 1 from public.occupancies o
                  where o.unit_id = p_unit_id and o.move_in_date <= g.d::date
                    and (o.move_out_date is null or o.move_out_date > g.d::date));
$$;

drop policy if exists charges_select on public.charges;
create policy charges_select on public.charges for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id()
         or (unit_id is not null and public.unit_member_in_period(unit_id, public.my_tenant_id(), billing_period)));
drop policy if exists charge_credits_select on public.charge_credits;
create policy charge_credits_select on public.charge_credits for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id()
         or (tenant_id is null and public.tenant_can_pay_charge(charge_id, public.my_tenant_id())));

-- Balances count every sharer's payments, so this view now reads the ledger itself and applies the
-- same visibility rule as the charges table (payments and allocations stay private per tenant).
create or replace view public.charge_balances as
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
  end as payment_status,
  c.unit_id
from public.charges c
left join lateral (
  select sum(x.amount) as total from public.charge_credits x where x.charge_id = c.id
) cr on true
left join lateral (
  select sum(a.allocated_amount) as total
    from public.payment_allocations a
    join public.payments p on p.id = a.payment_id
   where a.charge_id = c.id and p.status = 'recorded'
) pa on true
where auth.uid() is null  -- database jobs (monthly rent); clients have no access without a login
   or (c.owner_id = auth.uid() and public.is_landlord())
   or c.tenant_id = public.my_tenant_id()
   or (c.unit_id is not null and public.unit_member_in_period(c.unit_id, public.my_tenant_id(), c.billing_period));
alter view public.charge_balances set (security_invoker = false);
revoke all on public.charge_balances from anon;
grant select on public.charge_balances to authenticated;

-- Bills a tenant may pay towards (own + shared unit bills), for the landlord's payment screen and
-- the tenant's account page. Runs with the caller's rights.
create or replace function public.tenant_charges(p_tenant_id uuid)
returns setof public.charge_balances
language sql
stable
security invoker
set search_path = ''
as $$
  select b.* from public.charge_balances b
   where b.tenant_id = p_tenant_id
      or (b.unit_id is not null and public.unit_member_in_period(b.unit_id, p_tenant_id, b.billing_period));
$$;

-- Monthly rent: units with a unit rent get ONE shared bill (unit rent x days anyone lived there /
-- days in month). Units without one (several tenants, total not confirmed yet) keep per-tenant bills.
create or replace function public.generate_rent_charges_internal(p_owner uuid, p_period date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period date := public.month_start(p_period);
  v_end date := (public.month_start(p_period) + interval '1 month')::date;
  v_dim int := (public.month_start(p_period) + interval '1 month')::date - public.month_start(p_period);
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_count integer;
  v_more integer;
begin
  insert into public.charges (owner_id, occupancy_id, tenant_id, charge_type, billing_period, description,
                              issue_date, due_date, amount, calculation_snapshot, created_by)
  select o.owner_id, o.id, o.tenant_id, 'rent', v_period,
         'Rent ' || to_char(v_period, 'Mon YYYY'),
         v_today,
         public.due_date_for(v_end, o.rent_due_day),
         pr.amount,
         jsonb_build_object('rule', 'agreed rent x days stayed / days in month', 'agreed_rent', o.agreed_rent,
                            'days_stayed', pr.days_stayed, 'days_in_month', pr.days_in_month,
                            'rent_due_day', o.rent_due_day, 'billed', 'after the month (in arrears)',
                            'move_in_date', o.move_in_date, 'move_out_date', o.move_out_date),
         p_owner
    from public.occupancies o
    join public.units u on u.id = o.unit_id
    cross join lateral public.prorated_rent(o.agreed_rent, o.move_in_date, o.move_out_date, v_period) pr
   where o.owner_id = p_owner
     and u.unit_rent is null
     and o.agreed_rent > 0
     and o.move_in_date < v_end
     and (o.move_out_date is null or o.move_out_date > v_period)
     and pr.amount > 0
     and not exists (select 1 from public.charges c where c.unit_id = u.id and c.charge_type = 'rent'
                        and c.billing_period = v_period and c.status = 'posted')
  on conflict (occupancy_id, charge_type, billing_period) where status = 'posted' and charge_type <> 'other'
  do nothing;
  get diagnostics v_count = row_count;

  insert into public.charges (owner_id, unit_id, charge_type, billing_period, description,
                              issue_date, due_date, amount, calculation_snapshot, created_by)
  select u.owner_id, u.id, 'rent', v_period,
         'Room rent ' || to_char(v_period, 'Mon YYYY') || ' (shared)',
         v_today,
         public.due_date_for(v_end, u.rent_due_day),
         round(u.unit_rent * d.days / v_dim, 2),
         jsonb_build_object('rule', 'unit rent x days the unit was lived in / days in month', 'unit_rent', u.unit_rent,
                            'days_occupied', d.days, 'days_in_month', v_dim, 'rent_due_day', u.rent_due_day,
                            'billed', 'after the month (in arrears)', 'shared', true,
                            'sharers', (select count(distinct o.tenant_id) from public.occupancies o
                                         where o.unit_id = u.id and o.move_in_date < v_end
                                           and (o.move_out_date is null or o.move_out_date > v_period))),
         p_owner
    from public.units u
    cross join lateral (select public.unit_days_occupied(u.id, v_period) as days) d
   where u.owner_id = p_owner
     and u.unit_rent is not null
     and d.days > 0
     and round(u.unit_rent * d.days / v_dim, 2) > 0
     -- never on top of per-tenant rent bills already made for that month
     and not exists (select 1 from public.charges c join public.occupancies o on o.id = c.occupancy_id
                      where o.unit_id = u.id and c.charge_type = 'rent' and c.billing_period = v_period and c.status = 'posted')
  on conflict (unit_id, charge_type, billing_period) where status = 'posted' and charge_type <> 'other' and unit_id is not null
  do nothing;
  get diagnostics v_more = row_count;
  return v_count + v_more;
end;
$$;

-- Move-out: per-tenant bills as before; a shared bill already made for the move-out month (or later)
-- is reduced when the unit is now empty for part of that month.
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
  v_rent numeric;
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

  for v in
    select b.charge_id, b.amount, b.credited, b.outstanding, b.billing_period, c.calculation_snapshot as snap
      from public.charge_balances b join public.charges c on c.id = b.charge_id
     where b.unit_id = new.unit_id and b.charge_type = 'rent' and b.status = 'posted'
       and b.billing_period >= public.month_start(new.move_out_date)
  loop
    v_rent := nullif(v.snap ->> 'unit_rent', '')::numeric;
    continue when v_rent is null;
    v_expected := round(v_rent * public.unit_days_occupied(new.unit_id, v.billing_period)
                        / ((v.billing_period + interval '1 month')::date - v.billing_period), 2);
    v_credit := least(v.amount - v.credited - v_expected, v.outstanding);
    if v_credit > 0 then
      insert into public.charge_credits (owner_id, charge_id, tenant_id, amount, reason, created_by)
      values (new.owner_id, v.charge_id, null, v_credit,
              'Part month: room empty after ' || to_char(new.move_out_date, 'DD Mon YYYY'), coalesce(auth.uid(), new.owner_id));
    end if;
  end loop;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Payments may go to shared unit bills
-- ---------------------------------------------------------------------------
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
       where b.owner_id = v_owner and b.status = 'posted' and b.outstanding > 0
         and (b.tenant_id = v_pay.payer_tenant_id
              or (b.unit_id is not null and public.unit_member_in_period(b.unit_id, v_pay.payer_tenant_id, b.billing_period)))
       order by b.due_date, b.billing_period, b.charge_type
    loop
      exit when v_left <= 0;
      perform 1 from public.charges c where c.id = v_charge.charge_id for update;
      v_amount := least(v_left, (select b.outstanding from public.charge_balances b where b.charge_id = v_charge.charge_id));
      continue when v_amount <= 0;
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
    if not public.tenant_can_pay_charge(v_charge.id, v_pay.payer_tenant_id) then
      raise exception 'A payment can only be applied to the paying tenant''s own charges or their shared room bills' using errcode = 'P0001';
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

-- Payment proofs may point at the shared unit bill too (same function as before otherwise).
do $$
declare
  v_src text;
begin
  select pg_get_functiondef('public.submit_payment_proof(text, numeric, date, public.payment_method, text, text, uuid)'::regprocedure)
    into v_src;
  v_src := replace(v_src,
    'select 1 from public.charges c where c.id = p_charge_id and c.tenant_id = v_tenant and c.status = ''posted''',
    'select 1 from public.charges c where c.id = p_charge_id and c.status = ''posted'' and public.tenant_can_pay_charge(c.id, v_tenant)');
  if position('tenant_can_pay_charge' in v_src) = 0 then
    raise exception 'submit_payment_proof was not updated';
  end if;
  execute v_src;
end;
$$;

-- Reminders: every current sharer is reminded about their unit's unpaid shared bill.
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
  with bills as (
    select coalesce(b.tenant_id, o.tenant_id) as tenant_id, b.outstanding, b.due_date
      from public.charge_balances b
      left join public.occupancies o on b.unit_id is not null and o.unit_id = b.unit_id and o.status = 'active'
     where b.owner_id = auth.uid() and b.status = 'posted' and b.outstanding > 0
       and (b.tenant_id is not null or o.id is not null)
       and b.due_date <= (now() at time zone 'Asia/Kolkata')::date + greatest(least(coalesce(p_days, 3), 31), 0)
  ), due as (
    select tenant_id,
           sum(outstanding) as amount_due,
           sum(outstanding) filter (where due_date < (now() at time zone 'Asia/Kolkata')::date) as overdue_amount,
           min(due_date) filter (where due_date >= (now() at time zone 'Asia/Kolkata')::date) as next_due_date,
           min(due_date) as oldest_due_date
      from bills group by tenant_id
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

-- ---------------------------------------------------------------------------
-- 4. Edit a bill to fix a mistake (delete = the existing void_charge)
-- ---------------------------------------------------------------------------
create or replace function public.edit_charge(
  p_charge_id uuid, p_amount numeric, p_description text, p_due_date date, p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_charge public.charges%rowtype;
  v_settled numeric;
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason for the change' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be more than zero, with at most 2 decimals' using errcode = '22023';
  end if;
  if p_due_date is null then
    raise exception 'Choose a due date' using errcode = '22023';
  end if;
  if char_length(coalesce(p_description, '')) > 200 then
    raise exception 'Description is too long' using errcode = '22023';
  end if;
  select * into v_charge from public.charges c where c.id = p_charge_id and c.owner_id = v_owner for update;
  if not found then
    raise exception 'Charge not found' using errcode = 'P0002';
  end if;
  if v_charge.status <> 'posted' then
    raise exception 'A deleted bill cannot be edited' using errcode = 'P0001';
  end if;
  select b.paid + b.credited into v_settled from public.charge_balances b where b.charge_id = p_charge_id;
  if p_amount < v_settled then
    raise exception 'This bill already has % paid or credited, so the amount cannot be lower than that', v_settled
      using errcode = 'P0001';
  end if;
  update public.charges
     set amount = p_amount,
         description = btrim(coalesce(nullif(btrim(p_description), ''), v_charge.description)),
         due_date = p_due_date,
         calculation_snapshot = calculation_snapshot || jsonb_build_object('edits',
           coalesce(calculation_snapshot -> 'edits', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
             'at', now(), 'by', v_owner, 'reason', btrim(p_reason), 'old_amount', v_charge.amount,
             'old_due_date', v_charge.due_date, 'old_description', v_charge.description)))
   where id = p_charge_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.set_unit_rent(uuid, numeric, int),
  public.unit_member_in_period(uuid, uuid, date), public.tenant_can_pay_charge(uuid, uuid),
  public.unit_days_occupied(uuid, date), public.tenant_charges(uuid),
  public.edit_charge(uuid, numeric, text, date, text) from public, anon;
grant execute on function public.set_unit_rent(uuid, numeric, int) to authenticated;
grant execute on function public.unit_member_in_period(uuid, uuid, date) to authenticated;
grant execute on function public.tenant_can_pay_charge(uuid, uuid) to authenticated;
grant execute on function public.tenant_charges(uuid) to authenticated;
grant execute on function public.edit_charge(uuid, numeric, text, date, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Move-out settlement with shared bills
-- ---------------------------------------------------------------------------
-- A bill is settled with a tenancy's deposit when it is that tenancy's own bill, or when it is the
-- unit's shared bill for a month the tenant lived there AND nobody lives in the unit any more
-- (the last sharer to leave settles what the room still owes, or gets back rent paid for empty days).
-- While other sharers still live there, the shared bill stays with them.
create or replace function public.settles_with(p_charge_id uuid, p_occupancy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.charges c join public.occupancies o on o.id = p_occupancy_id
     where c.id = p_charge_id
       and (c.occupancy_id = o.id
            or (c.unit_id = o.unit_id
                and public.unit_member_in_period(c.unit_id, o.tenant_id, c.billing_period)
                and not exists (select 1 from public.occupancies x where x.unit_id = o.unit_id and x.status = 'active')))
  );
$$;

-- Rent a bill should have been, given the days actually lived there.
create or replace function public.rent_expected(p_charge_id uuid, p_occupancy_id uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when c.occupancy_id is not null then
      (select pr.amount from public.prorated_rent(o.agreed_rent, o.move_in_date, o.move_out_date, c.billing_period) pr)
    else
      round(coalesce(nullif(c.calculation_snapshot ->> 'unit_rent', '')::numeric, c.amount)
            * public.unit_days_occupied(c.unit_id, c.billing_period)
            / ((c.billing_period + interval '1 month')::date - c.billing_period), 2)
  end
  from public.charges c, public.occupancies o
  where c.id = p_charge_id and o.id = p_occupancy_id;
$$;

-- Same functions as Phase 3, with the two changes above (settles_with / rent_expected).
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
   where public.settles_with(b.charge_id, v_occ.id) and b.status = 'posted' and b.outstanding > 0;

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
              - public.rent_expected(b.charge_id, v_occ.id))::numeric(12, 2) as excess
        from public.charge_balances b
       where v_occ.status = 'vacated' and v_occ.move_out_date is not null
         and public.settles_with(b.charge_id, v_occ.id) and b.charge_type = 'rent' and b.status = 'posted'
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
     where public.settles_with(b.charge_id, p_occupancy_id) and b.status = 'posted' and b.outstanding > 0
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
revoke execute on function public.settles_with(uuid, uuid), public.rent_expected(uuid, uuid) from public, anon, authenticated;
