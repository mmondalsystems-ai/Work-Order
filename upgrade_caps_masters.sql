-- Upgrade: Contractor and Task names are stored in CAPITAL letters (single spaces), no duplicates.
-- Run this once in the Supabase SQL Editor. It is safe to run again.

-- 1) Sheet sync now upper-cases contractor and task names
create or replace function wo_sync_masters(p jsonb)
returns jsonb
language plpgsql
as $$
declare
  n_people integer := 0; n_con integer := 0; n_task integer := 0; n_lab integer := 0;
  n_stage integer := 0; n_access integer := 0;
begin
  if p ? 'people' then
    insert into wo_people (name, email)
    select distinct on (lower(btrim(x ->> 'name')))
           btrim(x ->> 'name'), lower(btrim(coalesce(x ->> 'email', '')))
    from jsonb_array_elements(p -> 'people') as x
    where btrim(coalesce(x ->> 'name', '')) <> ''
    order by lower(btrim(x ->> 'name'))
    on conflict (lower(name)) do update set email = excluded.email;
    get diagnostics n_people = row_count;
  end if;

  if p ? 'contractors' then
    insert into wo_masters (master, name, source)
    select 'contractor', v, 'sheet' from (select distinct upper(regexp_replace(btrim(v), '\s+', ' ', 'g')) as v from jsonb_array_elements_text(p -> 'contractors') as v) d
    where v <> ''
    on conflict (master, lower(name)) do nothing;
    get diagnostics n_con = row_count;
  end if;

  if p ? 'tasks' then
    insert into wo_masters (master, name, source)
    select 'task', v, 'sheet' from (select distinct upper(regexp_replace(btrim(v), '\s+', ' ', 'g')) as v from jsonb_array_elements_text(p -> 'tasks') as v) d
    where v <> ''
    on conflict (master, lower(name)) do nothing;
    get diagnostics n_task = row_count;
  end if;

  if p ? 'labours' then
    insert into wo_masters (master, name, source)
    select 'labour', v, 'sheet' from (select distinct btrim(v) as v from jsonb_array_elements_text(p -> 'labours') as v) d
    where v <> ''
    on conflict (master, lower(name)) do nothing;
    get diagnostics n_lab = row_count;
  end if;

  if p ? 'stage_config' and jsonb_array_length(p -> 'stage_config') > 0 then
    delete from wo_stage_config where true;
    insert into wo_stage_config (sort_order, stage_order, stage_key, stage_name, types, all_projects, projects)
    select t.ord::integer,
           coalesce(t.x ->> 'stage_order', ''), coalesce(t.x ->> 'stage_key', ''),
           coalesce(t.x ->> 'stage_name', ''), coalesce(t.x ->> 'types', ''),
           coalesce(t.x ->> 'all_projects', ''), coalesce(t.x -> 'projects', '{}'::jsonb)
    from jsonb_array_elements(p -> 'stage_config') with ordinality as t(x, ord);
    get diagnostics n_stage = row_count;
  end if;

  if p ? 'access_control' and jsonb_array_length(p -> 'access_control') > 0 then
    delete from wo_access_control where true;
    insert into wo_access_control (sort_order, access_types, projects, stage_keys, types, notes, names_emails)
    select t.ord::integer,
           coalesce(t.x ->> 'access_types', ''), coalesce(t.x ->> 'projects', ''),
           coalesce(t.x ->> 'stage_keys', ''), coalesce(t.x ->> 'types', ''),
           coalesce(t.x ->> 'notes', ''), coalesce(t.x ->> 'names_emails', '')
    from jsonb_array_elements(p -> 'access_control') with ordinality as t(x, ord);
    get diagnostics n_access = row_count;
  end if;

  return jsonb_build_object('people', n_people, 'contractors', n_con, 'tasks', n_task,
                            'labours', n_lab, 'stage_config', n_stage, 'access_control', n_access);
end;
$$;

-- 2) One-time clean-up of the names already stored
do $$
declare r record; fixed text;
begin
  for r in select id, name from wo_masters where master in ('contractor', 'task') loop
    fixed := upper(regexp_replace(btrim(r.name), '\s+', ' ', 'g'));
    if fixed <> r.name then
      begin
        update wo_masters set name = fixed where id = r.id;
      exception when unique_violation then
        null;  -- the same name already exists (after capitals and spacing): keep the old row as it is
      end;
    end if;
  end loop;
end $$;
