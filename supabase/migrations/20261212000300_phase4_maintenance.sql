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
