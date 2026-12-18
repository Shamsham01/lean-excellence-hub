begin;

select plan(95);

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
select is(
  (select status from public.problem_solving_hypotheses
   where id = (select id from disposition_ids where key = 'supported_hypothesis')),
  'testing', 'voiding the only Supports result returns the hypothesis to testing'
);
select is(
  (select row(from_status, to_status, changed_by_membership_id, reason)
   from public.problem_solving_hypothesis_status_history
   where hypothesis_id = (select id from disposition_ids where key = 'supported_hypothesis')
     and from_status = 'supported'),
  row('supported'::text, 'testing'::text,
    (select id from disposition_ids where key = 'membership'), 'Test result voided: Probe was uncalibrated'::text),
  'the rollback history records the actor and void reason'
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
select throws_ok(
  format('select public.discard_hypothesis(%L, %L)',
    (select id from disposition_ids where key = 'unused_hypothesis'), 'Again'),
  '55000', 'hypothesis is not in a discardable state', 'discard cannot be repeated'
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

select ok(
  to_regprocedure('private.delete_hypothesis_test(uuid)') is null
    and to_regprocedure('public.delete_hypothesis_test(uuid)') is null,
  'hard deletion RPCs have been removed'
);

-- The exact result sets also rule out any duplicate audit or outbox rows on replay.
select results_eq(
  $$ select event_action, actor_membership_id, event_outcome,
            coalesce(metadata ->> 'test_id', metadata ->> 'hypothesis_id'),
            metadata ->> 'reason'
     from public.business_audit_events
     where organisation_id = (select id from disposition_ids where key = 'organisation')
       and resource_record_id = (select id from disposition_ids where key = 'case')
       and event_action in ('hypothesis.discarded', 'hypothesis_test.cancelled', 'hypothesis_test.voided')
     order by event_action $$,
  $$ select fixture.action, (select id from disposition_ids where key = 'membership'),
            'succeeded'::text, ids.id::text, fixture.reason
     from (values
       ('hypothesis.discarded', 'unused_hypothesis', 'Duplicate idea'),
       ('hypothesis_test.cancelled', 'ai_accepted_test', 'Wrong setup'),
       ('hypothesis_test.voided', 'completed_test', 'Probe was uncalibrated')
     ) fixture(action, key, reason)
     join disposition_ids ids using (key)
     order by fixture.action $$,
  'cancel, void and discard each record one audit event with subject, actor and reason'
);

select results_eq(
  $$ select event_type, idempotency_key,
            coalesce(payload ->> 'test_id', payload ->> 'hypothesis_id'),
            payload ->> 'reason'
     from private.domain_event_outbox
     where organisation_id = (select id from disposition_ids where key = 'organisation')
       and resource_record_id = (select id from disposition_ids where key = 'case')
       and event_type in ('HypothesisDiscarded', 'HypothesisTestCancelled', 'HypothesisTestVoided')
     order by event_type $$,
  $$ select fixture.event_type, fixture.event_type || ':' || ids.id::text,
            ids.id::text, fixture.reason
     from (values
       ('HypothesisDiscarded', 'unused_hypothesis', 'Duplicate idea'),
       ('HypothesisTestCancelled', 'ai_accepted_test', 'Wrong setup'),
       ('HypothesisTestVoided', 'completed_test', 'Probe was uncalibrated')
     ) fixture(event_type, key, reason)
     join disposition_ids ids using (key)
     order by fixture.event_type $$,
  'cancel, void and discard each enqueue one event with the subject-specific key'
);

select results_eq(
  $$ select actor_membership_id, event_outcome, metadata ->> 'from', metadata ->> 'to', metadata ->> 'reason'
     from public.business_audit_events
     where organisation_id = (select id from disposition_ids where key = 'organisation')
       and resource_record_id = (select id from disposition_ids where key = 'case')
       and event_action = 'hypothesis.status_updated'
       and metadata ->> 'hypothesis_id' = (select id::text from disposition_ids where key = 'supported_hypothesis')
       and metadata ->> 'test_id' = (select id::text from disposition_ids where key = 'completed_test') $$,
  $$ select (select id from disposition_ids where key = 'membership'),
            'succeeded'::text, 'supported'::text, 'testing'::text, 'Probe was uncalibrated'::text $$,
  'voiding the final support writes exactly one rollback audit row'
);

select is(
  (select count(*) from private.domain_event_outbox e
   join public.business_audit_events a on a.organisation_id = e.organisation_id
     and a.resource_record_id = e.resource_record_id
     and e.idempotency_key = 'HypothesisStatusUpdated:' || (a.metadata ->> 'hypothesis_id') || ':' || a.id::text
   where e.organisation_id = (select id from disposition_ids where key = 'organisation')
     and e.resource_record_id = (select id from disposition_ids where key = 'case')
     and e.event_type = 'HypothesisStatusUpdated'
     and a.event_action = 'hypothesis.status_updated'
     and a.metadata ->> 'test_id' = (select id::text from disposition_ids where key = 'completed_test')
     and e.payload ->> 'hypothesis_id' = a.metadata ->> 'hypothesis_id'
     and e.payload ->> 'from_status' = 'supported' and e.payload ->> 'to_status' = 'testing'),
  1::bigint, 'the rollback event key includes the matching audit event ID'
);

-- Use separate cases for permission denials, terminal rows, and review scenarios.
create temporary table disposition_actors on commit drop as
select actor, gen_random_uuid() user_id, gen_random_uuid() session_id,
       'ps-disposition-' || actor || '@example.test' as email
from (values ('manager'), ('member'), ('reviewer'), ('outsider')) fixture(actor);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
select user_id, email, statement_timestamp(), statement_timestamp(), statement_timestamp(),
       '{"provider":"email","providers":["email"]}', '{}', false, false
from disposition_actors;

insert into auth.sessions (id, user_id, created_at, updated_at)
select session_id, user_id, statement_timestamp(), statement_timestamp()
from disposition_actors;

update private.identity_controls
set status = 'active', enrolment_status = 'complete', enrolment_completed_at = statement_timestamp()
where user_id in (select user_id from disposition_actors);

with members as (
  insert into public.organisation_memberships (organisation_id, user_id, status, activated_at)
  select (select id from disposition_ids where key = 'organisation'), user_id, 'active', statement_timestamp()
  from disposition_actors where actor <> 'outsider'
  returning id, user_id
)
insert into disposition_ids (key, id)
select actor || '_membership', members.id from members join disposition_actors using (user_id);

insert into disposition_ids (key, id)
select 'other_organisation', private.provision_organisation(
  user_id, 'ps-other-disposition-org', 'Other Disposition Organisation'
)
from disposition_actors where actor = 'outsider';

set local role authenticated;

insert into disposition_ids (key, id)
select 'reviewer_role', public.create_role_draft(
  (select id from disposition_ids where key = 'organisation'),
  'disposition-reviewer', 'Cause reviewer', 'Reviews cause verification'
);
select public.add_role_permission(
  (select id from disposition_ids where key = 'organisation'),
  (select id from disposition_ids where key = 'reviewer_role'), 'problem_solving.verify_cause'
);
select public.publish_role_version(
  (select id from disposition_ids where key = 'organisation'),
  (select id from disposition_ids where key = 'reviewer_role')
);
select public.grant_role_version(
  (select id from disposition_ids where key = 'organisation'),
  (select id from disposition_ids where key = 'reviewer_membership'),
  (select id from disposition_ids where key = 'reviewer_role'),
  'unit_subtree', (select id from disposition_ids where key = 'unit_root')
);

insert into disposition_ids (key, id)
select fixture.key, public.create_problem_solving_case_draft(
  fixture.title, (select id from disposition_ids where key = 'unit_root')
)
from (values
  ('access_case', 'Disposition access guards'),
  ('closed_case', 'Disposition closed case'),
  ('terminal_case', 'Disposition terminal hypotheses'),
  ('count_case', 'Disposition list count'),
  ('replay_case', 'Disposition mutation replay'),
  ('manager_case', 'Disposition refutes permission'),
  ('major_case', 'Disposition major support'),
  ('critical_case', 'Disposition critical refutes'),
  ('minor_case', 'Disposition minor support'),
  ('moderate_case', 'Disposition moderate support')
) fixture(key, title);

select public.activate_problem_solving_case(id, (select id from disposition_ids where key = 'rapid_method'))
from disposition_ids
where key in ('access_case', 'closed_case', 'terminal_case', 'count_case', 'replay_case', 'manager_case',
              'major_case', 'critical_case', 'minor_case', 'moderate_case');

reset role;

update public.problem_solving_cases c
set severity = fixture.severity
from (values ('major_case', 'major'), ('critical_case', 'critical'), ('minor_case', 'minor'),
             ('moderate_case', 'moderate')) fixture(key, severity)
join disposition_ids ids using (key)
where c.id = ids.id;

-- Case ownership authorises management without granting verification.
update public.problem_solving_cases
set owner_membership_id = (select id from disposition_ids where key = 'manager_membership')
where id = (select id from disposition_ids where key = 'manager_case');

with fixtures(key, case_key, status) as (values
  ('access_hypothesis', 'access_case', 'testing'),
  ('access_unused', 'access_case', 'proposed'),
  ('closed_hypothesis', 'closed_case', 'testing'),
  ('closed_unused', 'closed_case', 'proposed'),
  ('terminal_verified', 'terminal_case', 'verified'),
  ('terminal_rejected', 'terminal_case', 'rejected'),
  ('terminal_superseded', 'terminal_case', 'superseded'),
  ('terminal_discarded', 'terminal_case', 'discarded'),
  ('count_live', 'count_case', 'supported'),
  ('count_unused', 'count_case', 'proposed'),
  ('manager_hypothesis', 'manager_case', 'testing'),
  ('major_hypothesis', 'major_case', 'testing'),
  ('critical_hypothesis', 'critical_case', 'testing'),
  ('minor_hypothesis', 'minor_case', 'testing'),
  ('moderate_hypothesis', 'moderate_case', 'testing'),
  ('major_evidence_only', 'major_case', 'testing'),
  ('major_void_then_verify', 'major_case', 'supported'),
  ('critical_self_support', 'critical_case', 'testing'),
  ('critical_legacy_support', 'critical_case', 'testing'),
  ('manager_interview_hypothesis', 'manager_case', 'supported'),
  ('replay_hypothesis', 'replay_case', 'testing')
), inserted as (
  insert into public.problem_solving_hypotheses (
    organisation_id, problem_solving_case_id, statement, status, created_by_membership_id,
    verified_at, verified_by_membership_id, verification_rationale, rejected_at, rejected_by_membership_id
  )
  select org.id, c.id, f.key, f.status, actor.id,
    case when f.status = 'verified' then statement_timestamp() end,
    case when f.status = 'verified' then actor.id end,
    case when f.status = 'verified' then 'Fixture verification' end,
    case when f.status = 'rejected' then statement_timestamp() end,
    case when f.status = 'rejected' then actor.id end
  from fixtures f
  join disposition_ids c on c.key = f.case_key
  join disposition_ids org on org.key = 'organisation'
  join disposition_ids actor on actor.key = 'membership'
  returning statement, id
)
insert into disposition_ids (key, id) select statement, id from inserted;

-- Include historical rows that predate automatic recorder tracking.
with fixtures(key, hypothesis_key, days_ago, conclusion) as (
  values
    ('access_pending', 'access_hypothesis', null::integer, null::text),
    ('access_completed', 'access_hypothesis', 1, 'supports'),
    ('closed_pending', 'closed_hypothesis', null, null),
    ('closed_completed', 'closed_hypothesis', 1, 'supports'),
    ('count_support_one', 'count_live', 2, 'supports'),
    ('count_support_two', 'count_live', 1, 'supports'),
    ('manager_old_refutes', 'manager_hypothesis', 3, 'refutes'),
    ('manager_supports', 'manager_hypothesis', 2, 'supports'),
    ('manager_inconclusive', 'manager_hypothesis', 1, 'inconclusive'),
    ('manager_latest_refutes', 'manager_hypothesis', 0, 'refutes'),
    ('major_pending', 'major_hypothesis', null, null),
    ('critical_supports', 'critical_hypothesis', 1, 'supports'),
    ('critical_refutes', 'critical_hypothesis', 0, 'refutes'),
    ('minor_pending', 'minor_hypothesis', null, null),
    ('moderate_pending', 'moderate_hypothesis', null, null),
    ('major_void_pending', 'major_void_then_verify', null, null),
    ('critical_self_pending', 'critical_self_support', null, null),
    ('critical_legacy_test', 'critical_legacy_support', 1, 'supports'),
    ('manager_interview_support', 'manager_interview_hypothesis', 1, 'supports')
  union all
  select h.key || '_' || t.suffix, h.key, t.days_ago, t.conclusion
  from disposition_ids h
  cross join (values ('pending', null::integer, null::text), ('completed', 1, 'supports'))
    t(suffix, days_ago, conclusion)
  where h.key in ('terminal_verified', 'terminal_rejected', 'terminal_superseded', 'terminal_discarded')
), inserted as (
  insert into public.problem_solving_hypothesis_tests (
    organisation_id, problem_solving_case_id, hypothesis_id, test_question, method, expected_result,
    completed_date, actual_result, conclusion, owner_membership_id, created_by_membership_id
  )
  select h.organisation_id, h.problem_solving_case_id, h.id, f.key,
    case when f.key = 'manager_interview_support' then 'Interview' else 'Measurement / data' end,
    'Fixture reading',
    current_date - f.days_ago, case when f.conclusion is not null then 'Observed fixture reading' end,
    f.conclusion, h.created_by_membership_id,
    case when f.key = 'major_pending' then (select id from disposition_ids where key = 'reviewer_membership')
         else h.created_by_membership_id end
  from fixtures f
  join disposition_ids ids on ids.key = f.hypothesis_key
  join public.problem_solving_hypotheses h on h.id = ids.id
  returning test_question, id
)
insert into disposition_ids (key, id) select test_question, id from inserted;

create temporary table disposition_denials on commit drop as
select case_fixture.scenario, rpc.name, rpc.error_message, ids.id,
       coalesce(to_jsonb(t), to_jsonb(h)) as original_row
from (values ('access'), ('closed')) case_fixture(scenario)
cross join (values
  ('cancel_hypothesis_test', 'pending', 'hypothesis test change is not authorised'),
  ('void_hypothesis_test', 'completed', 'hypothesis test change is not authorised'),
  ('discard_hypothesis', 'unused', 'hypothesis discard is not authorised')
) rpc(name, subject, error_message)
join disposition_ids ids on ids.key = case_fixture.scenario || '_' || rpc.subject
left join public.problem_solving_hypothesis_tests t on t.id = ids.id
left join public.problem_solving_hypotheses h on h.id = ids.id;

grant select (scenario, name, error_message, id) on disposition_denials to authenticated;

set local role authenticated;

select throws_ok(
  format('select public.void_hypothesis_test(%L, %L)', id, 'Invalid result'),
  '55000', 'cannot change tests for a hypothesis in terminal state', 'void denied on ' || key
)
from disposition_ids where key ~ '^terminal_.*_completed$';

select throws_ok(
  format('select public.cancel_hypothesis_test(%L, %L)', id, 'Invalid plan'),
  '55000', 'cannot change tests for a hypothesis in terminal state', 'cancel denied on ' || key
)
from disposition_ids where key ~ '^terminal_.*_pending$';

select is(
  (select count(*) from public.problem_solving_hypothesis_tests
   where hypothesis_id = h.id and cancelled_at is null and voided_at is null),
  2::bigint, 'pending and completed tests remain untouched on ' || h.key
)
from disposition_ids h
where h.key in ('terminal_verified', 'terminal_rejected', 'terminal_superseded', 'terminal_discarded');

select public.cancel_problem_solving_case(
  (select id from disposition_ids where key = 'closed_case'), 'Case guard'
);
select throws_ok(
  format('select public.%I(%L, %L)', name, id, 'Disposition denied'),
  '55000', 'case is closed; hypothesis cannot be changed', 'closed case blocks ' || name
)
from disposition_denials where scenario = 'closed';

select is(
  public.get_problem_solving_list(target_search => 'Disposition list count') #>> '{items,0,hypothesis_count}',
  '2', 'case initially lists both hypotheses'
);
select ok(
  public.discard_hypothesis((select id from disposition_ids where key = 'count_unused'), 'Duplicate'),
  'discard the unused hypothesis from the list count'
);
select is(
  public.get_problem_solving_list(target_search => 'Disposition list count') #>> '{items,0,hypothesis_count}',
  '1', 'case list count excludes the discarded hypothesis'
);

select ok(
  public.void_hypothesis_test((select id from disposition_ids where key = 'count_support_one'), 'Probe error'),
  'one of two Supports results can be voided'
);
select is(
  (select status from public.problem_solving_hypotheses
   where id = (select id from disposition_ids where key = 'count_live')),
  'supported', 'the other Supports result keeps the hypothesis supported'
);
select is(
  (select count(*) from public.problem_solving_hypothesis_status_history
   where hypothesis_id = (select id from disposition_ids where key = 'count_live')),
  0::bigint, 'void adds no status history while the hypothesis remains supported'
);

reset role;

select set_config('request.jwt.claims',
  jsonb_build_object('sub', user_id, 'role', 'authenticated', 'session_id', session_id, 'email', email)::text, true)
from disposition_actors where actor = 'member';
set local role authenticated;
select public.switch_organisation((select id from disposition_ids where key = 'organisation'));

select throws_ok(
  format('select public.%I(%L, %L)', name, id, 'Disposition denied'),
  '42501', error_message, 'non-manager cannot ' || name
)
from disposition_denials where scenario = 'access';

reset role;

select set_config('request.jwt.claims',
  jsonb_build_object('sub', user_id, 'role', 'authenticated', 'session_id', session_id, 'email', email)::text, true)
from disposition_actors where actor = 'outsider';
set local role authenticated;
select public.switch_organisation((select id from disposition_ids where key = 'other_organisation'));

select throws_ok(
  format('select public.%I(%L, %L)', name, id, 'Disposition denied'),
  '42501', error_message, 'cross-organisation caller cannot ' || name
)
from disposition_denials where scenario = 'access';

reset role;

select is(
  coalesce(to_jsonb(t), to_jsonb(h)), d.original_row,
  d.scenario || ' denials leave the target of ' || d.name || ' unchanged'
)
from disposition_denials d
left join public.problem_solving_hypothesis_tests t on t.id = d.id
left join public.problem_solving_hypotheses h on h.id = d.id;

-- Link evidence to the hypotheses as the organisation owner.
select set_config(
  'request.jwt.claims',
  '{"sub":"a1720000-0000-0000-0000-000000000001","role":"authenticated","session_id":"a1730000-0000-0000-0000-000000000001","email":"ps-disposition-owner@example.test"}',
  true
);
set local role authenticated;
select public.switch_organisation((select id from disposition_ids where key = 'organisation'));

insert into disposition_ids (key, id)
select cases.key || '_evidence_attachment', upload.attachment_id
from disposition_ids cases
cross join lateral public.initiate_attachment_upload(
  cases.id, 'independent-reading.pdf', 'application/pdf', 2048
) upload
where cases.key in ('major_case', 'manager_case');

select public.confirm_attachment_upload(id)
from disposition_ids where key in ('major_case_evidence_attachment', 'manager_case_evidence_attachment');

select public.link_problem_solving_evidence(
  cases.id, attachments.id, target_hypothesis_id => hypotheses.id
)
from (values
  ('major_case', 'major_evidence_only'),
  ('major_case', 'major_void_then_verify'),
  ('manager_case', 'manager_interview_hypothesis')
) fixtures(case_key, hypothesis_key)
join disposition_ids cases on cases.key = fixtures.case_key
join disposition_ids attachments on attachments.key = fixtures.case_key || '_evidence_attachment'
join disposition_ids hypotheses on hypotheses.key = fixtures.hypothesis_key;

reset role;

select set_config('request.jwt.claims',
  jsonb_build_object('sub', user_id, 'role', 'authenticated', 'session_id', session_id, 'email', email)::text, true)
from disposition_actors where actor = 'manager';
set local role authenticated;
select public.switch_organisation((select id from disposition_ids where key = 'organisation'));

select throws_ok(
  format('select public.void_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'manager_latest_refutes'), 'Meter error'),
  '42501', 'verify_cause permission is required', 'manager cannot remove the latest Refutes verification blocker'
);
select is(
  (select voided_at from public.problem_solving_hypothesis_tests
   where id = (select id from disposition_ids where key = 'manager_latest_refutes')),
  null::timestamptz, 'denied void leaves the latest Refutes result intact'
);
select ok(
  public.void_hypothesis_test((select id from disposition_ids where key = 'manager_old_refutes'), 'Old meter error'),
  'manager can void an older Refutes result'
);
select ok(
  public.void_hypothesis_test((select id from disposition_ids where key = 'manager_inconclusive'), 'Unreadable meter'),
  'manager can void an inconclusive result'
);
select throws_ok(
  format('select public.void_hypothesis_test(%L, %L)',
    (select id from disposition_ids where key = 'manager_interview_support'), 'Interview was unreliable'),
  '42501', 'verify_cause permission is required',
  'manager cannot clear the interview-only blocker by voiding the last Supports result'
);
select is(
  (select voided_at from public.problem_solving_hypothesis_tests
   where id = (select id from disposition_ids where key = 'manager_interview_support')),
  null::timestamptz, 'denied interview void leaves the Supports result intact'
);

reset role;

select set_config(
  'request.jwt.claims',
  '{"sub":"a1720000-0000-0000-0000-000000000001","role":"authenticated","session_id":"a1730000-0000-0000-0000-000000000001","email":"ps-disposition-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.void_hypothesis_test((select id from disposition_ids where key = 'manager_latest_refutes'), 'Meter error'),
  'member with verify permission can void the latest Refutes result'
);

select public.complete_hypothesis_test(
  (select id from disposition_ids where key = 'major_pending'), 'The reading confirms the cause', 'supports'
);
select is(
  (select completed_by_membership_id from public.problem_solving_hypothesis_tests
   where id = (select id from disposition_ids where key = 'major_pending')),
  (select id from disposition_ids where key = 'membership'),
  'completion records the member who entered the result'
);

select public.void_hypothesis_test(
  (select id from disposition_ids where key = 'critical_refutes'), 'Meter was out of calibration'
);

select throws_ok(
  format('select public.verify_cause_hypothesis(%L, %L)', id, 'Verified with measurement'),
  '42501', 'A different reviewer must verify this cause. Add another verifier to the case, or lower the case severity.',
  'own evidence blocks verification for ' || key
)
from disposition_ids where key in ('major_hypothesis', 'critical_hypothesis');

select is(
  (select status from public.problem_solving_hypotheses where id = ids.id),
  'testing', ids.key || ' remains unverified after the recorder is denied'
)
from disposition_ids ids where key in ('major_hypothesis', 'critical_hypothesis');

select public.complete_hypothesis_test(
  (select id from disposition_ids where key = 'minor_pending'), 'The reading confirms the cause', 'supports'
);
select ok(
  public.verify_cause_hypothesis(
    (select id from disposition_ids where key = 'minor_hypothesis'), 'Verified with measurement'
  ),
  'the same member can record support and verify a cause on a minor case'
);

select public.complete_hypothesis_test(
  (select id from disposition_ids where key = 'moderate_pending'), 'The reading confirms the cause', 'supports'
);
select ok(
  public.verify_cause_hypothesis((select id from disposition_ids where key = 'moderate_hypothesis'), 'Verified with measurement'),
  'the same member can record support and verify a cause on a moderate case'
);

select ok(
  public.verify_cause_hypothesis((select id from disposition_ids where key = 'major_evidence_only'), 'Linked measurements confirm the cause'),
  'a major case with no test results can be verified from linked evidence and rationale'
);

select public.complete_hypothesis_test(
  (select id from disposition_ids where key = 'major_void_pending'), 'The reading supports the cause', 'supports'
);
select ok(
  public.void_hypothesis_test((select id from disposition_ids where key = 'major_void_pending'), 'Use the independent reading'),
  'the recorder can void their own supporting result'
);
select is(
  (select status from public.problem_solving_hypotheses
   where id = (select id from disposition_ids where key = 'major_void_then_verify')),
  'supported', 'existing hypothesis evidence links prevent a rollback when the final Supports is voided'
);
select ok(
  public.verify_cause_hypothesis((select id from disposition_ids where key = 'major_void_then_verify'), 'Independent reading confirms the cause'),
  'the recorder can verify from linked evidence after their own Supports is voided'
);

select public.complete_hypothesis_test(
  (select id from disposition_ids where key = 'critical_self_pending'), 'The reading confirms the cause', 'supports'
);
select throws_ok(
  format('select public.verify_cause_hypothesis(%L, %L)',
    (select id from disposition_ids where key = 'critical_self_support'), 'Verified with measurement'),
  '42501', 'A different reviewer must verify this cause. Add another verifier to the case, or lower the case severity.',
  'a member cannot verify a critical cause using their own active Supports result'
);
select is(
  (select completed_by_membership_id from public.problem_solving_hypothesis_tests
   where id = (select id from disposition_ids where key = 'critical_legacy_test')),
  null::uuid, 'the legacy Supports result has no recorded completion actor'
);
select ok(
  public.verify_cause_hypothesis((select id from disposition_ids where key = 'critical_legacy_support'), 'Reviewed the legacy measurements'),
  'a legacy Supports result with an unknown recorder does not block critical verification'
);

insert into disposition_ids (key, id)
select 'replay_test', public.create_hypothesis_test(
  (select id from disposition_ids where key = 'replay_hypothesis'),
  'Does the sample match the reference?', 'Readings agree', 'Measurement / data',
  target_mutation_key => 'disposition-replay-cancelled'
);
select is(
  public.create_hypothesis_test(
    (select id from disposition_ids where key = 'replay_hypothesis'),
    'Does the sample match the reference?', 'Readings agree', 'Measurement / data',
    target_mutation_key => 'disposition-replay-cancelled'
  ),
  (select id from disposition_ids where key = 'replay_test'), 'an active test replays to the original ID'
);
select ok(
  public.cancel_hypothesis_test((select id from disposition_ids where key = 'replay_test'), 'Sample spoiled'),
  'cancel the keyed test before replay'
);
select throws_ok(
  format('select public.create_hypothesis_test(%L, %L, %L, %L, target_mutation_key => %L)',
    (select id from disposition_ids where key = 'replay_hypothesis'), 'Does the sample match the reference?',
    'Readings agree', 'Measurement / data', 'disposition-replay-cancelled'),
  '55000', 'This test was cancelled. Plan a new test instead.', 'a cancelled test cannot replay as a successful creation'
);

reset role;

select set_config('request.jwt.claims',
  jsonb_build_object('sub', user_id, 'role', 'authenticated', 'session_id', session_id, 'email', email)::text, true)
from disposition_actors where actor = 'reviewer';
set local role authenticated;
select public.switch_organisation((select id from disposition_ids where key = 'organisation'));

select ok(
  public.verify_cause_hypothesis(id, 'Independently reviewed the readings'),
  'different reviewer verifies ' || key
)
from disposition_ids where key in ('major_hypothesis', 'critical_hypothesis');

reset role;

select * from finish();
rollback;
