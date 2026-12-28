-- Tests for the 2026-12-28 update: property managers, and deleting a tenant with their history.
-- Landlord A (1111…), landlord B (2222…). Esha and Farid shared "Shared Room" (see 09). Runs after 10.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s11 (k text primary key, v text);
grant select, insert, update on s11 to authenticated;
insert into s11 select 'esha', id::text from public.tenants where full_name = 'Esha Sharer';
insert into s11 select 'farid', id::text from public.tenants where full_name = 'Farid Sharer';
insert into s11 select 'bala', id::text from public.tenants where full_name = 'Bala Tenant';
insert into s11 select 'unit', id::text from public.units where label = 'Shared Room';
insert into s11 select 'sep', id::text from public.charges where unit_id = (select v::uuid from s11 where k = 'unit') and billing_period = '2026-09-01' and status = 'posted';
create function test.become(p_user text) returns void language sql as $$ select set_config('request.jwt.claim.sub', p_user, false) $$;
-- How many rows in all public tables still contain a piece of text (an id).
create function test.mentions(p_text text) returns bigint language plpgsql security definer as $$
declare t text; n bigint; total bigint := 0;
begin
  for t in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relkind = 'r' and c.relname <> 'file_deletions'
  loop
    execute format('select count(*) from public.%I x where to_jsonb(x)::text like %L', t, '%' || p_text || '%') into n;
    if n > 0 then raise notice 'still mentioned in % (% rows)', t, n; end if;
    total := total + n;
  end loop;
  return total;
end $$;

-- ------------------------------------------------------------ adding a manager
select test.become('11111111-1111-1111-1111-111111111111');
set role authenticated;
insert into s11 select 'tok1', token from public.create_manager_invitation('Mohan Manager', 'mohan@example.test');
select test.ok((select status = 'invited' and not can_delete_tenants from public.managers where email = 'mohan@example.test'),
  'New manager: invited, and may not delete tenants unless switched on');
select test.fails($$select token_hash from public.managers$$, 'The invite token hash is never readable', 'permission denied');
select test.fails($$insert into public.managers (owner_id, full_name, email) values (auth.uid(), 'x', 'x@example.test')$$, 'Managers cannot be written directly', 'permission denied');
select test.fails($$select public.create_manager_invitation('Bala', (select email from public.tenants where id = (select v::uuid from s11 where k = 'bala')))$$,
  'An email that already has a login cannot become a manager', 'already has a RentMate account');
reset role; set role anon;
select test.ok((select count(*) = 0 from public.get_manager_invitation_preview('wrong')), 'Invite page shows nothing without the right token');
reset role;
select test.fails($$insert into auth.users (email, raw_user_meta_data) select 'someone@example.test', jsonb_build_object('manager_token', v) from s11 where k = 'tok1'$$,
  'A manager invite works only for the invited email', 'invalid, expired');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
  select 'aaaaaaaa-0000-0000-0000-000000000001', 'mohan@example.test', jsonb_build_object('manager_token', v, 'role', 'landlord'), null from s11 where k = 'tok1';
select test.become('aaaaaaaa-0000-0000-0000-000000000001');
set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and public.acting_owner_id() is null, 'No access before the email is opened');
-- Sent again before it was opened.
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
insert into s11 select 'tok2', token from public.create_manager_invitation('Mohan Manager', 'Mohan@example.test');
reset role;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
  select 'aaaaaaaa-0000-0000-0000-000000000002', 'mohan@example.test', jsonb_build_object('manager_token', v), null from s11 where k = 'tok2';
update auth.users set email_confirmed_at = now() where id = 'aaaaaaaa-0000-0000-0000-000000000002';
select test.ok((select count(*) = 1 and bool_and(status = 'active') from public.managers where lower(email) = 'mohan@example.test'),
  'Invite sent again and opened: one active manager');
select test.ok((select role::text = 'manager' and not is_app_owner from public.profiles where id = 'aaaaaaaa-0000-0000-0000-000000000002'), 'The login has the manager role');

-- ------------------------------------------------------------ what a manager can do
create temp table c11 as select
  (select count(*) from public.tenants where owner_id = '11111111-1111-1111-1111-111111111111') as tenants,
  (select count(*) from public.payments where owner_id = '11111111-1111-1111-1111-111111111111') as payments,
  (select count(*) from public.charge_balances where false) as z;
grant select on c11 to authenticated;
select test.become('aaaaaaaa-0000-0000-0000-000000000002');
set role authenticated;
select test.ok((select count(*) from public.tenants) = (select tenants from c11) and (select count(*) from public.payments) = (select payments from c11)
           and (select bool_and(owner_id = '11111111-1111-1111-1111-111111111111') from public.tenants),
  'Manager sees all of their landlord''s tenants and payments, and no one else''s');
insert into public.properties (name) values ('Manager House');
insert into public.units (property_id, label, max_occupants) select id, 'M1', 2 from public.properties where name = 'Manager House';
insert into public.tenants (full_name, phone) values ('Kiran New', '9000000201'), ('Leela Mate', '9000000202');
select test.ok((select owner_id = '11111111-1111-1111-1111-111111111111' from public.tenants where full_name = 'Kiran New')
           and (select owner_id = '11111111-1111-1111-1111-111111111111' from public.units where label = 'M1'),
  'What a manager adds belongs to the landlord');
select public.set_unit_rent((select id from public.units where label = 'M1'), 8000, 5);
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  select (select id from public.units where label = 'M1'), id, date '2026-09-01', 0, 5 from public.tenants where full_name = 'Kiran New';
select public.generate_rent_charges(date '2026-09-01');
insert into s11 select 'kiran', id::text from public.tenants where full_name = 'Kiran New';
insert into s11 select 'kpay', public.record_payment((select v::uuid from s11 where k = 'kiran'), date '2026-10-05', 8000, 'cash', '', '')::text;
select test.ok((select paid = 8000 and outstanding = 0 from public.charge_balances where unit_id = (select id from public.units where label = 'M1')),
  'Manager moves a tenant in, creates rent and records a payment');
select test.ok((select (public.landlord_report(date '2026-01-01', date '2026-12-31') #>> '{collections,total}')::numeric > 0), 'Manager can open reports');
select test.ok((select count(*) = 1 from public.get_my_landlord_contacts()), 'Manager sees the landlord''s name for receipts');
select test.ok((select owner_name <> '' and active and not can_delete_tenants from public.my_manager_access()), 'Manager sees whose manager they are');

-- ------------------------------------------------------------ what a manager can never do
select test.fails($$select public.create_manager_invitation('X', 'x2@example.test')$$, 'Manager cannot add managers', 'only the landlord');
select test.fails($$select public.set_manager_can_delete((select id from public.managers limit 1), true)$$, 'Manager cannot give themselves permission', 'only the landlord');
select test.fails($$select public.remove_manager(gen_random_uuid())$$, 'Manager cannot remove managers', 'only the landlord');
select test.ok((select count(*) = 0 from public.managers) and (select count(*) = 0 from public.audit_logs) and (select count(*) = 0 from public.deleted_tenants),
  'Manager cannot read the manager list, change history or deleted-tenant list');
select test.fails($$select * from public.owner_list_landlords()$$, 'Manager cannot approve landlords', 'only the app owner');
select test.fails($$select public.delete_tenant_permanently((select v::uuid from s11 where k = 'kiran'), 'Kiran New')$$, 'Manager without permission cannot delete a tenant', 'not allowed');
select test.fails($$select public.tenant_delete_preview((select v::uuid from s11 where k = 'kiran'))$$, 'Manager without permission cannot open the delete screen', 'not allowed');
select test.fails($$delete from public.tenants$$, 'Nobody can delete tenants directly', 'permission denied');
reset role;
select test.ok((select actor_id = 'aaaaaaaa-0000-0000-0000-000000000002' from public.audit_logs where entity_id = (select v::uuid from s11 where k = 'kpay') and action = 'insert'),
  'The change history records that the manager took the payment');

-- ------------------------------------------------------------ other landlords, blocked landlord
select test.become('22222222-2222-2222-2222-222222222222');
set role authenticated;
select test.fails($$select public.delete_tenant_permanently((select v::uuid from s11 where k = 'esha'), 'Esha Sharer')$$, 'Another landlord cannot delete the tenant', 'not found');
select test.ok((select count(*) = 0 from public.managers), 'Another landlord cannot see the manager');
reset role; select test.become('44444444-4444-4444-4444-444444444444'); set role authenticated;
select test.fails($$select public.delete_tenant_permanently((select v::uuid from s11 where k = 'bala'), 'Bala Tenant')$$, 'A tenant cannot delete themselves or anyone', 'only landlords');
reset role; select test.become('');
update public.profiles set access_status = 'rejected' where id = '11111111-1111-1111-1111-111111111111';
select test.become('aaaaaaaa-0000-0000-0000-000000000002'); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants), 'If the landlord is blocked, their manager is blocked too');
reset role;
update public.profiles set access_status = 'approved' where id = '11111111-1111-1111-1111-111111111111';

-- ------------------------------------------------------------ deleting a tenant who shared bills
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((select (p ->> 'shared_bills_kept')::int >= 1 and (p ->> 'payments')::int = 1 and (p ->> 'payments_total')::numeric = 6000
                  from (select public.tenant_delete_preview((select v::uuid from s11 where k = 'esha')) p) x),
  'The delete screen shows what will go and what stays');
select test.fails($$select public.delete_tenant_permanently((select v::uuid from s11 where k = 'esha'), 'Esha')$$, 'The full name must be typed', 'exactly');
create temp table before11 as select charge_id, outstanding, amount from public.charge_balances
  where unit_id = (select v::uuid from s11 where k = 'unit');
create temp table farid11 as select id, amount from public.payments where payer_tenant_id = (select v::uuid from s11 where k = 'farid');
select public.delete_tenant_permanently((select v::uuid from s11 where k = 'esha'), ' esha sharer ');
select test.ok((select count(*) = (select count(*) from before11) from before11 b join public.charge_balances c on c.charge_id = b.charge_id
                 where c.outstanding = b.outstanding and c.amount = b.amount),
  'Room-mate''s shared bills keep exactly the same amounts and balances');
select test.ok((select paid = 4000 and credited = 6000 from public.charge_balances where charge_id = (select v::uuid from s11 where k = 'sep')),
  'The deleted tenant''s share is now a nameless credit');
select test.ok((select count(*) = (select count(*) from farid11) from public.payments where payer_tenant_id = (select v::uuid from s11 where k = 'farid')), 'The room-mate''s own payments are untouched');
select test.ok((select full_name = 'Esha Sharer' and deleted_by = auth.uid() from public.deleted_tenants), 'The landlord''s list shows who was deleted, when and by whom');
reset role;
select test.ok(test.mentions((select v from s11 where k = 'esha')) = 0 and test.mentions('77777777-7777-7777-7777-777777777777') = 0,
  'No table mentions the deleted tenant any more, including the change history');
select test.ok((select count(*) = 0 from auth.users where id = '77777777-7777-7777-7777-777777777777'), 'Their login is gone');

-- ------------------------------------------------------------ manager with permission; full history; photos
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select public.set_manager_can_delete((select id from public.managers where status = 'active'), true);
-- A repair cost on one of Bala's requests is the landlord's own record.
reset role;
insert into s11 select 'ticket', id::text from public.maintenance_tickets where tenant_id = (select v::uuid from s11 where k = 'bala') and created_by = '44444444-4444-4444-4444-444444444444' limit 1;
create temp table exp11 as select count(*) n, sum(amount) total from public.repair_expenses;
create temp table files11 as select bucket_id, name from storage.objects where name like (select v from s11 where k = 'bala') || '/%'
  or (bucket_id = 'ticket-photos' and public.ticket_id_from_path(name) in (select id from public.maintenance_tickets where tenant_id = (select v::uuid from s11 where k = 'bala') and created_by = '44444444-4444-4444-4444-444444444444'));
create temp table other11 as select count(*) n from storage.objects;
grant select on files11 to authenticated;
select test.ok((select count(*) >= 3 from files11) and exists (select 1 from s11 where k = 'ticket') and exists (select 1 from public.settlements where tenant_id = (select v::uuid from s11 where k = 'bala')), 'Setup: Bala has photos, requests and a settlement');
select test.become('aaaaaaaa-0000-0000-0000-000000000002'); set role authenticated;
select test.ok(test.affected($$delete from storage.objects$$) = 0, 'No photo can be removed before a tenant is deleted');
select public.delete_tenant_permanently((select v::uuid from s11 where k = 'bala'), 'Bala Tenant');
select test.ok((select count(*) = (select count(*) from files11) from public.file_deletions), 'Exactly the deleted tenant''s photos are listed for removal');
select test.ok(public.finish_file_deletions() = (select count(*) from files11), 'Files not removed yet stay on the list');
select test.ok(test.affected($$delete from storage.objects$$) = (select count(*) from files11), 'Only those photos can be removed');
select test.ok(public.finish_file_deletions() = 0, 'The list empties once the photos are gone');
reset role;
select test.ok((select count(*) from storage.objects) = (select n from other11) - (select count(*) from files11), 'Everyone else''s photos are still there');
select test.ok(test.mentions((select v from s11 where k = 'bala')) = 0 and test.mentions('44444444-4444-4444-4444-444444444444') = 0,
  'A tenant with bills, deposit, settlement, requests and IDs leaves nothing behind');
select test.ok((select count(*) = (select n from exp11) and sum(amount) = (select total from exp11) from public.repair_expenses), 'The landlord''s repair costs are kept');
select test.ok((select deleted_by_name = 'Mohan Manager' from public.deleted_tenants where full_name = 'Bala Tenant'), 'The list names the manager who deleted');

insert into s11 select 'asha', id::text from public.tenants where full_name = 'Asha Tenant';
select test.ok((select count(*) = 2 from public.meters where tenant_id = (select v::uuid from s11 where k = 'asha')), 'Setup: Asha has meters');
select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select public.delete_tenant_permanently((select v::uuid from s11 where k = 'asha'), 'Asha Tenant');
reset role;
select test.ok(test.mentions((select v from s11 where k = 'asha')) = 0, 'A tenant with electricity and water meters leaves nothing behind');

-- A tenant who still lives in the room, alone: the room's bills are theirs and go too.
select test.become('aaaaaaaa-0000-0000-0000-000000000002'); set role authenticated;
select test.ok((select p ->> 'living_in' = 'M1' and (p ->> 'bills_deleted')::int = 1 and (p ->> 'shared_bills_kept')::int = 0
                  from (select public.tenant_delete_preview((select v::uuid from s11 where k = 'kiran')) p) x), 'The delete screen warns that the tenant still lives there');
select public.delete_tenant_permanently((select v::uuid from s11 where k = 'kiran'), 'Kiran New');
select test.ok((select count(*) = 0 from public.charges c join public.units u on u.id = c.unit_id where u.label = 'M1'), 'Bills of a room only they lived in are deleted');
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  select (select id from public.units where label = 'M1'), id, date '2026-10-01', 0, 5 from public.tenants where full_name = 'Leela Mate';
select test.ok((select count(*) = 1 from public.occupancies o join public.units u on u.id = o.unit_id where u.label = 'M1'), 'The room is free for the next tenant');

-- ------------------------------------------------------------ taking access away
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select public.set_manager_can_delete((select id from public.managers where status = 'active'), false);
reset role; select test.become('aaaaaaaa-0000-0000-0000-000000000002'); set role authenticated;
select test.fails($$select public.delete_tenant_permanently((select id from public.tenants where full_name = 'Leela Mate'), 'Leela Mate')$$, 'Permission switched off works at once', 'not allowed');
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select public.remove_manager((select id from public.managers where status = 'active'));
reset role; select test.become('aaaaaaaa-0000-0000-0000-000000000002'); set role authenticated;
select test.ok((select count(*) = 0 from public.tenants) and public.acting_owner_id() is null, 'A removed manager sees nothing, even while still signed in');
select test.fails($$insert into public.tenants (full_name, phone) values ('Ghost', '9000000999')$$, 'A removed manager can add nothing', 'row-level security');
reset role; select test.become('11111111-1111-1111-1111-111111111111'); set role authenticated;
select test.ok((select count(*) = 1 from public.create_manager_invitation('Mohan Manager', 'mohan@example.test')), 'The same person can be invited again later');
reset role;
\echo 'All manager and tenant deletion tests passed.'
