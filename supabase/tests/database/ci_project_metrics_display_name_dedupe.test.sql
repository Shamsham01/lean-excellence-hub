begin;

select plan(5);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  'f2000000-0000-0000-0000-000000000001',
  'metric-dedupe-owner@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table metric_dedupe_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert, update on metric_dedupe_ids to authenticated;
grant select, insert, update on metric_dedupe_ids to lean_hub_private_owner;

insert into metric_dedupe_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    'f2000000-0000-0000-0000-000000000001',
    'metric-dedupe-org',
    'Metric Dedupe Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  'f2100000-0000-0000-0000-000000000001',
  'f2000000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"f2000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"f2100000-0000-0000-0000-000000000001","email":"metric-dedupe-owner@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from metric_dedupe_ids where key = 'organisation')),
  'owner selects organisation'
);

insert into metric_dedupe_ids (key, id)
select 'unit_root', public.create_organisation_unit(
  (select id from metric_dedupe_ids where key = 'organisation'),
  null,
  'dedupe-site',
  'Dedupe Site',
  'site'
);

insert into metric_dedupe_ids (key, id)
select 'owner_membership', membership_row.id
from public.organisation_memberships membership_row
where membership_row.organisation_id = (select id from metric_dedupe_ids where key = 'organisation')
  and membership_row.user_id = 'f2000000-0000-0000-0000-000000000001';

insert into metric_dedupe_ids (key, id)
select 'project', public.create_improvement_project(
  'Dedupe metrics project',
  (select id from metric_dedupe_ids where key = 'unit_root'),
  'Problem',
  'Objective',
  null
);

set local role postgres;

drop index public.ci_project_metrics_project_display_name_active_idx;

set local role lean_hub_private_owner;

insert into public.ci_project_metrics (
  organisation_id,
  project_id,
  metric_key,
  display_name,
  unit_label,
  baseline_value,
  target_value,
  is_locked,
  created_by_membership_id,
  created_at
)
values
(
  (select id from metric_dedupe_ids where key = 'organisation'),
  (select id from metric_dedupe_ids where key = 'project'),
  'film-rejection-older',
  'Film Rejection Rate',
  'Percentage',
  5,
  1,
  false,
  (select id from metric_dedupe_ids where key = 'owner_membership'),
  statement_timestamp() - interval '2 days'
),
(
  (select id from metric_dedupe_ids where key = 'organisation'),
  (select id from metric_dedupe_ids where key = 'project'),
  'film-rejection-newer',
  'film rejection rate',
  'Percentage',
  5,
  1,
  true,
  (select id from metric_dedupe_ids where key = 'owner_membership'),
  statement_timestamp() - interval '1 day'
);

insert into metric_dedupe_ids (key, id)
select 'metric_older', metric_row.id
from public.ci_project_metrics metric_row
where metric_row.metric_key = 'film-rejection-older';

insert into metric_dedupe_ids (key, id)
select 'metric_newer', metric_row.id
from public.ci_project_metrics metric_row
where metric_row.metric_key = 'film-rejection-newer';

with ranked as (
  select
    metric_row.id,
    row_number() over (
      partition by
        metric_row.organisation_id,
        metric_row.project_id,
        lower(btrim(metric_row.display_name))
      order by metric_row.created_at, metric_row.id
    ) as row_rank
  from public.ci_project_metrics metric_row
  where metric_row.archived_at is null
)
update public.ci_project_metrics metric_table
set
  archived_at = statement_timestamp(),
  updated_at = statement_timestamp()
from ranked rank_row
where metric_table.id = rank_row.id
  and rank_row.row_rank > 1;

select is(
  (
    select count(*)::integer
    from public.ci_project_metrics metric_row
    where metric_row.id = (select id from metric_dedupe_ids where key = 'metric_newer')
      and metric_row.archived_at is not null
  ),
  1,
  'dedupe archives every duplicate except the oldest row per name'
);

select ok(
  exists (
    select 1
    from public.ci_project_metrics metric_row
    where metric_row.id = (select id from metric_dedupe_ids where key = 'metric_older')
      and metric_row.archived_at is null
  ),
  'oldest metric stays active'
);

select ok(
  exists (
    select 1
    from public.ci_project_metrics metric_row
    where metric_row.id = (select id from metric_dedupe_ids where key = 'metric_newer')
      and metric_row.archived_at is not null
  ),
  'newer duplicate metric is archived (including when locked)'
);

select is(
  (
    select count(*)::integer
    from public.ci_project_metrics metric_row
    where metric_row.organisation_id = (select id from metric_dedupe_ids where key = 'organisation')
      and metric_row.project_id = (select id from metric_dedupe_ids where key = 'project')
      and metric_row.archived_at is null
      and lower(btrim(metric_row.display_name)) = lower('Film Rejection Rate')
  ),
  1,
  'only one active row remains per display name'
);

select * from finish();

rollback;