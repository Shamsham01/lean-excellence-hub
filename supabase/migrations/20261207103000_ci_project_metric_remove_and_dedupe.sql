-- Allow archiving/removing draft-phase success measures, dedupe display names, hide archived from detail/analytics.
-- Rollback: this migration is forward-only. Revert via a new migration that drops
-- ci_project_metrics.archived_at, ci_project_metrics_project_display_name_active_idx,
-- public.remove_ci_project_metric, and restores prior RPC bodies from the latest
-- pre-20261207103000 definitions (notably get_ci_project_detail, create_ci_project_metric,
-- record_metric_measurement, guard_ci_project_metric_locked).

alter table public.ci_project_metrics
  add column if not exists archived_at timestamptz;

create or replace function private.guard_ci_project_metric_locked()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  metric_locked boolean;
begin
  select metric_row.is_locked
  into metric_locked
  from public.ci_project_metrics metric_row
  where metric_row.organisation_id = coalesce(new.organisation_id, old.organisation_id)
    and metric_row.id = coalesce(new.id, old.id);

  if metric_locked and tg_op = 'UPDATE' then
    if old.archived_at is null
      and new.archived_at is not null
      and new.organisation_id = old.organisation_id
      and new.project_id = old.project_id
      and new.metric_key = old.metric_key
      and new.display_name = old.display_name
      and new.unit_label is not distinct from old.unit_label
      and new.baseline_value is not distinct from old.baseline_value
      and new.target_value is not distinct from old.target_value
      and new.is_locked = old.is_locked
      and new.created_by_membership_id = old.created_by_membership_id
      and new.created_at = old.created_at
    then
      return new;
    end if;
  end if;

  if metric_locked then
    raise exception 'project metrics are locked while project is active'
      using errcode = '55000';
  end if;

  return coalesce(new, old);
end;
$$;

-- One-time dedupe before the partial unique index (e.g. Harbourfield draft project
-- 655c1514-606e-4bb1-a292-008a0370100b duplicate Film Rejection Rate — Przem approved archiving the younger row).
create or replace function private.dedupe_ci_project_metric_display_names()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  archived_count integer;
begin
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

  get diagnostics archived_count = row_count;
  return archived_count;
end;
$$;

revoke all on function private.dedupe_ci_project_metric_display_names()
  from public, anon, authenticated, service_role;

alter function private.dedupe_ci_project_metric_display_names() owner to lean_hub_private_owner;

select private.dedupe_ci_project_metric_display_names();

create unique index if not exists ci_project_metrics_project_display_name_active_idx
  on public.ci_project_metrics (
    organisation_id,
    project_id,
    lower(btrim(display_name))
  )
  where archived_at is null;

drop function private.dedupe_ci_project_metric_display_names();

create or replace function private.create_ci_project_metric(
  target_project_id uuid,
  target_metric_key text,
  target_display_name text,
  target_unit_label text default null,
  target_baseline_value numeric default null,
  target_target_value numeric default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  metric_id uuid;
  normalized_name text := btrim(target_display_name);
begin
  if org_id is null
    or actor_membership_id is null
    or not private.can_edit_ci_project(org_id, target_project_id) then
    raise exception 'project metric creation is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  if exists (
    select 1
    from public.ci_projects project_table
    where project_table.organisation_id = org_id
      and project_table.id = target_project_id
      and project_table.status not in ('draft', 'submitted', 'approved')
  ) then
    raise exception 'metrics cannot be added in current project status'
      using errcode = '55000';
  end if;

  if exists (
    select 1
    from public.ci_project_metrics metric_table
    where metric_table.organisation_id = org_id
      and metric_table.project_id = target_project_id
      and metric_table.archived_at is null
      and lower(btrim(metric_table.display_name)) = lower(normalized_name)
  ) then
    raise exception 'a success measure with this name already exists on the project'
      using errcode = '23505';
  end if;

  metric_id := gen_random_uuid();

  insert into public.ci_project_metrics (
    id,
    organisation_id,
    project_id,
    metric_key,
    display_name,
    unit_label,
    baseline_value,
    target_value,
    created_by_membership_id
  )
  values (
    metric_id,
    org_id,
    target_project_id,
    btrim(target_metric_key),
    normalized_name,
    target_unit_label,
    target_baseline_value,
    target_target_value,
    actor_membership_id
  );

  return metric_id;
end;
$$;

create or replace function private.remove_ci_project_metric(
  target_metric_id uuid
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  metric_row public.ci_project_metrics%rowtype;
  project_row public.ci_projects%rowtype;
  has_measurements boolean;
  target_project_id uuid;
  metric_archived_at timestamptz;
begin
  if org_id is null
    or actor_membership_id is null then
    raise exception 'project metric removal is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select metric_table.project_id, metric_table.archived_at
  into target_project_id, metric_archived_at
  from public.ci_project_metrics metric_table
  where metric_table.organisation_id = org_id
    and metric_table.id = target_metric_id;

  if not found then
    raise exception 'metric not found'
      using errcode = 'P0002';
  end if;

  if not private.can_edit_ci_project(org_id, target_project_id) then
    raise exception 'project metric removal is not authorised'
      using errcode = '42501';
  end if;

  if metric_archived_at is not null then
    return true;
  end if;

  select metric_table.*
  into metric_row
  from public.ci_project_metrics metric_table
  where metric_table.organisation_id = org_id
    and metric_table.id = target_metric_id
  for update;

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = metric_row.project_id;

  if project_row.status not in ('draft', 'submitted', 'approved') then
    raise exception 'metrics cannot be removed in current project status'
      using errcode = '55000';
  end if;

  select exists (
    select 1
    from public.ci_project_metric_measurements measurement_row
    where measurement_row.organisation_id = org_id
      and measurement_row.metric_id = target_metric_id
  )
  into has_measurements;

  if has_measurements then
    update public.ci_project_metrics metric_table
    set archived_at = statement_timestamp(),
        updated_at = statement_timestamp()
  where metric_table.organisation_id = org_id
      and metric_table.id = target_metric_id;

    perform private.append_business_audit(
      org_id,
      'ci_project.metric_archived',
      metric_row.project_id,
      'succeeded',
      jsonb_build_object('metric_id', target_metric_id)
    );
  else
    delete from public.ci_project_metrics metric_table
    where metric_table.organisation_id = org_id
      and metric_table.id = target_metric_id;

    perform private.append_business_audit(
      org_id,
      'ci_project.metric_removed',
      metric_row.project_id,
      'succeeded',
      jsonb_build_object('metric_id', target_metric_id)
    );
  end if;

  return true;
end;
$$;

create or replace function public.remove_ci_project_metric(target_metric_id uuid)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  select private.remove_ci_project_metric(target_metric_id)
$$;

grant execute on function public.remove_ci_project_metric(uuid) to authenticated;
revoke all on function public.remove_ci_project_metric(uuid) from public, anon;

revoke all on function private.remove_ci_project_metric(uuid)
  from public, anon, authenticated, service_role;

alter function private.remove_ci_project_metric(uuid) owner to lean_hub_private_owner;
alter function public.remove_ci_project_metric(uuid) owner to postgres;

create or replace function private.record_metric_measurement(
  target_metric_id uuid,
  target_measured_value numeric,
  target_measured_at timestamptz default null,
  target_note text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  metric_row public.ci_project_metrics%rowtype;
  project_row public.ci_projects%rowtype;
  new_measurement_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'metric measurement is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select metric_table.*
  into metric_row
  from public.ci_project_metrics metric_table
  where metric_table.organisation_id = org_id
    and metric_table.id = target_metric_id
  for update;

  if not found then
    raise exception 'metric not found'
      using errcode = 'P0002';
  end if;

  if metric_row.archived_at is not null then
    raise exception 'metric is archived'
      using errcode = '55000';
  end if;

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = metric_row.project_id;

  if project_row.status not in ('active', 'on_hold', 'completed') then
    raise exception 'metric measurements are not allowed for project status'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'metric measurement is not authorised'
      using errcode = '42501';
  end if;

  insert into public.ci_project_metric_measurements (
    organisation_id,
    metric_id,
    measured_value,
    measured_at,
    note,
    recorded_by_membership_id
  )
  values (
    org_id,
    target_metric_id,
    target_measured_value,
    coalesce(target_measured_at, statement_timestamp()),
    target_note,
    actor_membership_id
  )
  returning id into new_measurement_id;

  perform private.append_business_audit(
    org_id,
    'ci_project.metric_recorded',
    metric_row.project_id,
    'succeeded',
    jsonb_build_object('metric_id', target_metric_id, 'measurement_id', new_measurement_id)
  );

  return new_measurement_id;
end;
$$;

-- Hide archived measures from project detail payloads.
create or replace function public.get_ci_project_detail(
  target_project_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  project_row public.ci_projects%rowtype;
  team_members jsonb;
  status_history jsonb;
  phases jsonb;
  metrics jsonb;
  completion_snapshot jsonb;
  source_links jsonb;
begin
  if org_id is null then
    raise exception 'project detail is not authorised'
      using errcode = '42501';
  end if;

  if not private.can_read_ci_project(org_id, target_project_id) then
    raise exception 'project detail is not authorised'
      using errcode = '42501';
  end if;

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', assignment_row.id,
        'membership_id', assignment_row.membership_id,
        'team_role', assignment_row.team_role,
        'valid_from', assignment_row.valid_from,
        'valid_to', assignment_row.valid_to
      )
      order by assignment_row.team_role, assignment_row.valid_from
    ),
    '[]'::jsonb
  )
  into team_members
  from public.ci_project_team_assignments assignment_row
  where assignment_row.organisation_id = org_id
    and assignment_row.project_id = target_project_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', history_row.id,
        'from_status', history_row.from_status,
        'to_status', history_row.to_status,
        'changed_by_membership_id', history_row.changed_by_membership_id,
        'reason', history_row.reason,
        'changed_at', history_row.changed_at
      )
      order by history_row.changed_at
    ),
    '[]'::jsonb
  )
  into status_history
  from public.ci_project_status_history history_row
  where history_row.organisation_id = org_id
    and history_row.project_id = target_project_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', phase_row.id,
        'phase_key_snapshot', phase_row.phase_key_snapshot,
        'title_snapshot', phase_row.title_snapshot,
        'description_snapshot', phase_row.description_snapshot,
        'display_order', phase_row.display_order,
        'status', phase_row.status,
        'started_at', phase_row.started_at,
        'completed_at', phase_row.completed_at
      )
      order by phase_row.display_order
    ),
    '[]'::jsonb
  )
  into phases
  from public.ci_project_phases phase_row
  where phase_row.organisation_id = org_id
    and phase_row.project_id = target_project_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', metric_row.id,
        'metric_key', metric_row.metric_key,
        'display_name', metric_row.display_name,
        'unit_label', metric_row.unit_label,
        'baseline_value', metric_row.baseline_value,
        'target_value', metric_row.target_value,
        'is_locked', metric_row.is_locked,
        'has_measurements', exists (
          select 1
          from public.ci_project_metric_measurements measurement_row
          where measurement_row.organisation_id = org_id
            and measurement_row.metric_id = metric_row.id
        )
      )
      order by metric_row.display_name
    ),
    '[]'::jsonb
  )
  into metrics
  from public.ci_project_metrics metric_row
  where metric_row.organisation_id = org_id
    and metric_row.project_id = target_project_id
    and metric_row.archived_at is null;

  select jsonb_build_object(
    'id', snapshot_row.id,
    'outcome_summary', snapshot_row.outcome_summary,
    'lessons_learned', snapshot_row.lessons_learned,
    'sustainment_summary', snapshot_row.sustainment_summary,
    'captured_by_membership_id', snapshot_row.captured_by_membership_id,
    'captured_at', snapshot_row.captured_at
  )
  into completion_snapshot
  from public.ci_project_completion_snapshots snapshot_row
  where snapshot_row.organisation_id = org_id
    and snapshot_row.project_id = target_project_id;

  select coalesce(
    jsonb_agg(summary.payload order by link_row.created_at, link_row.id),
    '[]'::jsonb
  )
  into source_links
  from public.ci_project_source_links link_row
  cross join lateral (
    select private.action_source_summary(org_id, link_row.source_resource_id) as payload
  ) summary
  where link_row.organisation_id = org_id
    and link_row.project_id = target_project_id
    and link_row.link_kind = 'source'
    and summary.payload is not null;

  return jsonb_build_object(
    'id', project_row.id,
    'project_number', project_row.project_number,
    'title', project_row.title,
    'status', project_row.status,
    'priority', project_row.priority,
    'unit_id', project_row.unit_id,
    'problem_statement', project_row.problem_statement,
    'objective', project_row.objective,
    'expected_impact_summary', project_row.expected_impact_summary,
    'scope_in', project_row.scope_in,
    'scope_out', project_row.scope_out,
    'baseline_summary', project_row.baseline_summary,
    'target_summary', project_row.target_summary,
    'constraints_risks', project_row.constraints_risks,
    'sustainment_expectation', project_row.sustainment_expectation,
    'methodology_version_id', project_row.methodology_version_id,
    'planned_start_date', project_row.planned_start_date,
    'planned_end_date', project_row.planned_end_date,
    'actual_start_at', project_row.actual_start_at,
    'actual_end_at', project_row.actual_end_at,
    'charter_submitted_at', project_row.charter_submitted_at,
    'charter_submitted_by_membership_id', project_row.charter_submitted_by_membership_id,
    'created_by_membership_id', project_row.created_by_membership_id,
    'created_at', project_row.created_at,
    'updated_at', project_row.updated_at,
    'team_members', team_members,
    'status_history', status_history,
    'phases', phases,
    'metrics', metrics,
    'completion_snapshot', completion_snapshot,
    'source_links', source_links
  );
end;
$$;