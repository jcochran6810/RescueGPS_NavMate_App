-- Checks for database/integration/s76c_nav_leaving_a_search.sql, on a local copy of the schema.
-- psql -v ON_ERROR_STOP=1 -f this file. Everything is rolled back; the first check that fails stops it.
begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000000c1', 'ic@example.test', '{"full_name":"IC"}'),
  ('00000000-0000-4000-8000-0000000000a1', 'a@example.test',  '{"full_name":"A"}'),
  ('00000000-0000-4000-8000-0000000000b1', 'b@example.test',  '{"full_name":"B"}');
insert into public.incidents (id, incident_number, incident_type, incident_name, status, created_by, join_policy)
  values ('00000000-0000-4000-8000-000000000001', 'T-1', 'other', 'test', 'active', '00000000-0000-4000-8000-0000000000c1', 'open');
insert into public.vessels (id, client_id, name, created_by) values
  ('00000000-0000-4000-8000-0000000000d1', 'd1', 'One', '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-0000000000d2', 'd2', 'Two', '00000000-0000-4000-8000-0000000000a1');

create function pg_temp.be(p text) returns void language sql as
  $$ select set_config('request.jwt.claims', format('{"sub":"00000000-0000-4000-8000-0000000000%s","role":"authenticated"}', p), true) $$;
create function pg_temp.is_so(p_what text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '%: got %, expected %', p_what, p_got, p_want; end if;
  raise notice 'ok  %', p_what;
end $$;
create function pg_temp.unit(p_name text) returns text language sql security definer as
  $$ select r.status || ', ' || (select count(*) from public.asset_crew c where c.asset_id = r.id and c.active_to is null) || ' on it'
       from public.resources r where r.name = p_name and r.incident_id = '00000000-0000-4000-8000-000000000001' $$;
create function pg_temp.inc() returns uuid language sql as $$ select '00000000-0000-4000-8000-000000000001'::uuid $$;

set local role authenticated;
select pg_temp.be('a1');
select pg_temp.is_so('A joins', public.navmate_join_incident(pg_temp.inc()), 'joined');
select public.integ_register_unit(pg_temp.inc(), '00000000-0000-4000-8000-0000000000d1') as unit \gset
select pg_temp.is_so('A''s boat is on scene', pg_temp.unit('One'), 'onscene, 1 on it');
select pg_temp.be('b1');
select pg_temp.is_so('B joins', public.navmate_join_incident(pg_temp.inc()), 'joined');
reset role;
insert into public.asset_crew (asset_id, incident_id, user_id) values (:'unit', pg_temp.inc(), '00000000-0000-4000-8000-0000000000b1');

set local role authenticated;
select public.navmate_leave_incident(pg_temp.inc());
select pg_temp.is_so('one of two leaves: the boat stays on scene', pg_temp.unit('One'), 'onscene, 1 on it');
select pg_temp.be('a1');
select pg_temp.is_so('A is crew of the unit', public.integ_is_my_unit(:'unit')::text, 'true');
select public.navmate_leave_incident(pg_temp.inc());
select pg_temp.is_so('the last one leaves: the boat is returning', pg_temp.unit('One'), 'rtb, 0 on it');
select pg_temp.is_so('A is not crew of it any more', public.integ_is_my_unit(:'unit')::text, 'false');
select public.navmate_leave_incident(pg_temp.inc());
select pg_temp.is_so('leaving twice changes nothing', pg_temp.unit('One'), 'rtb, 0 on it');

select pg_temp.is_so('A comes back', public.navmate_join_incident(pg_temp.inc()), 'joined');
select pg_temp.is_so('to the same unit', public.integ_register_unit(pg_temp.inc(), '00000000-0000-4000-8000-0000000000d1')::text, :'unit');
select pg_temp.is_so('which is on scene again', pg_temp.unit('One'), 'onscene, 1 on it');
select public.integ_register_unit(pg_temp.inc(), '00000000-0000-4000-8000-0000000000d2');
select pg_temp.is_so('A changes boats: the new one is on scene', pg_temp.unit('Two'), 'onscene, 1 on it');
select pg_temp.is_so('and the empty one is returning', pg_temp.unit('One'), 'rtb, 0 on it');

reset role;
update public.resources set status = 'unavailable' where name = 'Two';
insert into public.resources (id, incident_id, unit_id, name, resource_type, status) values
  ('00000000-0000-4000-8000-0000000000e1', pg_temp.inc(), 'H1', 'Command''s own', 'helicopter', 'onscene');
insert into public.asset_crew (asset_id, incident_id, user_id) values
  ('00000000-0000-4000-8000-0000000000e1', pg_temp.inc(), '00000000-0000-4000-8000-0000000000a1');
update public.incident_participants set status = 'removed', removed_at = now()
 where incident_id = pg_temp.inc() and user_id = '00000000-0000-4000-8000-0000000000a1';
select pg_temp.is_so('command takes A off the search: a status it gave stays', pg_temp.unit('Two'), 'unavailable, 0 on it');
select pg_temp.is_so('and so does the one of its own unit', pg_temp.unit('Command''s own'), 'onscene, 0 on it');
rollback;
