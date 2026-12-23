-- RentMate update (2026-12-23), requested by the owner: invite emails.
--   The landlord types the tenant's email and the app emails the invitation (Supabase Auth sends it
--   through the owner's own email account once custom SMTP is set up; see the guide). The tenant opens
--   the email, chooses a password and then waits for the landlord's approval as before.
--   New tenant login state 'invited': an account exists but the tenant has not opened the email yet.
--   The landlord cannot approve it yet, and can send a new invite (e.g. to a corrected address).

alter table public.tenants drop constraint if exists tenants_login_status_check;
alter table public.tenants add constraint tenants_login_status_check
  check (login_status in ('invited', 'pending', 'approved', 'rejected'));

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

-- When the tenant opens the invite / confirmation email, their login moves to 'pending' (landlord approves).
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
  end if;
  return new;
end;
$$;
drop trigger if exists on_auth_user_email_confirmed on auth.users;
create trigger on_auth_user_email_confirmed after update of email_confirmed_at on auth.users
  for each row execute function public.handle_user_email_confirmed();

create or replace function public.create_tenant_invitation(p_tenant_id uuid, p_email text)
returns table (invitation_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant public.tenants%rowtype;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_email text := lower(btrim(p_email));
  v_id uuid;
  v_expires timestamptz := now() + interval '7 days';
begin
  if not public.is_landlord() then
    raise exception 'Only landlords can invite tenants' using errcode = '42501';
  end if;
  select * into v_tenant from public.tenants t
   where t.id = p_tenant_id and t.owner_id = auth.uid()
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
  values (auth.uid(), p_tenant_id, v_email, public.hash_invite_token(v_token), v_expires)
  returning id into v_id;

  return query select v_id, v_token, v_expires;
end;
$$;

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
   where id = p_tenant_id and owner_id = v_owner and auth_user_id is not null and login_status <> 'invited';
  if not found then
    if exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = v_owner and t.login_status = 'invited') then
      raise exception 'The tenant has not opened the invite email yet' using errcode = 'P0001';
    end if;
    raise exception 'This tenant has not created a login yet' using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function public.handle_user_email_confirmed() from public, anon, authenticated;
grant execute on function public.create_tenant_invitation(uuid, text) to authenticated;
grant execute on function public.set_tenant_login_access(uuid, text) to authenticated;
