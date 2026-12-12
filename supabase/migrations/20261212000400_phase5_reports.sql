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
