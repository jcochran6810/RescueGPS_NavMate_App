-- s76c_nav_height_and_weight: a person's size, readable in both apps.
--
-- victims has height and weight twice: height_cm / weight_kg, which command
-- reads and writes, and height_ft / height_in / weight_lbs, which NavMate
-- does. Each app showed a blank for what the other had entered.
--
-- After it, the set that is missing, or that was left alone when the other one
-- was changed, is worked out from the other with the rounding both apps use.
-- Two sets written together stay as they were written. An app that sends no
-- height because it never had one does not wipe the other app's. The last
-- statement does the same once for the people already there.
--
-- Additive and safe to run twice. Before it: NavMate from this version on
-- writes both sets itself and shows command's, so only phones with an older
-- version still miss command's entries, and command misses theirs.
begin;

create or replace function public.tf_navmate_victim_size()
returns trigger language plpgsql set search_path to '' as $$
declare
  v_same boolean := tg_op = 'INSERT';               -- both sets changed, or neither
  v_cm   boolean;                                   -- the metric one changed
  v_ft   boolean;                                   -- the other one changed
  v_in   int;
begin
  v_cm := v_same or new.height_cm is distinct from old.height_cm;
  v_ft := v_same or (new.height_ft, new.height_in) is distinct from (old.height_ft, old.height_in);
  if new.height_cm is not null and (case when v_cm = v_ft then coalesce(new.height_ft, new.height_in) is null else v_cm end) then
    v_in := round(new.height_cm / 2.54);
    new.height_ft := v_in / 12;
    new.height_in := v_in % 12;
  elsif new.height_cm is null or (v_ft and not v_cm) then
    new.height_cm := round(nullif(coalesce(new.height_ft, 0) * 12 + coalesce(new.height_in, 0), 0) * 2.54);
  end if;

  v_cm := v_same or new.weight_kg is distinct from old.weight_kg;
  v_ft := v_same or new.weight_lbs is distinct from old.weight_lbs;
  if new.weight_kg is not null and (case when v_cm = v_ft then new.weight_lbs is null else v_cm end) then
    new.weight_lbs := round(new.weight_kg / 0.453592);
  elsif new.weight_kg is null or (v_ft and not v_cm) then
    new.weight_kg := round(new.weight_lbs * 0.453592);
  end if;
  return new;
end $$;

drop trigger if exists navmate_victim_size on public.victims;
create trigger navmate_victim_size
  before insert or update on public.victims
  for each row execute function public.tf_navmate_victim_size();

revoke all on function public.tf_navmate_victim_size() from public, anon, authenticated;

-- Once, for the people already there: the trigger does the work.
update public.victims set height_cm = height_cm
 where (height_cm is null) <> (coalesce(height_ft, height_in) is null)
    or (weight_kg is null) <> (weight_lbs is null);

commit;
