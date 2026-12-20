-- Pre-launch monthly LeanAI cap: admission and settlement on the existing ledger.

create or replace function private.internal_trial_leanai_credit_cap()
returns bigint
language sql
immutable
security definer
set search_path = ''
as $$
  -- One internal trial, one site.
  select 5000::bigint
$$;

alter function private.internal_trial_leanai_credit_cap() owner to lean_hub_private_owner;
revoke all on function private.internal_trial_leanai_credit_cap() from public, anon, authenticated, service_role;

create or replace function private.organisation_ai_credit_allowance_for_period(
  target_organisation_id uuid
)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  sub public.organisation_subscriptions%rowtype;
  sites integer := 1;
  per_site bigint := 0;
begin
  if exists (
    select 1
    from private.trial_requests trial
    where trial.organisation_id = target_organisation_id
      and trial.status = 'provisioned'
      and trial.expires_at > statement_timestamp()
  ) then
    return private.internal_trial_leanai_credit_cap();
  end if;

  if exists (
    select 1 from private.trial_requests trial
    where trial.organisation_id = target_organisation_id
      and trial.status in ('provisioned', 'expired')
  ) then
    return 0;
  end if;

  select subscription.*
  into sub
  from public.organisation_subscriptions subscription
  where subscription.organisation_id = target_organisation_id;

  if sub.id is null or sub.plan_code is null
    or private.billing_state_is_operational(sub.billing_state, sub.grace_expires_at) is not true then
    return 0;
  end if;

  if sub.site_quantity is not null then
    sites := greatest(sub.site_quantity, 1);
  end if;

  if sub.plan_code in ('professional', 'founder', 'enterprise') then
    per_site := 60000;
  elsif sub.plan_code = 'essentials' then
    per_site := 30000;
  end if;

  return per_site * sites;
end;
$$;

alter function private.organisation_ai_credit_allowance_for_period(uuid) owner to lean_hub_private_owner;
revoke all on function private.organisation_ai_credit_allowance_for_period(uuid) from public, anon, authenticated, service_role;

create or replace function private.leanai_credit_policy_enforced(
  target_organisation_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select true
$$;

alter function private.leanai_credit_policy_enforced(uuid) owner to lean_hub_private_owner;
revoke all on function private.leanai_credit_policy_enforced(uuid) from public, anon, authenticated, service_role;

comment on column public.organisation_ai_settings.credit_policy_enforced is
  'Deprecated compatibility field; LeanAI period caps are always enforced.';

alter table public.organisation_ai_settings alter column credit_policy_enforced set default true;

alter table private.leanai_provider_rate_cards
  add column web_search_micro_per_call bigint not null default 0 check (web_search_micro_per_call >= 0),
  add column reserve_web_search_calls_per_attempt integer not null default 0
    check (reserve_web_search_calls_per_attempt >= 0);

-- Planning rates, not contractual provider tariffs. Coach reserves 4 attempts
-- at 128k input, 16k output and two hosted searches; non-coach uses the
-- narrower bounds below. Fake fixture accounting stays unchanged.
insert into private.leanai_provider_rate_cards (
  card_version, provider, model, input_micro_per_million, cached_input_micro_per_million,
  output_micro_per_million, reasoning_micro_per_million,
  provider_currency, fx_reporting_micro_per_provider_micro, rate_source,
  enforceable_for_billing, reserve_max_input_tokens, reserve_max_output_tokens,
  reserve_max_tool_hops, reserve_tool_input_tokens_per_hop,
  web_search_micro_per_call, reserve_web_search_calls_per_attempt
)
select
  'hard-cap-2026-12', 'openai', rate.model, rate.input, rate.cached, rate.output, rate.output,
  'USD', 790000, 'internal-planning-2026-10-26',
  true, 128000, 16000, 3, 128000, 10000, 2
from (values
  ('gpt-6-luna', 100000, 10000, 500000),
  ('gpt-6.1-terra', 1000000, 50000, 5000000),
  ('gpt-6.1-sol', 2000000, 100000, 10000000)
) as rate(model, input, cached, output);

update private.leanai_provider_rate_cards
set web_search_micro_per_call = 10000
where provider = 'fake' and model = 'fake-model';

insert into private.leanai_provider_rate_cards (
  card_version, provider, model, input_micro_per_million, cached_input_micro_per_million,
  output_micro_per_million, reasoning_micro_per_million, provider_currency,
  fx_reporting_micro_per_provider_micro, rate_source, enforceable_for_billing,
  reserve_max_input_tokens, reserve_max_output_tokens, reserve_max_tool_hops,
  reserve_tool_input_tokens_per_hop, reserve_tool_fee_credits_per_hop, web_search_micro_per_call
)
select
  'hard-cap-2026-12', card.provider, routed.model, card.input_micro_per_million,
  card.cached_input_micro_per_million, card.output_micro_per_million,
  card.reasoning_micro_per_million, card.provider_currency,
  card.fx_reporting_micro_per_provider_micro, card.rate_source, true,
  card.reserve_max_input_tokens, card.reserve_max_output_tokens, card.reserve_max_tool_hops,
  card.reserve_tool_input_tokens_per_hop, card.reserve_tool_fee_credits_per_hop, card.web_search_micro_per_call
from private.leanai_provider_rate_cards card
cross join (values ('gpt-6-luna'), ('gpt-6.1-terra'), ('gpt-6.1-sol')) routed(model)
where card.provider = 'fake' and card.model = 'fake-model' and card.enforceable_for_billing;

create or replace function private.leanai_resolve_enforceable_provider_rate_card(
  target_provider text,
  target_model text
)
returns private.leanai_provider_rate_cards
language sql
stable
security definer
set search_path = ''
as $$
  select card_table.*
  from private.leanai_provider_rate_cards card_table
  where card_table.enforceable_for_billing = true
    and (
      (card_table.provider = btrim(target_provider) and card_table.model = btrim(target_model))
      or card_table.provider = 'openai'
    )
    and card_table.input_micro_per_million is not null
    and card_table.output_micro_per_million is not null
    and (
      card_table.provider_currency = card_table.reporting_currency
      or card_table.fx_reporting_micro_per_provider_micro is not null
    )
  order by
    (card_table.provider = btrim(target_provider) and card_table.model = btrim(target_model)) desc nulls last,
    (card_table.input_micro_per_million + card_table.output_micro_per_million)::numeric
      * coalesce(card_table.fx_reporting_micro_per_provider_micro, 1000000) desc,
    card_table.effective_at desc, card_table.model
  limit 1
$$;

alter function private.leanai_resolve_enforceable_provider_rate_card(text, text) owner to lean_hub_private_owner;
revoke all on function private.leanai_resolve_enforceable_provider_rate_card(text, text) from public, anon, authenticated, service_role;

create or replace function private.leanai_build_rate_snapshot(
  target_rate_card private.leanai_provider_rate_cards
)
returns jsonb
language sql
immutable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'card_version', target_rate_card.card_version,
    'provider', target_rate_card.provider,
    'model', target_rate_card.model,
    'reporting_currency', target_rate_card.reporting_currency,
    'provider_currency', target_rate_card.provider_currency,
    'fx_reporting_micro_per_provider_micro', target_rate_card.fx_reporting_micro_per_provider_micro,
    'input_micro_per_million', target_rate_card.input_micro_per_million,
    'output_micro_per_million', target_rate_card.output_micro_per_million,
    'cached_input_micro_per_million', target_rate_card.cached_input_micro_per_million,
    'reasoning_micro_per_million', target_rate_card.reasoning_micro_per_million,
    'output_includes_reasoning', target_rate_card.output_includes_reasoning,
    'reserve_max_input_tokens', target_rate_card.reserve_max_input_tokens,
    'reserve_max_output_tokens', target_rate_card.reserve_max_output_tokens,
    'reserve_max_tool_hops', target_rate_card.reserve_max_tool_hops,
    'reserve_tool_input_tokens_per_hop', target_rate_card.reserve_tool_input_tokens_per_hop,
    'web_search_micro_per_call', target_rate_card.web_search_micro_per_call,
    'reserve_web_search_calls_per_attempt', target_rate_card.reserve_web_search_calls_per_attempt,
    'provisional', target_rate_card.provisional,
    'rate_source', target_rate_card.rate_source,
    'rate_observed_at', target_rate_card.rate_observed_at,
    'micro_gbp_per_credit', private.leanai_micro_gbp_per_credit()
  )
$$;

alter function private.leanai_build_rate_snapshot(private.leanai_provider_rate_cards) owner to lean_hub_private_owner;
revoke all on function private.leanai_build_rate_snapshot(private.leanai_provider_rate_cards) from public, anon, authenticated, service_role;

-- Match the non-coach runtime: four hops, at most one retry per hop.
-- Use an effective card so the reservation snapshot records its true bounds.
create function private.leanai_reservation_rate_card(
  card private.leanai_provider_rate_cards,
  run_context text
)
returns private.leanai_provider_rate_cards
language plpgsql
immutable
security definer
set search_path = ''
as $$
begin
  if card.provider = 'openai' and run_context is distinct from 'coach' then
    card.reserve_max_input_tokens := 64000;
    card.reserve_tool_input_tokens_per_hop := 64000;
    card.reserve_max_output_tokens := 8192;
    card.reserve_max_tool_hops := 7;
    card.reserve_web_search_calls_per_attempt := 0;
  end if;
  return card;
end;
$$;

alter function private.leanai_reservation_rate_card(private.leanai_provider_rate_cards, text)
  owner to lean_hub_private_owner;
revoke all on function private.leanai_reservation_rate_card(private.leanai_provider_rate_cards, text)
  from public, anon, authenticated, service_role;

-- Rate card token bounds apply per provider attempt. Fake model sizing
-- retains the established fixture accounting.
create function private.leanai_reserve_card_for_attempts(
  card private.leanai_provider_rate_cards,
  attempts integer
)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(1, private.leanai_token_usage_to_cost_credits(
    card, card.reserve_max_input_tokens + greatest(0, attempts - 1) * card.reserve_tool_input_tokens_per_hop,
    card.reserve_max_output_tokens * case when card.provider = 'openai' then attempts else 1 end,
    0, 0
  ) + greatest(0, attempts - 1)::bigint * card.reserve_tool_fee_credits_per_hop
    + ceil(attempts::numeric * card.reserve_web_search_calls_per_attempt * card.web_search_micro_per_call
      * coalesce(card.fx_reporting_micro_per_provider_micro, 1000000)
      / (1000000 * private.leanai_micro_gbp_per_credit()))::bigint)
$$;

alter function private.leanai_reserve_card_for_attempts(private.leanai_provider_rate_cards, integer)
  owner to lean_hub_private_owner;
revoke all on function private.leanai_reserve_card_for_attempts(private.leanai_provider_rate_cards, integer)
  from public, anon, authenticated, service_role;

create or replace function private.leanai_ai_run_reserve_upper_bound(
  target_organisation_id uuid,
  target_provider text,
  target_model text,
  target_user_message text
)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  rate_card private.leanai_provider_rate_cards;
  enforced boolean;
begin
  enforced := private.leanai_credit_policy_enforced(target_organisation_id);
  if not enforced then
    return 0;
  end if;

  rate_card := private.leanai_resolve_enforceable_provider_rate_card(
    target_provider,
    target_model
  );

  if rate_card.id is null then
    raise exception 'leanai provider rate card is unknown or not enforceable; cannot reserve cost credits'
      using errcode = '22023';
  end if;

  return private.leanai_reserve_card_for_attempts(rate_card, rate_card.reserve_max_tool_hops + 1);
end;
$$;

alter function private.leanai_ai_run_reserve_upper_bound(uuid, text, text, text) owner to lean_hub_private_owner;
revoke all on function private.leanai_ai_run_reserve_upper_bound(uuid, text, text, text) from public, anon, authenticated, service_role;

create or replace function private.leanai_ai_run_try_reserve(
  target_organisation_id uuid,
  target_ai_run_id uuid,
  target_idempotency_key text,
  target_provider text,
  target_model text,
  target_user_message text
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  reserve_upper bigint;
  run_context text;
  attempt_limit integer;
  rate_card private.leanai_provider_rate_cards;
begin
  rate_card := private.leanai_resolve_enforceable_provider_rate_card(
    target_provider,
    target_model
  );
  if rate_card.id is null then
    raise exception 'leanai provider rate card is unknown or not enforceable; cannot reserve cost credits'
      using errcode = '22023';
  end if;

  select case
    when session.context_type = 'coach'
      and session.intervention_key in ('maturity_framework_builder', 'setup_builder')
    then 'builder'
    else session.context_type
  end into run_context
  from public.ai_runs run
  join public.ai_sessions session on session.id = run.ai_session_id
    and session.organisation_id = run.organisation_id
  where run.id = target_ai_run_id and run.organisation_id = target_organisation_id;

  rate_card := private.leanai_reservation_rate_card(rate_card, run_context);
  attempt_limit := rate_card.reserve_max_tool_hops + 1;
  reserve_upper := private.leanai_reserve_card_for_attempts(rate_card, attempt_limit);
  return private.ai_credit_try_reserve(
    target_ai_run_id,
    btrim(target_idempotency_key),
    reserve_upper,
    case
      when rate_card.id is null then null
      else private.leanai_build_rate_snapshot(rate_card)
        || jsonb_build_object('reserved_attempts', attempt_limit, 'fallback', (rate_card.provider, rate_card.model)
          is distinct from (btrim(target_provider), btrim(target_model)))
    end
  );
end;
$$;

alter function private.leanai_ai_run_try_reserve(uuid, uuid, text, text, text, text) owner to lean_hub_private_owner;
revoke all on function private.leanai_ai_run_try_reserve(uuid, uuid, text, text, text, text) from public, anon, authenticated, service_role;

create or replace function private.ai_credit_try_reserve(
  target_ai_run_id uuid,
  target_idempotency_key text,
  target_estimated_credits bigint default 1,
  target_rate_snapshot jsonb default null
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  period_id uuid;
  period_row public.organisation_ai_credit_periods%rowtype;
  existing uuid;
begin
  if org_id is null then
    return false;
  end if;

  if not private.leanai_credit_policy_enforced(org_id) then
    return true;
  end if;

  period_id := private.ensure_organisation_ai_credit_period(org_id);

  select reservation.id
  into existing
  from public.organisation_ai_credit_reservations reservation
  where reservation.organisation_id = org_id
    and reservation.ai_run_id = target_ai_run_id
    and reservation.idempotency_key = btrim(target_idempotency_key);

  if existing is not null then
    return true;
  end if;

  select period_table.*
  into period_row
  from public.organisation_ai_credit_periods period_table
  where period_table.id = period_id
  for update;

  if period_row.reserved_credits + period_row.consumed_credits + target_estimated_credits
    > least(period_row.allowance_credits, private.organisation_ai_credit_allowance_for_period(org_id)) then
    raise exception 'leanai credit allowance exceeded for this period'
      using errcode = '42501';
  end if;

  update public.organisation_ai_credit_periods period_table
  set reserved_credits = period_table.reserved_credits + target_estimated_credits
  where period_table.id = period_id;

  insert into public.organisation_ai_credit_reservations (
    organisation_id,
    ai_run_id,
    period_id,
    reserved_credits,
    idempotency_key,
    rate_snapshot
  )
  values (
    org_id,
    target_ai_run_id,
    period_id,
    target_estimated_credits,
    btrim(target_idempotency_key),
    target_rate_snapshot
  );

  update public.ai_runs run_table
  set credit_accounting_status = 'reserved'
  where run_table.organisation_id = org_id
    and run_table.id = target_ai_run_id;

  return true;
end;
$$;

alter function private.ai_credit_try_reserve(uuid, text, bigint, jsonb) owner to lean_hub_private_owner;
revoke all on function private.ai_credit_try_reserve(uuid, text, bigint, jsonb) from public, anon, authenticated, service_role;

create or replace function private.reconcile_organisation_ai_credit_period_allowance(
  target_organisation_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  bounds record;
  period_row public.organisation_ai_credit_periods%rowtype;
  target_allowance bigint;
  floor_allowance bigint;
begin
  if target_organisation_id is null then
    return;
  end if;

  select *
  into bounds
  from private.organisation_ai_credit_period_bounds(target_organisation_id);

  target_allowance := private.organisation_ai_credit_allowance_for_period(target_organisation_id);

  select period_table.*
  into period_row
  from public.organisation_ai_credit_periods period_table
  where period_table.organisation_id = target_organisation_id
    and period_table.period_start = bounds.period_start
  for update;

  if not found then
    perform private.ensure_organisation_ai_credit_period(target_organisation_id);
    return;
  end if;

  floor_allowance := period_row.consumed_credits + period_row.reserved_credits;

  update public.organisation_ai_credit_periods period_table
  set allowance_credits = greatest(target_allowance, floor_allowance)
  where period_table.id = period_row.id
    and period_table.allowance_credits is distinct from greatest(target_allowance, floor_allowance);
end;
$$;

alter function private.reconcile_organisation_ai_credit_period_allowance(uuid) owner to lean_hub_private_owner;
revoke all on function private.reconcile_organisation_ai_credit_period_allowance(uuid) from public, anon, authenticated, service_role;

-- Billing status and grace changes also reconcile an existing period.
-- Time-based expiry is checked again on every admission and summary read.
drop trigger if exists reconcile_ai_credit_after_subscription_change
  on public.organisation_subscriptions;
create trigger reconcile_ai_credit_after_subscription_change
after insert or update of plan_code, site_quantity, billing_state, grace_expires_at
on public.organisation_subscriptions
for each row
execute function private.trg_reconcile_ai_credit_on_subscription_change();

create or replace function private.ai_credit_settle(
  target_ai_run_id uuid,
  target_actual_credits bigint
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  reservation_row public.organisation_ai_credit_reservations%rowtype;
  customer_charge bigint;
begin
  if org_id is null then
    return;
  end if;

  if not private.leanai_credit_policy_enforced(org_id) then
    perform private.ai_credit_release_for_organisation(org_id, target_ai_run_id);
    update public.ai_runs run_table
    set credit_accounting_status = 'not_enforced'
    where run_table.organisation_id = org_id
      and run_table.id = target_ai_run_id;
    return;
  end if;

  select reservation_table.*
  into reservation_row
  from public.organisation_ai_credit_reservations reservation_table
  where reservation_table.organisation_id = org_id
    and reservation_table.ai_run_id = target_ai_run_id
  for update;

  if not found or reservation_row.status <> 'reserved' then
    return;
  end if;

  customer_charge := greatest(0, target_actual_credits);

  update public.organisation_ai_credit_periods period_table
  set reserved_credits = period_table.reserved_credits - reservation_row.reserved_credits,
      consumed_credits = period_table.consumed_credits + greatest(0, customer_charge)
  where period_table.id = reservation_row.period_id;

  update public.organisation_ai_credit_reservations reservation_table
  set status = 'settled',
      settled_credits = greatest(0, customer_charge),
      customer_settled_credits = customer_charge,
      overrun_credits = greatest(0, customer_charge - reservation_row.reserved_credits),
      settled_at = statement_timestamp()
  where reservation_table.id = reservation_row.id;

  update public.ai_runs run_table
  set credit_accounting_status = 'settled'
  where run_table.organisation_id = org_id
    and run_table.id = target_ai_run_id;
end;
$$;

alter function private.ai_credit_settle(uuid, bigint) owner to lean_hub_private_owner;
revoke all on function private.ai_credit_settle(uuid, bigint) from public, anon, authenticated, service_role;

create or replace function private.leanai_rate_snapshot_is_valid(target_snapshot jsonb)
returns boolean
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  provider_currency text;
  reporting_currency text;
  fx_micro bigint;
begin
  if target_snapshot is null or jsonb_typeof(target_snapshot) <> 'object' then
    return false;
  end if;

  if not (
    target_snapshot ? 'input_micro_per_million'
    and target_snapshot ? 'output_micro_per_million'
    and target_snapshot ? 'cached_input_micro_per_million'
    and target_snapshot ? 'output_includes_reasoning'
    and target_snapshot ? 'micro_gbp_per_credit'
    and target_snapshot ? 'card_version'
    and target_snapshot ? 'provider'
    and target_snapshot ? 'model'
  ) then
    return false;
  end if;

  if coalesce((target_snapshot->>'input_micro_per_million')::bigint, -1) < 0
    or coalesce((target_snapshot->>'output_micro_per_million')::bigint, -1) < 0
    or coalesce((target_snapshot->>'cached_input_micro_per_million')::bigint, -1) < 0
    or coalesce((target_snapshot->>'reasoning_micro_per_million')::bigint, 0) < 0
    or coalesce((target_snapshot->>'web_search_micro_per_call')::bigint, 0) < 0
    or (target_snapshot->>'output_includes_reasoning')::boolean is null then
    return false;
  end if;

  if (target_snapshot->>'micro_gbp_per_credit')::bigint is null
    or (target_snapshot->>'micro_gbp_per_credit')::bigint <= 0 then
    return false;
  end if;

  provider_currency := coalesce(target_snapshot->>'provider_currency', 'GBP');
  reporting_currency := coalesce(target_snapshot->>'reporting_currency', 'GBP');
  fx_micro := nullif(target_snapshot->>'fx_reporting_micro_per_provider_micro', '')::bigint;

  if reporting_currency <> 'GBP' or provider_currency not in ('GBP', 'USD') then
    return false;
  end if;
  if provider_currency = reporting_currency then
    return coalesce(fx_micro, 1000000) = 1000000;
  end if;

  return fx_micro is not null and fx_micro > 0;
exception when data_exception then
  return false;
end;
$$;

alter function private.leanai_rate_snapshot_is_valid(jsonb) owner to lean_hub_private_owner;
revoke all on function private.leanai_rate_snapshot_is_valid(jsonb) from public, anon, authenticated, service_role;

create or replace function private.ai_credit_settle_from_run_usage(
  target_ai_run_id uuid,
  target_input_tokens integer,
  target_output_tokens integer,
  target_cached_input_tokens integer,
  target_reasoning_tokens integer
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  reservation_row public.organisation_ai_credit_reservations%rowtype;
  actual_credits bigint;
  snapshot jsonb;
  token_micro numeric;
  cached_tokens integer;
  output_billable integer;
  reasoning_tokens integer;
  search_calls numeric;
  search_micro numeric;
  unknown_status text;
  uncertain_provider_usage boolean;
begin
  if org_id is null then return; end if;

  select r.* into reservation_row
  from public.organisation_ai_credit_reservations r
  where r.organisation_id = org_id and r.ai_run_id = target_ai_run_id
  for update;

  if not found then
    update public.ai_runs set credit_accounting_status = 'incomplete'
    where id = target_ai_run_id and organisation_id = org_id;
    return;
  end if;
  if reservation_row.status <> 'reserved' then return; end if;

  snapshot := reservation_row.rate_snapshot;
  if not private.leanai_rate_snapshot_is_valid(snapshot) then
    unknown_status := 'unknown_rate';
  elsif greatest(target_input_tokens, target_output_tokens, target_cached_input_tokens,
      target_reasoning_tokens, 0) = 0 then
    unknown_status := 'incomplete';
  else
    begin
      cached_tokens := least(greatest(0, target_input_tokens), greatest(0, target_cached_input_tokens));
      reasoning_tokens := greatest(0, target_reasoning_tokens);
      output_billable := greatest(0, target_output_tokens - case
        when (snapshot->>'output_includes_reasoning')::boolean then reasoning_tokens else 0 end);
      token_micro := (
        (greatest(0, target_input_tokens) - cached_tokens)::numeric * (snapshot->>'input_micro_per_million')::bigint
        + cached_tokens::numeric * (snapshot->>'cached_input_micro_per_million')::bigint
        + output_billable::numeric * (snapshot->>'output_micro_per_million')::bigint
        + reasoning_tokens::numeric * coalesce((snapshot->>'reasoning_micro_per_million')::bigint, 0)
      ) * coalesce((snapshot->>'fx_reporting_micro_per_provider_micro')::bigint, 1000000) / 1000000000000;
      select coalesce(sum(case
        when t.result_metadata_json->>'invocation_count' ~ '^[0-9]{1,9}$'
          then (t.result_metadata_json->>'invocation_count')::numeric
        else 1 end), 0)
      into search_calls
      from public.ai_tool_calls t
      where t.organisation_id = org_id and t.ai_run_id = target_ai_run_id
        and t.tool_name in ('web_search', 'web_search_2025_08_26');

      -- A legacy reservation has no search rate. If it did search, fail
      -- conservatively rather than pretending the search was free.
      if token_micro is null or (search_calls > 0 and snapshot->>'web_search_micro_per_call' is null) then
        unknown_status := 'unknown_rate';
      else
        search_micro := search_calls * coalesce((snapshot->>'web_search_micro_per_call')::bigint, 0)
          * coalesce((snapshot->>'fx_reporting_micro_per_provider_micro')::bigint, 1000000)
          / 1000000;
        actual_credits := ceil((token_micro + search_micro)
          / (snapshot->>'micro_gbp_per_credit')::bigint)::bigint;
      end if;
    exception when data_exception then
      unknown_status := 'unknown_rate';
    end;
  end if;

  -- A fast 5xx retry may have billed the first request despite not sending
  -- usage. Keep measured usage, but charge at least the reserved ceiling.
  select exists (
    select 1 from public.ai_run_context_manifest m
    left join lateral jsonb_array_elements(case
      when jsonb_typeof(m.manifest_json->'provider_hops') = 'array'
        then m.manifest_json->'provider_hops' else '[]'::jsonb end) as hop(value) on true
    where m.organisation_id = org_id and m.ai_run_id = target_ai_run_id
      and (m.manifest_json->>'provider_usage_uncertain' = 'true' or hop.value->>'retry_attempt' = '1')
  ) into uncertain_provider_usage;
  if uncertain_provider_usage and unknown_status is null then
    unknown_status := 'incomplete';
  end if;

  update public.organisation_ai_credit_reservations
  set rate_card_version = snapshot->>'card_version',
      actual_provider_credits = actual_credits,
      settle_cost_unknown = unknown_status is not null
  where id = reservation_row.id;

  perform private.ai_credit_settle(
    target_ai_run_id, case when unknown_status is not null
      then greatest(actual_credits, reservation_row.reserved_credits) else actual_credits end
  );
  if unknown_status is not null then
    update public.ai_runs set credit_accounting_status = unknown_status
    where id = target_ai_run_id and organisation_id = org_id;
  end if;
end;
$$;

alter function private.ai_credit_settle_from_run_usage(uuid, integer, integer, integer, integer) owner to lean_hub_private_owner;
revoke all on function private.ai_credit_settle_from_run_usage(uuid, integer, integer, integer, integer) from public, anon, authenticated, service_role;

create or replace function private.ai_credit_release_for_organisation(
  target_organisation_id uuid,
  target_ai_run_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  reservation_row public.organisation_ai_credit_reservations%rowtype;
  dispatched boolean;
begin
  if target_organisation_id is null or target_ai_run_id is null then
    return false;
  end if;

  -- Lock run before reservation, like dispatch and completion. A sweeper
  -- must not release capacity while its target is being dispatched.
  select provider_dispatched_at is not null into dispatched
  from public.ai_runs
  where id = target_ai_run_id and organisation_id = target_organisation_id
  for update;
  if not found then return false; end if;

  select reservation_table.*
  into reservation_row
  from public.organisation_ai_credit_reservations reservation_table
  where reservation_table.organisation_id = target_organisation_id
    and reservation_table.ai_run_id = target_ai_run_id
    and reservation_table.status = 'reserved'
  for update;

  if not found then
    return false;
  end if;

  if dispatched then
    update public.organisation_ai_credit_periods p
    set reserved_credits = p.reserved_credits - reservation_row.reserved_credits,
        consumed_credits = p.consumed_credits + reservation_row.reserved_credits
    where p.id = reservation_row.period_id;

    update public.organisation_ai_credit_reservations
    set status = 'settled', settled_credits = reservation_row.reserved_credits,
        customer_settled_credits = reservation_row.reserved_credits,
        settle_cost_unknown = true, settled_at = statement_timestamp()
    where id = reservation_row.id;

    update public.ai_runs set credit_accounting_status = 'incomplete'
    where id = target_ai_run_id and organisation_id = target_organisation_id;
    return true;
  end if;

  update public.organisation_ai_credit_periods period_table
  set reserved_credits = greatest(
    0,
    period_table.reserved_credits - reservation_row.reserved_credits
  )
  where period_table.id = reservation_row.period_id;

  update public.organisation_ai_credit_reservations reservation_table
  set status = 'released',
      settled_at = statement_timestamp()
  where reservation_table.id = reservation_row.id;

  update public.ai_runs run_table
  set credit_accounting_status = 'released'
  where run_table.organisation_id = target_organisation_id
    and run_table.id = target_ai_run_id;

  return true;
end;
$$;

alter function private.ai_credit_release_for_organisation(uuid, uuid) owner to lean_hub_private_owner;
revoke all on function private.ai_credit_release_for_organisation(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.record_ai_run_provider_dispatch(
  target_ai_run_id uuid
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  run_row public.ai_runs%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'ai run dispatch recording is not authorised'
      using errcode = '42501';
  end if;


  perform private.assert_ai_session_module_entitled(
    (select s.context_type from public.ai_runs r
       join public.ai_sessions s on s.id = r.ai_session_id
     where r.organisation_id = org_id and r.id = target_ai_run_id),
    (select s.module_key from public.ai_runs r
       join public.ai_sessions s on s.id = r.ai_session_id
     where r.organisation_id = org_id and r.id = target_ai_run_id)
  );

  select run_table.*
  into run_row
  from public.ai_runs run_table
  where run_table.organisation_id = org_id
    and run_table.id = target_ai_run_id
  for update;

  if not found then
    raise exception 'ai run not found'
      using errcode = 'P0002';
  end if;

  if run_row.requested_by_membership_id <> actor_membership_id then
    raise exception 'ai run dispatch recording is not authorised'
      using errcode = '42501';
  end if;

  if run_row.status <> 'running' or not exists (
    select 1 from public.organisation_ai_credit_reservations reservation
    where reservation.organisation_id = org_id and reservation.ai_run_id = target_ai_run_id
      and reservation.status = 'reserved'
  ) then
    raise exception 'ai run has no active credit reservation'
      using errcode = '55000';
  end if;

  if run_row.provider_dispatched_at is not null then
    return;
  end if;

  update public.ai_runs
  set provider_dispatched_at = statement_timestamp()
  where organisation_id = org_id
    and id = target_ai_run_id
    and status = 'running'
    and provider_dispatched_at is null;
end;
$$;

alter function private.record_ai_run_provider_dispatch(uuid) owner to lean_hub_private_owner;
revoke all on function private.record_ai_run_provider_dispatch(uuid) from public, anon, authenticated, service_role;

create or replace function private.ensure_organisation_ai_credit_period(
  target_organisation_id uuid
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  bounds record;
  period_id uuid;
  allowance bigint;
begin
  select *
  into bounds
  from private.organisation_ai_credit_period_bounds(target_organisation_id);

  select period_table.id
  into period_id
  from public.organisation_ai_credit_periods period_table
  where period_table.organisation_id = target_organisation_id
    and period_table.period_start = bounds.period_start;

  if period_id is not null then
    perform private.reconcile_organisation_ai_credit_period_allowance(target_organisation_id);
    return period_id;
  end if;

  allowance := private.organisation_ai_credit_allowance_for_period(
    target_organisation_id
  );

  insert into public.organisation_ai_credit_periods (
    organisation_id,
    period_start,
    period_end,
    allowance_credits
  )
  values (
    target_organisation_id,
    bounds.period_start,
    bounds.period_end,
    allowance
  )
  on conflict (organisation_id, period_start) do nothing
  returning id into period_id;

  -- Two first requests in an empty period may both miss the first SELECT.
  -- The loser of the unique-key race uses the winner's period and row lock.
  if period_id is null then
    select p.id into period_id
    from public.organisation_ai_credit_periods p
    where p.organisation_id = target_organisation_id and p.period_start = bounds.period_start;
    perform private.reconcile_organisation_ai_credit_period_allowance(target_organisation_id);
  end if;

  return period_id;
end;
$$;

alter function private.ensure_organisation_ai_credit_period(uuid) owner to lean_hub_private_owner;
revoke all on function private.ensure_organisation_ai_credit_period(uuid) from public, anon, authenticated, service_role;

create or replace function public.get_organisation_ai_credit_period_summary()
returns table (
  period_start timestamptz,
  period_end timestamptz,
  allowance_credits bigint,
  reserved_credits bigint,
  consumed_credits bigint,
  remaining_credits bigint,
  enforcement_enabled boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  period_id uuid;
  plan_allowance bigint;
begin
  if org_id is null then
    return;
  end if;

  period_id := private.ensure_organisation_ai_credit_period(org_id);

  plan_allowance := private.organisation_ai_credit_allowance_for_period(org_id);

  return query
  select
    period_table.period_start,
    period_table.period_end,
    least(period_table.allowance_credits, plan_allowance),
    period_table.reserved_credits,
    period_table.consumed_credits,
    greatest(
      0::bigint,
      least(period_table.allowance_credits, plan_allowance)
        - period_table.reserved_credits
        - period_table.consumed_credits
    ),
    private.leanai_credit_policy_enforced(org_id)
  from public.organisation_ai_credit_periods period_table
  where period_table.id = period_id;
end;
$$;

create or replace function private.start_ai_run(
  target_ai_session_id uuid,
  target_user_message text,
  target_idempotency_key text,
  target_provider text,
  target_model text,
  target_prompt_key text,
  target_prompt_version text,
  target_prompt_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  session_row public.ai_sessions%rowtype;
  settings_row public.organisation_ai_settings%rowtype;
  existing_run public.ai_runs%rowtype;
  new_run_id uuid;
  new_message_id uuid;
  monthly_usage bigint;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'ai run start is not authorised'
      using errcode = '42501';
  end if;


  if private.organisation_ai_credit_allowance_for_period(org_id) = 0 then
    raise exception 'leanai credit allowance exceeded for this period'
      using errcode = '42501';
  end if;

  perform private.assert_ai_session_module_entitled(
    (select s.context_type from public.ai_sessions s
     where s.organisation_id = org_id and s.id = target_ai_session_id),
    (select s.module_key from public.ai_sessions s
     where s.organisation_id = org_id and s.id = target_ai_session_id)
  );

  if not private.can_use_ai(org_id) then
    raise exception 'ai is not enabled for this organisation'
      using errcode = '42501';
  end if;

  select session_table.*
  into session_row
  from public.ai_sessions session_table
  where session_table.organisation_id = org_id
    and session_table.id = target_ai_session_id;

  if not found then
    raise exception 'ai session not found'
      using errcode = 'P0002';
  end if;

  if session_row.status <> 'active' then
    raise exception 'ai session is not active'
      using errcode = '55000';
  end if;

  if session_row.created_by_membership_id <> actor_membership_id then
    raise exception 'only the ai session creator may start runs'
      using errcode = '42501';
  end if;

  if session_row.context_type = 'problem_solving' then
    if session_row.problem_solving_case_id is null
      or not private.can_read_problem_solving_case(
        org_id,
        session_row.problem_solving_case_id
      ) then
      raise exception 'problem solving case access required'
        using errcode = '42501';
    end if;
  elsif session_row.context_type <> 'coach' then
    raise exception 'ai session context is not authorised'
      using errcode = '42501';
  end if;

  select settings_table.*
  into settings_row
  from public.organisation_ai_settings settings_table
  where settings_table.organisation_id = org_id;

  monthly_usage := private.organisation_ai_monthly_token_usage(org_id);
  if settings_row.monthly_token_ceiling is not null
    and monthly_usage >= settings_row.monthly_token_ceiling then
    raise exception 'organisation ai monthly token ceiling reached'
      using errcode = '42501';
  end if;

  if (
    select count(*)
    from public.ai_runs recent_run
    where recent_run.organisation_id = org_id
      and recent_run.requested_by_membership_id = actor_membership_id
      and recent_run.started_at >= statement_timestamp() - interval '5 minutes'
  ) >= 30 then
    raise exception 'ai rate limit exceeded'
      using errcode = '42501';
  end if;

  -- Serialize only matching idempotency keys, not unrelated runs.
  perform pg_advisory_xact_lock(hashtextextended(
    org_id::text || ':' || btrim(target_idempotency_key), 0
  ));

  select run_table.*
  into existing_run
  from public.ai_runs run_table
  where run_table.organisation_id = org_id
    and run_table.idempotency_key = btrim(target_idempotency_key);

  if found then
    if (existing_run.ai_session_id, existing_run.requested_by_membership_id,
        existing_run.provider, existing_run.model, existing_run.prompt_key,
        existing_run.prompt_version, existing_run.prompt_hash)
      is distinct from (target_ai_session_id, actor_membership_id,
        btrim(target_provider), btrim(target_model), btrim(target_prompt_key),
        btrim(target_prompt_version), btrim(target_prompt_hash)) then
      raise exception 'ai run idempotency key is already in use'
        using errcode = '42501';
    end if;
    return existing_run.id;
  end if;

  insert into public.ai_messages (
    organisation_id,
    ai_session_id,
    role,
    content
  )
  values (
    org_id,
    target_ai_session_id,
    'user',
    btrim(target_user_message)
  )
  returning id into new_message_id;

  new_run_id := private.register_resource_record(
    org_id,
    'ai_run',
    gen_random_uuid(),
    actor_membership_id
  );

  insert into public.ai_runs (
    id,
    organisation_id,
    ai_session_id,
    requested_by_membership_id,
    provider,
    model,
    prompt_key,
    prompt_version,
    prompt_hash,
    status,
    idempotency_key
  )
  values (
    new_run_id,
    org_id,
    target_ai_session_id,
    actor_membership_id,
    btrim(target_provider),
    btrim(target_model),
    btrim(target_prompt_key),
    btrim(target_prompt_version),
    btrim(target_prompt_hash),
    'running',
    btrim(target_idempotency_key)
  );

  perform private.append_business_audit(
    org_id,
    'ai.run.started',
    new_run_id,
    'succeeded',
    jsonb_build_object(
      'ai_run_id', new_run_id,
      'ai_session_id', target_ai_session_id,
      'user_message_id', new_message_id,
      'context_type', session_row.context_type
    )
  );


  if not coalesce(
    private.leanai_ai_run_try_reserve(
      org_id,
      new_run_id,
      btrim(target_idempotency_key),
      btrim(target_provider),
      btrim(target_model),
      btrim(target_user_message)
    ),
    true
  ) then
    raise exception 'leanai credit allowance exceeded for this period'
      using errcode = '42501';
  end if;

  return new_run_id;
end;
$$;

alter function private.start_ai_run(uuid, text, text, text, text, text, text, text) owner to lean_hub_private_owner;
revoke all on function private.start_ai_run(uuid, text, text, text, text, text, text, text) from public, anon, authenticated, service_role;

do $$
declare
  target_org uuid;
begin
  for target_org in
    select distinct organisation_id
    from public.organisation_ai_credit_periods
    where period_start <= statement_timestamp() and period_end > statement_timestamp()
    order by organisation_id
  loop
    perform private.reconcile_organisation_ai_credit_period_allowance(target_org);
  end loop;
end;
$$;
