-- =====================================================================
-- RentMate database update (14 Dec 2026), in one go:
--   * you (the app owner) approve every new landlord account
--   * landlords approve each tenant's login after the tenant signs up
--   * tenants upload payment screenshots; landlords verify or reject them
--   * rent is billed after each month ends: on the 1st, due on the 5th
--
-- HOW TO USE: Supabase dashboard -> SQL Editor -> New query -> paste ALL of
-- this file -> Run. Run it ONCE. Everything runs as one transaction: if
-- anything fails, nothing changes. It never deletes your existing records.
-- =====================================================================
begin;

do $$
begin
  if to_regclass('public.reminder_log') is null then
    raise exception 'Run the earlier update (rentmate-update-phases-2-to-5.sql) first.';
  end if;
  if to_regclass('public.payment_proofs') is not null then
    raise exception 'This update has already been applied. Nothing was changed - you are all set.';
  end if;
end $$;

-- RentMate update (2026-12-14), requested by the owner after launch:
--   1. App owner approves every new landlord account (existing landlords stay approved).
--   2. A landlord approves each tenant's login after the tenant signs up with the invite link.
--   3. Tenants upload a payment screenshot; the landlord verifies it (this records the payment)
--      or rejects it with a reason.
--   4. Rent is billed in arrears: the bill for a month is created automatically on the 1st of
--      the NEXT month and is due on the tenancy's due day (default 5th) of that next month.
--
-- Security model: access is cut off at the two helper functions every policy and RPC already
-- uses. is_landlord() is true only for APPROVED landlords and my_tenant_id() returns a tenant
-- only when the landlord has APPROVED that login. So a pending account can sign in but can
-- read or change nothing.

-- ---------------------------------------------------------------------------
-- 1. Landlord approval by the app owner
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column access_status text not null default 'approved'
    check (access_status in ('pending', 'approved', 'rejected')),
  add column is_app_owner boolean not null default false,
  add column access_reviewed_at timestamptz;
-- Everyone who exists today keeps working; new sign-ups start as pending.
alter table public.profiles alter column access_status set default 'pending';

-- The oldest landlord account becomes the app owner.
update public.profiles set is_app_owner = true
 where id = (select p.id from public.profiles p where p.role = 'landlord' order by p.created_at, p.id limit 1);
create unique index profiles_one_app_owner on public.profiles (is_app_owner) where is_app_owner;

create trigger audit_profiles_access after update of access_status on public.profiles
  for each row execute function public.audit_row_change();

create or replace function public.is_landlord()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.role = 'landlord' and p.access_status = 'approved'
                     from public.profiles p where p.id = auth.uid()), false);
$$;

create or replace function public.is_app_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.is_app_owner and p.role = 'landlord' and p.access_status = 'approved'
                     from public.profiles p where p.id = auth.uid()), false);
$$;

-- ---------------------------------------------------------------------------
-- 2. Tenant login approval by their landlord
-- ---------------------------------------------------------------------------
alter table public.tenants
  add column login_status text check (login_status in ('pending', 'approved', 'rejected')),
  add column login_reviewed_at timestamptz;
update public.tenants set login_status = 'approved' where auth_user_id is not null;

create or replace function public.my_tenant_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.tenants t where t.auth_user_id = auth.uid() and t.login_status = 'approved';
$$;

-- Signup trigger: same rules as before, plus the new starting states.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := nullif(btrim(new.raw_user_meta_data ->> 'invite_token'), '');
  v_inv public.tenant_invitations%rowtype;
  v_tenant public.tenants%rowtype;
  v_first boolean;
begin
  if v_token is not null then
    select * into v_inv
      from public.tenant_invitations i
     where i.token_hash = public.hash_invite_token(v_token)
       and i.accepted_at is null
       and i.revoked_at is null
       and i.expires_at > now()
       and lower(i.email) = lower(new.email)
     for update;
    if not found then
      raise exception 'This invitation link is invalid, expired, or for a different email address'
        using errcode = 'P0001';
    end if;

    select * into v_tenant from public.tenants t where t.id = v_inv.tenant_id for update;
    if v_tenant.auth_user_id is not null then
      raise exception 'This tenant already has a login' using errcode = 'P0001';
    end if;

    -- The account itself is fine; what the tenant may see waits for the landlord's approval.
    insert into public.profiles (id, role, full_name, phone, access_status)
    values (new.id, 'tenant', v_tenant.full_name, v_tenant.phone, 'approved');

    update public.tenants set auth_user_id = new.id, login_status = 'pending', login_reviewed_at = null
     where id = v_tenant.id;
    update public.tenant_invitations
       set accepted_at = now(), accepted_by = new.id
     where id = v_inv.id;
    return new;
  end if;

  -- A brand-new installation's first landlord becomes the approved app owner.
  v_first := not exists (select 1 from public.profiles p where p.role = 'landlord');
  insert into public.profiles (id, role, full_name, phone, access_status, is_app_owner)
  values (
    new.id,
    'landlord',
    left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 120),
    nullif(left(coalesce(new.raw_user_meta_data ->> 'phone', ''), 20), ''),
    case when v_first then 'approved' else 'pending' end,
    v_first
  );
  return new;
end;
$$;

-- App owner: list landlord accounts (with sign-in email) to approve or reject.
create or replace function public.owner_list_landlords()
returns table (id uuid, full_name text, phone text, email text, access_status text,
               is_app_owner boolean, created_at timestamptz, access_reviewed_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_app_owner() then
    raise exception 'Only the app owner can do this' using errcode = '42501';
  end if;
  return query
    select p.id, p.full_name, p.phone, u.email::text, p.access_status, p.is_app_owner, p.created_at, p.access_reviewed_at
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.role = 'landlord'
     order by (p.access_status = 'pending') desc, p.created_at desc;
end;
$$;

create or replace function public.owner_set_landlord_access(p_user_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_app_owner() then
    raise exception 'Only the app owner can do this' using errcode = '42501';
  end if;
  if p_status not in ('approved', 'rejected') then
    raise exception 'Choose approve or reject' using errcode = '22023';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You cannot change your own access' using errcode = 'P0001';
  end if;
  update public.profiles
     set access_status = p_status, access_reviewed_at = now()
   where id = p_user_id and role = 'landlord';
  if not found then
    raise exception 'Landlord account not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Landlord: approve, reject or later block a tenant's login. Only for their own tenants.
create or replace function public.set_tenant_login_access(p_tenant_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if p_status not in ('approved', 'rejected') then
    raise exception 'Choose approve or reject' using errcode = '22023';
  end if;
  update public.tenants
     set login_status = p_status, login_reviewed_at = now()
   where id = p_tenant_id and owner_id = v_owner and auth_user_id is not null;
  if not found then
    raise exception 'This tenant has not created a login yet' using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Payment proofs (screenshots) uploaded by tenants
-- ---------------------------------------------------------------------------
create table public.payment_proofs (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles (id),
  tenant_id       uuid not null references public.tenants (id),
  charge_id       uuid references public.charges (id),
  amount          numeric(12, 2) not null check (amount > 0),
  paid_on         date not null,
  method          public.payment_method not null,
  reference       text not null default '' check (char_length(reference) <= 120),
  note            text not null default '' check (char_length(note) <= 500),
  storage_path    text not null unique,
  file_type       text not null,
  file_size       bigint not null,
  status          text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  review_note     text not null default '' check (char_length(review_note) <= 500),
  payment_id      uuid references public.payments (id),
  submitted_by    uuid not null,
  reviewed_by     uuid,
  reviewed_at     timestamptz,
  created_at      timestamptz not null default now(),
  constraint payment_proofs_verified_has_payment check (status <> 'verified' or payment_id is not null),
  constraint payment_proofs_rejected_has_reason check (status <> 'rejected' or char_length(btrim(review_note)) >= 3)
);
create index payment_proofs_owner_idx on public.payment_proofs (owner_id, status, created_at desc);
create index payment_proofs_tenant_idx on public.payment_proofs (tenant_id, created_at desc);

create trigger audit_payment_proofs after insert or update on public.payment_proofs
  for each row execute function public.audit_row_change();

-- Files live at  payment-proofs/<tenant id>/<random name>.
create or replace function public.can_view_proof_folder(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_tenant_id is not null and (
    p_tenant_id = public.my_tenant_id()
    or exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = auth.uid() and public.is_landlord())
  );
$$;

create or replace function public.submit_payment_proof(
  p_storage_path text, p_amount numeric, p_paid_on date, p_method public.payment_method,
  p_reference text default '', p_note text default '', p_charge_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := public.my_tenant_id();
  v_owner uuid;
  v_obj record;
  v_type text;
  v_size bigint;
  v_id uuid;
begin
  if v_tenant is null then
    raise exception 'Only tenants can send a payment proof' using errcode = '42501';
  end if;
  select t.owner_id into v_owner from public.tenants t where t.id = v_tenant;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be more than zero, with at most 2 decimals' using errcode = '22023';
  end if;
  if p_paid_on is null or p_paid_on > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Payment date cannot be in the future' using errcode = '22023';
  end if;
  if p_charge_id is not null and not exists (
    select 1 from public.charges c where c.id = p_charge_id and c.tenant_id = v_tenant and c.status = 'posted'
  ) then
    raise exception 'Bill not found' using errcode = 'P0002';
  end if;
  if public.ticket_id_from_path(p_storage_path) is distinct from v_tenant then
    raise exception 'Screenshot is not in your folder' using errcode = '22023';
  end if;
  select o.metadata into v_obj from storage.objects o
   where o.bucket_id = 'payment-proofs' and o.name = p_storage_path
     and (o.owner_id = auth.uid()::text or o.owner = auth.uid());
  if not found then
    raise exception 'Uploaded screenshot not found' using errcode = 'P0002';
  end if;
  v_type := lower(coalesce(v_obj.metadata ->> 'mimetype', ''));
  v_size := coalesce((v_obj.metadata ->> 'size')::bigint, 0);
  if v_type not in ('image/jpeg', 'image/png', 'image/webp') then
    raise exception 'Only JPG, PNG or WebP images are allowed' using errcode = '22023';
  end if;
  if v_size <= 0 or v_size > 5242880 then
    raise exception 'The screenshot must be under 5 MB' using errcode = '22023';
  end if;
  if (select count(*) from public.payment_proofs x where x.tenant_id = v_tenant and x.status = 'pending') >= 10 then
    raise exception 'You already have 10 proofs waiting. Ask your landlord to check them first.' using errcode = 'P0001';
  end if;
  insert into public.payment_proofs (owner_id, tenant_id, charge_id, amount, paid_on, method, reference, note,
                                     storage_path, file_type, file_size, submitted_by)
  values (v_owner, v_tenant, p_charge_id, p_amount, p_paid_on, p_method,
          btrim(coalesce(p_reference, '')), btrim(coalesce(p_note, '')), p_storage_path, v_type, v_size, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- Landlord confirms the money arrived: records the payment (receipt) and applies it,
-- first to the bill the tenant picked, then to the oldest unpaid bills.
create or replace function public.verify_payment_proof(p_proof_id uuid, p_amount numeric default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_proof public.payment_proofs%rowtype;
  v_amount numeric;
  v_alloc jsonb := null;
  v_outstanding numeric;
  v_payment uuid;
begin
  select * into v_proof from public.payment_proofs p where p.id = p_proof_id and p.owner_id = v_owner for update;
  if not found then
    raise exception 'Payment proof not found' using errcode = 'P0002';
  end if;
  if v_proof.status <> 'pending' then
    raise exception 'This proof was already checked' using errcode = 'P0001';
  end if;
  v_amount := coalesce(p_amount, v_proof.amount);
  if v_proof.charge_id is not null then
    select b.outstanding into v_outstanding from public.charge_balances b
     where b.charge_id = v_proof.charge_id and b.status = 'posted';
    if coalesce(v_outstanding, 0) > 0 then
      v_alloc := jsonb_build_array(jsonb_build_object('charge_id', v_proof.charge_id, 'amount', least(v_amount, v_outstanding)));
    end if;
  end if;
  v_payment := public.record_payment(v_proof.tenant_id, v_proof.paid_on, v_amount, v_proof.method,
                                     v_proof.reference, 'Verified from tenant''s payment proof', v_alloc);
  if v_alloc is not null then
    perform public.allocate_payment(v_payment, null);
  end if;
  update public.payment_proofs
     set status = 'verified', payment_id = v_payment, reviewed_by = v_owner, reviewed_at = now()
   where id = p_proof_id;
  return v_payment;
end;
$$;

create or replace function public.reject_payment_proof(p_proof_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Tell the tenant why (at least 3 characters)' using errcode = '22023';
  end if;
  update public.payment_proofs
     set status = 'rejected', review_note = left(btrim(p_reason), 500), reviewed_by = v_owner, reviewed_at = now()
   where id = p_proof_id and owner_id = v_owner and status = 'pending';
  if not found then
    raise exception 'Payment proof not found or already checked' using errcode = 'P0002';
  end if;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-proofs', 'payment-proofs', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "payment proofs: tenant uploads to own folder" on storage.objects;
drop policy if exists "payment proofs: tenant and landlord view" on storage.objects;
create policy "payment proofs: tenant uploads to own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'payment-proofs' and public.ticket_id_from_path(name) = public.my_tenant_id());
create policy "payment proofs: tenant and landlord view" on storage.objects for select to authenticated
  using (bucket_id = 'payment-proofs' and public.can_view_proof_folder(public.ticket_id_from_path(name)));
-- No update or delete policies: proofs are evidence.

alter table public.payment_proofs enable row level security;
create policy payment_proofs_select on public.payment_proofs for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
revoke all on public.payment_proofs from anon, authenticated;
grant select on public.payment_proofs to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Rent in arrears, created automatically on the 1st
-- ---------------------------------------------------------------------------
-- Creates the rent bills of one landlord for one month. The bill is due on the tenancy's
-- due day of the FOLLOWING month (December rent is due on 5 January).
create or replace function public.generate_rent_charges_internal(p_owner uuid, p_period date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_period date := public.month_start(p_period);
  v_end date := (public.month_start(p_period) + interval '1 month')::date;
  v_count integer;
begin
  insert into public.charges (owner_id, occupancy_id, tenant_id, charge_type, billing_period, description,
                              issue_date, due_date, amount, calculation_snapshot, created_by)
  select o.owner_id, o.id, o.tenant_id, 'rent', v_period,
         'Rent ' || to_char(v_period, 'Mon YYYY'),
         (now() at time zone 'Asia/Kolkata')::date,
         public.due_date_for(v_end, o.rent_due_day),
         pr.amount,
         jsonb_build_object('rule', 'agreed rent x days stayed / days in month', 'agreed_rent', o.agreed_rent,
                            'days_stayed', pr.days_stayed, 'days_in_month', pr.days_in_month,
                            'rent_due_day', o.rent_due_day, 'billed', 'after the month (in arrears)',
                            'move_in_date', o.move_in_date, 'move_out_date', o.move_out_date),
         p_owner
    from public.occupancies o
    cross join lateral public.prorated_rent(o.agreed_rent, o.move_in_date, o.move_out_date, v_period) pr
   where o.owner_id = p_owner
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

-- The landlord's "Generate rent" button (same name and arguments as before).
create or replace function public.generate_rent_charges(p_period date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if public.month_start(p_period) > public.month_start((now() at time zone 'Asia/Kolkata')::date) then
    raise exception 'Rent is billed after the month ends, so future months cannot be billed yet' using errcode = '22023';
  end if;
  return public.generate_rent_charges_internal(v_owner, p_period);
end;
$$;

-- Extra charges for a month (e.g. extra guests) follow the same rule: due on the due day of
-- the following month, unless the landlord picks a date.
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
          coalesce(p_due_date, public.due_date_for((v_period + interval '1 month')::date, v_occ.rent_due_day)),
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

-- Run by the scheduler on the 1st: bills last month's rent for every approved landlord.
create or replace function public.generate_monthly_rent_for_all()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Always the month before the current one (India time), whatever day it runs.
  v_period date := public.month_start(public.month_start((now() at time zone 'Asia/Kolkata')::date) - 1);
  v_total integer := 0;
  r record;
begin
  for r in select p.id from public.profiles p where p.role = 'landlord' and p.access_status = 'approved'
  loop
    v_total := v_total + public.generate_rent_charges_internal(r.id, v_period);
  end loop;
  return v_total;
end;
$$;

-- Schedule: 06:00 India time on the 1st of every month (00:30 UTC).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron';
    perform cron.schedule('rentmate-monthly-rent', '30 0 1 * *', 'select public.generate_monthly_rent_for_all()');
  else
    raise notice 'pg_cron is not available here; monthly rent will not be scheduled';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Function permissions
-- ---------------------------------------------------------------------------
revoke execute on function public.is_app_owner(), public.owner_list_landlords(),
  public.owner_set_landlord_access(uuid, text), public.set_tenant_login_access(uuid, text),
  public.can_view_proof_folder(uuid),
  public.submit_payment_proof(text, numeric, date, public.payment_method, text, text, uuid),
  public.verify_payment_proof(uuid, numeric), public.reject_payment_proof(uuid, text),
  public.generate_rent_charges_internal(uuid, date), public.generate_monthly_rent_for_all()
  from public, anon, authenticated;
grant execute on function public.is_app_owner() to authenticated;
grant execute on function public.owner_list_landlords() to authenticated;
grant execute on function public.owner_set_landlord_access(uuid, text) to authenticated;
grant execute on function public.set_tenant_login_access(uuid, text) to authenticated;
grant execute on function public.can_view_proof_folder(uuid) to authenticated;
grant execute on function public.submit_payment_proof(text, numeric, date, public.payment_method, text, text, uuid) to authenticated;
grant execute on function public.verify_payment_proof(uuid, numeric) to authenticated;
grant execute on function public.reject_payment_proof(uuid, text) to authenticated;
-- generate_rent_charges_internal and generate_monthly_rent_for_all stay private (scheduler only).

commit;
