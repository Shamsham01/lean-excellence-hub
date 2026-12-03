begin;

select plan(22);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'a1740000-0000-0000-0000-000000000001',
  'ps-pending-guard-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table pending_guard_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on pending_guard_ids to authenticated;

insert into pending_guard_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'a1740000-0000-0000-0000-000000000001',
    'ps-pending-guard-org',
    'Problem Solving Hypotheses Organisation'
  )
);

insert into pending_guard_ids (key, id)
select 'membership', m.id from public.organisation_memberships m
where m.organisation_id = (select id from pending_guard_ids where key = 'organisation')
  and m.user_id = 'a1740000-0000-0000-0000-000000000001';

update public.organisation_memberships set display_name = 'Jan Test Lead'
where id = (select id from pending_guard_ids where key = 'membership');

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'a1750000-0000-0000-0000-000000000001',
  'a1740000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"a1740000-0000-0000-0000-000000000001","role":"authenticated","session_id":"a1750000-0000-0000-0000-000000000001","email":"ps-pending-guard-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from pending_guard_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into pending_guard_ids (key, id)
select 'unit_root', public.create_organisation_unit(
  (select id from pending_guard_ids where key = 'organisation'),
  null,
  'hypothesis-site',
  'Hypothesis Site',
  'site'
);

insert into pending_guard_ids (key, id)
select 'rapid_method', method_row.id
from public.problem_solving_methods method_row
where method_row.organisation_id = (select id from pending_guard_ids where key = 'organisation')
  and method_row.builtin_code = 'rapid_rca';

insert into pending_guard_ids (key, id)
select 'case', public.create_problem_solving_case_draft(
  'Hypothesis verification case',
  (select id from pending_guard_ids where key = 'unit_root')
);

select ok(
  public.activate_problem_solving_case(
    (select id from pending_guard_ids where key = 'case'),
    (select id from pending_guard_ids where key = 'rapid_method')
  ),
  'case activates for hypothesis tests'
);

insert into pending_guard_ids (key, id)
select 'hypothesis', public.create_hypothesis(
  (select id from pending_guard_ids where key = 'case'), 'An adjustment changes clearance'
);

insert into pending_guard_ids (key, id)
select 'analysis', public.create_analysis(
  (select id from pending_guard_ids where key = 'case'), 'five_whys', 'Seal alignment'
);

insert into pending_guard_ids (key, id)
select 'why', public.add_analysis_node(
  (select id from pending_guard_ids where key = 'analysis'), 'Why does the seal misalign?'
);

reset role;

insert into pending_guard_ids (key, id)
values ('ai_session_fixture', gen_random_uuid()),
       ('ai_run_fixture', gen_random_uuid());

insert into pending_guard_ids (key, id)
select 'ai_proposal_fixture', private.register_resource_record(
  (select id from pending_guard_ids where key = 'organisation'),
  'ai_proposal',
  gen_random_uuid(),
  (select id from pending_guard_ids where key = 'membership')
);

insert into public.ai_sessions (
  id, organisation_id, created_by_membership_id, mode, context_type,
  problem_solving_case_id
)
values (
  (select id from pending_guard_ids where key = 'ai_session_fixture'),
  (select id from pending_guard_ids where key = 'organisation'),
  (select id from pending_guard_ids where key = 'membership'),
  'facilitate',
  'problem_solving',
  (select id from pending_guard_ids where key = 'case')
);

insert into public.ai_runs (
  id, organisation_id, ai_session_id, requested_by_membership_id,
  provider, model, prompt_key, prompt_version, prompt_hash, status
)
values (
  (select id from pending_guard_ids where key = 'ai_run_fixture'),
  (select id from pending_guard_ids where key = 'organisation'),
  (select id from pending_guard_ids where key = 'ai_session_fixture'),
  (select id from pending_guard_ids where key = 'membership'),
  'fake', 'fake-model', 'problem_solving_facilitator', 'v1', 'pps-408-hash',
  'completed'
);

insert into public.ai_proposals (
  id, organisation_id, ai_session_id, ai_run_id, proposal_type, payload_json,
  human_explanation, problem_solving_case_id, status
)
values (
  (select id from pending_guard_ids where key = 'ai_proposal_fixture'),
  (select id from pending_guard_ids where key = 'organisation'),
  (select id from pending_guard_ids where key = 'ai_session_fixture'),
  (select id from pending_guard_ids where key = 'ai_run_fixture'),
  'hypothesis',
  '{"statement":"Heat shifts the seal", "first_test":{"test_question":"Does heat shift seal alignment?", "expected_result":"Seal moves by 2 mm", "method":"Measurement / data"}}'::jsonb,
  'Test whether recovery criteria are missing.',
  (select id from pending_guard_ids where key = 'case'),
  'pending'
);

set local role authenticated;

select has_index('public', 'problem_solving_hypothesis_tests', 'ps_hypothesis_tests_one_pending_idx',
  'partial unique index backs the pending-test guard');

insert into pending_guard_ids (key, id)
select 'first_test', public.create_hypothesis_test(
  (select id from pending_guard_ids where key = 'hypothesis'),
  'Does clearance fall?', 'Clearance falls by 0.1 mm', 'Measurement / data',
  target_mutation_key => 'pending-test-first'
);

select ok(
  exists (select 1 from public.problem_solving_hypothesis_tests
    where id = (select id from pending_guard_ids where key = 'first_test') and completed_date is null),
  'first pending test is created'
);
select is(
  public.create_hypothesis_test(
    (select id from pending_guard_ids where key = 'hypothesis'),
    'Does clearance fall?', 'Clearance falls by 0.1 mm', 'Measurement / data',
    target_mutation_key => 'pending-test-first'
  ),
  (select id from pending_guard_ids where key = 'first_test'),
  'mutation-key replay returns the same pending test'
);
select throws_ok(
  format('select public.create_hypothesis_test(%L, %L, %L, %L)',
    (select id from pending_guard_ids where key = 'hypothesis'),
    'Does clearance change with a different tool?', 'Clearance increases', 'Measurement / data'),
  '55000', 'a pending test already exists for this hypothesis', 'second pending test is refused'
);
select throws_ok(
  format('select public.create_hypothesis_test(%L, %L, %L, %L, target_mutation_key => %L)',
    (select id from pending_guard_ids where key = 'hypothesis'),
    'Does clearance change with a different tool?', 'Clearance increases', 'Measurement / data', 'pending-test-second'),
  '55000', 'a pending test already exists for this hypothesis', 'new mutation key cannot bypass pending guard'
);
select ok(
  public.complete_hypothesis_test(
    (select id from pending_guard_ids where key = 'first_test'), 'Clearance fell by 0.1 mm', 'supports'
  ),
  'first test is completed'
);
select throws_ok(
  format('select public.create_hypothesis_test(%L, %L, %L, %L)',
    (select id from pending_guard_ids where key = 'hypothesis'),
    '  DOES CLEARANCE FALL?  ', 'Clearance falls by 0.1 mm', 'Measurement / data'),
  '55000', 'a test with this question already exists for this hypothesis',
  'exact question is refused after test completion'
);
select ok(
  public.void_hypothesis_test(
    (select id from pending_guard_ids where key = 'first_test'), 'The measuring tool was out of calibration'
  ),
  'the completed result can be voided'
);
select lives_ok(
  format('select public.create_hypothesis_test(%L, %L, %L, %L)',
    (select id from pending_guard_ids where key = 'hypothesis'),
    'Does clearance fall?', 'Clearance falls by 0.1 mm', 'Measurement / data'),
  'voiding the result lets the same question be planned again'
);
select public.cancel_hypothesis_test(
  (select id from public.problem_solving_hypothesis_tests
   where hypothesis_id = (select id from pending_guard_ids where key = 'hypothesis')
     and test_question = 'Does clearance fall?' and completed_date is null and cancelled_at is null),
  'Exact-question fixture finished'
);
insert into pending_guard_ids (key, id)
select 'second_test', public.create_hypothesis_test(
  (select id from pending_guard_ids where key = 'hypothesis'),
  'Does clearance change with a different tool?', 'Clearance increases', 'Measurement / data',
  target_mutation_key => 'pending-test-second'
);
select ok(
  public.cancel_hypothesis_test((select id from pending_guard_ids where key = 'second_test'), 'Tool unavailable'),
  'different test can be planned after completion and then cancelled'
);
select ok(
  public.create_hypothesis_test(
    (select id from pending_guard_ids where key = 'hypothesis'),
    'Does clearance change with a different tool?', 'Clearance increases', 'Measurement / data'
  ) is not null,
  'cancelled row leaves room for a new plan with the same question'
);
select is(
  (select count(*) from public.problem_solving_hypothesis_tests
    where hypothesis_id = (select id from pending_guard_ids where key = 'hypothesis')
      and completed_date is null and cancelled_at is null),
  1::bigint,
  'exactly one active pending test remains'
);

select throws_ok(
  format('select public.accept_ai_hypothesis_with_first_test(%L, %L, %L, %L, %L, %L)',
    (select id from pending_guard_ids where key = 'ai_proposal_fixture'),
    'Heat shifts the seal', 'Does heat shift seal alignment?', ' ', 'Measurement / data',
    (select id from pending_guard_ids where key = 'why')),
  '22023', 'expected result is required', 'invalid first test aborts combined acceptance'
);
select ok(
  not exists (select 1 from public.problem_solving_hypotheses where statement = 'Heat shifts the seal')
    and (select linked_hypothesis_id from public.problem_solving_analysis_nodes
         where id = (select id from pending_guard_ids where key = 'why')) is null,
  'failed first test leaves neither an orphan hypothesis nor a Why link'
);

insert into pending_guard_ids (key, id)
select 'accepted_hypothesis', public.accept_ai_hypothesis_with_first_test(
  (select id from pending_guard_ids where key = 'ai_proposal_fixture'),
  'Heat shifts the seal', 'Does heat shift seal alignment?', 'Seal moves by 2 mm', 'Measurement / data',
  (select id from pending_guard_ids where key = 'why')
);
select is(
  (select status from public.problem_solving_hypotheses
   where id = (select id from pending_guard_ids where key = 'accepted_hypothesis')),
  'testing', 'combined acceptance starts testing as part of test creation'
);
select is(
  (select linked_hypothesis_id from public.problem_solving_analysis_nodes
   where id = (select id from pending_guard_ids where key = 'why')),
  (select id from pending_guard_ids where key = 'accepted_hypothesis'),
  'new idea attaches to the Why step'
);
select ok(
  exists (select 1 from public.problem_solving_hypothesis_tests
    where hypothesis_id = (select id from pending_guard_ids where key = 'accepted_hypothesis')
      and expected_result = 'Seal moves by 2 mm' and completed_date is null),
  'combined acceptance creates the first pending test with its expected result'
);
select throws_ok(
  format('select public.accept_ai_hypothesis_with_first_test(%L, %L, %L, %L, %L)',
    (select id from pending_guard_ids where key = 'ai_proposal_fixture'),
    'Heat shifts the seal', 'Does heat shift seal alignment?', 'Seal moves by 2 mm', 'Measurement / data'),
  '55000', 'ai proposal is not pending', 'an accepted combined draft cannot be accepted again'
);

reset role;
select is(
  (select status from public.ai_proposals where id = (select id from pending_guard_ids where key = 'ai_proposal_fixture')),
  'accepted', 'combined draft is marked accepted'
);
select ok(
  exists (select 1 from public.ai_acceptance_provenance a
    join public.problem_solving_hypothesis_tests t on t.id = a.hypothesis_test_id
    where a.ai_proposal_id = (select id from pending_guard_ids where key = 'ai_proposal_fixture')
      and t.hypothesis_id = (select id from pending_guard_ids where key = 'accepted_hypothesis')),
  'combined acceptance links provenance to the first test'
);

select * from finish();
rollback;
