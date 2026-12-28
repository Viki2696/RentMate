-- RentMate update (2026-12-28), requested by the owner:
--   1. Property managers. A landlord adds a manager by email. The manager signs in with their own
--      login and does the landlord's day-to-day work on the landlord's records.
--   2. Permanent delete. A landlord can delete a tenant together with their whole history.
--      A manager can do this only while the landlord has switched that permission on.
--
-- Security model: until now "the landlord" was always auth.uid(). acting_owner_id() replaces that:
-- it is the landlord's own id for an approved landlord, the landlord's id for that landlord's active
-- manager, and null for everyone else. Every landlord-side policy and function now goes through it.
-- is_landlord() still means the landlord personally and guards what a manager must never do
-- (add or remove managers, change permissions, read the audit log or the list of deleted tenants).
-- audit_logs.actor_id keeps recording the person who really did each thing.

-- ---------------------------------------------------------------------------
-- 1. Managers
-- ---------------------------------------------------------------------------
-- The new value is only ever compared as text here, because PostgreSQL does not allow a new enum
-- value to be used in the transaction that adds it.
alter type public.user_role add value if not exists 'manager';

create table public.managers (
  id                  uuid primary key default gen_random_uuid(),
  owner_id            uuid not null references public.profiles (id),
  user_id             uuid unique references auth.users (id) on delete set null,
  full_name           text not null check (char_length(btrim(full_name)) between 1 and 120),
  email               text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- invited: has not opened the email yet; active: can work; removed: no access, kept for the record.
  status              text not null default 'invited' check (status in ('invited', 'active', 'removed')),
  can_delete_tenants  boolean not null default false,
  token_hash          text unique,
  token_expires_at    timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint managers_active_has_login check (status <> 'active' or user_id is not null)
);
create unique index managers_one_per_email on public.managers (owner_id, lower(email)) where status <> 'removed';
create trigger managers_updated_at before update on public.managers
  for each row execute function public.set_updated_at();
create trigger audit_managers after insert or update or delete on public.managers
  for each row execute function public.audit_row_change();

-- Whose records the signed-in person works on (null: nobody's).
create or replace function public.acting_owner_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case p.role::text
           when 'landlord' then p.id
           when 'manager' then (
             select m.owner_id
               from public.managers m join public.profiles o on o.id = m.owner_id
              where m.user_id = p.id and m.status = 'active'
                and o.role::text = 'landlord' and o.access_status = 'approved')
         end
    from public.profiles p
   where p.id = auth.uid() and p.access_status = 'approved';
$$;

create or replace function public.can_delete_tenants()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_landlord()
      or (public.acting_owner_id() is not null and exists (
            select 1 from public.managers m
             where m.user_id = auth.uid() and m.status = 'active' and m.can_delete_tenants));
$$;

-- For the manager's own screens: whose manager they are and what they may do.
create or replace function public.my_manager_access()
returns table (owner_name text, active boolean, can_delete_tenants boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select o.full_name, public.acting_owner_id() is not null, public.can_delete_tenants()
    from public.managers m join public.profiles o on o.id = m.owner_id
   where m.user_id = auth.uid();
$$;

-- Landlord adds a manager, or sends an unopened invite again. Returns the one-time token; only its hash is stored.
create or replace function public.create_manager_invitation(p_full_name text, p_email text, p_can_delete_tenants boolean default false)
returns table (manager_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_name text := btrim(coalesce(p_full_name, ''));
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_expires timestamptz := now() + interval '7 days';
  v_m public.managers%rowtype;
begin
  if not public.is_landlord() then
    raise exception 'Only the landlord can add managers' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 120 then
    raise exception 'Enter the manager''s name' using errcode = '22023';
  end if;
  if v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;

  select * into v_m from public.managers m
   where m.owner_id = v_owner and lower(m.email) = v_email and m.status <> 'removed' for update;
  if found then
    if v_m.status = 'active' then
      raise exception 'This person is already your manager' using errcode = 'P0001';
    end if;
    -- Invite never opened: remove the unopened account so the new email creates a fresh one.
    if v_m.user_id is not null then
      update public.managers set user_id = null where id = v_m.id;
      delete from auth.users where id = v_m.user_id and email_confirmed_at is null;
    end if;
    update public.managers
       set full_name = v_name, can_delete_tenants = coalesce(p_can_delete_tenants, false),
           token_hash = public.hash_invite_token(v_token), token_expires_at = v_expires
     where id = v_m.id;
    return query select v_m.id, v_token, v_expires;
    return;
  end if;

  if exists (select 1 from auth.users u where lower(u.email) = v_email) then
    raise exception 'This email already has a RentMate account. Use a different email for the manager.' using errcode = 'P0001';
  end if;
  insert into public.managers (owner_id, full_name, email, can_delete_tenants, token_hash, token_expires_at)
  values (v_owner, v_name, v_email, coalesce(p_can_delete_tenants, false), public.hash_invite_token(v_token), v_expires)
  returning id into v_m.id;
  return query select v_m.id, v_token, v_expires;
end;
$$;

create or replace function public.set_manager_can_delete(p_manager_id uuid, p_allowed boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_landlord() then
    raise exception 'Only the landlord can change a manager''s permissions' using errcode = '42501';
  end if;
  update public.managers set can_delete_tenants = coalesce(p_allowed, false)
   where id = p_manager_id and owner_id = auth.uid() and status <> 'removed';
  if not found then
    raise exception 'Manager not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Ends a manager's access at once and deletes their login. What they did stays in the records.
create or replace function public.remove_manager(p_manager_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  if not public.is_landlord() then
    raise exception 'Only the landlord can remove managers' using errcode = '42501';
  end if;
  select m.user_id into v_user from public.managers m
   where m.id = p_manager_id and m.owner_id = auth.uid() and m.status <> 'removed' for update;
  if not found then
    raise exception 'Manager not found' using errcode = 'P0002';
  end if;
  update public.managers
     set status = 'removed', user_id = null, can_delete_tenants = false, token_hash = null, token_expires_at = null
   where id = p_manager_id;
  delete from auth.users u
   where u.id = v_user and exists (select 1 from public.profiles p where p.id = u.id and p.role::text = 'manager');
end;
$$;

-- For the invite page, before sign-up. Needs the secret token.
create or replace function public.get_manager_invitation_preview(p_token text)
returns table (email text, manager_name text, landlord_name text, valid boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select m.email, m.full_name, o.full_name, (m.status = 'invited' and m.user_id is null and m.token_expires_at > now())
    from public.managers m join public.profiles o on o.id = m.owner_id
   where m.token_hash = public.hash_invite_token(p_token);
$$;

-- Sign-up: same rules as before, plus manager invitations.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := nullif(btrim(new.raw_user_meta_data ->> 'invite_token'), '');
  v_manager_token text := nullif(btrim(new.raw_user_meta_data ->> 'manager_token'), '');
  v_inv public.tenant_invitations%rowtype;
  v_tenant public.tenants%rowtype;
  v_manager public.managers%rowtype;
  v_first boolean;
begin
  if v_manager_token is not null then
    select * into v_manager from public.managers m
     where m.token_hash = public.hash_invite_token(v_manager_token)
       and m.status = 'invited' and m.user_id is null and m.token_expires_at > now()
       and lower(m.email) = lower(new.email)
     for update;
    if not found then
      raise exception 'This invitation link is invalid, expired, or for a different email address' using errcode = 'P0001';
    end if;
    insert into public.profiles (id, role, full_name, access_status)
    values (new.id, 'manager', v_manager.full_name, 'approved');
    -- The landlord chose this email, so opening the email is enough; no second approval.
    update public.managers
       set user_id = new.id, token_hash = null, token_expires_at = null,
           status = case when new.email_confirmed_at is null then 'invited' else 'active' end
     where id = v_manager.id;
    return new;
  end if;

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

    -- 'invited' until the tenant opens the email link (confirms the address), then 'pending'.
    update public.tenants set auth_user_id = new.id,
           login_status = case when new.email_confirmed_at is null then 'invited' else 'pending' end,
           login_reviewed_at = null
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

create or replace function public.handle_user_email_confirmed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    update public.tenants set login_status = 'pending', login_reviewed_at = null
     where auth_user_id = new.id and login_status = 'invited';
    update public.managers set status = 'active' where user_id = new.id and status = 'invited';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Landlord-side access goes through acting_owner_id()
-- ---------------------------------------------------------------------------
alter table public.properties alter column owner_id set default public.acting_owner_id();
alter table public.tenants alter column owner_id set default public.acting_owner_id();

-- Policies: same rules, with the landlord's id or their manager's landlord's id.
alter policy charge_credits_select on public.charge_credits
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id()) OR ((tenant_id IS NULL) AND public.tenant_can_pay_charge(charge_id, public.my_tenant_id()))));
alter policy charges_select on public.charges
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id()) OR ((unit_id IS NOT NULL) AND public.unit_member_in_period(unit_id, public.my_tenant_id(), billing_period))));
alter policy deposit_transactions_select on public.deposit_transactions
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy maintenance_tickets_select on public.maintenance_tickets
  using (((owner_id = (select public.acting_owner_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.my_tenant_id()))));
alter policy meter_readings_select on public.meter_readings
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy meters_select on public.meters
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy occupancies_landlord_insert on public.occupancies
  with check ((owner_id = (select public.acting_owner_id())));
alter policy occupancies_landlord_select on public.occupancies
  using ((owner_id = (select public.acting_owner_id())));
alter policy occupancies_landlord_update on public.occupancies
  using ((owner_id = (select public.acting_owner_id())))
  with check ((owner_id = (select public.acting_owner_id())));
alter policy payment_allocations_select on public.payment_allocations
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy payment_proofs_select on public.payment_proofs
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy payments_select on public.payments
  using (((owner_id = (select public.acting_owner_id())) OR (payer_tenant_id = public.my_tenant_id())));
alter policy properties_landlord_insert on public.properties
  with check ((owner_id = (select public.acting_owner_id())));
alter policy properties_landlord_select on public.properties
  using ((owner_id = (select public.acting_owner_id())));
alter policy properties_landlord_update on public.properties
  using ((owner_id = (select public.acting_owner_id())))
  with check ((owner_id = (select public.acting_owner_id())));
alter policy reminder_log_select on public.reminder_log
  using ((owner_id = (select public.acting_owner_id())));
alter policy repair_expenses_select on public.repair_expenses
  using ((owner_id = (select public.acting_owner_id())));
alter policy settlement_deductions_select on public.settlement_deductions
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy settlements_select on public.settlements
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy tenant_documents_select on public.tenant_documents
  using (((owner_id = (select public.acting_owner_id())) OR (tenant_id = public.my_tenant_id())));
alter policy tenant_invitations_landlord_select on public.tenant_invitations
  using ((owner_id = (select public.acting_owner_id())));
alter policy tenants_landlord_insert on public.tenants
  with check ((owner_id = (select public.acting_owner_id())));
alter policy tenants_landlord_select on public.tenants
  using ((owner_id = (select public.acting_owner_id())));
alter policy tenants_landlord_update on public.tenants
  using ((owner_id = (select public.acting_owner_id())))
  with check ((owner_id = (select public.acting_owner_id())));
alter policy ticket_attachments_select on public.ticket_attachments
  using (((owner_id = (select public.acting_owner_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.my_tenant_id()))));
alter policy ticket_events_select on public.ticket_events
  using (((owner_id = (select public.acting_owner_id())) OR ((tenant_id IS NOT NULL) AND (tenant_id = public.my_tenant_id()))));
alter policy units_landlord_insert on public.units
  with check ((owner_id = (select public.acting_owner_id())));
alter policy units_landlord_select on public.units
  using ((owner_id = (select public.acting_owner_id())));
alter policy units_landlord_update on public.units
  using ((owner_id = (select public.acting_owner_id())))
  with check ((owner_id = (select public.acting_owner_id())));

-- Balances view: same rule.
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
   or c.owner_id = public.acting_owner_id()
   or c.tenant_id = public.my_tenant_id()
   or (c.unit_id is not null and public.unit_member_in_period(c.unit_id, public.my_tenant_id(), c.billing_period));
alter view public.charge_balances set (security_invoker = false);
revoke all on public.charge_balances from anon;
grant select on public.charge_balances to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The same change in the landlord-side functions (otherwise unchanged)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_add_to_ticket(p_ticket_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  select exists (
    select 1 from public.maintenance_tickets t
     where t.id = p_ticket_id
       and (t.owner_id = public.acting_owner_id()
            or (t.tenant_id is not null and t.tenant_id = public.my_tenant_id()
                and t.status not in ('resolved', 'closed', 'cancelled')))
  );
$$;

CREATE OR REPLACE FUNCTION public.can_view_proof_folder(p_tenant_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  select p_tenant_id is not null and (
    p_tenant_id = public.my_tenant_id()
    or exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = public.acting_owner_id() and public.acting_owner_id() is not null)
  );
$$;

CREATE OR REPLACE FUNCTION public.can_view_ticket(p_ticket_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  select exists (
    select 1 from public.maintenance_tickets t
     where t.id = p_ticket_id
       and (t.owner_id = public.acting_owner_id() or (t.tenant_id is not null and t.tenant_id = public.my_tenant_id()))
  );
$$;

CREATE OR REPLACE FUNCTION public.create_tenant_invitation(p_tenant_id uuid, p_email text)
 RETURNS TABLE(invitation_id uuid, token text, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_tenant public.tenants%rowtype;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_email text := lower(btrim(p_email));
  v_id uuid;
  v_expires timestamptz := now() + interval '7 days';
begin
  if public.acting_owner_id() is null then
    raise exception 'Only landlords can invite tenants' using errcode = '42501';
  end if;
  select * into v_tenant from public.tenants t
   where t.id = p_tenant_id and t.owner_id = public.acting_owner_id()
   for update;
  if not found then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  if v_tenant.status <> 'active' then
    raise exception 'This tenant is archived' using errcode = 'P0001';
  end if;
  -- An invite email that was never opened (wrong address, or lost) can be sent again.
  if v_tenant.auth_user_id is not null and v_tenant.login_status = 'invited' then
    update public.tenants set auth_user_id = null, login_status = null where id = p_tenant_id;
    -- Remove the unopened account so the new email creates (and links) a fresh one.
    delete from auth.users where id = v_tenant.auth_user_id and email_confirmed_at is null;
    v_tenant.auth_user_id := null;
  end if;
  if v_tenant.auth_user_id is not null then
    raise exception 'This tenant already has a login' using errcode = 'P0001';
  end if;
  if v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;

  update public.tenant_invitations i
     set revoked_at = now()
   where i.tenant_id = p_tenant_id and i.accepted_at is null and i.revoked_at is null;

  update public.tenants set email = v_email where id = p_tenant_id;

  insert into public.tenant_invitations (owner_id, tenant_id, email, token_hash, expires_at)
  values (public.acting_owner_id(), p_tenant_id, v_email, public.hash_invite_token(v_token), v_expires)
  returning id into v_id;

  return query select v_id, v_token, v_expires;
end;
$$;

CREATE OR REPLACE FUNCTION public.landlord_attention_summary()
 RETURNS TABLE(open_tickets bigint, urgent_tickets bigint, upcoming_move_outs bigint, unsettled_move_outs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  select
    (select count(*) from public.maintenance_tickets t where t.owner_id = public.acting_owner_id() and t.status in ('open', 'in_progress', 'on_hold')),
    (select count(*) from public.maintenance_tickets t where t.owner_id = public.acting_owner_id() and t.status in ('open', 'in_progress', 'on_hold')
        and t.priority in ('high', 'urgent')),
    (select count(*) from public.occupancies o where o.owner_id = public.acting_owner_id() and o.status = 'active'
        and o.expected_move_out_date between (now() at time zone 'Asia/Kolkata')::date
                                         and (now() at time zone 'Asia/Kolkata')::date + 30),
    (select count(*) from public.occupancies o where o.owner_id = public.acting_owner_id() and o.status = 'vacated'
        and not exists (select 1 from public.settlements s where s.occupancy_id = o.id));
$$;

CREATE OR REPLACE FUNCTION public.landlord_month_summary(p_period date)
 RETURNS TABLE(rent_billed numeric, rent_outstanding numeric, utilities_billed numeric, utilities_outstanding numeric, collected numeric, overdue_total numeric, overdue_tenants bigint, unallocated_total numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  with b as (
    select * from public.charge_balances where owner_id = public.acting_owner_id() and status = 'posted'
  )
  select
    coalesce((select sum(amount - credited) from b where charge_type = 'rent' and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(outstanding) from b where charge_type = 'rent' and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(amount - credited) from b where charge_type in ('electricity', 'water') and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(outstanding) from b where charge_type in ('electricity', 'water') and billing_period = public.month_start(p_period)), 0),
    coalesce((select sum(p.amount) from public.payments p
               where p.owner_id = public.acting_owner_id() and p.status = 'recorded' and p.source = 'tenant'
                 and p.payment_date >= public.month_start(p_period)
                 and p.payment_date < (public.month_start(p_period) + interval '1 month')::date), 0),
    coalesce((select sum(outstanding) from b where payment_status = 'overdue'), 0),
    (select count(distinct tenant_id) from b where payment_status = 'overdue'),
    coalesce((select sum(unallocated) from public.payment_balances where owner_id = public.acting_owner_id() and status = 'recorded'), 0);
$$;

CREATE OR REPLACE FUNCTION public.landlord_notes(p_kind text, p_ids uuid[])
 RETURNS TABLE(id uuid, notes text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
begin
  if public.acting_owner_id() is null then
    return;
  end if;
  if p_kind = 'properties' then
    return query select x.id, x.notes from public.properties x where x.id = any (p_ids) and x.owner_id = public.acting_owner_id();
  elsif p_kind = 'units' then
    return query select x.id, x.notes from public.units x where x.id = any (p_ids) and x.owner_id = public.acting_owner_id();
  elsif p_kind = 'tenants' then
    return query select x.id, x.notes from public.tenants x where x.id = any (p_ids) and x.owner_id = public.acting_owner_id();
  elsif p_kind = 'occupancies' then
    return query select x.id, x.notes from public.occupancies x where x.id = any (p_ids) and x.owner_id = public.acting_owner_id();
  else
    raise exception 'Unknown kind' using errcode = '22023';
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.landlord_owns_tenant(p_tenant_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
  select p_tenant_id is not null and public.acting_owner_id() is not null
     and exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = public.acting_owner_id());
$$;

CREATE OR REPLACE FUNCTION public.landlord_report(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $$
declare
  -- Runs as the caller so RLS applies; require_landlord() is not callable directly, so check here.
  v_owner uuid := public.acting_owner_id();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_result jsonb;
begin
  if v_owner is null then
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

CREATE OR REPLACE FUNCTION public.owned_occupancy(p_occupancy_id uuid)
 RETURNS occupancies
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v public.occupancies%rowtype;
begin
  select * into v from public.occupancies o
   where o.id = p_occupancy_id and o.owner_id = public.acting_owner_id()
   for update;
  if not found then
    raise exception 'Tenancy not found' using errcode = 'P0002';
  end if;
  return v;
end;
$$;

CREATE OR REPLACE FUNCTION public.reminder_candidates(p_days integer DEFAULT 3)
 RETURNS TABLE(tenant_id uuid, full_name text, phone text, unit_label text, property_name text, amount_due numeric, overdue_amount numeric, next_due_date date, oldest_due_date date, last_reminded_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $$
  with bills as (
    select coalesce(b.tenant_id, o.tenant_id) as tenant_id, b.outstanding, b.due_date
      from public.charge_balances b
      left join public.occupancies o on b.unit_id is not null and o.unit_id = b.unit_id and o.status = 'active'
     where b.owner_id = public.acting_owner_id() and b.status = 'posted' and b.outstanding > 0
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
         (select max(r.created_at) from public.reminder_log r where r.tenant_id = t.id and r.owner_id = public.acting_owner_id())
    from due d join public.tenants t on t.id = d.tenant_id
   where public.acting_owner_id() is not null
   order by coalesce(d.overdue_amount, 0) desc, d.oldest_due_date;
$$;

CREATE OR REPLACE FUNCTION public.require_landlord()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
begin
  if public.acting_owner_id() is null then
    raise exception 'Only landlords can do this' using errcode = '42501';
  end if;
  return public.acting_owner_id();
end;
$$;

CREATE OR REPLACE FUNCTION public.revoke_tenant_invitation(p_invitation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
begin
  if public.acting_owner_id() is null then
    raise exception 'Only landlords can revoke invitations' using errcode = '42501';
  end if;
  update public.tenant_invitations i
     set revoked_at = now()
   where i.id = p_invitation_id
     and i.owner_id = public.acting_owner_id()
     and i.accepted_at is null
     and i.revoked_at is null;
  if not found then
    raise exception 'Invitation not found or already used' using errcode = 'P0002';
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.settlement_preview(p_occupancy_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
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
     and (o.owner_id = public.acting_owner_id() or o.tenant_id = public.my_tenant_id());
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

-- Managers read their landlord's name and phone the same way tenants do (receipts, reminders).
create or replace function public.get_my_landlord_contacts()
returns table (landlord_id uuid, full_name text, phone text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct p.id, p.full_name, p.phone
    from public.tenants t
    join public.profiles p on p.id = t.owner_id
   where t.auth_user_id = auth.uid()
  union
  select p.id, p.full_name, p.phone
    from public.profiles p
   where p.id = public.acting_owner_id() and p.id <> auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- 4. Permanently delete a tenant and their history
-- ---------------------------------------------------------------------------
-- What the landlord keeps: that someone was deleted, when, and by whom.
create table public.deleted_tenants (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references public.profiles (id),
  full_name        text not null,
  deleted_by       uuid not null,
  deleted_by_name  text not null,
  created_at       timestamptz not null default now()
);
create index deleted_tenants_owner_idx on public.deleted_tenants (owner_id, created_at desc);

-- Photos are removed through the Storage service, not by SQL. The delete puts exactly the deleted
-- tenant's files on this list; the app removes them and the list empties. If the phone loses its
-- connection half way, the rest is removed the next time the Tenants page opens.
create table public.file_deletions (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id),
  bucket_id   text not null,
  name        text not null,
  created_at  timestamptz not null default now(),
  unique (bucket_id, name)
);

create or replace function public.can_delete_file(p_bucket text, p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.can_delete_tenants() and exists (
    select 1 from public.file_deletions f
     where f.bucket_id = p_bucket and f.name = p_name and f.owner_id = public.acting_owner_id());
$$;

create policy "deleted tenants: view files being removed" on storage.objects for select to authenticated
  using (bucket_id in ('payment-proofs', 'tenant-documents', 'ticket-photos') and public.can_delete_file(bucket_id, name));
create policy "deleted tenants: remove files" on storage.objects for delete to authenticated
  using (bucket_id in ('payment-proofs', 'tenant-documents', 'ticket-photos') and public.can_delete_file(bucket_id, name));

-- Takes files that are really gone off the list. Returns how many are still waiting.
create or replace function public.finish_file_deletions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_left integer;
begin
  delete from public.file_deletions f
   where f.owner_id = v_owner
     and not exists (select 1 from storage.objects o where o.bucket_id = f.bucket_id and o.name = f.name);
  select count(*) into v_left from public.file_deletions f where f.owner_id = v_owner;
  return v_left;
end;
$$;

-- A shared room bill stays when it also belongs to someone else: another tenant lived in the room
-- that month, or another tenant's payment, proof or deposit entry points at it.
create or replace function public.shared_bill_has_others(p_charge_id uuid, p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.charges c join public.occupancies o on o.unit_id = c.unit_id
                  where c.id = p_charge_id and o.tenant_id <> p_tenant_id
                    and public.unit_member_in_period(c.unit_id, o.tenant_id, c.billing_period))
      or exists (select 1 from public.payment_allocations a where a.charge_id = p_charge_id and a.tenant_id <> p_tenant_id)
      or exists (select 1 from public.payment_proofs x where x.charge_id = p_charge_id and x.tenant_id <> p_tenant_id)
      or exists (select 1 from public.deposit_transactions d where d.from_charge_id = p_charge_id and d.tenant_id <> p_tenant_id);
$$;

-- Shared room bills this tenant is part of.
create or replace function public.tenant_shared_bills(p_tenant_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id from public.charges c
   where c.unit_id is not null
     and (public.unit_member_in_period(c.unit_id, p_tenant_id, c.billing_period)
          or exists (select 1 from public.payment_allocations a where a.charge_id = c.id and a.tenant_id = p_tenant_id)
          or exists (select 1 from public.payment_proofs x where x.charge_id = c.id and x.tenant_id = p_tenant_id)
          or exists (select 1 from public.deposit_transactions d where d.from_charge_id = c.id and d.tenant_id = p_tenant_id));
$$;

-- What the confirmation screen shows before anything is deleted.
create or replace function public.tenant_delete_preview(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if not public.can_delete_tenants() then
    raise exception 'You are not allowed to delete tenants' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = v_owner) then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'living_in', (select u.label from public.occupancies o join public.units u on u.id = o.unit_id
                   where o.tenant_id = p_tenant_id and o.status = 'active' limit 1),
    'has_login', (select t.auth_user_id is not null from public.tenants t where t.id = p_tenant_id),
    'stays', (select count(*) from public.occupancies o where o.tenant_id = p_tenant_id),
    'payments', (select count(*) from public.payments p where p.payer_tenant_id = p_tenant_id and p.status = 'recorded' and p.source = 'tenant'),
    'payments_total', (select coalesce(sum(p.amount), 0) from public.payments p where p.payer_tenant_id = p_tenant_id and p.status = 'recorded' and p.source = 'tenant'),
    'deposit_held', (select coalesce(sum(b.held), 0) from public.deposit_balances b where b.tenant_id = p_tenant_id),
    'bills_deleted', (select count(*) from public.charges c where c.tenant_id = p_tenant_id and c.status = 'posted')
                   + (select count(*) from public.tenant_shared_bills(p_tenant_id) s(id) join public.charges c on c.id = s.id
                       where c.status = 'posted' and not public.shared_bill_has_others(s.id, p_tenant_id)),
    'shared_bills_kept', (select count(*) from public.tenant_shared_bills(p_tenant_id) s(id) join public.charges c on c.id = s.id
                           where c.status = 'posted' and public.shared_bill_has_others(s.id, p_tenant_id)),
    'documents', (select count(*) from public.tenant_documents d where d.tenant_id = p_tenant_id and d.status <> 'replaced'),
    'requests', (select count(*) from public.maintenance_tickets t join public.tenants x on x.id = t.tenant_id
                  where t.tenant_id = p_tenant_id and t.created_by = x.auth_user_id)
  );
end;
$$;

create or replace function public.delete_tenant_permanently(p_tenant_id uuid, p_confirm_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  v_tenant public.tenants%rowtype;
  v_keep uuid[];
  v_drop uuid[];
  v_tickets uuid[];
  v_erased uuid[];
begin
  if not public.can_delete_tenants() then
    raise exception 'You are not allowed to delete tenants' using errcode = '42501';
  end if;
  -- The lock also holds back new bills, payments or uploads for this tenant until we are done.
  select * into v_tenant from public.tenants t where t.id = p_tenant_id and t.owner_id = v_owner for update;
  if not found then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  if lower(btrim(coalesce(p_confirm_name, ''))) <> lower(btrim(v_tenant.full_name)) then
    raise exception 'Type the tenant''s name exactly to confirm' using errcode = '22023';
  end if;

  perform 1 from public.charges c where c.id in (select public.tenant_shared_bills(p_tenant_id)) for update;
  select coalesce(array_agg(s.id) filter (where public.shared_bill_has_others(s.id, p_tenant_id)), '{}'),
         coalesce(array_agg(s.id) filter (where not public.shared_bill_has_others(s.id, p_tenant_id)), '{}')
    into v_keep, v_drop
    from public.tenant_shared_bills(p_tenant_id) s(id);
  -- Requests the tenant raised go; requests the landlord raised about the room stay, without the tenant.
  select coalesce(array_agg(t.id), '{}') into v_tickets
    from public.maintenance_tickets t where t.tenant_id = p_tenant_id and t.created_by = v_tenant.auth_user_id;

  -- Photos: everything in the tenant's own folders, in their requests, and what they added to others.
  insert into public.file_deletions (owner_id, bucket_id, name)
  select v_owner, o.bucket_id, o.name from storage.objects o
   where (o.bucket_id in ('payment-proofs', 'tenant-documents') and public.ticket_id_from_path(o.name) = p_tenant_id)
      or (o.bucket_id = 'ticket-photos' and public.ticket_id_from_path(o.name) = any (v_tickets))
      or (o.bucket_id = 'ticket-photos' and exists (
            select 1 from public.ticket_attachments a
             where a.storage_path = o.name and a.tenant_id = p_tenant_id and a.uploaded_by = v_tenant.auth_user_id))
  on conflict (bucket_id, name) do nothing;

  -- Room-mates' balances must not move: what this tenant paid towards a shared bill becomes a
  -- nameless credit on that bill.
  insert into public.charge_credits (owner_id, charge_id, tenant_id, amount, reason, created_by)
  select v_owner, a.charge_id, null, sum(a.allocated_amount), 'Paid by a former tenant (record deleted)', auth.uid()
    from public.payment_allocations a join public.payments p on p.id = a.payment_id
   where a.tenant_id = p_tenant_id and p.status = 'recorded' and a.charge_id = any (v_keep)
   group by a.charge_id;
  update public.charge_credits set tenant_id = null where tenant_id = p_tenant_id and charge_id = any (v_keep);

  -- Rows whose audit entries do not name the tenant and must be found by id.
  select array[p_tenant_id, coalesce(v_tenant.auth_user_id, p_tenant_id)] || v_drop || v_tickets
         || coalesce((select array_agg(k.id) from public.charge_credits k where k.charge_id = any (v_drop)), '{}')
    into v_erased;

  delete from public.settlements where tenant_id = p_tenant_id;
  delete from public.settlement_deductions where tenant_id = p_tenant_id;
  delete from public.deposit_transactions where tenant_id = p_tenant_id;
  delete from public.payment_proofs where tenant_id = p_tenant_id;
  delete from public.payment_allocations where tenant_id = p_tenant_id;
  delete from public.payments where payer_tenant_id = p_tenant_id;
  delete from public.charge_credits where tenant_id = p_tenant_id or charge_id = any (v_drop);
  delete from public.charges where tenant_id = p_tenant_id or id = any (v_drop);
  delete from public.meter_readings where tenant_id = p_tenant_id;
  delete from public.meters where tenant_id = p_tenant_id;
  delete from public.reminder_log where tenant_id = p_tenant_id;
  delete from public.tenant_documents where tenant_id = p_tenant_id;
  delete from public.tenant_invitations where tenant_id = p_tenant_id;

  -- Repair costs are the landlord's own accounts, so they stay.
  update public.repair_expenses set ticket_id = null where ticket_id = any (v_tickets);
  delete from public.ticket_attachments
   where ticket_id = any (v_tickets) or (tenant_id = p_tenant_id and uploaded_by = v_tenant.auth_user_id);
  delete from public.ticket_events
   where ticket_id = any (v_tickets) or (tenant_id = p_tenant_id and actor_id = v_tenant.auth_user_id);
  delete from public.maintenance_tickets where id = any (v_tickets);
  update public.ticket_attachments set tenant_id = null where tenant_id = p_tenant_id;
  update public.ticket_events set tenant_id = null where tenant_id = p_tenant_id;
  update public.maintenance_tickets set tenant_id = null, occupancy_id = null where tenant_id = p_tenant_id;

  delete from public.occupancies where tenant_id = p_tenant_id;
  delete from public.tenants where id = p_tenant_id;
  delete from auth.users u
   where u.id = v_tenant.auth_user_id and exists (select 1 from public.profiles p where p.id = u.id and p.role = 'tenant');

  -- The change history holds copies of all of the above, including what was just deleted.
  delete from public.audit_logs l
   where l.entity_id = any (v_erased)
      or p_tenant_id::text in (l.before_data ->> 'tenant_id', l.after_data ->> 'tenant_id',
                               l.before_data ->> 'payer_tenant_id', l.after_data ->> 'payer_tenant_id');

  insert into public.deleted_tenants (owner_id, full_name, deleted_by, deleted_by_name)
  values (v_owner, v_tenant.full_name, auth.uid(), coalesce((select p.full_name from public.profiles p where p.id = auth.uid()), ''));
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Table access and function permissions
-- ---------------------------------------------------------------------------
alter table public.managers enable row level security;
alter table public.deleted_tenants enable row level security;
alter table public.file_deletions enable row level security;
revoke all on public.managers, public.deleted_tenants, public.file_deletions from anon, authenticated;
create policy managers_landlord_select on public.managers for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_landlord()));
create policy deleted_tenants_landlord_select on public.deleted_tenants for select to authenticated
  using (owner_id = (select auth.uid()) and (select public.is_landlord()));
create policy file_deletions_select on public.file_deletions for select to authenticated
  using (owner_id = (select public.acting_owner_id()) and (select public.can_delete_tenants()));
grant select (id, owner_id, full_name, email, status, can_delete_tenants, created_at, updated_at) on public.managers to authenticated;
grant select on public.deleted_tenants, public.file_deletions to authenticated;

revoke execute on function public.acting_owner_id(), public.can_delete_tenants(), public.my_manager_access(),
  public.create_manager_invitation(text, text, boolean), public.set_manager_can_delete(uuid, boolean),
  public.remove_manager(uuid), public.get_manager_invitation_preview(text), public.can_delete_file(text, text),
  public.finish_file_deletions(), public.shared_bill_has_others(uuid, uuid), public.tenant_shared_bills(uuid),
  public.tenant_delete_preview(uuid), public.delete_tenant_permanently(uuid, text)
  from public, anon, authenticated;
grant execute on function public.acting_owner_id(), public.can_delete_tenants(), public.my_manager_access(),
  public.create_manager_invitation(text, text, boolean), public.set_manager_can_delete(uuid, boolean),
  public.remove_manager(uuid), public.can_delete_file(text, text), public.finish_file_deletions(),
  public.tenant_delete_preview(uuid), public.delete_tenant_permanently(uuid, text) to authenticated;
grant execute on function public.get_manager_invitation_preview(text) to anon, authenticated;
