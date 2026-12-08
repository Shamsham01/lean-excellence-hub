begin;

select plan(118);

create function pg_temp.submit_trial(target_email text, target_ip text)
returns uuid
language plpgsql
as $$
begin
  perform public.consume_trial_request_rate_limit(target_ip);
  return public.submit_trial_request(
    'Alex Morgan',
    target_email,
    'Acme Foods',
    'CI Manager',
    3,
    U&'50\2013249',
    array['Actions', 'LeanAI']::text[],
    true,
    false,
    '/early-access',
    target_ip,
    'I agree',
    'form-consent-v0.1-draft',
    'terms-v0.1-draft',
    'privacy-v0.1-draft',
    null
  );
end;
$$;

grant execute on function pg_temp.submit_trial(text, text) to service_role;

create temporary table trial_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select on trial_ids to service_role;

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'd1000000-0000-4000-8000-000000000001',
  'trial-founder@acme.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
), (
  'd1000000-0000-4000-8000-000000000002',
  'trial-admin@acme.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'd2000000-0000-4000-8000-000000000001',
  'd1000000-0000-4000-8000-000000000001',
  statement_timestamp(), statement_timestamp()
);

insert into private.platform_admins (auth_user_id, label)
values (
  'd1000000-0000-4000-8000-000000000002',
  'Trial test admin'
);

select ok(
  not has_function_privilege(
    'anon',
    'public.submit_trial_request(text,text,text,text,integer,text,text[],boolean,boolean,text,text,text,text,text,text,text)',
    'EXECUTE'
  ),
  'anon cannot execute submit_trial_request'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'public.submit_trial_request(text,text,text,text,integer,text,text[],boolean,boolean,text,text,text,text,text,text,text)',
    'EXECUTE'
  ),
  'authenticated cannot execute submit_trial_request'
);

select ok(
  not has_function_privilege(
    'anon',
    'public.platform_admin_trial_directory(uuid,text,text,text,integer,integer)',
    'EXECUTE'
  ),
  'anon cannot execute the trial directory'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'public.platform_admin_trial_directory(uuid,text,text,text,integer,integer)',
    'EXECUTE'
  ),
  'authenticated cannot execute the trial directory'
);

select ok(
  not has_function_privilege(
    'anon',
    'public.platform_admin_trial_command(uuid,text,text,uuid,text,integer,timestamp with time zone)',
    'EXECUTE'
  ),
  'anon cannot execute trial commands'
);

select ok(
  has_function_privilege(
    'service_role',
    'public.submit_trial_request(text,text,text,text,integer,text,text[],boolean,boolean,text,text,text,text,text,text,text)',
    'EXECUTE'
  ),
  'the server role can execute submit_trial_request'
);

set local role anon;
select throws_ok(
  'select count(*) from private.trial_requests',
  '42501',
  'permission denied for schema private',
  'anon cannot read trial requests'
);
reset role;

set local role authenticated;
select throws_ok(
  'select count(*) from private.trial_requests',
  '42501',
  'permission denied for table trial_requests',
  'authenticated cannot read trial requests'
);
reset role;

set local role service_role;

select lives_ok(
  $$select pg_temp.submit_trial('trial-founder@acme.test', '198.51.100.10')$$,
  'a trial request is stored'
);

reset role;

select ok(
  exists (
    select 1
    from pg_catalog.pg_locks lock_row
    where lock_row.locktype = 'advisory'
      and lock_row.classid = pg_catalog.hashtext('leh-trial-domain')::oid
      and lock_row.objid = pg_catalog.hashtext('acme.test')::oid
      and lock_row.objsubid = 2
      and lock_row.granted
  ),
  'a trial request holds an advisory lock on the normalised domain'
);

select is(
  (
    select ci_areas
    from private.trial_requests
    where work_email = 'trial-founder@acme.test'
  ),
  array['Actions', 'LeanAI']::text[],
  'CI areas are stored with the trial request'
);

insert into trial_ids (key, id)
select 'founder', trial.id
from private.trial_requests trial
where trial.work_email = 'trial-founder@acme.test';

set local role service_role;

select lives_ok(
  $$select pg_temp.submit_trial('other@acme.test', '198.51.100.11')$$,
  'a second address on a new domain can request a trial before anyone is provisioned'
);

select throws_ok(
  $$select pg_temp.submit_trial('trial-founder@acme.test', '198.51.100.12')$$,
  '23505',
  'a trial is already registered for this email',
  'a repeated request does not create another row'
);

select throws_ok(
  $$select pg_temp.submit_trial('trial-founder+tag@acme.test', '198.51.100.19')$$,
  '23505',
  'a trial is already registered for this email',
  'a plus-tag on the same mailbox does not create another request'
);

reset role;

select is(
  (select email_key from private.trial_email_identity('A.B+tag@gmail.com')),
  'ab@gmail.com',
  'gmail dots, plus tags and googlemail collapse to one mailbox key'
);

select is(
  (select email_key from private.trial_email_identity('ab@googlemail.com')),
  'ab@gmail.com',
  'googlemail.com is the same mailbox key as gmail.com'
);

select is(
  (select domain_key from private.trial_email_identity('person@mail.acme.co.uk.')),
  'acme.co.uk',
  'the domain key is the registrable domain, without a trailing dot'
);

select is(
  (select domain_key from private.trial_email_identity('lead@mail.clinic.nhs.uk')),
  'clinic.nhs.uk',
  'an NHS mailbox uses the trust domain, not nhs.uk'
);

select is(
  (select domain_key from private.trial_email_identity('lead@other.nhs.uk')),
  'other.nhs.uk',
  'a second NHS organisation does not share the first trust domain'
);

select is(
  (select domain_key from private.trial_email_identity('head@primary.school.sch.uk')),
  'school.sch.uk',
  'a school mailbox uses the school domain, not sch.uk'
);

select is(
  (select email_key from private.trial_email_identity('Person+Tag@clinic.nhs.uk')),
  'person@clinic.nhs.uk',
  'a plus-tag is stripped before a corporate mailbox is matched'
);

select is(
  (select domain_key from private.trial_email_identity('one+tag@outlook.com')),
  null,
  'a shared consumer provider stays per address'
);

select is(
  private.trial_london_day_end('2026-01-15 15:00:00+00'::timestamptz),
  '2026-01-16 00:00:00+00'::timestamptz,
  'a winter instant ends at the next London midnight'
);

select is(
  private.trial_london_day_end('2026-07-15 15:00:00+00'::timestamptz),
  '2026-07-15 23:00:00+00'::timestamptz,
  'a summer instant ends at London midnight'
);

select is(
  private.trial_london_day_end('2026-07-15 23:00:00+00'::timestamptz),
  '2026-07-15 23:00:00+00'::timestamptz,
  'London midnight is already an end-of-day boundary'
);

select is(
  private.trial_london_day_end('2026-03-29 00:30:00+00'::timestamptz),
  '2026-03-29 23:00:00+00'::timestamptz,
  'the spring-forward London day ends at the next midnight'
);

select is(
  private.trial_london_day_end('2026-10-25 00:30:00+00'::timestamptz),
  '2026-10-26 00:00:00+00'::timestamptz,
  'the autumn clock change still ends on the London civil day'
);

select is(
  (select email_domain from private.trial_email_identity('user@bücher.example')),
  'xn--bcher-kva.example',
  'international domain labels are stored as punycode'
);

set local role service_role;

select lives_ok(
  $$select pg_temp.submit_trial('one@gmail.com', '198.51.100.13')$$,
  'a shared inbox can request a trial'
);

select lives_ok(
  $$select pg_temp.submit_trial('two@gmail.com', '198.51.100.14')$$,
  'a second shared inbox is not blocked by the domain'
);

select lives_ok(
  $$
  do $do$
  begin
    for index in 1..8 loop
      perform pg_temp.submit_trial(
        'rate-' || index || '@gmail.com',
        '203.0.113.77'
      );
    end loop;
  end
  $do$;
  $$,
  'eight trial requests from one address are accepted'
);

select throws_ok(
  $$select pg_temp.submit_trial('rate-9@gmail.com', '203.0.113.77')$$,
  'P0001',
  'trial request rate limit exceeded',
  'the ninth trial request from one address is refused'
);

reset role;

select lives_ok(
  $$select public.prepare_founding_signup_binding('trial-founder@acme.test')$$,
  'trial founder can prepare a signup binding'
);

select ok(
  public.finalise_founding_signup(
    (
      select binding.id
      from public.founding_signup_bindings binding
      where binding.canonical_email = 'trial-founder@acme.test'
      order by binding.created_at desc
      limit 1
    ),
    'd1000000-0000-4000-8000-000000000001'
  ),
  'trial founder can found an organisation'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select lives_ok(
  $$select public.create_founding_organisation(
    'Trial Org', 'GB', 'en-GB', 'Europe/London', 'GBP', 'Trial Site', 4, 'fake', 'not_sure'
  )$$,
  'a matching trial request provisions the organisation'
);

select is(
  (select status from public.organisations where name = 'Trial Org'),
  'active',
  'a provisioned trial organisation is active'
);

select is(
  (
    select subscription.billing_state
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  'trialing',
  'the internal trial uses the trialing billing state'
);

select is(
  (
    select subscription.plan_code
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  'professional',
  'the trial grants Professional access'
);

select is(
  (
    select subscription.site_quantity
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  1,
  'the trial is limited to one site even if founding asked for more'
);

reset role;

select is(
  (
    select count(*)
    from private.trial_requests
    where work_email = 'trial-founder@acme.test'
      and status = 'provisioned'
  ),
  1::bigint,
  'founding provisions the matching trial request'
);

select ok(
  (
    select expires_at
    from private.trial_requests
    where work_email = 'trial-founder@acme.test'
      and status = 'provisioned'
  ) > statement_timestamp() + interval '29 days',
  'the trial lasts 30 days'
);

select is(
  (
    select expires_at = private.trial_london_day_end(expires_at)
    from private.trial_requests
    where work_email = 'trial-founder@acme.test'
      and status = 'provisioned'
  ),
  true,
  'a granted trial ends at the end of a London day'
);

select is(
  private.organisation_ai_credit_allowance_for_period(
    (select id from public.organisations where name = 'Trial Org')
  ),
  30000::bigint,
  'trial LeanAI allowance is the essentials pool'
);

select is(
  (
    select settings.credit_policy_enforced
    from public.organisation_ai_settings settings
    join public.organisations organisation
      on organisation.id = settings.organisation_id
    where organisation.name = 'Trial Org'
  ),
  true,
  'trial LeanAI credit policy is enforced'
);

select is(
  (
    select account.provider_customer_id
    from public.organisation_billing_accounts account
    join public.organisations organisation
      on organisation.id = account.organisation_id
    where organisation.name = 'Trial Org'
  ),
  null,
  'a trial does not store a synthetic provider customer id'
);

select is(
  (
    select subscription.provider_subscription_id
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  null,
  'a trial does not store a synthetic provider subscription id'
);

select is(
  (
    select subscription.last_provider_event_at
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  null,
  'a synthetic trial does not advance the provider event watermark'
);

select throws_ok(
  $$
    update private.trial_requests
    set status = 'provisioned',
        user_id = 'd1000000-0000-4000-8000-000000000001',
        organisation_id = (select id from public.organisations where name = 'Trial Org'),
        provisioned_at = statement_timestamp(),
        expires_at = statement_timestamp() + interval '30 days'
    where work_email = 'other@acme.test'
  $$,
  '23505',
  'duplicate key value violates unique constraint "trial_requests_domain_key"',
  'a corporate domain can be provisioned only once'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select ok(
  (public.get_current_organisation_trial() ->> 'active')::boolean,
  'the signed-in founder can read the current trial'
);

select ok(
  (public.get_current_organisation_trial() ->> 'readOnly')::boolean is false,
  'a live trial is not read-only'
);

reset role;
select set_config('request.jwt.claims', '{}', true);
set local role service_role;

select lives_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'extend',
    10
  )$$,
  'a platform admin can extend a trial'
);

reset role;

select ok(
  (
    select expires_at
    from private.trial_requests
    where work_email = 'trial-founder@acme.test'
      and status = 'provisioned'
  ) > statement_timestamp() + interval '39 days',
  'extend adds days onto the trial'
);

select is(
  (
    select subscription.last_provider_event_at
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  null,
  'extending a trial does not move the provider event watermark'
);

reset role;
select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select is(
  (public.claim_site_quantity_increase(2) ->> 'action'),
  'update',
  'a trial organisation can claim a higher site quantity for checkout'
);

select is(
  (
    select subscription.site_quantity
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  1,
  'the checkout claim does not raise the live site quantity'
);

select throws_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, null, %L, %L, %L)',
    (select id from public.organisations where name = 'Trial Org'),
    'trial-site-2',
    'Second site',
    'site'
  ),
  'P0001',
  'site quantity is already at the paid subscription limit',
  'a second site is blocked during the trial'
);

select lives_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, %L::uuid, %L, %L, %L)',
    (select id from public.organisations where name = 'Trial Org'),
    (
      select unit.id
      from public.organisation_units unit
      join public.organisations organisation
        on organisation.id = unit.organisation_id
      where organisation.name = 'Trial Org'
        and unit.parent_unit_id is null
    ),
    'trial-area',
    'Packing',
    'area'
  ),
  'an area can be created during the trial'
);

reset role;
select set_config('request.jwt.claims', '{}', true);
set local role service_role;

select lives_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'expire',
    null
  )$$,
  'a platform admin can expire a trial now'
);

reset role;
select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select is(
  (select name from public.organisations where name = 'Trial Org'),
  'Trial Org',
  'an expired trial can still read organisation data'
);

select ok(
  (public.get_current_organisation_trial() ->> 'readOnly')::boolean,
  'expiry is read-only at request time'
);

select throws_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, %L::uuid, %L, %L, %L)',
    (select id from public.organisations where name = 'Trial Org'),
    (
      select unit.id
      from public.organisation_units unit
      join public.organisations organisation
        on organisation.id = unit.organisation_id
      where organisation.name = 'Trial Org'
        and unit.parent_unit_id is null
    ),
    'trial-area-expired',
    'Dispatch',
    'area'
  ),
  '42501',
  'unit creation is not authorised',
  'writes are blocked when the trial has expired'
);

reset role;

select throws_ok(
  $$update public.organisations set name = name where name = 'Trial Org'$$,
  '42501',
  'trial has expired; the organisation is read-only until a subscription is paid',
  'the read-only trigger blocks organisation updates after expiry'
);

select set_config('request.jwt.claims', '{}', true);
set local role service_role;

select throws_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'convert',
    null,
    null
  )$$,
  '22023',
  'a manual paid period needs an end date',
  'convert without an end date is rejected'
);

select lives_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'convert',
    null,
    statement_timestamp() + interval '30 days'
  )$$,
  'a platform admin can mark a trial converted'
);

select throws_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'convert',
    null,
    statement_timestamp() + interval '400 days'
  )$$,
  '22023',
  'a manual paid period needs an end date',
  'convert refuses a manual period beyond 366 days'
);

select throws_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'convert',
    null,
    statement_timestamp() + interval '1 day'
  )$$,
  '22023',
  'a manual paid period cannot be shortened',
  'convert does not shorten an existing manual paid period'
);

select ok(
  (
    public.platform_admin_trial_directory(
      'd1000000-0000-4000-8000-000000000002',
      'aal2',
      '/org_admin/trials',
      'converted',
      50,
      0
    ) ->> 'rows'
  ) like '%trial-founder@acme.test%',
  'the platform admin directory lists the converted trial'
);

reset role;

select ok(
  (
    select (event.detail ->> 'manual_period_end')::timestamptz = trial.expires_at
      and trial.expires_at = private.trial_london_day_end(trial.expires_at)
    from private.platform_admin_access_events event
    join private.trial_requests trial
      on trial.work_email = 'trial-founder@acme.test'
    where event.action = 'trials.convert'
    order by event.occurred_at, event.id
    limit 1
  ),
  'the convert audit stores the snapped London end of day'
);

select is(
  (
    select count(*)
    from private.platform_admin_access_events event
    where event.action = 'trials.read'
      and event.outcome = 'allowed'
  ),
  1::bigint,
  'reading the trial directory is audited'
);

select is(
  (
    select count(*)
    from private.platform_admin_access_events event
    where event.action in ('trials.extend', 'trials.expire', 'trials.convert')
      and event.outcome = 'allowed'
  ),
  3::bigint,
  'extend, expire and convert are audited'
);

reset role;
select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select lives_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, %L::uuid, %L, %L, %L)',
    (select id from public.organisations where name = 'Trial Org'),
    (
      select unit.id
      from public.organisation_units unit
      join public.organisations organisation
        on organisation.id = unit.organisation_id
      where organisation.name = 'Trial Org'
        and unit.parent_unit_id is null
    ),
    'trial-area-paid',
    'Goods in',
    'area'
  ),
  'a paid conversion lifts the read-only lock'
);

reset role;

update public.organisation_subscriptions subscription
set current_period_start = statement_timestamp() - interval '2 days',
    current_period_end = statement_timestamp() - interval '1 minute'
from public.organisations organisation
where organisation.id = subscription.organisation_id
  and organisation.name = 'Trial Org';

select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select throws_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, %L::uuid, %L, %L, %L)',
    (select id from public.organisations where name = 'Trial Org'),
    (
      select unit.id
      from public.organisation_units unit
      join public.organisations organisation
        on organisation.id = unit.organisation_id
      where organisation.name = 'Trial Org'
        and unit.parent_unit_id is null
    ),
    'trial-area-lapsed',
    'Lapsed area',
    'area'
  ),
  '42501',
  'unit creation is not authorised',
  'a manual paid period becomes read-only after its end date'
);

reset role;
select set_config('request.jwt.claims', '{}', true);

select lives_ok(
  $$select private.sweep_expired_internal_trials()$$,
  'the expiry sweep runs when a manual paid period has lapsed'
);

select is(
  (
    select subscription.billing_state
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  'suspended',
  'the expiry sweep moves a lapsed manual paid period off active'
);

select set_config('request.jwt.claims', '{}', true);
set local role service_role;

select lives_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'convert',
    null,
    statement_timestamp() + interval '20 days'
  )$$,
  'a manual invoice can be renewed after the paid period ends'
);

reset role;
select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select lives_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, %L::uuid, %L, %L, %L)',
    (select id from public.organisations where name = 'Trial Org'),
    (
      select unit.id
      from public.organisation_units unit
      join public.organisations organisation
        on organisation.id = unit.organisation_id
      where organisation.name = 'Trial Org'
        and unit.parent_unit_id is null
    ),
    'trial-area-renewed',
    'Renewed area',
    'area'
  ),
  'a manual invoice renewal clears read-only'
);

select is(
  (public.get_current_organisation_trial() ->> 'active')::boolean,
  false,
  'the member trial state clears read-only after a manual renewal'
);

reset role;

select is(
  public.apply_organisation_subscription_snapshot(
    (select id from public.organisations where name = 'Trial Org'),
    'fake',
    'cus_x',
    'sub_x',
    'professional',
    'monthly',
    1,
    'price_fake_professional_monthly',
    'active',
    'active',
    statement_timestamp() - interval '1 day',
    statement_timestamp() + interval '30 days',
    false,
    statement_timestamp() - interval '2 days'
  ),
  'applied',
  'an earlier provider event still applies after a synthetic trial command'
);

select is(
  (
    select account.provider_customer_id
    from public.organisation_billing_accounts account
    join public.organisations organisation
      on organisation.id = account.organisation_id
    where organisation.name = 'Trial Org'
  ),
  'cus_x',
  'checkout binds the real provider customer id'
);

select is(
  (
    select subscription.provider_subscription_id
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  'sub_x',
  'the webhook stores the real provider subscription id'
);

set local role service_role;

select throws_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'convert',
    null,
    statement_timestamp() + interval '40 days'
  )$$,
  '22023',
  'a provider subscription already covers this organisation',
  'convert refuses when a real subscription exists'
);

reset role;

select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

select lives_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, %L::uuid, %L, %L, %L)',
    (select id from public.organisations where name = 'Trial Org'),
    (
      select unit.id
      from public.organisation_units unit
      join public.organisations organisation
        on organisation.id = unit.organisation_id
      where organisation.name = 'Trial Org'
        and unit.parent_unit_id is null
    ),
    'trial-area-webhook',
    'Webhook area',
    'area'
  ),
  'a paid webhook lifts the read-only lock'
);

reset role;

update public.organisation_subscriptions subscription
set provider_subscription_id = 'sub_stripe_trial',
    billing_state = 'trialing',
    site_quantity = 3
from public.organisations organisation
where organisation.id = subscription.organisation_id
  and organisation.name = 'Trial Org';

select is(
  (
    select subscription.site_quantity
    from public.organisation_subscriptions subscription
    join public.organisations organisation
      on organisation.id = subscription.organisation_id
    where organisation.name = 'Trial Org'
  ),
  3,
  'a real trialing subscription can record more than one site'
);

select is(
  (
    select count(*)
    from pg_policies policy
    where policy.schemaname = 'public'
      and policy.tablename = 'gemba_walk_observations'
      and policy.policyname like 'trial_read_only_block_%'
  ),
  0::bigint,
  'tables without an authenticated write grant get no trial read-only policy'
);

select ok(
  not exists (
    select 1
    from pg_class relation
    join pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname = 'public'
      and relation.relkind = 'r'
      and relation.relrowsecurity
      and exists (
        select 1
        from pg_attribute attribute
        where attribute.attrelid = relation.oid
          and attribute.attname = 'organisation_id'
          and not attribute.attisdropped
          and attribute.atttypid = 'uuid'::regtype
      )
      and relation.relname not in (
        'security_audit_events',
        'billing_webhook_events',
        'organisation_subscriptions',
        'organisation_billing_accounts'
      )
      and relation.relname not like 'notification%'
      and relation.relname not like 'in\_app%' escape '\'
      and not exists (
        select 1
        from pg_trigger guard
        where guard.tgrelid = relation.oid
          and guard.tgname = 'trial_read_only_guard'
          and not guard.tgisinternal
      )
  ),
  'every organisation-scoped RLS table has the trial read-only trigger, except the allowlist'
);

select is(
  private.internal_trial_writes_blocked(
    '00000000-0000-4000-8000-000000000099'::uuid
  ),
  false,
  'an organisation without a trial is not write-blocked'
);

select lives_ok(
  $$select public.consume_trial_request_rate_limit('unknown')$$,
  'an unknown address does not use a shared rate-limit bucket'
);

select is(
  (
    select count(*)
    from private.trial_request_rate_limits
    where limiter_key = 'unknown'
  ),
  0::bigint,
  'unknown addresses are not stored as one bucket'
);

select is(
  private.sweep_expired_internal_trials(),
  0,
  'the expiry sweep is idempotent when nothing is due'
);

select ok(
  exists (
    select 1
    from pg_catalog.pg_trigger guard
    where guard.tgrelid = 'public.organisations'::regclass
      and guard.tgname = 'trial_read_only_guard'
      and not guard.tgisinternal
  ),
  'public.organisations writes are covered by the trial read-only trigger'
);

set local role service_role;

select lives_ok(
  $$select pg_temp.submit_trial('release-me@other.test', '198.51.100.80')$$,
  'a fresh address can request a trial'
);

reset role;

insert into trial_ids (key, id)
select 'release', id
from private.trial_requests
where work_email = 'release-me@other.test';

set local role service_role;

select lives_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'release'),
    'reject',
    null,
    null
  )$$,
  'a platform admin can reject a request'
);

reset role;

select is(
  (
    select status
    from private.trial_requests
    where work_email = 'release-me@other.test'
  ),
  'rejected',
  'reject marks the request rejected'
);

select is(
  (
    select count(*)
    from private.platform_admin_access_events event
    where event.action = 'trials.reject'
      and event.outcome = 'allowed'
  ),
  1::bigint,
  'reject is audited'
);

select ok(
  (
    select bool_and(proc.proowner = 'lean_hub_private_owner'::regrole)
    from pg_catalog.pg_proc proc
    join pg_catalog.pg_namespace namespace
      on namespace.oid = proc.pronamespace
    where namespace.nspname = 'private'
      and proc.proname in (
        'trial_ci_areas_valid',
        'internal_trial_leanai_credit_cap',
        'permission_is_trial_read',
        'trial_days_left',
        'trial_london_day_end',
        'trial_acquire_domain_lock'
      )
  ),
  'trial helper functions are owned by lean_hub_private_owner'
);

select ok(
  not pg_catalog.has_function_privilege(
    'lean_hub_private_owner',
    'private.invoke_internal_trial_expiry_sweeper()',
    'EXECUTE'
  ),
  'the trial cron entry point is not executable by lean_hub_private_owner'
);

select ok(
  not pg_catalog.has_function_privilege(
    'anon',
    'private.trial_london_day_end(timestamptz)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'public',
    'private.trial_london_day_end(timestamptz)',
    'EXECUTE'
  ),
  'new trial helpers are not executable by anon or PUBLIC'
);

select ok(
  (
    select pg_catalog.strpos(
        definition,
        'not private.permission_is_trial_read(target_permission_key)'
      ) > 0
      and pg_catalog.strpos(
        definition,
        'not private.permission_is_trial_read(target_permission_key)'
      ) < pg_catalog.strpos(
        definition,
        'private.internal_trial_writes_blocked(target_organisation_id)'
      )
    from (
      select pg_catalog.pg_get_functiondef(
        'private.has_scoped_permission(uuid,text,uuid,uuid)'::regprocedure
      ) as definition
    ) source
  ),
  'a trial read is checked before the write-block lookup'
);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
) values (
  'd1000000-0000-4000-8000-000000000003',
  'grant-lock@lockdomain.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

select is(
  private.grant_founding_internal_trial(
    '00000000-0000-4000-8000-000000000099'::uuid,
    'd1000000-0000-4000-8000-000000000003'
  ),
  false,
  'grant returns false when no trial request matches'
);

select ok(
  exists (
    select 1
    from pg_catalog.pg_locks lock_row
    where lock_row.locktype = 'advisory'
      and lock_row.classid = pg_catalog.hashtext('leh-trial-domain')::oid
      and lock_row.objid = pg_catalog.hashtext('lockdomain.test')::oid
      and lock_row.objsubid = 2
      and lock_row.granted
  ),
  'the grant path takes an advisory lock on the normalised domain'
);

select ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'public.record_trial_owner_notification(uuid, text, integer)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'public.record_trial_owner_notification(uuid, text, integer)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated',
    'public.record_trial_owner_notification(uuid, text, integer)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'public',
    'public.record_trial_owner_notification(uuid, text, integer)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'private.record_trial_owner_notification(uuid, text, integer)',
    'EXECUTE'
  ),
  'record_trial_owner_notification is executable by service_role only'
);

set local role service_role;

select throws_ok(
  $$select public.record_trial_owner_notification(
    '00000000-0000-4000-8000-000000000099'::uuid,
    'sent',
    null
  )$$,
  'P0002',
  'trial request was not found',
  'an unknown trial id is refused'
);

select throws_ok(
  $$select public.record_trial_owner_notification(
    (select id from trial_ids where key = 'founder'),
    'maybe',
    null
  )$$,
  '22023',
  'trial notification status is invalid',
  'an unknown notification status is refused'
);

select throws_ok(
  $$select public.record_trial_owner_notification(
    (select id from trial_ids where key = 'founder'),
    'sent',
    500
  )$$,
  '22023',
  'trial notification status is invalid',
  'an HTTP status is only stored for a failure'
);

select lives_ok(
  $$select public.record_trial_owner_notification(
    (select id from trial_ids where key = 'founder'),
    'failed',
    502
  )$$,
  'a failure can be recorded'
);

reset role;

select is(
  (
    select owner_notify_status
    from private.trial_requests
    where id = (select id from trial_ids where key = 'founder')
  ),
  'failed',
  'the recorded failure is stored'
);

set local role service_role;

select lives_ok(
  $$select public.record_trial_owner_notification(
    (select id from trial_ids where key = 'founder'),
    'sent',
    null
  )$$,
  'a later success replaces a failure'
);

reset role;

select is(
  (
    select owner_notify_status
    from private.trial_requests
    where id = (select id from trial_ids where key = 'founder')
  ),
  'sent',
  'sent is stored after a failure'
);

set local role service_role;

select lives_ok(
  $$select public.record_trial_owner_notification(
    (select id from trial_ids where key = 'founder'),
    'failed',
    500
  )$$,
  'a later failure is accepted without changing sent'
);

reset role;

select is(
  (
    select owner_notify_status
    from private.trial_requests
    where id = (select id from trial_ids where key = 'founder')
  ),
  'sent',
  'a later failure does not overwrite sent'
);

select is(
  (
    select owner_notify_http_status
    from private.trial_requests
    where id = (select id from trial_ids where key = 'founder')
  ),
  null::integer,
  'a later failure does not store an HTTP status over sent'
);

select ok(
  pg_catalog.has_function_privilege(
    'service_role',
    'public.consume_trial_request_rate_limit(text, text)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'public.consume_trial_request_rate_limit(text, text)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'authenticated',
    'public.consume_trial_request_rate_limit(text, text)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'public',
    'public.consume_trial_request_rate_limit(text, text)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'anon',
    'private.consume_trial_rate_bucket(text, integer)',
    'EXECUTE'
  )
  and not pg_catalog.has_function_privilege(
    'public',
    'private.consume_trial_rate_bucket(text, integer)',
    'EXECUTE'
  ),
  'the email and domain limiter is executable by service_role only'
);

set local role service_role;

select lives_ok(
  $$
  do $do$
  begin
    for index in 1..8 loop
      perform public.consume_trial_request_rate_limit(
        'unknown',
        'person@emaillimit.test'
      );
    end loop;
  end
  $do$;
  $$,
  'eight attempts for one email are accepted when the address is unknown'
);

select throws_ok(
  $$select public.consume_trial_request_rate_limit(
    'unknown',
    'person@emaillimit.test'
  )$$,
  'P0001',
  'trial request rate limit exceeded',
  'the ninth email attempt is refused when the address is unknown'
);

select throws_ok(
  $$select public.consume_trial_request_rate_limit(
    '',
    'other@emaillimit.test'
  )$$,
  'P0001',
  'trial request rate limit exceeded',
  'the domain limiter still applies when the address is missing'
);

select lives_ok(
  $$select public.consume_trial_request_rate_limit(
    'unknown',
    'person@other-limit.test'
  )$$,
  'a different domain is not blocked by the missing address'
);

select lives_ok(
  $$
  do $do$
  begin
    for index in 1..8 loop
      perform public.consume_trial_request_rate_limit(
        'unknown',
        'shared' || index || '@gmail.com'
      );
    end loop;
  end
  $do$;
  $$,
  'shared inboxes do not share a domain rate-limit bucket'
);

reset role;

select ok(
  not exists (
    select 1
    from private.trial_request_rate_limits limiter
    where limiter.limiter_key = 'unknown'
      or limiter.limiter_key ilike '%emaillimit%'
      or limiter.limiter_key ilike '%gmail%'
  ),
  'unknown addresses and emails are not stored as raw limiter keys'
);

select * from finish();
rollback;
