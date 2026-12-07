-- Staff + roles: who may call api.admin_*, what each role can do, masking, audit, guards.

create temp table _s (k text primary key, v uuid);
grant all on _s to public;
create function pg_temp.s(p_key text) returns uuid language sql as $$ select v from _s where k = p_key $$;

create function pg_temp.staff(p_key text, p_role text, p_status text default 'active') returns uuid
language plpgsql as $$
declare v uuid := pg_temp.new_user(p_key || '@whoshowz.in', false);
begin
  insert into private.staff (user_id, role, status) values (v, p_role, p_status);
  insert into _s values (p_key, v);
  return v;
end;
$$;

select pg_temp.staff('owner', 'owner');
select pg_temp.staff('admin', 'admin');
select pg_temp.staff('ops', 'ops');
select pg_temp.staff('finance', 'finance');
select pg_temp.staff('support', 'support');
select pg_temp.staff('viewer', 'viewer');
select pg_temp.staff('gone', 'ops', 'suspended');
insert into _s values ('guest', pg_temp.new_user('guest.person@gmail.com', false));
select api.upsert_profile(pg_temp.s('guest'), '{"displayName": "Guest", "whatsapp": "+919876543210"}');

-- ---------------------------------------------------------------- who is staff
select pg_temp.throws(format($$ select api.admin_whoami(%L) $$, pg_temp.s('guest')), 'WS403', 'a signed-in person who isn''t staff → WS403');
select pg_temp.throws(format($$ select api.admin_assert(%L, 'events.read') $$, pg_temp.s('gone')), 'WS403', 'suspended staff → WS403');
select pg_temp.is(api.admin_whoami(pg_temp.s('ops')) ->> 'role', 'ops', 'whoami returns the role');
select pg_temp.ok(api.admin_whoami(pg_temp.s('ops')) -> 'permissions' ? 'pods.write', 'whoami lists the role''s permissions');
select pg_temp.is(api.admin_assert(pg_temp.s('ops'), 'events.read'), 'ops', 'admin_assert returns the role');
select pg_temp.ok((select last_seen_at is not null from private.staff where user_id = pg_temp.s('ops')), 'a permission check stamps last_seen_at');

-- ---------------------------------------------------------------- the matrix
select pg_temp.is(
  (select count(*)::int from private.role_permissions where role = 'owner'),
  (select count(*)::int from private.role_permissions where role = 'admin'),
  'owner and admin hold the same permissions (owners-only is enforced per action)');
select pg_temp.ok(private.has_perm(pg_temp.s('ops'), 'pods.write') and not private.has_perm(pg_temp.s('ops'), 'refunds.write'),
  'ops: pods yes, refunds no');
select pg_temp.ok(private.has_perm(pg_temp.s('finance'), 'refunds.write') and not private.has_perm(pg_temp.s('finance'), 'events.write'),
  'finance: refunds yes, events no');
select pg_temp.ok(private.has_perm(pg_temp.s('support'), 'bookings.write') and not private.has_perm(pg_temp.s('support'), 'refunds.write'),
  'support: cancel seats yes, refunds no');
select pg_temp.ok(not exists (select 1 from private.role_permissions where role = 'viewer' and perm !~ '\.read$'),
  'viewer: read permissions only');
select pg_temp.ok(not private.has_perm(pg_temp.s('viewer'), 'users.pii'), 'viewer: no contact details');
select pg_temp.ok(not private.has_perm(pg_temp.s('gone'), 'events.read'), 'suspended staff hold no permissions');

select pg_temp.throws(format($$ select api.admin_create_event(%L, '{}') $$, pg_temp.s('viewer')), 'WS403', 'viewer can''t create events');
select pg_temp.throws(format($$ select api.admin_update_settings(%L, '{"booking.enabled": false}') $$, pg_temp.s('ops')), 'WS403', 'ops can''t change settings');
select pg_temp.throws(format($$ select api.admin_list_staff(%L) $$, pg_temp.s('support')), 'WS403', 'support can''t see staff');
select pg_temp.throws(format($$ select api.admin_list_audit(%L) $$, pg_temp.s('ops')), 'WS403', 'ops can''t read the audit log');
select pg_temp.lives(format($$ select api.admin_list_audit(%L) $$, pg_temp.s('admin')), 'admins read the audit log');

-- ---------------------------------------------------------------- masking
select pg_temp.is(
  (select api.admin_get_user(pg_temp.s('viewer'), pg_temp.s('guest')) ->> 'email'),
  'g•••@gmail.com', 'viewer sees a masked email');
select pg_temp.is(
  (select api.admin_get_user(pg_temp.s('viewer'), pg_temp.s('guest')) ->> 'whatsapp'),
  '+91•••••10', '… and a masked phone');
select pg_temp.is(
  (select api.admin_get_user(pg_temp.s('viewer'), pg_temp.s('guest')) -> 'profile' ->> 'whatsapp'),
  '+91•••••10', '… in the profile block too');
select pg_temp.ok(
  (select not (api.admin_get_user(pg_temp.s('viewer'), pg_temp.s('guest')) -> 'profile' ? 'whatsapp_e164')),
  '… which never carries the raw column');
select pg_temp.is(
  (select api.admin_get_user(pg_temp.s('support'), pg_temp.s('guest')) ->> 'email'),
  'guest.person@gmail.com', 'support (users.pii) sees the real email');
select pg_temp.is(
  (select api.admin_search(pg_temp.s('viewer'), 'guest') -> 'users' -> 0 ->> 'email'),
  'g•••@gmail.com', 'search masks for viewers too');

-- ---------------------------------------------------------------- staff management
select pg_temp.throws(format($$ select api.admin_save_staff(%L, %L, 'owner') $$, pg_temp.s('admin'), pg_temp.s('ops')),
  'WS403', 'an admin can''t make owners');
select pg_temp.throws(format($$ select api.admin_save_staff(%L, %L, 'viewer') $$, pg_temp.s('admin'), pg_temp.s('owner')),
  'WS403', '… or change one');
select pg_temp.throws(format($$ select api.admin_remove_staff(%L, %L) $$, pg_temp.s('admin'), pg_temp.s('owner')),
  'WS403', '… or remove one');
select pg_temp.throws(format($$ select api.admin_save_staff(%L, %L, 'owner') $$, pg_temp.s('admin'), pg_temp.s('admin')),
  'WS403', 'nobody changes their own role');
select pg_temp.throws(format($$ select api.admin_save_staff(%L, %L, 'viewer') $$, pg_temp.s('owner'), pg_temp.s('owner')),
  'WS403', '… not even an owner');
select pg_temp.throws($$ update private.staff set role = 'admin' where role = 'owner' $$, 'WS422', 'the last owner can''t be demoted');
select pg_temp.throws($$ delete from private.staff where role = 'owner' $$, 'WS422', '… or removed');
select pg_temp.throws(format($$ delete from auth.users where id = %L $$, pg_temp.s('owner')), 'WS422', '… or have their account deleted');
select pg_temp.lives(format($$ select api.admin_save_staff(%L, %L, 'support') $$, pg_temp.s('admin'), pg_temp.s('guest')),
  'an admin adds a support person');
select pg_temp.is((select role from private.staff where user_id = pg_temp.s('guest')), 'support', '… who is now staff');
select pg_temp.is(api.admin_find_user_by_email(pg_temp.s('admin'), ' GUEST.person@gmail.com'), pg_temp.s('guest'),
  'find_user_by_email ignores case and spaces');
select pg_temp.throws(format($$ select api.admin_set_suspended(%L, %L, true, 'spam') $$, pg_temp.s('owner'), pg_temp.s('guest')),
  'WS422', 'staff can''t be suspended as members (remove them from staff first)');
select pg_temp.lives(format($$ select api.admin_remove_staff(%L, %L) $$, pg_temp.s('admin'), pg_temp.s('guest')), '… and removed again');
select pg_temp.lives(format($$ select api.admin_save_staff(%L, %L, 'owner') $$, pg_temp.s('owner'), pg_temp.s('admin')),
  'an owner makes another owner');
select pg_temp.lives($$ update private.staff set role = 'admin' where user_id = pg_temp.s('owner') $$,
  '… after which the first owner can step down');
select pg_temp.is(jsonb_array_length(api.admin_list_staff(pg_temp.s('admin'))), 7, 'list_staff lists everyone');

-- ---------------------------------------------------------------- audit
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'staff.add' and entity_id = pg_temp.s('guest')::text
                          and actor_id = pg_temp.s('admin') and actor_email = 'admin@whoshowz.in'),
  'changes are audited with who did them');
select pg_temp.ok(exists (select 1 from private.audit_log where action = 'staff.update' and before ->> 'role' = 'admin' and after ->> 'role' = 'owner'),
  '… with before and after');
select pg_temp.throws($$ update private.audit_log set summary = 'x' $$, 'WS422', 'the audit log can''t be edited');
select pg_temp.throws($$ delete from private.audit_log $$, 'WS422', '… or deleted from');
select pg_temp.lives(format($$ select api.admin_audit(%L, 'user.mfa_reset', 'user', 'x', 'edge-only action') $$, pg_temp.s('support')),
  'admin_audit records an Edge Function action');
select pg_temp.throws(format($$ select api.admin_audit(%L, 'user.mfa_reset', 'user', 'x') $$, pg_temp.s('guest')),
  'WS403', '… only for staff');
select pg_temp.is(
  (select count(*)::int from jsonb_array_elements(api.admin_list_audit(pg_temp.s('owner'), p_action => 'staff', p_limit => 2) -> 'items')),
  2, 'audit list pages');
select pg_temp.ok(
  (select api.admin_list_audit(pg_temp.s('owner'), p_action => 'staff', p_limit => 2) ->> 'next_cursor') ~ '^[0-9]+$',
  '… with a numeric cursor');
select pg_temp.throws(format($$ select api.admin_list_audit(%L, p_cursor => 'x; drop') $$, pg_temp.s('owner')), 'WS422', 'a bad cursor → WS422');

-- ---------------------------------------------------------------- the client roles can't reach any of it
set local role authenticated;
select pg_temp.throws(format($$ select api.admin_whoami(%L) $$, pg_temp.s('owner')), '42501', 'authenticated can''t execute api.admin_*');
select pg_temp.throws($$ select * from private.staff $$, '42501', '… or read private.staff');
reset role;
set local role anon;
select pg_temp.throws(format($$ select api.admin_list_users(%L) $$, pg_temp.s('owner')), '42501', 'anon can''t execute api.admin_*');
reset role;
select pg_temp.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'api' and p.proname like 'admin\_%'
    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  'no api.admin_* function is executable by a client role');
select pg_temp.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'api' and p.proname like 'admin\_%' and not p.prosecdef),
  'every api.admin_* is security definer');
select pg_temp.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'api' and p.proname like 'admin\_%'
    and (p.proargnames is null or p.proargnames[1] <> 'p_actor')),
  'every api.admin_* takes p_actor first');
