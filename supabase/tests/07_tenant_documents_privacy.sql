-- Tests for the 2026-12-17 update: tenant ID documents with private photos, and tenants seeing
-- only their own room and billing details (landlord notes hidden). Runs after 06.
-- Bala (4444…) lived in shared Room 1 with Asha (3333…) and now lives in Room 2.
-- Divya (6666…) is another approved tenant of landlord A.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s7 as
  select (select id from public.tenants where full_name = 'Bala Tenant') as bala,
         (select id from public.tenants where full_name = 'Asha Tenant') as asha,
         (select id from public.tenants where full_name = 'Divya Tenant') as divya;
grant select on s7 to authenticated;
create temp table d7 (name text primary key, id uuid);
grant select, insert on d7 to authenticated;

-- Landlord writes private notes.
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
update public.tenants set notes = 'Private: pays late sometimes' where full_name = 'Bala Tenant';
update public.units set notes = 'Private: lock needs changing' where label = 'Room 2';
update public.properties set notes = 'Private: owner keys in safe' where name = 'House 1';
select test.ok((select notes = 'Private: pays late sometimes' from public.landlord_notes('tenants', array[(select bala from s7)])),
  'Landlord reads their own notes');
select test.fails($$select notes from public.tenants$$, 'Notes are not read straight from the table', 'permission denied');
select test.ok((select count(*) >= 3 from public.tenants), 'Landlord still lists all their tenants');

-- ------------------------------------------------------- tenant sees only their own things
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select count(*) = 1 and bool_and(id = (select bala from s7)) from public.tenants), 'Tenant sees only their own tenant record');
select test.ok((select count(*) = 0 from public.tenants where id = (select asha from s7)), 'Tenant cannot see a former room-mate');
select test.ok((select bool_and(tenant_id = (select bala from s7)) from public.occupancies), 'Tenant sees only their own tenancies');
select test.ok((select count(*) = 0 from public.occupancies o where o.tenant_id <> (select bala from s7)),
  'Tenant cannot see who else lives or lived in a shared room');
select test.ok((select bool_and(u.id in (select o.unit_id from public.occupancies o)) from public.units u),
  'Tenant sees only rooms they live or lived in');
select test.ok((select count(*) = 0 from public.units where label = 'Room 3'), 'Tenant cannot see other rooms in the house');
select test.ok((select count(*) filter (where c.tenant_id <> (select bala from s7)) = 0 and count(*) > 0 from public.charges c), 'Tenant sees only their own bills');
select test.ok((select count(*) filter (where p.payer_tenant_id <> (select bala from s7)) = 0 from public.payments p), 'Tenant sees only their own payments');
select test.ok((select count(*) filter (where m.tenant_id <> (select bala from s7)) = 0 from public.meters m), 'Tenant sees only their own meters');
select test.fails($$select notes from public.tenants$$, 'Tenant cannot read the landlord''s notes about them', 'permission denied');
select test.fails($$select notes from public.units$$, 'Tenant cannot read the landlord''s notes on the room', 'permission denied');
select test.fails($$select notes from public.properties$$, 'Tenant cannot read the landlord''s notes on the house', 'permission denied');
select test.fails($$select notes from public.occupancies$$, 'Tenant cannot read the landlord''s tenancy notes', 'permission denied');
select test.ok((select count(*) = 0 from public.landlord_notes('tenants', array[(select bala from s7)])), 'Tenant gets nothing from the notes function');
select test.ok((select label = 'Room 2' from public.units u join public.occupancies o on o.unit_id = u.id where o.status = 'active'),
  'Tenant still sees their current room');

-- ------------------------------------------------------------------- ID documents
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', bala || '/aadhaar-front.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 300000}' from s7;
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', bala || '/aadhaar-back.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 300000}' from s7;
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', bala || '/college.png', auth.uid()::text, '{"mimetype": "image/png", "size": 200000}' from s7;
select test.fails($$insert into storage.objects (bucket_id, name, owner_id) select 'tenant-documents', divya || '/x.jpg', auth.uid()::text from s7$$,
  'Tenant cannot upload into another tenant''s folder', 'row-level security');
select test.fails($$select public.submit_tenant_document('aadhaar', '1234 5678 9012', 'Bala Iyer', '', null, (select bala || '/aadhaar-front.jpg' from s7))$$,
  'The full Aadhaar number is never saved', 'last 4 digits');
insert into d7 select 'aadhaar1', public.submit_tenant_document('aadhaar', '9012', 'Bala Iyer', 'ignored', null,
  (select bala || '/aadhaar-front.jpg' from s7), (select bala || '/aadhaar-back.jpg' from s7));
select test.ok((select doc_type = 'aadhaar' and id_number = '9012' and organisation = '' and status = 'pending' and owner_id = '11111111-1111-1111-1111-111111111111'
                  from public.tenant_documents where id = (select id from d7 where name = 'aadhaar1')),
  'Tenant adds Aadhaar: last 4 digits and photos, waiting for the landlord');
select test.fails($$select public.submit_tenant_document('student_id', 'STU-42', 'Bala Iyer', '', null, (select bala || '/college.png' from s7))$$,
  'Student ID needs the college name', 'college or company');
insert into d7 select 'student', public.submit_tenant_document('student_id', 'STU-42', 'Bala Iyer', 'Anna University', date '2027-06-30',
  (select bala || '/college.png' from s7));
select test.fails($$select public.submit_tenant_document('employee_id', 'E1', 'Bala', 'Acme', null, (select bala || '/missing.jpg' from s7))$$,
  'A photo must really be uploaded', 'not found');
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', bala || '/doc.pdf', auth.uid()::text, '{"mimetype": "application/pdf", "size": 2000}' from s7;
select test.fails($$select public.submit_tenant_document('employee_id', 'E1', 'Bala', 'Acme', null, (select bala || '/doc.pdf' from s7))$$,
  'Only photos are accepted', 'JPG, PNG or WebP');
select test.fails($$update public.tenant_documents set status = 'verified'$$, 'Tenant cannot verify their own document', 'permission denied');
select test.ok((select count(*) = 2 from public.tenant_documents), 'Tenant sees their own documents');

reset role;
select set_config('request.jwt.claim.sub', '66666666-6666-6666-6666-666666666666', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.tenant_documents), 'Another tenant cannot see the documents');
select test.ok((select count(*) = 0 from storage.objects where bucket_id = 'tenant-documents'), 'Another tenant cannot open the photos');
select test.fails($$select public.review_tenant_document((select id from d7 where name = 'aadhaar1'), 'verified')$$, 'Tenants cannot review documents', 'only landlords');

reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.tenant_documents), 'Another landlord cannot see the documents');
select test.ok((select count(*) = 0 from storage.objects where bucket_id = 'tenant-documents'), 'Another landlord cannot open the photos');
select test.fails($$select public.review_tenant_document((select id from d7 where name = 'aadhaar1'), 'verified')$$, 'Another landlord cannot verify them', 'not found');

reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.ok((select count(*) = 2 from public.tenant_documents where status = 'pending'), 'Landlord sees the documents to check');
select test.ok((select count(*) >= 3 from storage.objects where bucket_id = 'tenant-documents'), 'Landlord can open the photos');
select public.review_tenant_document((select id from d7 where name = 'aadhaar1'), 'verified');
select test.fails($$select public.review_tenant_document((select id from d7 where name = 'student'), 'rejected', 'no')$$, 'Rejecting needs a reason', 'what to fix');
select public.review_tenant_document((select id from d7 where name = 'student'), 'rejected', 'Photo is blurry, please upload again');
select test.ok((select status = 'verified' and reviewed_at is not null from public.tenant_documents where id = (select id from d7 where name = 'aadhaar1')),
  'Landlord verifies the Aadhaar');

-- Tenant re-uploads: the old one is kept as replaced, the new one waits for checking.
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select review_note like 'Photo is blurry%' from public.tenant_documents where id = (select id from d7 where name = 'student')),
  'Tenant sees what to fix');
insert into storage.objects (bucket_id, name, owner_id, metadata) select 'tenant-documents', bala || '/college2.png', auth.uid()::text, '{"mimetype": "image/png", "size": 250000}' from s7;
insert into d7 select 'student2', public.submit_tenant_document('student_id', 'STU-42', 'Bala Iyer', 'Anna University', date '2027-06-30',
  (select bala || '/college2.png' from s7));
select test.ok((select status = 'replaced' from public.tenant_documents where id = (select id from d7 where name = 'student'))
           and (select status = 'pending' from public.tenant_documents where id = (select id from d7 where name = 'student2')),
  'A new upload replaces the old one, which is kept for the record');
select test.ok((select count(*) = 1 from public.tenant_documents where doc_type = 'student_id' and status <> 'replaced'),
  'Only one current student ID');

reset role;
select test.ok((select count(*) >= 4 from audit_logs where entity_type = 'tenant_documents'), 'Document changes are in the audit log');
set role anon;
select test.fails($$select * from public.tenant_documents$$, 'Anonymous users cannot read documents', 'permission denied');
select test.fails($$select public.submit_tenant_document('aadhaar', '1234', 'X', '', null, 'x/y.jpg')$$, 'Anonymous users cannot add documents', 'permission denied');
reset role;
\echo 'All tenant document and privacy tests passed.'
