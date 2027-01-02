-- Tests for the 2027-01-02 update: tenant private links with a PIN, and landlord alerts.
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
select test.ok((select count(*) = 0 from public.profiles where id::text like 'aaaa0000%'), 'An anonymous session gets no account (and never a landlord account)');

select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
insert into public.properties (name) values ('Link House');
insert into public.units (property_id, label, max_occupants) select id, 'L1', 2 from public.properties where name = 'Link House';
insert into public.tenants (full_name, phone) values ('Lata Link', '9000000401'), ('Mani Link', '9000000402');
insert into s13 select 'lata', id::text from public.tenants where full_name = 'Lata Link';
insert into s13 select 'mani', id::text from public.tenants where full_name = 'Mani Link';
insert into s13 select 't0', public.share_tenant_link(pg_temp.g('lata')::uuid);
select test.ok(public.tenant_link_status(pg_temp.g('lata')::uuid) @> '{"allowed": true, "shared": true, "pin_set": false, "locked": false}', 'A link can be shared before a room is assigned');
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day, deposit_agreed)
  select (select id from public.units where label = 'L1'), id, date '2026-11-01', 7000, 5, 0 from public.tenants where full_name like '% Link';
insert into s13 select 'occ', id::text from public.occupancies where tenant_id = pg_temp.g('lata')::uuid;
insert into s13 select 'bill', public.add_charge(pg_temp.g('occ')::uuid, 'other', date '2026-12-01', 500, 'Extra guest', date '2026-12-05')::text;
insert into s13 select 'pay', public.record_payment(pg_temp.g('lata')::uuid, date '2026-12-03', 500, 'upi', 'L1', '')::text;
insert into s13 select 'manipay', public.record_payment(pg_temp.g('mani')::uuid, date '2026-12-03', 700, 'upi', 'M1', '')::text;
insert into s13 select 't1', public.share_tenant_link(pg_temp.g('lata')::uuid);
insert into s13 select 'm1', public.share_tenant_link(pg_temp.g('mani')::uuid);

-- ------------------------------------------------------------ secrets
reset role;
select test.ok(array(select public.rupees(x) from unnest(array[5, 8500, 125000.5, 12345678]) x) = array['₹5', '₹8,500', '₹1,25,000.50', '₹1,23,45,678'], 'Amounts read the Indian way');
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.fails($$select * from public.tenant_links$$, 'The landlord cannot read PIN hashes', 'permission denied');
select test.fails($$select * from public.tenant_link_tokens$$, 'The landlord cannot read link hashes', 'permission denied');
select test.fails($$select private_key from public.push_config$$, 'Nobody can read the alert keys', 'permission denied');
select test.fails($$select * from public.claim_push_batch()$$, 'App users cannot take alerts meant for phones', 'permission denied');
reset role;
select test.ok(test.mentions(pg_temp.g('t1')) = 0, 'The link itself is stored nowhere, not even in the history');

-- ------------------------------------------------------------ before the PIN
select test.become(''); set role anon;
select test.ok((select state = 'choose_pin' and tenant_first_name = 'Lata' from public.tenant_link_preview(pg_temp.g('t1'))), 'The link page greets by first name and asks to choose a PIN');
select test.ok((select count(*) = 0 from public.tenant_link_preview('wrong')), 'A made-up link shows nothing');
select test.fails($$select public.open_tenant_link(pg_temp.g('t1'), '2580')$$, 'Opening needs a phone session', 'permission denied');
reset role; select test.become('aaaa0000-0000-0000-0000-000000000001'); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and (select count(*) = 0 from public.charges) and (select count(*) = 0 from public.payments) and public.my_tenant_id() is null,
  'An anonymous session alone sees nothing');
select test.ok(public.open_tenant_link('wrong', '2580') ->> 'status' = 'invalid', 'A made-up link does not open');
select test.ok(public.open_tenant_link(pg_temp.g('t1'), '25') ->> 'status' = 'format', 'A PIN is 4 digits');
select test.ok(public.open_tenant_link(pg_temp.g('t1'), '1234') ->> 'status' = 'weak' and public.open_tenant_link(pg_temp.g('t1'), '7777') ->> 'status' = 'weak'
  and public.open_tenant_link(pg_temp.g('t1'), '8765') ->> 'status' = 'weak', 'Easy PINs are refused');
select test.ok(public.open_tenant_link(pg_temp.g('t1'), '2580') ->> 'status' = 'ok', 'First open: the tenant chooses a PIN');

select test.ok((select state = 'open' from public.tenant_link_preview(pg_temp.g('t0'))), 'A remembered phone opens any of the tenant''s links without the PIN');
select test.ok((select state = 'choose_pin' from public.tenant_link_preview(pg_temp.g('m1'))), 'but not another tenant''s link');

-- ------------------------------------------------------------ what the link shows
select test.ok((select count(*) = 1 and bool_and(full_name = 'Lata Link') from public.tenants), 'Link: only their own record');
select test.ok((select count(*) >= 1 and bool_and(id = pg_temp.g('pay')::uuid) from public.payments), 'Link: only their own payments');
select test.ok((select count(*) >= 1 and bool_and(tenant_id = pg_temp.g('lata')::uuid) from public.charges), 'Link: only their own bills');
select test.ok((select count(*) = 1 from public.occupancies) and (select count(*) = 1 from public.units), 'Link: only their own room');
select test.ok((select count(*) = 1 from public.get_my_landlord_contacts()), 'Link: landlord''s contact is shown');
select test.fails($$select notes from public.tenants$$, 'Link: landlord''s notes stay hidden', 'permission denied');
select test.fails($$select public.share_tenant_link(pg_temp.g('lata')::uuid)$$, 'A tenant cannot make links', 'only landlords');
select test.ok((select count(*) = 0 from public.landlord_alerts), 'A tenant cannot read the landlord''s alerts');
select test.fails($$select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/x', repeat('a', 87), repeat('b', 22))$$, 'A tenant cannot sign up for the landlord''s phone alerts', 'only landlords');
select test.fails($$select public.open_tenant_link(pg_temp.g('m1'), '2580')$$, 'One phone session cannot switch to another tenant', 'again');

-- ------------------------------------------------------------ what the link can do, and the alerts
insert into s13 select 'ticket', public.create_my_ticket('plumbing', 'Tap is leaking', '')::text;
select public.add_ticket_comment(pg_temp.g('ticket')::uuid, 'Still leaking');
insert into storage.objects (bucket_id, name, owner_id, metadata) values
  ('tenant-documents', pg_temp.g('lata') || '/a.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 1000}'),
  ('payment-proofs', pg_temp.g('lata') || '/p.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 1000}');
select test.fails($$insert into storage.objects (bucket_id, name, owner_id) values ('tenant-documents', pg_temp.g('mani') || '/a.jpg', auth.uid()::text)$$, 'Link: no uploads into another tenant''s folder', 'row-level security');
select public.submit_tenant_document('aadhaar', '9012', 'Lata Link', '', null, pg_temp.g('lata') || '/a.jpg');
select test.ok((select count(*) = 0 from public.tenant_documents) and (select count(*) = 0 from storage.objects where bucket_id = 'tenant-documents'), 'Link: ID details and photos cannot be read back');
select test.ok((select count(*) = 1 and bool_and(doc_type = 'aadhaar' and status = 'pending') from public.my_document_status()), 'Link: shows only that the document is in');
select public.update_my_contact('9000000499', 'Amma', '9000000498');
select public.note_receipt_download(pg_temp.g('pay')::uuid);
select public.note_receipt_download(pg_temp.g('pay')::uuid);
select test.fails($$select public.note_receipt_download(pg_temp.g('manipay')::uuid)$$, 'Link: no access to another tenant''s receipt', 'not found');
reset role;
insert into public.payment_proofs (owner_id, tenant_id, amount, paid_on, method, storage_path, file_type, file_size, submitted_by)
  values ('11111111-1111-1111-1111-111111111111', pg_temp.g('lata')::uuid, 7000, date '2027-01-01', 'upi', pg_temp.g('lata') || '/p.jpg', 'image/jpeg', 1000, 'aaaa0000-0000-0000-0000-000000000001');
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((select array_agg(title order by title) = array['Lata Link changed their contact details', 'Lata Link downloaded a receipt', 'Lata Link opened their link and chose a PIN',
    'Lata Link raised a request', 'Lata Link replied on a request', 'Lata Link sent a payment screenshot', 'Lata Link uploaded an ID document']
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
select test.ok((select count(*) = 0 from public.landlord_alerts where tenant_id = pg_temp.g('lata')::uuid) and public.tenant_link_status(pg_temp.g('lata')::uuid) is null, 'Another landlord sees neither alerts nor link');
select test.fails($$select public.share_tenant_link(pg_temp.g('lata')::uuid)$$, 'Another landlord cannot make a link', 'not found');
select test.fails($$select public.cancel_tenant_link(pg_temp.g('lata')::uuid)$$, 'Another landlord cannot cancel a link', 'not found');

-- ------------------------------------------------------------ PIN on a second phone, lockout, reset
reset role; select test.become('aaaa0000-0000-0000-0000-000000000002'); set role authenticated;
select test.ok((select state = 'enter_pin' from public.tenant_link_preview(pg_temp.g('t0'))), 'An earlier link still works and now asks for the PIN');
select test.ok(public.open_tenant_link(pg_temp.g('t0'), '1111') = '{"status": "wrong", "left": 4}', 'Wrong PIN: 4 tries left');
select test.ok((select count(*) = 0 from public.tenants), 'Wrong PIN shows nothing');
select test.ok(public.open_tenant_link(pg_temp.g('t0'), '2580') ->> 'status' = 'ok', 'Right PIN opens it on a second phone');
reset role; select test.become('aaaa0000-0000-0000-0000-000000000003'); set role authenticated;
select public.open_tenant_link(pg_temp.g('t0'), '000' || n) from generate_series(1, 2) n;
select public.open_tenant_link(pg_temp.g('t1'), '000' || n) from generate_series(3, 4) n;
reset role; select test.become('aaaa0000-0000-0000-0000-000000000004'); set role authenticated;
select test.ok(public.open_tenant_link(pg_temp.g('t1'), '0005') ->> 'status' = 'locked', 'Five wrong PINs lock it, counted across links and phones');
select test.ok(public.open_tenant_link(pg_temp.g('t1'), '2580') ->> 'status' = 'locked', 'Once locked, even the right PIN does not open it');
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((select count(*) = 1 from public.landlord_alerts where title = 'Lata Link is locked out of their link'), 'The landlord is told about the lock');
select test.ok(public.tenant_link_status(pg_temp.g('lata')::uuid) @> '{"locked": true, "phones": 2}', 'The tenant''s page shows the lock and two phones');
insert into s13 select 't2', public.share_tenant_link(pg_temp.g('lata')::uuid, true);
reset role; select test.become('aaaa0000-0000-0000-0000-000000000001'); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and public.my_tenant_id() is null, 'After a PIN reset, phones that were let in are out');
select test.ok((select count(*) = 0 from public.tenant_link_preview(pg_temp.g('t1'))), 'After a PIN reset, old links are dead');
reset role; select test.become('aaaa0000-0000-0000-0000-000000000005'); set role authenticated;
select test.ok(public.open_tenant_link(pg_temp.g('t2'), '9137') ->> 'status' = 'ok', 'The new link lets the tenant choose a new PIN');

-- ------------------------------------------------------------ cancel, move-out, time limits
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select public.cancel_tenant_link(pg_temp.g('lata')::uuid);
reset role; select test.become('aaaa0000-0000-0000-0000-000000000005'); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and (select count(*) = 0 from public.tenant_link_preview(pg_temp.g('t2'))), 'Cancel ends the link and its phones at once');
reset role; select test.become('aaaa0000-0000-0000-0000-000000000006'); set role authenticated;
select test.ok(public.open_tenant_link(pg_temp.g('m1'), '2468') ->> 'status' = 'ok', 'Another tenant opens their own link');
select test.ok((select array_agg(full_name) = array['Mani Link'] from public.tenants), 'and sees only themselves, not the room-mate');
reset role; update public.tenant_link_sessions set expires_at = now() where user_id = 'aaaa0000-0000-0000-0000-000000000006'; set role authenticated;
select test.ok((select count(*) = 0 from public.tenants), 'A remembered phone is forgotten after its time limit');
reset role; update public.tenant_link_sessions set expires_at = now() + interval '1 day' where user_id = 'aaaa0000-0000-0000-0000-000000000006';
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
update public.occupancies set status = 'vacated', move_out_date = date '2026-12-31' where tenant_id = pg_temp.g('mani')::uuid;
select test.fails($$select public.share_tenant_link(pg_temp.g('mani')::uuid)$$, 'No new link after move-out', 'moved out');
reset role; select test.become('aaaa0000-0000-0000-0000-000000000006'); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and (select count(*) = 0 from public.payments) and (select count(*) = 0 from public.tenant_link_preview(pg_temp.g('m1'))), 'Move-out ends the link and its phones');
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
insert into s13 select 't3', public.share_tenant_link(pg_temp.g('lata')::uuid);
reset role; update public.tenant_link_tokens set created_at = now() - interval '31 days' where tenant_id = pg_temp.g('lata')::uuid;
select test.ok((select count(*) = 0 from public.tenant_link_preview(pg_temp.g('t3'))), 'A link nobody opened stops after 30 days');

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
select public.tidy_link_leftovers();
select test.ok((select array_agg(right(id::text, 1) order by id) = array['1', '2', '5', '6'] from auth.users where id::text like 'aaaa0000%'), 'Nightly tidy-up removes only phones that never got in');
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((public.tenant_delete_preview(pg_temp.g('lata')::uuid) ->> 'requests')::int = 1, 'Delete screen counts requests raised through the link');
select public.delete_tenant_permanently(pg_temp.g('lata')::uuid, 'Lata Link');
reset role;
select test.ok(test.mentions(pg_temp.g('lata')) = 0 and test.mentions('aaaa0000-0000-0000-0000-000000000001') = 0, 'Deleting the tenant leaves no link, alert, phone or request behind');
select test.ok((select count(*) = 0 from auth.users where id in ('aaaa0000-0000-0000-0000-000000000001', 'aaaa0000-0000-0000-0000-000000000005')), 'and their phones'' sign-ins are gone');
\echo 'All tenant link and alert tests passed.'
