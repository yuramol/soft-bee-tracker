-- migration: start a live timer on the caller's own calendar day
-- purpose: start_live_tracker always dated the entry in fixed utc+2, while the calendar
--   and manual entries use the day on the user's device. in kyiv in summer (utc+3) a timer
--   started between 00:00 and 01:00 was saved on the day before. the clients now send
--   their local date.
-- affected objects: function public.start_live_tracker(uuid, text), replaced by
--   public.start_live_tracker(uuid, text, date)
-- special risks:
--   - apply this before deploying clients that send target_date; the old function rejects it.
--   - clients that do not send target_date still work and keep the utc+2 day.
--   - target_date is trusted like the date in finish_live_tracker and manual entries. the
--     closed-month guard still applies to it.
--   - no data changes; existing entries keep their date.

-- safety: drops only the function, no data. adding a parameter creates an overload, and
-- keeping both would make calls without target_date ambiguous. it is recreated below in
-- the same transaction.
drop function public.start_live_tracker(uuid, text);

-- security invoker: project membership and ownership still come from rls.
create function public.start_live_tracker(
  target_project_id uuid,
  target_description text default null,
  target_date date default null
)
returns public.trackers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  active_id uuid;
  started_at timestamptz := pg_catalog.now();
  -- the caller's own calendar day. clients that do not send it get the company day (utc+2)
  entry_date date := coalesce(target_date, (started_at at time zone 'Etc/GMT-2')::date);
  created public.trackers;
begin
  if caller_id is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege', hint = 'tracker_live.auth_required';
  end if;

  if target_description is not null and char_length(target_description) > 500 then
    raise exception 'description can be at most 500 characters'
      using errcode = 'check_violation', hint = 'tracker_live.description_too_long';
  end if;

  -- lock any existing active timer for this user before insert
  select t.id
  into active_id
  from public.trackers t
  where t.user_id = caller_id
    and t.is_live
    and t.live_status in ('start', 'pause')
  order by t.created_at desc
  limit 1
  for update;

  if active_id is not null then
    raise exception 'stop the running timer first'
      using errcode = 'unique_violation', hint = 'tracker_live.already_active';
  end if;

  begin
    -- transaction-local: cleared on commit, rollback, and when this subtransaction aborts
    perform pg_catalog.set_config('tracker.live_write', 'true', true);

    insert into public.trackers (
      date,
      description,
      duration_minutes,
      project_id,
      user_id,
      is_live,
      live_status,
      live_duration_minutes,
      start_live_date
    )
    values (
      entry_date,
      nullif(btrim(target_description), ''),
      0,
      target_project_id,
      caller_id,
      true,
      'start',
      0,
      started_at
    )
    returning * into created;

    perform pg_catalog.set_config('tracker.live_write', 'false', true);
  exception
    when unique_violation then
      raise exception 'stop the running timer first'
        using errcode = 'unique_violation', hint = 'tracker_live.already_active';
  end;

  return created;
end;
$$;

comment on function public.start_live_tracker(uuid, text, date) is
  'start a live timer on the given local date; fails if the caller already has one active';

revoke all on function public.start_live_tracker(uuid, text, date) from public, anon;
grant execute on function public.start_live_tracker(uuid, text, date) to authenticated;
