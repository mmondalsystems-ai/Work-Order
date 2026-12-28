-- Instant Supabase -> Google Sheet signal.
-- Replace the URL below with your Apps Script web app URL including ?token=...
-- The request body is empty: no row data leaves the database, it is only a "pull now" ping.
-- Run in the Supabase SQL Editor AFTER schema.sql and schema_sync.sql.

create extension if not exists pg_net with schema extensions;

create or replace function public.wo_notify_sheet() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform net.http_post(
    url := 'PASTE_APPS_SCRIPT_EXEC_URL_WITH_TOKEN_HERE',
    body := '{}'::jsonb,
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 5000
  );
  return null;
exception when others then
  return null; -- a failed ping must never block a user's save; the 1-minute trigger catches up
end $$;

revoke all on function public.wo_notify_sheet() from public, anon, authenticated;

drop trigger if exists wo_notify_requests on wo_requests;
create trigger wo_notify_requests after insert or update on wo_requests
  for each statement execute function public.wo_notify_sheet();

drop trigger if exists wo_notify_stages on wo_request_stages;
create trigger wo_notify_stages after insert or update on wo_request_stages
  for each statement execute function public.wo_notify_sheet();

drop trigger if exists wo_notify_labour on wo_labour;
create trigger wo_notify_labour after insert or update or delete on wo_labour
  for each statement execute function public.wo_notify_sheet();

drop trigger if exists wo_notify_masters on wo_masters;
create trigger wo_notify_masters after insert on wo_masters
  for each statement execute function public.wo_notify_sheet();
