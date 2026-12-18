begin;

select plan(28);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'a1700000-0000-0000-0000-000000000001',
  'ps-hypotheses-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table ps_hypothesis_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on ps_hypothesis_ids to authenticated;

insert into ps_hypothesis_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'a1700000-0000-0000-0000-000000000001',
    'ps-hypotheses-org',
    'Problem Solving Hypotheses Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'a1710000-0000-0000-0000-000000000001',
  'a1700000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"a1700000-0000-0000-0000-000000000001","role":"authenticated","session_id":"a1710000-0000-0000-0000-000000000001","email":"ps-hypotheses-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from ps_hypothesis_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into ps_hypothesis_ids (key, id)
select 'unit_root', public.create_organisation_unit(
  (select id from ps_hypothesis_ids where key = 'organisation'),
  null,
  'hypothesis-site',
  'Hypothesis Site',
  'site'
);

insert into ps_hypothesis_ids (key, id)
select 'rapid_method', method_row.id
from public.problem_solving_methods method_row
where method_row.organisation_id = (select id from ps_hypothesis_ids where key = 'organisation')
  and method_row.builtin_code = 'rapid_rca';

insert into ps_hypothesis_ids (key, id)
select 'case', public.create_problem_solving_case_draft(
  'Hypothesis verification case',
  (select id from ps_hypothesis_ids where key = 'unit_root')
);

select ok(
  public.activate_problem_solving_case(
    (select id from ps_hypothesis_ids where key = 'case'),
    (select id from ps_hypothesis_ids where key = 'rapid_method')
  ),
  'case activates for hypothesis tests'
);

insert into ps_hypothesis_ids (key, id)
select 'proposed_hypothesis', public.create_hypothesis(
  (select id from ps_hypothesis_ids where key = 'case'),
  'Incorrect torque setting causes loosening'
);

select throws_ok(
  format(
    'select public.verify_cause_hypothesis(%L::uuid, %L)',
    (select id from ps_hypothesis_ids where key = 'proposed_hypothesis'),
    'Direct verification without advancing status'
  ),
  'proposed hypotheses cannot be directly verified; advance to testing or supported first',
  '55000'
);

select ok(
  public.update_hypothesis_status(
    (select id from ps_hypothesis_ids where key = 'proposed_hypothesis'), 'testing'
  ),
  'proposed hypothesis moves to testing'
);

select ok(
  public.update_hypothesis_status(
    (select id from ps_hypothesis_ids where key = 'proposed_hypothesis'), 'testing'
  ),
  'testing to testing succeeds'
);

select is(
  (select count(*) from public.problem_solving_hypothesis_status_history
   where hypothesis_id = (select id from ps_hypothesis_ids where key = 'proposed_hypothesis')
     and to_status = 'testing'),
  1::bigint,
  'testing to testing does not append history'
);

insert into ps_hypothesis_ids (key, id)
select 'plan_hypothesis', public.create_hypothesis(
  (select id from ps_hypothesis_ids where key = 'case'),
  'Wrong adjustment causes the belt to slip'
);

select throws_ok(
  format('select public.create_hypothesis_test(%L, %L, %L, %L)',
    (select id from ps_hypothesis_ids where key = 'plan_hypothesis'),
    'Does the belt slip?', '   ', 'Direct observation'),
  '22023', 'expected result is required',
  'plan requires a non-blank expected result'
);

insert into ps_hypothesis_ids (key, id)
select 'plan_test', public.create_hypothesis_test(
  (select id from ps_hypothesis_ids where key = 'plan_hypothesis'),
  'Does the belt slip?', 'The belt slips under load', 'Direct observation',
  target_mutation_key => 'hypothesis-plan-once'
);

select is(
  (select status from public.problem_solving_hypotheses
   where id = (select id from ps_hypothesis_ids where key = 'plan_hypothesis')),
  'testing', 'first test moves the hypothesis to testing in the same RPC'
);
select is(
  (select count(*) from public.problem_solving_hypothesis_status_history
   where hypothesis_id = (select id from ps_hypothesis_ids where key = 'plan_hypothesis')
     and from_status = 'proposed' and to_status = 'testing' and reason = 'Test planned'),
  1::bigint, 'first plan appends one testing transition'
);
select is(
  public.create_hypothesis_test(
    (select id from ps_hypothesis_ids where key = 'plan_hypothesis'),
    'Does the belt slip?', 'The belt slips under load', 'Direct observation',
    target_mutation_key => 'hypothesis-plan-once'
  ),
  (select id from ps_hypothesis_ids where key = 'plan_test'),
  'replay returns the original test ID'
);
select public.complete_hypothesis_test(
  (select id from ps_hypothesis_ids where key = 'plan_test'),
  'Lighting prevented observation', 'inconclusive'
);
select ok(
  public.create_hypothesis_test(
    (select id from ps_hypothesis_ids where key = 'plan_hypothesis'),
    'Does a load trial reproduce the slip?', 'Slip reproduces', 'Reproduce / trial (on-off)'
  ) is not null,
  'a subsequent test can be planned for a testing hypothesis'
);
select is(
  (select count(*) from public.problem_solving_hypothesis_status_history
   where hypothesis_id = (select id from ps_hypothesis_ids where key = 'plan_hypothesis')
     and to_status = 'testing'),
  1::bigint, 'replay and subsequent tests leave history unchanged'
);

insert into ps_hypothesis_ids (key, id)
select 'supported_hypothesis', public.create_hypothesis(
  (select id from ps_hypothesis_ids where key = 'case'),
  'Worn fixture causes misalignment'
);

select ok(
  public.update_hypothesis_status(
    (select id from ps_hypothesis_ids where key = 'supported_hypothesis'),
    'supported',
    'Team consensus from gemba walk'
  ),
  'hypothesis advances to supported'
);

select throws_ok(
  format(
    'select public.verify_cause_hypothesis(%L::uuid, %L)',
    (select id from ps_hypothesis_ids where key = 'supported_hypothesis'),
    'Verification without supporting test or evidence'
  ),
  'verification requires a completed test with supports conclusion or hypothesis evidence with verification rationale',
  '55000'
);

insert into ps_hypothesis_ids (key, id)
select 'test', public.create_hypothesis_test(
  (select id from ps_hypothesis_ids where key = 'supported_hypothesis'),
  'Does fixture wear correlate with defect rate?',
  'Higher wear increases defect rate',
  'visual inspection'
);

select ok(
  public.complete_hypothesis_test(
    (select id from ps_hypothesis_ids where key = 'test'),
    'Fixture wear measured at 80 percent of tolerance',
    'supports'
  ),
  'supporting test completes without auto-verifying hypothesis'
);

select is(
  (
    select status
    from public.problem_solving_hypotheses
    where id = (select id from ps_hypothesis_ids where key = 'supported_hypothesis')
  ),
  'supported',
  'completed test alone does not verify hypothesis'
);

create temporary table supported_hypothesis_before_repeat on commit drop as
select h.updated_at,
  (select count(*) from public.problem_solving_hypothesis_status_history history
   where history.hypothesis_id = h.id) as history_count
from public.problem_solving_hypotheses h
where h.id = (select id from ps_hypothesis_ids where key = 'supported_hypothesis');

select ok(
  public.update_hypothesis_status(
    (select id from ps_hypothesis_ids where key = 'supported_hypothesis'),
    'supported',
    'Second supporting result'
  ),
  'supported to supported succeeds'
);

select is(
  (select count(*) from public.problem_solving_hypothesis_status_history
   where hypothesis_id = (select id from ps_hypothesis_ids where key = 'supported_hypothesis')),
  (select history_count from supported_hypothesis_before_repeat),
  'supported to supported does not append history'
);

select is(
  (select updated_at from public.problem_solving_hypotheses
   where id = (select id from ps_hypothesis_ids where key = 'supported_hypothesis')),
  (select updated_at from supported_hypothesis_before_repeat),
  'supported to supported preserves updated_at'
);

select throws_ok(
  format('select public.update_hypothesis_status(%L::uuid, %L)',
    (select id from ps_hypothesis_ids where key = 'supported_hypothesis'), 'testing'),
  '55000',
  'only proposed hypotheses can move to testing',
  'supported hypothesis cannot move back to testing'
);

select ok(
  public.verify_cause_hypothesis(
    (select id from ps_hypothesis_ids where key = 'supported_hypothesis'),
    'Supporting test confirms fixture wear drives misalignment'
  ),
  'supported hypothesis verifies after supporting test'
);

select throws_ok(
  format('select public.update_hypothesis_status(%L::uuid, %L)',
    (select id from ps_hypothesis_ids where key = 'supported_hypothesis'), 'supported'),
  '55000',
  'only proposed or testing hypotheses can move to supported',
  'verified hypothesis cannot move to supported'
);

insert into ps_hypothesis_ids (key, id)
select 'linked_countermeasure', public.create_countermeasure_for_verified_cause(
  (select id from ps_hypothesis_ids where key = 'case'),
  (select id from ps_hypothesis_ids where key = 'supported_hypothesis'),
  'Replace worn fixture'
);

select ok(
  exists (select 1 from public.problem_solving_countermeasure_cause_links
    where countermeasure_id = (select id from ps_hypothesis_ids where key = 'linked_countermeasure')
      and hypothesis_id = (select id from ps_hypothesis_ids where key = 'supported_hypothesis')),
  'proposed countermeasure links to its verified cause'
);
select throws_ok(
  format('select public.create_countermeasure_for_verified_cause(%L, %L, %L)',
    (select id from ps_hypothesis_ids where key = 'case'),
    (select id from ps_hypothesis_ids where key = 'plan_hypothesis'),
    'Invalid countermeasure'),
  '22023', 'select a verified cause from this case',
  'a countermeasure cannot be created for an unverified cause through the linked flow'
);
select ok(
  not exists (select 1 from public.problem_solving_countermeasures
    where title = 'Invalid countermeasure'),
  'the failed link rolls back countermeasure creation'
);
select is(
  (select count(*) from public.problem_solving_hypothesis_status_history
   where hypothesis_id = (select id from ps_hypothesis_ids where key = 'supported_hypothesis')
     and to_status = 'testing'),
  0::bigint, 'planning a test on a supported hypothesis does not move it to testing'
);

insert into ps_hypothesis_ids (key, id)
select 'rejected_hypothesis', public.create_hypothesis(
  (select id from ps_hypothesis_ids where key = 'case'),
  'Ambient humidity is the root cause'
);

select ok(
  public.reject_cause_hypothesis(
    (select id from ps_hypothesis_ids where key = 'rejected_hypothesis'),
    'Humidity remained stable during failure window'
  ),
  'hypothesis can be rejected'
);

select ok(
  exists (
    select 1
    from public.problem_solving_hypotheses hypothesis_row
    where hypothesis_row.id = (select id from ps_hypothesis_ids where key = 'rejected_hypothesis')
      and hypothesis_row.status = 'rejected'
  ),
  'rejected hypothesis remains visible in case data'
);

select * from finish();
rollback;
