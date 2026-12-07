begin;

select plan(9);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values
(
  'f1000000-0000-0000-0000-000000000001',
  'metric-remove-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
),
(
  'f1000000-0000-0000-0000-000000000002',
  'metric-remove-outsider@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table metric_remove_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert, update on metric_remove_ids to authenticated;
grant select, insert, update on metric_remove_ids to lean_hub_private_owner;

insert into metric_remove_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'f1000000-0000-0000-0000-000000000001',
    'metric-remove-org',
    'Metric Remove Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values
(
  'f1100000-0000-0000-0000-000000000001',
  'f1000000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
),
(
  'f1100000-0000-0000-0000-000000000002',
  'f1000000-0000-0000-0000-000000000002',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"f1000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"f1100000-0000-0000-0000-000000000001","email":"metric-remove-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from metric_remove_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into metric_remove_ids (key, id)
select 'unit_root', public.create_organisation_unit(
  (select id from metric_remove_ids where key = 'organisation'),
  null,
  'metric-site',
  'Metric Site',
  'site'
);

insert into metric_remove_ids (key, id)
select 'owner_membership', membership_row.id
from public.organisation_memberships membership_row
where membership_row.organisation_id = (select id from metric_remove_ids where key = 'organisation')
  and membership_row.user_id = 'f1000000-0000-0000-0000-000000000001';

set local role lean_hub_private_owner;

insert into public.organisation_memberships (
  organisation_id,
  user_id,
  status,
  activated_at
)
values (
  (select id from metric_remove_ids where key = 'organisation'),
  'f1000000-0000-0000-0000-000000000002',
  'active',
  statement_timestamp()
);

update private.identity_controls
set status = 'active',
    enrolment_status = 'complete',
    enrolment_completed_at = statement_timestamp()
where user_id = 'f1000000-0000-0000-0000-000000000002';

set local role authenticated;

insert into metric_remove_ids (key, id)
select 'project', public.create_improvement_project(
  'Metric removal project',
  (select id from metric_remove_ids where key = 'unit_root'),
  'Problem',
  'Objective',
  null
);

insert into metric_remove_ids (key, id)
select 'metric_a', public.create_ci_project_metric(
  (select id from metric_remove_ids where key = 'project'),
  'metric-a',
  'Film Rejection Rate',
  'percentage',
  5,
  1
);

select throws_ok(
  format(
    'select public.create_ci_project_metric(%L::uuid, %L, %L, %L, %s, %s)',
    (select id from metric_remove_ids where key = 'project'),
    'metric-b',
    'film rejection rate',
    'percentage',
    5,
    1
  ),
  '23505',
  'a success measure with this name already exists on the project'
);

select ok(
  public.remove_ci_project_metric((select id from metric_remove_ids where key = 'metric_a')),
  'owner removes an unused draft measure'
);

select is(
  (
    select count(*)::integer
    from public.ci_project_metrics metric_row
    where metric_row.id = (select id from metric_remove_ids where key = 'metric_a')
  ),
  0,
  'unused measure is hard deleted'
);

insert into metric_remove_ids (key, id)
select 'metric_archive', public.create_ci_project_metric(
  (select id from metric_remove_ids where key = 'project'),
  'metric-archive',
  'OEE',
  'percent',
  70,
  85
);

set local role lean_hub_private_owner;

insert into public.ci_project_metric_measurements (
  organisation_id,
  metric_id,
  measured_value,
  recorded_by_membership_id
)
values (
  (select id from metric_remove_ids where key = 'organisation'),
  (select id from metric_remove_ids where key = 'metric_archive'),
  72,
  (select id from metric_remove_ids where key = 'owner_membership')
);

set local role authenticated;

select ok(
  public.remove_ci_project_metric((select id from metric_remove_ids where key = 'metric_archive')),
  'owner archives a measure that has readings'
);

select ok(
  exists (
    select 1
    from public.ci_project_metrics metric_row
    where metric_row.id = (select id from metric_remove_ids where key = 'metric_archive')
      and metric_row.archived_at is not null
  ),
  'measure with readings is soft deleted'
);

select is(
  jsonb_array_length(
    public.get_ci_project_detail((select id from metric_remove_ids where key = 'project')) -> 'metrics'
  ),
  0,
  'archived measures are hidden from project detail'
);

insert into metric_remove_ids (key, id)
select 'outsider_metric', public.create_ci_project_metric(
  (select id from metric_remove_ids where key = 'project'),
  'outsider-target',
  'Throughput',
  null,
  null,
  null
);

select set_config(
  'request.jwt.claims',
  '{"sub":"f1000000-0000-0000-0000-000000000002","role":"authenticated","session_id":"f1100000-0000-0000-0000-000000000002","email":"metric-remove-outsider@example.test"}',
  true
);

select ok(
  public.switch_organisation((select id from metric_remove_ids where key = 'organisation')),
  'outsider selects organisation'
);

select throws_ok(
  format(
    'select public.remove_ci_project_metric(%L::uuid)',
    (select id from metric_remove_ids where key = 'outsider_metric')
  ),
  '42501',
  'project metric removal is not authorised'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"f1000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"f1100000-0000-0000-0000-000000000001","email":"metric-remove-owner@example.test"}',
  true
);

select * from finish();

rollback;