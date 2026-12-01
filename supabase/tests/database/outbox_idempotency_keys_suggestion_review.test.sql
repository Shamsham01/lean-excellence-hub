begin;

select plan(11);

-- SENTINEL M1: a parked suggestion can return under review, and
-- SuggestionReviewStarted has a notification projector. The key must be
-- unique per occurrence so the second begin_suggestion_review is not dropped.

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'b2d00000-0000-0000-0000-000000000001',
  'outbox-keys-review-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table outbox_review_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on outbox_review_ids to authenticated;

insert into outbox_review_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'b2d00000-0000-0000-0000-000000000001',
    'outbox-keys-review-org',
    'Outbox Keys Suggestion Review Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'b2d10000-0000-0000-0000-000000000001',
  'b2d00000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b2d00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2d10000-0000-0000-0000-000000000001","email":"outbox-keys-review-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from outbox_review_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into outbox_review_ids (key, id)
select 'unit', public.create_organisation_unit(
  (select id from outbox_review_ids where key = 'organisation'),
  null,
  'outbox-keys-review-site',
  'Outbox Keys Review Site',
  'site'
);

insert into outbox_review_ids (key, id)
select 'owner_membership', membership_row.id
from public.organisation_memberships membership_row
where membership_row.organisation_id = (select id from outbox_review_ids where key = 'organisation')
  and membership_row.user_id = 'b2d00000-0000-0000-0000-000000000001';

insert into outbox_review_ids (key, id)
select 'job_function', public.create_job_function(
  'Review Operator',
  'review-operator'
);

select ok(
  public.assign_membership_job_function(
    (select id from outbox_review_ids where key = 'owner_membership'),
    (select id from outbox_review_ids where key = 'job_function'),
    true,
    (select id from outbox_review_ids where key = 'unit')
  ) is not null,
  'owner primary job assignment for suggestion submit scope'
);

insert into outbox_review_ids (key, id)
select 'programme', public.create_suggestion_programme_draft(
  'Review Ideas',
  'review-ideas'
);

insert into outbox_review_ids (key, id)
select 'programme_version', programme_version.id
from public.suggestion_programme_versions programme_version
where programme_version.programme_id = (select id from outbox_review_ids where key = 'programme')
  and programme_version.version_number = 1;

select ok(
  public.publish_suggestion_programme_version(
    (select id from outbox_review_ids where key = 'programme_version')
  ),
  'programme version publishes'
);

insert into outbox_review_ids (key, id)
select 'category', public.create_suggestion_category('Safety', 'safety');

insert into outbox_review_ids (key, id)
select 'suggestion', public.create_suggestion_draft(
  (select id from outbox_review_ids where key = 'programme_version'),
  (select id from outbox_review_ids where key = 'category'),
  'Review-park-review suggestion',
  'Labels fall off during changeover',
  'Standardise holder positions',
  'Fewer quality escapes'
);

select ok(
  public.submit_suggestion((select id from outbox_review_ids where key = 'suggestion')),
  'suggestion submits'
);

select ok(
  public.begin_suggestion_review((select id from outbox_review_ids where key = 'suggestion')),
  'first review starts'
);

select ok(
  public.park_suggestion(
    (select id from outbox_review_ids where key = 'suggestion'),
    'Internal: waiting for additional operational data',
    'medium',
    'medium',
    'Waiting for additional operational data'
  ) is not null,
  'suggestion is parked'
);

select ok(
  public.begin_suggestion_review((select id from outbox_review_ids where key = 'suggestion')),
  'parked suggestion returns under review'
);

reset role;

select is(
  (
    select count(*)
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_review_ids where key = 'organisation')
      and event_row.event_type = 'SuggestionReviewStarted'
      and event_row.resource_record_id = (select id from outbox_review_ids where key = 'suggestion')
  )::int,
  2,
  'review, park, review enqueues two SuggestionReviewStarted rows'
);

select is(
  (
    select count(distinct event_row.idempotency_key)
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_review_ids where key = 'organisation')
      and event_row.event_type = 'SuggestionReviewStarted'
      and event_row.resource_record_id = (select id from outbox_review_ids where key = 'suggestion')
  )::int,
  2,
  'the two SuggestionReviewStarted events carry distinct idempotency keys'
);

select is(
  (
    select array_agg(event_row.idempotency_key order by event_row.created_at, event_row.id)
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_review_ids where key = 'organisation')
      and event_row.event_type = 'SuggestionReviewStarted'
      and event_row.resource_record_id = (select id from outbox_review_ids where key = 'suggestion')
  ),
  (
    select array_agg(
      'SuggestionReviewStarted:'
      || (select id from outbox_review_ids where key = 'suggestion')::text
      || ':'
      || audit_row.id::text
      order by audit_row.created_at, audit_row.id
    )
    from public.business_audit_events audit_row
    where audit_row.organisation_id = (select id from outbox_review_ids where key = 'organisation')
      and audit_row.event_action = 'suggestion.review_started'
      and audit_row.resource_record_id = (select id from outbox_review_ids where key = 'suggestion')
  ),
  'each SuggestionReviewStarted key includes the matching review-started audit id'
);

select is(
  (
    select count(*)
    from public.business_audit_events audit_row
    where audit_row.organisation_id = (select id from outbox_review_ids where key = 'organisation')
      and audit_row.event_action = 'suggestion.review_started'
      and audit_row.resource_record_id = (select id from outbox_review_ids where key = 'suggestion')
  )::int,
  2,
  'two suggestion.review_started audit rows exist for the re-review'
);

select * from finish();
rollback;
