-- RentMate Phase 1 foundation: profiles, properties, units, tenants, occupancies,
-- tenant invitations and audit log, with row-level security (RLS) on every table.
--
-- Security model (see docs/SECURITY.md):
--   * A landlord can only touch rows whose owner_id = auth.uid().
--   * A tenant can only read rows linked to the tenant profile whose auth_user_id = auth.uid().
--   * Roles are assigned only by the signup trigger, never by the client.
--   * History is never hard-deleted: there are no DELETE policies or grants.

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.user_role as enum ('landlord', 'tenant');
create type public.record_status as enum ('active', 'archived');
create type public.occupancy_status as enum ('active', 'vacated');

-- ---------------------------------------------------------------------------
-- Generic helpers
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Profiles (1:1 with auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  role        public.user_role not null,
  full_name   text not null default '' check (char_length(full_name) <= 120),
  phone       text check (phone is null or char_length(phone) between 6 and 20),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- Role helpers used by RLS policies. SECURITY DEFINER so policies on profiles
-- do not recurse; they only ever reveal the caller's own role.
create or replace function public.current_user_role()
returns public.user_role
language sql
stable
security definer
set search_path = ''
as $$
  select p.role from public.profiles p where p.id = auth.uid();
$$;

create or replace function public.is_landlord()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select p.role = 'landlord' from public.profiles p where p.id = auth.uid()), false);
$$;

-- ---------------------------------------------------------------------------
-- Properties
-- ---------------------------------------------------------------------------
create table public.properties (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references public.profiles (id),
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  address     text not null default '' check (char_length(address) <= 500),
  notes       text not null default '' check (char_length(notes) <= 2000),
  timezone    text not null default 'Asia/Kolkata' check (char_length(timezone) <= 64),
  currency    char(3) not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  status      public.record_status not null default 'active',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index properties_owner_idx on public.properties (owner_id, status);

create trigger properties_updated_at before update on public.properties
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Units / rooms
-- ---------------------------------------------------------------------------
create table public.units (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles (id),
  property_id    uuid not null references public.properties (id),
  label          text not null check (char_length(btrim(label)) between 1 and 60),
  floor          text not null default '' check (char_length(floor) <= 20),
  unit_type      text not null default 'room'
                   check (unit_type in ('room', 'apartment', 'house', 'shop', 'other')),
  max_occupants  smallint not null default 1 check (max_occupants between 1 and 20),
  default_rent   numeric(12, 2) check (default_rent is null or default_rent >= 0),
  notes          text not null default '' check (char_length(notes) <= 2000),
  status         public.record_status not null default 'active',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint units_property_label_key unique (property_id, label)
);
create index units_owner_idx on public.units (owner_id, status);
create index units_property_idx on public.units (property_id);

-- owner_id is always copied from the parent property (never trusted from the client).
-- The lookup runs under the caller's RLS, so another landlord's property is "not found".
create or replace function public.units_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_owner uuid;
  v_active int;
begin
  if tg_op = 'UPDATE' and new.property_id <> old.property_id then
    raise exception 'A unit cannot be moved to another property' using errcode = 'P0001';
  end if;

  select p.owner_id into v_owner from public.properties p where p.id = new.property_id;
  if v_owner is null then
    raise exception 'Property not found' using errcode = 'P0002';
  end if;
  new.owner_id := v_owner;

  if tg_op = 'UPDATE' then
    select count(*) into v_active
      from public.occupancies o
     where o.unit_id = new.id and o.status = 'active';
    if new.max_occupants < v_active then
      raise exception 'Capacity cannot be lower than the % current occupant(s)', v_active
        using errcode = 'P0001';
    end if;
    if new.status = 'archived' and v_active > 0 then
      raise exception 'Move out current occupants before archiving this unit' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tenants
-- ---------------------------------------------------------------------------
create table public.tenants (
  id                       uuid primary key default gen_random_uuid(),
  owner_id                 uuid not null default auth.uid() references public.profiles (id),
  auth_user_id             uuid unique references auth.users (id) on delete set null,
  full_name                text not null check (char_length(btrim(full_name)) between 1 and 120),
  phone                    text not null check (char_length(phone) between 6 and 20),
  email                    text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  emergency_contact_name   text not null default '' check (char_length(emergency_contact_name) <= 120),
  emergency_contact_phone  text not null default '' check (char_length(emergency_contact_phone) <= 20),
  notes                    text not null default '' check (char_length(notes) <= 2000),
  status                   public.record_status not null default 'active',
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
create index tenants_owner_idx on public.tenants (owner_id, status);

create trigger tenants_updated_at before update on public.tenants
  for each row execute function public.set_updated_at();

-- The caller's own tenant profile id (null for landlords).
create or replace function public.my_tenant_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.tenants t where t.auth_user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- Occupancies (tenancy agreements; history is never deleted)
-- ---------------------------------------------------------------------------
create table public.occupancies (
  id                      uuid primary key default gen_random_uuid(),
  owner_id                uuid not null references public.profiles (id),
  unit_id                 uuid not null references public.units (id),
  tenant_id               uuid not null references public.tenants (id),
  move_in_date            date not null,
  expected_move_out_date  date,
  move_out_date           date,
  status                  public.occupancy_status not null default 'active',
  -- Snapshot of agreed terms, so later edits to unit defaults never rewrite history.
  agreed_rent             numeric(12, 2) not null check (agreed_rent >= 0),
  rent_due_day            smallint not null check (rent_due_day between 1 and 28),
  deposit_agreed          numeric(12, 2) not null default 0 check (deposit_agreed >= 0),
  agreement_reference     text not null default '' check (char_length(agreement_reference) <= 120),
  notes                   text not null default '' check (char_length(notes) <= 2000),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint occupancies_move_out_after_move_in
    check (move_out_date is null or move_out_date >= move_in_date),
  constraint occupancies_expected_after_move_in
    check (expected_move_out_date is null or expected_move_out_date >= move_in_date),
  constraint occupancies_vacated_has_date
    check ((status = 'vacated') = (move_out_date is not null)),
  -- A tenant cannot have two overlapping stays. Move-out day is exclusive, so a
  -- tenant can move rooms on the same day.
  constraint occupancies_no_tenant_overlap
    exclude using gist (tenant_id with =, daterange(move_in_date, move_out_date, '[)') with &&)
);
create index occupancies_owner_idx on public.occupancies (owner_id, status);
create index occupancies_unit_idx on public.occupancies (unit_id, status);
create index occupancies_tenant_idx on public.occupancies (tenant_id);

create trigger occupancies_updated_at before update on public.occupancies
  for each row execute function public.set_updated_at();

-- Validates ownership, capacity and immutability. Capacity is checked while
-- holding a row lock on the unit, so two simultaneous assignments cannot both
-- squeeze into the last bed.
create or replace function public.occupancies_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_unit public.units%rowtype;
  v_tenant public.tenants%rowtype;
  v_active int;
begin
  if tg_op = 'UPDATE' then
    if new.unit_id <> old.unit_id or new.tenant_id <> old.tenant_id then
      raise exception 'Unit and tenant cannot be changed. Move the tenant out and assign again.'
        using errcode = 'P0001';
    end if;
    if old.status = 'vacated' and new.status = 'active' then
      raise exception 'A vacated tenancy cannot be reopened. Create a new assignment.'
        using errcode = 'P0001';
    end if;
    if old.status = 'vacated' and (
         new.move_in_date <> old.move_in_date
      or new.move_out_date is distinct from old.move_out_date
      or new.agreed_rent <> old.agreed_rent
      or new.rent_due_day <> old.rent_due_day
      or new.deposit_agreed <> old.deposit_agreed) then
      raise exception 'A vacated tenancy is locked; only notes can change.' using errcode = 'P0001';
    end if;
  end if;

  select * into v_unit from public.units u where u.id = new.unit_id for update;
  if not found then
    raise exception 'Unit not found' using errcode = 'P0002';
  end if;

  select * into v_tenant from public.tenants t where t.id = new.tenant_id;
  if not found or v_tenant.owner_id <> v_unit.owner_id then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;

  new.owner_id := v_unit.owner_id;

  if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active') then
    if v_unit.status <> 'active' then
      raise exception 'This unit is archived' using errcode = 'P0001';
    end if;
    if v_tenant.status <> 'active' then
      raise exception 'This tenant is archived' using errcode = 'P0001';
    end if;
  end if;

  if new.status = 'active' then
    select count(*) into v_active
      from public.occupancies o
     where o.unit_id = new.unit_id and o.status = 'active' and o.id <> new.id;
    if v_active >= v_unit.max_occupants then
      raise exception 'This unit is full (capacity %)', v_unit.max_occupants
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

create trigger occupancies_before_write before insert or update on public.occupancies
  for each row execute function public.occupancies_before_write();

-- Units trigger references occupancies, so it is created after that table exists.
create trigger units_before_write before insert or update on public.units
  for each row execute function public.units_before_write();
create trigger units_updated_at before update on public.units
  for each row execute function public.set_updated_at();

-- Tenants cannot be archived while they still live somewhere.
create or replace function public.tenants_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'archived' and old.status = 'active' and exists (
    select 1 from public.occupancies o where o.tenant_id = new.id and o.status = 'active'
  ) then
    raise exception 'Move this tenant out before archiving them' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger tenants_before_update before update on public.tenants
  for each row execute function public.tenants_before_update();

-- Properties cannot be archived while any unit is occupied.
create or replace function public.properties_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'archived' and old.status = 'active' and exists (
    select 1 from public.occupancies o
      join public.units u on u.id = o.unit_id
     where u.property_id = new.id and o.status = 'active'
  ) then
    raise exception 'Move out all occupants before archiving this property' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger properties_before_update before update on public.properties
  for each row execute function public.properties_before_update();

-- ---------------------------------------------------------------------------
-- Tenant invitations (landlord-controlled login linking)
-- ---------------------------------------------------------------------------
create table public.tenant_invitations (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles (id),
  tenant_id    uuid not null references public.tenants (id),
  email        text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  token_hash   text not null unique,
  expires_at   timestamptz not null,
  accepted_at  timestamptz,
  accepted_by  uuid references auth.users (id) on delete set null,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);
create index tenant_invitations_tenant_idx on public.tenant_invitations (tenant_id);

-- ---------------------------------------------------------------------------
-- Audit log (append-only; written only by triggers)
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id           bigint generated always as identity primary key,
  owner_id     uuid,
  actor_id     uuid,
  action       text not null,
  entity_type  text not null,
  entity_id    uuid,
  before_data  jsonb,
  after_data   jsonb,
  created_at   timestamptz not null default now()
);
create index audit_logs_owner_idx on public.audit_logs (owner_id, created_at desc);
create index audit_logs_entity_idx on public.audit_logs (entity_type, entity_id);

create or replace function public.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb := coalesce(to_jsonb(new), to_jsonb(old));
begin
  insert into public.audit_logs (owner_id, actor_id, action, entity_type, entity_id, before_data, after_data)
  values (
    coalesce((v_row ->> 'owner_id')::uuid, (v_row ->> 'id')::uuid),
    auth.uid(),
    lower(tg_op),
    tg_table_name,
    (v_row ->> 'id')::uuid,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  return null;
end;
$$;

create trigger audit_profiles after insert or update of role on public.profiles
  for each row execute function public.audit_row_change();
create trigger audit_properties after insert or update or delete on public.properties
  for each row execute function public.audit_row_change();
create trigger audit_units after insert or update or delete on public.units
  for each row execute function public.audit_row_change();
create trigger audit_tenants after insert or update or delete on public.tenants
  for each row execute function public.audit_row_change();
create trigger audit_occupancies after insert or update or delete on public.occupancies
  for each row execute function public.audit_row_change();
create trigger audit_tenant_invitations after insert or update on public.tenant_invitations
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------------------
-- Signup: create the profile and decide the role server-side.
--   * With a valid invite_token whose email matches: role = tenant, login linked
--     to exactly that tenant profile.
--   * With an invalid/expired invite_token: signup is rejected (no silent landlord).
--   * Otherwise: role = landlord (landlords self-register; decision D6).
-- ---------------------------------------------------------------------------
create or replace function public.hash_invite_token(p_token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;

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

    insert into public.profiles (id, role, full_name, phone)
    values (new.id, 'tenant', v_tenant.full_name, v_tenant.phone);

    update public.tenants set auth_user_id = new.id where id = v_tenant.id;
    update public.tenant_invitations
       set accepted_at = now(), accepted_by = new.id
     where id = v_inv.id;
    return new;
  end if;

  insert into public.profiles (id, role, full_name, phone)
  values (
    new.id,
    'landlord',
    left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 120),
    nullif(left(coalesce(new.raw_user_meta_data ->> 'phone', ''), 20), '')
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Landlord creates (or re-creates) an invitation. Returns the one-time token;
-- only its hash is stored.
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

create or replace function public.revoke_tenant_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_landlord() then
    raise exception 'Only landlords can revoke invitations' using errcode = '42501';
  end if;
  update public.tenant_invitations i
     set revoked_at = now()
   where i.id = p_invitation_id
     and i.owner_id = auth.uid()
     and i.accepted_at is null
     and i.revoked_at is null;
  if not found then
    raise exception 'Invitation not found or already used' using errcode = 'P0002';
  end if;
end;
$$;

-- Lets the invite page show who the invite is for, before signup.
-- Requires the secret token, and reveals only the invited email and first name.
create or replace function public.get_invitation_preview(p_token text)
returns table (email text, tenant_first_name text, valid boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select i.email,
         split_part(t.full_name, ' ', 1),
         (i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
           and t.auth_user_id is null)
    from public.tenant_invitations i
    join public.tenants t on t.id = i.tenant_id
   where i.token_hash = public.hash_invite_token(p_token);
$$;

-- Tenant self-service: only contact fields, only on their own record.
create or replace function public.update_my_contact(
  p_phone text,
  p_emergency_contact_name text,
  p_emergency_contact_phone text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant_id uuid := public.my_tenant_id();
begin
  if v_tenant_id is null then
    raise exception 'No tenant profile is linked to this login' using errcode = '42501';
  end if;
  update public.tenants
     set phone = btrim(p_phone),
         emergency_contact_name = btrim(coalesce(p_emergency_contact_name, '')),
         emergency_contact_phone = btrim(coalesce(p_emergency_contact_phone, ''))
   where id = v_tenant_id;
  update public.profiles set phone = btrim(p_phone) where id = auth.uid();
end;
$$;

-- Tenant sees their landlord's name and phone, for tenancies they hold.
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
   where t.auth_user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.properties enable row level security;
alter table public.units enable row level security;
alter table public.tenants enable row level security;
alter table public.occupancies enable row level security;
alter table public.tenant_invitations enable row level security;
alter table public.audit_logs enable row level security;

-- profiles: everyone sees and edits only their own row (role is not editable; see grants).
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = auth.uid());
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- properties
create policy properties_landlord_select on public.properties
  for select to authenticated using (owner_id = auth.uid() and public.is_landlord());
create policy properties_landlord_insert on public.properties
  for insert to authenticated with check (owner_id = auth.uid() and public.is_landlord());
create policy properties_landlord_update on public.properties
  for update to authenticated
  using (owner_id = auth.uid() and public.is_landlord())
  with check (owner_id = auth.uid() and public.is_landlord());
create policy properties_tenant_select on public.properties
  for select to authenticated using (
    id in (select u.property_id from public.units u
             join public.occupancies o on o.unit_id = u.id
            where o.tenant_id = public.my_tenant_id())
  );

-- units
create policy units_landlord_select on public.units
  for select to authenticated using (owner_id = auth.uid() and public.is_landlord());
create policy units_landlord_insert on public.units
  for insert to authenticated with check (owner_id = auth.uid() and public.is_landlord());
create policy units_landlord_update on public.units
  for update to authenticated
  using (owner_id = auth.uid() and public.is_landlord())
  with check (owner_id = auth.uid() and public.is_landlord());
create policy units_tenant_select on public.units
  for select to authenticated using (
    id in (select o.unit_id from public.occupancies o where o.tenant_id = public.my_tenant_id())
  );

-- tenants
create policy tenants_landlord_select on public.tenants
  for select to authenticated using (owner_id = auth.uid() and public.is_landlord());
create policy tenants_landlord_insert on public.tenants
  for insert to authenticated with check (owner_id = auth.uid() and public.is_landlord());
create policy tenants_landlord_update on public.tenants
  for update to authenticated
  using (owner_id = auth.uid() and public.is_landlord())
  with check (owner_id = auth.uid() and public.is_landlord());
create policy tenants_self_select on public.tenants
  for select to authenticated using (auth_user_id = auth.uid());

-- occupancies
create policy occupancies_landlord_select on public.occupancies
  for select to authenticated using (owner_id = auth.uid() and public.is_landlord());
create policy occupancies_landlord_insert on public.occupancies
  for insert to authenticated with check (owner_id = auth.uid() and public.is_landlord());
create policy occupancies_landlord_update on public.occupancies
  for update to authenticated
  using (owner_id = auth.uid() and public.is_landlord())
  with check (owner_id = auth.uid() and public.is_landlord());
create policy occupancies_tenant_select on public.occupancies
  for select to authenticated using (tenant_id = public.my_tenant_id());

-- invitations: landlords read their own; writes only through the functions above.
create policy tenant_invitations_landlord_select on public.tenant_invitations
  for select to authenticated using (owner_id = auth.uid() and public.is_landlord());

-- audit log: landlords read their own trail; nobody writes directly.
create policy audit_logs_landlord_select on public.audit_logs
  for select to authenticated using (owner_id = auth.uid() and public.is_landlord());

-- ---------------------------------------------------------------------------
-- Grants: default deny, then the minimum each role needs.
-- ---------------------------------------------------------------------------
revoke all on public.profiles, public.properties, public.units, public.tenants,
  public.occupancies, public.tenant_invitations, public.audit_logs from anon, authenticated;

grant select on public.profiles to authenticated;
grant update (full_name, phone) on public.profiles to authenticated;

grant select on public.properties to authenticated;
grant insert (name, address, notes, timezone, currency) on public.properties to authenticated;
grant update (name, address, notes, timezone, currency, status) on public.properties to authenticated;

grant select on public.units to authenticated;
grant insert (property_id, label, floor, unit_type, max_occupants, default_rent, notes)
  on public.units to authenticated;
grant update (label, floor, unit_type, max_occupants, default_rent, notes, status)
  on public.units to authenticated;

grant select on public.tenants to authenticated;
grant insert (full_name, phone, email, emergency_contact_name, emergency_contact_phone, notes)
  on public.tenants to authenticated;
grant update (full_name, phone, email, emergency_contact_name, emergency_contact_phone, notes, status)
  on public.tenants to authenticated;

grant select on public.occupancies to authenticated;
grant insert (unit_id, tenant_id, move_in_date, expected_move_out_date, agreed_rent, rent_due_day,
              deposit_agreed, agreement_reference, notes)
  on public.occupancies to authenticated;
grant update (expected_move_out_date, move_out_date, status, agreed_rent, rent_due_day,
              deposit_agreed, agreement_reference, notes)
  on public.occupancies to authenticated;

grant select on public.tenant_invitations to authenticated;
grant select on public.audit_logs to authenticated;

-- Functions: nobody by default, then explicit grants.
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
