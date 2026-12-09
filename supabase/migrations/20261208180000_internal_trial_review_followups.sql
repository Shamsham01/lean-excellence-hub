-- Review follow-ups for the internal trial.
-- CREATE OR REPLACE keeps the existing owner and ACL on every replaced
-- function. New helpers are owned by lean_hub_private_owner, with execute
-- limited to that owner. search_path stays empty. No anon or PUBLIC grants.

create or replace function private.consume_trial_rate_bucket(
  target_material text,
  target_limit integer
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  material text := btrim(coalesce(target_material, ''));
  pepper bytea;
  limiter text;
  next_count integer;
begin
  if material = '' or target_limit is null or target_limit < 1 then
    return;
  end if;

  select pepper_row.pepper
  into pepper
  from private.trial_request_ip_pepper pepper_row
  where pepper_row.singleton;

  limiter := encode(
    extensions.hmac(convert_to(material, 'utf8'), pepper, 'sha256'),
    'hex'
  );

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

  if next_count > target_limit then
    raise exception 'trial request rate limit exceeded'
      using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function private.consume_trial_rate_bucket(text, integer)
  from public, anon, authenticated, service_role;
grant execute on function private.consume_trial_rate_bucket(text, integer)
  to lean_hub_private_owner;
alter function private.consume_trial_rate_bucket(text, integer)
  owner to lean_hub_private_owner;

create or replace function private.consume_trial_request_rate_limit(
  target_client_ip text,
  target_work_email text
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  client_ip text := left(btrim(coalesce(target_client_ip, '')), 80);
  identity record;
begin
  -- A missing or unknown address skips only this bucket.
  if client_ip <> '' and lower(client_ip) <> 'unknown' then
    perform private.consume_trial_request_rate_limit(client_ip);
  end if;

  select *
  into identity
  from private.trial_email_identity(target_work_email);

  if identity.email_key is null
    or identity.email_key !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' then
    return;
  end if;

  perform private.consume_trial_rate_bucket('email:' || identity.email_key, 8);

  if identity.domain_key is not null and btrim(identity.domain_key) <> '' then
    perform private.consume_trial_rate_bucket(
      'domain:' || identity.domain_key,
      8
    );
  end if;
end;
$$;

revoke all on function private.consume_trial_request_rate_limit(text, text)
  from public, anon, authenticated, service_role;
grant execute on function private.consume_trial_request_rate_limit(text, text)
  to lean_hub_private_owner, service_role;
alter function private.consume_trial_request_rate_limit(text, text)
  owner to lean_hub_private_owner;

create or replace function public.consume_trial_request_rate_limit(
  client_ip text,
  work_email text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.consume_trial_request_rate_limit(client_ip, work_email)
$$;

revoke all on function public.consume_trial_request_rate_limit(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.consume_trial_request_rate_limit(text, text)
  to service_role;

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
  -- A read skips the expiry lookup. An expired write is denied before the
  -- scope join. The expiry check never grants.
  select case
    when not private.permission_is_trial_read(target_permission_key)
      and private.internal_trial_writes_blocked(target_organisation_id)
    then false
    else (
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
    end
$$;

create or replace function private.sweep_expired_internal_trials()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  updated_count integer;
  lapsed public.organisation_subscriptions%rowtype;
begin
  update private.trial_requests trial
  set status = 'expired',
      updated_at = statement_timestamp()
  where trial.status = 'provisioned'
    and trial.expires_at <= statement_timestamp();

  get diagnostics updated_count = row_count;

  update private.trial_requests trial
  set status = 'rejected',
      rejected_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where trial.status = 'requested'
    and trial.submitted_at <= statement_timestamp() - interval '30 days';

  delete from private.trial_requests trial
  where trial.organisation_id is null
    and trial.status in ('requested', 'rejected')
    and trial.submitted_at <= statement_timestamp() - interval '90 days';

  delete from private.trial_request_rate_limits limiter
  where limiter.window_started_at <= statement_timestamp() - interval '1 day';

  -- A manual invoice that has passed its end stays read-only. Leaving
  -- billing_state at 'active' still looks operational to entitlements.
  -- The event timestamp stays null: this is not a provider event, so a
  -- later webhook with an earlier timestamp can still apply.
  for lapsed in
    select subscription.*
    from public.organisation_subscriptions subscription
    where subscription.provider_status = 'manual_invoice'
      and subscription.billing_state = 'active'
      and subscription.current_period_end is not null
      and subscription.current_period_end <= statement_timestamp()
      and not private.billing_subscription_is_real(
        subscription.provider_subscription_id
      )
      and exists (
        select 1
        from private.trial_requests trial
        where trial.organisation_id = subscription.organisation_id
          and trial.status = 'converted'
      )
  loop
    perform private.apply_organisation_subscription_snapshot(
      lapsed.organisation_id,
      lapsed.provider,
      null::text,
      null::text,
      lapsed.plan_code,
      lapsed.billing_interval,
      lapsed.site_quantity,
      lapsed.provider_price_id,
      'manual_invoice',
      'suspended',
      lapsed.current_period_start,
      lapsed.current_period_end,
      lapsed.cancel_at_period_end,
      null::timestamptz,
      null::timestamptz,
      false
    );
  end loop;

  return updated_count;
end;
$$;

create or replace function private.platform_admin_trial_command(
  actor_user_id uuid,
  authenticator_assurance_level text,
  request_path text,
  target_trial_id uuid,
  command text,
  extend_days integer,
  manual_period_end timestamptz default null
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
  provider_name text;
  current_subscription_id text;
  current_provider_status text;
  existing_period_end timestamptz;
begin
  perform private.platform_admin_require(
    actor_user_id,
    authenticator_assurance_level
  );

  if command not in ('extend', 'expire', 'convert', 'reject') then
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

    next_expiry := private.trial_london_day_end(
      greatest(trial.expires_at, statement_timestamp())
      + make_interval(days => extend_days)
    );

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
  elsif command = 'convert' then
    if trial.status not in ('provisioned', 'expired', 'converted')
      or trial.organisation_id is null then
      raise exception 'only a live trial can be marked converted'
        using errcode = '22023';
    end if;
    if manual_period_end is null then
      raise exception 'a manual paid period needs an end date'
        using errcode = '22023';
    end if;

    next_expiry := private.trial_london_day_end(manual_period_end);
    if next_expiry <= statement_timestamp()
      or next_expiry > private.trial_london_day_end(
        statement_timestamp() + interval '366 days'
      ) then
      raise exception 'a manual paid period needs an end date'
        using errcode = '22023';
    end if;

    select subscription.provider_subscription_id,
           subscription.provider_status,
           subscription.current_period_end
    into current_subscription_id, current_provider_status, existing_period_end
    from public.organisation_subscriptions subscription
    where subscription.organisation_id = trial.organisation_id;

    if private.billing_subscription_is_real(current_subscription_id) then
      raise exception 'a provider subscription already covers this organisation'
        using errcode = '22023';
    end if;

    if current_provider_status = 'manual_invoice'
      and existing_period_end is not null
      and existing_period_end > next_expiry then
      raise exception 'a manual paid period cannot be shortened'
        using errcode = '22023';
    end if;

    select billing_account.provider
    into provider_name
    from public.organisation_billing_accounts billing_account
    where billing_account.organisation_id = trial.organisation_id;

    update private.trial_requests trial_row
    set status = 'converted',
        converted_at = coalesce(trial_row.converted_at, statement_timestamp()),
        expires_at = next_expiry,
        updated_at = statement_timestamp()
    where trial_row.id = trial.id;

    perform private.apply_organisation_subscription_snapshot(
      trial.organisation_id,
      provider_name,
      null::text,
      null::text,
      'professional',
      'monthly',
      1,
      null::text,
      'manual_invoice',
      'active',
      statement_timestamp(),
      next_expiry,
      false,
      null::timestamptz,
      null::timestamptz,
      true
    );
    audit_action := 'trials.convert';
  else
    if trial.status not in ('requested', 'provisioned', 'expired') then
      raise exception 'this trial cannot be rejected'
        using errcode = '22023';
    end if;

    update private.trial_requests trial_row
    set status = 'rejected',
        rejected_at = statement_timestamp(),
        expires_at = case
          when trial_row.organisation_id is null then trial_row.expires_at
          else least(coalesce(trial_row.expires_at, statement_timestamp()), statement_timestamp())
        end,
        updated_at = statement_timestamp()
    where trial_row.id = trial.id;
    audit_action := 'trials.reject';
  end if;

  perform private.record_platform_admin_access(
    actor_user_id,
    'allowed',
    audit_action,
    request_path,
    trial.organisation_id,
    jsonb_build_object(
      'trial_id', trial.id,
      'extend_days', extend_days,
      'manual_period_end', case
        when command = 'convert' then next_expiry
        else manual_period_end
      end
    )
  );

  return jsonb_build_object('ok', true, 'command', command);
end;
$$;

create or replace function private.record_trial_owner_notification(
  target_trial_id uuid,
  target_status text,
  target_http_status integer
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if target_status not in ('sent', 'not_configured', 'failed') then
    raise exception 'trial notification status is invalid'
      using errcode = '22023';
  end if;

  if target_http_status is not null
    and (
      target_status is distinct from 'failed'
      or target_http_status < 100
      or target_http_status > 599
    ) then
    raise exception 'trial notification status is invalid'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from private.trial_requests trial
    where trial.id = target_trial_id
  ) then
    raise exception 'trial request was not found'
      using errcode = 'P0002';
  end if;

  -- A recorded send is the outcome that matters. A later failure must not
  -- replace it.
  update private.trial_requests trial
  set owner_notify_status = target_status,
      owner_notify_http_status = case
        when target_status = 'failed' then target_http_status
        else null
      end,
      owner_notify_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where trial.id = target_trial_id
    and (
      trial.owner_notify_status is distinct from 'sent'
      or target_status = 'sent'
    );
end;
$$;
