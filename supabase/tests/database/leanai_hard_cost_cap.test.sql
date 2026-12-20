begin;

select plan(37);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'b2f10000-0000-4000-8000-000000000001',
  'hard-cost-cap@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table cap_ids (key text primary key, id uuid not null) on commit drop;
grant select, insert on cap_ids to authenticated, lean_hub_private_owner;

insert into cap_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'b2f10000-0000-4000-8000-000000000001',
    'hard-cost-cap-org',
    'Cost Credit Org'
  )
);

select is(private.internal_trial_leanai_credit_cap(), 5000::bigint, 'trial cap is £5');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 0::bigint, 'no subscription has zero allowance');


insert into public.organisation_ai_settings (
  organisation_id, ai_enabled, credit_policy_enforced
)
values (
  (select id from cap_ids where key = 'organisation'),
  true,
  false
)
on conflict (organisation_id) do update set credit_policy_enforced = false, ai_enabled = true;

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'b2f20000-0000-4000-8000-000000000001',
  'b2f10000-0000-4000-8000-000000000001',
  statement_timestamp(),
  statement_timestamp()
);

select private.ensure_organisation_ai_credit_period((select id from cap_ids where key = 'organisation'));
update public.organisation_ai_credit_periods set allowance_credits = 60000
where organisation_id = (select id from cap_ids where key = 'organisation');
select private.reconcile_organisation_ai_credit_period_allowance((select id from cap_ids where key = 'organisation'));
select is((select allowance_credits from public.organisation_ai_credit_periods
  where organisation_id = (select id from cap_ids where key = 'organisation')),
  0::bigint, 'existing unsubscribed period reconciles to zero');

select set_config(
  'request.jwt.claims',
  '{"sub":"b2f10000-0000-4000-8000-000000000001","role":"authenticated","session_id":"b2f20000-0000-4000-8000-000000000001"}',
  true
);
set local role authenticated;
select public.switch_organisation((select id from cap_ids where key = 'organisation'));

insert into cap_ids
select 'coach', public.create_ai_coach_session('onboarding','structure_first',null,'Explain','coach-session-v1');

create function pg_temp.start_cap_run(key text) returns uuid language sql as $$
  select public.start_ai_run(
    (select id from cap_ids where cap_ids.key = 'coach'),
    'Cost-cap prompt ' || key, key, 'fake', 'gpt-6-luna', 'coach', '1', 'cap-hash'
  )
$$;

reset role;
set local role authenticated;
select throws_ok(
  $$select pg_temp.start_cap_run('unsubscribed')$$,
  '42501', 'leanai credit allowance exceeded for this period',
  'unsubscribed organisation cannot start a run'
);
reset role;
select is((select count(*) from public.ai_runs where ai_session_id =
  (select id from cap_ids where key = 'coach')), 0::bigint, 'unsubscribed refusal leaves no run');
select is((select count(*) from public.ai_messages where ai_session_id =
  (select id from cap_ids where key = 'coach')), 0::bigint, 'unsubscribed refusal leaves no message');

select public.apply_organisation_subscription_snapshot(
  (select id from cap_ids where key = 'organisation'),
  'fake', 'cus_hard_cost_cap', 'sub_hard_cost_cap', 'professional', 'monthly', 1,
  'price_fake', 'active', 'active',
  statement_timestamp(), statement_timestamp() + interval '30 days',
  false, timestamptz '2026-11-08 16:00:00+00'
);

-- Use the same context-specific card and attempt count as admission.
with card as (
  select private.leanai_reservation_rate_card(
    private.leanai_resolve_enforceable_provider_rate_card('openai','gpt-6.1-terra'),
    'problem_solving') as rate
)
select is(private.leanai_reserve_card_for_attempts(rate, (rate).reserve_max_tool_hops + 1),
  664::bigint, 'Terra non-coach reserves £0.664 including eight attempts and 8192 output tokens') from card;
with card as (
  select private.leanai_reservation_rate_card(
    private.leanai_resolve_enforceable_provider_rate_card('openai','unknown-model'),
    'problem_solving') as rate
)
select is(private.leanai_reserve_card_for_attempts(rate, (rate).reserve_max_tool_hops + 1),
  1327::bigint, 'Sol fallback reserves £1.327') from card;
with card as (
  select private.leanai_reservation_rate_card(
    private.leanai_resolve_enforceable_provider_rate_card('openai','gpt-6-luna'),
    'coach') as rate
)
select is(private.leanai_reserve_card_for_attempts(rate, (rate).reserve_max_tool_hops + 1),
  130::bigint, 'coach Luna reservation is unchanged') from card;

select results_eq(
  $$select (private.leanai_resolve_enforceable_provider_rate_card(provider, model)).model
    from (values ('openai','gpt-6-luna'), ('openai','gpt-6.1-terra'), ('openai','gpt-6.1-sol'),
          ('fake','gpt-6-luna'), ('fake','gpt-6.1-terra'), ('fake','gpt-6.1-sol'),
          ('openai','not-on-card')) as expected(provider,model)$$,
  $$values ('gpt-6-luna'::text), ('gpt-6.1-terra'), ('gpt-6.1-sol'),
           ('gpt-6-luna'), ('gpt-6.1-terra'), ('gpt-6.1-sol'), ('gpt-6.1-sol')$$,
  'routed model cards resolve exactly, unknown model uses the highest-cost card'
);

select private.ensure_organisation_ai_credit_period((select id from cap_ids where key = 'organisation'));
update public.organisation_ai_credit_periods
set allowance_credits = 120000
where organisation_id = (select id from cap_ids where key = 'organisation');
select private.reconcile_organisation_ai_credit_period_allowance((select id from cap_ids where key = 'organisation'));
select is(
  (select allowance_credits from public.organisation_ai_credit_periods
   where organisation_id = (select id from cap_ids where key = 'organisation')),
  60000::bigint, 'reconciliation immediately applies the new Professional cap'
);

update public.organisation_subscriptions set plan_code = 'essentials', site_quantity = 3
where organisation_id = (select id from cap_ids where key = 'organisation');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 90000::bigint, 'Essentials three sites share £90');
update public.organisation_subscriptions set site_quantity = 1
where organisation_id = (select id from cap_ids where key = 'organisation');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 30000::bigint, 'Essentials one site gets £30');
update public.organisation_subscriptions set plan_code = 'founder', site_quantity = 3
where organisation_id = (select id from cap_ids where key = 'organisation');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 180000::bigint, 'Founder uses £60 per site');
update public.organisation_subscriptions set plan_code = 'enterprise'
where organisation_id = (select id from cap_ids where key = 'organisation');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 180000::bigint, 'Enterprise uses £60 per site');
update public.organisation_subscriptions set plan_code = 'professional', site_quantity = 1
where organisation_id = (select id from cap_ids where key = 'organisation');

update public.organisation_ai_credit_periods set consumed_credits = allowance_credits
where organisation_id = (select id from cap_ids where key = 'organisation');

set local role authenticated;
select throws_ok(
  $$ select pg_temp.start_cap_run('refused') $$,
  '42501', 'leanai credit allowance exceeded for this period',
  'full period refuses start despite the compatibility flag being off'
);
reset role;
select is((select count(*) from public.ai_runs where ai_session_id =
  (select id from cap_ids where key = 'coach')), 0::bigint, 'refusal leaves no run');
select is((select count(*) from public.ai_messages where ai_session_id =
  (select id from cap_ids where key = 'coach')), 0::bigint, 'refusal leaves no message');
update public.organisation_ai_credit_periods set consumed_credits = 0
where organisation_id = (select id from cap_ids where key = 'organisation');

set local role authenticated;
insert into cap_ids select 'dispatch', pg_temp.start_cap_run('dispatched');
select is(pg_temp.start_cap_run('dispatched'),
  (select id from cap_ids where key = 'dispatch'), 'matching retry reuses the existing reservation');
select throws_ok(
  $$select public.start_ai_run(
      (select id from cap_ids where key = 'coach'),
      'Cost-cap prompt dispatched', 'dispatched', 'openai', 'gpt-6.1-terra', 'coach', '1', 'cap-hash'
    )$$, '42501', 'ai run idempotency key is already in use',
  'retry cannot substitute a more expensive provider or model');
select is((select count(*) from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'dispatch')), 1::bigint,
  'matching retry leaves exactly one reservation');

select public.record_ai_run_provider_dispatch((select id from cap_ids where key = 'dispatch'));
select public.fail_ai_run((select id from cap_ids where key = 'dispatch'), 'provider_error', null);

insert into cap_ids select 'no-dispatch', pg_temp.start_cap_run('undispatched');
select public.fail_ai_run((select id from cap_ids where key = 'no-dispatch'), 'provider_error', null);

insert into cap_ids select 'no-usage', pg_temp.start_cap_run('zero-usage');
select public.finish_ai_run(
  (select id from cap_ids where key = 'no-usage'),
  'An answer', jsonb_build_object('message', 'An answer'), 'coach-explain-v1',
  jsonb_build_object('context_type', 'coach', 'logical_model_class', 'economy'),
  'manifest-cap-zero', null, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 0, 0, 0, 0, 0, 40
);
reset role;

select ok((select status = 'settled' and settled_credits = reserved_credits
  from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'dispatch')),
  'failure after dispatch is charged the reservation');
select ok((select status = 'released' and coalesce(settled_credits, 0) = 0
  from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'no-dispatch')),
  'failure before dispatch releases the reservation');
select ok((select status = 'settled' and settled_credits = reserved_credits and settle_cost_unknown
  from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'no-usage')),
  'completed run without usage is charged the reservation');

set local role authenticated;
insert into cap_ids select 'web', pg_temp.start_cap_run('web');
reset role;
insert into public.ai_tool_calls (
  organisation_id, ai_run_id, sequence_number, tool_name,
  arguments_json, arguments_hash, status, result_metadata_json
)
select (select id from cap_ids where key = 'organisation'),
  (select id from cap_ids where key = 'web'),
  sequence_number, tool_name, '{}'::jsonb, 'cap-web-args', 'succeeded', metadata
from (values
  (1, 'web_search', '{"invocation_count":3}'::jsonb),
  (2, 'web_search_2025_08_26', null::jsonb),
  (3, 'search_operational_knowledge', '{"invocation_count":10}'::jsonb)
) as calls(sequence_number, tool_name, metadata);

select private.ai_credit_settle_from_run_usage(
  (select id from cap_ids where key = 'web'), 1000000, 0, 0, 0
);
select is(
  (select actual_provider_credits -
     private.leanai_cost_credits_from_rate_snapshot(rate_snapshot, 1000000, 0, 0, 0)
   from public.organisation_ai_credit_reservations
   where ai_run_id = (select id from cap_ids where key = 'web')),
  40::bigint, 'settlement bills three metadata calls plus one web call with no metadata'
);

select ok((select status = 'settled' and settled_credits = actual_provider_credits
    and overrun_credits = greatest(0, actual_provider_credits - reserved_credits)
  from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'web')),
  'web and token cost is charged in full and any overrun recorded');

-- Sweep a dispatched run left behind by an interrupted worker.
-- The simulated web run was settled directly above; close it before starting again.
set local role authenticated;
select public.fail_ai_run((select id from cap_ids where key = 'web'), 'provider_error', null);
insert into cap_ids select 'stale', pg_temp.start_cap_run('stale');
select public.record_ai_run_provider_dispatch((select id from cap_ids where key = 'stale'));
reset role;
update public.ai_runs set started_at = statement_timestamp() - interval '5 hours'
where id = (select id from cap_ids where key = 'stale');
select private.sweep_stale_leanai_credit_reservations(interval '4 hours');
select ok((select status = 'settled' and settled_credits = reserved_credits
  from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'stale')),
  'stale dispatched run is charged the reservation');

-- Check active and expired trial overrides.
insert into private.trial_requests (
  status, full_name, work_email, work_email_key, email_domain,
  company, role_title, site_count, employee_range, ci_areas, consent,
  consent_label, consent_version, terms_version, privacy_version,
  source_page, user_id, organisation_id, provisioned_at, expires_at
)
values (
  'provisioned', 'Cap Trial', 'cap-trial@example.test', 'cap-trial@example.test', 'example.test',
  'Cap Trial', 'Owner', 1, '1–49', array['LeanAI'], true,
  'Consent', '1', '1', '1', '/trial',
  'b2f10000-0000-4000-8000-000000000001', (select id from cap_ids where key = 'organisation'),
  statement_timestamp() - interval '1 day', statement_timestamp() + interval '29 days'
);
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 5000::bigint, 'unexpired trial overrides plan allowance');
-- Prove the actual start path admits two independent PPS sessions within the
-- smaller trial budget, and that the stored snapshot reflects the effective card.
update public.organisation_ai_credit_periods set consumed_credits = 0
where organisation_id = (select id from cap_ids where key = 'organisation');
set local role authenticated;
insert into cap_ids select 'pps-site', public.create_organisation_unit(
  (select id from cap_ids where key = 'organisation'), null, 'cap-site', 'Cap site', 'site');
insert into cap_ids select 'pps-case-a', public.create_problem_solving_case_draft(
  'Cap case A', (select id from cap_ids where key = 'pps-site'), 'Defect A');
insert into cap_ids select 'pps-case-b', public.create_problem_solving_case_draft(
  'Cap case B', (select id from cap_ids where key = 'pps-site'), 'Defect B');
insert into cap_ids select 'pps-session-a', public.create_ai_session(
  (select id from cap_ids where key = 'pps-case-a'), 'facilitate');
insert into cap_ids select 'pps-session-b', public.create_ai_session(
  (select id from cap_ids where key = 'pps-case-b'), 'facilitate');
insert into cap_ids select 'pps-run-a', public.start_ai_run(
  (select id from cap_ids where key = 'pps-session-a'), 'Investigate A',
  'cap-pps-a', 'openai', 'gpt-6.1-terra', 'problem_solving_facilitator', '1', 'hash-a');
insert into cap_ids select 'pps-run-b', public.start_ai_run(
  (select id from cap_ids where key = 'pps-session-b'), 'Investigate B',
  'cap-pps-b', 'openai', 'unknown-model', 'problem_solving_facilitator', '1', 'hash-b');
select is((select reserved_credits from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'pps-run-a')),
  664::bigint, 'real PPS admission reserves Terra bound');
select is((select reserved_credits from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'pps-run-b')),
  1327::bigint, 'real PPS admission reserves Sol fallback bound');
select ok((select (rate_snapshot->>'reserved_attempts')::int = 8
  and (rate_snapshot->>'reserve_web_search_calls_per_attempt')::int = 0
  and (rate_snapshot->>'reserve_max_input_tokens')::int = 64000
  and (rate_snapshot->>'reserve_max_output_tokens')::int = 8192
  from public.organisation_ai_credit_reservations
  where ai_run_id = (select id from cap_ids where key = 'pps-run-a')),
  'actual PPS snapshot records eight attempts, no search, and bounded tokens');
select public.fail_ai_run((select id from cap_ids where key = 'pps-run-a'), 'provider_error', null);
select public.fail_ai_run((select id from cap_ids where key = 'pps-run-b'), 'provider_error', null);
reset role;

update private.trial_requests set expires_at = statement_timestamp() - interval '1 second'
where organisation_id = (select id from cap_ids where key = 'organisation');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 0::bigint, 'elapsed trial is denied even before expiry worker');
update private.trial_requests set status = 'expired'
where organisation_id = (select id from cap_ids where key = 'organisation');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 0::bigint, 'expired trial has zero allowance');
set local role authenticated;
select throws_ok(
  $$select pg_temp.start_cap_run('expired-trial')$$,
  '42501', 'leanai credit allowance exceeded for this period',
  'expired trial cannot start a run'
);
reset role;
select is((select count(*) from public.ai_runs where idempotency_key = 'expired-trial'),
  0::bigint, 'expired refusal leaves no run');
select is((select count(*) from public.ai_messages where content = 'Cost-cap prompt expired-trial'),
  0::bigint, 'expired refusal leaves no message');

update private.trial_requests set status = 'converted'
where organisation_id = (select id from cap_ids where key = 'organisation');
update public.organisation_subscriptions
set billing_state = 'ended', ended_at = statement_timestamp()
where organisation_id = (select id from cap_ids where key = 'organisation');
select is(private.organisation_ai_credit_allowance_for_period(
  (select id from cap_ids where key = 'organisation')), 0::bigint, 'ended billing has zero allowance');

select * from finish();
rollback;
