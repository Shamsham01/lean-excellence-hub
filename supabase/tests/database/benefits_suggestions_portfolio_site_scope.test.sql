begin;

select plan(95);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values
(
  'b8104000-0000-0000-0000-000000000001',
  'portfolio-site-scope-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
),
(
  'b8104000-0000-0000-0000-000000000002',
  'portfolio-site-scope-scoped@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table query_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on query_ids to authenticated;

insert into query_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'b8104000-0000-0000-0000-000000000001',
    'portfolio-site-scope-org',
    'Portfolio Site Scope Organisation'
  )
);

insert into query_ids values ('foreign_organisation', private.provision_organisation(
  'b8104000-0000-0000-0000-000000000001',
  'portfolio-foreign-site-org',
  'Foreign Site Scope Organisation'
));

insert into auth.sessions (id, user_id, created_at, updated_at)
values
(
  'b8104100-0000-0000-0000-000000000001',
  'b8104000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
),
(
  'b8104100-0000-0000-0000-000000000002',
  'b8104000-0000-0000-0000-000000000002',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b8104000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b8104100-0000-0000-0000-000000000001","email":"portfolio-site-scope-owner@example.test"}',
  true
);
set local role authenticated;

select ok(public.switch_organisation(
  (select id from query_ids where key = 'foreign_organisation')
), 'owner can select the foreign organisation');
insert into query_ids
select 'foreign_site', public.create_organisation_unit(
  (select id from query_ids where key = 'foreign_organisation'),
  null, 'foreign-site', 'Foreign site', 'site'
);
insert into query_ids values ('unknown_site', gen_random_uuid());

select ok(
  public.switch_organisation((select id from query_ids where key = 'organisation')),
  'owner selects organisation'
);


insert into query_ids (key, id)
select 'owner_membership', membership_id
from public.list_my_eligible_organisations()
where organisation_id = (select id from query_ids where key = 'organisation');

insert into query_ids (key, id)
select 'division', public.create_organisation_unit(
  (select id from query_ids where key = 'organisation'), null,
  'site-scope-division', 'Site Scope Division', 'department'
);

insert into query_ids (key, id)
select 'unit_a', public.create_organisation_unit(
  (select id from query_ids where key = 'organisation'),
  (select id from query_ids where key = 'division'),
  'unit-a',
  'Unit A',
  'site'
);

insert into query_ids (key, id)
select 'unit_b', public.create_organisation_unit(
  (select id from query_ids where key = 'organisation'),
  null,
  'unit-b',
  'Unit B',
  'facility'
);


-- The division contains Site A, so this is a real closure hit for an
-- invalid site target. The semantic site guard must still reject it.
select ok(exists(
  select 1 from public.organisation_unit_closure
  where organisation_id = (select id from query_ids where key = 'organisation')
    and ancestor_unit_id = (select id from query_ids where key = 'division')
    and descendant_unit_id = (select id from query_ids where key = 'unit_a')
), 'non-site department has a descendant with operational site snapshots');

insert into query_ids (key, id)
select 'unit_a_child', public.create_organisation_unit(
  (select id from query_ids where key = 'organisation'),
  (select id from query_ids where key = 'unit_a'),
  'unit-a-child', 'Unit A Child', 'department'
);

insert into query_ids (key, id)
select 'job_function', public.create_job_function('Operator', 'portfolio-scope-operator');

insert into query_ids (key, id)
select 'programme', public.create_suggestion_programme_draft(
  'Portfolio Scope Ideas', 'portfolio-scope-ideas'
);

insert into query_ids (key, id)
select 'programme_version', version_row.id
from public.suggestion_programme_versions version_row
where version_row.programme_id = (select id from query_ids where key = 'programme')
  and version_row.version_number = 1;

select ok(public.publish_suggestion_programme_version(
  (select id from query_ids where key = 'programme_version')
), 'programme publishes');

insert into query_ids (key, id)
select 'category', public.create_suggestion_category('Safety', 'portfolio-scope-safety');

-- Use real create APIs so the stored site for a child record is snapshotted.
insert into query_ids (key, id)
select 'benefit_' || source.key, public.create_benefit_draft(
  'Benefit ' || source.key, source.id, 'non_financial',
  'Site scope fixture', null, 'quality', null, null, true
)
from query_ids source
where source.key in ('unit_a', 'unit_a_child', 'unit_b');

select ok(public.assign_membership_job_function(
  (select id from query_ids where key = 'owner_membership'),
  (select id from query_ids where key = 'job_function'),
  true,
  (select id from query_ids where key = 'unit_a')
) is not null, 'owner has a primary work location in site A');

insert into query_ids (key, id)
select 'suggestion_' || source.key, public.create_suggestion_draft(
  target_programme_version_id => (select id from query_ids where key = 'programme_version'),
  target_category_id => (select id from query_ids where key = 'category'),
  target_title => 'Suggestion ' || source.key,
  target_problem_or_opportunity => 'A problem',
  target_proposed_idea => 'An idea',
  target_expected_benefit_summary => 'A benefit',
  target_target_unit_id => source.id
)
from query_ids source
where source.key in ('unit_a', 'unit_a_child');

-- Move the fixture author for the B suggestion. Origin (not a separately
-- selected implementation target) is what stamps the suggestion's site.
select ok(public.assign_membership_job_function(
  (select id from query_ids where key = 'owner_membership'),
  (select id from query_ids where key = 'job_function'),
  true,
  (select id from query_ids where key = 'unit_b')
) is not null, 'owner has a work location in site B');

insert into query_ids (key, id)
select 'suggestion_unit_b', public.create_suggestion_draft(
  target_programme_version_id => (select id from query_ids where key = 'programme_version'),
  target_category_id => (select id from query_ids where key = 'category'),
  target_title => 'Suggestion unit_b',
  target_problem_or_opportunity => 'Another problem',
  target_proposed_idea => 'Another idea',
  target_expected_benefit_summary => 'Another benefit',
  target_target_unit_id => (select id from query_ids where key = 'unit_b')
);

reset role;

-- Seed queue state without sending workflow notifications or needing forecasts.
update public.improvement_suggestions
set status = 'submitted', submitted_at = statement_timestamp()
where id in (select id from query_ids where key like 'suggestion_unit_%');

update public.improvement_benefits
set status = 'submitted'
where id in (select id from query_ids where key like 'benefit_unit_%');

insert into public.benefit_validation_assignments (
  organisation_id, benefit_id, validator_membership_id, validation_role,
  assigned_by_membership_id
)
select
  (select id from query_ids where key = 'organisation'),
  id,
  (select id from query_ids where key = 'owner_membership'),
  'ci',
  (select id from query_ids where key = 'owner_membership')
from query_ids
where key like 'benefit_unit_%';

set local role authenticated;

select is(
  (public.get_benefits_list(target_site_unit_id => (select id from query_ids where key = 'unit_a')) ->> 'total_count')::int,
  2,
  'Benefits list: Site A contains both its root and descendant records'
);

select is(
  (public.get_benefits_list(target_site_unit_id => (select id from query_ids where key = 'unit_b')) ->> 'total_count')::int,
  1,
  'Benefits list: Site B does not contain records from Site A'
);

select is(
  (public.get_benefits_list(target_site_unit_id => (select id from query_ids where key = 'division')) ->> 'total_count')::int,
  0,
  'Benefits list: rejects an ancestor department even with records at its descendant site'
);

select is(
  (public.get_benefits_list(target_site_unit_id => (select id from query_ids where key = 'foreign_site')) ->> 'total_count')::int,
  0,
  'Benefits list: rejects a real site from another organisation'
);

select is(
  (public.get_benefits_list(target_site_unit_id => (select id from query_ids where key = 'unknown_site')) ->> 'total_count')::int,
  0,
  'Benefits list: rejects an unknown site ID'
);

select is(
  (public.get_benefits_list(target_site_unit_id => null) ->> 'total_count')::int,
  3,
  'Benefits list: explicit NULL preserves unscoped counts'
);

select is(
  (public.get_benefits_overview(target_site_unit_id => (select id from query_ids where key = 'unit_a')) -> 'status_pipeline' ->> 'submitted')::int,
  2,
  'Benefits overview: Site A contains both its root and descendant records'
);

select is(
  (public.get_benefits_overview(target_site_unit_id => (select id from query_ids where key = 'unit_b')) -> 'status_pipeline' ->> 'submitted')::int,
  1,
  'Benefits overview: Site B does not contain records from Site A'
);

select is(
  (public.get_benefits_overview(target_site_unit_id => (select id from query_ids where key = 'division')) -> 'status_pipeline' ->> 'submitted')::int,
  0,
  'Benefits overview: rejects an ancestor department even with records at its descendant site'
);

select is(
  (public.get_benefits_overview(target_site_unit_id => (select id from query_ids where key = 'foreign_site')) -> 'status_pipeline' ->> 'submitted')::int,
  0,
  'Benefits overview: rejects a real site from another organisation'
);

select is(
  (public.get_benefits_overview(target_site_unit_id => (select id from query_ids where key = 'unknown_site')) -> 'status_pipeline' ->> 'submitted')::int,
  0,
  'Benefits overview: rejects an unknown site ID'
);

select is(
  (public.get_benefits_overview(target_site_unit_id => null) -> 'status_pipeline' ->> 'submitted')::int,
  3,
  'Benefits overview: explicit NULL preserves unscoped counts'
);

select is(
  jsonb_array_length(public.get_benefit_validation_queue(target_site_unit_id => (select id from query_ids where key = 'unit_a')) -> 'benefits'),
  2,
  'Benefits validation queue: Site A contains both its root and descendant records'
);

select is(
  jsonb_array_length(public.get_benefit_validation_queue(target_site_unit_id => (select id from query_ids where key = 'unit_b')) -> 'benefits'),
  1,
  'Benefits validation queue: Site B does not contain records from Site A'
);

select is(
  jsonb_array_length(public.get_benefit_validation_queue(target_site_unit_id => (select id from query_ids where key = 'division')) -> 'benefits'),
  0,
  'Benefits validation queue: rejects an ancestor department even with records at its descendant site'
);

select is(
  jsonb_array_length(public.get_benefit_validation_queue(target_site_unit_id => (select id from query_ids where key = 'foreign_site')) -> 'benefits'),
  0,
  'Benefits validation queue: rejects a real site from another organisation'
);

select is(
  jsonb_array_length(public.get_benefit_validation_queue(target_site_unit_id => (select id from query_ids where key = 'unknown_site')) -> 'benefits'),
  0,
  'Benefits validation queue: rejects an unknown site ID'
);

select is(
  jsonb_array_length(public.get_benefit_validation_queue(target_site_unit_id => null) -> 'benefits'),
  3,
  'Benefits validation queue: explicit NULL preserves unscoped counts'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id => (select id from query_ids where key = 'unit_a')) ->> 'total_count')::int,
  2,
  'Suggestion portfolio: Site A contains both its root and descendant records'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id => (select id from query_ids where key = 'unit_b')) ->> 'total_count')::int,
  1,
  'Suggestion portfolio: Site B does not contain records from Site A'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id => (select id from query_ids where key = 'division')) ->> 'total_count')::int,
  0,
  'Suggestion portfolio: rejects an ancestor department even with records at its descendant site'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id => (select id from query_ids where key = 'foreign_site')) ->> 'total_count')::int,
  0,
  'Suggestion portfolio: rejects a real site from another organisation'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id => (select id from query_ids where key = 'unknown_site')) ->> 'total_count')::int,
  0,
  'Suggestion portfolio: rejects an unknown site ID'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id => null) ->> 'total_count')::int,
  3,
  'Suggestion portfolio: explicit NULL preserves unscoped counts'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'unit_a')) ->> 'awaiting_review')::int,
  2,
  'Suggestions overview: Site A contains both its root and descendant records'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'unit_b')) ->> 'awaiting_review')::int,
  1,
  'Suggestions overview: Site B does not contain records from Site A'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'division')) ->> 'awaiting_review')::int,
  0,
  'Suggestions overview: rejects an ancestor department even with records at its descendant site'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'foreign_site')) ->> 'awaiting_review')::int,
  0,
  'Suggestions overview: rejects a real site from another organisation'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'unknown_site')) ->> 'awaiting_review')::int,
  0,
  'Suggestions overview: rejects an unknown site ID'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => null) ->> 'awaiting_review')::int,
  3,
  'Suggestions overview: explicit NULL preserves unscoped counts'
);

select is(
  (public.get_benefits_list(target_status => 'submitted') ->> 'total_count')::int,
  (public.get_benefits_overview() -> 'awaiting_validation' ->> 'benefits')::int,
  'Submitted benefits list matches the awaiting-validation benefit count'
);

-- Mix statuses, then prove the portfolio's awaiting_review filter is the
-- overview count. Roll back so later site-scope assertions keep the fixtures.
savepoint home_attention_filters;
reset role;
update public.improvement_suggestions
set status = 'under_review'
where id = (select id from query_ids where key = 'suggestion_unit_a');
update public.improvement_suggestions
set status = 'accepted'
where id = (select id from query_ids where key = 'suggestion_unit_b');
set local role authenticated;

select is(
  (public.get_suggestion_portfolio(target_status => 'awaiting_review') ->> 'total_count')::int,
  (public.get_suggestions_overview() ->> 'awaiting_review')::int,
  'Awaiting-review portfolio total matches the overview count'
);

select is(
  (public.get_suggestions_overview() ->> 'awaiting_review')::int,
  2,
  'Awaiting review counts submitted and under review, not accepted'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'unit_a')) ->> 'awaiting_review')::int,
  2,
  'Site A awaiting review keeps its submitted and under-review suggestions'
);

select is(
  (public.get_suggestion_portfolio(
    target_status => 'awaiting_review',
    target_site_unit_id => (select id from query_ids where key = 'unit_a')
  ) ->> 'total_count')::int,
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'unit_a')) ->> 'awaiting_review')::int,
  'Site A awaiting-review portfolio matches the site overview'
);

select is(
  (public.get_suggestion_portfolio(
    target_status => 'awaiting_review',
    target_site_unit_id => (select id from query_ids where key = 'unit_b')
  ) ->> 'total_count')::int,
  0,
  'Site B awaiting-review portfolio excludes the accepted suggestion'
);

select is(
  (public.get_suggestion_portfolio(target_status => 'submitted') ->> 'total_count')::int,
  1,
  'A single submitted status is only part of awaiting review'
);

select ok(
  (
    select coalesce(bool_and(item->>'status' in ('submitted', 'under_review')), false)
    from jsonb_array_elements(
      public.get_suggestion_portfolio(target_status => 'awaiting_review') -> 'items'
    ) item
  ),
  'Awaiting-review portfolio items are submitted or under review'
);

select ok(
  not exists (
    select 1
    from jsonb_array_elements(
      public.get_suggestion_portfolio(target_status => 'awaiting_review') -> 'items'
    ) item
    where item->>'id' = (select id from query_ids where key = 'suggestion_unit_b')::text
  ),
  'Accepted suggestion is absent from the awaiting-review portfolio'
);

rollback to savepoint home_attention_filters;

select is(
  jsonb_array_length(public.get_suggestion_review_queue(target_site_unit_id => (select id from query_ids where key = 'unit_a')) -> 'items'),
  2,
  'Suggestion review queue: Site A contains both its root and descendant records'
);

select is(
  jsonb_array_length(public.get_suggestion_review_queue(target_site_unit_id => (select id from query_ids where key = 'unit_b')) -> 'items'),
  1,
  'Suggestion review queue: Site B does not contain records from Site A'
);

select is(
  jsonb_array_length(public.get_suggestion_review_queue(target_site_unit_id => (select id from query_ids where key = 'division')) -> 'items'),
  0,
  'Suggestion review queue: rejects an ancestor department even with records at its descendant site'
);

select is(
  jsonb_array_length(public.get_suggestion_review_queue(target_site_unit_id => (select id from query_ids where key = 'foreign_site')) -> 'items'),
  0,
  'Suggestion review queue: rejects a real site from another organisation'
);

select is(
  jsonb_array_length(public.get_suggestion_review_queue(target_site_unit_id => (select id from query_ids where key = 'unknown_site')) -> 'items'),
  0,
  'Suggestion review queue: rejects an unknown site ID'
);

select is(
  jsonb_array_length(public.get_suggestion_review_queue(target_site_unit_id => null) -> 'items'),
  3,
  'Suggestion review queue: explicit NULL preserves unscoped counts'
);


select is(
  jsonb_array_length(public.get_benefits_list(
    target_site_unit_id => (select id from query_ids where key = 'unit_a'),
    target_page => 2, target_page_size => 1
  ) -> 'items'),
  1,
  'Benefit pagination limits scoped records before aggregating'
);

select is(
  public.get_benefits_list(target_page => null, target_page_size => null)
    - 'items' - 'total_count',
  '{"page": 1, "page_size": 25}'::jsonb,
  'Benefit pagination uses default values for explicit NULL'
);

select is(
  public.get_benefits_list(target_page => -5, target_page_size => -5)
    - 'items' - 'total_count',
  '{"page": 1, "page_size": 1}'::jsonb,
  'Benefit pagination clamps to the lower bounds'
);

select is(
  public.get_benefits_list(target_page => 2147483647, target_page_size => 2147483647)
    - 'items' - 'total_count',
  '{"page": 100000, "page_size": 100}'::jsonb,
  'Benefit pagination clamps before multiplying to compute the offset'
);

select is(
  (public.get_benefits_list(
    target_site_unit_id => (select id from query_ids where key = 'unit_b'),
    target_search => 'unit_a'
  ) ->> 'total_count')::int,
  0,
  'Benefit search cannot bring records back from another site'
);

reset role;

with inserted_membership as (
  insert into public.organisation_memberships (
    organisation_id,
    user_id,
    status,
    activated_at
  )
  values (
    (select id from query_ids where key = 'organisation'),
    'b8104000-0000-0000-0000-000000000002',
    'active',
    statement_timestamp()
  )
  returning id
)
insert into query_ids (key, id)
select 'scoped_membership', id from inserted_membership;

update private.identity_controls
set status = 'active',
    enrolment_status = 'complete',
    enrolment_completed_at = statement_timestamp()
where user_id = 'b8104000-0000-0000-0000-000000000002';

select set_config(
  'request.jwt.claims',
  '{"sub":"b8104000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b8104100-0000-0000-0000-000000000001","email":"portfolio-site-scope-owner@example.test"}',
  true
);
set local role authenticated;

insert into query_ids (key, id)
select 'reader_role_version', public.create_role_draft(
  (select id from query_ids where key = 'organisation'),
  'benefit-unit-reader',
  'Benefit Unit Reader',
  'Read benefits within assigned unit subtree'
);

select ok(
  public.add_role_permission(
    (select id from query_ids where key = 'organisation'),
    (select id from query_ids where key = 'reader_role_version'),
    'benefits.read'
  ),
  'scoped reader role receives benefits.read'
);

select ok(
  public.add_role_permission(
    (select id from query_ids where key = 'organisation'),
    (select id from query_ids where key = 'reader_role_version'),
    'suggestions.read'
  ),
  'scoped role receives suggestions.read'
);

select ok(
  public.add_role_permission(
    (select id from query_ids where key = 'organisation'),
    (select id from query_ids where key = 'reader_role_version'),
    'suggestions.review'
  ),
  'scoped role receives suggestions.review'
);

select ok(public.assign_membership_job_function(
  (select id from query_ids where key = 'scoped_membership'),
  (select id from query_ids where key = 'job_function'),
  true,
  (select id from query_ids where key = 'unit_a')
) is not null, 'scoped member is assigned to site A');

select ok(
  public.publish_role_version(
    (select id from query_ids where key = 'organisation'),
    (select id from query_ids where key = 'reader_role_version')
  ),
  'scoped reader role publishes'
);

insert into query_ids (key, id)
select 'scoped_grant', public.grant_role_version(
  (select id from query_ids where key = 'organisation'),
  (select id from query_ids where key = 'scoped_membership'),
  (select id from query_ids where key = 'reader_role_version'),
  'unit_subtree',
  (select id from query_ids where key = 'unit_a')
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b8104000-0000-0000-0000-000000000002","role":"authenticated","session_id":"b8104100-0000-0000-0000-000000000002","email":"portfolio-site-scope-scoped@example.test"}',
  true
);

select ok(
  public.switch_organisation((select id from query_ids where key = 'organisation')),
  'scoped reader selects organisation'
);

select is(
  (public.get_benefits_list(target_site_unit_id => (select id from query_ids where key = 'unit_b')) ->> 'total_count')::int,
  0,
  'Benefits list: Site A member cannot widen coverage by passing Site B'
);

select is(
  (public.get_benefits_overview(target_site_unit_id => (select id from query_ids where key = 'unit_b')) -> 'status_pipeline' ->> 'submitted')::int,
  0,
  'Benefits overview: Site A member cannot widen coverage by passing Site B'
);

select is(
  jsonb_array_length(public.get_benefit_validation_queue(target_site_unit_id => (select id from query_ids where key = 'unit_b')) -> 'benefits'),
  0,
  'Benefits validation queue: Site A member cannot widen coverage by passing Site B'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id => (select id from query_ids where key = 'unit_b')) ->> 'total_count')::int,
  0,
  'Suggestion portfolio: Site A member cannot widen coverage by passing Site B'
);

select is(
  (public.get_suggestions_overview(target_site_unit_id => (select id from query_ids where key = 'unit_b')) ->> 'awaiting_review')::int,
  0,
  'Suggestions overview: Site A member cannot widen coverage by passing Site B'
);

select is(
  jsonb_array_length(public.get_suggestion_review_queue(target_site_unit_id => (select id from query_ids where key = 'unit_b')) -> 'items'),
  0,
  'Suggestion review queue: Site A member cannot widen coverage by passing Site B'
);


select is(
  (public.get_benefits_list(target_site_unit_id =>
    (select id from query_ids where key = 'unit_a')) ->> 'total_count')::int,
  2,
  'Site A member can still read its benefits'
);

select is(
  (public.get_suggestion_portfolio(target_site_unit_id =>
    (select id from query_ids where key = 'unit_a')) ->> 'total_count')::int,
  2,
  'Site A member can still read its suggestions'
);

-- An authenticated request without a selected organisation must get the same
-- authorisation error from the review queue as from the other site-scoped RPCs.
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok(
  $$select public.get_suggestion_review_queue()$$,
  '42501',
  'suggestion review queue is not authorised',
  'Suggestion review queue rejects requests with no selected organisation'
);

reset role;

select ok(
  has_function_privilege(role_name, signature, 'EXECUTE') = expected,
  format('%s EXECUTE for %s is %s', role_name, signature, expected)
)
from (values
  ('public.get_benefits_list(text,text,text,text,text,uuid,uuid,uuid,integer,integer,uuid)'),
  ('public.get_benefits_overview(uuid)'),
  ('public.get_benefit_validation_queue(uuid)'),
  ('public.get_suggestion_portfolio(text,text,uuid,uuid,uuid,text,integer,integer,text,uuid)'),
  ('public.get_suggestions_overview(uuid)'),
  ('public.get_suggestion_review_queue(uuid)')
) as scoped_rpc(signature)
cross join (values
  ('authenticated'::name, true), ('anon'::name, false), ('public'::name, false)
) as role_check(role_name, expected);

select hasnt_function(
  'public', function_name, old_arguments,
  format('Old signature for %s was removed', function_name)
)
from (values
  ('get_benefits_list'::name, array['text','text','text','text','text','uuid','uuid','uuid','integer','integer']::name[]),
  ('get_benefits_overview'::name, array[]::name[]),
  ('get_benefit_validation_queue'::name, array[]::name[]),
  ('get_suggestion_portfolio'::name, array['text','text','uuid','uuid','uuid','text','integer','integer','text']::name[]),
  ('get_suggestions_overview'::name, array[]::name[]),
  ('get_suggestion_review_queue'::name, array[]::name[])
) as old_rpc(function_name, old_arguments);

select * from finish();
rollback;
