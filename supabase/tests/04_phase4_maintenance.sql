-- Phase 4 maintenance tests (FR-014, FR-015, AC-11, NFR-006).
-- Runs after 03_phase3_settlement.sql. All of landlord A's earlier tenancies have ended,
-- so Bala (tenant B, 4444…) moves back into Room 2 here. Asha (3333…) has no current unit.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s4 as
  select (select id from public.tenants where full_name = 'Bala Tenant') as bala,
         (select id from public.units where label = 'Room 2') as room2,
         (select property_id from public.units where label = 'Room 2') as prop;
grant select on s4 to authenticated;
create temp table tk (name text primary key, id uuid);
grant select, insert on tk to authenticated;

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
insert into public.occupancies (unit_id, tenant_id, move_in_date, agreed_rent, rent_due_day)
  select room2, bala, date '2026-09-01', 4000, 5 from s4;

-- ------------------------------------------------------------ tenant raises a request
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
insert into tk select 'tap', public.create_my_ticket('plumbing', 'Leaking kitchen tap', 'Drips all night');
select test.ok((select t.status = 'open' and t.priority = 'normal' and t.unit_id = (select room2 from s4)
                   and t.owner_id = '11111111-1111-1111-1111-111111111111' and t.ticket_number > 0
                 from public.maintenance_tickets t where t.id = (select id from tk where name = 'tap')),
  'FR-014 tenant ticket is linked to their current unit and landlord, with a ticket number');
select test.ok((select count(*) = 1 from public.ticket_events where event_type = 'created'), 'Creation is in the history');
select test.fails($$select public.create_my_ticket('other', 'ab')$$, 'Ticket needs a title', 'title');
select test.fails($$select public.update_ticket((select id from tk where name = 'tap'), 'resolved', null, null, 'Fixed it myself')$$,
  'Tenant cannot change status', 'only landlords');
select test.fails($$update public.maintenance_tickets set priority = 'urgent'$$, 'Tenant cannot edit tickets directly', 'permission denied');
select test.fails($$insert into public.ticket_events (ticket_id, owner_id, actor_id, actor_role, event_type)
  select id, owner_id, auth.uid(), 'tenant', 'comment' from public.maintenance_tickets limit 1$$,
  'Tenant cannot write history directly', 'permission denied');
select public.add_ticket_comment((select id from tk where name = 'tap'), 'Please come after 6 pm');

-- photos: upload into the ticket's folder, then register
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'ticket-photos', id || '/p1.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 120000}' from tk where name = 'tap';
select test.ok(public.add_ticket_attachment((select id from tk where name = 'tap'), (select id || '/p1.jpg' from tk where name = 'tap')) is not null,
  'Tenant attaches a photo to own ticket');
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'ticket-photos', id || '/doc.pdf', auth.uid()::text, '{"mimetype": "application/pdf", "size": 1000}' from tk where name = 'tap';
select test.fails($$select public.add_ticket_attachment((select id from tk where name = 'tap'), (select id || '/doc.pdf' from tk where name = 'tap'))$$,
  'NFR-006 only images can be attached', 'photos are allowed');
insert into storage.objects (bucket_id, name, owner_id, metadata)
  select 'ticket-photos', id || '/big.jpg', auth.uid()::text, '{"mimetype": "image/jpeg", "size": 9000000}' from tk where name = 'tap';
select test.fails($$select public.add_ticket_attachment((select id from tk where name = 'tap'), (select id || '/big.jpg' from tk where name = 'tap'))$$,
  'NFR-006 photos over 5 MB are refused', '5 MB');
select test.fails($$insert into storage.objects (bucket_id, name, owner_id) values ('ticket-photos', 'not-a-ticket/x.jpg', auth.uid()::text)$$,
  'Uploads outside a ticket folder are refused', 'row-level security');
select test.fails($$select public.add_ticket_attachment((select id from tk where name = 'tap'), 'nope/missing.jpg')$$,
  'Cannot register a photo outside the ticket folder', 'folder');

-- ------------------------------------------------------------ another tenant (AC-11)
reset role;
select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.maintenance_tickets), 'AC-11 other tenant cannot see the ticket');
select test.ok((select count(*) = 0 from public.ticket_events), 'AC-11 other tenant cannot see its history');
select test.ok((select count(*) = 0 from public.ticket_attachments), 'AC-11 other tenant cannot see its photo records');
select test.ok((select count(*) = 0 from storage.objects where bucket_id = 'ticket-photos'), 'AC-11 other tenant cannot open the photos');
select test.fails($$insert into storage.objects (bucket_id, name, owner_id) select 'ticket-photos', id || '/evil.jpg', auth.uid()::text from tk where name = 'tap'$$,
  'AC-11 other tenant cannot upload into the ticket', 'row-level security');
select test.fails($$select public.add_ticket_comment((select id from tk where name = 'tap'), 'hello')$$,
  'AC-11 other tenant cannot comment', 'not found');
select test.fails($$select public.cancel_my_ticket((select id from tk where name = 'tap'))$$,
  'AC-11 other tenant cannot cancel it', 'own open requests');
select test.fails($$select public.create_my_ticket('electrical', 'Fan not working')$$,
  'A tenant without a current tenancy cannot raise requests', 'current tenancy');

-- ------------------------------------------------------------ other landlord (AC-02)
reset role;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
set role authenticated;
select test.ok((select count(*) = 0 from public.maintenance_tickets), 'AC-02 landlord B sees no tickets of A');
select test.ok((select count(*) = 0 from storage.objects where bucket_id = 'ticket-photos'), 'AC-02 landlord B cannot open A''s photos');
select test.fails($$select public.update_ticket((select id from tk where name = 'tap'), 'in_progress')$$,
  'AC-02 landlord B cannot update A''s ticket', 'not found');
select test.fails($$select public.create_unit_ticket((select room2 from s4), 'other', 'Sneaky ticket')$$,
  'AC-02 landlord B cannot raise tickets on A''s unit', 'not found');
select test.fails($$select public.record_repair_expense(null, null, (select id from tk where name = 'tap'), date '2026-09-10', 100, 'Sneaky')$$,
  'AC-02 landlord B cannot add expenses to A''s ticket', 'not found');

-- ------------------------------------------------------------ landlord works the ticket
reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.ok((select count(*) = 1 from public.maintenance_tickets), 'Landlord sees the ticket for own property');
select test.ok((select count(*) = 1 from storage.objects where bucket_id = 'ticket-photos' and name like '%/p1.jpg'),
  'Landlord can open the tenant''s photo');
select test.ok((select open_tickets = 1 from public.landlord_attention_summary()), 'FR-015 dashboard counts open tickets');
select public.update_ticket((select id from tk where name = 'tap'), 'in_progress', 'high', 'Raju (plumber) 98400 00000');
select test.ok((select count(*) = 3 from public.ticket_events where event_type in ('status', 'priority', 'assignee')),
  'Status, priority and assignee changes are each recorded');
select test.ok((select urgent_tickets = 1 from public.landlord_attention_summary()), 'High-priority tickets are flagged');
select test.fails($$select public.update_ticket((select id from tk where name = 'tap'), 'resolved')$$,
  'Resolving needs a resolution note', 'resolution note');
select test.fails($$select public.update_ticket((select id from tk where name = 'tap'), 'cancelled')$$,
  'Landlord cannot cancel a tenant''s request', 'only the tenant');
select public.update_ticket((select id from tk where name = 'tap'), 'resolved', null, null, 'Replaced washer and tap');
select test.ok((select status = 'resolved' and resolved_at is not null and resolution_note = 'Replaced washer and tap'
                 from public.maintenance_tickets where id = (select id from tk where name = 'tap')),
  'Resolved with note and time');

-- repair expenses
create temp table ex as select public.record_repair_expense(null, null, (select id from tk where name = 'tap'), date '2026-09-10', 1200, 'New tap and washer', 'Raju', 'upi', 'UPI-77') as id;
grant select on ex to authenticated;
select test.ok((select property_id = (select prop from s4) and unit_id = (select room2 from s4) and amount = 1200
                 from public.repair_expenses where id = (select id from ex)),
  'Repair expense linked to the ticket''s property and unit');
select test.fails($$select public.record_repair_expense((select prop from s4), null, null, date '2099-01-01', 100, 'Paint')$$,
  'Expense date cannot be in the future', 'future');
select test.fails($$select public.record_repair_expense((select prop from s4), null, null, date '2026-09-10', 0, 'Paint')$$,
  'Expense must be more than zero', 'more than zero');
select public.record_repair_expense((select prop from s4), null, null, date '2026-09-12', 800, 'Gate hinge oiling');
select public.void_repair_expense((select id from ex), 'Entered twice');
select test.fails($$select public.void_repair_expense((select id from ex), 'again')$$, 'Expense cannot be voided twice', 'already void');
select test.fails($$delete from public.repair_expenses$$, 'Expenses cannot be deleted', 'permission denied');

-- landlord-raised tickets
insert into tk select 'paint', public.create_unit_ticket((select room2 from s4), 'other', 'Repaint bedroom wall', '', 'low', null);
insert into tk select 'meter', public.create_unit_ticket((select room2 from s4), 'electrical', 'Meter box inspection', '', 'normal', (select bala from s4));
select test.fails($$select public.create_unit_ticket((select room2 from s4), 'other', 'Wrong tenant', '', 'low',
  (select id from public.tenants where full_name = 'Asha Tenant'))$$,
  'A landlord ticket can be shared only with the unit''s current tenant', 'does not live');

-- ------------------------------------------------------------ tenant after resolution
reset role;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', false);
set role authenticated;
select test.ok((select resolution_note = 'Replaced washer and tap' from public.maintenance_tickets where id = (select id from tk where name = 'tap')),
  'Tenant reads the resolution note');
select test.ok((select count(*) >= 6 from public.ticket_events where ticket_id = (select id from tk where name = 'tap')),
  'Tenant follows the full status history');
select test.ok((select count(*) = 0 from public.repair_expenses), 'Tenant cannot see repair expenses');
select test.ok((select count(*) = 2 from public.maintenance_tickets), 'Tenant sees tickets shared with them, not the landlord''s private one');
select test.fails($$select public.add_ticket_comment((select id from tk where name = 'tap'), 'Still dripping')$$,
  'Tenant cannot add to a resolved ticket (landlord can reopen)', 'not found');
insert into tk select 'fan', public.create_my_ticket('electrical', 'Ceiling fan noisy');
select public.cancel_my_ticket((select id from tk where name = 'fan'), 'Fixed itself');
select test.ok((select status = 'cancelled' from public.maintenance_tickets where id = (select id from tk where name = 'fan')),
  'Tenant can cancel own open request');
select test.fails($$select public.cancel_my_ticket((select id from tk where name = 'fan'))$$, 'Cannot cancel twice', 'own open requests');
select test.fails($$select public.record_repair_expense((select prop from s4), null, null, date '2026-09-10', 10, 'Mine')$$,
  'Tenant cannot record expenses', 'only landlords');

reset role;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.fails($$select public.update_ticket((select id from tk where name = 'fan'), 'in_progress')$$,
  'Cancelled requests are final', 'cancelled');
select public.update_ticket((select id from tk where name = 'tap'), 'closed');
select test.fails($$select public.update_ticket((select id from tk where name = 'tap'), 'open')$$,
  'Closed requests are final', 'closed');
select test.ok((select open_tickets = 2 from public.landlord_attention_summary()), 'Dashboard counts only unfinished tickets');

reset role;
set role anon;
select test.fails($$select * from public.maintenance_tickets$$, 'Anonymous users cannot read tickets', 'permission denied');
select test.fails($$select public.create_my_ticket('other', 'Anon ticket')$$, 'Anonymous users cannot raise tickets', 'permission denied');

reset role;
select test.ok((select public from storage.buckets where id = 'ticket-photos') = false, 'NFR-006 photo bucket is private');
select test.ok((select count(*) >= 4 from public.audit_logs where entity_type in ('maintenance_tickets', 'repair_expenses', 'ticket_attachments')),
  'FR-018 ticket and expense changes are audited');
\echo 'All Phase 4 database tests passed.'
