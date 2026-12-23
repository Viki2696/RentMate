-- Tests for the 2026-12-23 update: the landlord can also add a tenant's ID proofs. Runs after 07.
-- Landlord A (1111…) owns Bala (4444…) and Divya (6666…). Landlord B is 2222….
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s8 as
  select (select id from public.tenants where full_name = 'Bala Tenant') as bala,
         (select id from public.tenants where full_name = 'Divya Tenant') as divya;
grant select on s8 to authenticated;
create temp table d8 (name text primary key, id uuid);
grant select, insert on d8 to authenticated;

-- ------------------------------------------------------------ landlord B (not theirs)
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.fails($$insert into storage.objects (bucket_id, name, owner_id) select 'tenant-documents', divya || '/b.jpg', auth.uid()::text from s8$$,
  'Another landlord cannot upload into the tenant''s folder', 'row-level security');
select test.fails($$select public.landlord_submit_tenant_document((select divya from s8), 'aadhaar', '1111', 'Divya', '', null, 'x/y.jpg')$$,
  'Another landlord cannot add documents for the tenant', 'not found');

-- ------------------------------------------------------------ tenant cannot use the landlord way
reset role;
select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
set role authenticated;
select test.fails($$select public.landlord_submit_tenant_document((select divya from s8), 'aadhaar', '1111', 'Divya', '', null, 'x/y.jpg')$$,
  'A tenant cannot use the landlord upload', 'only landlords');
select test.fails($$select public.save_tenant_document_internal((select divya from s8), true, 'aadhaar', '1111', 'Divya', '', null, 'x/y.jpg', null)$$,
  'Nobody can call the internal save directly', 'permission denied');

-- ------------------------------------------------------------ landlord A adds documents
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', divya || '/l-aadhaar.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 250000}' from s8;
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', divya || '/l-emp.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 250000}' from s8;
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', bala || '/l-college.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 250000}' from s8;
select test.fails($$select public.landlord_submit_tenant_document((select divya from s8), 'aadhaar', '1234 5678 9012', 'Divya R', '', null, (select divya || '/l-aadhaar.jpg' from s8))$$,
  'Landlord upload also never saves the full Aadhaar number', 'last 4 digits');
insert into d8 select 'divya_aadhaar', public.landlord_submit_tenant_document((select divya from s8), 'aadhaar', '7788', 'Divya R', '', null,
  (select divya || '/l-aadhaar.jpg' from s8));
select test.ok((select status = 'verified' and added_by_landlord and reviewed_by = auth.uid() and id_number = '7788'
                  and owner_id = auth.uid() and tenant_id = (select divya from s8)
                  from public.tenant_documents where id = (select id from d8 where name = 'divya_aadhaar')),
  'Landlord adds a tenant''s Aadhaar; it counts as checked');
insert into d8 select 'divya_emp', public.landlord_submit_tenant_document((select divya from s8), 'employee_id', 'EMP-9', 'Divya R', 'Acme Pvt Ltd', date '2027-12-31',
  (select divya || '/l-emp.jpg' from s8));
select test.fails($$select public.landlord_submit_tenant_document((select divya from s8), 'employee_id', 'EMP-9', 'Divya R', 'Acme', null, (select bala || '/l-college.jpg' from s8))$$,
  'A photo must be in that tenant''s folder', 'not in your folder');
-- Replaces Bala's own pending student ID.
insert into d8 select 'bala_student', public.landlord_submit_tenant_document((select bala from s8), 'student_id', 'STU-42', 'Bala Iyer', 'Anna University', null,
  (select bala || '/l-college.jpg' from s8));
select test.ok((select count(*) = 1 from public.tenant_documents where tenant_id = (select bala from s8) and doc_type = 'student_id' and status <> 'replaced')
           and (select status = 'verified' from public.tenant_documents where id = (select id from d8 where name = 'bala_student')),
  'Landlord upload replaces the tenant''s earlier one');

-- ------------------------------------------------------------ tenant sees it and can still replace it
reset role;
select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
set role authenticated;
select test.ok((select count(*) = 2 and bool_and(added_by_landlord) from public.tenant_documents), 'Tenant sees the documents their landlord added');
select test.ok((select count(*) = 2 from storage.objects where bucket_id = 'tenant-documents'), 'Tenant can open those photos');
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', divya || '/t-aadhaar.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 250000}' from s8;
insert into d8 select 'divya_aadhaar2', public.submit_tenant_document('aadhaar', '7788', 'Divya R', '', null, (select divya || '/t-aadhaar.jpg' from s8));
select test.ok((select status = 'pending' and not added_by_landlord from public.tenant_documents where id = (select id from d8 where name = 'divya_aadhaar2'))
           and (select status = 'replaced' from public.tenant_documents where id = (select id from d8 where name = 'divya_aadhaar')),
  'Tenant can upload a newer one, which waits for the landlord');

reset role;
set role anon;
select test.fails($$select public.landlord_submit_tenant_document(gen_random_uuid(), 'aadhaar', '1234', 'X', '', null, 'x/y.jpg')$$,
  'Anonymous users cannot add documents for tenants', 'permission denied');
reset role;
\echo 'All landlord document upload tests passed.'
