-- migration: keep client rates after a person leaves a project
-- purpose: removing a project member used to delete their client rate, so hours they had
--   already worked could no longer be invoiced. the rate now stays until the project or the
--   user is deleted, and is used again if the person is added back.
-- affected objects: foreign keys on public.project_rates.
-- special risks:
--   - project_rates may now hold a rate for someone who is not a member. membership is read
--     from public.project_members only, so this gives that person no access.
--   - rates removed before this migration are not restored. if such a person still has
--     unbilled approved hours, an admin has to insert their rate row again.

-- safety: drops a constraint, not data. the two new keys hold for every existing row, because
-- each rate row belonged to a member and members reference the same project and user.
alter table public.project_rates
  drop constraint project_rates_member_fkey;

alter table public.project_rates
  add constraint project_rates_project_id_fkey
    foreign key (project_id) references public.projects (id) on delete cascade,
  add constraint project_rates_user_id_fkey
    foreign key (user_id) references public.users (id) on delete cascade;

comment on table public.project_rates is
  'hourly client rate per person and project; created with the membership row and kept after the person leaves, so their approved hours can still be invoiced';
