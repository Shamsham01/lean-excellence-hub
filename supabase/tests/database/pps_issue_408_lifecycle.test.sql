begin;

select plan(51);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'b2a00000-0000-0000-0000-000000000001',
  'pps-408-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table pps_408_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on pps_408_ids to authenticated, lean_hub_private_owner;

insert into pps_408_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'b2a00000-0000-0000-0000-000000000001',
    'pps-408-org',
    'PPS 408 Lifecycle Organisation'
  )
);

insert into auth.users (id, email, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous)
values
  ('b2a00000-0000-0000-0000-000000000002', 'pps-408-member@example.test', statement_timestamp(), statement_timestamp(), statement_timestamp(), '{"provider":"email","providers":["email"]}', '{}', false, false),
  ('b2a00000-0000-0000-0000-000000000003', 'pps-408-inactive@example.test', statement_timestamp(), statement_timestamp(), statement_timestamp(), '{"provider":"email","providers":["email"]}', '{}', false, false);
insert into public.organisation_memberships (organisation_id, user_id, status, activated_at, inactivated_at, status_reason)
values
  ((select id from pps_408_ids where key = 'organisation'), 'b2a00000-0000-0000-0000-000000000002', 'active', statement_timestamp(), null, null),
  ((select id from pps_408_ids where key = 'organisation'), 'b2a00000-0000-0000-0000-000000000003', 'inactive', statement_timestamp(), statement_timestamp(), 'Test inactive member');
update private.identity_controls set status = 'active', enrolment_status = 'complete', enrolment_completed_at = statement_timestamp()
where user_id = 'b2a00000-0000-0000-0000-000000000002';
insert into pps_408_ids (key, id)
select case when user_id = 'b2a00000-0000-0000-0000-000000000002' then 'member_b' else 'inactive' end, id
from public.organisation_memberships where organisation_id = (select id from pps_408_ids where key = 'organisation')
  and user_id in ('b2a00000-0000-0000-0000-000000000002', 'b2a00000-0000-0000-0000-000000000003');
insert into auth.sessions (id, user_id, created_at, updated_at)
values ('b2a10000-0000-0000-0000-000000000002', 'b2a00000-0000-0000-0000-000000000002', statement_timestamp(), statement_timestamp());

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'b2a10000-0000-0000-0000-000000000001',
  'b2a00000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b2a00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2a10000-0000-0000-0000-000000000001","email":"pps-408-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from pps_408_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into pps_408_ids (key, id)
select 'unit', public.create_organisation_unit(
  (select id from pps_408_ids where key = 'organisation'),
  null,
  'pps-408-site',
  'PPS 408 Site',
  'site'
);

select public.grant_role_version(
  (select id from pps_408_ids where key = 'organisation'),
  (select id from pps_408_ids where key = 'member_b'),
  (select rv.id from public.role_versions rv join public.roles r on r.id = rv.role_id
   where rv.organisation_id = (select id from pps_408_ids where key = 'organisation') and r.canonical_name = 'manager' and rv.status = 'published'),
  'unit_subtree', (select id from pps_408_ids where key = 'unit')
);

insert into pps_408_ids (key, id)
select 'method', method_row.id
from public.problem_solving_methods method_row
where method_row.organisation_id = (select id from pps_408_ids where key = 'organisation')
  and method_row.builtin_code = 'rapid_rca';

insert into pps_408_ids (key, id)
select 'case', public.create_problem_solving_case_draft(
  'PPS 408 lifecycle case',
  (select id from pps_408_ids where key = 'unit')
);

select ok(
  public.activate_problem_solving_case(
    (select id from pps_408_ids where key = 'case'),
    (select id from pps_408_ids where key = 'method')
  ),
  'case activated'
);

insert into pps_408_ids (key, id)
select 'membership', membership_row.id
from public.organisation_memberships membership_row
where membership_row.organisation_id = (select id from pps_408_ids where key = 'organisation')
  and membership_row.user_id = 'b2a00000-0000-0000-0000-000000000001';

select ok(
  public.upsert_problem_solving_sustain_plan(
    (select id from pps_408_ids where key = 'case'),
    'Updated work standard on line 3',
    (select id from pps_408_ids where key = 'membership'),
    'Weekly gemba audit of standard adherence',
    (current_date + 30)
  ),
  'sustain plan upserted on open case'
);

select is(
  public.get_problem_solving_detail((select id from pps_408_ids where key = 'case'))->>'sustain_plan_standardised',
  'Updated work standard on line 3',
  'detail exposes sustain_plan_standardised on case'
);

select throws_ok(
  format(
    'select public.upsert_problem_solving_sustain_plan(%L::uuid, %L, null, %L, %L::date)',
    (select id from pps_408_ids where key = 'case'),
    'Standard work',
    'Weekly audit',
    (current_date + 30)::text
  ),
  '22023',
  'sustain plan owner is required',
  'sustain plan rejects missing owner'
);

select throws_ok(
  format(
    'select public.upsert_problem_solving_sustain_plan(%L::uuid, %L, %L, %L, null)',
    (select id from pps_408_ids where key = 'case'),
    'Standard work',
    (select id from pps_408_ids where key = 'membership'),
    'Weekly audit'
  ),
  '22023',
  'sustain plan review date is required',
  'sustain plan rejects missing review date'
);

select throws_ok(
  format(
    'select public.upsert_problem_solving_sustain_plan(%L::uuid, %L, %L, %L, %L::date)',
    (select id from pps_408_ids where key = 'case'),
    'Standard work',
    (select id from pps_408_ids where key = 'membership'),
    'Weekly audit',
    '2020-01-01'
  ),
  '22023',
  'sustain plan review date cannot be in the past',
  'sustain plan rejects past review date'
);

select throws_ok(
  format(
    'select public.upsert_problem_solving_sustain_plan(%L::uuid, %L, %L, %L, %L::date)',
    (select id from pps_408_ids where key = 'case'),
    '   ',
    (select id from pps_408_ids where key = 'membership'),
    'Weekly audit',
    (current_date + 30)::text
  ),
  '22023',
  'sustain plan standardised text is required',
  'sustain plan rejects missing standardised text'
);

select throws_ok(
  format(
    'select public.upsert_problem_solving_sustain_plan(%L::uuid, %L, %L, %L, %L::date)',
    (select id from pps_408_ids where key = 'case'),
    'Standard work',
    (select id from pps_408_ids where key = 'membership'),
    '   ',
    (current_date + 30)::text
  ),
  '22023',
  'sustain plan monitoring text is required',
  'sustain plan rejects missing monitoring text'
);

select throws_ok(
  format('select public.upsert_problem_solving_sustain_plan(%L::uuid, %L, %L::uuid, %L, %L::date)',
    (select id from pps_408_ids where key = 'case'), 'Standard', (select id from pps_408_ids where key = 'inactive'), 'Weekly audit', (current_date + 30)::text),
  '22023', 'sustain plan owner must be an active organisation member', 'inactive sustain owner is rejected'
);

insert into pps_408_ids (key, id)
select 'hypothesis', public.create_hypothesis(
  (select id from pps_408_ids where key = 'case'),
  'Fixture misalignment hypothesis'
);

insert into pps_408_ids (key, id)
select 'pending_test', public.create_hypothesis_test(
  (select id from pps_408_ids where key = 'hypothesis'),
  'Does measurement confirm misalignment?',
  'Runout exceeds tolerance',
  'Measurement / data',
  null,
  null,
  'pps-408-test-mutation-1'
);

select ok(
  public.delete_hypothesis_test((select id from pps_408_ids where key = 'pending_test')),
  'pending hypothesis test deleted'
);

select is(
  (
    select count(*)
    from public.problem_solving_hypothesis_tests test_row
    where test_row.id = (select id from pps_408_ids where key = 'pending_test')
  )::int,
  0,
  'deleted test row removed'
);

insert into pps_408_ids (key, id)
select 'completed_test', public.create_hypothesis_test(
  (select id from pps_408_ids where key = 'hypothesis'),
  'Second measurement check',
  null,
  'Measurement / data'
);

select ok(
  public.complete_hypothesis_test(
    (select id from pps_408_ids where key = 'completed_test'),
    'Runout within tolerance after adjustment',
    'refutes'
  ),
  'hypothesis test completed for delete guard'
);

select throws_ok(
  format(
    'select public.delete_hypothesis_test(%L::uuid)',
    (select id from pps_408_ids where key = 'completed_test')
  ),
  '55000',
  'only pending hypothesis tests can be deleted',
  'completed test cannot be deleted'
);

insert into pps_408_ids (key, id)
select 'fishbone', public.create_analysis(
  (select id from pps_408_ids where key = 'case'),
  'fishbone',
  'Harbourfield fixture fishbone'
);

select is(
  public.add_analysis_node(
    (select id from pps_408_ids where key = 'fishbone'),
    'Worn locating pin',
    null,
    'Machine',
    1,
    '{}'::jsonb,
    'pps-408-node-mutation-1'
  ),
  public.add_analysis_node(
    (select id from pps_408_ids where key = 'fishbone'),
    'Worn locating pin duplicate',
    null,
    'Machine',
    2,
    '{}'::jsonb,
    'pps-408-node-mutation-1'
  ),
  'add_analysis_node replays same node id for mutation key'
);

-- A second authorised member cannot claim or replay the first member's key.
select set_config('request.jwt.claims', '{"sub":"b2a00000-0000-0000-0000-000000000002","role":"authenticated","session_id":"b2a10000-0000-0000-0000-000000000002","email":"pps-408-member@example.test"}', true);
select public.switch_organisation((select id from pps_408_ids where key = 'organisation'));
select throws_ok(
  format('select public.add_analysis_node(%L::uuid, %L, null, %L, 1, %L::jsonb, %L)',
    (select id from pps_408_ids where key = 'fishbone'), 'Other member', 'Machine', '{}', 'pps-408-node-mutation-1'),
  '23505', 'mutation key reused for a different request', 'cross-member key reuse is rejected'
);
select set_config('request.jwt.claims', '{"sub":"b2a00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2a10000-0000-0000-0000-000000000001","email":"pps-408-owner@example.test"}', true);
select public.switch_organisation((select id from pps_408_ids where key = 'organisation'));

insert into pps_408_ids (key, id)
select 'stale_node', public.add_analysis_node((select id from pps_408_ids where key = 'fishbone'), 'Stale node', null, 'Machine', 1, '{}'::jsonb, 'pps-408-stale-node');
set local role lean_hub_private_owner;
update public.problem_solving_client_mutations set resource_id = gen_random_uuid()
where organisation_id = (select id from pps_408_ids where key = 'organisation') and mutation_key = 'pps-408-stale-node';
set local role authenticated;
select throws_ok(
  format('select public.add_analysis_node(%L::uuid, %L, null, %L, 1, %L::jsonb, %L)',
    (select id from pps_408_ids where key = 'fishbone'), 'Stale node', 'Machine', '{}', 'pps-408-stale-node'),
  '55000', 'mutation already applied; resource was removed', 'stale node mapping is rejected'
);

select is(
  public.create_hypothesis_test(
    (select id from pps_408_ids where key = 'hypothesis'),
    'Idempotent check question',
    'Expected band',
    'Observation',
    null,
    null,
    'pps-408-test-mutation-2'
  ),
  public.create_hypothesis_test(
    (select id from pps_408_ids where key = 'hypothesis'),
    'Idempotent check question replay',
    'Expected band replay',
    'Observation',
    null,
    null,
    'pps-408-test-mutation-2'
  ),
  'create_hypothesis_test replays same test id for mutation key'
);

select throws_ok(
  format(
    'select public.create_hypothesis_test(%L::uuid, %L, %L, %L, null, null, %L)',
    (select id from pps_408_ids where key = 'hypothesis'),
    'Cross-type reuse attempt',
    null,
    'Observation',
    'pps-408-node-mutation-1'
  ),
  '23505',
  'mutation key reused for a different request',
  'mutation key cannot cross resource types'
);

insert into pps_408_ids (key, id)
select 'fishbone_b', public.create_analysis(
  (select id from pps_408_ids where key = 'case'),
  'fishbone',
  'Second fishbone for parent mismatch'
);

select throws_ok(
  format(
    'select public.add_analysis_node(%L::uuid, %L, null, %L, 1, %L::jsonb, %L)',
    (select id from pps_408_ids where key = 'fishbone_b'),
    'Different analysis parent',
    'Machine',
    '{}',
    'pps-408-node-mutation-1'
  ),
  '23505',
  'mutation key reused for a different request',
  'mutation key rejects different parent on replay'
);

insert into pps_408_ids (key, id)
select 'stale_test', public.create_hypothesis_test(
  (select id from pps_408_ids where key = 'hypothesis'),
  'Stale mapping question',
  null,
  'Observation',
  null,
  null,
  'pps-408-stale-mutation'
);

select ok(
  public.delete_hypothesis_test((select id from pps_408_ids where key = 'stale_test')),
  'stale mapping test deleted to clear resource'
);

select ok(
  public.create_hypothesis_test(
    (select id from pps_408_ids where key = 'hypothesis'),
    'Stale mapping recreate',
    null,
    'Observation',
    null,
    null,
    'pps-408-stale-mutation'
  ) is not null,
  'mutation key can create a new resource after prior delete'
);

insert into pps_408_ids (key, id)
select 'provenance_test', public.create_hypothesis_test(
  (select id from pps_408_ids where key = 'hypothesis'),
  'AI-linked pending test',
  null,
  'Observation',
  null,
  null,
  'pps-408-provenance-block'
);

set local role lean_hub_private_owner;

insert into public.ai_source_references (organisation_id, hypothesis_test_id)
values (
  (select id from pps_408_ids where key = 'organisation'),
  (select id from pps_408_ids where key = 'provenance_test')
);

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"b2a00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2a10000-0000-0000-0000-000000000001","email":"pps-408-owner@example.test"}',
  true
);

select throws_ok(
  format(
    'select public.delete_hypothesis_test(%L::uuid)',
    (select id from pps_408_ids where key = 'provenance_test')
  ),
  '55000',
  'hypothesis test has linked evidence or LeanAI source references and cannot be deleted',
  'delete rejects hypothesis test with AI source reference'
);

-- A pending test created by accepting a LeanAI proposal has acceptance
-- provenance only; it must still be deletable, and the provenance is kept but
-- re-pointed to the case.
insert into pps_408_ids (key, id)
select 'ai_accepted_test', public.create_hypothesis_test(
  (select id from pps_408_ids where key = 'hypothesis'),
  'LeanAI-accepted pending test',
  null,
  'Observation',
  null,
  null,
  'pps-408-ai-accepted-delete'
);

reset role;

insert into pps_408_ids (key, id)
values ('ai_session_fixture', gen_random_uuid()),
       ('ai_run_fixture', gen_random_uuid()),
       ('ai_proposal_fixture', gen_random_uuid()),
       ('ai_provenance_fixture', gen_random_uuid());

insert into public.ai_sessions (
  id, organisation_id, created_by_membership_id, mode, context_type,
  problem_solving_case_id
)
values (
  (select id from pps_408_ids where key = 'ai_session_fixture'),
  (select id from pps_408_ids where key = 'organisation'),
  (select id from pps_408_ids where key = 'membership'),
  'facilitate',
  'problem_solving',
  (select id from pps_408_ids where key = 'case')
);

insert into public.ai_runs (
  id, organisation_id, ai_session_id, requested_by_membership_id,
  provider, model, prompt_key, prompt_version, prompt_hash, status
)
values (
  (select id from pps_408_ids where key = 'ai_run_fixture'),
  (select id from pps_408_ids where key = 'organisation'),
  (select id from pps_408_ids where key = 'ai_session_fixture'),
  (select id from pps_408_ids where key = 'membership'),
  'fake', 'fake-model', 'problem_solving_facilitator', 'v1', 'pps-408-hash',
  'completed'
);

insert into public.ai_proposals (
  id, organisation_id, ai_session_id, ai_run_id, proposal_type, payload_json,
  human_explanation, problem_solving_case_id, status
)
values (
  (select id from pps_408_ids where key = 'ai_proposal_fixture'),
  (select id from pps_408_ids where key = 'organisation'),
  (select id from pps_408_ids where key = 'ai_session_fixture'),
  (select id from pps_408_ids where key = 'ai_run_fixture'),
  'hypothesis_test',
  '{}'::jsonb,
  'Test whether recovery criteria are missing.',
  (select id from pps_408_ids where key = 'case'),
  'accepted'
);

insert into public.ai_acceptance_provenance (
  id, organisation_id, ai_proposal_id, accepted_by_membership_id, ai_run_id,
  hypothesis_test_id
)
values (
  (select id from pps_408_ids where key = 'ai_provenance_fixture'),
  (select id from pps_408_ids where key = 'organisation'),
  (select id from pps_408_ids where key = 'ai_proposal_fixture'),
  (select id from pps_408_ids where key = 'membership'),
  (select id from pps_408_ids where key = 'ai_run_fixture'),
  (select id from pps_408_ids where key = 'ai_accepted_test')
);

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"b2a00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2a10000-0000-0000-0000-000000000001","email":"pps-408-owner@example.test"}',
  true
);

select ok(
  public.delete_hypothesis_test((select id from pps_408_ids where key = 'ai_accepted_test')),
  'delete succeeds for pending test with only LeanAI acceptance provenance'
);

reset role;

select is(
  (
    select count(*)::integer
    from public.problem_solving_hypothesis_tests
    where id = (select id from pps_408_ids where key = 'ai_accepted_test')
  ),
  0,
  'LeanAI-accepted pending test row is removed'
);

select is(
  (
    select row(prov.hypothesis_test_id, prov.problem_solving_case_id, prov.ai_proposal_id)
    from public.ai_acceptance_provenance prov
    where prov.id = (select id from pps_408_ids where key = 'ai_provenance_fixture')
  ),
  row(
    null::uuid,
    (select id from pps_408_ids where key = 'case'),
    (select id from pps_408_ids where key = 'ai_proposal_fixture')
  ),
  'acceptance provenance is kept and re-pointed to the case'
);

select is(
  (
    select (audit_row.metadata ->> 'ai_provenance_reassigned_to_case')::integer
    from public.business_audit_events audit_row
    where audit_row.event_action = 'hypothesis_test.deleted'
      and audit_row.metadata ->> 'test_id' = (select id from pps_408_ids where key = 'ai_accepted_test')::text
  ),
  1,
  'delete audit records the re-pointed provenance count'
);

select is(
  (
    select audit_row.metadata -> 'ai_provenance_ids'
    from public.business_audit_events audit_row
    where audit_row.event_action = 'hypothesis_test.deleted'
      and audit_row.metadata ->> 'test_id' = (select id from pps_408_ids where key = 'ai_accepted_test')::text
  ),
  jsonb_build_array((select id from pps_408_ids where key = 'ai_provenance_fixture')),
  'delete audit records the re-pointed provenance ids'
);

select is(
  (
    select audit_row.metadata -> 'ai_proposal_ids'
    from public.business_audit_events audit_row
    where audit_row.event_action = 'hypothesis_test.deleted'
      and audit_row.metadata ->> 'test_id' = (select id from pps_408_ids where key = 'ai_accepted_test')::text
  ),
  jsonb_build_array((select id from pps_408_ids where key = 'ai_proposal_fixture')),
  'delete audit records the accepted proposal ids linked to the deleted test'
);

select is(
  (
    select row(
      event_row.payload -> 'ai_provenance_ids',
      event_row.payload -> 'ai_proposal_ids'
    )
    from private.domain_event_outbox event_row
    where event_row.event_type = 'HypothesisTestDeleted'
      and event_row.payload ->> 'test_id' = (select id from pps_408_ids where key = 'ai_accepted_test')::text
  ),
  row(
    jsonb_build_array((select id from pps_408_ids where key = 'ai_provenance_fixture')),
    jsonb_build_array((select id from pps_408_ids where key = 'ai_proposal_fixture'))
  ),
  'HypothesisTestDeleted event payload carries provenance and proposal ids'
);

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"b2a00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2a10000-0000-0000-0000-000000000001","email":"pps-408-owner@example.test"}',
  true
);

insert into pps_408_ids (key, id)
select 'countermeasure', public.create_countermeasure(
  (select id from pps_408_ids where key = 'case'),
  'Replace locating pin',
  'Corrective change'
);

insert into pps_408_ids (key, id)
select 'cm_action', public.create_problem_solving_action(
  'Implement pin replacement',
  (select id from pps_408_ids where key = 'case'),
  'countermeasure',
  null,
  (select id from pps_408_ids where key = 'countermeasure'),
  null,
  'Install new hardened pin',
  'high',
  null,
  null,
  'No runout over 0.05 mm after changeover'
);

select is(
  (
    select action_row.expected_result
    from public.actions action_row
    where action_row.id = (select id from pps_408_ids where key = 'cm_action')
  ),
  'No runout over 0.05 mm after changeover',
  'create_problem_solving_action persists expected_result on action'
);

select is(
  public.get_problem_solving_detail((select id from pps_408_ids where key = 'case'))
    #>> '{actions,0,expected_result}',
  'No runout over 0.05 mm after changeover',
  'get_problem_solving_detail includes expected_result on actions'
);

select throws_ok(
  $$ select public.delete_hypothesis_test('00000000-0000-0000-0000-000000000099'::uuid) $$,
  '42501',
  'hypothesis test deletion is not authorised',
  'delete hypothesis test rejects unknown id with 42501'
);

insert into pps_408_ids (key, id)
select 'closed_guard_case', public.create_problem_solving_case_draft(
  'PPS 408 closed guard case',
  (select id from pps_408_ids where key = 'unit')
);

select ok(
  public.activate_problem_solving_case(
    (select id from pps_408_ids where key = 'closed_guard_case'),
    (select id from pps_408_ids where key = 'method')
  ),
  'closed-guard case activated'
);

insert into pps_408_ids (key, id)
select 'closed_guard_hypothesis', public.create_hypothesis(
  (select id from pps_408_ids where key = 'closed_guard_case'),
  'Closed-case hypothesis'
);

insert into pps_408_ids (key, id)
select 'closed_guard_test', public.create_hypothesis_test(
  (select id from pps_408_ids where key = 'closed_guard_hypothesis'),
  'Closed-case pending test',
  null,
  'Observation'
);

insert into pps_408_ids (key, id)
select 'closed_guard_fishbone', public.create_analysis(
  (select id from pps_408_ids where key = 'closed_guard_case'),
  'fishbone',
  'Closed-case fishbone'
);

select ok(
  public.cancel_problem_solving_case(
    (select id from pps_408_ids where key = 'closed_guard_case'),
    'Cancelled for RPC guard coverage'
  ),
  'closed-guard case cancelled'
);

select throws_ok(
  format(
    'select public.upsert_problem_solving_sustain_plan(%L::uuid, %L, %L, %L, %L::date)',
    (select id from pps_408_ids where key = 'closed_guard_case'),
    'Standard',
    (select id from pps_408_ids where key = 'membership'),
    'Weekly audit',
    (current_date + 30)::text
  ),
  '55000',
  'case is closed; sustain plan cannot be changed',
  'sustain plan rejects closed case'
);

select throws_ok(
  format(
    'select public.add_analysis_node(%L::uuid, %L)',
    (select id from pps_408_ids where key = 'closed_guard_fishbone'),
    'Closed case node'
  ),
  '55000',
  'case is closed; analysis cannot be changed',
  'add_analysis_node rejects closed case'
);

select throws_ok(
  format(
    'select public.create_hypothesis_test(%L::uuid, %L, null, %L)',
    (select id from pps_408_ids where key = 'closed_guard_hypothesis'),
    'Closed case test',
    'Observation'
  ),
  '55000',
  'case is closed; hypothesis cannot be changed',
  'create_hypothesis_test rejects closed case'
);

select throws_ok(
  format(
    'select public.delete_hypothesis_test(%L::uuid)',
    (select id from pps_408_ids where key = 'closed_guard_test')
  ),
  '55000',
  'case is closed; hypothesis cannot be changed',
  'delete_hypothesis_test rejects closed case'
);

-- anon/authenticated inherit PUBLIC; check PUBLIC ACL directly as well.
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
  where n.nspname = 'private' and p.oid in (
    'private.upsert_problem_solving_sustain_plan(uuid,text,uuid,text,date)'::regprocedure,
    'private.create_problem_solving_action(text,uuid,text,uuid,uuid,uuid,text,text,timestamptz,uuid,text)'::regprocedure,
    'private.delete_hypothesis_test(uuid)'::regprocedure,
    'private.add_analysis_node(uuid,text,uuid,text,integer,jsonb,text)'::regprocedure,
    'private.create_hypothesis_test(uuid,text,text,text,uuid,date,text)'::regprocedure
  ) and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
) and not exists (
  select 1 from unnest(array[
    'private.upsert_problem_solving_sustain_plan(uuid,text,uuid,text,date)',
    'private.create_problem_solving_action(text,uuid,text,uuid,uuid,uuid,text,text,timestamptz,uuid,text)',
    'private.delete_hypothesis_test(uuid)',
    'private.add_analysis_node(uuid,text,uuid,text,integer,jsonb,text)',
    'private.create_hypothesis_test(uuid,text,text,text,uuid,date,text)'
  ]) f(signature) cross join unnest(array['anon','authenticated']) r(role_name)
  where has_function_privilege(r.role_name, f.signature, 'EXECUTE')
), 'PUBLIC, anon and authenticated cannot execute private lifecycle functions');

select ok(
  not has_function_privilege(
    'authenticated',
    'private.upsert_problem_solving_sustain_plan(uuid, text, uuid, text, date)',
    'execute'
  ),
  'authenticated cannot execute private upsert_problem_solving_sustain_plan'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'private.delete_hypothesis_test(uuid)',
    'execute'
  ),
  'authenticated cannot execute private delete_hypothesis_test'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'private.add_analysis_node(uuid, text, uuid, text, integer, jsonb, text)',
    'execute'
  ),
  'authenticated cannot execute private add_analysis_node with mutation key'
);

select ok(
  not has_function_privilege(
    'service_role',
    'public.upsert_problem_solving_sustain_plan(uuid, text, uuid, text, date)',
    'execute'
  ),
  'service_role cannot execute upsert_problem_solving_sustain_plan'
);

select ok(
  not has_function_privilege(
    'service_role',
    'public.delete_hypothesis_test(uuid)',
    'execute'
  ),
  'service_role cannot execute delete_hypothesis_test'
);

select ok(
  not has_function_privilege(
    'anon',
    'private.delete_hypothesis_test(uuid)',
    'execute'
  ),
  'anon cannot execute private delete_hypothesis_test'
);

select set_config(
  'pps_408.case_id',
  (select id::text from pps_408_ids where key = 'case'),
  true
);

select set_config(
  'pps_408.completed_test_id',
  (select id::text from pps_408_ids where key = 'completed_test'),
  true
);

set local role anon;
select throws_ok(
  format(
    'select public.upsert_problem_solving_sustain_plan(%L::uuid, %L)',
    current_setting('pps_408.case_id')::uuid,
    'Anon sustain attempt'
  ),
  '42501',
  null,
  'anon cannot upsert sustain plan'
);

select throws_ok(
  format(
    'select public.delete_hypothesis_test(%L::uuid)',
    current_setting('pps_408.completed_test_id')::uuid
  ),
  '42501',
  null,
  'anon cannot delete hypothesis test'
);

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"b2a00000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b2a10000-0000-0000-0000-000000000001","email":"pps-408-owner@example.test"}',
  true
);

select ok(
  public.switch_organisation((select id from pps_408_ids where key = 'organisation')),
  'authenticated restored after anon checks'
);

set local role lean_hub_private_owner;

select ok(
  exists (
    select 1
    from public.business_audit_events audit_row
    where audit_row.organisation_id = (select id from pps_408_ids where key = 'organisation')
      and audit_row.resource_record_id = (select id from pps_408_ids where key = 'case')
      and audit_row.event_action = 'problem_solving.sustain_plan_updated'
  ),
  'sustain plan upsert recorded in business audit'
);

select ok(
  exists (
    select 1
    from public.business_audit_events audit_row
    where audit_row.organisation_id = (select id from pps_408_ids where key = 'organisation')
      and audit_row.resource_record_id = (select id from pps_408_ids where key = 'case')
      and audit_row.event_action = 'hypothesis_test.deleted'
  ),
  'hypothesis test deletion recorded in business audit'
);

select * from finish();
rollback;