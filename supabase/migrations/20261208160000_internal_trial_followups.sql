-- Follow-ups to the internal trial (20261208120000).
-- Delivery outcome on the request row, London end-of-day, multi-label
-- public suffixes, duplicate requests, domain advisory locks, manual-invoice
-- renewal, maturity draft progress, and helper owner/grant corrections.
-- CREATE OR REPLACE keeps existing owners and ACLs. New helpers set both.

alter table private.trial_requests
  add column owner_notify_status text,
  add column owner_notify_http_status integer,
  add column owner_notify_at timestamptz;

alter table private.trial_requests
  add constraint trial_requests_owner_notify_status_check
    check (
      owner_notify_status is null
      or owner_notify_status in ('sent', 'not_configured', 'failed')
    );

alter table private.trial_requests
  add constraint trial_requests_owner_notify_http_check
    check (
      owner_notify_http_status is null
      or (
        owner_notify_status = 'failed'
        and owner_notify_http_status between 100 and 599
      )
    );

alter table private.trial_requests
  add constraint trial_requests_owner_notify_pair_check
    check (
      (
        owner_notify_status is null
        and owner_notify_at is null
      )
      or (
        owner_notify_status is not null
        and owner_notify_at is not null
      )
    );

comment on column private.trial_requests.owner_notify_status is
  'Owner email delivery: sent, not_configured, or failed. No message body and no secrets.';

comment on column private.trial_requests.owner_notify_http_status is
  'HTTP status from the mail provider when delivery failed. Null for sent, not_configured, and network failures.';

create or replace function private.trial_london_day_end(target_at timestamptz)
returns timestamptz
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when target_at is null then null::timestamptz
    when target_at = (
      date_trunc('day', target_at at time zone 'Europe/London')
      at time zone 'Europe/London'
    )
    then target_at
    else (
      date_trunc('day', target_at at time zone 'Europe/London')
      + interval '1 day'
    ) at time zone 'Europe/London'
  end
$$;

revoke all on function private.trial_london_day_end(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_london_day_end(timestamptz)
  to lean_hub_private_owner;
alter function private.trial_london_day_end(timestamptz)
  owner to lean_hub_private_owner;

create or replace function private.trial_acquire_domain_lock(target_key text)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  lock_key text := nullif(lower(btrim(coalesce(target_key, ''))), '');
begin
  if lock_key is null then
    return;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('leh-trial-domain'),
    pg_catalog.hashtext(lock_key)
  );
end;
$$;

revoke all on function private.trial_acquire_domain_lock(text)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_acquire_domain_lock(text)
  to lean_hub_private_owner;
alter function private.trial_acquire_domain_lock(text)
  owner to lean_hub_private_owner;

create or replace function private.trial_registrable_domain(target_domain text)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  domain text := lower(btrim(coalesce(target_domain, '')));
  labels text[];
  joined text;
  suffix text;
  multi_suffixes text[] := array[
    'ac.jp', 'ac.nz', 'ac.uk', 'asn.au', 'co.id', 'co.il', 'co.in', 'co.jp',
    'co.kr', 'co.nz', 'co.uk', 'co.za', 'com.ar', 'com.au', 'com.br', 'com.cn',
    'com.hk', 'com.mx', 'com.my', 'com.sg', 'com.tr', 'com.tw', 'edu.au',
    'go.jp', 'gov.au', 'gov.scot', 'gov.uk', 'gov.wales', 'govt.nz', 'id.au',
    'ltd.uk', 'me.uk', 'mod.uk', 'ne.jp', 'net.au', 'net.nz', 'net.uk',
    'nhs.uk', 'nhs.wales', 'or.jp', 'org.au', 'org.nz', 'org.uk',
    'parliament.uk', 'plc.uk', 'police.uk', 'sch.uk', 'school.nz'
  ];
  label_count integer;
  suffix_labels integer;
begin
  domain := regexp_replace(domain, '\.+$', '');
  domain := regexp_replace(domain, '^\.+', '');
  if domain = '' then
    return '';
  end if;

  labels := string_to_array(domain, '.');
  for idx in 1..cardinality(labels) loop
    labels[idx] := private.trial_punycode_encode(labels[idx]);
  end loop;
  joined := array_to_string(labels, '.');
  label_count := cardinality(labels);

  foreach suffix in array multi_suffixes loop
    suffix_labels := cardinality(string_to_array(suffix, '.'));
    if joined = suffix then
      return joined;
    end if;
    if label_count > suffix_labels
      and joined like '%.' || suffix then
      return array_to_string(
        labels[(label_count - suffix_labels):(label_count)],
        '.'
      );
    end if;
  end loop;

  if label_count < 2 then
    return joined;
  end if;
  return labels[label_count - 1] || '.' || labels[label_count];
end;
$$;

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
  identity record;
  inserted_id uuid;
  at timestamptz := statement_timestamp();
begin
  if char_length(coalesce(client_ip, '')) > 200 then
    raise exception 'trial request is not valid' using errcode = '22023';
  end if;

  select *
  into identity
  from private.trial_email_identity(work_email);

  if consent is distinct from true
    or identity.contact_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'
    or char_length(identity.contact_email) > 254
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

  -- Serialise same-domain requests. Shared inboxes have no domain key and
  -- lock the mailbox instead, so they do not share one bucket.
  perform private.trial_acquire_domain_lock(
    coalesce(identity.domain_key, identity.email_key)
  );

  if exists (
    select 1
    from private.trial_requests trial
    where trial.work_email_key = identity.email_key
      and trial.status in ('requested', 'provisioned', 'expired', 'converted')
  ) then
    raise exception 'a trial is already registered for this email'
      using errcode = '23505';
  end if;

  insert into private.trial_requests (
      full_name,
      work_email,
      work_email_key,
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
      identity.contact_email,
      identity.email_key,
      identity.email_domain,
      identity.domain_key,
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

  return inserted_id;
end;
$$;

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
  actor_confirmed timestamptz;
  identity record;
  trial_id uuid;
  period_end timestamptz := private.trial_london_day_end(
    statement_timestamp() + interval '30 days'
  );
  account public.organisation_billing_accounts%rowtype;
begin
  select auth_user.email, auth_user.email_confirmed_at
  into actor_email, actor_confirmed
  from auth.users auth_user
  where auth_user.id = actor_user_id;

  if actor_email is null or actor_confirmed is null then
    return false;
  end if;

  select *
  into identity
  from private.trial_email_identity(actor_email);

  perform private.trial_acquire_domain_lock(
    coalesce(identity.domain_key, identity.email_key)
  );

  select trial.id
  into trial_id
  from private.trial_requests trial
  where trial.work_email_key = identity.email_key
    and trial.status = 'requested'
  order by trial.submitted_at, trial.id
  limit 1
  for update;

  if trial_id is null then
    return false;
  end if;

  if exists (
    select 1
    from private.trial_requests other
    where other.id <> trial_id
      and other.status in ('provisioned', 'expired', 'converted')
      and (
        other.work_email_key = identity.email_key
        or (
          identity.domain_key is not null
          and other.trial_domain_key = identity.domain_key
        )
      )
  ) then
    update private.trial_requests trial
    set status = 'rejected',
        rejected_at = statement_timestamp(),
        updated_at = statement_timestamp()
    where trial.id = trial_id
      and trial.status = 'requested';
    return false;
  end if;

  update private.trial_requests trial
  set status = 'provisioned',
      user_id = actor_user_id,
      organisation_id = target_organisation_id,
      work_email = identity.contact_email,
      work_email_key = identity.email_key,
      email_domain = identity.email_domain,
      trial_domain_key = identity.domain_key,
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
    null::text,
    null::text,
    'professional',
    'monthly',
    1,
    null::text,
    'internal_trial',
    'trialing',
    statement_timestamp(),
    period_end,
    false,
    null::timestamptz,
    null::timestamptz,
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
      left join public.organisation_subscriptions subscription
        on subscription.organisation_id = trial.organisation_id
      where trial.organisation_id = target_organisation_id
        and not (
          subscription.billing_state in (
            'active',
            'past_due',
            'cancel_at_period_end'
          )
          and (
            private.billing_subscription_is_real(
              subscription.provider_subscription_id
            )
            or (
              subscription.provider_status = 'manual_invoice'
              and subscription.current_period_end > statement_timestamp()
            )
          )
        )
        and (
          (
            trial.status in ('provisioned', 'expired')
            and trial.expires_at <= statement_timestamp()
          )
          or (
            trial.status = 'converted'
            and not private.billing_subscription_is_real(
              subscription.provider_subscription_id
            )
            and (
              subscription.current_period_end is null
              or subscription.current_period_end <= statement_timestamp()
            )
          )
          or (
            trial.status = 'rejected'
            and trial.organisation_id is not null
          )
        )
    )
$$;

create or replace function private.trial_setup_checklist(target_organisation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  organisation_ready boolean;
  first_site_id uuid;
  areas_done boolean;
  areas_started boolean;
  people_done boolean;
  people_started boolean;
  first_win_done boolean;
  first_win_started boolean;
  maturity_done boolean;
  maturity_started boolean;
  steps jsonb;
begin
  select
    organisation.country_code is not null
    and char_length(btrim(organisation.name)) > 0
    and private.count_active_billable_sites(organisation.id) >= 1
  into organisation_ready
  from public.organisations organisation
  where organisation.id = target_organisation_id;

  select unit.id
  into first_site_id
  from public.organisation_units unit
  where unit.organisation_id = target_organisation_id
    and unit.status = 'active'
    and private.normalise_organisation_unit_semantic_scope(unit.unit_type) = 'site'
  order by unit.created_at, unit.id
  limit 1;

  if first_site_id is null then
    select unit.id
    into first_site_id
    from public.organisation_units unit
    where unit.organisation_id = target_organisation_id
      and unit.status = 'active'
      and unit.parent_unit_id is null
    order by unit.created_at, unit.id
    limit 1;
  end if;

  select exists (
    select 1
    from public.organisation_units unit
    join public.organisation_unit_closure closure
      on closure.organisation_id = unit.organisation_id
     and closure.ancestor_unit_id = first_site_id
     and closure.descendant_unit_id = unit.id
     and closure.depth > 0
    where unit.organisation_id = target_organisation_id
      and unit.status = 'active'
  )
  into areas_done;

  select not coalesce(areas_done, false)
    and exists (
      select 1
      from public.organisation_units unit
      where unit.organisation_id = target_organisation_id
        and unit.id is distinct from first_site_id
    )
  into areas_started;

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
        and invitation.status = 'pending'
        and invitation.expires_at > statement_timestamp()
    )
    or exists (
      select 1
      from public.people_invitation_import_jobs import_job
      where import_job.organisation_id = target_organisation_id
        and import_job.status in ('completed', 'completed_with_failures')
    )
    or exists (
      select 1
      from public.workforce_import_jobs import_job
      where import_job.organisation_id = target_organisation_id
        and import_job.status in ('completed', 'completed_with_remediation')
    )
  into people_done;

  select not coalesce(people_done, false)
    and (
      exists (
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
    )
  into people_started;

  select
    exists (
      select 1
      from public.five_s_audits audit
      where audit.organisation_id = target_organisation_id
        and audit.status = 'completed'
    )
    or exists (
      select 1
      from public.gemba_walks walk
      where walk.organisation_id = target_organisation_id
        and walk.status = 'completed'
    )
  into first_win_done;

  select not coalesce(first_win_done, false)
    and (
      exists (
        select 1 from public.five_s_audits audit
        where audit.organisation_id = target_organisation_id
      )
      or exists (
        select 1 from public.gemba_walks walk
        where walk.organisation_id = target_organisation_id
      )
    )
  into first_win_started;

  select exists (
    select 1
    from public.maturity_assessments assessment
    where assessment.organisation_id = target_organisation_id
      and assessment.status in (
        'submitted',
        'assessor_review',
        'approved',
        'published',
        'completed'
      )
  )
  into maturity_done;

  select not coalesce(maturity_done, false)
    and exists (
      select 1
      from public.maturity_assessments assessment
      where assessment.organisation_id = target_organisation_id
        and assessment.status in ('draft', 'in_progress')
    )
  into maturity_started;

  steps := jsonb_build_array(
    jsonb_build_object(
      'key', 'organisation_site',
      'label', 'Organisation and site details',
      'route', '/onboarding/setup?step=organisation',
      'done', coalesce(organisation_ready, false),
      'progress', case when coalesce(organisation_ready, false) then 'done' else 'not_done' end
    ),
    jsonb_build_object(
      'key', 'areas',
      'label', 'Areas and structure',
      'route', '/onboarding/setup?step=structure',
      'done', coalesce(areas_done, false),
      'progress', case
        when coalesce(areas_done, false) then 'done'
        when coalesce(areas_started, false) then 'started'
        else 'not_done'
      end
    ),
    jsonb_build_object(
      'key', 'people',
      'label', 'Invite the people in your first area (bulk upload can come later)',
      'route', '/onboarding/setup?step=people',
      'done', coalesce(people_done, false),
      'progress', case
        when coalesce(people_done, false) then 'done'
        when coalesce(people_started, false) then 'started'
        else 'not_done'
      end
    ),
    jsonb_build_object(
      'key', 'first_win',
      'label', 'First win in one area: a 5S audit or a Gemba walk, with its findings turned into owned actions',
      'route', '/platform/5s',
      'done', coalesce(first_win_done, false),
      'progress', case
        when coalesce(first_win_done, false) then 'done'
        when coalesce(first_win_started, false) then 'started'
        else 'not_done'
      end
    ),
    jsonb_build_object(
      'key', 'maturity',
      'label', 'Baseline: run a maturity self-assessment',
      'route', '/platform/maturity',
      'done', coalesce(maturity_done, false),
      'progress', case
        when coalesce(maturity_done, false) then 'done'
        when coalesce(maturity_started, false) then 'started'
        else 'not_done'
      end
    )
  );

  return steps;
end;
$$;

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
  -- Deny an expired write before the scope join. A read, or an open trial,
  -- still has to pass the scope predicate. The expiry check never grants.
  select case
    when private.internal_trial_writes_blocked(target_organisation_id)
      and not private.permission_is_trial_read(target_permission_key)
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
    and trial_row.status in ('provisioned', 'expired', 'converted', 'rejected')
  order by trial_row.provisioned_at desc nulls last
  limit 1;

  if trial.id is null then
    return jsonb_build_object('active', false);
  end if;

  -- Paid access (a real subscription, or a manual invoice still inside
  -- its period) clears the member trial banner, including read-only.
  if trial.status <> 'provisioned'
    and not private.internal_trial_writes_blocked(org_id) then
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
    'status', case
      when trial.status in ('provisioned', 'expired') then trial.status
      else 'expired'
    end,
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
      'daysLeft', private.trial_days_left(trial.expires_at),
      'ownerNotifyStatus', trial.owner_notify_status,
      'ownerNotifyHttpStatus', trial.owner_notify_http_status,
      'ownerNotifyAt', trial.owner_notify_at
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

    select subscription.provider_subscription_id
    into current_subscription_id
    from public.organisation_subscriptions subscription
    where subscription.organisation_id = trial.organisation_id;

    if private.billing_subscription_is_real(current_subscription_id) then
      raise exception 'a provider subscription already covers this organisation'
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
      'manual_period_end', manual_period_end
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

  update private.trial_requests trial
  set owner_notify_status = target_status,
      owner_notify_http_status = case
        when target_status = 'failed' then target_http_status
        else null
      end,
      owner_notify_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where trial.id = target_trial_id;

  if not found then
    raise exception 'trial request was not found'
      using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.record_trial_owner_notification(
  target_trial_id uuid,
  target_status text,
  target_http_status integer
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.record_trial_owner_notification(
    target_trial_id,
    target_status,
    target_http_status
  )
$$;

revoke all on function private.record_trial_owner_notification(uuid, text, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.record_trial_owner_notification(uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function private.record_trial_owner_notification(uuid, text, integer)
  to service_role;
grant execute on function public.record_trial_owner_notification(uuid, text, integer)
  to service_role;
alter function private.record_trial_owner_notification(uuid, text, integer)
  owner to lean_hub_private_owner;

-- Helpers created by 20261208120000 without an owner change stayed postgres.
revoke all on function private.trial_ci_areas_valid(text[])
  from public, anon, authenticated, service_role;
grant execute on function private.trial_ci_areas_valid(text[])
  to lean_hub_private_owner;
alter function private.trial_ci_areas_valid(text[])
  owner to lean_hub_private_owner;

revoke all on function private.internal_trial_leanai_credit_cap()
  from public, anon, authenticated, service_role;
grant execute on function private.internal_trial_leanai_credit_cap()
  to lean_hub_private_owner;
alter function private.internal_trial_leanai_credit_cap()
  owner to lean_hub_private_owner;

revoke all on function private.permission_is_trial_read(text)
  from public, anon, authenticated, service_role;
grant execute on function private.permission_is_trial_read(text)
  to lean_hub_private_owner;
alter function private.permission_is_trial_read(text)
  owner to lean_hub_private_owner;

revoke all on function private.trial_days_left(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_days_left(timestamptz)
  to lean_hub_private_owner;
alter function private.trial_days_left(timestamptz)
  owner to lean_hub_private_owner;

-- Cron entry point stays callable by postgres only.
revoke all on function private.invoke_internal_trial_expiry_sweeper()
  from public, anon, authenticated, service_role, lean_hub_private_owner;
alter function private.invoke_internal_trial_expiry_sweeper()
  owner to postgres;
grant execute on function private.invoke_internal_trial_expiry_sweeper()
  to postgres;
