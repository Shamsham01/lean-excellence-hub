begin;

select plan(43);

create function pg_temp.submit_trial(target_email text, target_ip text)
returns uuid
language plpgsql
as $$
begin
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
    'public.platform_admin_trial_command(uuid,text,text,uuid,text,integer)',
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

select throws_ok(
  $$select pg_temp.submit_trial('other@acme.test', '198.51.100.11')$$,
  '23505',
  'a trial is already registered for this email domain',
  'one corporate domain gets one trial'
);

select throws_ok(
  $$select pg_temp.submit_trial('trial-founder@acme.test', '198.51.100.12')$$,
  '23505',
  'a trial is already registered for this email',
  'one email gets one trial'
);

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
    select status
    from private.trial_requests
    where work_email = 'trial-founder@acme.test'
  ),
  'provisioned',
  'founding provisions the matching trial request'
);

select ok(
  (
    select expires_at
    from private.trial_requests
    where work_email = 'trial-founder@acme.test'
  ) > statement_timestamp() + interval '29 days',
  'the trial lasts 30 days'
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
  ) > statement_timestamp() + interval '39 days',
  'extend adds days onto the trial'
);

reset role;
select set_config(
  'request.jwt.claims',
  '{"sub":"d1000000-0000-4000-8000-000000000001","role":"authenticated","session_id":"d2000000-0000-4000-8000-000000000001","email":"trial-founder@acme.test"}',
  true
);
set local role authenticated;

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

select lives_ok(
  $$select public.platform_admin_trial_command(
    'd1000000-0000-4000-8000-000000000002',
    'aal2',
    '/org_admin/trials',
    (select id from trial_ids where key = 'founder'),
    'convert',
    null
  )$$,
  'a platform admin can mark a trial converted'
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

select * from finish();
rollback;
