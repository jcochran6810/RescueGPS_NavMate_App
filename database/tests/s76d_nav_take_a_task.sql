-- Checks for database/integration/s76d_nav_take_a_task.sql, on a local copy of the schema.
-- psql -v ON_ERROR_STOP=1 -f this file. Everything is rolled back; the first check that fails stops it.
begin;
insert into auth.users (id, email, raw_user_meta_data)
select ('00000000-0000-4000-8000-00000000000' || n)::uuid, 'p' || n || '@example.test', '{"full_name":"P"}' from generate_series(1, 5) n;
insert into public.incidents (id, incident_number, incident_type, incident_name, status, created_by)
  values ('00000000-0000-4000-8000-0000000000a1', 'T-1', 'other', 'test', 'active', '00000000-0000-4000-8000-000000000001');
-- 1 runs it. 2 and 3 are on boats, 4 is on no boat, 5 is not on this search.
insert into public.incident_participants (incident_id, user_id, participant_role, status)
select '00000000-0000-4000-8000-0000000000a1', ('00000000-0000-4000-8000-00000000000' || n)::uuid, 'field_responder', 'active' from generate_series(2, 4) n
on conflict do nothing;
insert into public.resources (id, incident_id, unit_id, name, resource_type, status)
select ('00000000-0000-4000-8000-0000000000b' || n)::uuid, '00000000-0000-4000-8000-0000000000a1', 'B' || n, 'Boat ' || n, 'boat', 'available' from generate_series(2, 3) n;
insert into public.asset_crew (asset_id, user_id, active_from)
select ('00000000-0000-4000-8000-0000000000b' || n)::uuid, ('00000000-0000-4000-8000-00000000000' || n)::uuid, now() from generate_series(2, 3) n;
insert into public.field_assignments (id, incident_id, title, status)
select ('00000000-0000-4000-8000-0000000000c' || n)::uuid, '00000000-0000-4000-8000-0000000000a1', 'Task ' || n,
       case when n = 3 then 'cancelled' else 'assigned' end from generate_series(1, 4) n;

create function pg_temp.is_so(p_what text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '%: got %, expected %', p_what, p_got, p_want; end if;
  raise notice 'ok  %', p_what;
end $$;
create function pg_temp.become(n int) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
create function pg_temp.task(n int) returns uuid language sql as $$ select ('00000000-0000-4000-8000-0000000000c' || n)::uuid $$;
create function pg_temp.owner(n int) returns text language sql as $$
  select concat_ws(' ', right(asset_id::text, 2), right(assigned_user_id::text, 1), status) from public.field_assignments where id = pg_temp.task(n) $$;
/* what a write came to: 'changed', 'nothing', or the code it was refused with */
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
declare v bigint;
begin
  execute p_sql; get diagnostics v = row_count;
  return case when v > 0 then 'changed' else 'nothing' end;
exception when others then return sqlstate;
end $$;

set local role authenticated;
select pg_temp.become(5);
select pg_temp.is_so('not on the search: refused', public.navmate_take_task(pg_temp.task(1)), 'not_on');
select pg_temp.become(2);
select pg_temp.is_so('an open task goes to the boat of whoever takes it', public.navmate_take_task(pg_temp.task(1)), 'yours');
select pg_temp.is_so('as', pg_temp.owner(1), 'b2 assigned');
select pg_temp.is_so('still signed in as themselves afterwards', right(auth.uid()::text, 1), '2');
select pg_temp.is_so('pressed twice', public.navmate_take_task(pg_temp.task(1)), 'yours');
select pg_temp.become(3);
select pg_temp.is_so('the second boat does not get it', public.navmate_take_task(pg_temp.task(1)), 'taken');
select pg_temp.is_so('and it stays with the first', pg_temp.owner(1), 'b2 assigned');
select pg_temp.is_so('a cancelled task cannot be taken', public.navmate_take_task(pg_temp.task(3)), 'taken');
select pg_temp.is_so('one that does not exist', public.navmate_take_task(gen_random_uuid()), 'not_on');
select pg_temp.become(4);
select pg_temp.is_so('on no boat: it goes to the person', public.navmate_take_task(pg_temp.task(2)), 'yours');
select pg_temp.is_so('as', pg_temp.owner(2), '4 assigned');
select pg_temp.is_so('and they can report on it', pg_temp.try($$update public.field_assignments set status = 'en_route' where id = pg_temp.task(2)$$), 'changed');

-- What a crew may write is as it was.
select pg_temp.is_so('an open task cannot be written to directly',
  pg_temp.try($$update public.field_assignments set assigned_user_id = auth.uid() where id = pg_temp.task(4)$$), 'nothing');
select pg_temp.is_so('nor its own task handed on',
  pg_temp.try($$update public.field_assignments set asset_id = '00000000-0000-4000-8000-0000000000b3' where id = pg_temp.task(2)$$), '42501');
select pg_temp.is_so('the inner step is not for a crew',
  pg_temp.try($$select public.navmate_put_task_on(pg_temp.task(4), null, auth.uid())$$), '42501');
select pg_temp.become(1);
select pg_temp.is_so('command can still give it to another boat',
  pg_temp.try($$update public.field_assignments set asset_id = '00000000-0000-4000-8000-0000000000b3' where id = pg_temp.task(1)$$), 'changed');
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_temp.is_so('signed out: refused', pg_temp.try($$select public.navmate_take_task(pg_temp.task(4))$$), '42501');
reset role;
rollback;
