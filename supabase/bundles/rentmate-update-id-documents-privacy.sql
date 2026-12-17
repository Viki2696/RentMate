-- =====================================================================
-- RentMate database update (17 Dec 2026), in one go:
--   * tenants add Student/Employee ID and Aadhaar details with photos
--     (private storage; only the last 4 Aadhaar digits are saved)
--   * landlords verify those documents or ask for a new upload
--   * tenants can no longer read the landlord's private notes
--
-- HOW TO USE: Supabase dashboard -> SQL Editor -> New query -> paste ALL of
-- this file -> Run. Run it ONCE. Everything runs as one transaction: if
-- anything fails, nothing changes. It never deletes your existing records.
-- =====================================================================
begin;

do $$
begin
  if to_regclass('public.payment_proofs') is null then
    raise exception 'Run the earlier update (rentmate-update-approvals-and-auto-rent.sql) first.';
  end if;
  if to_regclass('public.tenant_documents') is not null then
    raise exception 'This update has already been applied. Nothing was changed - you are all set.';
  end if;
end $$;

-- RentMate update (2026-12-17), requested by the owner:
--   1. Tenants add their Student/Employee ID card and Aadhaar details with photo proof to their
--      profile. Photos live in a private bucket; only that tenant and their landlord can see them.
--      For Aadhaar only the LAST 4 DIGITS are stored, and tenants upload a masked Aadhaar photo
--      (UIDAI guidance; owner decision 2026-12-17).
--   2. Tenants see only their own room and billing details. Row-level security already limits
--      them to their own rows; this update also hides the landlord's private notes (on
--      properties, units, tenants and tenancies) from tenants. Landlords read notes through
--      landlord_notes().

-- ---------------------------------------------------------------------------
-- 1. Tenant documents
-- ---------------------------------------------------------------------------
create table public.tenant_documents (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles (id),
  tenant_id      uuid not null references public.tenants (id),
  doc_type       text not null check (doc_type in ('aadhaar', 'student_id', 'employee_id')),
  id_number      text not null check (char_length(btrim(id_number)) between 1 and 40),
  name_on_card   text not null check (char_length(btrim(name_on_card)) between 1 and 120),
  organisation   text not null default '' check (char_length(organisation) <= 160),
  valid_until    date,
  front_path     text not null unique,
  back_path      text unique,
  status         text not null default 'pending' check (status in ('pending', 'verified', 'rejected', 'replaced')),
  review_note    text not null default '' check (char_length(review_note) <= 500),
  submitted_by   uuid not null,
  reviewed_by    uuid,
  reviewed_at    timestamptz,
  created_at     timestamptz not null default now(),
  -- Only the last 4 digits of an Aadhaar number are ever stored.
  constraint tenant_documents_aadhaar_last4 check (doc_type <> 'aadhaar' or id_number ~ '^[0-9]{4}$'),
  constraint tenant_documents_rejected_has_reason check (status <> 'rejected' or char_length(btrim(review_note)) >= 3)
);
create index tenant_documents_tenant_idx on public.tenant_documents (tenant_id, doc_type, created_at desc);
create index tenant_documents_owner_idx on public.tenant_documents (owner_id, status);
-- One current (not replaced) document per type per tenant.
create unique index tenant_documents_one_current on public.tenant_documents (tenant_id, doc_type) where status <> 'replaced';

create trigger audit_tenant_documents after insert or update on public.tenant_documents
  for each row execute function public.audit_row_change();

-- Checks one uploaded photo: in the tenant's own folder, uploaded by them, an image under 5 MB.
create or replace function public.check_tenant_document_photo(p_tenant_id uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_obj record;
  v_type text;
  v_size bigint;
begin
  if public.ticket_id_from_path(p_path) is distinct from p_tenant_id then
    raise exception 'Photo is not in your folder' using errcode = '22023';
  end if;
  select o.metadata into v_obj from storage.objects o
   where o.bucket_id = 'tenant-documents' and o.name = p_path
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
end;
$$;

-- Tenant adds (or replaces) one document. The earlier one of the same type is kept as 'replaced'.
create or replace function public.submit_tenant_document(
  p_doc_type text, p_id_number text, p_name_on_card text, p_organisation text,
  p_valid_until date, p_front_path text, p_back_path text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := public.my_tenant_id();
  v_owner uuid;
  v_number text := btrim(coalesce(p_id_number, ''));
  v_id uuid;
begin
  if v_tenant is null then
    raise exception 'Only tenants can add ID documents' using errcode = '42501';
  end if;
  if p_doc_type not in ('aadhaar', 'student_id', 'employee_id') then
    raise exception 'Choose Aadhaar, student ID or employee ID' using errcode = '22023';
  end if;
  if p_doc_type = 'aadhaar' then
    v_number := regexp_replace(v_number, '\s', '', 'g');
    if v_number !~ '^[0-9]{4}$' then
      raise exception 'Only the last 4 digits of the Aadhaar number are saved' using errcode = '22023';
    end if;
  elsif char_length(v_number) not between 1 and 40 then
    raise exception 'Enter the ID number shown on the card' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_name_on_card, ''))) not between 1 and 120 then
    raise exception 'Enter the name as shown on the card' using errcode = '22023';
  end if;
  if p_doc_type <> 'aadhaar' and char_length(btrim(coalesce(p_organisation, ''))) < 2 then
    raise exception 'Enter the college or company name' using errcode = '22023';
  end if;
  perform public.check_tenant_document_photo(v_tenant, p_front_path);
  if p_back_path is not null then
    perform public.check_tenant_document_photo(v_tenant, p_back_path);
  end if;

  select t.owner_id into v_owner from public.tenants t where t.id = v_tenant;
  update public.tenant_documents set status = 'replaced'
   where tenant_id = v_tenant and doc_type = p_doc_type and status <> 'replaced';
  insert into public.tenant_documents (owner_id, tenant_id, doc_type, id_number, name_on_card, organisation,
                                       valid_until, front_path, back_path, submitted_by)
  values (v_owner, v_tenant, p_doc_type, v_number, btrim(p_name_on_card),
          case when p_doc_type = 'aadhaar' then '' else btrim(coalesce(p_organisation, '')) end,
          p_valid_until, p_front_path, p_back_path, auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;

-- Landlord marks a tenant's document as checked, or asks for a new one with a reason.
create or replace function public.review_tenant_document(p_document_id uuid, p_status text, p_note text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid := public.require_landlord();
begin
  if p_status not in ('verified', 'rejected') then
    raise exception 'Choose verify or reject' using errcode = '22023';
  end if;
  if p_status = 'rejected' and char_length(btrim(coalesce(p_note, ''))) < 3 then
    raise exception 'Tell the tenant what to fix (at least 3 characters)' using errcode = '22023';
  end if;
  update public.tenant_documents
     set status = p_status, review_note = left(btrim(coalesce(p_note, '')), 500), reviewed_by = v_owner, reviewed_at = now()
   where id = p_document_id and owner_id = v_owner and status in ('pending', 'verified', 'rejected');
  if not found then
    raise exception 'Document not found' using errcode = 'P0002';
  end if;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tenant-documents', 'tenant-documents', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "tenant documents: tenant uploads to own folder" on storage.objects;
drop policy if exists "tenant documents: tenant and landlord view" on storage.objects;
create policy "tenant documents: tenant uploads to own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'tenant-documents' and public.ticket_id_from_path(name) = public.my_tenant_id());
create policy "tenant documents: tenant and landlord view" on storage.objects for select to authenticated
  using (bucket_id = 'tenant-documents' and public.can_view_proof_folder(public.ticket_id_from_path(name)));
-- No update or delete policies: a new photo is a new upload.

alter table public.tenant_documents enable row level security;
create policy tenant_documents_select on public.tenant_documents for select to authenticated
  using ((owner_id = auth.uid() and public.is_landlord()) or tenant_id = public.my_tenant_id());
revoke all on public.tenant_documents from anon, authenticated;
grant select on public.tenant_documents to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Landlord's private notes are no longer readable by tenants
-- ---------------------------------------------------------------------------
revoke select on public.properties, public.units, public.tenants, public.occupancies from authenticated;
grant select (id, owner_id, name, address, timezone, currency, status, created_at, updated_at)
  on public.properties to authenticated;
grant select (id, owner_id, property_id, label, floor, unit_type, max_occupants, default_rent, status, created_at, updated_at)
  on public.units to authenticated;
grant select (id, owner_id, auth_user_id, full_name, phone, email, emergency_contact_name, emergency_contact_phone,
              status, created_at, updated_at, login_status, login_reviewed_at)
  on public.tenants to authenticated;
grant select (id, owner_id, unit_id, tenant_id, move_in_date, expected_move_out_date, move_out_date, status,
              agreed_rent, rent_due_day, deposit_agreed, agreement_reference, created_at, updated_at)
  on public.occupancies to authenticated;

-- The tenancy checks read only the columns they need (same rules as before).
create or replace function public.occupancies_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_unit record;
  v_tenant record;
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

  select u.owner_id, u.status, u.max_occupants into v_unit from public.units u where u.id = new.unit_id for update;
  if not found then
    raise exception 'Unit not found' using errcode = 'P0002';
  end if;

  select t.owner_id, t.status into v_tenant from public.tenants t where t.id = new.tenant_id;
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

-- Landlord only: the notes of their own records.
create or replace function public.landlord_notes(p_kind text, p_ids uuid[])
returns table (id uuid, notes text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_landlord() then
    return;
  end if;
  if p_kind = 'properties' then
    return query select x.id, x.notes from public.properties x where x.id = any (p_ids) and x.owner_id = auth.uid();
  elsif p_kind = 'units' then
    return query select x.id, x.notes from public.units x where x.id = any (p_ids) and x.owner_id = auth.uid();
  elsif p_kind = 'tenants' then
    return query select x.id, x.notes from public.tenants x where x.id = any (p_ids) and x.owner_id = auth.uid();
  elsif p_kind = 'occupancies' then
    return query select x.id, x.notes from public.occupancies x where x.id = any (p_ids) and x.owner_id = auth.uid();
  else
    raise exception 'Unknown kind' using errcode = '22023';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Function permissions
-- ---------------------------------------------------------------------------
revoke execute on function public.check_tenant_document_photo(uuid, text),
  public.submit_tenant_document(text, text, text, text, date, text, text),
  public.review_tenant_document(uuid, text, text), public.landlord_notes(text, uuid[])
  from public, anon, authenticated;
grant execute on function public.submit_tenant_document(text, text, text, text, date, text, text) to authenticated;
grant execute on function public.review_tenant_document(uuid, text, text) to authenticated;
grant execute on function public.landlord_notes(text, uuid[]) to authenticated;

commit;
