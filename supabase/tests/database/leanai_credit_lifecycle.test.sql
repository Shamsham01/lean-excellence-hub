begin;

select plan(13);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values
(
  'b2500000-0000-4000-8000-000000000001',
  'credit@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table credit_ids (key text primary key, id uuid not null) on commit drop;
grant select, insert on credit_ids to authenticated;

insert into credit_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'b2500000-0000-4000-8000-000000000001',
    'credit-org',
    'Credit Test Org'
  )
);

select public.apply_organisation_subscription_snapshot(
  (select id from credit_ids where key = 'organisation'),
  'fake', 'cus_credit', 'sub_credit', 'essentials', 'monthly', 2,
  'price_fake_credit', 'active', 'active',
  statement_timestamp(), statement_timestamp() + interval '30 days',
  false, timestamptz '2026-11-08 14:10:00+00'
);

insert into public.organisation_ai_settings (
  organisation_id,
  ai_enabled,
  credit_policy_enforced
)
values (
  (select id from credit_ids where key = 'organisation'),
  true,
  true
)
on conflict (organisation_id) do update
set credit_policy_enforced = true,
    ai_enabled = true;

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'b2510000-0000-4000-8000-000000000001',
  'b2500000-0000-4000-8000-000000000001',
  statement_timestamp(),
  statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"b2500000-0000-4000-8000-000000000001","role":"authenticated","session_id":"b2510000-0000-4000-8000-000000000001","email":"credit@example.test"}',
  true
);
set local role authenticated;
select ok(
  public.switch_organisation((select id from credit_ids where key = 'organisation')),
  'owner selects organisation for credit test'
);

reset role;

select ok(
  private.ai_credit_try_reserve(
    'b2520000-0000-4000-8000-000000000001'::uuid,
    'credit-test-reserve-1',
    100::bigint,
    null::jsonb
  ),
  'reserve succeeds under enforced policy with headroom'
);

select ok(
  private.ai_credit_try_reserve(
    'b2520000-0000-4000-8000-000000000001'::uuid,
    'credit-test-reserve-1',
    100::bigint,
    null::jsonb
  ),
  'idempotent reserve for the same run and key'
);

select throws_ok(
  $$
    select private.ai_credit_try_reserve(
      gen_random_uuid(),
      'credit-test-over-allowance',
      1000000
    );
  $$,
  '42501',
  'leanai credit allowance exceeded for this period',
  'reserve rejects over-allowance when enforced'
);

select ok(
  private.ai_credit_try_reserve(
    'b2520000-0000-4000-8000-000000000010'::uuid,
    'credit-test-reserve-settle',
    100::bigint,
    null::jsonb
  ),
  'reserve for settle path'
);

select lives_ok(
  $$ select private.ai_credit_settle('b2520000-0000-4000-8000-000000000010'::uuid, 40) $$,
  'settle consumes reserved credits once'
);

select lives_ok(
  $$ select private.ai_credit_settle('b2520000-0000-4000-8000-000000000010'::uuid, 40) $$,
  'idempotent settle does not double-charge'
);

select lives_ok(
  $$ select private.ai_credit_release(gen_random_uuid()) $$,
  'release on unknown reservation is a no-op'
);

select throws_ok(
  $$
    select private.ai_credit_try_reserve(
      gen_random_uuid(),
      'credit-test-second-reserve',
      1000000
    );
  $$,
  '42501',
  'leanai credit allowance exceeded for this period',
  'second reserve in same period fails after first reservation'
);

select ok(
  exists (
    select 1
    from public.organisation_ai_credit_reservations reservation
    where reservation.organisation_id = (select id from credit_ids where key = 'organisation')
      and reservation.idempotency_key = 'credit-test-reserve-1'
      and reservation.status = 'reserved'
  ),
  'direct reserve row remains reserved before settle'
);

select ok(
  private.ai_credit_try_reserve(
    'b2520000-0000-4000-8000-000000000020'::uuid,
    'credit-clamp-reserve',
    4::bigint,
    null::jsonb
  ),
  'reserve small budget for clamp'
);

select lives_ok(
  $$ select private.ai_credit_settle('b2520000-0000-4000-8000-000000000020'::uuid, 500) $$,
  'settle counts actual cost above the reserve'
);

select is(
  (
    select customer_settled_credits
    from public.organisation_ai_credit_reservations
    where ai_run_id = 'b2520000-0000-4000-8000-000000000020'::uuid
  ),
  500::bigint,
  'customer settled credits count the full overrun'
);

select * from finish();
rollback;
