-- RentMate update (2027-01-02), requested by the owner: tenants use RentMate without an email login.
--   1. Mobile number + PIN. Every tenant uses the same short address. The landlord gives each tenant
--      a first 6-digit PIN; the tenant replaces it with their own, and that phone is remembered.
--   2. Alerts. The landlord (and their managers) get an alert for each thing a tenant does, in the
--      app and, once switched on, on their phone.
--
-- Security model of the PIN:
--   * Nobody gets in by knowing the address or a mobile number: a PIN has to come from the landlord
--     first. PINs are stored only as bcrypt hashes, and no app user can read the tables.
--   * The phone first gets an anonymous Supabase session, which can see nothing. tenant_sign_in()
--     checks number and PIN and ties that one session to that one tenant.
--   * Access then goes through my_tenant_id(), the helper every tenant policy and function already
--     uses, so a PIN session can reach exactly what that tenant's own login could, except ID
--     documents: those can be added but not read back.
--   * Wrong PINs: 15 minutes' pause after each 5, and after 15 locked until the landlord gives a new
--     PIN. A number nobody has gets exactly the same answers, so the page never tells who is a tenant.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- 1. Tables. No grants and no policies: reached only through the functions below.
-- ---------------------------------------------------------------------------
create table public.tenant_pins (
  tenant_id     uuid primary key references public.tenants (id) on delete cascade,
  owner_id      uuid not null references public.profiles (id),
  pin_hash      text not null,
  -- The landlord's first PIN works for 7 days and only to choose an own one.
  chosen_at     timestamptz,
  expires_at    timestamptz default now() + interval '7 days',
  failed        smallint not null default 0,
  paused_until  timestamptz,
  last_used_at  timestamptz,
  created_at    timestamptz not null default now()
);

-- Wrong tries for numbers that belong to nobody, so that they are answered the same way.
create table public.tenant_pin_unknown (
  phone_hash    text primary key,
  failed        smallint not null default 0,
  paused_until  timestamptz,
  created_at    timestamptz not null default now()
);

-- Wrong tries per visiting phone, whatever numbers it tries.
create table public.tenant_pin_tries (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  failed   smallint not null default 0
);

-- How many first PINs one landlord made for one number lately (see issue_tenant_pin).
create table public.tenant_pin_issues (
  owner_id    uuid not null references public.profiles (id),
  phone_hash  text not null,
  created_at  timestamptz not null default now()
);
create index tenant_pin_issues_idx on public.tenant_pin_issues (owner_id, phone_hash, created_at);

-- One row per remembered phone.
create table public.tenant_phones (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '180 days',
  revoked_at  timestamptz
);
create index tenant_phones_tenant_idx on public.tenant_phones (tenant_id);

create table public.landlord_alerts (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles (id),
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  kind        text not null check (kind in ('payment_proof', 'request', 'document', 'receipt', 'contact', 'sign_in')),
  title       text not null,
  body        text not null default '',
  link        text not null,
  created_at  timestamptz not null default now(),
  pushed_at   timestamptz
);
create index landlord_alerts_owner_idx on public.landlord_alerts (owner_id, created_at desc);
create index landlord_alerts_unpushed_idx on public.landlord_alerts (created_at) where pushed_at is null;

-- When each landlord or manager last looked at their alerts.
create table public.alert_reads (
  user_id  uuid primary key references public.profiles (id) on delete cascade,
  seen_at  timestamptz not null default now()
);

create table public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  endpoint    text not null unique check (char_length(endpoint) <= 1000),
  p256dh      text not null check (char_length(p256dh) between 80 and 100),
  auth        text not null check (char_length(auth) between 16 and 40),
  created_at  timestamptz not null default now()
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- Filled in by the phone-alerts Edge Function the first time it runs (one row at most).
create table public.push_config (
  id            boolean primary key default true check (id),
  function_url  text not null,
  anon_key      text not null,
  public_key    text not null,
  private_key   text not null
);

alter table public.tenant_pins enable row level security;
alter table public.tenant_pin_unknown enable row level security;
alter table public.tenant_pin_tries enable row level security;
alter table public.tenant_pin_issues enable row level security;
alter table public.tenant_phones enable row level security;
alter table public.landlord_alerts enable row level security;
alter table public.alert_reads enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.push_config enable row level security;
revoke all on public.tenant_pins, public.tenant_pin_unknown, public.tenant_pin_tries, public.tenant_pin_issues, public.tenant_phones, public.landlord_alerts,
  public.alert_reads, public.push_subscriptions, public.push_config from anon, authenticated;

create policy landlord_alerts_select on public.landlord_alerts for select to authenticated
  using (owner_id = (select public.acting_owner_id()));
grant select on public.landlord_alerts to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Who the PIN belongs to
-- ---------------------------------------------------------------------------
-- The PIN works before the first room is assigned and while living there, not after moving out.
create or replace function public.tenant_pin_allowed(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active')
     and (exists (select 1 from public.occupancies o where o.tenant_id = p_tenant_id and o.status = 'active')
          or not exists (select 1 from public.occupancies o where o.tenant_id = p_tenant_id));
$$;

-- The tenant this phone was let in for, if that is still valid.
create or replace function public.my_pin_tenant_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.tenant_id from public.tenant_phones s
   where s.user_id = auth.uid() and s.revoked_at is null and s.expires_at > now()
     and public.tenant_pin_allowed(s.tenant_id);
$$;

create or replace function public.my_tenant_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select t.id from public.tenants t where t.auth_user_id = auth.uid() and t.login_status = 'approved'),
    public.my_pin_tenant_id());
$$;

drop policy tenants_self_select on public.tenants;
create policy tenants_self_select on public.tenants for select to authenticated
  using (auth_user_id = (select auth.uid()) or id = (select public.my_pin_tenant_id()));

-- PIN sessions can add ID documents but never read them back (neither details nor photos).
drop policy tenant_documents_select on public.tenant_documents;
create policy tenant_documents_select on public.tenant_documents for select to authenticated
  using (owner_id = (select public.acting_owner_id())
         or (tenant_id = (select public.my_tenant_id()) and (select public.my_pin_tenant_id()) is null));
drop policy "tenant documents: tenant and landlord view" on storage.objects;
create policy "tenant documents: tenant and landlord view" on storage.objects for select to authenticated
  using (bucket_id = 'tenant-documents' and public.can_view_proof_folder(public.ticket_id_from_path(name))
         and (select public.my_pin_tenant_id()) is null);

-- What a tenant with a PIN sees instead: which documents are in, and whether they were accepted.
create or replace function public.my_document_status()
returns table (id uuid, doc_type text, status text, review_note text, added_by_landlord boolean, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id, d.doc_type, d.status, d.review_note, d.added_by_landlord, d.created_at
    from public.tenant_documents d
   where d.tenant_id = public.my_tenant_id() and d.status <> 'replaced'
   order by d.doc_type;
$$;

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
   where t.auth_user_id = auth.uid() or t.id = public.my_pin_tenant_id()
  union
  select p.id, p.full_name, p.phone
    from public.profiles p
   where p.id = public.acting_owner_id() and p.id <> auth.uid();
$$;

-- Sign-up: same rules as before; an anonymous session gets no account of any kind.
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
  if coalesce(new.is_anonymous, false) then
    return new;
  end if;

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

-- ---------------------------------------------------------------------------
-- 3. Alerts
-- ---------------------------------------------------------------------------
-- 125000.5 becomes ₹1,25,000.50 and 8500 becomes ₹8,500.
create or replace function public.rupees(p_amount numeric)
returns text
language sql
immutable
set search_path = ''
as $$
  select '₹' || replace(to_char(p_amount, 'FM999,99,99,99,990.00'), '.00', '');
$$;

create or replace function public.add_landlord_alert(p_tenant_id uuid, p_kind text, p_what text, p_body text, p_link text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.landlord_alerts (owner_id, tenant_id, kind, title, body, link)
  select t.owner_id, t.id, p_kind, t.full_name || case when p_what like '''%' then '' else ' ' end || p_what, left(coalesce(p_body, ''), 200), p_link
    from public.tenants t where t.id = p_tenant_id;
$$;

create or replace function public.alert_on_payment_proof()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.add_landlord_alert(new.tenant_id, 'payment_proof', 'sent a payment screenshot',
    public.rupees(new.amount) || ' paid on ' || to_char(new.paid_on, 'DD Mon YYYY'),
    '/app/payments?tab=proofs');
  return null;
end;
$$;
create trigger alert_on_payment_proof after insert on public.payment_proofs
  for each row execute function public.alert_on_payment_proof();

create or replace function public.alert_on_document()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.add_landlord_alert(new.tenant_id, 'document', 'uploaded an ID document',
    case new.doc_type when 'aadhaar' then 'Aadhaar card' when 'student_id' then 'Student ID card' else 'Employee ID card' end,
    '/app/tenants/' || new.tenant_id);
  return null;
end;
$$;
create trigger alert_on_document after insert on public.tenant_documents
  for each row when (not new.added_by_landlord) execute function public.alert_on_document();

create or replace function public.alert_on_ticket_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.maintenance_tickets%rowtype;
  v_what text;
begin
  select * into t from public.maintenance_tickets x where x.id = new.ticket_id;
  -- Photos sent along with a new request, or several at once, make one alert and not one each.
  if new.event_type = 'photo' and exists (
    select 1 from public.ticket_events e
     where e.ticket_id = new.ticket_id and e.id <> new.id and e.actor_id = new.actor_id
       and e.event_type in ('created', 'photo') and e.created_at > now() - interval '10 minutes') then
    return null;
  end if;
  v_what := case
    when new.event_type = 'created' then 'raised a request'
    when new.event_type = 'comment' then 'replied on a request'
    when new.event_type = 'photo' then 'added a photo to a request'
    when new.event_type = 'status' and new.to_value = 'cancelled' then 'cancelled a request' end;
  if v_what is not null then
    perform public.add_landlord_alert(new.tenant_id, 'request', v_what, t.title, '/app/maintenance/' || t.id);
  end if;
  return null;
end;
$$;
create trigger alert_on_ticket_event after insert on public.ticket_events
  for each row when (new.actor_role = 'tenant' and new.tenant_id is not null) execute function public.alert_on_ticket_event();

create or replace function public.alert_on_contact_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.my_tenant_id() = new.id then
    perform public.add_landlord_alert(new.id, 'contact', 'changed their contact details', 'Phone ' || new.phone, '/app/tenants/' || new.id);
  end if;
  return null;
end;
$$;
create trigger alert_on_contact_change after update of phone, emergency_contact_name, emergency_contact_phone on public.tenants
  for each row when ((old.phone, old.emergency_contact_name, old.emergency_contact_phone)
                     is distinct from (new.phone, new.emergency_contact_name, new.emergency_contact_phone))
  execute function public.alert_on_contact_change();

-- The tenant's phone reports that a receipt was saved. Repeats within an hour count once.
create or replace function public.note_receipt_download(p_payment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := public.my_tenant_id();
  p public.payments%rowtype;
  v_link text := '/app/receipts/' || p_payment_id;
begin
  select * into p from public.payments x where x.id = p_payment_id and x.payer_tenant_id = v_tenant;
  if not found then
    raise exception 'Receipt not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.landlord_alerts a
                  where a.tenant_id = v_tenant and a.kind = 'receipt' and a.link = v_link and a.created_at > now() - interval '1 hour') then
    perform public.add_landlord_alert(v_tenant, 'receipt', 'downloaded a receipt',
      public.rupees(p.amount) || ' paid on ' || to_char(p.payment_date, 'DD Mon YYYY'), v_link);
  end if;
end;
$$;

create or replace function public.count_unseen_alerts()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int from public.landlord_alerts a
   where a.owner_id = public.acting_owner_id()
     and a.created_at > coalesce((select r.seen_at from public.alert_reads r where r.user_id = auth.uid()), '-infinity');
$$;

-- Marks everything as seen; returns the time of the previous look, so the page can show what is new.
create or replace function public.mark_alerts_seen()
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before timestamptz;
begin
  perform public.require_landlord();
  select r.seen_at into v_before from public.alert_reads r where r.user_id = auth.uid();
  insert into public.alert_reads (user_id, seen_at) values (auth.uid(), now())
  on conflict (user_id) do update set seen_at = now();
  return v_before;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. The landlord gives and takes back PINs
-- ---------------------------------------------------------------------------
create or replace function public.owned_pin_tenant(p_tenant_id uuid)
returns public.tenants
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
  t public.tenants%rowtype;
begin
  select * into t from public.tenants x where x.id = p_tenant_id and x.owner_id = v_owner for update;
  if not found then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  return t;
end;
$$;

-- 98765 43210, +91 98765 43210 and 098765 43210 are the same mobile number. Null if it is not one.
create or replace function public.phone_key(p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when d ~ '^91[0-9]{10}$' then right(d, 10) when d ~ '^0[0-9]{10}$' then right(d, 10)
              when char_length(d) between 10 and 15 then d end
    from (select regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') as d) x;
$$;
create index tenants_phone_key_idx on public.tenants (public.phone_key(phone));

-- The PINs people try first: 111111, 121212, 123123, 112233, 123456, 654321, part of the own number.
create or replace function public.is_weak_pin(p_pin text, p_phone text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_pin ~ '^(.)\1{5}$' or p_pin ~ '^(..)\1\1$' or p_pin ~ '^(...)\1$' or p_pin ~ '^(.)\1(.)\2(.)\3$'
      or strpos('01234567890', p_pin) > 0 or strpos('09876543210', p_pin) > 0
      or strpos(coalesce(public.phone_key(p_phone), ''), p_pin) > 0;
$$;

-- Gives the tenant a first PIN and returns it, once. Any earlier PIN and remembered phone stops working.
create or replace function public.issue_tenant_pin(p_tenant_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tenants := public.owned_pin_tenant(p_tenant_id);
  v_hash text := public.hash_invite_token(public.phone_key(t.phone));
  v_pin text;
begin
  if not public.tenant_pin_allowed(t.id) then
    raise exception 'This tenant has moved out or is archived, so a PIN cannot be given' using errcode = 'P0001';
  end if;
  if v_hash is null then
    raise exception 'Add the tenant''s full mobile number first. They sign in with it.' using errcode = '22023';
  end if;
  -- Two landlords can have a tenant with the same number. The limit keeps one of them from trying out
  -- PINs until one also matches the other's tenant.
  if (select count(*) from public.tenant_pin_issues i where i.owner_id = t.owner_id and i.phone_hash = v_hash and i.created_at > now() - interval '1 day') >= 10 then
    raise exception 'Too many new PINs for this number today. Try again tomorrow.' using errcode = 'P0001';
  end if;
  insert into public.tenant_pin_issues (owner_id, phone_hash) values (t.owner_id, v_hash);
  loop
    v_pin := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    exit when not public.is_weak_pin(v_pin, t.phone);
  end loop;
  delete from public.tenant_pins where tenant_id = t.id;
  update public.tenant_phones set revoked_at = now() where tenant_id = t.id and revoked_at is null;
  insert into public.tenant_pins (tenant_id, owner_id, pin_hash)
  values (t.id, t.owner_id, extensions.crypt(v_pin, extensions.gen_salt('bf', 10)));
  insert into public.audit_logs (owner_id, actor_id, action, entity_type, entity_id)
  values (t.owner_id, auth.uid(), 'issue', 'tenant_pins', t.id);
  return v_pin;
end;
$$;

create or replace function public.cancel_tenant_pin(p_tenant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.tenants := public.owned_pin_tenant(p_tenant_id);
begin
  delete from public.tenant_pins where tenant_id = t.id;
  update public.tenant_phones set revoked_at = now() where tenant_id = t.id and revoked_at is null;
  insert into public.audit_logs (owner_id, actor_id, action, entity_type, entity_id)
  values (t.owner_id, auth.uid(), 'cancel', 'tenant_pins', t.id);
end;
$$;

-- What the tenant's page shows about it (never the PIN).
create or replace function public.tenant_pin_status(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'allowed', public.tenant_pin_allowed(t.id), 'phone_ok', public.phone_key(t.phone) is not null,
    'state', case when n.tenant_id is null then 'none' when n.failed >= 15 then 'locked' when n.chosen_at is not null then 'in_use'
                  when n.expires_at < now() then 'expired' else 'sent' end,
    'last_used_at', n.last_used_at,
    'phones', (select count(*) from public.tenant_phones s where s.tenant_id = t.id and s.revoked_at is null and s.expires_at > now()))
    from public.tenants t left join public.tenant_pins n on n.tenant_id = t.id
   where t.id = p_tenant_id and t.owner_id = public.acting_owner_id();
$$;

-- Tenants who can open the address right now, for the reminder messages.
create or replace function public.tenants_with_pin()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select n.tenant_id from public.tenant_pins n
   where n.owner_id = public.acting_owner_id() and n.chosen_at is not null and public.tenant_pin_allowed(n.tenant_id);
$$;

-- ---------------------------------------------------------------------------
-- 5. The tenant signs in
-- ---------------------------------------------------------------------------
-- Checks number and PIN for the calling anonymous session. Answers:
--   wrong, paused, locked   the same whether or not the number belongs to anyone
--   choose                  the PIN fits more than one room (same number, several tenancies); call again with one
--   new_pin                 right, but this is the landlord's first PIN; call again with an own PIN
--   weak, same, format      the own PIN is not acceptable
--   ok                      this phone is in
-- The answer is a value and not an error, because an error would also undo the count of wrong tries.
create or replace function public.tenant_sign_in(p_phone text, p_pin text, p_tenant_id uuid default null, p_new_pin text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := public.phone_key(p_phone);
  n public.tenant_pins%rowtype;
  u public.tenant_pin_unknown%rowtype;
  v_known boolean := false;
  v_free boolean := false;   -- some record still accepts tries
  v_paused boolean := false; -- some record accepts tries again later
  v_match uuid[] := '{}';
  v_tenant uuid;
begin
  if not exists (select 1 from auth.users x where x.id = auth.uid() and x.is_anonymous)
     or exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'Close the page and open it again' using errcode = '42501';
  end if;
  if v_key is null or coalesce(p_pin, '') !~ '^[0-9]{6}$' then
    return jsonb_build_object('status', 'format');
  end if;
  insert into public.tenant_pin_tries (user_id) values (auth.uid()) on conflict do nothing;
  if (select t.failed from public.tenant_pin_tries t where t.user_id = auth.uid() for update) >= 10 then
    return jsonb_build_object('status', 'paused');
  end if;

  -- The locks make tries wait for each other, so many at once still count one by one.
  for n in
    select x.* from public.tenant_pins x join public.tenants t on t.id = x.tenant_id
     where public.phone_key(t.phone) = v_key and (x.chosen_at is not null or x.expires_at > now())
       and public.tenant_pin_allowed(x.tenant_id)
     order by x.tenant_id for update of x
  loop
    v_known := true;
    if n.failed >= 15 then
      continue;
    elsif n.paused_until > now() then
      v_paused := true;
    elsif extensions.crypt(p_pin, n.pin_hash) = n.pin_hash then
      v_match := v_match || n.tenant_id;
    else
      v_free := true;
    end if;
  end loop;

  if v_match = '{}' then
    update public.tenant_pin_tries set failed = failed + 1 where user_id = auth.uid();
    if v_known then
      if v_free then
        v_free := false;
        for n in
          update public.tenant_pins x
             set failed = x.failed + 1, paused_until = case when (x.failed + 1) % 5 = 0 then now() + interval '15 minutes' end
            from public.tenants t
           where t.id = x.tenant_id and public.phone_key(t.phone) = v_key and (x.chosen_at is not null or x.expires_at > now())
             and public.tenant_pin_allowed(x.tenant_id) and x.failed < 15 and (x.paused_until is null or x.paused_until <= now())
          returning x.*
        loop
          if n.failed >= 15 then
            perform public.add_landlord_alert(n.tenant_id, 'sign_in', 'is locked out',
              'Wrong PIN 15 times. Give a new PIN on their page.', '/app/tenants/' || n.tenant_id);
          elsif n.paused_until is not null then
            v_paused := true;
            if n.failed = 5 then
              perform public.add_landlord_alert(n.tenant_id, 'sign_in', '''s PIN was typed wrong 5 times',
                'If it was not them, no harm done: nobody got in.', '/app/tenants/' || n.tenant_id);
            end if;
          else
            v_free := true;
          end if;
        end loop;
      end if;
    else
      -- Nobody's number: same work, same counting, same answers.
      perform extensions.crypt(p_pin, '$2a$10$abcdefghijklmnopqrstuuD2wuYTcT0Sv7ZcN2b1m4b9cVnGQm3yG');
      insert into public.tenant_pin_unknown (phone_hash) values (public.hash_invite_token(v_key)) on conflict do nothing;
      select * into u from public.tenant_pin_unknown x where x.phone_hash = public.hash_invite_token(v_key) for update;
      if u.failed < 15 and (u.paused_until is null or u.paused_until <= now()) then
        update public.tenant_pin_unknown x
           set failed = x.failed + 1, paused_until = case when (x.failed + 1) % 5 = 0 then now() + interval '15 minutes' end
         where x.phone_hash = u.phone_hash returning x.* into u;
        v_free := u.failed < 15 and u.paused_until is null;
      end if;
      v_paused := u.failed < 15 and u.paused_until > now();
    end if;
    return jsonb_build_object('status', case when v_free then 'wrong' when v_paused then 'paused' else 'locked' end);
  end if;

  if p_tenant_id = any (v_match) then
    v_tenant := p_tenant_id;
  elsif cardinality(v_match) = 1 then
    v_tenant := v_match[1];
  else
    return jsonb_build_object('status', 'choose', 'options', (
      select jsonb_agg(jsonb_build_object('tenant_id', t.id, 'landlord', p.full_name, 'name', t.full_name, 'place',
               (select pr.name || ' · ' || un.label from public.occupancies o join public.units un on un.id = o.unit_id
                  join public.properties pr on pr.id = un.property_id where o.tenant_id = t.id and o.status = 'active' limit 1)) order by p.full_name, t.full_name)
        from public.tenants t join public.profiles p on p.id = t.owner_id where t.id = any (v_match)));
  end if;

  select * into n from public.tenant_pins x where x.tenant_id = v_tenant;
  if n.chosen_at is null then
    if p_new_pin is null then
      return jsonb_build_object('status', 'new_pin', 'first_name', (select split_part(btrim(t.full_name), ' ', 1) from public.tenants t where t.id = v_tenant));
    elsif p_new_pin !~ '^[0-9]{6}$' then
      return jsonb_build_object('status', 'format');
    elsif p_new_pin = p_pin then
      return jsonb_build_object('status', 'same');
    elsif public.is_weak_pin(p_new_pin, p_phone) then
      return jsonb_build_object('status', 'weak');
    end if;
    update public.tenant_pins set pin_hash = extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)), chosen_at = now(), expires_at = null
     where tenant_id = v_tenant;
  end if;

  update public.tenant_pins set failed = 0, paused_until = null, last_used_at = now() where tenant_id = v_tenant;
  insert into public.profiles (id, role, full_name, access_status)
  select auth.uid(), 'tenant', t.full_name, 'approved' from public.tenants t where t.id = v_tenant;
  insert into public.tenant_phones (user_id, tenant_id) values (auth.uid(), v_tenant);
  perform public.add_landlord_alert(v_tenant, 'sign_in',
    case when n.chosen_at is null then 'signed in and chose their own PIN' else 'signed in on a phone' end, '', '/app/tenants/' || v_tenant);
  return jsonb_build_object('status', 'ok');
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Alerts on the landlord's phone (web push)
-- ---------------------------------------------------------------------------
-- Only the browsers' own push services are accepted, so the sender can't be pointed elsewhere.
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_landlord();
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/' then
    raise exception 'This browser''s alerts are not supported' using errcode = '22023';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (auth.uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
  -- At most 10 phones or computers each.
  delete from public.push_subscriptions s where s.user_id = auth.uid() and s.id not in (
    select x.id from public.push_subscriptions x where x.user_id = auth.uid()
     order by (x.endpoint = p_endpoint) desc, x.created_at desc limit 10);
end;
$$;

create or replace function public.remove_push_subscription(p_endpoint text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- Everyone who should hear about one landlord's alerts right now: the approved landlord and active managers.
create or replace function public.alert_recipients(p_owner_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.profiles p where p.id = p_owner_id and p.access_status = 'approved'
  union
  select m.user_id from public.managers m join public.profiles o on o.id = m.owner_id
   where m.owner_id = p_owner_id and m.status = 'active' and m.user_id is not null and o.access_status = 'approved';
$$;

-- For the phone-alerts Edge Function only (service role).
create or replace function public.push_setup(p_function_url text, p_anon_key text, p_public_key text, p_private_key text)
returns table (public_key text, private_key text)
language sql
security definer
set search_path = ''
as $$
  insert into public.push_config as c (function_url, anon_key, public_key, private_key)
  values (p_function_url, p_anon_key, p_public_key, p_private_key)
  on conflict (id) do update set function_url = excluded.function_url, anon_key = excluded.anon_key
  returning c.public_key, c.private_key;
$$;

-- Hands out each waiting alert once; anything older than an hour is no longer worth a buzz.
create or replace function public.claim_push_batch()
returns table (subscription_id uuid, endpoint text, p256dh text, auth text, alert_id uuid, title text, body text, link text)
language sql
security definer
set search_path = ''
as $$
  with claimed as (
    update public.landlord_alerts a set pushed_at = now()
     where a.id in (select x.id from public.landlord_alerts x
                     where x.pushed_at is null and x.created_at > now() - interval '1 hour'
                     order by x.created_at limit 50 for update skip locked)
    returning a.*)
  select s.id, s.endpoint, s.p256dh, s.auth, c.id, c.title, c.body, c.link
    from claimed c
    join public.push_subscriptions s on s.user_id in (select public.alert_recipients(c.owner_id))
   order by c.created_at;
$$;

create or replace function public.drop_push_subscription(p_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_subscriptions where id = p_id;
$$;

-- Wakes the sender. A problem here must never get in the way of what the tenant was doing.
create or replace function public.wake_phone_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.push_config%rowtype;
begin
  select * into c from public.push_config;
  if found and exists (select 1 from public.push_subscriptions s where s.user_id in (select public.alert_recipients(new.owner_id))) then
    execute 'select net.http_post(url := $1, headers := $2, body := $3)'
      using c.function_url, jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || c.anon_key), '{}'::jsonb;
  end if;
  return null;
exception when others then
  raise warning 'Phone alert not sent: %', sqlerrm;
  return null;
end;
$$;
create trigger wake_phone_alerts after insert on public.landlord_alerts
  for each row execute function public.wake_phone_alerts();

-- ---------------------------------------------------------------------------
-- 7. Deleting a tenant also removes their PIN, phones and alerts
-- ---------------------------------------------------------------------------
-- Every sign-in that acted as this tenant: their own login and each phone let in by a PIN.
create or replace function public.tenant_user_ids(p_tenant_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(x.id), '{}') from (
    select t.auth_user_id as id from public.tenants t where t.id = p_tenant_id and t.auth_user_id is not null
    union select s.user_id from public.tenant_phones s where s.tenant_id = p_tenant_id) x;
$$;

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
    'requests', (select count(*) from public.maintenance_tickets t
                  where t.tenant_id = p_tenant_id and t.created_by = any (public.tenant_user_ids(p_tenant_id)))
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
  v_users uuid[];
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

  v_users := public.tenant_user_ids(p_tenant_id);
  perform 1 from public.charges c where c.id in (select public.tenant_shared_bills(p_tenant_id)) for update;
  select coalesce(array_agg(s.id) filter (where public.shared_bill_has_others(s.id, p_tenant_id)), '{}'),
         coalesce(array_agg(s.id) filter (where not public.shared_bill_has_others(s.id, p_tenant_id)), '{}')
    into v_keep, v_drop
    from public.tenant_shared_bills(p_tenant_id) s(id);
  -- Requests the tenant raised go; requests the landlord raised about the room stay, without the tenant.
  select coalesce(array_agg(t.id), '{}') into v_tickets
    from public.maintenance_tickets t where t.tenant_id = p_tenant_id and t.created_by = any (v_users);

  -- Photos: everything in the tenant's own folders, in their requests, and what they added to others.
  insert into public.file_deletions (owner_id, bucket_id, name)
  select v_owner, o.bucket_id, o.name from storage.objects o
   where (o.bucket_id in ('payment-proofs', 'tenant-documents') and public.ticket_id_from_path(o.name) = p_tenant_id)
      or (o.bucket_id = 'ticket-photos' and public.ticket_id_from_path(o.name) = any (v_tickets))
      or (o.bucket_id = 'ticket-photos' and exists (
            select 1 from public.ticket_attachments a
             where a.storage_path = o.name and a.tenant_id = p_tenant_id and a.uploaded_by = any (v_users)))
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
  select array[p_tenant_id] || v_users || v_drop || v_tickets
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
   where ticket_id = any (v_tickets) or (tenant_id = p_tenant_id and uploaded_by = any (v_users));
  delete from public.ticket_events
   where ticket_id = any (v_tickets) or (tenant_id = p_tenant_id and actor_id = any (v_users));
  delete from public.maintenance_tickets where id = any (v_tickets);
  update public.ticket_attachments set tenant_id = null where tenant_id = p_tenant_id;
  update public.ticket_events set tenant_id = null where tenant_id = p_tenant_id;
  update public.maintenance_tickets set tenant_id = null, occupancy_id = null where tenant_id = p_tenant_id;

  delete from public.occupancies where tenant_id = p_tenant_id;
  delete from public.tenants where id = p_tenant_id;
  delete from auth.users u
   where u.id = any (v_users) and exists (select 1 from public.profiles p where p.id = u.id and p.role = 'tenant');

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
-- 8. Housekeeping, every night
-- ---------------------------------------------------------------------------
-- Visitors who never got past the PIN leave an empty anonymous user behind.
create or replace function public.tidy_pin_leftovers()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from auth.users u where u.is_anonymous and u.created_at < now() - interval '1 day'
     and not exists (select 1 from public.profiles p where p.id = u.id);
  delete from public.tenant_pin_unknown where created_at < now() - interval '30 days';
  delete from public.tenant_pin_issues where created_at < now() - interval '2 days';
  delete from public.landlord_alerts where created_at < now() - interval '1 year';
$$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron';
    perform cron.schedule('rentmate-tidy-pins', '15 20 * * *', 'select public.tidy_pin_leftovers()');
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    execute 'create extension if not exists pg_net';
  else
    raise notice 'pg_net is not available here; phone alerts will not be sent';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 9. Function permissions
-- ---------------------------------------------------------------------------
revoke execute on function
  public.tenant_pin_allowed(uuid), public.my_pin_tenant_id(), public.my_document_status(),
  public.rupees(numeric), public.add_landlord_alert(uuid, text, text, text, text), public.alert_on_payment_proof(), public.alert_on_document(),
  public.alert_on_ticket_event(), public.alert_on_contact_change(), public.note_receipt_download(uuid),
  public.count_unseen_alerts(), public.mark_alerts_seen(), public.owned_pin_tenant(uuid),
  public.phone_key(text), public.is_weak_pin(text, text), public.issue_tenant_pin(uuid), public.cancel_tenant_pin(uuid),
  public.tenant_pin_status(uuid), public.tenants_with_pin(), public.tenant_sign_in(text, text, uuid, text),
  public.save_push_subscription(text, text, text), public.remove_push_subscription(text), public.alert_recipients(uuid),
  public.push_setup(text, text, text, text), public.claim_push_batch(), public.drop_push_subscription(uuid),
  public.wake_phone_alerts(), public.tenant_user_ids(uuid), public.tidy_pin_leftovers()
  from public, anon, authenticated;
grant execute on function
  public.my_pin_tenant_id(), public.my_document_status(), public.note_receipt_download(uuid),
  public.count_unseen_alerts(), public.mark_alerts_seen(), public.phone_key(text),
  public.issue_tenant_pin(uuid), public.cancel_tenant_pin(uuid), public.tenant_pin_status(uuid), public.tenants_with_pin(),
  public.tenant_sign_in(text, text, uuid, text),
  public.save_push_subscription(text, text, text), public.remove_push_subscription(text)
  to authenticated;
grant execute on function public.push_setup(text, text, text, text), public.claim_push_batch(),
  public.drop_push_subscription(uuid) to service_role;
