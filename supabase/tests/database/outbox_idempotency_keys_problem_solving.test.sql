begin;

select plan(21);

-- SENTINEL F1: every later domain event for a problem-solving resource must
-- reach the outbox. Before the key fix, the bare resource id used by the
-- creation event made ON CONFLICT DO NOTHING drop every following event.

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'b2b00000-0000-0000-0000-000000000001',
  'outbox-keys-ps-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table outbox_ps_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on outbox_ps_ids to authenticated;

insert into outbox_ps_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'b2b00000-0000-0000-0000-000000000001',
    'outbox-keys-ps-org',
    'Outbox Keys Problem Solving Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'b2b10000-0000-0000-0000-000000000001',
  'b2b00000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b2b00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2b10000-0000-0000-0000-000000000001","email":"outbox-keys-ps-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from outbox_ps_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into outbox_ps_ids (key, id)
select 'unit', public.create_organisation_unit(
  (select id from outbox_ps_ids where key = 'organisation'),
  null,
  'outbox-keys-ps-site',
  'Outbox Keys PS Site',
  'site'
);

insert into outbox_ps_ids (key, id)
select 'method', method_row.id
from public.problem_solving_methods method_row
where method_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
  and method_row.builtin_code = 'rapid_rca';

-- Case 1: hypothesis lifecycle, repeated stage moves, verified close.
insert into outbox_ps_ids (key, id)
select 'case', public.create_problem_solving_case_draft(
  'Outbox keys case',
  (select id from outbox_ps_ids where key = 'unit')
);

select ok(
  public.activate_problem_solving_case(
    (select id from outbox_ps_ids where key = 'case'),
    (select id from outbox_ps_ids where key = 'method')
  ),
  'case 1 activated'
);

insert into outbox_ps_ids (key, id)
select 'initial_stage', case_row.current_method_stage_id
from public.problem_solving_cases case_row
where case_row.id = (select id from outbox_ps_ids where key = 'case');

insert into outbox_ps_ids (key, id)
select 'rca_stage', stage_row.id
from public.problem_solving_method_stages stage_row
join public.problem_solving_cases case_row
  on case_row.organisation_id = stage_row.organisation_id
 and case_row.method_version_id = stage_row.method_version_id
where case_row.id = (select id from outbox_ps_ids where key = 'case')
  and stage_row.semantic_stage_key = 'ROOT_CAUSE_ANALYSIS';

select ok(
  public.move_problem_solving_stage(
    (select id from outbox_ps_ids where key = 'case'),
    (select id from outbox_ps_ids where key = 'rca_stage')
  ),
  'first stage move succeeds'
);

select ok(
  public.move_problem_solving_stage(
    (select id from outbox_ps_ids where key = 'case'),
    (select id from outbox_ps_ids where key = 'initial_stage')
  ),
  'second stage move (back to the initial stage) succeeds'
);

insert into outbox_ps_ids (key, id)
select 'hypothesis', public.create_hypothesis(
  (select id from outbox_ps_ids where key = 'case'),
  'Outbox keys hypothesis'
);

select ok(
  public.update_hypothesis_status(
    (select id from outbox_ps_ids where key = 'hypothesis'),
    'testing',
    'Start testing'
  ),
  'hypothesis moves to testing'
);

insert into outbox_ps_ids (key, id)
select 'test', public.create_hypothesis_test(
  (select id from outbox_ps_ids where key = 'hypothesis'),
  'Does measurement data match?',
  'Defects drop when aligned',
  'Measurement / data'
);

select ok(
  public.complete_hypothesis_test(
    (select id from outbox_ps_ids where key = 'test'),
    'Defect rate improved after alignment',
    'supports'
  ),
  'hypothesis test completes after being created'
);

select ok(
  public.update_hypothesis_status(
    (select id from outbox_ps_ids where key = 'hypothesis'),
    'supported',
    'Data supports the hypothesis'
  ),
  'hypothesis moves to supported'
);

select ok(
  public.verify_cause_hypothesis(
    (select id from outbox_ps_ids where key = 'hypothesis'),
    'Verified for the outbox key test'
  ),
  'hypothesis is verified'
);

select ok(
  public.close_problem_solving_case(
    (select id from outbox_ps_ids where key = 'case'),
    'resolved_verified_cause',
    'Verified cause confirmed through test and verification'
  ),
  'case 1 closes'
);

-- Case 2: SENTINEL F2 (delete of a test with no AI provenance) and cancel.
insert into outbox_ps_ids (key, id)
select 'case2', public.create_problem_solving_case_draft(
  'Outbox keys case 2',
  (select id from outbox_ps_ids where key = 'unit')
);

select ok(
  public.activate_problem_solving_case(
    (select id from outbox_ps_ids where key = 'case2'),
    (select id from outbox_ps_ids where key = 'method')
  ),
  'case 2 activated'
);

insert into outbox_ps_ids (key, id)
select 'hypothesis2', public.create_hypothesis(
  (select id from outbox_ps_ids where key = 'case2'),
  'Outbox keys hypothesis two'
);

insert into outbox_ps_ids (key, id)
select 'plain_test', public.create_hypothesis_test(
  (select id from outbox_ps_ids where key = 'hypothesis2'),
  'Plain pending test with no AI provenance',
  null,
  'Observation'
);

select ok(
  not exists (
    select 1
    from public.ai_acceptance_provenance provenance_row
    where provenance_row.hypothesis_test_id = (select id from outbox_ps_ids where key = 'plain_test')
  ),
  'the plain test has no AI acceptance provenance'
);

select ok(
  public.delete_hypothesis_test((select id from outbox_ps_ids where key = 'plain_test')),
  'a pending test with no provenance deletes successfully (SENTINEL F2)'
);

select ok(
  public.cancel_problem_solving_case(
    (select id from outbox_ps_ids where key = 'case2'),
    'Cancelled for the outbox key test'
  ),
  'case 2 cancels'
);

reset role;

select is(
  (
    select string_agg(counted.event_type || '=' || counted.event_count, ',' order by counted.event_type)
    from (
      select event_row.event_type, count(*) as event_count
      from private.domain_event_outbox event_row
      where event_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
        and event_row.resource_record_id = (select id from outbox_ps_ids where key = 'case')
        and event_row.event_type in (
          'ProblemSolvingCaseActivated',
          'ProblemSolvingStageMoved',
          'HypothesisCreated',
          'HypothesisStatusUpdated',
          'HypothesisTestCreated',
          'HypothesisTestCompleted',
          'HypothesisVerified',
          'ProblemSolvingCaseClosed'
        )
      group by event_row.event_type
    ) counted
  ),
  'HypothesisCreated=1,HypothesisStatusUpdated=2,HypothesisTestCompleted=1,HypothesisTestCreated=1,HypothesisVerified=1,ProblemSolvingCaseActivated=1,ProblemSolvingCaseClosed=1,ProblemSolvingStageMoved=2',
  'case 1: every event after the creation events is enqueued, including repeated stage moves and status updates'
);

select is(
  (
    select count(distinct event_row.idempotency_key)
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
      and event_row.event_type = 'ProblemSolvingStageMoved'
      and event_row.resource_record_id = (select id from outbox_ps_ids where key = 'case')
  )::int,
  2,
  'the two stage moves carry distinct idempotency keys'
);

select ok(
  not exists (
    select 1
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
      and event_row.event_type in (
        'HypothesisTestCompleted',
        'HypothesisVerified',
        'HypothesisStatusUpdated',
        'ProblemSolvingCaseClosed',
        'ProblemSolvingStageMoved',
        'ProblemSolvingCaseCancelled'
      )
      and event_row.idempotency_key !~ '^[A-Za-z]+:[0-9a-f-]{36}'
  ),
  'transition events use a typed idempotency key rather than a bare resource id'
);

select is(
  (
    select string_agg(counted.event_type || '=' || counted.event_count, ',' order by counted.event_type)
    from (
      select event_row.event_type, count(*) as event_count
      from private.domain_event_outbox event_row
      where event_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
        and event_row.resource_record_id = (select id from outbox_ps_ids where key = 'case2')
        and event_row.event_type in (
          'ProblemSolvingCaseActivated',
          'HypothesisCreated',
          'HypothesisTestCreated',
          'HypothesisTestDeleted',
          'ProblemSolvingCaseCancelled'
        )
      group by event_row.event_type
    ) counted
  ),
  'HypothesisCreated=1,HypothesisTestCreated=1,HypothesisTestDeleted=1,ProblemSolvingCaseActivated=1,ProblemSolvingCaseCancelled=1',
  'case 2: test delete (no provenance) and case cancel both reach the outbox'
);

select is(
  (
    select count(*)
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
      and event_row.event_type = 'HypothesisTestDeleted'
      and event_row.payload ->> 'test_id' = (select id from outbox_ps_ids where key = 'plain_test')::text
  )::int,
  1,
  'HypothesisTestDeleted row exists for the deleted plain test'
);

select is(
  (
    select count(*)
    from public.business_audit_events audit_row
    where audit_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
      and audit_row.event_action = 'hypothesis_test.deleted'
      and audit_row.metadata ->> 'test_id' = (select id from outbox_ps_ids where key = 'plain_test')::text
  )::int,
  1,
  'hypothesis_test.deleted audit row exists for the deleted plain test'
);

select is(
  (
    select row(
      event_row.payload -> 'ai_provenance_ids',
      event_row.payload -> 'ai_proposal_ids'
    )
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
      and event_row.event_type = 'HypothesisTestDeleted'
      and event_row.payload ->> 'test_id' = (select id from outbox_ps_ids where key = 'plain_test')::text
  ),
  row('[]'::jsonb, '[]'::jsonb),
  'HypothesisTestDeleted payload has empty provenance and proposal id arrays when the test had no AI provenance'
);

select is(
  (
    select audit_row.metadata -> 'ai_provenance_reassigned_to_case'
    from public.business_audit_events audit_row
    where audit_row.organisation_id = (select id from outbox_ps_ids where key = 'organisation')
      and audit_row.event_action = 'hypothesis_test.deleted'
      and audit_row.metadata ->> 'test_id' = (select id from outbox_ps_ids where key = 'plain_test')::text
  ),
  '0'::jsonb,
  'hypothesis_test.deleted audit metadata records zero provenance reassignments'
);

select * from finish();
rollback;
