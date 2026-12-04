begin;

select plan(24);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
select user_id, email, now(), now(), now(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
from (values
  ('ba120000-0000-0000-0000-000000000001'::uuid, 'pps-site-owner@example.test'),
  ('ba120000-0000-0000-0000-000000000002'::uuid, 'pps-site-reader@example.test')
) as fixtures(user_id, email);

insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('bb120000-0000-0000-0000-000000000001', 'ba120000-0000-0000-0000-000000000001', now(), now()),
  ('bb120000-0000-0000-0000-000000000002', 'ba120000-0000-0000-0000-000000000002', now(), now());

create temporary table pps_scope_ids (label text primary key, id uuid not null) on commit drop;
grant select, insert on pps_scope_ids to authenticated;

insert into pps_scope_ids values ('org', private.provision_organisation(
  'ba120000-0000-0000-0000-000000000001', 'pps-site-scope', 'PPS Portfolio Site Scope'
));
insert into pps_scope_ids values ('foreign_org', private.provision_organisation(
  'ba120000-0000-0000-0000-000000000001', 'pps-foreign-site', 'PPS Foreign Organisation'
));

with new_member as (
  insert into public.organisation_memberships (organisation_id, user_id, status, activated_at)
  values ((select id from pps_scope_ids where label = 'org'),
    'ba120000-0000-0000-0000-000000000002', 'active', now())
  returning id
)
insert into pps_scope_ids select 'reader', id from new_member;

update private.identity_controls
set status = 'active', enrolment_status = 'complete', enrolment_completed_at = now()
where user_id = 'ba120000-0000-0000-0000-000000000002';

select set_config('request.jwt.claims',
  '{"sub":"ba120000-0000-0000-0000-000000000001","role":"authenticated","session_id":"bb120000-0000-0000-0000-000000000001","email":"pps-site-owner@example.test"}', true);
set local role authenticated;

-- The same owner can read a real case in a separate organisation, but only
-- when switched into it. Its site ID must not widen either portfolio RPC.
select ok(public.switch_organisation((select id from pps_scope_ids where label = 'foreign_org')),
  'owner selects the other organisation to create the foreign fixture');
insert into pps_scope_ids
select 'foreign_site', public.create_organisation_unit(
  (select id from pps_scope_ids where label = 'foreign_org'), null, 'foreign-site', 'Foreign site', 'site'
);
insert into pps_scope_ids
select 'foreign_case', public.create_problem_solving_case_draft(
  target_title => 'Foreign site case',
  target_organisation_unit_id => (select id from pps_scope_ids where label = 'foreign_site'),
  target_problem_statement => 'A case owned by the other organisation'
);
insert into pps_scope_ids values ('unknown_site', gen_random_uuid());

select ok(public.switch_organisation((select id from pps_scope_ids where label = 'org')), 'owner selects organisation');

-- Create a real legacy null-site case before sites have been configured.
insert into pps_scope_ids
select 'legacy_unit', public.create_organisation_unit(
  (select id from pps_scope_ids where label = 'org'), null, 'legacy', 'Legacy area', 'department'
);
insert into pps_scope_ids
select 'legacy_case', public.create_problem_solving_case_draft(
  target_title => 'Legacy null-site case',
  target_organisation_unit_id => (select id from pps_scope_ids where label = 'legacy_unit'),
  target_problem_statement => 'A case before site attribution'
);

insert into pps_scope_ids
select unit_key, public.create_organisation_unit(
  (select id from pps_scope_ids where label = 'org'), null, unit_key, unit_name, 'site'
)
from (values ('bodmin', 'Bodmin Bakery'), ('exeter', 'Exeter Bakery'), ('deserts', 'Deserts Deluxe LTD'))
  as sites(unit_key, unit_name);

insert into pps_scope_ids
select 'packing', public.create_organisation_unit(
  (select id from pps_scope_ids where label = 'org'),
  (select id from pps_scope_ids where label = 'bodmin'), 'bodmin-packing', 'Packing', 'department'
);
insert into pps_scope_ids
select 'line', public.create_organisation_unit(
  (select id from pps_scope_ids where label = 'org'),
  (select id from pps_scope_ids where label = 'packing'), 'bodmin-line', 'Line 1', 'line'
);

insert into pps_scope_ids
select c.case_key, public.create_problem_solving_case_draft(
  target_title => c.title,
  target_organisation_unit_id => u.id,
  target_problem_statement => 'PPS site scope fixture',
  target_severity => c.severity
)
from (values
  ('root_case', 'bodmin', 'Bodmin root case', 'minor'),
  ('line_case', 'line', 'Bodmin line case', 'major'),
  ('exeter_case', 'exeter', 'Exeter major case', 'major')
) as c(case_key, unit_key, title, severity)
join pps_scope_ids u on u.label = c.unit_key;

select is((public.get_problem_solving_list()->>'total_count')::integer, 4, 'omitting the site returns all readable cases');
select is((public.get_problem_solving_overview(target_site_unit_id => null)->>'total_cases')::integer, 4, 'null site preserves the overview');
select is((select site_unit_id from public.problem_solving_cases where id = (select id from pps_scope_ids where label = 'legacy_case')), null::uuid, 'legacy case still has no site');
select is((public.get_problem_solving_list(target_site_unit_id => (select id from pps_scope_ids where label = 'bodmin'))->>'total_count')::integer, 2, 'Bodmin includes its case and its descendant, not legacy or Exeter');
select ok((public.get_problem_solving_list(target_site_unit_id => (select id from pps_scope_ids where label = 'bodmin'))->'items')
  @> jsonb_build_array(jsonb_build_object('id', (select id from pps_scope_ids where label = 'line_case'))),
  'grandchild unit case appears under its site');
select is((public.get_problem_solving_overview(target_site_unit_id => (select id from pps_scope_ids where label = 'bodmin'))->>'total_cases')::integer, 2, 'Bodmin overview agrees with list');
select is((public.get_problem_solving_list(target_site_unit_id => (select id from pps_scope_ids where label = 'deserts'))->'items'), '[]'::jsonb, 'empty site has no records');
select is((public.get_problem_solving_overview(target_site_unit_id => (select id from pps_scope_ids where label = 'deserts'))->>'total_cases')::integer, 0, 'empty site has no overview cases');

select is((public.get_problem_solving_list(target_site_unit_id => (select id from pps_scope_ids where label = 'foreign_site'))->>'total_count')::integer,
  0, 'a site in another organisation returns zero list cases');
select is((public.get_problem_solving_overview(target_site_unit_id => (select id from pps_scope_ids where label = 'foreign_site'))->>'total_cases')::integer,
  0, 'a site in another organisation returns zero overview cases');
select is((public.get_problem_solving_list(target_site_unit_id => (select id from pps_scope_ids where label = 'unknown_site'))->>'total_count')::integer,
  0, 'an unknown site ID returns zero list cases');
select is((public.get_problem_solving_overview(target_site_unit_id => (select id from pps_scope_ids where label = 'unknown_site'))->>'total_cases')::integer,
  0, 'an unknown site ID returns zero overview cases');

with results as (
  select public.get_problem_solving_list(
    target_page_size => 1, target_site_unit_id => (select id from pps_scope_ids where label = 'bodmin')
  ) as first,
  public.get_problem_solving_list(
    target_page => 2, target_page_size => 1, target_site_unit_id => (select id from pps_scope_ids where label = 'bodmin')
  ) as second
)
select ok(jsonb_array_length(first->'items') = 1 and jsonb_array_length(second->'items') = 1
  and first#>>'{items,0,id}' <> second#>>'{items,0,id}'
  and (second->>'total_count')::integer = 2,
  'pagination is stable within site and the count is before paging') from results;

with scoped as (select id from pps_scope_ids where label = 'bodmin')
select is((public.get_problem_solving_list(
  target_search => 'line case', target_status => 'draft', target_severity => 'major', target_site_unit_id => scoped.id
)->>'total_count')::integer, 1, 'search, status and severity narrow the same site') from scoped;

with scoped as (select id from pps_scope_ids where label = 'bodmin')
select is((public.get_problem_solving_overview(
  target_search => 'line case', target_status => 'draft', target_severity => 'major', target_site_unit_id => scoped.id
)#>>'{status_pipeline,draft}')::integer, 1, 'overview uses the same search, status and severity') from scoped;

insert into pps_scope_ids
select 'reader_role', public.create_role_draft(
  (select id from pps_scope_ids where label = 'org'), 'pps-site-reader', 'PPS Site Reader', 'Only read one site'
);
select ok(public.add_role_permission(
  (select id from pps_scope_ids where label = 'org'), (select id from pps_scope_ids where label = 'reader_role'), 'problem_solving.view'
), 'site reader role has PPS read');
select ok(public.publish_role_version(
  (select id from pps_scope_ids where label = 'org'), (select id from pps_scope_ids where label = 'reader_role')
), 'site reader role is published');
insert into pps_scope_ids
select 'reader_grant', public.grant_role_version(
  (select id from pps_scope_ids where label = 'org'),
  (select id from pps_scope_ids where label = 'reader'),
  (select id from pps_scope_ids where label = 'reader_role'), 'unit_subtree',
  (select id from pps_scope_ids where label = 'bodmin')
);

select set_config('request.jwt.claims',
  '{"sub":"ba120000-0000-0000-0000-000000000002","role":"authenticated","session_id":"bb120000-0000-0000-0000-000000000002","email":"pps-site-reader@example.test"}', true);
select ok(public.switch_organisation((select id from pps_scope_ids where label = 'org')), 'site reader selects organisation');
select is((public.get_problem_solving_list()->>'total_count')::integer, 2, 'all sites cannot widen the reader grant');
select is((public.get_problem_solving_overview()->>'total_cases')::integer, 2, 'all-sites summary remains within the reader grant');
select is((public.get_problem_solving_list(target_site_unit_id => (select id from pps_scope_ids where label = 'exeter'))->>'total_count')::integer, 0, 'a different site ID does not grant access to its cases');
select is((public.get_problem_solving_overview(target_site_unit_id => (select id from pps_scope_ids where label = 'exeter'))->>'total_cases')::integer, 0, 'a different site ID does not grant access to its summary');

reset role;
select * from finish();
rollback;
