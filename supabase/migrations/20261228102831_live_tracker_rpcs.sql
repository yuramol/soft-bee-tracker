-- migration: live tracker rpcs, direct-write guard, and billed duration cap
-- purpose: make start / pause / resume / finish / discard / restart atomic so the
--   website and extension cannot race into two active timers or invalid transitions,
--   and make those rpcs the only way a signed-in user changes live columns.
--   rls alone still lets a signed-in user write is_live, live_status,
--   live_duration_minutes, and start_live_date through postgrest. that write waits
--   out the row lock, then overwrites the transition the rpc just committed. the
--   partial unique index only stops a second active timer.
--   an update policy cannot compare the previous live columns: reading public.trackers
--   from a trackers policy recurses. a before trigger sees old and new, same as
--   guard_tracker_invoice_id.
-- affected objects:
--   - precondition check: no user has more than one active live timer
--   - unique index public.trackers_one_active_live_per_user_idx
--   - private.live_banked_minutes(public.trackers, timestamptz, text)
--   - private.guard_tracker_write_live(); trigger guard_tracker_write_live on public.trackers
--   - public.start_live_tracker, pause_live_tracker, resume_live_tracker,
--     finish_live_tracker, discard_live_tracker, restart_live_tracker
-- special risks:
--   - the migration stops, changing nothing, while any user has more than one running
--     or paused timer. finishing them here would lose or guess tracked time, so each
--     user must finish or discard the extra timers first. pausing is not enough.
--   - signed-in inserts and updates that change live columns fail, and so does
--     deleting a running or paused timer. ordinary time entries, and edits that leave
--     the live columns as they are, still succeed. sessions with no user (seeds,
--     migrations, service role) stay trusted.
--   - the rpcs set transaction-local tracker.live_write around their own writes.
--     the data api cannot set that flag, and it does not survive the transaction,
--     so a pooled connection cannot keep the gate open.
--   - trigger name sorts after guard_tracker_review, so a reviewed row still fails
--     with the review lock.
--   - finish_live_tracker rejects a billed duration above the elapsed total with
--     tracker_live.duration_exceeds_elapsed. it may be shorter, and a run that rounds
--     to 0 minutes can still be saved as 1 minute, matching the client minimum.
--   - security invoker: rls still applies on the underlying table writes.

-- safety: read-only check. stop before any change if a user has several active timers.
do $$
declare
  duplicates text;
begin
  select string_agg(format('%s (%s timers)', d.user_id, d.active_count), ', ' order by d.user_id)
  into duplicates
  from (
    select t.user_id, count(*) as active_count
    from public.trackers t
    where t.is_live
      and t.live_status in ('start', 'pause')
    group by t.user_id
    having count(*) > 1
  ) d;

  if duplicates is not null then
    raise exception 'migration stopped: some users have more than one active live timer'
      using
        errcode = 'unique_violation',
        detail = format('user ids: %s', duplicates),
        hint = 'ask each user to finish or discard all timers except one (pausing is not enough), then run the migration again';
  end if;
end;
$$;

create unique index trackers_one_active_live_per_user_idx
  on public.trackers (user_id)
  where is_live and live_status in ('start', 'pause');

comment on index public.trackers_one_active_live_per_user_idx is
  'at most one running or paused live timer per user';

-- banked minutes: floor for pause, round for finish — matches src/lib/tracker/live-tracker.ts
create or replace function private.live_banked_minutes(
  tracker public.trackers,
  at_time timestamptz,
  round_mode text
)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  total_seconds integer;
begin
  total_seconds := tracker.live_duration_minutes * 60;

  if tracker.live_status = 'start' and tracker.start_live_date is not null then
    total_seconds := total_seconds
      + greatest(
          0,
          floor(extract(epoch from (at_time - tracker.start_live_date)))::integer
        );
  end if;

  if round_mode = 'round' then
    return round(total_seconds / 60.0)::integer;
  end if;

  return floor(total_seconds / 60.0)::integer;
end;
$$;

comment on function private.live_banked_minutes(public.trackers, timestamptz, text) is
  'elapsed live minutes: floor for pause, round for finish';

revoke all on function private.live_banked_minutes(public.trackers, timestamptz, text) from public, anon;
-- security invoker live rpcs call this helper as the signed-in user
grant execute on function private.live_banked_minutes(public.trackers, timestamptz, text) to authenticated;

-- security invoker: it only reads the caller's jwt and the row being written.
create or replace function private.guard_tracker_write_live()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if pg_catalog.current_setting('tracker.live_write', true) = 'true' then
    return coalesce(new, old);
  end if;

  -- seeds, migrations and sql sessions have no user
  if (select auth.uid()) is null then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    if old.is_live and old.live_status in ('start', 'pause') then
      raise exception 'live timer changes go through the live tracker functions'
        using errcode = 'check_violation', hint = 'tracker_live.direct_write';
    end if;

    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.is_live
      or new.live_status is not null
      or new.live_duration_minutes <> 0
      or new.start_live_date is not null then
      raise exception 'live timer changes go through the live tracker functions'
        using errcode = 'check_violation', hint = 'tracker_live.direct_write';
    end if;

    return new;
  end if;

  if new.is_live is distinct from old.is_live
    or new.live_status is distinct from old.live_status
    or new.live_duration_minutes is distinct from old.live_duration_minutes
    or new.start_live_date is distinct from old.start_live_date then
    raise exception 'live timer changes go through the live tracker functions'
      using errcode = 'check_violation', hint = 'tracker_live.direct_write';
  end if;

  return new;
end;
$$;

comment on function private.guard_tracker_write_live() is
  'before write trigger: signed-in users change live columns only through the live tracker rpcs';

revoke execute on function private.guard_tracker_write_live() from public, anon, authenticated;

create trigger guard_tracker_write_live
  before insert or update or delete on public.trackers
  for each row execute function private.guard_tracker_write_live();

comment on trigger guard_tracker_write_live on public.trackers is
  'rejects direct live-column writes; the live tracker rpcs set tracker.live_write';

-- the rpcs below set tracker.live_write around each live write.
-- security invoker: project membership and ownership still come from rls.

create or replace function public.start_live_tracker(
  target_project_id uuid,
  target_description text default null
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
  entry_date date := (started_at at time zone 'Etc/GMT-2')::date;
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

comment on function public.start_live_tracker(uuid, text) is
  'start a live timer; fails if the caller already has one active';

create or replace function public.pause_live_tracker(target_tracker_id uuid)
returns public.trackers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  locked public.trackers;
  updated public.trackers;
  banked integer;
  at_time timestamptz := pg_catalog.now();
begin
  if caller_id is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege', hint = 'tracker_live.auth_required';
  end if;

  select t.*
  into locked
  from public.trackers t
  where t.id = target_tracker_id
    and t.user_id = caller_id
    and t.is_live
    and t.live_status in ('start', 'pause')
  for update;

  if locked.id is null then
    raise exception 'this timer is no longer active'
      using errcode = 'no_data_found', hint = 'tracker_live.not_active';
  end if;

  if locked.live_status is distinct from 'start' then
    raise exception 'this timer is not running'
      using errcode = 'check_violation', hint = 'tracker_live.not_running';
  end if;

  banked := private.live_banked_minutes(locked, at_time, 'floor');

  perform pg_catalog.set_config('tracker.live_write', 'true', true);

  update public.trackers t
  set
    live_status = 'pause',
    live_duration_minutes = banked,
    start_live_date = null
  where t.id = locked.id
  returning * into updated;

  perform pg_catalog.set_config('tracker.live_write', 'false', true);

  return updated;
end;
$$;

comment on function public.pause_live_tracker(uuid) is
  'pause a running live timer after locking the row';

create or replace function public.resume_live_tracker(target_tracker_id uuid)
returns public.trackers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  locked public.trackers;
  updated public.trackers;
  at_time timestamptz := pg_catalog.now();
begin
  if caller_id is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege', hint = 'tracker_live.auth_required';
  end if;

  select t.*
  into locked
  from public.trackers t
  where t.id = target_tracker_id
    and t.user_id = caller_id
    and t.is_live
    and t.live_status in ('start', 'pause')
  for update;

  if locked.id is null then
    raise exception 'this timer is no longer active'
      using errcode = 'no_data_found', hint = 'tracker_live.not_active';
  end if;

  if locked.live_status is distinct from 'pause' then
    raise exception 'this timer is not paused'
      using errcode = 'check_violation', hint = 'tracker_live.not_paused';
  end if;

  perform pg_catalog.set_config('tracker.live_write', 'true', true);

  update public.trackers t
  set
    live_status = 'start',
    start_live_date = at_time
  where t.id = locked.id
  returning * into updated;

  perform pg_catalog.set_config('tracker.live_write', 'false', true);

  return updated;
end;
$$;

comment on function public.resume_live_tracker(uuid) is
  'resume a paused live timer after locking the row';

create or replace function public.finish_live_tracker(
  target_tracker_id uuid,
  target_project_id uuid,
  target_date date,
  target_description text,
  target_duration_minutes integer
)
returns public.trackers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  locked public.trackers;
  updated public.trackers;
  banked integer;
  at_time timestamptz := pg_catalog.now();
begin
  if caller_id is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege', hint = 'tracker_live.auth_required';
  end if;

  if target_description is not null and char_length(target_description) > 500 then
    raise exception 'description can be at most 500 characters'
      using errcode = 'check_violation', hint = 'tracker_live.description_too_long';
  end if;

  if target_duration_minutes is null
    or target_duration_minutes <= 0
    or target_duration_minutes > 24 * 60 then
    raise exception 'duration must be between 1 and 1440 minutes'
      using errcode = 'check_violation', hint = 'tracker_live.invalid_duration';
  end if;

  select t.*
  into locked
  from public.trackers t
  where t.id = target_tracker_id
    and t.user_id = caller_id
    and t.is_live
    and t.live_status in ('start', 'pause')
  for update;

  if locked.id is null then
    raise exception 'this timer is no longer active'
      using errcode = 'no_data_found', hint = 'tracker_live.not_active';
  end if;

  banked := private.live_banked_minutes(locked, at_time, 'round');

  -- the caller confirms the billed minutes and may shorten them. they cannot
  -- bill more than the timer has run. a run under 30 seconds rounds to 0, and
  -- the saved entry still allows the 1 minute minimum.
  if target_duration_minutes > greatest(banked, 1) then
    raise exception 'duration cannot be longer than the elapsed timer'
      using errcode = 'check_violation', hint = 'tracker_live.duration_exceeds_elapsed';
  end if;

  perform pg_catalog.set_config('tracker.live_write', 'true', true);

  update public.trackers t
  set
    live_status = 'finish',
    live_duration_minutes = banked,
    start_live_date = null,
    project_id = target_project_id,
    date = target_date,
    description = nullif(btrim(coalesce(target_description, '')), ''),
    duration_minutes = target_duration_minutes
  where t.id = locked.id
  returning * into updated;

  perform pg_catalog.set_config('tracker.live_write', 'false', true);

  return updated;
end;
$$;

comment on function public.finish_live_tracker(uuid, uuid, date, text, integer) is
  'stop a live timer and save a confirmed duration that does not exceed the elapsed time';

create or replace function public.discard_live_tracker(target_tracker_id uuid)
returns public.trackers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  locked public.trackers;
  updated public.trackers;
begin
  if caller_id is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege', hint = 'tracker_live.auth_required';
  end if;

  select t.*
  into locked
  from public.trackers t
  where t.id = target_tracker_id
    and t.user_id = caller_id
    and t.is_live
    and t.live_status in ('start', 'pause')
  for update;

  if locked.id is null then
    raise exception 'this timer is no longer active'
      using errcode = 'no_data_found', hint = 'tracker_live.not_active';
  end if;

  perform pg_catalog.set_config('tracker.live_write', 'true', true);

  -- continued entry: keep the saved duration, drop time since resume
  if locked.duration_minutes > 0 then
    update public.trackers t
    set
      live_status = 'finish',
      live_duration_minutes = locked.duration_minutes,
      start_live_date = null
    where t.id = locked.id
    returning * into updated;

    perform pg_catalog.set_config('tracker.live_write', 'false', true);
    return updated;
  end if;

  delete from public.trackers t
  where t.id = locked.id;

  perform pg_catalog.set_config('tracker.live_write', 'false', true);
  return locked;
end;
$$;

comment on function public.discard_live_tracker(uuid) is
  'discard a live timer; deletes a brand-new timer, otherwise restores the saved duration';

create or replace function public.restart_live_tracker(target_tracker_id uuid)
returns public.trackers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  target public.trackers;
  active_id uuid;
  updated public.trackers;
  at_time timestamptz := pg_catalog.now();
begin
  if caller_id is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege', hint = 'tracker_live.auth_required';
  end if;

  select t.*
  into target
  from public.trackers t
  where t.id = target_tracker_id
    and t.user_id = caller_id
  for update;

  if target.id is null then
    raise exception 'this timer is no longer active'
      using errcode = 'no_data_found', hint = 'tracker_live.not_active';
  end if;

  -- running and paused rows keep elapsed time in live_duration_minutes and start_live_date.
  -- copying duration_minutes and resetting the start would drop that banked time.
  if target.live_status in ('start', 'pause') then
    raise exception 'only a finished entry can be continued'
      using errcode = 'check_violation', hint = 'tracker_live.not_finished';
  end if;

  select t.id
  into active_id
  from public.trackers t
  where t.user_id = caller_id
    and t.is_live
    and t.live_status in ('start', 'pause')
    and t.id is distinct from target_tracker_id
  order by t.created_at desc
  limit 1
  for update;

  if active_id is not null then
    raise exception 'stop the running timer first'
      using errcode = 'unique_violation', hint = 'tracker_live.already_active';
  end if;

  begin
    perform pg_catalog.set_config('tracker.live_write', 'true', true);

    update public.trackers t
    set
      is_live = true,
      live_status = 'start',
      live_duration_minutes = target.duration_minutes,
      start_live_date = at_time
    where t.id = target.id
    returning * into updated;

    perform pg_catalog.set_config('tracker.live_write', 'false', true);
  exception
    when unique_violation then
      raise exception 'stop the running timer first'
        using errcode = 'unique_violation', hint = 'tracker_live.already_active';
  end;

  return updated;
end;
$$;

comment on function public.restart_live_tracker(uuid) is
  'continue a finished or saved entry as a live timer; fails if that row is still running or paused, or if another timer is already active';

revoke all on function public.start_live_tracker(uuid, text) from public, anon;
revoke all on function public.pause_live_tracker(uuid) from public, anon;
revoke all on function public.resume_live_tracker(uuid) from public, anon;
revoke all on function public.finish_live_tracker(uuid, uuid, date, text, integer) from public, anon;
revoke all on function public.discard_live_tracker(uuid) from public, anon;
revoke all on function public.restart_live_tracker(uuid) from public, anon;

grant execute on function public.start_live_tracker(uuid, text) to authenticated;
grant execute on function public.pause_live_tracker(uuid) to authenticated;
grant execute on function public.resume_live_tracker(uuid) to authenticated;
grant execute on function public.finish_live_tracker(uuid, uuid, date, text, integer) to authenticated;
grant execute on function public.discard_live_tracker(uuid) to authenticated;
grant execute on function public.restart_live_tracker(uuid) to authenticated;
