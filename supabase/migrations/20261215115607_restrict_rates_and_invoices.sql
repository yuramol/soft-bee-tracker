-- migration: restrict client rates and invoices to admins and the responsible manager
-- purpose: an invoice shows client rates, so it must have the same audience as the rates.
--   - only an admin or the current responsible person may change projects.manager_id.
--     until now any manager assigned to a project could name themselves responsible and
--     so read every client rate on it.
--   - client rates are readable by admins and the responsible manager only. members,
--     including assigned managers, no longer read their own rate.
--   - client rates are set directly in the database; api roles can no longer change them.
--   - invoices and invoice lines are readable, and invoices can be created, by admins and
--     the responsible manager only. assigned managers lose that access.
--   - create_invoice refuses a blocked account.
-- affected objects: function and trigger private.guard_project_transfer() on
--   public.projects; policies project_rates_select_visible, project_rates_update_management
--   (dropped), invoices_select_management, invoice_lines_select_management; the update grant
--   on public.project_rates.rate; function public.create_invoice(uuid, date, date).
-- special risks:
--   - access is only narrowed and no data changes. assigned managers can still edit every
--     other project field and manage members.
--   - a project whose responsible person was deleted (manager_id null) can only be given a
--     new one by an admin.
--   - create_invoice keeps its signature, grants and calculation; only the access check at
--     the top differs from 20261130231000_create_invoices.sql.

-- ---------------------------------------------------------------------------
-- projects: who may change the responsible person
-- ---------------------------------------------------------------------------

-- a trigger rather than rls: the update policy's with check sees only the new row, so it
-- cannot tell who was responsible before.
-- security invoker: it only reads the caller's jwt and the row being written.
create or replace function private.guard_project_transfer()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.manager_id is not distinct from old.manager_id then
    return new;
  end if;

  -- service role and sql sessions have no user; they are trusted (seeds, maintenance, and
  -- the manager_id fk that clears the column when a user is deleted)
  if (select auth.uid()) is null then
    return new;
  end if;

  if (select private.is_admin()) or old.manager_id = (select auth.uid()) then
    return new;
  end if;

  raise exception 'Only an admin or the project''s responsible manager can change who is responsible for it.'
    using errcode = 'insufficient_privilege', hint = 'project.transfer_denied';
end;
$$;

comment on function private.guard_project_transfer() is
  'before update trigger: only an admin or the current responsible person may change projects.manager_id';

revoke execute on function private.guard_project_transfer() from public, anon, authenticated;

create trigger guard_project_transfer
  before update of manager_id on public.projects
  for each row execute function private.guard_project_transfer();

-- ---------------------------------------------------------------------------
-- project_rates: admins and the responsible manager read, nobody writes through the api
-- ---------------------------------------------------------------------------

-- safety: replaces the select expression only, and narrows it. the own-rate branch is gone,
-- and a responsible person whose role is no longer manager or admin stops seeing rates.
drop policy "project_rates_select_visible" on public.project_rates;

create policy "project_rates_select_visible"
  on public.project_rates
  for select
  to authenticated
  using (
    (select private.is_admin())
    or (
      (select private.is_manager_or_admin())
      and project_id in (select private.responsible_project_ids())
    )
  );

-- safety: no app code writes rates. the policy let an assigned manager change their own
-- client rate. rows are still created and removed with the membership (security definer
-- trigger and fk cascade), which need neither this policy nor the grant.
drop policy "project_rates_update_management" on public.project_rates;

revoke update (rate) on table public.project_rates from authenticated;

-- ---------------------------------------------------------------------------
-- invoices: the same audience as client rates
-- ---------------------------------------------------------------------------

-- safety: both policies are replaced in place and only narrowed, from every manager on the
-- project to the responsible one
drop policy "invoices_select_management" on public.invoices;

create policy "invoices_select_management"
  on public.invoices
  for select
  to authenticated
  using (
    (select private.is_admin())
    or (
      (select private.is_manager_or_admin())
      and project_id in (select private.responsible_project_ids())
    )
  );

drop policy "invoice_lines_select_management" on public.invoice_lines;

create policy "invoice_lines_select_management"
  on public.invoice_lines
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.invoices i
      where i.id = invoice_id
        and (
          (select private.is_admin())
          or (
            (select private.is_manager_or_admin())
            and i.project_id in (select private.responsible_project_ids())
          )
        )
    )
  );

-- ---------------------------------------------------------------------------
-- create_invoice: the same access rule, and no blocked accounts
-- ---------------------------------------------------------------------------
-- security definer justification: unchanged. authenticated has no insert policy on
-- invoices or invoice_lines, and linking entries must pass the tracker guards.
create or replace function public.create_invoice(
  target_project_id uuid,
  period_start date,
  period_end date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id  uuid    := (select auth.uid());
  issue_dt   date;
  inv_id     uuid    := pg_catalog.gen_random_uuid();
  inv_number text;
  proj_name  text;
  client_nm  text;
  issuer_nm  text;
  issuer_em  text;
  entry_count   int;
  missing_names text;
  inv_total     numeric(12, 2);
  linked_count  int;
begin
  if caller_id is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege';
  end if;

  -- this function runs past rls, so the blocked-account gate every table has must be
  -- repeated here. a blocked user's token stays valid until it expires.
  if not coalesce((select private.is_secure()), false) then
    raise exception 'permission denied: this account cannot create invoices'
      using errcode = 'insufficient_privilege';
  end if;

  -- admin, or the manager responsible for the project: the same people who may read its
  -- client rates. a manager who is only assigned to the project is refused.
  if not (
    coalesce((select private.is_admin()), false)
    or (
      coalesce((select private.is_manager_or_admin()), false)
      and target_project_id in (select private.responsible_project_ids())
    )
  ) then
    raise exception 'permission denied: only admins and the project''s responsible manager may create invoices'
      using errcode = 'insufficient_privilege';
  end if;

  if period_start > period_end then
    raise exception 'period_start must not be later than period_end'
      using errcode = 'check_violation';
  end if;

  -- under read committed a concurrent invoice commits, then this where is
  -- evaluated again, so rows it just linked no longer match invoice_id is null.
  -- drop if exists would notice on every call; the table is only there after a
  -- previous call in this same transaction
  if to_regclass('pg_temp._invoice_entries') is not null then
    drop table pg_temp._invoice_entries;
  end if;

  create temp table _invoice_entries on commit drop as
  select t.id, t.user_id, t.duration_minutes
  from public.trackers t
  where t.project_id = target_project_id
    and t.status = 'approved'
    and t.invoice_id is null
    and t.date between period_start and period_end
    and t.duration_minutes > 0
    and not (t.is_live and t.live_status in ('start', 'pause'))
  for update;

  get diagnostics entry_count = row_count;

  -- plpgsql_check does not retain the temp table above (it is gone after commit).
  -- this string is a check-time column list and does nothing when the function runs.
  -- keep it after get diagnostics: perform would replace entry_count's row_count.
  perform 'PRAGMA:TABLE: pg_temp._invoice_entries(id uuid, user_id uuid, duration_minutes integer)';

  if entry_count = 0 then
    raise exception 'no approved time entries to invoice for this period'
      using errcode = 'no_data_found';
  end if;

  -- null (unset) and 0 (deliberately unpaid) are both not a client billing rate.
  -- a member has one project_rates row, created with the membership.
  select string_agg(missing.name, ', ' order by missing.name)
  into missing_names
  from (
    select distinct private.person_display_name(u.first_name, u.last_name, u.email) as name
    from pg_temp._invoice_entries e
    join public.users u on u.id = e.user_id
    where not exists (
      select 1
      from public.project_rates pr
      where pr.project_id = target_project_id
        and pr.user_id = e.user_id
        and pr.rate > 0
    )
  ) missing;

  if missing_names is not null then
    raise exception 'a client billing rate is missing for: %', missing_names
      using errcode = 'no_data_found';
  end if;

  select p.name, p.client
  into proj_name, client_nm
  from public.projects p
  where p.id = target_project_id;

  select private.person_display_name(u.first_name, u.last_name, u.email), u.email
  into issuer_nm, issuer_em
  from public.users u
  where u.id = caller_id;

  -- issue date uses the company timezone (UTC+2 = Etc/GMT-2)
  issue_dt   := (pg_catalog.now() at time zone 'Etc/GMT-2')::date;
  inv_number := 'INV-' || to_char(issue_dt, 'YYYY') || '-'
                || pg_catalog.lpad(pg_catalog.nextval('public.invoice_number_seq')::text, 4, '0');

  select coalesce(sum(pg_catalog.round(agg.total_minutes * pr.rate / 60, 2)), 0)
  into inv_total
  from (
    select e.user_id, sum(e.duration_minutes) as total_minutes
    from pg_temp._invoice_entries e
    group by e.user_id
  ) agg
  join public.project_rates pr
    on pr.project_id = target_project_id and pr.user_id = agg.user_id;

  perform pg_catalog.set_config('invoice.creating', 'true', true);

  insert into public.invoices (
    id, number, issue_date,
    project_id, project_name, client_name,
    period_start, period_end,
    issuer_id, issuer_name, issuer_email,
    currency, total
  ) values (
    inv_id, inv_number, issue_dt,
    target_project_id, proj_name, client_nm,
    period_start, period_end,
    caller_id, coalesce(issuer_nm, ''), coalesce(issuer_em, ''),
    'USD', inv_total
  );

  -- one line per developer: project_rates has a single client rate per member,
  -- snapshotted here so a later rate change does not rewrite the invoice.
  insert into public.invoice_lines (
    invoice_id, user_id, developer_name,
    minutes, hours, billing_rate, amount
  )
  select
    inv_id,
    agg.user_id,
    private.person_display_name(u.first_name, u.last_name, u.email),
    agg.total_minutes,
    pg_catalog.round(agg.total_minutes::numeric / 60, 4),
    pr.rate,
    pg_catalog.round(agg.total_minutes * pr.rate / 60, 2)
  from (
    select e.user_id, sum(e.duration_minutes)::integer as total_minutes
    from pg_temp._invoice_entries e
    group by e.user_id
  ) agg
  join public.users u on u.id = agg.user_id
  join public.project_rates pr
    on pr.project_id = target_project_id and pr.user_id = agg.user_id
  order by 3;

  update public.trackers
  set invoice_id = inv_id
  where id in (select id from pg_temp._invoice_entries)
    and invoice_id is null;

  get diagnostics linked_count = row_count;

  if linked_count <> entry_count then
    raise exception 'invoice link count mismatch: expected %, got %', entry_count, linked_count
      using errcode = 'data_exception';
  end if;

  if to_regclass('pg_temp._invoice_entries') is not null then
    drop table pg_temp._invoice_entries;
  end if;
  perform pg_catalog.set_config('invoice.creating', 'false', true);

  return inv_id;
end;
$$;
