-- Internal 30-day trial.
-- Applicants are stored here. Sign-up reuses create_founding_organisation, which
-- grants one Professional trial (billing_state trialing, 1 site, no Stripe checkout).
-- When expires_at passes, writes are refused even if the expiry job has not run.
-- The organisation stays active so members can still read. A later paid snapshot
-- with a real provider subscription id (billing_state active / past_due /
-- cancel_at_period_end) marks the trial converted and lifts the lock.
-- Synthetic snapshots pass null provider ids and a null event time, so they
-- never occupy the billing-account customer id or the provider event watermark.

create table private.trial_requests (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'requested',
  full_name text not null,
  work_email text not null,
  work_email_key text not null,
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

create index trial_requests_work_email_idx
  on private.trial_requests (work_email);

create index trial_requests_email_key_idx
  on private.trial_requests (work_email_key);

-- Uniqueness starts at grant, after the mailbox is confirmed. Requested rows
-- do not burn an email or a domain.
create unique index trial_requests_email_key
  on private.trial_requests (work_email_key)
  where status in ('provisioned', 'expired', 'converted');

create unique index trial_requests_domain_key
  on private.trial_requests (trial_domain_key)
  where trial_domain_key is not null
    and status in ('provisioned', 'expired', 'converted');

create index trial_requests_organisation_idx
  on private.trial_requests (organisation_id)
  where organisation_id is not null;

create index trial_requests_status_submitted_idx
  on private.trial_requests (status, submitted_at desc);

alter table private.trial_requests enable row level security;
alter table private.trial_requests force row level security;

revoke all on table private.trial_requests
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on private.trial_requests to lean_hub_private_owner;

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
grant select, insert, update, delete on private.trial_request_rate_limits
  to lean_hub_private_owner;

create policy private_owner_all_trial_request_rate_limits
on private.trial_request_rate_limits
for all
to lean_hub_private_owner
using (true)
with check (true);

-- HMAC key for IP rate-limit keys. Generated at apply time, not stored in git.
create table private.trial_request_ip_pepper (
  singleton boolean primary key default true,
  pepper bytea not null,
  constraint trial_request_ip_pepper_singleton_check check (singleton)
);

alter table private.trial_request_ip_pepper enable row level security;
alter table private.trial_request_ip_pepper force row level security;

revoke all on table private.trial_request_ip_pepper
  from public, anon, authenticated, service_role;
grant select on private.trial_request_ip_pepper to lean_hub_private_owner;

create policy private_owner_all_trial_request_ip_pepper
on private.trial_request_ip_pepper
for all
to lean_hub_private_owner
using (true)
with check (true);

insert into private.trial_request_ip_pepper (singleton, pepper)
values (true, extensions.gen_random_bytes(32));

create or replace function private.trial_punycode_digit(value integer)
returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select case
    when value < 26 then chr(value + 97)
    else chr(value - 26 + 48)
  end
$$;

revoke all on function private.trial_punycode_digit(integer)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_punycode_digit(integer)
  to lean_hub_private_owner;

-- RFC 3492 for one domain label. ASCII labels pass through.
create or replace function private.trial_punycode_encode(label text)
returns text
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  base integer := 36;
  tmin integer := 1;
  tmax integer := 26;
  skew integer := 38;
  damp integer := 700;
  initial_bias integer := 72;
  initial_n integer := 128;
  codepoints integer[];
  basic text := '';
  encoded text;
  n integer;
  delta integer;
  bias integer;
  handled integer;
  basic_count integer;
  codepoint integer;
  minimum_code integer;
  q integer;
  k integer;
  t integer;
  first_time boolean;
  adapt_delta integer;
  adapt_k integer;
begin
  if label is null or label = '' or label ~ '^[a-z0-9-]+$' then
    return label;
  end if;

  codepoints := array[]::integer[];
  for idx in 1..char_length(label) loop
    codepoints := codepoints || ascii(substring(label from idx for 1));
  end loop;

  foreach codepoint in array codepoints loop
    if codepoint < 128 then
      basic := basic || chr(codepoint);
    end if;
  end loop;

  basic_count := char_length(basic);
  encoded := basic;
  if basic_count > 0 then
    encoded := encoded || '-';
  end if;

  n := initial_n;
  delta := 0;
  bias := initial_bias;
  handled := basic_count;

  while handled < cardinality(codepoints) loop
    minimum_code := null;
    foreach codepoint in array codepoints loop
      if codepoint >= n and (minimum_code is null or codepoint < minimum_code) then
        minimum_code := codepoint;
      end if;
    end loop;

    if minimum_code is null
      or (minimum_code - n) > ((2147483647 - delta) / (handled + 1)) then
      return 'xn--' || encoded;
    end if;

    delta := delta + (minimum_code - n) * (handled + 1);
    n := minimum_code;

    foreach codepoint in array codepoints loop
      if codepoint < n then
        delta := delta + 1;
      elsif codepoint = n then
        q := delta;
        k := base;
        loop
          if k <= bias + tmin then
            t := tmin;
          elsif k >= bias + tmax then
            t := tmax;
          else
            t := k - bias;
          end if;
          exit when q < t;
          encoded := encoded || private.trial_punycode_digit(
            t + ((q - t) % (base - t))
          );
          q := (q - t) / (base - t);
          k := k + base;
        end loop;
        encoded := encoded || private.trial_punycode_digit(q);

        first_time := handled = basic_count;
        adapt_delta := case when first_time then delta / damp else delta / 2 end;
        adapt_delta := adapt_delta + (adapt_delta / (handled + 1));
        adapt_k := 0;
        while adapt_delta > ((base - tmin) * tmax) / 2 loop
          adapt_delta := adapt_delta / (base - tmin);
          adapt_k := adapt_k + base;
        end loop;
        bias := adapt_k + (((base - tmin + 1) * adapt_delta) / (adapt_delta + skew));
        delta := 0;
        handled := handled + 1;
      end if;
    end loop;

    delta := delta + 1;
    n := n + 1;
  end loop;

  return 'xn--' || encoded;
end;
$$;

revoke all on function private.trial_punycode_encode(text)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_punycode_encode(text)
  to lean_hub_private_owner;
alter function private.trial_punycode_encode(text)
  owner to lean_hub_private_owner;
alter function private.trial_punycode_digit(integer)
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
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'ltd.uk', 'plc.uk', 'me.uk', 'net.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.nz', 'org.nz', 'net.nz', 'ac.nz',
    'com.br', 'co.jp', 'ne.jp', 'or.jp',
    'co.za', 'co.in', 'com.sg', 'com.hk', 'co.kr', 'com.tw', 'com.tr',
    'com.mx', 'com.ar', 'co.il', 'com.cn'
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

revoke all on function private.trial_registrable_domain(text)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_registrable_domain(text)
  to lean_hub_private_owner;
alter function private.trial_registrable_domain(text)
  owner to lean_hub_private_owner;

create or replace function private.trial_email_domain_is_shared(target_domain text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.trial_registrable_domain(target_domain) = any (
    array[
      'gmail.com', 'googlemail.com',
      'outlook.com', 'outlook.co.uk', 'outlook.de', 'outlook.fr', 'outlook.es', 'outlook.it',
      'hotmail.com', 'hotmail.co.uk', 'hotmail.fr', 'hotmail.de',
      'live.com', 'live.co.uk', 'live.fr', 'msn.com',
      'yahoo.com', 'yahoo.co.uk', 'yahoo.fr', 'yahoo.de', 'yahoo.es', 'yahoo.it',
      'yahoo.ca', 'yahoo.com.au', 'yahoo.co.jp', 'ymail.com', 'rocketmail.com',
      'icloud.com', 'me.com', 'mac.com',
      'aol.com', 'aim.com',
      'proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me',
      'gmx.com', 'gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch',
      'web.de',
      'mail.com', 'email.com',
      'zoho.com', 'zohomail.com',
      'yandex.com', 'yandex.ru', 'yandex.by', 'yandex.kz', 'ya.ru',
      'fastmail.com', 'fastmail.fm',
      'hey.com',
      'tutanota.com', 'tuta.com', 'tutamail.com',
      'btinternet.com', 'sky.com',
      'qq.com', '163.com', '126.com', 'yeah.net', 'sina.com', 'sina.cn',
      'mail.ru', 'bk.ru', 'inbox.ru', 'list.ru',
      'seznam.cz', 'wp.pl', 'o2.pl', 'interia.pl',
      'naver.com', 'daum.net', 'hanmail.net',
      'orange.fr', 'free.fr', 'laposte.net',
      'rediffmail.com'
    ]::text[]
  )
$$;

revoke all on function private.trial_email_domain_is_shared(text)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_email_domain_is_shared(text)
  to lean_hub_private_owner;
alter function private.trial_email_domain_is_shared(text)
  owner to lean_hub_private_owner;

create or replace function private.trial_mail_host(target_domain text)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  domain text := regexp_replace(lower(btrim(coalesce(target_domain, ''))), '\.+$', '');
  labels text[];
begin
  domain := regexp_replace(domain, '^\.+', '');
  if domain = '' then
    return '';
  end if;
  labels := string_to_array(domain, '.');
  for idx in 1..cardinality(labels) loop
    labels[idx] := private.trial_punycode_encode(labels[idx]);
  end loop;
  return array_to_string(labels, '.');
end;
$$;

revoke all on function private.trial_mail_host(text)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_mail_host(text)
  to lean_hub_private_owner;
alter function private.trial_mail_host(text)
  owner to lean_hub_private_owner;

create or replace function private.trial_email_identity(target_email text)
returns table (
  contact_email text,
  email_key text,
  email_domain text,
  domain_key text
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  local_part text;
  host text;
  registrable text;
begin
  local_part := split_part(lower(btrim(coalesce(target_email, ''))), '@', 1);
  local_part := split_part(local_part, '+', 1);
  host := private.trial_mail_host(split_part(lower(btrim(coalesce(target_email, ''))), '@', 2));
  registrable := private.trial_registrable_domain(host);
  if host in ('gmail.com', 'googlemail.com') or registrable = 'gmail.com' then
    local_part := replace(local_part, '.', '');
    host := 'gmail.com';
    registrable := 'gmail.com';
  end if;
  contact_email := local_part || '@' || host;
  email_key := contact_email;
  email_domain := host;
  domain_key := case
    when private.trial_email_domain_is_shared(host)
      or private.trial_email_domain_is_shared(registrable) then null
    else registrable
  end;
  return next;
end;
$$;

revoke all on function private.trial_email_identity(text)
  from public, anon, authenticated, service_role;
grant execute on function private.trial_email_identity(text)
  to lean_hub_private_owner;
alter function private.trial_email_identity(text)
  owner to lean_hub_private_owner;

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

create or replace function private.billing_subscription_is_real(target_subscription_id text)
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $$
  select target_subscription_id is not null
    and btrim(target_subscription_id) <> ''
    and target_subscription_id !~ '^internal-trial:'
$$;

revoke all on function private.billing_subscription_is_real(text)
  from public, anon, authenticated, service_role;
grant execute on function private.billing_subscription_is_real(text)
  to lean_hub_private_owner;
alter function private.billing_subscription_is_real(text)
  owner to lean_hub_private_owner;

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
          and private.billing_subscription_is_real(
            subscription.provider_subscription_id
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

create or replace function private.current_organisation_trial_writes_blocked()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- plpgsql so the policy expression is not inlined into the caller's plan.
  return private.internal_trial_writes_blocked(private.current_organisation_id());
end;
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
      and (
        trial.status in ('provisioned', 'expired')
        or (
          trial.status = 'rejected'
          and trial.organisation_id is not null
        )
      )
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
  client_ip text := left(btrim(coalesce(target_client_ip, '')), 80);
  pepper bytea;
  limiter text;
  next_count integer;
begin
  if client_ip = '' or lower(client_ip) = 'unknown' then
    return;
  end if;

  select pepper_row.pepper
  into pepper
  from private.trial_request_ip_pepper pepper_row
  where pepper_row.singleton;

  limiter := encode(
    extensions.hmac(convert_to(client_ip, 'utf8'), pepper, 'sha256'),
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

  if next_count > 8 then
    raise exception 'trial request rate limit exceeded'
      using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function private.consume_trial_request_rate_limit(text)
  from public, anon, authenticated, service_role;
grant execute on function private.consume_trial_request_rate_limit(text)
  to lean_hub_private_owner, service_role;
alter function private.consume_trial_request_rate_limit(text)
  owner to lean_hub_private_owner;

create or replace function public.consume_trial_request_rate_limit(
  client_ip text
)
returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  select private.consume_trial_request_rate_limit(client_ip)
$$;

revoke all on function public.consume_trial_request_rate_limit(text)
  from public, anon, authenticated, service_role;
grant execute on function public.consume_trial_request_rate_limit(text)
  to service_role;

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

  if subscription.provider_subscription_id is not null
    and subscription.provider_subscription_id !~ '^internal-trial:' then
    return;
  end if;

  perform private.apply_organisation_subscription_snapshot(
    target_organisation_id,
    account.provider,
    null::text,
    null::text,
    'professional',
    'monthly',
    1,
    subscription.provider_price_id,
    'internal_trial',
    'trialing',
    coalesce(subscription.current_period_start, statement_timestamp()),
    target_period_end,
    false,
    null::timestamptz,
    null::timestamptz,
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
  actor_confirmed timestamptz;
  identity record;
  trial_id uuid;
  period_end timestamptz := statement_timestamp() + interval '30 days';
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

revoke all on function private.grant_founding_internal_trial(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.grant_founding_internal_trial(uuid, uuid)
  to lean_hub_private_owner;
-- postgres owns this function. The migration role has USAGE on schema auth
-- without GRANT OPTION, so lean_hub_private_owner cannot be given it.
alter function private.grant_founding_internal_trial(uuid, uuid)
  owner to postgres;

grant execute on function private.platform_admin_require(uuid, text)
  to lean_hub_private_owner;
grant execute on function private.record_platform_admin_access(uuid, text, text, text, uuid, jsonb)
  to lean_hub_private_owner;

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

  -- A real provider subscription, including a Stripe trial, must not raise
  -- inside webhook processing.
  if new.provider_subscription_id is not null
    and new.provider_subscription_id !~ '^internal-trial:' then
    return new;
  end if;

  if coalesce(new.site_quantity, 1) > 1 then
    new.site_quantity := 1;
  end if;

  if current_setting('leh.allow_trial_site_claim', true) = '1' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.highest_requested_site_quantity > 1 then
      new.highest_requested_site_quantity := 1;
    end if;
    return new;
  end if;

  if new.highest_requested_site_quantity > old.highest_requested_site_quantity then
    new.highest_requested_site_quantity := old.highest_requested_site_quantity;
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

create or replace function private.claim_site_quantity_increase(
  target_desired_site_quantity integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid;
  current_row public.organisation_subscriptions%rowtype;
  floor_quantity integer;
  next_highest integer;
begin
  perform set_config('leh.allow_trial_site_claim', '1', true);
  org_id := private.current_organisation_id();
  if org_id is null then
    raise exception 'Select an organisation before managing billing.'
      using errcode = '42501';
  end if;

  if not coalesce(private.current_can_manage_billing(), false) then
    raise exception 'Billing management is required to change subscribed site quantity.'
      using errcode = '42501';
  end if;

  if target_desired_site_quantity is null
    or target_desired_site_quantity <> trunc(target_desired_site_quantity)
    or target_desired_site_quantity < 1
    or target_desired_site_quantity > 500 then
    raise exception 'Desired site quantity must be a whole number between 1 and 500.'
      using errcode = '22023';
  end if;

  select *
  into current_row
  from public.organisation_subscriptions subscription
  where subscription.organisation_id = org_id
  for update;

  if current_row.id is null then
    return jsonb_build_object(
      'action', 'reject',
      'reason', 'missing_subscription',
      'message', 'This organisation does not have a billing subscription to increase.',
      'highest_requested_site_quantity', null,
      'site_quantity', null
    );
  end if;

  floor_quantity := greatest(
    coalesce(
      current_row.highest_requested_site_quantity,
      current_row.site_quantity
    ),
    current_row.site_quantity
  );

  if target_desired_site_quantity < floor_quantity then
    return jsonb_build_object(
      'action', 'noop',
      'reason', 'superseded',
      'message', 'A higher subscribed site quantity is already requested or confirmed.',
      'highest_requested_site_quantity', floor_quantity,
      'site_quantity', current_row.site_quantity
    );
  end if;

  next_highest := greatest(floor_quantity, target_desired_site_quantity);

  update public.organisation_subscriptions subscription
  set highest_requested_site_quantity = next_highest,
      updated_at = statement_timestamp()
  where subscription.id = current_row.id
    and subscription.organisation_id = org_id;

  if target_desired_site_quantity = floor_quantity
    and current_row.site_quantity >= target_desired_site_quantity then
    return jsonb_build_object(
      'action', 'noop',
      'reason', 'already_at_or_above',
      'message', 'Subscribed site quantity is already at or above the requested total.',
      'highest_requested_site_quantity', next_highest,
      'site_quantity', current_row.site_quantity
    );
  end if;

  return jsonb_build_object(
    'action', 'update',
    'reason', null,
    'message', null,
    'highest_requested_site_quantity', next_highest,
    'site_quantity', current_row.site_quantity
  );
end;
$$;

alter function private.claim_site_quantity_increase(integer)
  owner to lean_hub_private_owner;
revoke all on function private.claim_site_quantity_increase(integer)
  from public, anon, authenticated, service_role;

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

-- Per-row cost: the trigger runs only for authenticated sessions (auth.uid()
-- null returns immediately). Restrictive policies, where authenticated holds
-- the table privilege, wrap the check as (select ...) so Postgres evaluates
-- it once per statement. Future tables call private.attach_trial_read_only_guard.
create or replace function private.attach_trial_read_only_guard(target_table regclass)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  execute format(
    'drop trigger if exists trial_read_only_guard on %s',
    target_table
  );
  execute format(
    'create trigger trial_read_only_guard before insert or update or delete on %s for each row execute function private.reject_expired_internal_trial_write()',
    target_table
  );

  execute format(
    'drop policy if exists trial_read_only_block_insert on %s',
    target_table
  );
  execute format(
    'drop policy if exists trial_read_only_block_update on %s',
    target_table
  );
  execute format(
    'drop policy if exists trial_read_only_block_delete on %s',
    target_table
  );

  if pg_catalog.has_table_privilege('authenticated', target_table, 'INSERT') then
    execute format(
      'create policy trial_read_only_block_insert on %s as restrictive for insert to authenticated with check ((select not private.current_organisation_trial_writes_blocked()))',
      target_table
    );
  end if;
  if pg_catalog.has_table_privilege('authenticated', target_table, 'UPDATE') then
    execute format(
      'create policy trial_read_only_block_update on %s as restrictive for update to authenticated using ((select not private.current_organisation_trial_writes_blocked())) with check ((select not private.current_organisation_trial_writes_blocked()))',
      target_table
    );
  end if;
  if pg_catalog.has_table_privilege('authenticated', target_table, 'DELETE') then
    execute format(
      'create policy trial_read_only_block_delete on %s as restrictive for delete to authenticated using ((select not private.current_organisation_trial_writes_blocked()))',
      target_table
    );
  end if;
end;
$$;

revoke all on function private.attach_trial_read_only_guard(regclass)
  from public, anon, authenticated, service_role;
-- Postgres owns the public tables, so this helper stays invoker-owned by
-- postgres. lean_hub_private_owner cannot create triggers or policies on them.

do $guard$
declare
  target record;
begin
  for target in
    select cls.oid::regclass as table_id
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
    perform private.attach_trial_read_only_guard(target.table_id);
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
  and case
    when private.internal_trial_writes_blocked(target_organisation_id)
      then private.permission_is_trial_read(target_permission_key)
    else true
  end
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
  first_site_id uuid;
  areas_done boolean;
  areas_started boolean;
  people_done boolean;
  people_started boolean;
  first_win_done boolean;
  first_win_started boolean;
  maturity_done boolean;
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
  )
  into maturity_done;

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
      'progress', case when coalesce(maturity_done, false) then 'done' else 'not_done' end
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
    and trial_row.status in ('provisioned', 'expired', 'converted', 'rejected')
  order by trial_row.provisioned_at desc nulls last
  limit 1;

  if trial.id is null then
    return jsonb_build_object('active', false);
  end if;

  if trial.status = 'converted' and not private.internal_trial_writes_blocked(org_id) then
    return jsonb_build_object('active', false);
  end if;

  if trial.status = 'rejected' and not private.internal_trial_writes_blocked(org_id) then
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
  owner to lean_hub_private_owner;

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
      on trial.work_email_key = (
        select identity.email_key
        from private.trial_email_identity(auth_user.email) identity
      )
     and trial.status = 'requested'
    where auth_user.id = private.auth_uid()
      and auth_user.email_confirmed_at is not null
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
-- Reads auth.users. The migration role cannot grant schema auth to
-- lean_hub_private_owner, so this stays owned by postgres.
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
  owner to lean_hub_private_owner;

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
      'trials.convert',
      'trials.reject'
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
      'trials.convert',
      'trials.reject'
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
  elsif command = 'convert' then
    if trial.status not in ('provisioned', 'expired')
      or trial.organisation_id is null then
      raise exception 'only a live trial can be marked converted'
        using errcode = '22023';
    end if;
    if manual_period_end is null
      or manual_period_end <= statement_timestamp()
      or manual_period_end > statement_timestamp() + interval '366 days' then
      raise exception 'a manual paid period needs an end date'
        using errcode = '22023';
    end if;

    select billing_account.provider
    into provider_name
    from public.organisation_billing_accounts billing_account
    where billing_account.organisation_id = trial.organisation_id;

    update private.trial_requests trial_row
    set status = 'converted',
        converted_at = statement_timestamp(),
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
      manual_period_end,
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

create or replace function public.platform_admin_trial_command(
  actor_user_id uuid,
  authenticator_assurance_level text,
  request_path text,
  target_trial_id uuid,
  command text,
  extend_days integer,
  manual_period_end timestamptz default null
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
    extend_days,
    manual_period_end
  )
$$;

revoke all on function private.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function private.platform_admin_trial_command(uuid, text, text, uuid, text, integer, timestamp with time zone)
  from public, anon, authenticated, service_role;
revoke all on function public.platform_admin_trial_command(uuid, text, text, uuid, text, integer, timestamp with time zone)
  from public, anon, authenticated, service_role;

grant execute on function private.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  to service_role;
grant execute on function public.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  to service_role;
grant execute on function private.platform_admin_trial_command(uuid, text, text, uuid, text, integer, timestamp with time zone)
  to service_role;
grant execute on function public.platform_admin_trial_command(uuid, text, text, uuid, text, integer, timestamp with time zone)
  to service_role;

alter function private.platform_admin_trial_directory(uuid, text, text, text, integer, integer)
  owner to lean_hub_private_owner;
alter function private.platform_admin_trial_command(uuid, text, text, uuid, text, integer, timestamp with time zone)
  owner to lean_hub_private_owner;
