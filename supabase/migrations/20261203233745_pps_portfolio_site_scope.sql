-- Narrow the existing Problem Solving portfolio without altering case access.
-- Deploy this DB migration before the page change. Existing callers that omit the
-- argument keep working. Replace the old signatures to avoid ambiguous overloads.
-- Rollback: roll back the page first. In a new forward migration, first drop
-- public.get_problem_solving_list(text, text, text, uuid, uuid, uuid, integer, integer, uuid)
-- and public.get_problem_solving_overview(uuid, text, text, text). Then restore
-- the old list from 20261202181000 and the old overview from 20261106220000,
-- including their postgres ownership and original authenticated-only EXECUTE grants.
-- Both existing RPCs are SECURITY DEFINER, not INVOKER. Keep the existing
-- organisation and per-case access checks, empty search_path and caller grants.
-- Site ownership is the stored snapshot; a case in a department inherits its
-- site. Include descendant sites without assigning legacy NULLs to a site.

drop function public.get_problem_solving_list(text, text, text, uuid, uuid, uuid, integer, integer);
drop function public.get_problem_solving_overview();

create function public.get_problem_solving_list(
  target_search text default null,
  target_status text default null,
  target_severity text default null,
  target_unit_id uuid default null,
  target_owner_membership_id uuid default null,
  target_facilitator_membership_id uuid default null,
  target_page integer default 1,
  target_page_size integer default 25,
  target_site_unit_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  page_number integer := least(greatest(coalesce(target_page, 1), 1), 100000);
  page_size integer := least(greatest(coalesce(target_page_size, 25), 1), 100);
  items jsonb;
  total_count integer;
begin
  if org_id is null then
    raise exception 'problem solving list is not authorised'
      using errcode = '42501';
  end if;

  with filtered as (
    select ps_case.*
    from public.problem_solving_cases ps_case
    where ps_case.organisation_id = org_id
      and private.can_read_problem_solving_case(org_id, ps_case.id)
      and (
        target_site_unit_id is null
        or ps_case.site_unit_id = target_site_unit_id
        or exists (
          select 1
          from public.organisation_unit_closure site_scope
          where site_scope.organisation_id = org_id
            and site_scope.ancestor_unit_id = target_site_unit_id
            and site_scope.descendant_unit_id = ps_case.site_unit_id
        )
      )
      and (target_status is null or ps_case.status = target_status)
      and (target_severity is null or ps_case.severity = target_severity)
      and (target_unit_id is null or ps_case.organisation_unit_id = target_unit_id)
      and (target_owner_membership_id is null or ps_case.owner_membership_id = target_owner_membership_id)
      and (
        target_facilitator_membership_id is null
        or ps_case.facilitator_membership_id = target_facilitator_membership_id
      )
      and (
        target_search is null
        or ps_case.title ilike '%' || target_search || '%'
        or ps_case.case_number ilike '%' || target_search || '%'
      )
  ), paged as (
    select *
    from filtered
    order by updated_at desc, id
    limit page_size
    offset (page_number - 1) * page_size
  )
  select (select count(*) from filtered), coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', ps_case.id,
        'case_number', ps_case.case_number,
        'title', ps_case.title,
        'status', ps_case.status,
        'severity', ps_case.severity,
        'organisation_unit_id', ps_case.organisation_unit_id,
        'owner_membership_id', ps_case.owner_membership_id,
        'facilitator_membership_id', ps_case.facilitator_membership_id,
        'current_method_stage_id', ps_case.current_method_stage_id,
        'method_version_id', ps_case.method_version_id,
        'closure_outcome', ps_case.closure_outcome,
        'hypothesis_count', (
          select count(*)
          from public.problem_solving_hypotheses h
          where h.organisation_id = org_id
            and h.problem_solving_case_id = ps_case.id
            and h.status <> 'discarded'
        ),
        'verified_hypothesis_count', (
          select count(*)
          from public.problem_solving_hypotheses h
          where h.organisation_id = org_id
            and h.problem_solving_case_id = ps_case.id
            and h.status = 'verified'
        ),
        'countermeasure_count', (
          select count(*)
          from public.problem_solving_countermeasures cm
          where cm.organisation_id = org_id
            and cm.problem_solving_case_id = ps_case.id
        ),
        'open_action_count', (
          select count(*)
          from public.problem_solving_action_context ac
          join public.actions a
            on a.organisation_id = ac.organisation_id
           and a.id = ac.action_id
          where ac.organisation_id = org_id
            and ac.problem_solving_case_id = ps_case.id
            and a.status in ('open', 'in_progress')
            and private.can_read_action(org_id, a.id)
        ),
        'created_at', ps_case.created_at,
        'updated_at', ps_case.updated_at,
        'closed_at', ps_case.closed_at
      )
      order by ps_case.updated_at desc, ps_case.id
    ),
    '[]'::jsonb
  )
  into total_count, items
  from paged ps_case;

  return jsonb_build_object(
    'items', items,
    'total_count', total_count,
    'page', page_number,
    'page_size', page_size
  );
end;
$$;

create function public.get_problem_solving_overview(
  target_site_unit_id uuid default null,
  target_search text default null,
  target_status text default null,
  target_severity text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  result jsonb;
begin
  if org_id is null then
    raise exception 'problem solving overview is not authorised'
      using errcode = '42501';
  end if;

  with filtered as (
    select ps_case.id, ps_case.status, ps_case.severity
    from public.problem_solving_cases ps_case
    where ps_case.organisation_id = org_id
      and private.can_read_problem_solving_case(org_id, ps_case.id)
      and (
        target_site_unit_id is null
        or ps_case.site_unit_id = target_site_unit_id
        or exists (
          select 1
          from public.organisation_unit_closure site_scope
          where site_scope.organisation_id = org_id
            and site_scope.ancestor_unit_id = target_site_unit_id
            and site_scope.descendant_unit_id = ps_case.site_unit_id
        )
      )
      and (target_status is null or ps_case.status = target_status)
      and (target_severity is null or ps_case.severity = target_severity)
      and (
        target_search is null
        or ps_case.title ilike '%' || target_search || '%'
        or ps_case.case_number ilike '%' || target_search || '%'
      )
  )
  select jsonb_build_object(
    'status_pipeline', jsonb_build_object(
      'draft', count(*) filter (where ps_case.status = 'draft'),
      'active', count(*) filter (where ps_case.status = 'active'),
      'closed', count(*) filter (where ps_case.status = 'closed'),
      'cancelled', count(*) filter (where ps_case.status = 'cancelled')
    ),
    'severity_breakdown', jsonb_build_object(
      'critical', count(*) filter (
        where ps_case.severity = 'critical'
          and ps_case.status in ('draft', 'active')
      ),
      'major', count(*) filter (
        where ps_case.severity = 'major'
          and ps_case.status in ('draft', 'active')
      ),
      'moderate', count(*) filter (
        where ps_case.severity = 'moderate'
          and ps_case.status in ('draft', 'active')
      ),
      'minor', count(*) filter (
        where ps_case.severity = 'minor'
          and ps_case.status in ('draft', 'active')
      )
    ),
    'active_cases', count(*) filter (where ps_case.status in ('draft', 'active')),
    'total_cases', count(*),
    'cases_with_verified_causes', count(*) filter (
      where exists (
        select 1
        from public.problem_solving_hypotheses h
        where h.organisation_id = org_id
          and h.problem_solving_case_id = ps_case.id
          and h.status = 'verified'
      )
    ),
    'verified_cause_count', coalesce((
      select count(*)::bigint
      from public.problem_solving_hypotheses h
      where h.organisation_id = org_id
        and h.status = 'verified'
        and exists (
          select 1 from filtered
          where filtered.id = h.problem_solving_case_id
        )
    ), 0::bigint),
    'cases_with_effective_countermeasures', count(*) filter (
      where exists (
        select 1
        from public.problem_solving_countermeasures cm
        where cm.organisation_id = org_id
          and cm.problem_solving_case_id = ps_case.id
          and cm.status = 'effective'
      )
    )
  )
  into result
  from filtered ps_case;

  return coalesce(result, '{}'::jsonb);
end;
$$;

alter function public.get_problem_solving_list(text, text, text, uuid, uuid, uuid, integer, integer, uuid) owner to postgres;
alter function public.get_problem_solving_overview(uuid, text, text, text) owner to postgres;
revoke all on function public.get_problem_solving_list(text, text, text, uuid, uuid, uuid, integer, integer, uuid) from public, anon, service_role;
revoke all on function public.get_problem_solving_overview(uuid, text, text, text) from public, anon, service_role;
grant execute on function public.get_problem_solving_list(text, text, text, uuid, uuid, uuid, integer, integer, uuid) to authenticated;
grant execute on function public.get_problem_solving_overview(uuid, text, text, text) to authenticated;
