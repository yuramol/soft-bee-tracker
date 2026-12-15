begin;

select plan(51);

-- returns the hint of the error a statement raises (null when it succeeds).
create function pg_temp.error_hint(statement text)
returns text
language plpgsql
as $fn$
declare
  error_hint text;
begin
  execute statement;
  return null;
exception when others then
  get stacked diagnostics error_hint = pg_exception_hint;
  return error_hint;
end;
$fn$;

-- seeded: admin a01, manager a02 (responsible for the seeded projects), worker a03.
-- two more managers are added here.
insert into auth.users (id, email, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-00000000f002', 'manager2@access.test', '{"username": "manager-two"}'),
  ('00000000-0000-0000-0000-00000000f003', 'manager3@access.test', '{"username": "manager-three"}');

update public.user_access set role = 'manager'
where user_id in ('00000000-0000-0000-0000-00000000f002', '00000000-0000-0000-0000-00000000f003');

-- the local database may hold projects beyond the seed, so totals are read up front
create temp table project_totals on commit drop as select count(*)::int + 3 as total from public.projects;
grant select on project_totals to authenticated;

set local role authenticated;

-- manager 1 creates a project and makes manager 2 responsible for it
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a02","role":"authenticated","user_role":"manager"}', true);

select lives_ok(
  $$insert into public.projects (id, name, manager_id)
    values ('00000000-0000-0000-0000-00000000fb01', 'Handed over', '00000000-0000-0000-0000-00000000f002')$$,
  'a manager can create a project with another manager responsible'
);

select is(
  (select array_agg(user_id order by user_id)::text from public.project_members
   where project_id = '00000000-0000-0000-0000-00000000fb01'),
  '{00000000-0000-0000-0000-000000000a02,00000000-0000-0000-0000-00000000f002}',
  'the responsible manager and the creating manager are both on the project'
);

select is(
  (select count(*)::int from public.project_rates
   where project_id = '00000000-0000-0000-0000-00000000fb01'),
  0,
  'a creating manager who is only a member sees no client rates, not even their own'
);

-- responsible manager sees every rate on the project
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f002","role":"authenticated","user_role":"manager"}', true);

select is(
  (select count(*)::int from public.project_rates
   where project_id = '00000000-0000-0000-0000-00000000fb01'),
  2,
  'membership trigger also creates a rate row for each member'
);

select is(
  (select bool_and(rate is null) from public.project_rates
   where project_id = '00000000-0000-0000-0000-00000000fb01'),
  true,
  'a new membership leaves the rate unset'
);

-- creating manager continues project edits
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a02","role":"authenticated","user_role":"manager"}', true);

select is(
  (select manager_id::text from public.projects where id = '00000000-0000-0000-0000-00000000fb01'),
  '00000000-0000-0000-0000-00000000f002',
  'the creator sees the project and exactly one person stays responsible'
);

update public.projects set note = 'scope' where id = '00000000-0000-0000-0000-00000000fb01';

select is(
  (select note from public.projects where id = '00000000-0000-0000-0000-00000000fb01'),
  'scope',
  'the creating manager can still edit the project'
);

-- the app sends every editable field on save, so an unchanged manager_id must pass
select lives_ok(
  $$update public.projects set note = 'scope', manager_id = '00000000-0000-0000-0000-00000000f002'
    where id = '00000000-0000-0000-0000-00000000fb01'$$,
  'an assigned manager can save the project while the responsible person stays the same'
);

select is(
  pg_temp.error_hint($$update public.projects set manager_id = '00000000-0000-0000-0000-000000000a02'
    where id = '00000000-0000-0000-0000-00000000fb01'$$),
  'project.transfer_denied',
  'an assigned manager cannot make themselves responsible'
);

select is(
  pg_temp.error_hint($$update public.projects set manager_id = '00000000-0000-0000-0000-00000000f003'
    where id = '00000000-0000-0000-0000-00000000fb01'$$),
  'project.transfer_denied',
  'an assigned manager cannot make someone else responsible'
);

select lives_ok(
  $$insert into public.project_members (project_id, user_id)
    values ('00000000-0000-0000-0000-00000000fb01', '00000000-0000-0000-0000-000000000a03')$$,
  'the creating manager can add members'
);

-- rate visibility: admins and the responsible manager. rates are set directly in the
-- database, so nobody changes them through the api
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f002","role":"authenticated","user_role":"manager"}', true);

select is(
  (select count(*)::int from public.project_rates
   where project_id = '00000000-0000-0000-0000-00000000fb01'
     and user_id = '00000000-0000-0000-0000-000000000a03'),
  1,
  'adding a member also creates their rate row'
);

select throws_ok(
  $$delete from public.project_rates
    where project_id = '00000000-0000-0000-0000-00000000fb01'
      and user_id = '00000000-0000-0000-0000-000000000a03'$$,
  '42501',
  null,
  'rates cannot be deleted directly'
);

select throws_ok(
  $$insert into public.project_rates (project_id, user_id, rate)
    values ('00000000-0000-0000-0000-00000000fb01', '00000000-0000-0000-0000-000000000a03', 10)$$,
  '42501',
  null,
  'rates cannot be inserted directly'
);

select throws_ok(
  $$update public.project_rates set rate = 55
    where project_id = '00000000-0000-0000-0000-00000000fb01'
      and user_id = '00000000-0000-0000-0000-000000000a03'$$,
  '42501',
  null,
  'the responsible manager cannot change a client rate'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a01","role":"authenticated","user_role":"admin"}', true);

select throws_ok(
  $$update public.project_rates set rate = 55
    where project_id = '00000000-0000-0000-0000-00000000fb01'
      and user_id = '00000000-0000-0000-0000-000000000a03'$$,
  '42501',
  null,
  'an admin cannot change a client rate through the api'
);

-- set directly in the database, as an admin does
reset role;
update public.project_rates set rate = 0
where project_id = '00000000-0000-0000-0000-00000000fb01'
  and user_id = '00000000-0000-0000-0000-000000000a03';
set local role authenticated;

select is(
  (select rate from public.project_rates
   where project_id = '00000000-0000-0000-0000-00000000fb01'
     and user_id = '00000000-0000-0000-0000-000000000a03'),
  0.00::numeric,
  'an admin sees a stored zero rate, distinct from an unset rate'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a03","role":"authenticated","user_role":"worker"}', true);

select is(
  (select count(*)::int from public.project_rates),
  0,
  'staff see no client rates, not even their own'
);

-- the role claim decides, not only projects.manager_id
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f002","role":"authenticated","user_role":"worker"}', true);

select is(
  (select count(*)::int from public.project_rates),
  0,
  'a responsible person who is no longer a manager sees no client rates'
);

-- creating manager resumes membership and project checks
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a02","role":"authenticated","user_role":"manager"}', true);

select throws_ok(
  $$update public.project_members set user_id = '00000000-0000-0000-0000-00000000f003'
    where project_id = '00000000-0000-0000-0000-00000000fb01'
      and user_id = '00000000-0000-0000-0000-000000000a03'$$,
  '42501',
  null,
  'membership cannot be updated'
);

-- the responsible manager may hand the project over, but not to staff or to nobody
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f002","role":"authenticated","user_role":"manager"}', true);

select throws_ok(
  $$update public.projects set manager_id = '00000000-0000-0000-0000-000000000a03'
    where id = '00000000-0000-0000-0000-00000000fb01'$$,
  '23514',
  null,
  'staff cannot be responsible for a project'
);

select throws_ok(
  $$update public.projects set manager_id = null where id = '00000000-0000-0000-0000-00000000fb01'$$,
  '42501',
  null,
  'a project always keeps a responsible person'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a02","role":"authenticated","user_role":"manager"}', true);

select lives_ok(
  $$insert into public.trackers (date, duration_minutes, project_id)
    values (current_date, 45, '00000000-0000-0000-0000-00000000fb01')$$,
  'an assigned manager can log time on the project'
);

select is(
  (select count(*)::int from public.projects
   where manager_id <> (select auth.uid()) and not private.is_project_member(id)),
  0,
  'a manager sees only projects they are responsible for or assigned to'
);

-- create_project: one call for the project, its responsible person and the chosen managers
create temp table created_project on commit drop as
select public.create_project(
  'Created with managers',
  '00000000-0000-0000-0000-00000000f002',
  'Acme',
  null,
  array['00000000-0000-0000-0000-00000000f003', '00000000-0000-0000-0000-000000000a01']::uuid[]
) as id;

select is(
  (select count(*)::int from public.project_members pm where pm.project_id = (select id from created_project)),
  4,
  'create_project adds the responsible person, the creator and the chosen managers and admins'
);

select is(
  (select client from public.projects where name = 'Created with managers'),
  'Acme',
  'create_project saves the project fields'
);

select throws_ok(
  $$select public.create_project(
      'Staff responsible',
      '00000000-0000-0000-0000-000000000a03',
      '',
      null,
      array['00000000-0000-0000-0000-00000000f003']::uuid[]
    )$$,
  '23514',
  null,
  'create_project refuses staff as the responsible person'
);

select is(
  (select count(*)::int from public.projects where name = 'Staff responsible'),
  0,
  'a refused create_project leaves no project behind'
);

-- manager 2, the responsible manager, sees the team's time
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f002","role":"authenticated","user_role":"manager"}', true);

select is(
  (select count(*)::int from public.trackers where project_id = '00000000-0000-0000-0000-00000000fb01'),
  1,
  'the responsible manager sees time logged by other members'
);

-- manager 3 was only added as a member of 'Created with managers'
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f003","role":"authenticated","user_role":"manager"}', true);

update public.projects set note = 'by member manager' where id = (select id from created_project);

select is(
  (select note from public.projects where id = (select id from created_project)),
  'by member manager',
  'a manager added as a member can edit the project because of their role'
);

select is(
  (select count(*)::int from public.projects where id = '00000000-0000-0000-0000-00000000fb01'),
  0,
  'a manager outside the project does not see it'
);

update public.projects set note = 'outsider' where id = '00000000-0000-0000-0000-00000000fb01';

select throws_ok(
  $$insert into public.project_members (project_id, user_id)
    values ('00000000-0000-0000-0000-00000000fb01', '00000000-0000-0000-0000-00000000f003')$$,
  '42501',
  null,
  'a manager outside the project cannot add members'
);

select is(
  (select count(*)::int from public.project_members where project_id = '00000000-0000-0000-0000-00000000fb01'),
  0,
  'membership rows follow the same visibility'
);

-- admin
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a01","role":"authenticated","user_role":"admin"}', true);

select is(
  (select note from public.projects where id = '00000000-0000-0000-0000-00000000fb01'),
  'scope',
  'the outsider''s edit did not touch the project'
);

select lives_ok(
  $$insert into public.projects (id, name, manager_id)
    values ('00000000-0000-0000-0000-00000000fb02', 'Admin made', '00000000-0000-0000-0000-00000000f003')$$,
  'an admin can create a project for a manager'
);

select is(
  (select count(*)::int from public.project_members where project_id = '00000000-0000-0000-0000-00000000fb02'),
  1,
  'an admin who creates a project for someone else is not added to it'
);

delete from public.project_members
where project_id = '00000000-0000-0000-0000-00000000fb02'
  and user_id = '00000000-0000-0000-0000-00000000f003';

select is(
  (select count(*)::int from public.project_members where project_id = '00000000-0000-0000-0000-00000000fb02'),
  1,
  'the responsible person cannot be removed from the project'
);

insert into public.project_members (project_id, user_id)
values ('00000000-0000-0000-0000-00000000fb02', '00000000-0000-0000-0000-000000000a03');

-- client rates are set directly in the database
reset role;
update public.project_rates set rate = 62.50
where project_id = '00000000-0000-0000-0000-00000000fb02'
  and user_id = '00000000-0000-0000-0000-000000000a03';
set local role authenticated;

delete from public.project_members
where project_id = '00000000-0000-0000-0000-00000000fb02'
  and user_id = '00000000-0000-0000-0000-000000000a03';

select is(
  (select rate from public.project_rates
   where project_id = '00000000-0000-0000-0000-00000000fb02'
     and user_id = '00000000-0000-0000-0000-000000000a03'),
  62.50,
  'removing a member keeps their client rate, so their hours can still be invoiced'
);

insert into public.project_members (project_id, user_id)
values ('00000000-0000-0000-0000-00000000fb02', '00000000-0000-0000-0000-000000000a03');

select is(
  (select rate from public.project_rates
   where project_id = '00000000-0000-0000-0000-00000000fb02'
     and user_id = '00000000-0000-0000-0000-000000000a03'),
  62.50,
  'adding the person back uses the rate they had'
);

delete from public.project_members
where project_id = '00000000-0000-0000-0000-00000000fb02'
  and user_id = '00000000-0000-0000-0000-000000000a03';

-- handovers: an admin, then the responsible manager they chose
select lives_ok(
  $$update public.projects set manager_id = '00000000-0000-0000-0000-00000000f002'
    where id = '00000000-0000-0000-0000-00000000fb02'$$,
  'an admin can change who is responsible'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f002","role":"authenticated","user_role":"manager"}', true);

select lives_ok(
  $$update public.projects set manager_id = '00000000-0000-0000-0000-00000000f003'
    where id = '00000000-0000-0000-0000-00000000fb02'$$,
  'the responsible manager can hand the project over'
);

select is(
  (select count(*)::int from public.project_rates where project_id = '00000000-0000-0000-0000-00000000fb02'),
  0,
  'the previous responsible manager stops seeing the client rates'
);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a01","role":"authenticated","user_role":"admin"}', true);

select is(
  (select manager_id::text from public.projects where id = '00000000-0000-0000-0000-00000000fb02'),
  '00000000-0000-0000-0000-00000000f003',
  'the handover is saved'
);

select is((select count(*)::int from public.projects), (select total from project_totals), 'an admin sees every project');

-- staff: a03 was added as a member of 'Handed over'
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a03","role":"authenticated","user_role":"worker"}', true);

update public.projects set note = 'by staff' where id = '00000000-0000-0000-0000-00000000fb01';

select is(
  (select note from public.projects where id = '00000000-0000-0000-0000-00000000fb01'),
  'scope',
  'staff assigned to a project cannot edit it because of their role'
);

select throws_ok(
  $$insert into public.project_members (project_id, user_id)
    values ('00000000-0000-0000-0000-00000000fb01', '00000000-0000-0000-0000-00000000f003')$$,
  '42501',
  null,
  'staff assigned to a project cannot add members'
);

select is(
  (select count(*)::int from public.projects
   where manager_id is distinct from (select auth.uid()) and not private.is_project_member(id)),
  0,
  'staff see only the projects they are assigned to'
);

-- a02 has both names; f002 was created with neither. staff share Handed over with both.
select is(
  (select count(*)::int from public.get_project_people()
   where id = '00000000-0000-0000-0000-000000000a02' and email is null),
  1,
  'staff are not sent an email when both name parts are present'
);

select is(
  (select email from public.get_project_people() where id = '00000000-0000-0000-0000-00000000f002'),
  'manager2@access.test',
  'staff are sent an email when both name parts are blank'
);

select is(
  (select email from public.get_project_people() where id = '00000000-0000-0000-0000-000000000a03'),
  'worker@softbee.dev',
  'staff still receive their own email'
);

reset role;
select set_config('request.jwt.claims', '{}', true);

update public.users
set first_name = 'Mark', last_name = ''
where id = '00000000-0000-0000-0000-00000000f002';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000a03","role":"authenticated","user_role":"worker"}', true);

select is(
  (select email from public.get_project_people() where id = '00000000-0000-0000-0000-00000000f002'),
  'manager2@access.test',
  'staff are sent an email when only one name part is present'
);

select * from finish();

rollback;
