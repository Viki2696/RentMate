-- Tests for the 2027-01-02 update: tenants sign in with mobile number and PIN, and landlord alerts.
-- Landlord A (1111…), landlord B (2222…). Runs after 12.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s13 (k text primary key, v text);
grant select, insert, update on s13 to authenticated, anon;
create function pg_temp.g(p text) returns text language sql as $$ select v from s13 where k = p $$;
-- Phones: fresh anonymous sessions, as Supabase makes them.
insert into auth.users (id, email, is_anonymous)
  select ('aaaa0000-0000-0000-0000-00000000000' || n)::uuid, null, true from generate_series(1, 9) n;
-- One try as a given phone session; the short form keeps the checks below readable.
create function pg_temp.try(p_phone text, p_pin text, p_new text default null, p_tenant uuid default null) returns text language sql as $$ select public.tenant_sign_in(p_phone, p_pin, p_tenant, p_new) ->> 'status' $$;
create function pg_temp.device(n int) returns void language sql as $$ select test.become('aaaa0000-0000-0000-0000-00000000000' || n) $$;
select test.ok((select count(*) = 0 from public.profiles where id::text like 'aaaa0000%'), 'An anonymous session gets no account (and never a landlord account)');

select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
insert into public.properties (name) values ('Link House');
insert into public.units (property_id, label, max_occupants) select id, 'L1', 2 from public.properties where name = 'Link House';
insert into public.tenants (full_name, phone) values ('Lata Link', '9000000401'), ('Mani Link', '9000000402');
insert into s13 select 'lata', id::text from public.tenants where full_name = 'Lata Link';
insert into s13 select 'mani', id::text from public.tenants where full_name = 'Mani Link';
select test.ok(public.tenant_pin_status(pg_temp.g('lata')::uuid) @> '{"allowed": true, "phone_ok": true, "state": "none"}', 'A PIN can be given before a room is assigned');
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
  select (select id from public.units where label = 'L1'), id, date '2026-11-01', 7000, 5, 0 from public.tenants where full_name like '% Link';
insert into s13 select 'occ', id::text from public.occupancies where tenant_id = pg_temp.g('lata')::uuid;
insert into s13 select 'bill', public.add_charge(pg_temp.g('occ')::uuid, 'other', date '2026-12-01', 500, 'Extra guest', date '2026-12-05')::text;
insert into s13 select 'pay', public.record_payment(pg_temp.g('lata')::uuid, date '2026-12-03', 500, 'upi', 'L1', '')::text;
insert into s13 select 'manipay', public.record_payment(pg_temp.g('mani')::uuid, date '2026-12-03', 700, 'upi', 'M1', '')::text;
reset role; select pg_temp.device(9); set role authenticated;
select test.ok(pg_temp.try('9000000401', '258025') = 'wrong', 'Nobody gets in with just a tenant''s number: without a PIN from the landlord there is nothing to match');
select test.ok(pg_temp.try('9000000401', '258025', '739164') = 'wrong', 'and nobody can choose the first PIN themselves');
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
insert into s13 select 'pin0', public.issue_tenant_pin(pg_temp.g('lata')::uuid);
insert into s13 select 'pin1', public.issue_tenant_pin(pg_temp.g('lata')::uuid);
insert into s13 select 'mpin', public.issue_tenant_pin(pg_temp.g('mani')::uuid);
select test.ok(pg_temp.g('pin1') ~ '^[0-9]{6}$' and public.tenant_pin_status(pg_temp.g('lata')::uuid) ->> 'state' = 'sent', 'The landlord gets a 6-digit first PIN to pass on');

-- ------------------------------------------------------------ secrets
reset role;
select test.ok(array(select public.rupees(x) from unnest(array[5, 8500, 125000.5, 12345678]) x) = array['₹5', '₹8,500', '₹1,25,000.50', '₹1,23,45,678'], 'Amounts read the Indian way');
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.fails($$select * from public.tenant_pins$$, 'The landlord cannot read PIN hashes', 'permission denied');
select test.fails($$select private_key from public.push_config$$, 'Nobody can read the alert keys', 'permission denied');
select test.fails($$select * from public.claim_push_batch()$$, 'App users cannot take alerts meant for phones', 'permission denied');
reset role;
select test.ok((select bool_and(pin_hash like '$2a$10$%') from public.tenant_pins) and (select count(*) = 0 from public.audit_logs where entity_type = 'tenant_pins' and (before_data is not null or after_data is not null)), 'Only a bcrypt hash of the PIN is stored, and the history has no trace of it');
select test.ok(public.phone_key('+91 90000-00401') = '9000000401' and public.phone_key('09000000401') = '9000000401' and public.phone_key('12345') is null, 'The mobile number can be typed any usual way');

-- ------------------------------------------------------------ signing in
select test.become(''); set role anon;
select test.fails($$select public.tenant_sign_in('9000000401', '258025')$$, 'Signing in needs a phone session', 'permission denied');
reset role; select pg_temp.device(1); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and (select count(*) = 0 from public.charges) and (select count(*) = 0 from public.payments) and public.my_tenant_id() is null,
  'An anonymous session alone sees nothing');
select test.ok(pg_temp.try('9000000401', '2580') = 'format' and pg_temp.try('12', '258025') = 'format', 'A full number and 6 digits are needed');
select test.ok(pg_temp.try('9000000401', pg_temp.g('pin0')) = 'wrong', 'An older first PIN no longer works');
select test.ok(pg_temp.try('+91 90000 00401', pg_temp.g('pin1')) = 'new_pin', 'The first PIN only leads to choosing an own one');
select test.ok((select count(*) = 0 from public.tenants), 'and shows nothing yet');
select test.ok((select bool_and(pg_temp.try('9000000401', pg_temp.g('pin1'), x) = 'weak') from unnest(array['111111', '123456', '987654', '121212', '123123', '112233', '000401']) x), 'Easy PINs are refused, also the end of the own number');
select test.ok(pg_temp.try('9000000401', pg_temp.g('pin1'), pg_temp.g('pin1')) = 'same', 'The own PIN must differ from the first one');
select test.ok(pg_temp.try('9000000401', pg_temp.g('pin1'), '258025') = 'ok', 'The tenant chooses an own PIN and is in');

-- ------------------------------------------------------------ what a PIN session shows
select test.ok((select count(*) = 1 and bool_and(full_name = 'Lata Link') from public.tenants), 'PIN: only their own record');
select test.ok((select count(*) >= 1 and bool_and(id = pg_temp.g('pay')::uuid) from public.payments), 'PIN: only their own payments');
select test.ok((select count(*) >= 1 and bool_and(tenant_id = pg_temp.g('lata')::uuid) from public.charges), 'PIN: only their own bills');
select test.ok((select count(*) = 1 from public.occupancies) and (select count(*) = 1 from public.units), 'PIN: only their own room');
select test.ok((select count(*) = 1 from public.get_my_landlord_contacts()), 'PIN: landlord''s contact is shown');
select test.fails($$select notes from public.tenants$$, 'PIN: landlord''s notes stay hidden', 'permission denied');
select test.fails($$select public.issue_tenant_pin(pg_temp.g('lata')::uuid)$$, 'A tenant cannot make PINs', 'only landlords');
select test.ok((select count(*) = 0 from public.landlord_alerts), 'A tenant cannot read the landlord''s alerts');
select test.fails($$select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/x', repeat('a', 87), repeat('b', 22))$$, 'A tenant cannot sign up for the landlord''s phone alerts', 'only landlords');
select test.fails($$select public.tenant_sign_in('9000000402', pg_temp.g('mpin'))$$, 'One phone session cannot switch to another tenant', 'open it again');

-- ------------------------------------------------------------ what the tenant can do, and the alerts
insert into s13 select 'ticket', public.create_my_ticket('plumbing', 'Tap is leaking', '')::text;
select public.add_ticket_comment(pg_temp.g('ticket')::uuid, 'Still leaking');
insert into storage.objects (bucket_id, name, owner_id, metadata) values
  ('tenant-documents', pg_temp.g('lata') || '/a.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 1000}'),
  ('payment-proofs', pg_temp.g('lata') || '/p.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 1000}');
select test.fails($$insert into storage.objects (bucket_id, name, owner_id) values ('tenant-documents', pg_temp.g('mani') || '/a.jpg', auth.uid()::text)$$, 'PIN: no uploads into another tenant''s folder', 'row-level security');
select public.submit_tenant_document('aadhaar', '9012', 'Lata Link', '', null, pg_temp.g('lata') || '/a.jpg');
select test.ok((select count(*) = 0 from public.tenant_documents) and (select count(*) = 0 from storage.objects where bucket_id = 'tenant-documents'), 'PIN: ID details and photos cannot be read back');
select test.ok((select count(*) = 1 and bool_and(doc_type = 'aadhaar' and status = 'pending') from public.my_document_status()), 'PIN: shows only that the document is in');
select public.update_my_contact('9000000499', 'Amma', '9000000498');
select public.note_receipt_download(pg_temp.g('pay')::uuid);
select public.note_receipt_download(pg_temp.g('pay')::uuid);
select test.fails($$select public.note_receipt_download(pg_temp.g('manipay')::uuid)$$, 'PIN: no access to another tenant''s receipt', 'not found');
reset role;
insert into public.payment_proofs (owner_id, tenant_id, amount, paid_on, method, storage_path, file_type, file_size, submitted_by)
  values ('11111111-1111-1111-1111-111111111111', pg_temp.g('lata')::uuid, 7000, date '2027-01-01', 'upi', pg_temp.g('lata') || '/p.jpg', 'image/jpeg', 1000, 'aaaa0000-0000-0000-0000-000000000001');
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((select array_agg(title order by title) = array['Lata Link changed their contact details', 'Lata Link downloaded a receipt', 'Lata Link raised a request',
    'Lata Link replied on a request', 'Lata Link sent a payment screenshot', 'Lata Link signed in and chose their own PIN', 'Lata Link uploaded an ID document']
  from public.landlord_alerts where tenant_id = pg_temp.g('lata')::uuid), 'The landlord gets one alert for each thing the tenant did');
select test.ok((select body = '₹7,000 paid on 01 Jan 2027' from public.landlord_alerts where kind = 'payment_proof' and tenant_id = pg_temp.g('lata')::uuid), 'The payment alert says how much');
select public.add_ticket_comment(pg_temp.g('ticket')::uuid, 'Plumber comes tomorrow');
select public.record_payment(pg_temp.g('lata')::uuid, date '2026-12-04', 10, 'upi', 'L2', '');
update public.tenants set phone = '9000000401' where id = pg_temp.g('lata')::uuid;
select test.ok((select count(*) = 7 from public.landlord_alerts where tenant_id = pg_temp.g('lata')::uuid), 'What the landlord does makes no alert');
select test.ok(public.count_unseen_alerts() >= 7, 'New alerts are counted');
select public.mark_alerts_seen();
select test.ok(public.count_unseen_alerts() = 0, 'Opening the alerts page clears the count');
select test.fails($$update public.landlord_alerts set title = 'x'$$, 'Alerts cannot be changed', 'permission denied');
reset role; select test.become('22222222-2222-2222-2222-222222222222'); set role authenticated;
select test.ok((select count(*) = 0 from public.landlord_alerts where tenant_id = pg_temp.g('lata')::uuid) and public.tenant_pin_status(pg_temp.g('lata')::uuid) is null, 'Another landlord sees neither alerts nor PIN status');
select test.fails($$select public.issue_tenant_pin(pg_temp.g('lata')::uuid)$$, 'Another landlord cannot reset a PIN', 'not found');
select test.fails($$select public.cancel_tenant_pin(pg_temp.g('lata')::uuid)$$, 'Another landlord cannot stop access', 'not found');

-- ------------------------------------------------------------ second phone, strangers, lockout, reset
-- The tenant changed their number to ...499 and the landlord changed it back to ...401.
reset role; select pg_temp.device(2); set role authenticated;
select test.ok(pg_temp.try('9000000401', '258025') = 'ok', 'The own PIN works on a second phone');
reset role; select pg_temp.device(3); set role authenticated;
-- Tenant's number and a number nobody has, side by side.
select test.ok((select array_agg(pg_temp.try('9000000401', '73916' || n) order by n) = array['wrong', 'wrong', 'wrong', 'wrong', 'paused'] from generate_series(1, 5) n), 'Five wrong PINs: 15 minutes'' pause');
reset role; delete from public.tenant_pin_tries; select pg_temp.device(4); set role authenticated;
select test.ok((select array_agg(pg_temp.try('9111111111', '73916' || n) order by n) = array['wrong', 'wrong', 'wrong', 'wrong', 'paused'] from generate_series(1, 5) n), 'A number nobody has gets exactly the same answers');
select test.ok(pg_temp.try('9000000401', '258025') = 'paused', 'During the pause even the right PIN is refused, also on another phone');
reset role; select pg_temp.device(1); set role authenticated;
select test.ok((select count(*) = 1 from public.tenants), 'A phone that is already in stays in');
reset role; delete from public.tenant_pin_tries;
update public.tenant_pins set failed = 14, paused_until = now() - interval '1 second' where tenant_id = pg_temp.g('lata')::uuid;
update public.tenant_pin_unknown set failed = 14, paused_until = now() - interval '1 second';
select pg_temp.device(4); set role authenticated;
select test.ok(pg_temp.try('9000000401', '739160') = 'locked' and pg_temp.try('9111111111', '739160') = 'locked', 'Fifteen wrong PINs lock the number, known or not');
select test.ok(pg_temp.try('9000000401', '258025') = 'locked', 'Once locked, even the right PIN is refused');
reset role; update public.tenant_pin_tries set failed = 10 where user_id = 'aaaa0000-0000-0000-0000-000000000004'; set role authenticated;
select test.ok(pg_temp.try('9000000402', pg_temp.g('mpin')) = 'paused', 'One phone cannot go on trying number after number');
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((select count(*) = 1 from public.landlord_alerts where title = 'Lata Link is locked out') and (select count(*) = 1 from public.landlord_alerts where title = 'Lata Link''s PIN was typed wrong 5 times'), 'The landlord is told about wrong PINs and the lock');
select test.ok(public.tenant_pin_status(pg_temp.g('lata')::uuid) @> '{"state": "locked", "phones": 2}', 'The tenant''s page shows the lock and two phones');
insert into s13 select 'pin2', public.issue_tenant_pin(pg_temp.g('lata')::uuid);
reset role; select pg_temp.device(1); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and public.my_tenant_id() is null, 'After a PIN reset, phones that were let in are out');
reset role; select pg_temp.device(5); set role authenticated;
select test.ok(pg_temp.try('9000000401', '258025') = 'wrong', 'After a PIN reset, the old own PIN is dead');
select test.ok(pg_temp.try('9000000401', pg_temp.g('pin2'), '739164') = 'ok', 'The new first PIN lets the tenant choose again');

-- ------------------------------------------------------------ the same number under two landlords
reset role; select test.become('22222222-2222-2222-2222-222222222222'); set role authenticated;
insert into public.tenants (full_name, phone) values ('Lata L', '+91 90000 00401');
insert into s13 select 'lata2', id::text from public.tenants where full_name = 'Lata L';
insert into s13 select 'pinb', public.issue_tenant_pin(pg_temp.g('lata2')::uuid);
reset role; select pg_temp.device(6); set role authenticated;
select test.ok(pg_temp.try('9000000401', pg_temp.g('pinb'), '739164') = 'ok', 'Same number, other landlord: their own first PIN');
select test.ok((select array_agg(full_name) = array['Lata L'] from public.tenants), 'and it opens only that tenancy');
reset role; select pg_temp.device(7); set role authenticated;
select test.ok(public.tenant_sign_in('9000000401', '739164') ->> 'status' = 'choose' and jsonb_array_length(public.tenant_sign_in('9000000401', '739164') -> 'options') = 2, 'Same number and same own PIN: they choose which one to open');
select test.ok(pg_temp.try('9000000401', '739164', null, pg_temp.g('mani')::uuid) = 'choose', 'but only among the ones their PIN fits');
select test.ok(pg_temp.try('9000000401', '739164', null, pg_temp.g('lata')::uuid) = 'ok', 'Choosing one opens it');
select test.ok((select array_agg(full_name) = array['Lata Link'] from public.tenants), 'and only it');
reset role; update public.tenant_pins set failed = 4 where tenant_id = pg_temp.g('lata')::uuid;
update public.tenant_pins set pin_hash = extensions.crypt('604817', extensions.gen_salt('bf', 4)) where tenant_id = pg_temp.g('lata2')::uuid;
select pg_temp.device(8); set role authenticated;
select test.ok(pg_temp.try('9000000401', '604817') = 'ok', 'With different PINs, each opens its own');
reset role; select test.ok((select failed = 4 from public.tenant_pins where tenant_id = pg_temp.g('lata')::uuid), 'Signing in to one does not wipe the wrong tries on the other');
select test.become('22222222-2222-2222-2222-222222222222'); set role authenticated;
select count(public.issue_tenant_pin(pg_temp.g('lata2')::uuid)) from generate_series(1, 9);
select test.fails($$select public.issue_tenant_pin(pg_temp.g('lata2')::uuid)$$, 'A landlord cannot make endless PINs for one number', 'too many');
insert into public.tenants (full_name, phone) values ('No Number', '123456');
select test.fails($$select public.issue_tenant_pin((select id from public.tenants where full_name = 'No Number'))$$, 'Without a full mobile number there is no PIN', 'mobile number');

-- ------------------------------------------------------------ stop, move-out, time limits
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((select array_agg(x) = array[pg_temp.g('lata')::uuid] from public.tenants_with_pin() x), 'Reminders know who can open the address');
select public.cancel_tenant_pin(pg_temp.g('lata')::uuid);
reset role; select pg_temp.device(5); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants), 'Stopping access signs the phones out at once');
reset role; delete from auth.users where id = 'aaaa0000-0000-0000-0000-000000000006';
insert into auth.users (id, email, is_anonymous) values ('aaaa0000-0000-0000-0000-000000000006', null, true);
update public.tenant_pins set expires_at = now() - interval '1 second' where tenant_id = pg_temp.g('mani')::uuid;
select pg_temp.device(6); set role authenticated;
select test.ok(pg_temp.try('9000000402', pg_temp.g('mpin'), '483920') = 'wrong', 'A first PIN not used within 7 days stops working');
reset role; update public.tenant_pins set expires_at = now() + interval '1 day' where tenant_id = pg_temp.g('mani')::uuid; set role authenticated;
select test.ok(pg_temp.try('9000000402', pg_temp.g('mpin'), '483920') = 'ok', 'Another tenant signs in');
select test.ok((select array_agg(full_name) = array['Mani Link'] from public.tenants), 'and sees only themselves, not the room-mate');
reset role; update public.tenant_phones set expires_at = now() where user_id = 'aaaa0000-0000-0000-0000-000000000006'; set role authenticated;
select test.ok((select count(*) = 0 from public.tenants), 'A remembered phone is forgotten after its time limit');
reset role; update public.tenant_phones set expires_at = now() + interval '1 day' where user_id = 'aaaa0000-0000-0000-0000-000000000006';
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
update public.occupancies set status = 'vacated', move_out_date = date '2026-12-31' where tenant_id = pg_temp.g('mani')::uuid;
select test.fails($$select public.issue_tenant_pin(pg_temp.g('mani')::uuid)$$, 'No new PIN after move-out', 'moved out');
reset role; select pg_temp.device(6); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and (select count(*) = 0 from public.payments), 'Move-out signs the phones out');
reset role; select pg_temp.device(9); set role authenticated;
select test.ok(pg_temp.try('9000000402', '483920') = 'wrong', 'and the PIN no longer works');

-- ------------------------------------------------------------ phone alerts
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.fails($$select public.save_push_subscription('https://evil.example/x', repeat('a', 87), repeat('b', 22))$$, 'Alerts go only to real push services', 'not supported');
select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/x', repeat('a', 87), repeat('b', 22));
reset role;
update public.landlord_alerts set pushed_at = null, created_at = now() where kind = 'payment_proof' and tenant_id = pg_temp.g('lata')::uuid;
grant usage on schema test to service_role; grant execute on all functions in schema test to service_role;
set role service_role;
select test.ok((select count(*) >= 1 and bool_and(endpoint like '%/x') from public.claim_push_batch()), 'The sender gets waiting alerts with the landlord''s phone');
select test.ok((select count(*) = 0 from public.claim_push_batch()), 'Each alert is handed out once');

-- ------------------------------------------------------------ housekeeping and deleting the tenant
reset role;
update auth.users set created_at = now() - interval '2 days' where id::text like 'aaaa0000%';
select public.tidy_pin_leftovers();
select test.ok((select array_agg(right(id::text, 1) order by id) = array['1', '2', '5', '6', '7', '8'] from auth.users where id::text like 'aaaa0000%'), 'Nightly tidy-up removes only phones that never got in');
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((public.tenant_delete_preview(pg_temp.g('lata')::uuid) ->> 'requests')::int = 1, 'Delete screen counts requests raised with a PIN');
select public.delete_tenant_permanently(pg_temp.g('lata')::uuid, 'Lata Link');
reset role;
select test.ok(test.mentions(pg_temp.g('lata')) = 0 and test.mentions('aaaa0000-0000-0000-0000-000000000001') = 0, 'Deleting the tenant leaves no PIN, alert, phone or request behind');
select test.ok((select count(*) = 0 from auth.users where id in ('aaaa0000-0000-0000-0000-000000000001', 'aaaa0000-0000-0000-0000-000000000005')), 'and their phones'' sign-ins are gone');
\echo 'All tenant PIN and alert tests passed.'
