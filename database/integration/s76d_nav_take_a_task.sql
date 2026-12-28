-- s76d_nav_take_a_task: a crew can take a task that command left open for any crew.
--
-- A task may be posted with no unit and no person on it. NavMate shows it as
-- "For any crew"; this is what its "Take this task" button calls.
--
--   navmate_take_task(task) puts the task on the caller's own unit on that
--   search, or on the caller when they are on no unit, and answers
--     'yours'   it is theirs, now or already
--     'taken'   another crew has it, or it is not open any more
--     'not_on'  the caller is not on that search, or there is no such task
--
-- One statement decides, so two crews can never both get it. Nothing else
-- about a task changes, and what a crew may otherwise write stays as it is.
--
-- Additive and safe to run twice, before or after the s76 update. Both apps
-- work without it: NavMate then says to take the task by radio.
begin;

-- The rule on field_assignments lets a crew change the status only. This is
-- the one step beside it, made as the server and callable by nobody else.
create or replace function public.navmate_put_task_on(p_task uuid, p_unit uuid, p_person uuid)
returns boolean language plpgsql security definer set search_path to '' as $$
declare
  v_claims constant text := coalesce(current_setting('request.jwt.claims', true), '');
  v_sub constant text := coalesce(current_setting('request.jwt.claim.sub', true), '');
  v_done boolean;
begin
  perform set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true);
  update public.field_assignments
     set asset_id = p_unit, assigned_user_id = p_person
   where id = p_task and status = 'assigned'
     and asset_id is null and assigned_user_id is null;
  v_done := found;
  -- An error undoes these two with everything else.
  perform set_config('request.jwt.claims', v_claims, true), set_config('request.jwt.claim.sub', v_sub, true);
  return v_done;
end $$;
revoke all on function public.navmate_put_task_on(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.navmate_take_task(p_task uuid)
returns text language plpgsql security definer set search_path to '' as $$
declare
  v_me constant uuid := auth.uid();
  v_incident uuid;
  v_unit uuid;
begin
  select a.incident_id into v_incident from public.field_assignments a where a.id = p_task;
  if v_me is null or v_incident is null or not public.is_incident_participant(v_incident) then
    return 'not_on';
  end if;

  select c.asset_id into v_unit
    from public.asset_crew c join public.resources r on r.id = c.asset_id
   where r.incident_id = v_incident and c.user_id = v_me and c.active_to is null
   order by c.active_from desc limit 1;

  if public.navmate_put_task_on(p_task, v_unit, case when v_unit is null then v_me end) then
    return 'yours';
  end if;
  -- Pressed twice, or by two people on the same boat.
  if exists (select 1 from public.field_assignments a
              where a.id = p_task and a.status <> 'cancelled'
                and (a.assigned_user_id = v_me or public.integ_is_my_unit(a.asset_id))) then
    return 'yours';
  end if;
  return 'taken';
end $$;
revoke all on function public.navmate_take_task(uuid) from public, anon;
grant execute on function public.navmate_take_task(uuid) to authenticated;

commit;
