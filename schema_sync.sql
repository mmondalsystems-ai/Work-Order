-- ============================================================================
-- WO Approval Tracker - live Google Sheet <-> Supabase sync
--
-- Run this whole file once in the Supabase SQL Editor, AFTER schema.sql.
-- Safe to run again: every statement uses "if not exists" / "or replace".
--
-- What it adds
--   1. updated_at triggers, so the sheet can ask "what changed since ..."
--   2. wo_flat_request / wo_flat_labour: one WO as flat JSON, using the SAME key names as the
--      Apps Script field list (woAppFields_):  project, validTill, approval.planned, highrise.woNo ...
--   3. wo_changes_since(): Supabase -> Sheet pull (requests, their labour lines, app-added masters)
--   4. wo_push_row():      Sheet -> Supabase push of backend edits (planned dates, approvers ...)
--   5. wo_import_row():    one-time import of WOs that already exist in the sheet (never overwrites)
--
-- Timestamps are exchanged as 'YYYY-MM-DD HH24:MI:SS' in Asia/Kolkata time.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. updated_at tracking
-- ---------------------------------------------------------------------------
create or replace function wo_touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists wo_requests_touch on wo_requests;
create trigger wo_requests_touch before update on wo_requests
  for each row execute function wo_touch_updated_at();

drop trigger if exists wo_request_stages_touch on wo_request_stages;
create trigger wo_request_stages_touch before update on wo_request_stages
  for each row execute function wo_touch_updated_at();

drop trigger if exists wo_labour_touch on wo_labour;
create trigger wo_labour_touch before update on wo_labour
  for each row execute function wo_touch_updated_at();

-- A stage or labour change (including a deleted labour line) also marks its WO as changed.
create or replace function wo_child_bump_request() returns trigger
language plpgsql as $$
begin
  update wo_requests set updated_at = clock_timestamp()
   where wo_id = case when tg_op = 'DELETE' then old.wo_id else new.wo_id end;
  return null;
end;
$$;

drop trigger if exists wo_request_stages_bump on wo_request_stages;
create trigger wo_request_stages_bump after insert or update or delete on wo_request_stages
  for each row execute function wo_child_bump_request();

drop trigger if exists wo_labour_bump on wo_labour;
create trigger wo_labour_bump after insert or update or delete on wo_labour
  for each row execute function wo_child_bump_request();

-- ---------------------------------------------------------------------------
-- 2. Helpers + one WO as flat JSON
-- ---------------------------------------------------------------------------
create or replace function wo_ts(t timestamptz) returns text
language sql stable as $$
  select to_char(t at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS')
$$;

create or replace function wo_parse_ts(v text) returns timestamptz
language sql stable as $$
  select case when btrim(coalesce(v, '')) = '' then null
              else (btrim(v)::timestamp) at time zone 'Asia/Kolkata' end
$$;

-- The status word that means "done" for a stage.
create or replace function wo_done_word(p_stage text) returns text
language sql immutable as $$
  select case when p_stage in ('approval', 'approval2') then 'Approved' else 'Done' end
$$;

create or replace function wo_flat_request(p_wo_id integer) returns jsonb
language sql stable as $$
  select jsonb_build_object(
           'srNo', r.sr_no,
           'woId', r.wo_id,
           'labourId', r.labour_id,
           'project', r.project,
           'materialType', r.material_type,
           'variety', r.variety,
           'type', r.wo_type,
           'contractor', r.contractor,
           'pointOfUsage', r.point_of_usage,
           'advancePct', trim_scale(r.advance_pct)::text || '%',
           'leadTime', r.lead_time,
           'taskName', r.task_name,
           'paymentTerms', r.payment_terms,
           'validTill', to_char(r.valid_till, 'YYYY-MM-DD'),
           'tds', r.tds,
           'advanceRequired', r.advance_required,
           'amount', r.amount,
           'entryDone', case when r.entry_done then 'Yes' else '' end,
           'entryDoneBy', r.entry_done_by,
           'entryDoneAt', wo_ts(r.entry_done_at),
           'status', r.status,
           'cancelled', case when r.cancelled then 'Yes' else 'No' end,
           'cancelledBy', r.cancelled_by,
           'cancelledAt', wo_ts(r.cancelled_at),
           'cancelReason', r.cancel_reason,
           'raisedBy', r.raised_by,
           'userEmail', r.user_email,
           'remarks', r.remarks,
           'entryTimestamp', wo_ts(r.entry_timestamp)
         )
         || coalesce((
              select jsonb_object_agg(x.k, x.v)
              from (
                select s.stage_key || '.approver' as k, to_jsonb(s.approver) as v from wo_request_stages s where s.wo_id = r.wo_id
                union all
                select s.stage_key || '.planned', to_jsonb(wo_ts(s.planned_at)) from wo_request_stages s where s.wo_id = r.wo_id
                union all
                select s.stage_key || '.actual', to_jsonb(wo_ts(s.actual_at)) from wo_request_stages s where s.wo_id = r.wo_id
                union all
                select s.stage_key || '.delay', to_jsonb(s.delay_days) from wo_request_stages s where s.wo_id = r.wo_id
                union all
                select s.stage_key || '.status', to_jsonb(s.status) from wo_request_stages s where s.wo_id = r.wo_id
                union all
                select s.stage_key || '.approvedBy', to_jsonb(s.approved_by) from wo_request_stages s where s.wo_id = r.wo_id
                union all
                select s.stage_key || '.' || e.key, e.value from wo_request_stages s, jsonb_each(s.extras) e where s.wo_id = r.wo_id
              ) x
            ), '{}'::jsonb)
  from wo_requests r
  where r.wo_id = p_wo_id;
$$;

-- The labour lines of one WO, keyed like the Labour Entry sheet columns.
create or replace function wo_flat_labour(p_wo_id integer) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'srNo', l.sr_no, 'labourId', l.labour_id, 'woId', l.wo_id, 'labour', l.labour, 'uom', l.uom,
           'qty', l.qty, 'newLabour', l.new_labour, 'remarks', l.remarks, 'rate', l.rate, 'base', l.base_amount, 'gst', l.gst,
           'tax', l.tax_amount, 'total', l.total_amount, 'taskAllocation', l.task_allocation,
           'finalName', l.final_name, 'enteredBy', l.entered_by, 'entryDate', wo_ts(l.entry_date)
         ) order by l.sr_no), '[]'::jsonb)
  from wo_labour l
  where l.wo_id = p_wo_id;
$$;

-- ---------------------------------------------------------------------------
-- 3. Supabase -> Sheet: everything that changed since a point in time
--
--   p_since NULL  = full pull, paged by WO ID (p_after / p_limit)
--   p_since given = incremental pull; a 10 second overlap is included on purpose
--                   (the sheet writer is idempotent, so repeats are harmless)
--
-- Returns { now, requests: [flat], labour: {"<woId>": [lines]}, masters: [{master, name, added_by, added_at}],
--           last_wo, more }
-- Store "now" as the next p_since (pass the string back unchanged).
-- ---------------------------------------------------------------------------
create or replace function wo_changes_since(
  p_since text default null,
  p_after integer default 0,
  p_limit integer default 100
) returns jsonb
language plpgsql stable as $$
declare
  v_since timestamptz;
  ids integer[];
  v_more boolean := false;
  v_now text := clock_timestamp()::text;
begin
  if p_since is null or btrim(p_since) = '' then
    select coalesce(array_agg(wo_id order by wo_id), '{}') into ids
      from (select wo_id from wo_requests where wo_id > p_after order by wo_id limit p_limit + 1) q;
    if coalesce(array_length(ids, 1), 0) > p_limit then
      v_more := true;
      ids := ids[1:p_limit];
    end if;
  else
    v_since := p_since::timestamptz - interval '10 seconds';
    select coalesce(array_agg(wo_id order by wo_id), '{}') into ids
      from wo_requests where updated_at >= v_since;
  end if;

  return jsonb_build_object(
    'now', v_now,
    'more', v_more,
    'last_wo', coalesce(ids[array_length(ids, 1)], p_after),
    'requests', coalesce((select jsonb_agg(wo_flat_request(i) order by i) from unnest(ids) i), '[]'::jsonb),
    'labour', coalesce((select jsonb_object_agg(i::text, wo_flat_labour(i)) from unnest(ids) i), '{}'::jsonb),
    'masters', coalesce((
        select jsonb_agg(jsonb_build_object('master', m.master, 'name', m.name, 'added_by', m.added_by,
                                            'added_at', wo_ts(m.added_on)) order by m.id)
          from wo_masters m
         where m.source = 'app' and (p_since is null or btrim(p_since) = '' or m.updated_at >= v_since)
      ), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Sheet -> Supabase: backend edits of one WO row
--
-- p_changes is { "<flat key>": "<new value as text>" }.
-- Editable: project, materialType, variety, contractor, pointOfUsage, leadTime, taskName, paymentTerms,
--           validTill, tds, remarks, raisedBy, cancelled*, entryDone*, and for every stage that applies to
--           the WO: <stage>.approver / planned / actual / delay / status / approvedBy, highrise.woNo, file.link.
-- Not editable here (owned by the app): srNo, woId, labourId, type, advancePct, advanceRequired, amount,
--           status (derived from the stages), userEmail, entryTimestamp.
-- Returns { ok, applied: [keys], errors: [{key, message}] }.
-- ---------------------------------------------------------------------------
create or replace function wo_apply_stage_field(p_wo_id integer, p_stage text, p_field text, p_val text)
returns void language plpgsql as $$
begin
  if not exists (select 1 from wo_request_stages where wo_id = p_wo_id and stage_key = p_stage) then
    raise exception 'The stage "%" does not apply to this WO', p_stage;
  end if;
  if p_field = 'approver' then
    update wo_request_stages set approver = btrim(coalesce(p_val, '')) where wo_id = p_wo_id and stage_key = p_stage;
  elsif p_field = 'planned' then
    update wo_request_stages set planned_at = wo_parse_ts(p_val) where wo_id = p_wo_id and stage_key = p_stage;
  elsif p_field = 'actual' then
    update wo_request_stages set actual_at = wo_parse_ts(p_val) where wo_id = p_wo_id and stage_key = p_stage;
  elsif p_field = 'delay' then
    update wo_request_stages set delay_days = nullif(btrim(coalesce(p_val, '')), '')::numeric where wo_id = p_wo_id and stage_key = p_stage;
  elsif p_field = 'status' then
    if coalesce(btrim(p_val), '') = '' then p_val := 'Not Done'; end if;
    if p_val not in ('Not Done', wo_done_word(p_stage)) then
      raise exception 'Status must be "Not Done" or "%"', wo_done_word(p_stage);
    end if;
    update wo_request_stages set status = p_val where wo_id = p_wo_id and stage_key = p_stage;
  elsif p_field = 'approvedBy' then
    update wo_request_stages set approved_by = btrim(coalesce(p_val, '')) where wo_id = p_wo_id and stage_key = p_stage;
  elsif (p_stage = 'highrise' and p_field in ('woNo', 'link')) then
    update wo_request_stages set extras = jsonb_set(extras, array[p_field], to_jsonb(btrim(coalesce(p_val, ''))))
     where wo_id = p_wo_id and stage_key = p_stage;
  else
    raise exception 'This column is not editable';
  end if;
end;
$$;

create or replace function wo_recompute_status(p_wo_id integer) returns void
language sql as $$
  update wo_requests r set status =
    case when exists (select 1 from wo_request_stages s where s.wo_id = r.wo_id)
          and not exists (select 1 from wo_request_stages s
                           where s.wo_id = r.wo_id and s.status <> wo_done_word(s.stage_key))
         then 'Done' else 'Not Done' end
  where r.wo_id = p_wo_id;
$$;

create or replace function wo_push_row(p_wo_id integer, p_changes jsonb) returns jsonb
language plpgsql as $$
declare
  k text; v text;
  applied jsonb := '[]'::jsonb;
  errors  jsonb := '[]'::jsonb;
begin
  perform 1 from wo_requests where wo_id = p_wo_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'applied', applied,
      'errors', jsonb_build_array(jsonb_build_object('key', 'woId', 'message', 'WO ' || p_wo_id || ' is not in Supabase')));
  end if;

  for k, v in select key, value from jsonb_each_text(p_changes) loop
    begin
      if position('.' in k) > 0 then
        -- an empty cell of a stage that does not apply to this WO is simply ignored
        if btrim(coalesce(v, '')) = '' and not exists (
             select 1 from wo_request_stages where wo_id = p_wo_id and stage_key = split_part(k, '.', 1)) then
          continue;
        end if;
        perform wo_apply_stage_field(p_wo_id, split_part(k, '.', 1), split_part(k, '.', 2), v);
      elsif k = 'project'        then update wo_requests set project = btrim(v) where wo_id = p_wo_id;
      elsif k = 'materialType'   then update wo_requests set material_type = btrim(v) where wo_id = p_wo_id;
      elsif k = 'variety'        then update wo_requests set variety = btrim(v) where wo_id = p_wo_id;
      elsif k = 'contractor'     then update wo_requests set contractor = btrim(v) where wo_id = p_wo_id;
      elsif k = 'pointOfUsage'   then update wo_requests set point_of_usage = btrim(v) where wo_id = p_wo_id;
      elsif k = 'leadTime'       then update wo_requests set lead_time = btrim(v) where wo_id = p_wo_id;
      elsif k = 'taskName'       then update wo_requests set task_name = btrim(v) where wo_id = p_wo_id;
      elsif k = 'paymentTerms'   then update wo_requests set payment_terms = btrim(v) where wo_id = p_wo_id;
      elsif k = 'validTill'      then update wo_requests set valid_till = nullif(btrim(v), '')::date where wo_id = p_wo_id;
      elsif k = 'tds'            then update wo_requests set tds = btrim(v) where wo_id = p_wo_id;
      elsif k = 'remarks'        then update wo_requests set remarks = btrim(v) where wo_id = p_wo_id;
      elsif k = 'raisedBy'       then update wo_requests set raised_by = btrim(v) where wo_id = p_wo_id;
      elsif k = 'cancelled'      then update wo_requests set cancelled = (lower(btrim(v)) = 'yes') where wo_id = p_wo_id;
      elsif k = 'cancelledBy'    then update wo_requests set cancelled_by = btrim(v) where wo_id = p_wo_id;
      elsif k = 'cancelledAt'    then update wo_requests set cancelled_at = wo_parse_ts(v) where wo_id = p_wo_id;
      elsif k = 'cancelReason'   then update wo_requests set cancel_reason = btrim(v) where wo_id = p_wo_id;
      elsif k = 'entryDone'      then update wo_requests set entry_done = (lower(btrim(v)) = 'yes') where wo_id = p_wo_id;
      elsif k = 'entryDoneBy'    then update wo_requests set entry_done_by = btrim(v) where wo_id = p_wo_id;
      elsif k = 'entryDoneAt'    then update wo_requests set entry_done_at = wo_parse_ts(v) where wo_id = p_wo_id;
      else
        raise exception 'This column is controlled by the app and cannot be edited from the sheet';
      end if;
      applied := applied || to_jsonb(k);
    exception when others then
      errors := errors || jsonb_build_object('key', k, 'message', sqlerrm);
    end;
  end loop;

  perform wo_recompute_status(p_wo_id);
  return jsonb_build_object('ok', jsonb_array_length(errors) = 0, 'applied', applied, 'errors', errors);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. One-time import of a WO (and its labour lines) that already exists in the sheet.
--    p = { request: {flat WO}, labour: [{flat labour line}] }
--    A WO that is already in Supabase is skipped, never overwritten.
-- ---------------------------------------------------------------------------
create or replace function wo_import_row(p jsonb) returns jsonb
language plpgsql as $$
declare
  f jsonb := p -> 'request';
  wid integer := nullif(f ->> 'woId', '')::integer;
  k text; v text; l jsonb; n integer := 0;
begin
  if wid is null then
    return jsonb_build_object('ok', false, 'error', 'WO ID is missing');
  end if;
  if exists (select 1 from wo_requests where wo_id = wid) then
    return jsonb_build_object('ok', true, 'skipped', true);
  end if;

  insert into wo_requests (wo_id, sr_no, labour_id, project, material_type, variety, wo_type, contractor,
      point_of_usage, advance_pct, lead_time, task_name, payment_terms, valid_till, tds, advance_required,
      amount, entry_done, entry_done_by, entry_done_at, status, cancelled, cancelled_by, cancelled_at,
      cancel_reason, raised_by, user_email, remarks, entry_timestamp)
  values (wid, coalesce(nullif(f ->> 'srNo', '')::integer, wid), nullif(f ->> 'labourId', '')::integer,
      coalesce(f ->> 'project', ''), coalesce(f ->> 'materialType', ''), coalesce(f ->> 'variety', ''),
      coalesce(f ->> 'type', ''), coalesce(f ->> 'contractor', ''), coalesce(f ->> 'pointOfUsage', ''),
      coalesce(nullif(replace(coalesce(f ->> 'advancePct', ''), '%', ''), '')::numeric, 0),
      coalesce(f ->> 'leadTime', ''), coalesce(f ->> 'taskName', ''), coalesce(f ->> 'paymentTerms', ''),
      nullif(f ->> 'validTill', '')::date, coalesce(f ->> 'tds', ''),
      case when coalesce(f ->> 'advanceRequired', '') = 'Yes' then 'Yes' else 'No' end,
      coalesce(nullif(f ->> 'amount', '')::numeric, 0),
      lower(coalesce(f ->> 'entryDone', '')) = 'yes', coalesce(f ->> 'entryDoneBy', ''), wo_parse_ts(f ->> 'entryDoneAt'),
      case when f ->> 'status' = 'Done' then 'Done' else 'Not Done' end,
      lower(coalesce(f ->> 'cancelled', '')) = 'yes', coalesce(f ->> 'cancelledBy', ''), wo_parse_ts(f ->> 'cancelledAt'),
      coalesce(f ->> 'cancelReason', ''), coalesce(f ->> 'raisedBy', ''), lower(coalesce(f ->> 'userEmail', '')),
      coalesce(f ->> 'remarks', ''), coalesce(wo_parse_ts(f ->> 'entryTimestamp'), now()));

  -- a stage row for every stage that has any value in the sheet
  insert into wo_request_stages (wo_id, stage_key, status)
  select wid, split_part(e.key, '.', 1), 'Not Done'
    from jsonb_each_text(f) e
   where position('.' in e.key) > 0 and btrim(coalesce(e.value, '')) <> ''
   group by 2
  on conflict do nothing;

  for k, v in select key, value from jsonb_each_text(f) where position('.' in key) > 0 loop
    if btrim(coalesce(v, '')) <> '' then
      begin
        perform wo_apply_stage_field(wid, split_part(k, '.', 1), split_part(k, '.', 2), v);
      exception when others then null;  -- an unknown column of the sheet is simply not imported
      end;
    end if;
  end loop;

  for l in select * from jsonb_array_elements(coalesce(p -> 'labour', '[]'::jsonb)) loop
    insert into wo_labour (sr_no, labour_id, wo_id, labour, uom, qty, new_labour, remarks, rate, base_amount, gst,
        tax_amount, total_amount, task_allocation, final_name, entered_by, entry_date)
    values ((l ->> 'srNo')::integer, coalesce(nullif(l ->> 'labourId', '')::integer, 0), wid,
        coalesce(l ->> 'labour', ''), coalesce(l ->> 'uom', ''), coalesce(nullif(l ->> 'qty', '')::numeric, 0),
        coalesce(l ->> 'newLabour', ''), coalesce(l ->> 'remarks', ''), coalesce(nullif(l ->> 'rate', '')::numeric, 0),
        coalesce(nullif(l ->> 'base', '')::numeric, 0), coalesce(nullif(l ->> 'gst', '')::numeric, 0),
        coalesce(nullif(l ->> 'tax', '')::numeric, 0), coalesce(nullif(l ->> 'total', '')::numeric, 0),
        coalesce(l ->> 'taskAllocation', ''), coalesce(l ->> 'finalName', ''), coalesce(l ->> 'enteredBy', ''),
        coalesce(wo_parse_ts(l ->> 'entryDate'), now()))
    on conflict (sr_no) do nothing;
    n := n + 1;
  end loop;

  return jsonb_build_object('ok', true, 'skipped', false, 'labour', n);
end;
$$;

-- ---------------------------------------------------------------------------
-- Only the service_role key (used by Apps Script) may call these functions.
-- ---------------------------------------------------------------------------
revoke all on function wo_flat_request(integer) from public;
revoke all on function wo_flat_labour(integer) from public;
revoke all on function wo_changes_since(text, integer, integer) from public;
revoke all on function wo_apply_stage_field(integer, text, text, text) from public;
revoke all on function wo_recompute_status(integer) from public;
revoke all on function wo_push_row(integer, jsonb) from public;
revoke all on function wo_import_row(jsonb) from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function wo_flat_request(integer) from %I', r);
      execute format('revoke all on function wo_flat_labour(integer) from %I', r);
      execute format('revoke all on function wo_changes_since(text, integer, integer) from %I', r);
      execute format('revoke all on function wo_apply_stage_field(integer, text, text, text) from %I', r);
      execute format('revoke all on function wo_recompute_status(integer) from %I', r);
      execute format('revoke all on function wo_push_row(integer, jsonb) from %I', r);
      execute format('revoke all on function wo_import_row(jsonb) from %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function wo_flat_request(integer) to service_role;
    grant execute on function wo_flat_labour(integer) to service_role;
    grant execute on function wo_changes_since(text, integer, integer) to service_role;
    grant execute on function wo_apply_stage_field(integer, text, text, text) to service_role;
    grant execute on function wo_recompute_status(integer) to service_role;
    grant execute on function wo_push_row(integer, jsonb) to service_role;
    grant execute on function wo_import_row(jsonb) to service_role;
  end if;
end;
$$;
