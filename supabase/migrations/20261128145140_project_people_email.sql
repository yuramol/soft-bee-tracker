-- migration: add email to public.get_project_people()
-- purpose: project and report pages show a person's email when their first or last
--   name is missing (SBT-114), so the people list needs the email column.
-- affected objects: public.get_project_people() (recreated with an extra email column;
--   visibility rules, security definer and grants unchanged)
-- special risks: staff cannot read other users' emails through rls, so email is only
--   returned when it is shown: to admins/managers (who can read it anyway), for the
--   caller's own row, or when the person's first or last name is missing; otherwise null.

-- safety: the return columns change, so the function must be dropped and recreated;
-- nothing in the database depends on it, and the app only calls it via rpc
drop function if exists public.get_project_people();

-- security definer: staff cannot read other rows of public.users through rls, but
-- project pages must show the people they share a project with
create function public.get_project_people()
returns table (
  id uuid,
  first_name text,
  last_name text,
  email text,
  role public.user_role,
  positions jsonb,
  is_confirmed boolean,
  is_blocked boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible_projects as (
    select p.id, p.manager_id
    from public.projects p
    where p.manager_id = (select auth.uid())
      or exists (
        select 1
        from public.project_members pm
        where pm.project_id = p.id
          and pm.user_id = (select auth.uid())
      )
  )
  select
    u.id,
    u.first_name,
    u.last_name,
    case
      when (select private.is_manager_or_admin())
        or u.id = (select auth.uid())
        or nullif(btrim(u.first_name), '') is null
        or nullif(btrim(u.last_name), '') is null
      then u.email
    end as email,
    ua.role,
    u.positions,
    ua.is_confirmed,
    ua.is_blocked
  from public.users u
  join public.user_access ua on ua.user_id = u.id
  where (select private.is_secure())
    and (select auth.uid()) is not null
    and (
      (select private.is_manager_or_admin())
      or u.id = (select auth.uid())
      or exists (select 1 from visible_projects vp where vp.manager_id = u.id)
      or exists (
        select 1
        from public.project_members pm
        join visible_projects vp on vp.id = pm.project_id
        where pm.user_id = u.id
      )
    );
$$;

comment on function public.get_project_people() is
  'people visible on project pages: everyone for admins/managers, otherwise people sharing a project with the caller';

revoke execute on function public.get_project_people() from public, anon;
grant execute on function public.get_project_people() to authenticated;
