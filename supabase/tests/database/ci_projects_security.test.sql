begin;

select plan(67);

select is(
  relacl::text,
  '{postgres=arwdDxtm/postgres,lean_hub_private_owner=arwd/postgres,authenticated=r/postgres}',
  'ci_projects has the exact table ACL'
)
from pg_class
where oid = 'public.ci_projects'::regclass;

select ok(
  relrowsecurity and relforcerowsecurity,
  'ci_projects has RLS enabled and forced'
)
from pg_class
where oid = 'public.ci_projects'::regclass;

select ok(
  not has_table_privilege(role_name, 'public.ci_projects', 'UPDATE'),
  role_name || ' has no table-wide UPDATE privilege'
)
from (values ('anon'), ('authenticated'), ('service_role')) roles(role_name)
order by role_name;

select ok(
  not has_any_column_privilege(role_name, 'public.ci_projects', 'UPDATE'),
  role_name || ' has no column UPDATE privileges'
)
from (values ('anon'), ('authenticated'), ('service_role')) roles(role_name)
order by role_name;

with writer_signatures(signature) as (
  values
    ('approve_project(uuid)'),
    ('cancel_project(uuid, text)'),
    ('complete_project(uuid, text, text, text)'),
    ('hold_project(uuid, text)'),
    ('resume_project(uuid)'),
    ('return_project_to_draft(uuid, text)'),
    ('start_project(uuid)'),
    ('submit_project(uuid)'),
    ('update_ci_project_draft(uuid, text, text, text, text, text, text, text, text, text, text, uuid, date, date, text)')
), writer_checks as (
  select
    wrapper.proacl = '{postgres=X/postgres,authenticated=X/postgres}'::aclitem[]
      and not has_function_privilege('anon', wrapper.oid, 'EXECUTE') as passes,
    'public.' || signature || ' has EXECUTE for postgres and authenticated only' as description
  from writer_signatures
  join pg_proc wrapper on wrapper.oid = ('public.' || signature)::regprocedure
  union all
  select
    writer.proacl = '{lean_hub_private_owner=X/lean_hub_private_owner}'::aclitem[]
      and writer.prosecdef
      and writer.proowner = 'lean_hub_private_owner'::regrole
      and 'search_path=""' = any(writer.proconfig),
    'private.' || signature || ' is an owner-only SECURITY DEFINER with an empty search_path'
  from writer_signatures
  join pg_proc writer on writer.oid = ('private.' || signature)::regprocedure
)
select ok(passes, description)
from writer_checks
order by description;

with helpers(signature, expected_acl) as (
  values
    ('private.can_edit_ci_project(uuid, uuid)', '{lean_hub_private_owner=X/lean_hub_private_owner}'::aclitem[]),
    ('private.can_read_ci_project(uuid, uuid)', '{lean_hub_private_owner=X/lean_hub_private_owner,authenticated=X/lean_hub_private_owner}'::aclitem[]),
    ('private.guard_ci_project_child_completed_immutable()', '{lean_hub_private_owner=X/lean_hub_private_owner}'::aclitem[]),
    ('private.instantiate_ci_project_phases(uuid, uuid)', '{lean_hub_private_owner=X/lean_hub_private_owner}'::aclitem[])
)
select ok(
  helper.proacl = expected_acl
    and not has_function_privilege('anon', helper.oid, 'EXECUTE'),
  signature || ' has the expected EXECUTE ACL and excludes PUBLIC and anon'
)
from helpers
join pg_proc helper on helper.oid = signature::regprocedure
order by signature;

select ok(
  not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'ci_projects'
      and policyname = 'ci_projects_update_manage'
  ),
  'the direct UPDATE policy is gone'
);

select ok(
  proc.proowner = 'lean_hub_private_owner'::regrole
    and has_function_privilege(proc.proowner, proc.oid, 'EXECUTE')
    and not exists (
      select 1
      from aclexplode(coalesce(proc.proacl, acldefault('f', proc.proowner))) acl
      where acl.privilege_type = 'EXECUTE' and acl.grantee <> proc.proowner
    ),
  proc.proname || ' is owned by lean_hub_private_owner with owner-only EXECUTE'
)
from pg_proc proc
where proc.oid in (
  'private.guard_ci_project_lifecycle_columns()'::regprocedure,
  'private.guard_action_project_link_status()'::regprocedure
)
order by proc.proname;

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values
(
  'c1000000-0000-0000-0000-000000000001',
  'ci-projects-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
),
(
  'c1000000-0000-0000-0000-000000000002',
  'ci-projects-member@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
),
(
  'c1000000-0000-0000-0000-000000000003',
  'ci-projects-outsider@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table project_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select on project_ids to lean_hub_private_owner;
grant select, insert on project_ids to authenticated;

insert into project_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'c1000000-0000-0000-0000-000000000001',
    'ci-projects-org',
    'CI Projects Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values
(
  'c2000000-0000-0000-0000-000000000001',
  'c1000000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
),
(
  'c2000000-0000-0000-0000-000000000002',
  'c1000000-0000-0000-0000-000000000002',
  statement_timestamp(), statement_timestamp()
),
(
  'c2000000-0000-0000-0000-000000000003',
  'c1000000-0000-0000-0000-000000000003',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000001","email":"ci-projects-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from project_ids where key = 'organisation')),
  'owner selects organisation'
);

select ok(
  exists (
    select 1
    from public.permission_definitions
    where permission_key in ('projects.read', 'projects.manage')
  ),
  'project permissions are registered'
);

insert into project_ids (key, id)
select 'unit_root', public.create_organisation_unit(
  (select id from project_ids where key = 'organisation'),
  null,
  'root-site',
  'Root Site',
  'site'
);

insert into project_ids (key, id)
select 'owner_membership', membership_row.id
from public.organisation_memberships membership_row
where membership_row.organisation_id = (select id from project_ids where key = 'organisation')
  and membership_row.user_id = 'c1000000-0000-0000-0000-000000000001';

reset role;

with inserted_membership as (
  insert into public.organisation_memberships (
    organisation_id,
    user_id,
    status,
    activated_at
  )
  values (
    (select id from project_ids where key = 'organisation'),
    'c1000000-0000-0000-0000-000000000002',
    'active',
    statement_timestamp()
  )
  returning id
)
insert into project_ids (key, id)
select 'team_member_membership', id from inserted_membership;

update private.identity_controls
set status = 'active',
    enrolment_status = 'complete',
    enrolment_completed_at = statement_timestamp()
where user_id in (
  'c1000000-0000-0000-0000-000000000002',
  'c1000000-0000-0000-0000-000000000003'
);

insert into project_ids (key, id)
values (
  'organisation_b',
  private.provision_organisation(
    'c1000000-0000-0000-0000-000000000003',
    'ci-projects-org-b',
    'CI Projects Organisation B'
  )
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000001","email":"ci-projects-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from project_ids where key = 'organisation')),
  'owner reselects primary organisation'
);

insert into project_ids (key, id)
select 'methodology', public.create_ci_project_methodology_draft(
  'DMAIC Lite',
  'dmaic-lite',
  'Compact DMAIC methodology'
);

insert into project_ids (key, id)
select 'methodology_version', version_row.id
from public.ci_project_methodology_versions version_row
where version_row.methodology_id = (select id from project_ids where key = 'methodology')
  and version_row.version_number = 1;

select ok(
  public.add_ci_project_methodology_phase(
    (select id from project_ids where key = 'methodology_version'),
    'define',
    'Define',
    1,
    'Define the problem'
  ) is not null,
  'methodology draft accepts phase'
);

select ok(
  public.add_ci_project_methodology_phase(
    (select id from project_ids where key = 'methodology_version'),
    'measure',
    'Measure',
    2,
    'Measure baseline performance'
  ) is not null,
  'methodology draft accepts sequential phase'
);

reset role;

update public.ci_project_methodology_versions version_table
set status = 'published',
    published_at = statement_timestamp(),
    published_by_membership_id = (select id from project_ids where key = 'owner_membership')
where version_table.id = (select id from project_ids where key = 'methodology_version');

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000001","email":"ci-projects-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  exists (
    select 1
    from public.ci_project_methodology_versions version_row
    where version_row.id = (select id from project_ids where key = 'methodology_version')
      and version_row.status = 'published'
  ),
  'methodology version is published for project charter'
);

select throws_ok(
  format(
    'select public.add_ci_project_methodology_phase(%L::uuid, %L, %L, %s, %L)',
    (select id from project_ids where key = 'methodology_version'),
    'measure',
    'Measure',
    2,
    'Measure baseline'
  ),
  'methodology version is not editable',
  '55000'
);

insert into project_ids (key, id)
select 'project', public.create_improvement_project(
  'Changeover reduction pilot',
  (select id from project_ids where key = 'unit_root'),
  'Changeovers exceed target on Line 2',
  'Reduce average changeover below 30 minutes',
  'Lower downtime and scrap'
);

select ok(
  public.update_ci_project_draft(
    (select id from project_ids where key = 'project'),
    target_methodology_version_id := (select id from project_ids where key = 'methodology_version')
  ),
  'draft edit RPC can set the published methodology version'
);

reset role;

insert into public.ci_project_team_assignments (
  organisation_id,
  project_id,
  membership_id,
  team_role,
  assigned_by_membership_id
)
values (
  (select id from project_ids where key = 'organisation'),
  (select id from project_ids where key = 'project'),
  (select id from project_ids where key = 'owner_membership'),
  'owner',
  (select id from project_ids where key = 'owner_membership')
);

insert into public.ci_project_team_assignments (
  organisation_id,
  project_id,
  membership_id,
  team_role,
  assigned_by_membership_id
)
values (
  (select id from project_ids where key = 'organisation'),
  (select id from project_ids where key = 'project'),
  (select id from project_ids where key = 'team_member_membership'),
  'member',
  (select id from project_ids where key = 'owner_membership')
);

insert into public.ci_project_metrics (
  organisation_id,
  project_id,
  metric_key,
  display_name,
  unit_label,
  baseline_value,
  target_value,
  created_by_membership_id
)
values (
  (select id from project_ids where key = 'organisation'),
  (select id from project_ids where key = 'project'),
  'changeover-minutes',
  'Changeover duration',
  'minutes',
  48,
  28,
  (select id from project_ids where key = 'owner_membership')
);

insert into project_ids (key, id)
select 'metric', metric_row.id
from public.ci_project_metrics metric_row
where metric_row.project_id = (select id from project_ids where key = 'project')
  and metric_row.metric_key = 'changeover-minutes';

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000002","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000002","email":"ci-projects-member@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from project_ids where key = 'organisation')),
  'team member selects organisation'
);

select throws_ok(
  format(
    'select public.get_ci_project_detail(%L::uuid)',
    (select id from project_ids where key = 'project')
  ),
  'project detail is not authorised',
  '42501'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000003","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000003","email":"ci-projects-outsider@example.test"}',
  true
);

select ok(
  public.switch_organisation((select id from project_ids where key = 'organisation_b')),
  'outsider selects other organisation'
);

select throws_ok(
  format(
    'select public.get_ci_project_detail(%L::uuid)',
    (select id from project_ids where key = 'project')
  ),
  'project detail is not authorised',
  '42501'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000001","email":"ci-projects-owner@example.test"}',
  true
);

select ok(
  public.switch_organisation((select id from project_ids where key = 'organisation')),
  'owner returns to primary organisation'
);

select ok(
  public.grant_role_version(
    (select id from project_ids where key = 'organisation'),
    (select id from project_ids where key = 'team_member_membership'),
    (
      select version_row.id
      from public.role_versions version_row
      join public.roles role_row on role_row.id = version_row.role_id
      where version_row.organisation_id = (select id from project_ids where key = 'organisation')
        and role_row.module_responsibility_key = 'projects'
        and version_row.status = 'published'
    ),
    'unit_subtree',
    (select id from project_ids where key = 'unit_root')
  ) is not null,
  'team member receives the projects responsibility at the project site'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000002","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000002","email":"ci-projects-member@example.test"}',
  true
);

select ok(
  exists (select 1 from public.ci_projects where id = (select id from project_ids where key = 'project')),
  'a team member with scoped projects.read can select the project through RLS'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c1000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"c2000000-0000-0000-0000-000000000001","email":"ci-projects-owner@example.test"}',
  true
);

select ok(
  public.submit_project((select id from project_ids where key = 'project')),
  'draft project submits'
);

select is(
  (select status from public.ci_projects where id = (select id from project_ids where key = 'project')),
  'submitted',
  'submit transitions project to submitted'
);

select ok(
  public.return_project_to_draft((select id from project_ids where key = 'project')),
  'submitted project returns to draft'
);

select ok(
  exists (
    select 1 from public.ci_projects project
    where project.id = (select id from project_ids where key = 'project')
      and project.status = 'draft'
      and project.updated_at > project.charter_submitted_at
  ),
  'return to draft bumps updated_at'
);

select ok(
  public.submit_project((select id from project_ids where key = 'project')),
  'returned draft can be submitted again'
);

select ok(
  public.approve_project((select id from project_ids where key = 'project')),
  'submitted project approves'
);

select ok(
  public.start_project((select id from project_ids where key = 'project')),
  'approved project starts'
);

select ok(
  public.hold_project((select id from project_ids where key = 'project')),
  'active project can be placed on hold'
);

create temporary table project_timestamp on commit drop as
select updated_at from public.ci_projects
where id = (select id from project_ids where key = 'project');

select ok(
  public.resume_project((select id from project_ids where key = 'project')),
  'on-hold project resumes'
);

select ok(
  exists (
    select 1 from public.ci_projects project
    where project.id = (select id from project_ids where key = 'project')
      and project.status = 'active'
      and project.updated_at > (select updated_at from project_timestamp)
  ),
  'resume bumps updated_at'
);

select ok(
  exists (
    select 1
    from public.ci_project_metrics metric_row
    where metric_row.id = (select id from project_ids where key = 'metric')
      and metric_row.is_locked = true
  ),
  'active project locks metrics'
);

insert into project_ids (key, id)
select 'phase_one', phase_row.id
from public.ci_project_phases phase_row
where phase_row.project_id = (select id from project_ids where key = 'project')
  and phase_row.display_order = 1;

insert into project_ids (key, id)
select 'phase_two', phase_row.id
from public.ci_project_phases phase_row
where phase_row.project_id = (select id from project_ids where key = 'project')
  and phase_row.display_order = 2;

select throws_ok(
  format(
    'select public.complete_project_phase(%L::uuid, %L::uuid, false)',
    (select id from project_ids where key = 'project'),
    (select id from project_ids where key = 'phase_two')
  ),
  'project phases must progress sequentially',
  '55000'
);

select ok(
  public.complete_project_phase(
    (select id from project_ids where key = 'project'),
    (select id from project_ids where key = 'phase_one'),
    false
  ),
  'in-progress phase completes'
);

select ok(
  public.record_metric_measurement(
    (select id from project_ids where key = 'metric'),
    42,
    statement_timestamp(),
    'Weekly measurement'
  ) is not null,
  'active project accepts metric measurement'
);

select ok(
  public.complete_project(
    (select id from project_ids where key = 'project'),
    'Average changeover reduced below target',
    'Early operator involvement helped',
    'Weekly audits sustain gains'
  ),
  'active project completes with snapshot'
);

select ok(
  exists (
    select 1
    from public.ci_project_completion_snapshots snapshot_row
    where snapshot_row.project_id = (select id from project_ids where key = 'project')
  ),
  'completion snapshot is persisted'
);

set local role lean_hub_private_owner;

select throws_ok(
  format(
    'update public.ci_projects set title = %L where id = %L',
    'Renamed',
    (select id from project_ids where key = 'project')
  ),
  '55000',
  null,
  'completed project record is immutable'
);

reset role;

-- SENTINEL F1: a project that loops through submit, return to draft, submit,
-- approve, start, hold, resume and complete must enqueue every transition. The
-- bare project id (used by CiProjectCreated) used to swallow all of them.
select is(
  (
    select string_agg(counted.event_type || '=' || counted.event_count, ',' order by counted.event_type)
    from (
      select event_row.event_type, count(*) as event_count
      from private.domain_event_outbox event_row
      where event_row.organisation_id = (select id from project_ids where key = 'organisation')
        and event_row.resource_record_id = (select id from project_ids where key = 'project')
        and event_row.event_type in (
          'CiProjectSubmitted',
          'CiProjectReturnedToDraft',
          'CiProjectApproved',
          'CiProjectStarted',
          'CiProjectHeld',
          'CiProjectResumed',
          'CiProjectCompleted'
        )
      group by event_row.event_type
    ) counted
  ),
  'CiProjectApproved=1,CiProjectCompleted=1,CiProjectHeld=1,CiProjectResumed=1,CiProjectReturnedToDraft=1,CiProjectStarted=1,CiProjectSubmitted=2',
  'every CI project transition is enqueued, including the second submit'
);

select is(
  (
    select count(distinct event_row.idempotency_key)
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from project_ids where key = 'organisation')
      and event_row.resource_record_id = (select id from project_ids where key = 'project')
      and event_row.event_type = 'CiProjectSubmitted'
  )::int,
  2,
  'the two CiProjectSubmitted events carry distinct idempotency keys'
);

select * from finish();
rollback;
