-- Run once in the Supabase SQL Editor (safe to run again).
-- 1) Labour: "Remarks OR New Labour Creation" becomes "New Labour Creation" (new_labour); "remarks" is now a real note.
-- 2) The Link moves from the WO File Stage to the WO Prepare in Highrise Stage.
begin;

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_name = 'wo_labour' and column_name = 'new_labour') then
    alter table wo_labour add column new_labour text not null default '';
    update wo_labour set new_labour = remarks, remarks = '';      -- old typed names move to the new column
  end if;
end $$;

-- Link: copy from the file stage to the highrise stage (only where highrise has no link yet), then remove it from file.
update wo_request_stages h
   set extras = coalesce(h.extras, '{}'::jsonb) || jsonb_build_object('link', f.extras -> 'link')
  from wo_request_stages f
 where h.wo_id = f.wo_id and h.stage_key = 'highrise' and f.stage_key = 'file'
   and f.extras ? 'link' and not (coalesce(h.extras, '{}'::jsonb) ? 'link');
update wo_request_stages set extras = extras - 'link' where stage_key = 'file' and extras ? 'link';

commit;
