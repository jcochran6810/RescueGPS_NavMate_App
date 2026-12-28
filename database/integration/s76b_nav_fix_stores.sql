-- s76b_nav_fix_stores: the crew that added a team boat may correct it.
--
-- Until now only a team admin could. The database answered anyone else with
-- "success" and changed nothing, so a crew that corrected the draft or mast
-- height of the boat it had added itself kept planning on it alone.
--
-- Additive and safe to run twice. Before it: NavMate shows the refusal and
-- keeps the change on that phone. After it: the change is saved. The boat
-- stays with a team the crew is on, and its creator stays the same.
begin;

drop policy if exists "vessels: creator updates own team boat" on public.vessels;
create policy "vessels: creator updates own team boat"
  on public.vessels for update to authenticated
  using (
    team_id is not null
    and created_by = (select auth.uid())
    and public.navmate_is_team_member(team_id)
  )
  with check (
    team_id is not null
    and created_by = (select auth.uid())
    and public.navmate_is_team_member(team_id)
  );

commit;
