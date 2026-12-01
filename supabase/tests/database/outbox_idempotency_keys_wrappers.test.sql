begin;

select plan(11);

-- SENTINEL F1 follow-up (review of #463): wrapper creates that call an inner
-- create in the same transaction must enqueue both events. The inner creation
-- key stays the bare new-row id; the wrapper key is prefixed.

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'b2c00000-0000-0000-0000-000000000001',
  'outbox-keys-wrappers-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table outbox_wrapper_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on outbox_wrapper_ids to authenticated;

insert into outbox_wrapper_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'b2c00000-0000-0000-0000-000000000001',
    'outbox-keys-wrappers-org',
    'Outbox Keys Wrapper Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'b2c10000-0000-0000-0000-000000000001',
  'b2c00000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b2c00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2c10000-0000-0000-0000-000000000001","email":"outbox-keys-wrappers-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from outbox_wrapper_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into outbox_wrapper_ids (key, id)
select 'unit', public.create_organisation_unit(
  (select id from outbox_wrapper_ids where key = 'organisation'),
  null,
  'outbox-keys-wrappers-site',
  'Outbox Keys Wrapper Site',
  'site'
);

insert into outbox_wrapper_ids (key, id)
select 'owner_membership', membership_row.id
from public.organisation_memberships membership_row
where membership_row.organisation_id = (select id from outbox_wrapper_ids where key = 'organisation')
  and membership_row.user_id = 'b2c00000-0000-0000-0000-000000000001';

insert into outbox_wrapper_ids (key, id)
select 'job_function', public.create_job_function(
  'Wrapper Operator',
  'wrapper-operator'
);

select ok(
  public.assign_membership_job_function(
    (select id from outbox_wrapper_ids where key = 'owner_membership'),
    (select id from outbox_wrapper_ids where key = 'job_function'),
    true,
    (select id from outbox_wrapper_ids where key = 'unit')
  ) is not null,
  'owner primary job assignment for suggestion submit scope'
);

insert into outbox_wrapper_ids (key, id)
select 'programme', public.create_suggestion_programme_draft(
  'Wrapper Ideas',
  'wrapper-ideas'
);

insert into outbox_wrapper_ids (key, id)
select 'programme_version', programme_version.id
from public.suggestion_programme_versions programme_version
where programme_version.programme_id = (select id from outbox_wrapper_ids where key = 'programme')
  and programme_version.version_number = 1;

select ok(
  public.publish_suggestion_programme_version(
    (select id from outbox_wrapper_ids where key = 'programme_version')
  ),
  'programme version publishes'
);

insert into outbox_wrapper_ids (key, id)
select 'category', public.create_suggestion_category('Safety', 'safety');

insert into outbox_wrapper_ids (key, id)
select 'suggestion', public.create_suggestion_draft(
  (select id from outbox_wrapper_ids where key = 'programme_version'),
  (select id from outbox_wrapper_ids where key = 'category'),
  'Wrapper suggestion',
  'Labels fall off during changeover',
  'Standardise holder positions',
  'Fewer quality escapes'
);

select ok(
  public.submit_suggestion((select id from outbox_wrapper_ids where key = 'suggestion')),
  'suggestion submits'
);

select ok(
  public.begin_suggestion_review((select id from outbox_wrapper_ids where key = 'suggestion')),
  'review begins'
);

select ok(
  public.record_suggestion_review(
    (select id from outbox_wrapper_ids where key = 'suggestion'),
    'accept',
    'medium',
    'low',
    'Accepted for a project and a benefit',
    null,
    'Approved to become a project.'
  ) is not null,
  'accepted review decision recorded'
);

select ok(
  public.begin_suggestion_implementation(
    (select id from outbox_wrapper_ids where key = 'suggestion')
  ),
  'implementation phase begins'
);

insert into outbox_wrapper_ids (key, id)
select 'suggestion_project', public.create_improvement_project_from_suggestion(
  (select id from outbox_wrapper_ids where key = 'suggestion')
);

insert into outbox_wrapper_ids (key, id)
select 'benefit_from_project', public.create_benefit_from_ci_project(
  (select id from outbox_wrapper_ids where key = 'suggestion_project'),
  'non_financial',
  'Benefit from project',
  'Inherited from the suggestion project',
  null,
  'quality',
  null,
  null,
  null
);

insert into outbox_wrapper_ids (key, id)
select 'benefit_from_suggestion', public.create_benefit_from_suggestion(
  (select id from outbox_wrapper_ids where key = 'suggestion'),
  'non_financial',
  'Benefit from suggestion',
  'Inherited from the suggestion',
  null,
  'quality',
  null,
  null,
  null
);

reset role;

select is(
  (
    select row(created.idempotency_key, wrapper.idempotency_key)
    from private.domain_event_outbox created
    join private.domain_event_outbox wrapper
      on wrapper.organisation_id = created.organisation_id
    where created.organisation_id = (select id from outbox_wrapper_ids where key = 'organisation')
      and created.event_type = 'CiProjectCreated'
      and created.resource_record_id = (select id from outbox_wrapper_ids where key = 'suggestion_project')
      and wrapper.event_type = 'SuggestionProjectCreated'
      and wrapper.resource_record_id = (select id from outbox_wrapper_ids where key = 'suggestion')
  ),
  row(
    (select id from outbox_wrapper_ids where key = 'suggestion_project')::text,
    'SuggestionProjectCreated:' || (select id from outbox_wrapper_ids where key = 'suggestion_project')::text
  ),
  'create_improvement_project_from_suggestion enqueues CiProjectCreated (bare id) and SuggestionProjectCreated (prefixed key)'
);

select is(
  (
    select row(created.idempotency_key, wrapper.idempotency_key)
    from private.domain_event_outbox created
    join private.domain_event_outbox wrapper
      on wrapper.organisation_id = created.organisation_id
     and wrapper.resource_record_id = created.resource_record_id
    where created.organisation_id = (select id from outbox_wrapper_ids where key = 'organisation')
      and created.resource_record_id = (select id from outbox_wrapper_ids where key = 'benefit_from_project')
      and created.event_type = 'BenefitDraftCreated'
      and wrapper.event_type = 'BenefitCreatedFromCiProject'
  ),
  row(
    (select id from outbox_wrapper_ids where key = 'benefit_from_project')::text,
    'BenefitCreatedFromCiProject:' || (select id from outbox_wrapper_ids where key = 'benefit_from_project')::text
  ),
  'create_benefit_from_ci_project enqueues BenefitDraftCreated (bare id) and BenefitCreatedFromCiProject (prefixed key)'
);

select is(
  (
    select row(created.idempotency_key, wrapper.idempotency_key)
    from private.domain_event_outbox created
    join private.domain_event_outbox wrapper
      on wrapper.organisation_id = created.organisation_id
     and wrapper.resource_record_id = created.resource_record_id
    where created.organisation_id = (select id from outbox_wrapper_ids where key = 'organisation')
      and created.resource_record_id = (select id from outbox_wrapper_ids where key = 'benefit_from_suggestion')
      and created.event_type = 'BenefitDraftCreated'
      and wrapper.event_type = 'BenefitCreatedFromSuggestion'
  ),
  row(
    (select id from outbox_wrapper_ids where key = 'benefit_from_suggestion')::text,
    'BenefitCreatedFromSuggestion:' || (select id from outbox_wrapper_ids where key = 'benefit_from_suggestion')::text
  ),
  'create_benefit_from_suggestion enqueues BenefitDraftCreated (bare id) and BenefitCreatedFromSuggestion (prefixed key)'
);

select is(
  (
    select count(*)
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_wrapper_ids where key = 'organisation')
      and event_row.event_type in (
        'CiProjectCreated',
        'SuggestionProjectCreated',
        'BenefitDraftCreated',
        'BenefitCreatedFromCiProject',
        'BenefitCreatedFromSuggestion'
      )
  )::int,
  6,
  'the three wrappers produce six outbox rows and no dropped duplicates'
);

select * from finish();
rollback;
