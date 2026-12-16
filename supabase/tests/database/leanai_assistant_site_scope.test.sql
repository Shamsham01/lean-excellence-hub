-- LeanAI workspace assistant conversations must be scoped to the active site.
--
-- Regression: a Coach/assistant session created without site_unit_id was shared
-- by every site in the organisation, so switching site re-opened another site's
-- thread. create_ai_coach_session already accepts target_site_unit_id; this test
-- locks in that the RPC keys sessions per site and reports the binding back.

begin;

select plan(8);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'c1960000-0000-4000-8000-000000000001',
  'leanai-site-scope@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table leanai_site_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on leanai_site_ids to authenticated, lean_hub_private_owner;

insert into leanai_site_ids (key, id)
select 'organisation', private.provision_organisation(
  'c1960000-0000-4000-8000-000000000001',
  'leanai-site-scope-org',
  'Harbourfield Foods Group'
);

insert into leanai_site_ids (key, id)
values
  ('site_harbourfield', gen_random_uuid()),
  ('site_deserts', gen_random_uuid());

insert into public.organisation_units (
  id, organisation_id, code, name, unit_type, status
)
select
  ids.id,
  (select id from leanai_site_ids where key = 'organisation'),
  case ids.key
    when 'site_harbourfield' then 'harbourfield'
    else 'deserts-deluxe'
  end,
  case ids.key
    when 'site_harbourfield' then 'Harbourfield Foods Group'
    else 'Deserts Deluxe LTD'
  end,
  'site',
  'active'
from leanai_site_ids ids
where ids.key in ('site_harbourfield', 'site_deserts');

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'c1961000-0000-4000-8000-000000000001',
  'c1960000-0000-4000-8000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"c1960000-0000-4000-8000-000000000001","role":"authenticated","session_id":"c1961000-0000-4000-8000-000000000001","email":"leanai-site-scope@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation(
    (select id from leanai_site_ids where key = 'organisation')
  ),
  'member selects the Harbourfield organisation'
);

select lives_ok(
  $$select public.update_organisation_ai_settings(true, 100000)$$,
  'owner enables organisation AI'
);

insert into leanai_site_ids (key, id)
select 'session_harbourfield', public.create_ai_coach_session(
  'platform',
  'workspace_assistant',
  (select id from leanai_site_ids where key = 'site_harbourfield'),
  'LeanAI workspace assistant',
  'leanai-page-context-v1'
);

insert into leanai_site_ids (key, id)
select 'session_deserts', public.create_ai_coach_session(
  'platform',
  'workspace_assistant',
  (select id from leanai_site_ids where key = 'site_deserts'),
  'LeanAI workspace assistant',
  'leanai-page-context-v1'
);

select isnt(
  (select id from leanai_site_ids where key = 'session_harbourfield'),
  (select id from leanai_site_ids where key = 'session_deserts'),
  'each site gets its own workspace assistant session'
);

select is(
  (
    select site_unit_id
    from public.ai_sessions
    where id = (select id from leanai_site_ids where key = 'session_deserts')
  ),
  (select id from leanai_site_ids where key = 'site_deserts'),
  'the Deserts Deluxe session is bound to the Deserts Deluxe site'
);

insert into leanai_site_ids (key, id)
select 'session_harbourfield_reuse', public.create_ai_coach_session(
  'platform',
  'workspace_assistant',
  (select id from leanai_site_ids where key = 'site_harbourfield'),
  'LeanAI workspace assistant',
  'leanai-page-context-v1'
);

select is(
  (select id from leanai_site_ids where key = 'session_harbourfield_reuse'),
  (select id from leanai_site_ids where key = 'session_harbourfield'),
  'returning to the same site reopens that site''s session only'
);

select is(
  (
    select count(*)::integer
    from public.ai_sessions
    where organisation_id = (select id from leanai_site_ids where key = 'organisation')
      and context_type = 'coach'
      and module_key = 'platform'
      and intervention_key = 'workspace_assistant'
  ),
  2,
  'the organisation holds exactly one assistant session per site'
);

reset role;

insert into public.ai_messages (
  id, organisation_id, ai_session_id, role, content
)
values (
  gen_random_uuid(),
  (select id from leanai_site_ids where key = 'organisation'),
  (select id from leanai_site_ids where key = 'session_harbourfield'),
  'user',
  'Skill Standards question'
);

set local role authenticated;

select is(  jsonb_array_length(
    public.get_ai_session_detail(
      (select id from leanai_site_ids where key = 'session_deserts')
    ) -> 'messages'
  ),
  0,
  'the other site''s session has no messages'
);

select ok(
  (
    public.get_ai_session_detail(
      (select id from leanai_site_ids where key = 'session_harbourfield')
    ) -> 'session' ->> 'site_unit_id'
  ) = (
    select id::text from leanai_site_ids where key = 'site_harbourfield'
  ),
  'session detail reports the site binding so the client can verify it'
);

reset role;

select * from finish();

rollback;
