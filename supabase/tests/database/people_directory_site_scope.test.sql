begin;

select plan(22);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
select
  ('b3100000-0000-0000-0000-00000000000' || actor)::uuid,
  'people-site-scope-' || actor || '@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
from generate_series(1, 4) actor;

insert into auth.sessions (id, user_id, created_at, updated_at)
select
  ('b3200000-0000-0000-0000-00000000000' || actor)::uuid,
  ('b3100000-0000-0000-0000-00000000000' || actor)::uuid,
  statement_timestamp(), statement_timestamp()
from generate_series(1, 4) actor;

create temporary table people_scope_ids (key text primary key, id uuid not null)
on commit drop;
grant select, insert on people_scope_ids to authenticated;

insert into people_scope_ids values (
  'org',
  private.provision_organisation(
    'b3100000-0000-0000-0000-000000000001',
    'people-site-scope',
    'People Site Scope'
  )
);

insert into people_scope_ids values (
  'foreign_org',
  private.provision_organisation(
    'b3100000-0000-0000-0000-000000000001',
    'people-site-scope-foreign',
    'People Site Scope Foreign'
  )
);

select ok(
  pg_catalog.has_function_privilege(
    'authenticated',
    'public.get_people_directory(text,integer,integer,boolean,uuid,text,uuid)',
    'EXECUTE'
  ),
  'authenticated keeps EXECUTE on the new signature'
);
select ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'public.get_people_directory(text,integer,integer,boolean,uuid,text,uuid)',
    'EXECUTE'
  ),
  'anonymous callers cannot execute the new signature'
);
select hasnt_function(
  'public', 'get_people_directory',
  array['text', 'integer', 'integer', 'boolean', 'uuid', 'text']::name[],
  'the old signature is removed so RPC calls remain unambiguous'
);

insert into public.organisation_memberships (
  organisation_id, user_id, status, activated_at, display_name
)
select
  (select id from people_scope_ids where key = 'org'),
  ('b3100000-0000-0000-0000-00000000000' || actor)::uuid,
  'active',
  statement_timestamp(),
  case actor when 2 then 'Descendant Person'
             when 3 then 'Grant Only Person'
             when 4 then 'Other Site Person' end
from generate_series(2, 4) actor;

update private.identity_controls
set status = 'active', enrolment_status = 'complete',
    enrolment_completed_at = statement_timestamp()
where user_id in (
  'b3100000-0000-0000-0000-000000000002',
  'b3100000-0000-0000-0000-000000000003',
  'b3100000-0000-0000-0000-000000000004'
);

insert into people_scope_ids
select
  case user_id
    when 'b3100000-0000-0000-0000-000000000001' then 'owner'
    when 'b3100000-0000-0000-0000-000000000002' then 'descendant'
    when 'b3100000-0000-0000-0000-000000000003' then 'grant_only'
    when 'b3100000-0000-0000-0000-000000000004' then 'other_site'
  end,
  id
from public.organisation_memberships
where organisation_id = (select id from people_scope_ids where key = 'org');

insert into people_scope_ids
select 'team_role', role_version.id
from public.role_versions role_version
join public.roles role_row
  on role_row.organisation_id = role_version.organisation_id
 and role_row.id = role_version.role_id
where role_version.organisation_id = (select id from people_scope_ids where key = 'org')
  and role_row.canonical_name = 'team-member'
  and role_version.status = 'published';

select set_config(
  'request.jwt.claims',
  '{"sub":"b3100000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b3200000-0000-0000-0000-000000000001","email":"people-site-scope-1@example.test"}',
  true
);
set local role authenticated;

select public.switch_organisation(
  (select id from people_scope_ids where key = 'foreign_org')
);
insert into people_scope_ids
select 'foreign_site', public.create_organisation_unit(
  (select id from people_scope_ids where key = 'foreign_org'),
  null, 'foreign-site', 'Foreign Site', 'site'
);

select ok(
  public.switch_organisation((select id from people_scope_ids where key = 'org')),
  'owner selects the fixture organisation'
);

insert into people_scope_ids
select fixture.key, public.create_organisation_unit(
  (select id from people_scope_ids where key = 'org'),
  null, fixture.code, fixture.name, 'site'
)
from (values ('site_a', 'site-a', 'Site A'), ('site_b', 'site-b', 'Site B'))
  fixture(key, code, name);

insert into people_scope_ids
select 'site_a_child', public.create_organisation_unit(
  (select id from people_scope_ids where key = 'org'),
  (select id from people_scope_ids where key = 'site_a'),
  'packing', 'Packing', 'department'
);

insert into people_scope_ids
select 'operator', public.create_job_function(
  'Scope Operator', 'scope-operator'
);

select public.assign_membership_job_function(
  (select id from people_scope_ids where key = 'descendant'),
  (select id from people_scope_ids where key = 'operator'),
  true,
  (select id from people_scope_ids where key = 'site_a_child')
);
select public.assign_membership_job_function(
  (select id from people_scope_ids where key = 'other_site'),
  (select id from people_scope_ids where key = 'operator'),
  true,
  (select id from people_scope_ids where key = 'site_b')
);

select public.grant_role_version(
  (select id from people_scope_ids where key = 'org'),
  (select id from people_scope_ids where key = 'grant_only'),
  (select id from people_scope_ids where key = 'team_role'),
  'unit_subtree',
  (select id from people_scope_ids where key = 'site_a')
);

select is(
  (public.get_people_directory() ->> 'total_count')::integer,
  4,
  'omitted site preserves the full directory including organisation-wide owner'
);
select is(
  public.get_people_directory(target_site_unit_id => null),
  public.get_people_directory(),
  'explicit null equals the legacy call'
);
select is(
  (public.get_people_directory(target_site_unit_id =>
    (select id from people_scope_ids where key = 'site_a')) ->> 'total_count')::integer,
  2,
  'Site A includes only its descendant assignment and site grant'
);
select results_eq(
  $$select person ->> 'display_name'
    from jsonb_array_elements(public.get_people_directory(target_site_unit_id =>
      (select id from people_scope_ids where key = 'site_a')) -> 'people') person
    order by 1$$,
  $$values ('Descendant Person'::text), ('Grant Only Person'::text)$$,
  'the scoped list includes descendant and grant-only members'
);
select is(
  (public.get_people_directory(target_site_unit_id =>
    (select id from people_scope_ids where key = 'site_b')) ->> 'total_count')::integer,
  1,
  'Site B returns only its own assignment'
);
select is(
  (public.get_people_directory(
    target_site_unit_id => (select id from people_scope_ids where key = 'site_a'),
    target_unit_id => (select id from people_scope_ids where key = 'site_b')
  ) ->> 'total_count')::integer,
  0,
  'manual unit filter cannot widen selected site'
);
select is(
  (public.get_people_directory(
    target_site_unit_id => (select id from people_scope_ids where key = 'site_a'),
    target_search => 'Other Site'
  ) ->> 'total_count')::integer,
  0,
  'search stays within selected site'
);
select is(
  (public.get_people_directory(
    target_site_unit_id => (select id from people_scope_ids where key = 'site_a'),
    target_page_size => 1
  ) ->> 'total_count')::integer,
  2,
  'pagination preserves the narrowed total'
);
select is(
  (public.get_people_directory(
    target_site_unit_id => 'b3300000-0000-0000-0000-000000000001'
  ) ->> 'total_count')::integer,
  0,
  'unknown site does not fall back to the full directory'
);

select is(
  (public.get_people_directory(target_site_unit_id =>
    (select id from people_scope_ids where key = 'foreign_site')) ->> 'total_count')::integer,
  0,
  'a real site outside the current organisation returns no people'
);
select is(
  (public.get_people_directory(target_site_unit_id =>
    (select id from people_scope_ids where key = 'site_a_child')) ->> 'total_count')::integer,
  0,
  'a same-org department with an assignment is not a valid site target'
);

-- Make the colleague readable via primary placement in Site A, but give the
-- colleague one secondary assignment and one grant that are hidden in Site B.
select public.assign_membership_job_function(
  (select id from people_scope_ids where key = 'grant_only'),
  (select id from people_scope_ids where key = 'operator'),
  true,
  (select id from people_scope_ids where key = 'site_a_child')
);
insert into people_scope_ids
select 'hidden_assignment', public.assign_membership_job_function(
  (select id from people_scope_ids where key = 'grant_only'),
  (select id from people_scope_ids where key = 'operator'),
  false,
  (select id from people_scope_ids where key = 'site_b')
);
insert into people_scope_ids
select 'hidden_grant', public.grant_role_version(
  (select id from people_scope_ids where key = 'org'),
  (select id from people_scope_ids where key = 'grant_only'),
  (select id from people_scope_ids where key = 'team_role'),
  'unit_subtree',
  (select id from people_scope_ids where key = 'site_b')
);

select public.grant_role_version(
  (select id from people_scope_ids where key = 'org'),
  (select id from people_scope_ids where key = 'descendant'),
  (select id from people_scope_ids where key = 'team_role'),
  'unit_subtree',
  (select id from people_scope_ids where key = 'site_a')
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b3100000-0000-0000-0000-000000000002","role":"authenticated","session_id":"b3200000-0000-0000-0000-000000000002","email":"people-site-scope-2@example.test"}',
  true
);
select ok(
  public.switch_organisation((select id from people_scope_ids where key = 'org')),
  'site A limited member selects the fixture organisation'
);
select ok(
  (public.get_people_directory(target_site_unit_id =>
    (select id from people_scope_ids where key = 'site_a')) ->> 'total_count')::integer > 0,
  'site A limited member can see an authorised assignment'
);
select is(
  (public.get_people_directory(target_site_unit_id =>
    (select id from people_scope_ids where key = 'site_b')) ->> 'total_count')::integer,
  0,
  'site A limited member does not gain access by supplying site B'
);

select is(
  (public.get_people_directory(target_search => 'Grant Only Person') ->> 'total_count')::integer,
  1,
  'limited caller can read the colleague through the Site A primary assignment'
);
select is(
  (select count(*)::integer from public.membership_job_function_assignments
   where id = (select id from people_scope_ids where key = 'hidden_assignment')),
  0,
  'the existing assignment policy hides that colleague’s secondary Site B assignment'
);
select is(
  (select count(*)::integer from public.access_grants
   where id = (select id from people_scope_ids where key = 'hidden_grant')),
  0,
  'the existing grant policy hides that colleague’s Site B grant'
);
select is(
  (public.get_people_directory(
    target_site_unit_id => (select id from people_scope_ids where key = 'site_b'),
    target_search => 'Grant Only Person'
  ) ->> 'total_count')::integer,
  0,
  'site scope cannot reveal a visible colleague through their hidden assignment or grant'
);

reset role;
select * from finish();
rollback;
