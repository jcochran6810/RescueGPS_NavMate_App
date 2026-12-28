-- s76c_nav_leaving_a_search: a crew that has left is not on scene any more.
--
-- Until now leaving a search (or being taken off it) only marked the person as
-- removed. Their place on the boat stayed open and the boat stayed "on scene",
-- so command's plan kept counting on it.
--
-- After it:
--   1. a person who leaves a search, or is taken off it, is off its units too;
--   2. a NavMate unit with nobody left on it is "returning" (rtb), also when
--      its crew only changed to another boat. A status command gave it
--      (unavailable) stays;
--   3. when a crew comes back to such a unit it is on scene again.
--
-- Units command made itself keep the status command gives them.
-- Additive and safe to run twice. It changes nothing about people who left
-- before it was run. Both apps work without it, as they do today.
begin;

create or replace function public.tf_navmate_left_search()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  update public.asset_crew c
     set active_to = now()
    from public.resources r
   where r.id = c.asset_id
     and r.incident_id = new.incident_id
     and c.user_id = new.user_id
     and c.active_to is null;
  return null;
end $$;

drop trigger if exists navmate_left_search on public.incident_participants;
create trigger navmate_left_search
  after update of status on public.incident_participants
  for each row when (new.status = 'removed' and old.status is distinct from 'removed')
  execute function public.tf_navmate_left_search();

create or replace function public.tf_navmate_unit_crew()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if exists (select 1 from public.asset_crew c
              where c.asset_id = new.asset_id and c.active_to is null and c.id <> new.id) then
    return null;                                    -- somebody else is on it
  end if;
  if new.active_to is null then
    update public.resources set status = 'onscene'
     where id = new.asset_id and client_id like 'navmate:%' and status = 'rtb';
  else
    update public.resources set status = 'rtb'
     where id = new.asset_id and client_id like 'navmate:%'
       and status in ('available', 'staging', 'enroute', 'onscene');
  end if;
  return null;
end $$;

drop trigger if exists navmate_unit_crew_came on public.asset_crew;
create trigger navmate_unit_crew_came
  after insert on public.asset_crew
  for each row when (new.active_to is null)
  execute function public.tf_navmate_unit_crew();

drop trigger if exists navmate_unit_crew_went on public.asset_crew;
create trigger navmate_unit_crew_went
  after update of active_to on public.asset_crew
  for each row when (new.active_to is not null and old.active_to is null)
  execute function public.tf_navmate_unit_crew();

revoke all on function public.tf_navmate_left_search() from public, anon, authenticated;
revoke all on function public.tf_navmate_unit_crew() from public, anon, authenticated;

commit;
