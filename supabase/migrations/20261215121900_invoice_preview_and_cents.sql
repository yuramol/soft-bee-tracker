-- migration: invoice preview and amounts in cents
-- purpose: let people review an invoice before creating it, and make sure the created invoice
--   is the one they reviewed.
--   - money is stored in whole cents. admins still enter project_rates.rate in dollars.
--   - preview_invoice and create_invoice share one calculation (private.build_invoice_draft),
--     and the total is the sum of the same lines that are saved.
--   - create_invoice needs the version of the preview and refuses an outdated one.
--   - a project without a client name cannot be invoiced.
--   - "nothing to invoice" and "missing rate" are raised as check_violation (http 400) instead
--     of no_data_found (http 500).
--   - invoice numbers keep every digit after 9999 (lpad cut 10000 down to 1000).
-- affected objects: public.project_rates.rate_cents (new); public.invoices.total ->
--   total_cents; public.invoice_lines.billing_rate -> billing_rate_cents and amount ->
--   amount_cents; types public.invoice_preview_status, public.invoice_preview_line; view
--   private.billable_entries; functions private.format_invoice_number(date, bigint),
--   private.require_invoice_access(uuid, date, date),
--   private.build_invoice_draft(uuid, date, date, uuid[]),
--   public.preview_invoice(uuid, date, date), public.create_invoice(uuid, date, date, text);
--   public.create_invoice(uuid, date, date) is dropped.
-- special risks:
--   - amounts of existing invoices are multiplied by 100 in place. they have two decimals, so
--     nothing is rounded.
--   - the renamed columns and the new create_invoice argument break older api calls. no screen
--     uses the invoice api yet.
--   - preview_invoice and create_invoice are security definer and check the caller themselves.

-- ---------------------------------------------------------------------------
-- money in whole cents
-- ---------------------------------------------------------------------------

-- generated, so the dollar rate an admin enters and the cents used for billing cannot differ
alter table public.project_rates
  add column rate_cents bigint generated always as ((rate * 100)::bigint) stored;

comment on column public.project_rates.rate is
  'hourly client rate in dollars, entered by an admin directly in the database; null until set, 0 is not billable';
comment on column public.project_rates.rate_cents is
  'rate in whole cents, filled from rate; the only rate column used for calculations';

-- safety: the checks are recreated below for the converted columns
alter table public.invoices
  drop constraint invoices_total_non_negative;

alter table public.invoice_lines
  drop constraint invoice_lines_rate_positive,
  drop constraint invoice_lines_amount_non_negative;

alter table public.invoices rename column total to total_cents;
alter table public.invoice_lines rename column billing_rate to billing_rate_cents;
alter table public.invoice_lines rename column amount to amount_cents;

-- safety: rewrites saved amounts from dollars to cents. the old columns had two decimals, so
-- every value becomes the same amount of money as a whole number.
alter table public.invoices
  alter column total_cents type bigint using (total_cents * 100)::bigint;

alter table public.invoice_lines
  alter column billing_rate_cents type bigint using (billing_rate_cents * 100)::bigint,
  alter column amount_cents type bigint using (amount_cents * 100)::bigint;

alter table public.invoices
  add constraint invoices_total_non_negative check (total_cents >= 0);

alter table public.invoice_lines
  add constraint invoice_lines_rate_positive check (billing_rate_cents > 0),
  add constraint invoice_lines_amount_non_negative check (amount_cents >= 0);

comment on column public.invoices.total_cents is 'sum of the line amounts, in whole cents';
comment on column public.invoice_lines.hours is 'minutes / 60, for display only; amounts are calculated from minutes';
comment on column public.invoice_lines.billing_rate_cents is 'snapshot of project_rates.rate_cents at creation time';
comment on column public.invoice_lines.amount_cents is 'round(minutes * billing_rate_cents / 60), in whole cents';

-- ---------------------------------------------------------------------------
-- preview types
-- ---------------------------------------------------------------------------
create type public.invoice_preview_status as enum ('ready', 'no_entries', 'missing_rate', 'missing_client');

comment on type public.invoice_preview_status is
  'whether an invoice can be created for a project and period, or the reason it cannot';

create type public.invoice_preview_line as (
  user_id uuid,
  developer_name text,
  minutes integer,
  billing_rate_cents bigint,
  amount_cents bigint
);

comment on type public.invoice_preview_line is
  'one developer on an invoice preview; rate and amount are null when the client rate is missing';

-- ---------------------------------------------------------------------------
-- which time entries can be billed
-- ---------------------------------------------------------------------------

-- a view rather than a function, so create_invoice can lock the rows it reads.
-- security invoker: only the security definer functions below read it, as their owner.
create view private.billable_entries
with (security_invoker = true)
as
select t.id, t.project_id, t.date
from public.trackers t
where t.status = 'approved'
  and t.invoice_id is null
  and t.duration_minutes > 0
  -- a running or paused timer has no final duration yet
  and not (t.is_live and t.live_status in ('start', 'pause'));

comment on view private.billable_entries is
  'approved time entries with a final duration that are not on an invoice yet';

revoke all on table private.billable_entries from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------
create or replace function private.format_invoice_number(issue_date date, sequence_number bigint)
returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select pg_catalog.concat_ws(
    '-',
    'INV',
    extract(year from issue_date)::integer,
    -- lpad cuts text longer than the target length, so the length follows the number
    pg_catalog.lpad(
      sequence_number::text,
      greatest(4, pg_catalog.length(sequence_number::text)),
      '0'
    )
  );
$$;

comment on function private.format_invoice_number(date, bigint) is
  'INV-<year>-<number>, with the number padded to at least four digits';

revoke execute on function private.format_invoice_number(date, bigint) from public, anon, authenticated;

create or replace function private.require_invoice_access(
  target_project_id uuid,
  period_start date,
  period_end date
)
returns void
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'authentication required'
      using errcode = 'insufficient_privilege';
  end if;

  -- the callers run past rls, so the blocked-account gate every table has must be repeated
  -- here. a blocked user's token stays valid until it expires.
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
end;
$$;

comment on function private.require_invoice_access(uuid, date, date) is
  'raises unless the caller may invoice the project and the period is in order; used by preview_invoice and create_invoice';

revoke execute on function private.require_invoice_access(uuid, date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- the calculation
-- ---------------------------------------------------------------------------

-- one statement in a stable function: every line and the total read the same rates, even if a
-- rate changes while this runs.
-- security invoker: both callers are security definer and have checked the caller already.
create or replace function private.build_invoice_draft(
  target_project_id uuid,
  period_start date,
  period_end date,
  entry_ids uuid[]
)
returns table (
  status public.invoice_preview_status,
  version text,
  project_name text,
  client_name text,
  currency text,
  total_cents bigint,
  lines public.invoice_preview_line[]
)
language sql
stable
security invoker
set search_path = ''
as $$
  with worked as (
    select t.user_id, sum(t.duration_minutes)::integer as minutes
    from public.trackers t
    where t.id = any (entry_ids)
    group by t.user_id
  ),
  priced as (
    select
      w.user_id,
      private.person_display_name(u.first_name, u.last_name, u.email) as developer_name,
      w.minutes,
      pr.rate_cents,
      -- numeric, because bigint division would drop the fraction instead of rounding it
      pg_catalog.round(w.minutes::numeric * pr.rate_cents / 60)::bigint as amount_cents
    from worked w
    join public.users u on u.id = w.user_id
    -- null (unset) and 0 (deliberately unpaid) are both not a client billing rate
    left join public.project_rates pr
      on pr.project_id = target_project_id
      and pr.user_id = w.user_id
      and pr.rate_cents > 0
  ),
  summed as (
    select
      coalesce(
        pg_catalog.array_agg(
          row(p.user_id, p.developer_name, p.minutes, p.rate_cents, p.amount_cents)::public.invoice_preview_line
          order by p.developer_name, p.user_id
        ),
        '{}'
      ) as lines,
      sum(p.amount_cents)::bigint as total_cents,
      count(*) as line_count,
      count(p.rate_cents) as priced_count
    from priced p
  ),
  draft as (
    select
      case
        when s.line_count = 0 then 'no_entries'
        when s.priced_count < s.line_count then 'missing_rate'
        when pg_catalog.btrim(coalesce(pj.client, '')) = '' then 'missing_client'
        else 'ready'
      end::public.invoice_preview_status as status,
      pj.name::text as project_name,
      pg_catalog.btrim(pj.client) as client_name,
      'USD' as currency,
      s.total_cents,
      s.lines
    from summed s
    left join public.projects pj on pj.id = target_project_id
  )
  select
    d.status,
    -- changes whenever the entries or anything shown on the invoice changes
    case when d.status = 'ready' then pg_catalog.md5(
      pg_catalog.jsonb_build_array(
        target_project_id,
        period_start,
        period_end,
        d.project_name,
        d.client_name,
        d.currency,
        d.lines,
        (select pg_catalog.array_agg(entry_id order by entry_id) from pg_catalog.unnest(entry_ids) as entry_id)
      )::text
    ) end,
    d.project_name,
    d.client_name,
    d.currency,
    -- no total while a line has no amount
    case when d.status = 'ready' then d.total_cents end,
    d.lines
  from draft d;
$$;

comment on function private.build_invoice_draft(uuid, date, date, uuid[]) is
  'prices the given time entries at the current client rates; the single calculation behind preview_invoice and create_invoice. version and total_cents are null unless status is ready';

revoke execute on function private.build_invoice_draft(uuid, date, date, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- preview_invoice
-- ---------------------------------------------------------------------------

-- security definer justification: the calculation and its helpers are not granted to api
-- roles. require_invoice_access allows only people who may already read the same rates.
create or replace function public.preview_invoice(
  target_project_id uuid,
  period_start date,
  period_end date
)
returns table (
  status public.invoice_preview_status,
  version text,
  project_name text,
  client_name text,
  currency text,
  total_cents bigint,
  lines public.invoice_preview_line[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_invoice_access(target_project_id, period_start, period_end);

  return query
  select d.status, d.version, d.project_name, d.client_name, d.currency, d.total_cents, d.lines
  from private.build_invoice_draft(
    target_project_id,
    period_start,
    period_end,
    array(
      select e.id
      from private.billable_entries e
      where e.project_id = target_project_id
        and e.date between period_start and period_end
    )
  ) d;
end;
$$;

comment on function public.preview_invoice(uuid, date, date) is
  'the invoice create_invoice would save right now, without saving it; pass version to create_invoice';

revoke execute on function public.preview_invoice(uuid, date, date) from public, anon;
grant execute on function public.preview_invoice(uuid, date, date) to authenticated;

-- ---------------------------------------------------------------------------
-- create_invoice
-- ---------------------------------------------------------------------------

-- safety: replaced by the version below. keeping both would let a caller skip the preview.
drop function public.create_invoice(uuid, date, date);

-- security definer justification: authenticated has no insert policy on invoices or
-- invoice_lines, and may not link time entries to an invoice.
create function public.create_invoice(
  target_project_id uuid,
  period_start date,
  period_end date,
  preview_version text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id    uuid := (select auth.uid());
  inv_id       uuid := pg_catalog.gen_random_uuid();
  -- the issue date uses the company timezone (UTC+2 = Etc/GMT-2)
  issue_dt     date := (pg_catalog.now() at time zone 'Etc/GMT-2')::date;
  entry_ids    uuid[];
  draft        record;
  issuer       record;
  linked_count integer;
begin
  perform private.require_invoice_access(target_project_id, period_start, period_end);

  -- a second request for the same entries waits here. once the first one commits, postgres
  -- checks the view's conditions again, and the entries it billed drop out.
  select coalesce(pg_catalog.array_agg(locked.id), '{}')
  into entry_ids
  from (
    select e.id
    from private.billable_entries e
    where e.project_id = target_project_id
      and e.date between period_start and period_end
    order by e.id
    for update
  ) locked;

  select d.status, d.version, d.project_name, d.client_name, d.currency, d.total_cents, d.lines
  into draft
  from private.build_invoice_draft(target_project_id, period_start, period_end, entry_ids) d;

  -- check_violation, because the api answers no_data_found with http 500
  if draft.status = 'no_entries' then
    raise exception 'no approved time entries to invoice for this period'
      using errcode = 'check_violation', hint = 'invoice.no_entries';
  end if;

  if draft.status = 'missing_rate' then
    raise exception 'a client billing rate is missing for: %', (
      select string_agg(line.developer_name, ', ' order by line.developer_name)
      from pg_catalog.unnest(draft.lines) as line
      where line.billing_rate_cents is null
    )
      using errcode = 'check_violation', hint = 'invoice.missing_rate';
  end if;

  if draft.status = 'missing_client' then
    raise exception 'the project has no client name'
      using errcode = 'check_violation', hint = 'invoice.missing_client';
  end if;

  if preview_version is distinct from draft.version then
    raise exception 'the invoice preview is out of date, review it again'
      using errcode = 'raise_exception', hint = 'invoice.preview_outdated';
  end if;

  select private.person_display_name(u.first_name, u.last_name, u.email) as name, u.email
  into issuer
  from public.users u
  where u.id = caller_id;

  insert into public.invoices (
    id, number, issue_date,
    project_id, project_name, client_name,
    period_start, period_end,
    issuer_id, issuer_name, issuer_email,
    currency, total_cents
  ) values (
    inv_id,
    private.format_invoice_number(issue_dt, pg_catalog.nextval('public.invoice_number_seq')),
    issue_dt,
    target_project_id, draft.project_name, draft.client_name,
    period_start, period_end,
    caller_id, coalesce(issuer.name, ''), coalesce(issuer.email, ''),
    draft.currency, draft.total_cents
  );

  insert into public.invoice_lines (
    invoice_id, user_id, developer_name,
    minutes, hours, billing_rate_cents, amount_cents
  )
  select
    inv_id, line.user_id, line.developer_name,
    line.minutes, pg_catalog.round(line.minutes::numeric / 60, 4), line.billing_rate_cents, line.amount_cents
  from pg_catalog.unnest(draft.lines) as line;

  -- lets guard_tracker_invoice_id accept the links, for this statement only
  perform pg_catalog.set_config('invoice.creating', 'true', true);

  update public.trackers
  set invoice_id = inv_id
  where id = any (entry_ids);

  get diagnostics linked_count = row_count;

  perform pg_catalog.set_config('invoice.creating', 'false', true);

  if linked_count <> pg_catalog.cardinality(entry_ids) then
    raise exception 'invoice link count mismatch: expected %, got %', pg_catalog.cardinality(entry_ids), linked_count
      using errcode = 'data_exception';
  end if;

  return inv_id;
end;
$$;

comment on function public.create_invoice(uuid, date, date, text) is
  'saves the invoice shown by preview_invoice and links its time entries; refuses when the preview is out of date';

revoke execute on function public.create_invoice(uuid, date, date, text) from public, anon;
grant execute on function public.create_invoice(uuid, date, date, text) to authenticated;
