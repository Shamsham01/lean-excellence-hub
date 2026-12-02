begin;

select plan(29);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'a1720000-0000-0000-0000-000000000001',
  'ps-disposition-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table disposition_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on disposition_ids to authenticated;

insert into disposition_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'a1720000-0000-0000-0000-000000000001',
    'ps-disposition-org',
    'Problem Solving Hypotheses Organisation'
  )
);

insert into disposition_ids (key, id)
select 'membership', m.id from public.organisation_memberships m
where m.organisation_id = (select id from disposition_ids where key = 'organisation')
  and m.user_id = 'a1720000-0000-0000-0000-000000000001';

update public.organisation_memberships set display_name = 'Jan Test Lead'
where id = (select id from disposition_ids where key = 'membership');

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'a1730000-0000-0000-0000-000000000001',
  'a1720000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"a1720000-0000-0000-0000-000000000001","role":"authenticated","session_id":"a1730000-0000-0000-0000-000000000001","email":"ps-disposition-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from disposition_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into disposition_ids (key, id)
select 'unit_root', public.create_organisation_unit(
  (select id from disposition_ids where key = 'organisation'),
  null,
  'hypothesis-site',
  'Hypothesis Site',
  'site'
);

insert into disposition_ids (key, id)
select 'rapid_method', method_row.id
from public.problem_solving_methods method_row
where method_row.organisation_id = (select id from disposition_ids where key = 'organisation')
  and method_row.builtin_code = 'rapid_rca';

insert into disposition_ids (key, id)
select 'case', public.create_problem_solving_case_draft(
  'Hypothesis verification case',
  (select id from disposition_ids where key = 'unit_root')
);

select ok(
  public.activate_problem_solving_case(
    (select id from disposition_ids where key = 'case'),
    (select id from disposition_ids where key = 'rapid_method')
  ),
  'case activates for hypothesis tests'
);

insert into disposition_ids (key, id)
select fixture.key, public.create_hypothesis(
  (select id from disposition_ids where key = 'case'), fixture.statement
)
from (values
  ('pending_hypothesis', 'An adjustment changes clearance'),
  ('supported_hypothesis', 'Excess temperature warps the seal'),
  ('unused_hypothesis', 'Unused idea about material'),
  ('verified_hypothesis', 'Known cause')
) fixture(key, statement);

insert into disposition_ids (key, id)
select 'ai_accepted_test', public.create_hypothesis_test(
  (select id from disposition_ids where key = 'pending_hypothesis'),
  'Does the adjustment change clearance?', 'Clearance falls by 0.1 mm', 'Measurement / data'
)
union all
select 'completed_test', public.create_hypothesis_test(
  (select id from disposition_ids where key = 'supported_hypothesis'),
  'Does the seal warp above its rated temperature?', 'Warp exceeds 0.2 mm', 'Direct observation'
)
union all
select 'verification_test', public.create_hypothesis_test(
  (select id from disposition_ids where key = 'verified_hypothesis'),
  'Does the trial reproduce the defect?', 'Defect recurs', 'Direct observation'
);

reset role;

insert into disposition_ids (key, id)
values ('ai_session_fixture', gen_random_uuid()),
       ('ai_run_fixture', gen_random_uuid()),
       ('ai_proposal_fixture', gen_random_uuid()),
       ('ai_provenance_fixture', gen_random_uuid());

insert into public.ai_sessions (
  id, organisation_id, created_by_membership_id, mode, context_type,
  problem_solving_case_id
)
values (
  (select id from disposition_ids where key = 'ai_session_fixture'),
  (select id from disposition_ids where key = 'organisation'),
  (select id from disposition_ids where key = 'membership'),
  'facilitate',
  'problem_solving',
  (select id from disposition_ids where key = 'case')
);

insert into public.ai_runs (
  id, organisation_id, ai_session_id, requested_by_membership_id,
  provider, model, prompt_key, prompt_version, prompt_hash, status
)
values (
  (select id from disposition_ids where key = 'ai_run_fixture'),
  (select id from disposition_ids where key = 'organisation'),
  (select id from disposition_ids where key = 'ai_session_fixture'),
  (select id from disposition_ids where key = 'membership'),
  'fake', 'fake-model', 'problem_solving_facilitator', 'v1', 'pps-408-hash',
  'completed'
);

insert into public.ai_proposals (
  id, organisation_id, ai_session_id, ai_run_id, proposal_type, payload_json,
  human_explanation, problem_solving_case_id, status
)
values (
  (select id from disposition_ids where key = 'ai_proposal_fixture'),
  (select id from disposition_ids where key = 'organisation'),
  (select id from disposition_ids where key = 'ai_session_fixture'),
  (select id from disposition_ids where key = 'ai_run_fixture'),
  'hypothesis_test',
  '{}'::jsonb,
  'Test whether recovery criteria are missing.',
  (select id from disposition_ids where key = 'case'),
  'accepted'
);

insert into public.ai_acceptance_provenance (
  id, organisation_id, ai_proposal_id, accepted_by_membership_id, ai_run_id,
  hypothesis_test_id
)
values (
  (select id from disposition_ids where key = 'ai_provenance_fixture'),
  (select id from disposition_ids where key = 'organisation'),
  (select id from disposition_ids where key = 'ai_proposal_fixture'),
  (select id from disposition_ids where key = 'membership'),
  (select id from disposition_ids where key = 'ai_run_fixture'),
  (select id from disposition_ids where key = 'ai_accepted_test')
);

set local role authenticated;

select throws_ok(
  format('select public.cancel_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'ai_accepted_test'), E' \t\n'),
  '22023', 'a reason of 1 to 2000 characters is required to cancel a test',
  'cancel requires a reason'
);
select throws_ok(
  format('select public.void_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'ai_accepted_test'), 'The method changed'),
  '55000', 'only completed hypothesis test results can be voided', 'pending test cannot be voided'
);
select throws_ok(
  format('select public.discard_hypothesis(%L, %L)',
    (select id from disposition_ids where key = 'pending_hypothesis'), 'Unused'),
  '55000', 'only hypotheses with no tests can be discarded', 'pending test prevents discard'
);
select ok(
  public.cancel_hypothesis_test(
    (select id from disposition_ids where key = 'ai_accepted_test'), '  Wrong setup  '
  ),
  'LeanAI-accepted pending test can be cancelled'
);
select ok(
  exists (select 1 from public.problem_solving_hypothesis_tests
    where id = (select id from disposition_ids where key = 'ai_accepted_test')
      and cancelled_at is not null and completed_date is null
      and cancelled_by_membership_id = (select id from disposition_ids where key = 'membership')
      and cancelled_reason = 'Wrong setup'),
  'cancel preserves the row and records actor, timestamp and trimmed reason'
);
select is(
  public.get_hypothesis_test_disposition_names((select id from disposition_ids where key = 'case'))
    ->> (select id::text from disposition_ids where key = 'membership'),
  'Jan Test Lead',
  'case readers can resolve the recorded actor label'
);
select throws_ok(
  format('select public.cancel_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'ai_accepted_test'), 'Again'),
  '55000', 'hypothesis test is already cancelled', 'cancel cannot be repeated'
);
select throws_ok(
  format('select public.complete_hypothesis_test(%L, %L, %L)',
    (select id from disposition_ids where key = 'ai_accepted_test'), 'Result', 'supports'),
  '55000', 'cancelled hypothesis tests cannot be completed', 'cancelled test cannot be completed'
);
select throws_ok(
  format('select public.delete_hypothesis_test(%L)',
    (select id from disposition_ids where key = 'ai_accepted_test')),
  '55000', 'only pending hypothesis tests can be deleted', 'legacy deletion preserves cancelled test'
);
select throws_ok(
  format('select public.discard_hypothesis(%L, %L)',
    (select id from disposition_ids where key = 'pending_hypothesis'), 'Unused'),
  '55000', 'only hypotheses with no tests can be discarded', 'cancelled test still prevents discard'
);

select ok(
  public.complete_hypothesis_test(
    (select id from disposition_ids where key = 'completed_test'), 'Seal warped by 0.4 mm', 'supports'
  ),
  'supporting result recorded'
);
select ok(
  public.update_hypothesis_status((select id from disposition_ids where key = 'supported_hypothesis'), 'supported'),
  'supporting hypothesis moved to supported'
);
select throws_ok(
  format('select public.cancel_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'completed_test'), 'Wrong setup'),
  '55000', 'only pending hypothesis tests can be cancelled', 'completed test cannot be cancelled'
);
select throws_ok(
  format('select public.void_hypothesis_test(%L, null)',
    (select id from disposition_ids where key = 'completed_test')),
  '22023', 'a reason of 1 to 2000 characters is required to void a result', 'void requires a reason'
);
select ok(
  public.void_hypothesis_test((select id from disposition_ids where key = 'completed_test'), '  Probe was uncalibrated  '),
  'completed result can be voided'
);
select ok(
  exists (select 1 from public.problem_solving_hypothesis_tests
    where id = (select id from disposition_ids where key = 'completed_test')
      and voided_at is not null and cancelled_at is null
      and voided_by_membership_id = (select id from disposition_ids where key = 'membership')
      and voided_reason = 'Probe was uncalibrated'
      and actual_result = 'Seal warped by 0.4 mm' and conclusion = 'supports'),
  'void preserves the original result and records actor, timestamp and trimmed reason'
);
select throws_ok(
  format('select public.void_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'completed_test'), 'Again'),
  '55000', 'hypothesis test result is already voided', 'void cannot be repeated'
);
select throws_ok(
  format('select public.verify_cause_hypothesis(%L, %L)',
    (select id from disposition_ids where key = 'supported_hypothesis'), 'Only support was voided'),
  '55000',
  'verification requires a completed test with supports conclusion or hypothesis evidence with verification rationale',
  'voided support cannot verify a hypothesis'
);

select throws_ok(
  format('select public.discard_hypothesis(%L, null)',
    (select id from disposition_ids where key = 'unused_hypothesis')),
  '22023', 'a reason of 1 to 2000 characters is required to discard an idea', 'discard requires a reason'
);
select ok(
  public.discard_hypothesis((select id from disposition_ids where key = 'unused_hypothesis'), '  Duplicate idea  '),
  'unused hypothesis can be discarded'
);
select is(
  (select status from public.problem_solving_hypotheses where id = (select id from disposition_ids where key = 'unused_hypothesis')),
  'discarded', 'discard retains the hypothesis in terminal status'
);
select ok(
  exists (select 1 from public.problem_solving_hypothesis_status_history
    where hypothesis_id = (select id from disposition_ids where key = 'unused_hypothesis')
      and from_status = 'proposed' and to_status = 'discarded' and reason = 'Duplicate idea'
      and changed_by_membership_id = (select id from disposition_ids where key = 'membership')),
  'discard appends status history with the actor and reason'
);
select throws_ok(
  format('select public.create_hypothesis_test(%L, %L, %L, %L)',
    (select id from disposition_ids where key = 'unused_hypothesis'), 'A question?', 'A result', 'Observation'),
  '55000', 'cannot create tests for a hypothesis in terminal state', 'discarded idea cannot gain a test'
);
select throws_ok(
  format('select public.reject_cause_hypothesis(%L, %L)',
    (select id from disposition_ids where key = 'unused_hypothesis'), 'A reason'),
  '55000', 'hypothesis is not in a rejectable state', 'discarded idea cannot be rejected'
);

select public.complete_hypothesis_test(
  (select id from disposition_ids where key = 'verification_test'), 'Defect recurred', 'supports'
);
select public.update_hypothesis_status((select id from disposition_ids where key = 'verified_hypothesis'), 'supported');
select public.verify_cause_hypothesis((select id from disposition_ids where key = 'verified_hypothesis'), 'Trial confirmed the defect');
select throws_ok(
  format('select public.discard_hypothesis(%L, %L)',
    (select id from disposition_ids where key = 'verified_hypothesis'), 'Duplicate'),
  '55000', 'hypothesis is not in a discardable state', 'verified hypothesis cannot be discarded'
);

select public.cancel_problem_solving_case((select id from disposition_ids where key = 'case'), 'Case guard');
select throws_ok(
  format('select public.cancel_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'ai_accepted_test'), 'Reason'),
  '55000', 'case is closed; hypothesis cannot be changed', 'closed case blocks disposition'
);

reset role;
select is(
  (select hypothesis_test_id from public.ai_acceptance_provenance
   where id = (select id from disposition_ids where key = 'ai_provenance_fixture')),
  (select id from disposition_ids where key = 'ai_accepted_test'),
  'LeanAI acceptance provenance stays attached to the cancelled test'
);

select * from finish();
rollback;
