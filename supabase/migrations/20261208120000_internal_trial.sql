-- Internal 30-day trial.
-- Applicants are stored here. Sign-up reuses create_founding_organisation, which
-- grants one Professional trial (billing_state trialing, 1 site, no Stripe checkout).
-- When expires_at passes, writes are refused even if the expiry job has not run.
-- The organisation stays active so members can still read. A later paid snapshot
-- (billing_state active / past_due / cancel_at_period_end) marks the trial converted
-- and lifts the lock. Do not apply this migration to hosted Supabase from this change.

create table private.trial_requests (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'requested',
  full_name text not null,
  work_email text not null,
  email_domain text not null,
  trial_domain_key text,
  company text not null,
  role_title text not null,
  site_count integer not null,
  employee_range text not null,
  ci_areas text[] not null,
  consent boolean not null,
  consent_at timestamptz not null default statement_timestamp(),
  consent_label text not null,
  consent_version text not null,
  terms_version text not null,
  privacy_version text not null,
  marketing_opt_in boolean not null default false,
  marketing_opt_in_at timestamptz,
  marketing_label text,
  source_page text not null,
  submitted_at timestamptz not null default statement_timestamp(),
  user_id uuid,
  organisation_id uuid,
  provisioned_at timestamptz,
  expires_at timestamptz,
  converted_at timestamptz,
  rejected_at timestamptz,
  extension_days integer not null default 0,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  constraint trial_requests_status_check
    check (status in ('requested', 'provisioned', 'expired', 'converted', 'rejected')),
  constraint trial_requests_consent_check
    check (consent),
  constraint trial_requests_email_check
    check (
      work_email = lower(btrim(work_email))
      and char_length(work_email) between 6 and 254
      and position('@' in work_email) > 1
    ),
  constraint trial_requests_domain_check
    check (
      email_domain = lower(btrim(email_domain))
      and char_length(email_domain) between 3 and 253
    ),
  constraint trial_requests_text_check
    check (
      char_length(btrim(full_name)) between 1 and 160
      and char_length(btrim(company)) between 1 and 160
      and char_length(btrim(role_title)) between 1 and 160
      and char_length(source_page) between 1 and 200
      and source_page like '/%'
      and char_length(consent_label) between 1 and 500
      and char_length(consent_version) between 1 and 80
      and char_length(terms_version) between 1 and 80
      and char_length(privacy_version) between 1 and 80
    ),
  constraint trial_requests_site_count_check
    check (site_count between 1 and 100000),
  constraint trial_requests_employee_range_check
    check (employee_range in ('1–49', '50–249', '250–999', '1,000+')),
  constraint trial_requests_extension_check
    check (extension_days >= 0 and extension_days <= 3660),
  constraint trial_requests_marketing_check
    check (
      (marketing_opt_in and marketing_opt_in_at is not null)
      or (not marketing_opt_in and marketing_opt_in_at is null)
    ),
  constraint trial_requests_link_check
    check (
      (
        status = 'requested'
        and user_id is null
        and organisation_id is null
        and expires_at is null
        and provisioned_at is null
      )
      or (
        status in ('provisioned', 'expired', 'converted')
        and user_id is not null
        and organisation_id is not null
        and expires_at is not null
        and provisioned_at is not null
      )
      or status = 'rejected'
    )
);

comment on table private.trial_requests is
  'Free-trial applications. Platform admins read them through service-role RPCs. Applicants insert only through submit_trial_request (service role). No anon or authenticated table access.';

create unique index trial_requests_work_email_key
  on private.trial_requests (work_email);

create unique index trial_requests_domain_key
  on private.trial_requests (trial_domain_key)
  where trial_domain_key is not null;

create index trial_requests_organisation_idx
  on private.trial_requests (organisation_id)
  where organisation_id is not null;

create index trial_requests_status_submitted_idx
  on private.trial_requests (status, submitted_at desc);

alter table private.trial_requests enable row level security;
alter table private.trial_requests force row level security;

revoke all on table private.trial_requests
  from public, anon, authenticated, service_role;
grant select, insert, update on private.trial_requests to lean_hub_private_owner;

create policy private_owner_all_trial_requests
on private.trial_requests
for all
to lean_hub_private_owner
using (true)
with check (true);

create table private.trial_request_rate_limits (
  limiter_key text primary key,
  window_started_at timestamptz not null,
  attempt_count integer not null,
  constraint trial_request_rate_limits_count_check
    check (attempt_count >= 0),
  constraint trial_request_rate_limits_key_check
    check (char_length(limiter_key) between 1 and 80)
);

alter table private.trial_request_rate_limits enable row level security;
alter table private.trial_request_rate_limits force row level security;

revoke all on table private.trial_request_rate_limits
  from public, anon, authenticated, service_role;
grant select, insert, update on private.trial_request_rate_limits
  to lean_hub_private_owner;

create policy private_owner_all_trial_request_rate_limits
on private.trial_request_rate_limits
for all
to lean_hub_private_owner
using (true)
with check (true);

create or replace function private.trial_email_domain_is_shared(target_domain text)
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $$
  select lower(btrim(coalesce(target_domain, ''))) = any (
    array[
      'gmail.com', 'googlemail.com',
      'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
      'outlook.co.uk', 'hotmail.co.uk',
      'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com',
      'icloud.com', 'me.com', 'mac.com',
      'aol.com',
      'proton.me', 'protonmail.com', 'pm.me',
      'gmx.com', 'gmx.net', 'gmx.de',
      'mail.com', 'email.com',
      'zoho.com',
      'yandex.com', 'yandex.ru',
      'fastmail.com',
      'hey.com',
      'tutanota.com', 'tuta.com',
      'btinternet.com', 'sky.com'
    ]::text[]
  )
$$;

revoke all on function private.trial_email_domain_is_shared(text)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_email_domain_is_shared(text)
  to lean_hub_private_owner;

create or replace function private.trial_ci_areas_valid(target_areas text[])
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $$
  select target_areas is not null
    and cardinality(target_areas) >= 1
    and target_areas <@ array[
      'Maturity assessments',
      '5S audits',
      'Gemba walks',
      'Suggestions',
      'Actions',
      'Problem solving',
      'LeanAI'
    ]::text[]
$$;

revoke all on function private.trial_ci_areas_valid(text[])
  from public, anon, authenticated, service_role;
grant execute on function private.trial_ci_areas_valid(text[])
  to lean_hub_private_owner;

create or replace function private.internal_trial_leanai_credit_cap()
returns bigint
language sql
immutable
security invoker
set search_path = ''
as $$
  -- Essentials monthly pool, not the Professional 120000. One trial, one site.
  select 30000::bigint
$$;

revoke all on function private.internal_trial_leanai_credit_cap()
  from public, anon, authenticated, service_role;
grant execute on function private.internal_trial_leanai_credit_cap()
  to lean_hub_private_owner;

create or replace function private.internal_trial_writes_blocked(
  target_organisation_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select target_organisation_id is not null
    and exists (
      select 1
      from private.trial_requests trial
      where trial.organisation_id = target_organisation_id
        and trial.status in ('provisioned', 'expired')
        and trial.expires_at <= statement_timestamp()
    )
    and not exists (
      select 1
      from public.organisation_subscriptions subscription
      where subscription.organisation_id = target_organisation_id
        and subscription.billing_state in (
          'active',
          'past_due',
          'cancel_at_period_end'
        )
    )
$$;

create or replace function private.current_organisation_trial_writes_blocked()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.internal_trial_writes_blocked(private.current_organisation_id())
$$;

create or replace function private.internal_trial_limits_sites(
  target_organisation_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.trial_requests trial
    where trial.organisation_id = target_organisation_id
      and trial.status in ('provisioned', 'expired')
  )
$$;

revoke all on function private.internal_trial_writes_blocked(uuid)
  from public, anon, authenticated, service_role;
revoke all on function private.current_organisation_trial_writes_blocked()
  from public, anon, authenticated, service_role;
revoke all on function private.internal_trial_limits_sites(uuid)
  from public, anon, authenticated, service_role;

grant execute on function private.internal_trial_writes_blocked(uuid)
  to lean_hub_private_owner;
grant execute on function private.current_organisation_trial_writes_blocked()
  to lean_hub_private_owner, authenticated;
grant execute on function private.internal_trial_limits_sites(uuid)
  to lean_hub_private_owner;

alter function private.internal_trial_writes_blocked(uuid)
  owner to lean_hub_private_owner;
alter function private.current_organisation_trial_writes_blocked()
  owner to lean_hub_private_owner;
alter function private.internal_trial_limits_sites(uuid)
  owner to lean_hub_private_owner;

create or replace function private.permission_is_trial_read(
  target_permission_key text
)
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $$
  select coalesce(target_permission_key, '') ~ '(\.read$|\.read\.|\.view$|view_history$)'
    or coalesce(target_permission_key, '') = 'billing.manage'
$$;

revoke all on function private.permission_is_trial_read(text)
  from public, anon, authenticated, service_role;
grant execute on function private.permission_is_trial_read(text)
  to lean_hub_private_owner;

create or replace function private.consume_trial_request_rate_limit(
  target_client_ip text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  limiter text := md5(left(coalesce(nullif(btrim(target_client_ip), ''), 'unknown'), 80));
  next_count integer;
begin
  insert into private.trial_request_rate_limits (
    limiter_key,
    window_started_at,
    attempt_count
  )
  values (limiter, statement_timestamp(), 1)
  on conflict (limiter_key) do update
    set attempt_count = case
          when private.trial_request_rate_limits.window_started_at
            < statement_timestamp() - interval '10 minutes'
          then 1
          else private.trial_request_rate_limits.attempt_count + 1
        end,
        window_started_at = case
          when private.trial_request_rate_limits.window_started_at
            < statement_timestamp() - interval '10 minutes'
          then statement_timestamp()
          else private.trial_request_rate_limits.window_started_at
        end
  returning attempt_count into next_count;

  if next_count > 8 then
    raise exception 'trial request rate limit exceeded'
      using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function private.consume_trial_request_rate_limit(text)
  from public, anon, authenticated, service_role;
grant execute on function private.consume_trial_request_rate_limit(text)
  to lean_hub_private_owner;
alter function private.consume_trial_request_rate_limit(text)
  owner to lean_hub_private_owner;

create or replace function private.submit_trial_request(
  full_name text,
  work_email text,
  company text,
  role_title text,
  site_count integer,
  employee_range text,
  ci_areas text[],
  consent boolean,
  marketing_opt_in boolean,
  source_page text,
  client_ip text,
  consent_label text,
  consent_version text,
  terms_version text,
  privacy_version text,
  marketing_label text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  normalised_email text := lower(btrim(coalesce(work_email, '')));
  domain text := lower(btrim(split_part(normalised_email, '@', 2)));
  domain_key text;
  inserted_id uuid;
  at timestamptz := statement_timestamp();
  constraint_name text;
begin
  perform private.consume_trial_request_rate_limit(client_ip);

  if consent is distinct from true
    or normalised_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'
    or char_length(normalised_email) > 254
    or char_length(btrim(coalesce(full_name, ''))) not between 1 and 160
    or char_length(btrim(coalesce(company, ''))) not between 1 and 160
    or char_length(btrim(coalesce(role_title, ''))) not between 1 and 160
    or site_count is null
    or site_count < 1
    or site_count > 100000
    or employee_range not in ('1–49', '50–249', '250–999', '1,000+')
    or not private.trial_ci_areas_valid(ci_areas)
    or coalesce(source_page, '') not like '/%'
    or char_length(source_page) > 200
    or char_length(btrim(coalesce(consent_label, ''))) not between 1 and 500
    or char_length(btrim(coalesce(consent_version, ''))) not between 1 and 80
    or char_length(btrim(coalesce(terms_version, ''))) not between 1 and 80
    or char_length(btrim(coalesce(privacy_version, ''))) not between 1 and 80
    or (
      marketing_opt_in
      and char_length(btrim(coalesce(marketing_label, ''))) not between 1 and 500
    ) then
    raise exception 'trial request is invalid'
      using errcode = '22023';
  end if;

  domain_key := case
    when private.trial_email_domain_is_shared(domain) then null
    else domain
  end;

  begin
    insert into private.trial_requests (
      full_name,
      work_email,
      email_domain,
      trial_domain_key,
      company,
      role_title,
      site_count,
      employee_range,
      ci_areas,
      consent,
      consent_at,
      consent_label,
      consent_version,
      terms_version,
      privacy_version,
      marketing_opt_in,
      marketing_opt_in_at,
      marketing_label,
      source_page,
      submitted_at
    )
    values (
      btrim(full_name),
      normalised_email,
      domain,
      domain_key,
      btrim(company),
      btrim(role_title),
      site_count,
      employee_range,
      ci_areas,
      true,
      at,
      btrim(consent_label),
      btrim(consent_version),
      btrim(terms_version),
      btrim(privacy_version),
      coalesce(marketing_opt_in, false),
      case when marketing_opt_in then at else null end,
      case when marketing_opt_in then btrim(marketing_label) else null end,
      source_page,
      at
    )
    returning id into inserted_id;
  exception
    when unique_violation then
      get stacked diagnostics constraint_name = constraint_name;
      if constraint_name = 'trial_requests_domain_key' then
        raise exception 'a trial is already registered for this email domain'
          using errcode = '23505';
      end if;
      raise exception 'a trial is already registered for this email'
        using errcode = '23505';
  end;

  return inserted_id;
end;
$$;

create or replace function public.submit_trial_request(
  full_name text,
  work_email text,
  company text,
  role_title text,
  site_count integer,
  employee_range text,
  ci_areas text[],
  consent boolean,
  marketing_opt_in boolean,
  source_page text,
  client_ip text,
  consent_label text,
  consent_version text,
  terms_version text,
  privacy_version text,
  marketing_label text
)
returns uuid
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.submit_trial_request(
    full_name,
    work_email,
    company,
    role_title,
    site_count,
    employee_range,
    ci_areas,
    consent,
    marketing_opt_in,
    source_page,
    client_ip,
    consent_label,
    consent_version,
    terms_version,
    privacy_version,
    marketing_label
  )
$$;

revoke all on function private.submit_trial_request(
  text, text, text, text, integer, text, text[], boolean, boolean,
  text, text, text, text, text, text, text
) from public, anon, authenticated, service_role;
revoke all on function public.submit_trial_request(
  text, text, text, text, integer, text, text[], boolean, boolean,
  text, text, text, text, text, text, text
) from public, anon, authenticated, service_role;

grant execute on function private.submit_trial_request(
  text, text, text, text, integer, text, text[], boolean, boolean,
  text, text, text, text, text, text, text
) to service_role;
grant execute on function public.submit_trial_request(
  text, text, text, text, integer, text, text[], boolean, boolean,
  text, text, text, text, text, text, text
) to service_role;

alter function private.submit_trial_request(
  text, text, text, text, integer, text, text[], boolean, boolean,
  text, text, text, text, text, text, text
) owner to lean_hub_private_owner;

create or replace function private.refresh_internal_trial_subscription(
  target_organisation_id uuid,
  target_period_end timestamptz
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  account public.organisation_billing_accounts%rowtype;
  subscription public.organisation_subscriptions%rowtype;
begin
  select *
  into account
  from public.organisation_billing_accounts billing_account
  where billing_account.organisation_id = target_organisation_id;

  select *
  into subscription
  from public.organisation_subscriptions current_subscription
  where current_subscription.organisation_id = target_organisation_id;

  if account.id is null or subscription.id is null then
    raise exception 'internal trial subscription is missing'
      using errcode = 'P0002';
  end if;

  perform private.apply_organisation_subscription_snapshot(
    target_organisation_id,
    account.provider,
    coalesce(account.provider_customer_id, 'internal-trial:' || target_organisation_id::text),
    coalesce(subscription.provider_subscription_id, 'internal-trial:' || target_organisation_id::text),
    'professional',
    'monthly',
    1,
    subscription.provider_price_id,
    'trialing',
    'trialing',
    coalesce(subscription.current_period_start, statement_timestamp()),
    target_period_end,
    false,
    clock_timestamp(),
    null,
    true
  );
end;
$$;

revoke all on function private.refresh_internal_trial_subscription(uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function private.refresh_internal_trial_subscription(uuid, timestamptz)
  to lean_hub_private_owner;
alter function private.refresh_internal_trial_subscription(uuid, timestamptz)
  owner to lean_hub_private_owner;

create or replace function private.grant_founding_internal_trial(
  target_organisation_id uuid,
  actor_user_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor_email text;
  trial_id uuid;
  period_end timestamptz := statement_timestamp() + interval '30 days';
  account public.organisation_billing_accounts%rowtype;
begin
  select lower(btrim(auth_user.email))
  into actor_email
  from auth.users auth_user
  where auth_user.id = actor_user_id;

  if actor_email is null then
    return false;
  end if;

  select trial.id
  into trial_id
  from private.trial_requests trial
  where trial.work_email = actor_email
    and trial.status = 'requested'
  for update;

  if trial_id is null then
    return false;
  end if;

  update private.trial_requests trial
  set status = 'provisioned',
      user_id = actor_user_id,
      organisation_id = target_organisation_id,
      provisioned_at = statement_timestamp(),
      expires_at = period_end,
      updated_at = statement_timestamp()
  where trial.id = trial_id;

  update public.organisation_billing_accounts billing_account
  set intended_site_quantity = 1
  where billing_account.organisation_id = target_organisation_id;

  select *
  into account
  from public.organisation_billing_accounts billing_account
  where billing_account.organisation_id = target_organisation_id;

  perform private.apply_organisation_subscription_snapshot(
    target_organisation_id,
    account.provider,
    'internal-trial:' || target_organisation_id::text,
    'internal-trial:' || target_organisation_id::text,
    'professional',
    'monthly',
    1,
    null,
    'trialing',
    'trialing',
    statement_timestamp(),
    period_end,
    false,
    statement_timestamp(),
    null,
    true
  );

  insert into public.organisation_ai_settings (
    organisation_id,
    ai_enabled,
    credit_policy_enforced
  )
  values (target_organisation_id, true, true)
  on conflict (organisation_id) do update
    set ai_enabled = true,
        credit_policy_enforced = true,
        updated_at = statement_timestamp();

  return true;
end;
$$;

revoke all on function private.grant_founding_internal_trial(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.grant_founding_internal_trial(uuid, uuid)
  to lean_hub_private_owner;
alter function private.grant_founding_internal_trial(uuid, uuid)
  owner to postgres;

create or replace function private.create_founding_organisation(
  organisation_name text,
  organisation_country_code text,
  organisation_locale text,
  organisation_time_zone text,
  organisation_reporting_currency text,
  first_site_name text,
  site_quantity integer,
  billing_provider text default 'fake',
  multi_site_intent text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor_user_id uuid := private.auth_uid();
  new_organisation_id uuid;
  organisation_code text;
  site_code text;
  site_unit_id uuid;
  owner_membership_id uuid;
  founder_job_function_id uuid;
  country text := upper(btrim(organisation_country_code));
  quantity integer := site_quantity;
  intent text := nullif(lower(btrim(multi_site_intent)), '');
  trial_granted boolean := false;
begin
  if actor_user_id is null then
    raise exception 'organisation founding is not authorised'
      using errcode = '42501';
  end if;

  update private.identity_controls
  set can_found_organisation = false
  where user_id = actor_user_id
    and can_found_organisation
    and status = 'active'
    and enrolment_status = 'complete';

  if not found then
    raise exception 'organisation founding is not authorised'
      using errcode = '42501';
  end if;

  if quantity is null or quantity < 1 or quantity > 500 then
    raise exception 'site quantity is invalid'
      using errcode = '23514';
  end if;

  if country is null or country !~ '^[A-Z]{2}$' then
    raise exception 'country code is invalid'
      using errcode = '23514';
  end if;

  if billing_provider not in ('stripe', 'fake') then
    raise exception 'billing provider is invalid'
      using errcode = '22023';
  end if;

  if intent is not null and intent not in ('yes', 'no', 'not_sure') then
    raise exception 'multi-site intent is invalid'
      using errcode = '23514';
  end if;

  organisation_code := private.allocate_unique_organisation_code(organisation_name);
  site_code := private.allocate_unique_organisation_code(first_site_name);

  new_organisation_id := private.provision_organisation(
    actor_user_id,
    organisation_code,
    btrim(organisation_name),
    coalesce(nullif(btrim(organisation_locale), ''), 'en-GB'),
    coalesce(nullif(btrim(organisation_time_zone), ''), 'Europe/London'),
    coalesce(nullif(btrim(organisation_reporting_currency), ''), 'GBP')
  );

  update public.organisations
  set country_code = country,
      onboarding_required = true,
      multi_site_intent = intent
  where id = new_organisation_id;

  if not private.switch_organisation(new_organisation_id) then
    raise exception 'organisation founding session could not be selected'
      using errcode = '42501';
  end if;

  site_unit_id := private.create_organisation_unit(
    new_organisation_id,
    null,
    site_code,
    btrim(first_site_name),
    'site'
  );

  select membership_registry.id
  into owner_membership_id
  from public.organisation_memberships membership_registry
  where membership_registry.organisation_id = new_organisation_id
    and membership_registry.user_id = actor_user_id
    and membership_registry.status = 'active'
  limit 1;

  if owner_membership_id is null or site_unit_id is null then
    raise exception 'founding owner primary assignment could not be resolved'
      using errcode = '22023';
  end if;

  founder_job_function_id := private.create_job_function(
    'Organisation lead',
    'organisation-lead',
    'Default job function for the founding owner.'
  );

  perform private.assign_membership_job_function(
    owner_membership_id,
    founder_job_function_id,
    true,
    site_unit_id,
    statement_timestamp(),
    null,
    'Founding owner primary site assignment'
  );

  update public.organisations
  set status = 'provisioning',
      status_reason = null,
      status_changed_at = statement_timestamp(),
      version = version + 1,
      onboarding_required = true,
      country_code = country,
      multi_site_intent = intent
  where id = new_organisation_id;

  perform private.ensure_organisation_billing_account(
    new_organisation_id,
    billing_provider,
    null
  );

  update public.organisation_billing_accounts
  set intended_site_quantity = quantity
  where organisation_id = new_organisation_id;

  trial_granted := private.grant_founding_internal_trial(
    new_organisation_id,
    actor_user_id
  );

  perform private.append_security_audit(
    new_organisation_id,
    'organisation.founded',
    'organisation',
    new_organisation_id,
    'succeeded',
    jsonb_build_object(
      'site_quantity', case when trial_granted then 1 else quantity end,
      'multi_site_intent', intent,
      'founder_primary_unit_id', site_unit_id,
      'internal_trial', trial_granted
    )
  );

  return new_organisation_id;
end;
$$;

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
  per_site bigint := 30000;
begin
  if exists (
    select 1
    from private.trial_requests trial
    where trial.organisation_id = target_organisation_id
      and trial.status in ('provisioned', 'expired')
  ) then
    return private.internal_trial_leanai_credit_cap();
  end if;

  select subscription.*
  into sub
  from public.organisation_subscriptions subscription
  where subscription.organisation_id = target_organisation_id;

  if sub.id is not null and sub.site_quantity is not null then
    sites := greatest(sub.site_quantity, 1);
  end if;

  if sub.plan_code is null
    or sub.plan_code in ('professional', 'founder', 'enterprise') then
    per_site := 120000;
  elsif sub.plan_code = 'essentials' then
    per_site := 30000;
  end if;

  return per_site * sites;
end;
$$;

create or replace function private.enforce_internal_trial_site_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.internal_trial_limits_sites(new.organisation_id) then
    return new;
  end if;

  if new.billing_state in ('active', 'past_due', 'cancel_at_period_end') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.site_quantity > 1 then
      new.site_quantity := 1;
    end if;
    if new.highest_requested_site_quantity > 1 then
      new.highest_requested_site_quantity := 1;
    end if;
    return new;
  end if;

  if new.site_quantity > 1
    or new.highest_requested_site_quantity > old.highest_requested_site_quantity then
    raise exception 'trial organisations are limited to one site'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_internal_trial_site_cap
  on public.organisation_subscriptions;

create trigger enforce_internal_trial_site_cap
before insert or update on public.organisation_subscriptions
for each row
execute function private.enforce_internal_trial_site_cap();

revoke all on function private.enforce_internal_trial_site_cap()
  from public, anon, authenticated, service_role;
alter function private.enforce_internal_trial_site_cap()
  owner to lean_hub_private_owner;

create or replace function private.convert_internal_trial_on_paid_subscription()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.billing_state in ('active', 'past_due', 'cancel_at_period_end')
    and (
      tg_op = 'INSERT'
      or old.billing_state is distinct from new.billing_state
    ) then
    update private.trial_requests trial
    set status = 'converted',
        converted_at = coalesce(trial.converted_at, statement_timestamp()),
        updated_at = statement_timestamp()
    where trial.organisation_id = new.organisation_id
      and trial.status in ('provisioned', 'expired');

    perform private.reconcile_organisation_ai_credit_period_allowance(
      new.organisation_id
    );
  end if;

  return new;
end;
$$;

drop trigger if exists convert_internal_trial_on_paid_subscription
  on public.organisation_subscriptions;

create trigger convert_internal_trial_on_paid_subscription
after insert or update of billing_state
on public.organisation_subscriptions
for each row
execute function private.convert_internal_trial_on_paid_subscription();

revoke all on function private.convert_internal_trial_on_paid_subscription()
  from public, anon, authenticated, service_role;
alter function private.convert_internal_trial_on_paid_subscription()
  owner to lean_hub_private_owner;

create or replace function private.reject_expired_internal_trial_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  org_id uuid;
  payload jsonb;
begin
  if private.auth_uid() is null then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    payload := to_jsonb(old);
  else
    payload := to_jsonb(new);
  end if;

  if tg_table_name = 'organisations' then
    org_id := nullif(payload ->> 'id', '')::uuid;
  else
    org_id := nullif(payload ->> 'organisation_id', '')::uuid;
  end if;

  if org_id is not null and private.internal_trial_writes_blocked(org_id) then
    raise exception 'trial has expired; the organisation is read-only until a subscription is paid'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.reject_expired_internal_trial_write()
  from public, anon, authenticated, service_role;
alter function private.reject_expired_internal_trial_write()
  owner to lean_hub_private_owner;

do $guard$
declare
  target record;
begin
  for target in
    select cls.relname as table_name
    from pg_class cls
    join pg_namespace nsp on nsp.oid = cls.relnamespace
    where nsp.nspname = 'public'
      and cls.relkind = 'r'
      and cls.relrowsecurity
      and (
        cls.relname = 'organisations'
        or exists (
          select 1
          from pg_attribute attr
          where attr.attrelid = cls.oid
            and attr.attname = 'organisation_id'
            and attr.atttypid = 'uuid'::regtype
            and not attr.attisdropped
        )
      )
      and cls.relname not in (
        'security_audit_events',
        'billing_webhook_events',
        'organisation_subscriptions',
        'organisation_billing_accounts'
      )
      and cls.relname not like 'notification%'
      and cls.relname not like 'in\_app%' escape '\'
  loop
    execute format(
      'drop trigger if exists trial_read_only_guard on public.%I',
      target.table_name
    );
    execute format(
      'create trigger trial_read_only_guard before insert or update or delete on public.%I for each row execute function private.reject_expired_internal_trial_write()',
      target.table_name
    );

    execute format(
      'drop policy if exists trial_read_only_block_insert on public.%I',
      target.table_name
    );
    execute format(
      'create policy trial_read_only_block_insert on public.%I as restrictive for insert to authenticated with check (not private.current_organisation_trial_writes_blocked())',
      target.table_name
    );
    execute format(
      'drop policy if exists trial_read_only_block_update on public.%I',
      target.table_name
    );
    execute format(
      'create policy trial_read_only_block_update on public.%I as restrictive for update to authenticated using (not private.current_organisation_trial_writes_blocked()) with check (not private.current_organisation_trial_writes_blocked())',
      target.table_name
    );
    execute format(
      'drop policy if exists trial_read_only_block_delete on public.%I',
      target.table_name
    );
    execute format(
      'create policy trial_read_only_block_delete on public.%I as restrictive for delete to authenticated using (not private.current_organisation_trial_writes_blocked())',
      target.table_name
    );
  end loop;
end
$guard$;

create or replace function private.has_scoped_permission(
  target_organisation_id uuid,
  target_permission_key text,
  target_membership_id uuid default null,
  target_unit_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    coalesce(
      exists (
        select 1
        from public.access_grants grant_row
        join public.role_versions role_version
          on role_version.organisation_id = grant_row.organisation_id
         and role_version.id = grant_row.role_version_id
         and role_version.status = 'published'
        join public.roles role_row
          on role_row.organisation_id = role_version.organisation_id
         and role_row.id = role_version.role_id
         and role_row.status = 'active'
        join public.role_permissions role_permission
          on role_permission.organisation_id = role_version.organisation_id
         and role_permission.role_version_id = role_version.id
         and role_permission.permission_key = target_permission_key
        where grant_row.organisation_id = target_organisation_id
          and grant_row.grantee_membership_id =
            private.current_membership_id(target_organisation_id)
          and grant_row.status = 'active'
          and (
            grant_row.expires_at is null
            or grant_row.expires_at > statement_timestamp()
          )
          and (
            grant_row.scope_type = 'organisation'
            or (
              grant_row.scope_type = 'self'
              and target_membership_id is not null
              and target_membership_id =
                private.current_membership_id(target_organisation_id)
            )
            or (
              grant_row.scope_type = 'unit_subtree'
              and target_unit_id is not null
              and exists (
                select 1
                from public.organisation_unit_closure closure
                where closure.organisation_id = grant_row.organisation_id
                  and closure.ancestor_unit_id = grant_row.scope_unit_id
                  and closure.descendant_unit_id = target_unit_id
              )
              and private.units_share_site_boundary(
                grant_row.organisation_id,
                grant_row.scope_unit_id,
                target_unit_id
              )
            )
          )
      ),
      false
    )
    or private.membership_has_baseline_participation(
      private.current_membership_id(target_organisation_id),
      target_organisation_id,
      target_permission_key,
      target_membership_id,
      target_unit_id
    )
  )
  and (
    private.permission_is_trial_read(target_permission_key)
    or not private.internal_trial_writes_blocked(target_organisation_id)
  )
$$;

create or replace function private.can_use_ai(target_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organisation_memberships membership_row
    join public.organisation_ai_settings settings_row
      on settings_row.organisation_id = membership_row.organisation_id
    where membership_row.organisation_id = target_organisation_id
      and membership_row.id = private.current_membership_id(target_organisation_id)
      and membership_row.status = 'active'
      and settings_row.ai_enabled = true
      and not private.internal_trial_writes_blocked(target_organisation_id)
      and (
        private.has_scoped_permission(target_organisation_id, 'ai.use', null, null)
        or private.has_scoped_permission(
          target_organisation_id,
          'ai.use',
          null,
          private.membership_primary_organisational_unit_id(
            target_organisation_id,
            membership_row.id
          )
        )
      )
  )
$$;

create or replace function private.trial_days_left(target_expires_at timestamptz)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when target_expires_at is null then null
    when target_expires_at <= statement_timestamp() then 0
    else ceil(
      extract(epoch from (target_expires_at - statement_timestamp())) / 86400
    )::integer
  end
$$;

revoke all on function private.trial_days_left(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_days_left(timestamptz)
  to lean_hub_private_owner;

create or replace function private.trial_setup_checklist(target_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  organisation_ready boolean;
  areas_ready boolean;
  people_ready boolean;
  quick_win_ready boolean;
  steps jsonb;
begin
  select
    organisation.country_code is not null
    and char_length(btrim(organisation.name)) > 0
    and private.count_active_billable_sites(organisation.id) >= 1
  into organisation_ready
  from public.organisations organisation
  where organisation.id = target_organisation_id;

  select exists (
    select 1
    from public.organisation_units unit
    where unit.organisation_id = target_organisation_id
      and unit.status = 'active'
      and unit.parent_unit_id is not null
  )
  into areas_ready;

  select
    (
      select count(*)
      from public.organisation_memberships membership
      where membership.organisation_id = target_organisation_id
        and membership.status = 'active'
    ) > 1
    or exists (
      select 1
      from public.organisation_invitations invitation
      where invitation.organisation_id = target_organisation_id
    )
    or exists (
      select 1
      from public.people_invitation_import_jobs import_job
      where import_job.organisation_id = target_organisation_id
    )
    or exists (
      select 1
      from public.workforce_import_jobs import_job
      where import_job.organisation_id = target_organisation_id
    )
  into people_ready;

  select
    exists (
      select 1 from public.five_s_standards standard
      where standard.organisation_id = target_organisation_id
    )
    or exists (
      select 1 from public.five_s_audits audit
      where audit.organisation_id = target_organisation_id
    )
    or exists (
      select 1 from public.gemba_walks walk
      where walk.organisation_id = target_organisation_id
    )
    or exists (
      select 1 from public.actions action_row
      where action_row.organisation_id = target_organisation_id
    )
    or exists (
      select 1 from public.problem_solving_cases problem_case
      where problem_case.organisation_id = target_organisation_id
    )
    or exists (
      select 1 from public.maturity_assessments assessment
      where assessment.organisation_id = target_organisation_id
    )
  into quick_win_ready;

  steps := jsonb_build_array(
    jsonb_build_object(
      'key', 'organisation_site',
      'label', 'Organisation and site details',
      'route', '/onboarding/setup?step=organisation',
      'done', coalesce(organisation_ready, false)
    ),
    jsonb_build_object(
      'key', 'areas',
      'label', 'Areas and structure',
      'route', '/onboarding/setup?step=structure',
      'done', coalesce(areas_ready, false)
    ),
    jsonb_build_object(
      'key', 'people',
      'label', 'Invite the team or bulk-upload people',
      'route', '/onboarding/setup?step=people',
      'done', coalesce(people_ready, false)
    ),
    jsonb_build_object(
      'key', 'quick_win',
      'label', 'First quick win: a 5S standard or audit, a Gemba walk, an action, a problem-solving case, or a maturity self-assessment',
      'route', '/platform/5s',
      'done', coalesce(quick_win_ready, false)
    )
  );

  return steps;
end;
$$;

revoke all on function private.trial_setup_checklist(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_setup_checklist(uuid)
  to lean_hub_private_owner;
alter function private.trial_setup_checklist(uuid)
  owner to lean_hub_private_owner;

create or replace function private.get_current_organisation_trial()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  trial private.trial_requests%rowtype;
  steps jsonb;
  next_step jsonb;
begin
  if org_id is null
    or private.current_lifecycle_membership_id(org_id) is null then
    return jsonb_build_object('active', false);
  end if;

  select *
  into trial
  from private.trial_requests trial_row
  where trial_row.organisation_id = org_id
    and trial_row.status in ('provisioned', 'expired', 'converted')
  order by trial_row.provisioned_at desc
  limit 1;

  if trial.id is null or trial.status = 'converted' then
    return jsonb_build_object('active', false);
  end if;

  steps := private.trial_setup_checklist(org_id);
  select step
  into next_step
  from jsonb_array_elements(steps) step
  where coalesce((step ->> 'done')::boolean, false) = false
  limit 1;

  return jsonb_build_object(
    'active', true,
    'status', trial.status,
    'readOnly', private.internal_trial_writes_blocked(org_id),
    'expiresAt', trial.expires_at,
    'daysLeft', private.trial_days_left(trial.expires_at),
    'planCode', 'professional',
    'siteLimit', 1,
    'leanAiCreditCap', private.internal_trial_leanai_credit_cap(),
    'setup', steps,
    'nextStep', next_step
  );
end;
$$;

create or replace function public.get_current_organisation_trial()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.get_current_organisation_trial()
$$;

revoke all on function private.get_current_organisation_trial()
  from public, anon, authenticated, service_role;
revoke all on function public.get_current_organisation_trial()
  from public, anon, authenticated, service_role;
grant execute on function private.get_current_organisation_trial()
  to authenticated;
grant execute on function public.get_current_organisation_trial()
  to authenticated;
alter function private.get_current_organisation_trial()
  owner to postgres;

create or replace function private.current_founder_trial_pending()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users auth_user
    join private.trial_requests trial
      on trial.work_email = lower(btrim(auth_user.email))
     and trial.status = 'requested'
    where auth_user.id = private.auth_uid()
  )
$$;

create or replace function public.current_founder_trial_pending()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.current_founder_trial_pending()
$$;

revoke all on function private.current_founder_trial_pending()
  from public, anon, authenticated, service_role;
revoke all on function public.current_founder_trial_pending()
  from public, anon, authenticated, service_role;
grant execute on function private.current_founder_trial_pending()
  to authenticated;
grant execute on function public.current_founder_trial_pending()
  to authenticated;
alter function private.current_founder_trial_pending()
  owner to postgres;

create or replace function private.sweep_expired_internal_trials()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  updated_count integer;
begin
  update private.trial_requests trial
  set status = 'expired',
      updated_at = statement_timestamp()
  where trial.status = 'provisioned'
    and trial.expires_at <= statement_timestamp();

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$$;

create or replace function private.invoke_internal_trial_expiry_sweeper()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  return private.sweep_expired_internal_trials();
end;
$$;

revoke all on function private.sweep_expired_internal_trials()
  from public, anon, authenticated, service_role;
revoke all on function private.invoke_internal_trial_expiry_sweeper()
  from public, anon, authenticated, service_role;
grant execute on function private.sweep_expired_internal_trials()
  to lean_hub_private_owner, postgres;
grant execute on function private.invoke_internal_trial_expiry_sweeper()
  to postgres, lean_hub_private_owner;
alter function private.sweep_expired_internal_trials()
  owner to lean_hub_private_owner;
alter function private.invoke_internal_trial_expiry_sweeper()
  owner to postgres;

select cron.unschedule(jobid)
from cron.job
where jobname = 'leh_internal_trial_expiry_every_fifteen_minutes';

select cron.schedule(
  'leh_internal_trial_expiry_every_fifteen_minutes',
  '*/15 * * * *',
  $$select private.invoke_internal_trial_expiry_sweeper();$$
);

alter table private.platform_admin_access_events
  drop constraint platform_admin_access_events_action_check;

alter table private.platform_admin_access_events
  add constraint platform_admin_access_events_action_check
  check (
    action in (
      'console.read',
      'directory.read',
      'organisation.read',
      'notifications.read',
      'login.attempt',
      'leanai_cost.read',
      'trials.read',
      'trials.extend',
      'trials.expire',
      'trials.convert'
    )
  );

create or replace function private.record_platform_admin_access(
  actor_user_id uuid,
  event_outcome text,
  event_action text,
  request_path text,
  resource_id uuid,
  event_detail jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  stored_detail jsonb := coalesce(event_detail, '{}'::jsonb);
begin
  if event_outcome not in ('allowed', 'denied', 'mfa_required', 'rate_limited')
    or event_action not in (
      'console.read',
      'directory.read',
      'organisation.read',
      'notifications.read',
      'login.attempt',
      'leanai_cost.read',
      'trials.read',
      'trials.extend',
      'trials.expire',
      'trials.convert'
    )
    or jsonb_typeof(stored_detail) is distinct from 'object'
    or char_length(stored_detail::text) > 1000 then
    raise exception 'platform admin audit event is invalid'
      using errcode = '22023';
  end if;

  insert into private.platform_admin_access_events (
    actor_user_id,
    outcome,
    action,
    request_path,
    resource_id,
    detail
  )
  values (
    actor_user_id,
    event_outcome,
    event_action,
    request_path,
    resource_id,
    stored_detail
  );
end;
$$;

create or replace function private.platform_admin_trial_directory(
  actor_user_id uuid,
  authenticator_assurance_level text,
  request_path text,
  status_filter text,
  result_limit integer,
  result_offset integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  normalised_filter text := coalesce(nullif(lower(btrim(status_filter)), ''), 'all');
  limit_value integer := least(greatest(coalesce(result_limit, 50), 1), 100);
  offset_value integer := greatest(coalesce(result_offset, 0), 0);
  total_count integer;
  rows_json jsonb;
begin
  perform private.platform_admin_require(
    actor_user_id,
    authenticator_assurance_level
  );

  if normalised_filter not in (
    'all',
    'requested',
    'provisioned',
    'expired',
    'converted',
    'rejected'
  ) then
    raise exception 'trial filter is invalid'
      using errcode = '22023';
  end if;

  select count(*)::integer
  into total_count
  from private.trial_requests trial
  where normalised_filter = 'all'
    or trial.status = normalised_filter;

  select coalesce(jsonb_agg(row_json), '[]'::jsonb)
  into rows_json
  from (
    select jsonb_build_object(
      'id', trial.id,
      'status', trial.status,
      'fullName', trial.full_name,
      'workEmail', trial.work_email,
      'company', trial.company,
      'roleTitle', trial.role_title,
      'siteCount', trial.site_count,
      'employeeRange', trial.employee_range,
      'ciAreas', to_jsonb(trial.ci_areas),
      'organisationId', trial.organisation_id,
      'organisationName', organisation.name,
      'createdAt', trial.submitted_at,
      'provisionedAt', trial.provisioned_at,
      'expiresAt', trial.expires_at,
      'daysLeft', private.trial_days_left(trial.expires_at)
    ) as row_json
    from private.trial_requests trial
    left join public.organisations organisation
      on organisation.id = trial.organisation_id
    where normalised_filter = 'all'
      or trial.status = normalised_filter
    order by trial.submitted_at desc, trial.id
    limit limit_value
    offset offset_value
  ) listed;

  perform private.record_platform_admin_access(
    actor_user_id,
    'allowed',
    'trials.read',
    request_path,
    null,
    jsonb_build_object('filter', normalised_filter)
  );

  return jsonb_build_object(
    'total', total_count,
    'limit', limit_value,
    'offset', offset_value,
    'rows', rows_json
  );
end;
$$;

create or replace function public.platform_admin_trial_directory(
  actor_user_id uuid,
  authenticator_assurance_level text,
  request_path text,
  status_filter text,
  result_limit integer,
  result_offset integer
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.platform_admin_trial_directory(
    actor_user_id,
    authenticator_assurance_level,
    request_path,
    status_filter,
    result_limit,
    result_offset
  )
$$;

create or replace function private.platform_admin_trial_command(
  actor_user_id uuid,
  authenticator_assurance_level text,
  request_path text,
  target_trial_id uuid,
  command text,
  extend_days integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  trial private.trial_requests%rowtype;
  next_expiry timestamptz;
  audit_action text;
begin
  perform private.platform_admin_require(
    actor_user_id,
    authenticator_assurance_level
  );

  if command not in ('extend', 'expire', 'convert') then
    raise exception 'trial command is invalid'
      using errcode = '22023';
  end if;

  select *
  into trial
  from private.trial_requests trial_row
  where trial_row.id = target_trial_id
  for update;

  if trial.id is null then
    raise exception 'trial request was not found'
      using errcode = 'P0002';
  end if;

  if command = 'extend' then
    if extend_days is null or extend_days < 1 or extend_days > 366 then
      raise exception 'trial extension is invalid'
        using errcode = '22023';
    end if;
    if trial.status not in ('provisioned', 'expired')
      or trial.organisation_id is null
      or trial.expires_at is null then
      raise exception 'only a provisioned trial can be extended'
        using errcode = '22023';
    end if;

    next_expiry := greatest(trial.expires_at, statement_timestamp())
      + make_interval(days => extend_days);

    update private.trial_requests trial_row
    set status = 'provisioned',
        expires_at = next_expiry,
        extension_days = trial_row.extension_days + extend_days,
        updated_at = statement_timestamp()
    where trial_row.id = trial.id;

    perform private.refresh_internal_trial_subscription(
      trial.organisation_id,
      next_expiry
    );
    audit_action := 'trials.extend';
  elsif command = 'expire' then
    if trial.status not in ('provisioned', 'expired')
      or trial.organisation_id is null then
      raise exception 'only a provisioned trial can be expired'
        using errcode = '22023';
    end if;

    next_expiry := statement_timestamp();
    update private.trial_requests trial_row
    set status = 'expired',
        expires_at = next_expiry,
        updated_at = statement_timestamp()
    where trial_row.id = trial.id;

    perform private.refresh_internal_trial_subscription(
      trial.organisation_id,
      next_expiry
    );
    audit_action := 'trials.expire';
  else
    if trial.status not in ('provisioned', 'expired')
      or trial.organisation_id is null then
      raise exception 'only a live trial can be marked converted'
        using errcode = '22023';
    end if;

    update private.trial_requests trial_row
    set status = 'converted',
        converted_at = statement_timestamp(),
        updated_at = statement_timestamp()
    where trial_row.id = trial.id;

    perform private.apply_organisation_subscription_snapshot(
      trial.organisation_id,
      (
        select billing_account.provider
        from public.organisation_billing_accounts billing_account
        where billing_account.organisation_id = trial.organisation_id
      ),
      coalesce(
        (
          select billing_account.provider_customer_id
          from public.organisation_billing_accounts billing_account
          where billing_account.organisation_id = trial.organisation_id
        ),
        'internal-trial:' || trial.organisation_id::text
      ),
      coalesce(
        (
          select subscription.provider_subscription_id
          from public.organisation_subscriptions subscription
          where subscription.organisation_id = trial.organisation_id
        ),
        'internal-trial:' || trial.organisation_id::text
      ),
      'professional',
      'monthly',
      1,
      null,
      'active',
      'active',
      statement_timestamp(),
      statement_timestamp() + interval '30 days',
      false,
      clock_timestamp(),
      null,
      true
    );
    audit_action := 'trials.convert';
  end if;

  perform private.record_platform_admin_access(
    actor_user_id,
    'allowed',
    audit_action,
    request_path,
    trial.organisation_id,
    jsonb_build_object(
      'trial_id', trial.id,
      'extend_days', extend_days
    )
  );

  return jsonb_build_object('ok', true, 'command', command);
end;
$$;

create or replace function public.platform_admin_trial_command(
  actor_user_id uuid,
  authenticator_assurance_level text,
  request_path text,
  target_trial_id uuid,
  command text,
  extend_days integer
)
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.platform_admin_trial_command(
    actor_user_id,
    authenticator_assurance_level,
    request_path,
    target_trial_id,
    command,
    extend_days
  )
$$;

revoke all on function private.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.platform_admin_trial_command(uuid, text, text, uuid, text, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.platform_admin_trial_command(uuid, text, text, uuid, text, integer)
  from public, anon, authenticated, service_role;

grant execute on function private.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  to service_role;
grant execute on function public.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  to service_role;
grant execute on function private.platform_admin_trial_command(uuid, text, text, uuid, text, integer)
  to service_role;
grant execute on function public.platform_admin_trial_command(uuid, text, text, uuid, text, integer)
  to service_role;

alter function private.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  owner to postgres;
alter function private.platform_admin_trial_command(uuid, text, text, uuid, text, integer)
  owner to postgres;
