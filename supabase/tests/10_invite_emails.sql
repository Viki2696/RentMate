-- Tests for the 2026-12-23 update: invite emails. Runs after 09.
\set ON_ERROR_STOP on
\set QUIET on

reset role;
create temp table s10 (k text primary key, v text);
grant select, insert on s10 to authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
insert into public.tenants (full_name, phone) values ('Gita Invitee', '9000000101');
insert into s10 select 'gita', id::text from public.tenants where full_name = 'Gita Invitee';
insert into s10 select 'tok1', token from public.create_tenant_invitation((select v::uuid from s10 where k = 'gita'), 'gita.typo@example.test');

-- The invite email creates an unconfirmed account (what Supabase does when it emails the tenant).
reset role;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
  select '99999999-9999-9999-9999-999999999991', 'gita.typo@example.test', jsonb_build_object('invite_token', v), null from s10 where k = 'tok1';
select test.ok((select login_status = 'invited' and auth_user_id = '99999999-9999-9999-9999-999999999991'
                  from public.tenants where id = (select v::uuid from s10 where k = 'gita')),
  'Invite email sent: the tenant''s login is "invited" until they open it');

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.fails($$select public.set_tenant_login_access((select v::uuid from s10 where k = 'gita'), 'approved')$$,
  'Landlord cannot approve before the tenant opens the email', 'not opened the invite email');
select test.ok((select count(*) = 0 from public.tenants where login_status = 'pending' and id = (select v::uuid from s10 where k = 'gita')),
  'An unopened invite is not shown as a login waiting for approval');
-- Wrong address: send a new invite to the right one.
insert into s10 select 'tok2', token from public.create_tenant_invitation((select v::uuid from s10 where k = 'gita'), 'gita@example.test');
select test.ok((select auth_user_id is null and login_status is null and email = 'gita@example.test'
                  from public.tenants where id = (select v::uuid from s10 where k = 'gita')),
  'An unopened invite can be sent again to a corrected email');
reset role;
select test.ok((select count(*) = 0 from auth.users where id = '99999999-9999-9999-9999-999999999991'),
  'The unopened account is removed, so the same address can be invited again');

reset role;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
  select '99999999-9999-9999-9999-999999999992', 'gita@example.test', jsonb_build_object('invite_token', v), null from s10 where k = 'tok2';
update auth.users set email_confirmed_at = now() where id = '99999999-9999-9999-9999-999999999992';
select test.ok((select login_status = 'pending' from public.tenants where id = (select v::uuid from s10 where k = 'gita')),
  'Opening the email moves the login to "waiting for approval"');
select test.fails($$insert into auth.users (email, raw_user_meta_data) select 'gita.typo2@example.test', jsonb_build_object('invite_token', v) from s10 where k = 'tok1'$$,
  'The first (cancelled) invite link no longer works', 'invalid, expired');

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
set role authenticated;
select test.fails($$select public.create_tenant_invitation((select v::uuid from s10 where k = 'gita'), 'other@example.test')$$,
  'A tenant who opened the invite cannot be re-invited to another email', 'already has a login');
select public.set_tenant_login_access((select v::uuid from s10 where k = 'gita'), 'approved');
select test.ok((select login_status = 'approved' from public.tenants where id = (select v::uuid from s10 where k = 'gita')), 'Landlord approves as before');
reset role;
\echo 'All invite email tests passed.'
