-- Checks for database/integration/s76c_nav_height_and_weight.sql, on a local copy of the schema.
-- psql -v ON_ERROR_STOP=1 -f this file. Everything is rolled back; the first check that fails stops it.
-- By hand: 70 in x 2.54 = 177.8 cm; 180 lb x 0.453592 = 81.6 kg; 183 / 2.54 = 72.05 in; 100 / 0.453592 = 220.5 lb.
begin;
insert into public.incidents (id, incident_number, incident_type, incident_name, status)
  values ('00000000-0000-4000-8000-000000000001', 'T-1', 'other', 'test', 'active');
create function pg_temp.person(p_name text) returns text language sql as
  $$ select concat_ws(' ', coalesce(height_cm::text, '-'), coalesce(height_ft::text, '-'), coalesce(height_in::text, '-'),
                      '/', coalesce(weight_kg::text, '-'), coalesce(weight_lbs::text, '-')) from public.victims where name = p_name $$;
create function pg_temp.is_so(p_what text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '%: got %, expected %', p_what, p_got, p_want; end if;
  raise notice 'ok  %', p_what;
end $$;

insert into public.victims (incident_id, name, height_ft, height_in, weight_lbs) values ('00000000-0000-4000-8000-000000000001', 'crew', 5, 10, 180);
select pg_temp.is_so('entered by a crew', pg_temp.person('crew'), '178 5 10 / 82 180');
insert into public.victims (incident_id, name, height_cm, weight_kg) values ('00000000-0000-4000-8000-000000000001', 'command', 178, 82);
select pg_temp.is_so('entered at command', pg_temp.person('command'), '178 5 10 / 82 181');
insert into public.victims (incident_id, name) values ('00000000-0000-4000-8000-000000000001', 'nobody knows');
select pg_temp.is_so('not known stays not known', pg_temp.person('nobody knows'), '- - - / - -');
insert into public.victims (incident_id, name, height_cm, height_ft, height_in, weight_kg, weight_lbs)
  values ('00000000-0000-4000-8000-000000000001', 'both', 178, 5, 10, 82, 180);
select pg_temp.is_so('written with both: as it was written', pg_temp.person('both'), '178 5 10 / 82 180');

update public.victims set height_cm = 183, weight_kg = 100 where name = 'crew';
select pg_temp.is_so('corrected at command', pg_temp.person('crew'), '183 6 0 / 100 220');
update public.victims set height_ft = 5, height_in = 10, weight_lbs = 180 where name = 'crew';
select pg_temp.is_so('corrected by a crew', pg_temp.person('crew'), '178 5 10 / 82 180');
update public.victims set height_cm = 178, weight_kg = 82, name = 'crew' where name = 'crew';
select pg_temp.is_so('command saves something else', pg_temp.person('crew'), '178 5 10 / 82 180');
update public.victims set height_cm = null, weight_kg = null where name = 'crew';
select pg_temp.is_so('sent by an app that never had it', pg_temp.person('crew'), '178 5 10 / 82 180');
update public.victims set height_ft = null, height_in = null, weight_lbs = null where name = 'crew';
select pg_temp.is_so('taken out by a crew', pg_temp.person('crew'), '- - - / - -');
rollback;
