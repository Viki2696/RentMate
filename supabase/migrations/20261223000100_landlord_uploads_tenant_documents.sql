-- RentMate update (2026-12-23), requested by the owner:
--   Both the tenant and their landlord can add the tenant's ID proofs (Aadhaar and student or
--   employee ID, with photos). A landlord adds them from the tenant's page; documents a landlord
--   adds count as checked ('verified'). Either side can later upload a newer one, which replaces it.
--   Same rules as before: only the last 4 Aadhaar digits are stored, photos stay private to the
--   tenant and their landlord.

-- Who added each document (tenant or landlord), for the record and the screens.
alter table public.tenant_documents
  add column if not exists added_by_landlord boolean not null default false;

-- True when the signed-in user is the approved landlord who owns this tenant.
create or replace function public.landlord_owns_tenant(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_tenant_id is not null and public.is_landlord()
     and exists (select 1 from public.tenants t where t.id = p_tenant_id and t.owner_id = auth.uid());
$$;

-- Shared checks and insert for both ways of adding a document. Not callable directly.
create or replace function public.save_tenant_document_internal(
  p_tenant_id uuid, p_by_landlord boolean, p_doc_type text, p_id_number text, p_name_on_card text,
  p_organisation text, p_valid_until date, p_front_path text, p_back_path text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_number text := btrim(coalesce(p_id_number, ''));
  v_id uuid;
begin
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
  perform public.check_tenant_document_photo(p_tenant_id, p_front_path);
  if p_back_path is not null then
    perform public.check_tenant_document_photo(p_tenant_id, p_back_path);
  end if;

  select t.owner_id into v_owner from public.tenants t where t.id = p_tenant_id;
  update public.tenant_documents set status = 'replaced'
   where tenant_id = p_tenant_id and doc_type = p_doc_type and status <> 'replaced';
  insert into public.tenant_documents (owner_id, tenant_id, doc_type, id_number, name_on_card, organisation,
                                       valid_until, front_path, back_path, submitted_by, added_by_landlord,
                                       status, reviewed_by, reviewed_at)
  values (v_owner, p_tenant_id, p_doc_type, v_number, btrim(p_name_on_card),
          case when p_doc_type = 'aadhaar' then '' else btrim(coalesce(p_organisation, '')) end,
          p_valid_until, p_front_path, p_back_path, auth.uid(), p_by_landlord,
          case when p_by_landlord then 'verified' else 'pending' end,
          case when p_by_landlord then auth.uid() end,
          case when p_by_landlord then now() end)
  returning id into v_id;
  return v_id;
end;
$$;

-- Tenant adds (or replaces) one of their own documents. Same behaviour as before.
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
begin
  if v_tenant is null then
    raise exception 'Only tenants can add ID documents' using errcode = '42501';
  end if;
  return public.save_tenant_document_internal(v_tenant, false, p_doc_type, p_id_number, p_name_on_card,
                                              p_organisation, p_valid_until, p_front_path, p_back_path);
end;
$$;

-- Landlord adds (or replaces) a document for one of their own tenants. It counts as checked.
create or replace function public.landlord_submit_tenant_document(
  p_tenant_id uuid, p_doc_type text, p_id_number text, p_name_on_card text, p_organisation text,
  p_valid_until date, p_front_path text, p_back_path text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_landlord();
  if not public.landlord_owns_tenant(p_tenant_id) then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  return public.save_tenant_document_internal(p_tenant_id, true, p_doc_type, p_id_number, p_name_on_card,
                                              p_organisation, p_valid_until, p_front_path, p_back_path);
end;
$$;

-- Landlords may upload photos into their own tenants' folders (tenants keep their own rule).
drop policy if exists "tenant documents: landlord uploads for own tenant" on storage.objects;
create policy "tenant documents: landlord uploads for own tenant" on storage.objects for insert to authenticated
  with check (bucket_id = 'tenant-documents' and public.landlord_owns_tenant(public.ticket_id_from_path(name)));

revoke execute on function public.save_tenant_document_internal(uuid, boolean, text, text, text, text, date, text, text)
  from public, anon, authenticated;
revoke execute on function public.landlord_owns_tenant(uuid) from public, anon;
revoke execute on function public.landlord_submit_tenant_document(uuid, text, text, text, text, date, text, text)
  from public, anon;
grant execute on function public.landlord_owns_tenant(uuid) to authenticated;
grant execute on function public.landlord_submit_tenant_document(uuid, text, text, text, text, date, text, text)
  to authenticated;
