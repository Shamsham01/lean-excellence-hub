-- Site-selector scope for Benefits and Suggestions. Existing organisation,
-- per-record access and review/validation assignment rules remain authoritative.
-- NULL preserves unscoped callers (including Home). Concrete targets must be
-- active site-kind units in the current organisation. Use stored site snapshots;
-- this migration does not change RLS, grants on data, or backfill records.
-- Apply the database migration before the app. Replace the old signatures in
-- place (overloads with defaulted arguments would make old calls ambiguous).
-- Rollback: roll back the app, then create a corrective migration that drops:
--   public.get_benefits_list(text, text, text, text, text, uuid, uuid, uuid, integer, integer, uuid)
--   public.get_benefits_overview(uuid)
--   public.get_benefit_validation_queue(uuid)
--   public.get_suggestion_portfolio(text, text, uuid, uuid, uuid, text, integer, integer, text, uuid)
--   public.get_suggestions_overview(uuid)
--   public.get_suggestion_review_queue(uuid)
-- Recreate the old definitions from 20260826007009 (Benefits RPCs),
-- 20260925160321 (Suggestions overview and portfolio), and 20260825006010
-- (Suggestion review queue), restoring postgres ownership, empty search_path,
-- and the previous EXECUTE ACLs (including the review-queue restrictions from
-- 20260925122602). Never edit an already applied migration.

drop function public.get_benefits_list(text, text, text, text, text, uuid, uuid, uuid, integer, integer);
drop function public.get_benefits_overview();
drop function public.get_benefit_validation_queue();
drop function public.get_suggestion_portfolio(text, text, uuid, uuid, uuid, text, integer, integer, text);
drop function public.get_suggestions_overview();
drop function public.get_suggestion_review_queue();

create function public.get_benefits_list(
  target_search text default null,
  target_status text default null,
  target_benefit_class text default null,
  target_financial_type text default null,
  target_non_financial_type text default null,
  target_unit_id uuid default null,
  target_category_id uuid default null,
  target_owner_membership_id uuid default null,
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
  site_scope_is_valid boolean := target_site_unit_id is null
    or private.organisation_unit_matches_semantic_scope(org_id, target_site_unit_id, 'site');
  page_size integer := least(greatest(coalesce(target_page_size, 25), 1), 100);
  page_number integer := least(greatest(coalesce(target_page, 1), 1), 100000);
  items jsonb;
  total_count integer;
begin
  if org_id is null then
    raise exception 'benefits list is not authorised'
      using errcode = '42501';
  end if;

  with filtered as (
    select benefit_row.*
    from public.improvement_benefits benefit_row
    where benefit_row.organisation_id = org_id
      and site_scope_is_valid
      and (
        target_site_unit_id is null
        or benefit_row.site_unit_id = target_site_unit_id
        or exists (
          select 1
          from public.organisation_unit_closure site_scope
          where site_scope.organisation_id = org_id
            and site_scope.ancestor_unit_id = target_site_unit_id
            and site_scope.descendant_unit_id = benefit_row.site_unit_id
        )
      )
      and private.can_read_improvement_benefit(org_id, benefit_row.id)
      and (target_status is null or benefit_row.status = target_status)
      and (target_benefit_class is null or benefit_row.benefit_class = target_benefit_class)
      and (target_financial_type is null or benefit_row.financial_type = target_financial_type)
      and (target_non_financial_type is null or benefit_row.non_financial_type = target_non_financial_type)
      and (target_unit_id is null or benefit_row.organisational_unit_id = target_unit_id)
      and (target_category_id is null or benefit_row.category_id = target_category_id)
      and (target_owner_membership_id is null or benefit_row.owner_membership_id = target_owner_membership_id)
      and (
        target_search is null
        or benefit_row.title ilike '%' || target_search || '%'
        or benefit_row.benefit_number ilike '%' || target_search || '%'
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
        'id', benefit_row.id,
        'benefit_number', benefit_row.benefit_number,
        'title', benefit_row.title,
        'status', benefit_row.status,
        'benefit_class', benefit_row.benefit_class,
        'financial_type', benefit_row.financial_type,
        'non_financial_type', benefit_row.non_financial_type,
        'category_id', benefit_row.category_id,
        'organisational_unit_id', benefit_row.organisational_unit_id,
        'owner_membership_id', benefit_row.owner_membership_id,
        'reporting_currency_snapshot', benefit_row.reporting_currency_snapshot,
        'planned_realisation_start', benefit_row.planned_realisation_start,
        'planned_realisation_end', benefit_row.planned_realisation_end,
        'current_forecast_version_id', benefit_row.current_forecast_version_id,
        'forecast_total_amount', forecast_row.forecast_total_amount,
        'forecast_lifecycle', forecast_row.lifecycle,
        'validated_realised_total', case
          when benefit_row.benefit_class = 'financial'
            then private.get_benefit_validated_realised_total(benefit_row.id)
          else null
        end,
        'portfolio_allocation_percentage', private.get_benefit_portfolio_allocation_percentage(
          org_id,
          benefit_row.id
        ),
        'created_at', benefit_row.created_at,
        'updated_at', benefit_row.updated_at
      )
      order by benefit_row.updated_at desc, benefit_row.id
    ),
    '[]'::jsonb
  )
  into total_count, items
  from paged benefit_row
  left join public.benefit_forecast_versions forecast_row
    on forecast_row.organisation_id = benefit_row.organisation_id
   and forecast_row.id = benefit_row.current_forecast_version_id;

  return jsonb_build_object(
    'items', items,
    'total_count', total_count,
    'page', page_number,
    'page_size', page_size
  );
end;
$$;

create function public.get_benefits_overview(target_site_unit_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  site_scope_is_valid boolean := target_site_unit_id is null
    or private.organisation_unit_matches_semantic_scope(org_id, target_site_unit_id, 'site');
  fiscal_year_start_month smallint;
  fiscal_ytd_start date;
  as_of_date date := statement_timestamp()::date;
  result jsonb;
begin
  if org_id is null then
    raise exception 'benefits overview is not authorised'
      using errcode = '42501';
  end if;

  fiscal_year_start_month := private.get_benefit_reporting_fiscal_year_start_month(org_id);
  fiscal_ytd_start := private.get_benefit_fiscal_ytd_start(fiscal_year_start_month, as_of_date);

  select jsonb_build_object(
    'fiscal_year_start_month', fiscal_year_start_month,
    'fiscal_ytd_start', fiscal_ytd_start,
    'as_of_date', as_of_date,
    'status_pipeline', jsonb_build_object(
      'draft', count(*) filter (where benefit_row.status = 'draft'),
      'submitted', count(*) filter (where benefit_row.status = 'submitted'),
      'approved', count(*) filter (where benefit_row.status = 'approved'),
      'realising', count(*) filter (where benefit_row.status = 'realising'),
      'realised', count(*) filter (where benefit_row.status = 'realised'),
      'rejected', count(*) filter (where benefit_row.status = 'rejected'),
      'withdrawn', count(*) filter (where benefit_row.status = 'withdrawn'),
      'cancelled', count(*) filter (where benefit_row.status = 'cancelled')
    ),
    'awaiting_validation', jsonb_build_object(
      'benefits', count(*) filter (where benefit_row.status = 'submitted'),
      'realisation_entries', (
        select count(*)
        from public.benefit_realisation_entries entry_row
        join public.improvement_benefits entry_benefit
          on entry_benefit.organisation_id = entry_row.organisation_id
         and entry_benefit.id = entry_row.benefit_id
        where entry_row.organisation_id = org_id
          and entry_row.status = 'submitted'
          and site_scope_is_valid
          and (
            target_site_unit_id is null
            or entry_benefit.site_unit_id = target_site_unit_id
            or exists (
              select 1
              from public.organisation_unit_closure site_scope
              where site_scope.organisation_id = org_id
                and site_scope.ancestor_unit_id = target_site_unit_id
                and site_scope.descendant_unit_id = entry_benefit.site_unit_id
            )
          )
          and private.can_read_improvement_benefit(org_id, entry_row.benefit_id)
      )
    ),
    'financial_by_type', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'financial_type', financial_type_row.financial_type,
            'benefit_count', financial_type_row.benefit_count,
            'approved_forecast_total', financial_type_row.approved_forecast_total,
            'validated_realised_ytd', financial_type_row.validated_realised_ytd,
            'validated_realised_lifetime', financial_type_row.validated_realised_lifetime
          )
          order by financial_type_row.financial_type
        )
        from (
          select
            benefit_row.financial_type,
            count(*) as benefit_count,
            coalesce(
              sum(
                coalesce(forecast_row.forecast_total_amount, 0::numeric)
                * (
                  private.get_benefit_portfolio_allocation_percentage(org_id, benefit_row.id)
                  / 100::numeric
                )
              ),
              0::numeric
            ) as approved_forecast_total,
            coalesce(
              sum(
                (
                  select coalesce(sum(entry_row.financial_amount), 0::numeric)
                  from public.benefit_realisation_entries entry_row
                  where entry_row.organisation_id = org_id
                    and entry_row.benefit_id = benefit_row.id
                    and entry_row.status = 'validated'
                    and entry_row.period_end >= fiscal_ytd_start
                    and entry_row.period_end <= as_of_date
                )
                * (
                  private.get_benefit_portfolio_allocation_percentage(org_id, benefit_row.id)
                  / 100::numeric
                )
              ),
              0::numeric
            ) as validated_realised_ytd,
            coalesce(
              sum(
                private.get_benefit_validated_realised_total(benefit_row.id)
                * (
                  private.get_benefit_portfolio_allocation_percentage(org_id, benefit_row.id)
                  / 100::numeric
                )
              ),
              0::numeric
            ) as validated_realised_lifetime
          from public.improvement_benefits benefit_row
          left join public.benefit_forecast_versions forecast_row
            on forecast_row.organisation_id = benefit_row.organisation_id
           and forecast_row.id = benefit_row.current_forecast_version_id
           and forecast_row.lifecycle = 'approved'
          where benefit_row.organisation_id = org_id
            and benefit_row.benefit_class = 'financial'
            and benefit_row.financial_type is not null
            and site_scope_is_valid
            and (
              target_site_unit_id is null
              or benefit_row.site_unit_id = target_site_unit_id
              or exists (
                select 1
                from public.organisation_unit_closure site_scope
                where site_scope.organisation_id = org_id
                  and site_scope.ancestor_unit_id = target_site_unit_id
                  and site_scope.descendant_unit_id = benefit_row.site_unit_id
              )
            )
            and private.can_read_improvement_benefit(org_id, benefit_row.id)
          group by benefit_row.financial_type
        ) financial_type_row
      ),
      '[]'::jsonb
    ),
    'non_financial', jsonb_build_object(
      'benefit_count', count(*) filter (where benefit_row.benefit_class = 'non_financial'),
      'realising_or_realised', count(*) filter (
        where benefit_row.benefit_class = 'non_financial'
          and benefit_row.status in ('realising', 'realised')
      )
    )
  )
  into result
  from public.improvement_benefits benefit_row
  where benefit_row.organisation_id = org_id
    and site_scope_is_valid
    and (
      target_site_unit_id is null
      or benefit_row.site_unit_id = target_site_unit_id
      or exists (
        select 1
        from public.organisation_unit_closure site_scope
        where site_scope.organisation_id = org_id
          and site_scope.ancestor_unit_id = target_site_unit_id
          and site_scope.descendant_unit_id = benefit_row.site_unit_id
      )
    )
    and private.can_read_improvement_benefit(org_id, benefit_row.id);

  return coalesce(result, '{}'::jsonb);
end;
$$;

create function public.get_benefit_validation_queue(target_site_unit_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  site_scope_is_valid boolean := target_site_unit_id is null
    or private.organisation_unit_matches_semantic_scope(org_id, target_site_unit_id, 'site');
  actor_membership_id uuid := private.current_membership_id(org_id);
  benefit_items jsonb;
  realisation_items jsonb;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit validation queue is not authorised'
      using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', benefit_row.id,
        'benefit_number', benefit_row.benefit_number,
        'title', benefit_row.title,
        'status', benefit_row.status,
        'benefit_class', benefit_row.benefit_class,
        'financial_type', benefit_row.financial_type,
        'organisational_unit_id', benefit_row.organisational_unit_id,
        'validation_role', assignment_row.validation_role,
        'assigned_at', assignment_row.assigned_at
      )
      order by assignment_row.assigned_at nulls last, benefit_row.updated_at desc
    ),
    '[]'::jsonb
  )
  into benefit_items
  from public.improvement_benefits benefit_row
  join public.benefit_validation_assignments assignment_row
    on assignment_row.organisation_id = benefit_row.organisation_id
   and assignment_row.benefit_id = benefit_row.id
  where benefit_row.organisation_id = org_id
    and site_scope_is_valid
    and (
      target_site_unit_id is null
      or benefit_row.site_unit_id = target_site_unit_id
      or exists (
        select 1
        from public.organisation_unit_closure site_scope
        where site_scope.organisation_id = org_id
          and site_scope.ancestor_unit_id = target_site_unit_id
          and site_scope.descendant_unit_id = benefit_row.site_unit_id
      )
    )
    and benefit_row.status = 'submitted'
    and assignment_row.status = 'active'
    and assignment_row.validator_membership_id = actor_membership_id
    and private.can_read_improvement_benefit(org_id, benefit_row.id);

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', entry_row.id,
        'benefit_id', entry_row.benefit_id,
        'benefit_number', benefit_row.benefit_number,
        'benefit_title', benefit_row.title,
        'period_start', entry_row.period_start,
        'period_end', entry_row.period_end,
        'financial_amount', entry_row.financial_amount,
        'measure_value', entry_row.measure_value,
        'measure_unit', entry_row.measure_unit,
        'entry_kind', entry_row.entry_kind,
        'submitted_at', entry_row.submitted_at,
        'recorded_by_membership_id', entry_row.recorded_by_membership_id
      )
      order by entry_row.submitted_at nulls last, entry_row.recorded_at desc
    ),
    '[]'::jsonb
  )
  into realisation_items
  from public.benefit_realisation_entries entry_row
  join public.improvement_benefits benefit_row
    on benefit_row.organisation_id = entry_row.organisation_id
   and benefit_row.id = entry_row.benefit_id
  where entry_row.organisation_id = org_id
    and site_scope_is_valid
    and (
      target_site_unit_id is null
      or benefit_row.site_unit_id = target_site_unit_id
      or exists (
        select 1
        from public.organisation_unit_closure site_scope
        where site_scope.organisation_id = org_id
          and site_scope.ancestor_unit_id = target_site_unit_id
          and site_scope.descendant_unit_id = benefit_row.site_unit_id
      )
    )
    and entry_row.status = 'submitted'
    and private.can_read_improvement_benefit(org_id, entry_row.benefit_id)
    and private.can_validate_benefit_realisation(
      org_id,
      benefit_row.organisational_unit_id
    );

  return jsonb_build_object(
    'benefits', benefit_items,
    'realisation_entries', realisation_items
  );
end;
$$;

create function public.get_suggestion_portfolio(
  target_q text default null,
  target_status text default null,
  target_programme uuid default null,
  target_category uuid default null,
  target_origin_unit uuid default null,
  target_sort text default 'newest',
  target_page integer default 1,
  target_page_size integer default 25,
  target_reviewer text default 'all',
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
  site_scope_is_valid boolean := target_site_unit_id is null
    or private.organisation_unit_matches_semantic_scope(org_id, target_site_unit_id, 'site');
  actor_membership_id uuid;
  reviewer_filter text;
  normalized_sort text;
  normalized_page_size integer;
  normalized_page integer;
  search_pattern text;
  result jsonb;
begin
  if org_id is null then
    raise exception 'suggestion portfolio is not authorised'
      using errcode = '42501';
  end if;

  actor_membership_id := private.current_membership_id(org_id);

  reviewer_filter := case lower(btrim(coalesce(target_reviewer, 'all')))
    when 'mine' then 'mine'
    when 'unassigned' then 'unassigned'
    else 'all'
  end;

  normalized_sort := case target_sort
    when 'oldest' then 'oldest'
    when 'updated' then 'updated'
    when 'title_asc' then 'title_asc'
    else 'newest'
  end;

  normalized_page_size := case target_page_size
    when 50 then 50
    when 100 then 100
    else 25
  end;

  normalized_page := greatest(coalesce(target_page, 1), 1);

  if target_q is null or btrim(target_q) = '' then
    search_pattern := null;
  else
    search_pattern := '%' || private.escape_ilike_literal(btrim(target_q)) || '%';
  end if;

  with coverage as (
    select *
    from private.suggestion_listing_actor_coverage(org_id, actor_membership_id)
  ),
  filtered as (
    select
      suggestion_row.id,
      suggestion_row.suggestion_number,
      suggestion_row.title,
      suggestion_row.status,
      suggestion_row.category_name_snapshot,
      suggestion_row.programme_name_snapshot,
      suggestion_row.origin_unit_name_snapshot,
      suggestion_row.submitted_at,
      suggestion_row.created_at,
      suggestion_row.updated_at,
      active_assignment.reviewer_membership_id as active_reviewer_member_id,
      nullif(
        btrim(
          coalesce(reviewer_membership.display_name, reviewer_profile.display_name)
        ),
        ''
      ) as active_reviewer_display_name,
      active_assignment.assignment_kind as active_reviewer_assignment_kind,
      active_assignment.assigned_at as active_reviewer_assigned_at,
      (
        active_assignment.reviewer_membership_id is not null
        and active_assignment.reviewer_membership_id = actor_membership_id
      ) as is_active_reviewer,
      (
        coverage.has_org_review
        or suggestion_row.review_jurisdiction_unit_id = any (coverage.reviewable_unit_ids)
      ) as can_review,
      (
        coverage.has_org_manage
        or suggestion_row.review_jurisdiction_unit_id = any (coverage.manageable_unit_ids)
      ) as can_manage_review,
      count(*) over () as total_count,
      row_number() over (
        order by
          case normalized_sort
            when 'oldest' then suggestion_row.created_at
          end asc nulls last,
          case normalized_sort
            when 'updated' then suggestion_row.updated_at
            when 'newest' then suggestion_row.created_at
          end desc nulls last,
          case normalized_sort
            when 'title_asc' then suggestion_row.title
          end asc nulls last,
          case
            when normalized_sort in ('oldest', 'title_asc') then suggestion_row.id
          end asc nulls last,
          case
            when normalized_sort in ('newest', 'updated') then suggestion_row.id
          end desc nulls last
      ) as rn
    from public.improvement_suggestions suggestion_row
    cross join coverage
    left join lateral (
      select
        assignment_row.reviewer_membership_id,
        assignment_row.assignment_kind,
        assignment_row.assigned_at
      from public.suggestion_review_assignments assignment_row
      where assignment_row.organisation_id = suggestion_row.organisation_id
        and assignment_row.suggestion_id = suggestion_row.id
        and assignment_row.status = 'active'
      limit 1
    ) active_assignment on true
    left join public.organisation_memberships reviewer_membership
      on reviewer_membership.organisation_id = suggestion_row.organisation_id
      and reviewer_membership.id = active_assignment.reviewer_membership_id
    left join public.profiles reviewer_profile
      on reviewer_profile.user_id = reviewer_membership.user_id
    where suggestion_row.organisation_id = org_id
      and site_scope_is_valid
      and (
        target_site_unit_id is null
        or suggestion_row.site_unit_id = target_site_unit_id
        or exists (
          select 1
          from public.organisation_unit_closure site_scope
          where site_scope.organisation_id = org_id
            and site_scope.ancestor_unit_id = target_site_unit_id
            and site_scope.descendant_unit_id = suggestion_row.site_unit_id
        )
      )
      and private.suggestion_matches_listing_coverage(
        org_id,
        suggestion_row.id,
        suggestion_row.origin_unit_id,
        suggestion_row.review_jurisdiction_unit_id,
        suggestion_row.author_membership_id,
        actor_membership_id,
        coverage.has_org_read,
        coverage.has_self_read,
        coverage.has_org_review,
        coverage.readable_unit_ids,
        coverage.reviewable_unit_ids
      )
      and (target_status is null or suggestion_row.status = target_status)
      and (target_programme is null or suggestion_row.programme_version_id = target_programme)
      and (target_category is null or suggestion_row.category_id = target_category)
      and (target_origin_unit is null or suggestion_row.origin_unit_id = target_origin_unit)
      and (
        search_pattern is null
        or suggestion_row.title ilike search_pattern escape '\'
        or suggestion_row.suggestion_number ilike search_pattern escape '\'
      )
      and (
        reviewer_filter = 'all'
        or (
          reviewer_filter = 'mine'
          and active_assignment.reviewer_membership_id = actor_membership_id
          and (
            coverage.has_org_review
            or suggestion_row.review_jurisdiction_unit_id = any (coverage.reviewable_unit_ids)
            or coverage.has_org_manage
            or suggestion_row.review_jurisdiction_unit_id = any (coverage.manageable_unit_ids)
          )
        )
        or (
          reviewer_filter = 'unassigned'
          and active_assignment.reviewer_membership_id is null
          and (
            coverage.has_org_review
            or suggestion_row.review_jurisdiction_unit_id = any (coverage.reviewable_unit_ids)
            or coverage.has_org_manage
            or suggestion_row.review_jurisdiction_unit_id = any (coverage.manageable_unit_ids)
          )
        )
      )
  ),
  meta as (
    select
      coalesce((select filtered.total_count from filtered limit 1), 0) as total_count
  )
  select jsonb_build_object(
    'items', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', portfolio_row.id,
            'suggestion_number', portfolio_row.suggestion_number,
            'title', portfolio_row.title,
            'status', portfolio_row.status,
            'category_name_snapshot', portfolio_row.category_name_snapshot,
            'programme_name_snapshot', portfolio_row.programme_name_snapshot,
            'origin_unit_name_snapshot', portfolio_row.origin_unit_name_snapshot,
            'submitted_at', portfolio_row.submitted_at,
            'created_at', portfolio_row.created_at,
            'updated_at', portfolio_row.updated_at,
            'active_reviewer_member_id', case
              when portfolio_row.can_view_reviewer_metadata
              then portfolio_row.active_reviewer_member_id
              else null
            end,
            'active_reviewer_display_name', case
              when portfolio_row.can_view_reviewer_metadata
              then portfolio_row.active_reviewer_display_name
              else null
            end,
            'active_reviewer_assignment_kind', case
              when portfolio_row.can_view_reviewer_metadata
              then portfolio_row.active_reviewer_assignment_kind
              else null
            end,
            'active_reviewer_assigned_at', case
              when portfolio_row.can_view_reviewer_metadata
              then portfolio_row.active_reviewer_assigned_at
              else null
            end,
            'is_active_reviewer', case
              when portfolio_row.can_view_reviewer_metadata
              then portfolio_row.is_active_reviewer
              else false
            end,
            'can_review', case
              when portfolio_row.can_view_reviewer_metadata
              then portfolio_row.can_review
              else false
            end,
            'can_manage_review', case
              when portfolio_row.can_view_reviewer_metadata
              then portfolio_row.can_manage_review
              else false
            end
          )
          order by portfolio_row.rn
        )
        from (
          select
            filtered.*,
            (
              filtered.is_active_reviewer
              or filtered.can_review
              or filtered.can_manage_review
            ) as can_view_reviewer_metadata
          from filtered
          cross join meta
          where filtered.rn > (
              least(
                normalized_page,
                greatest(
                  1,
                  ceil(meta.total_count::numeric / normalized_page_size::numeric)::integer
                )
              ) - 1
            ) * normalized_page_size
            and filtered.rn <= least(
              normalized_page,
              greatest(
                1,
                ceil(meta.total_count::numeric / normalized_page_size::numeric)::integer
              )
            ) * normalized_page_size
        ) portfolio_row
      ),
      '[]'::jsonb
    ),
    'total_count', meta.total_count,
    'page', least(
      normalized_page,
      greatest(
        1,
        ceil(meta.total_count::numeric / normalized_page_size::numeric)::integer
      )
    ),
    'page_size', normalized_page_size
  )
  into result
  from meta;

  return result;
end;
$$;

create function public.get_suggestions_overview(target_site_unit_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  site_scope_is_valid boolean := target_site_unit_id is null
    or private.organisation_unit_matches_semantic_scope(org_id, target_site_unit_id, 'site');
  actor_membership_id uuid;
  result jsonb;
begin
  if org_id is null then
    raise exception 'suggestions overview is not authorised'
      using errcode = '42501';
  end if;

  actor_membership_id := private.current_membership_id(org_id);

  select jsonb_build_object(
    'submitted_this_month', count(*) filter (
      where suggestion_row.submitted_at >= date_trunc('month', statement_timestamp())
    ),
    'awaiting_review', count(*) filter (
      where suggestion_row.status in ('submitted', 'under_review')
    ),
    'accepted', count(*) filter (where suggestion_row.status = 'accepted'),
    'implementing', count(*) filter (where suggestion_row.status = 'implementing'),
    'implemented', count(*) filter (where suggestion_row.status = 'implemented'),
    'pipeline', jsonb_build_object(
      'submitted', count(*) filter (where suggestion_row.status = 'submitted'),
      'under_review', count(*) filter (where suggestion_row.status = 'under_review'),
      'accepted', count(*) filter (where suggestion_row.status = 'accepted'),
      'implementing', count(*) filter (where suggestion_row.status = 'implementing'),
      'implemented', count(*) filter (where suggestion_row.status = 'implemented')
    )
  )
  into result
  from public.improvement_suggestions suggestion_row
  cross join private.suggestion_listing_actor_coverage(
    org_id,
    actor_membership_id
  ) coverage
  where suggestion_row.organisation_id = org_id
    and site_scope_is_valid
    and (
      target_site_unit_id is null
      or suggestion_row.site_unit_id = target_site_unit_id
      or exists (
        select 1
        from public.organisation_unit_closure site_scope
        where site_scope.organisation_id = org_id
          and site_scope.ancestor_unit_id = target_site_unit_id
          and site_scope.descendant_unit_id = suggestion_row.site_unit_id
      )
    )
    and private.suggestion_matches_listing_coverage(
      org_id,
      suggestion_row.id,
      suggestion_row.origin_unit_id,
      suggestion_row.review_jurisdiction_unit_id,
      suggestion_row.author_membership_id,
      actor_membership_id,
      coverage.has_org_read,
      coverage.has_self_read,
      coverage.has_org_review,
      coverage.readable_unit_ids,
      coverage.reviewable_unit_ids
    );

  return coalesce(result, '{}'::jsonb);
end;
$$;

create function public.get_suggestion_review_queue(target_site_unit_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  site_scope_is_valid boolean := target_site_unit_id is null
    or private.organisation_unit_matches_semantic_scope(org_id, target_site_unit_id, 'site');
  items jsonb;
begin
  if org_id is null then
    raise exception 'suggestion review queue is not authorised'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', suggestion_row.id,
    'suggestion_number', suggestion_row.suggestion_number,
    'title', suggestion_row.title,
    'status', suggestion_row.status,
    'submitted_at', suggestion_row.submitted_at,
    'category_name', suggestion_row.category_name_snapshot,
    'origin_unit_name', suggestion_row.origin_unit_name_snapshot
  ) order by suggestion_row.submitted_at nulls last), '[]'::jsonb) into items
  from public.improvement_suggestions suggestion_row
  where suggestion_row.organisation_id = org_id
    and site_scope_is_valid
    and (
      target_site_unit_id is null
      or suggestion_row.site_unit_id = target_site_unit_id
      or exists (
        select 1
        from public.organisation_unit_closure site_scope
        where site_scope.organisation_id = org_id
          and site_scope.ancestor_unit_id = target_site_unit_id
          and site_scope.descendant_unit_id = suggestion_row.site_unit_id
      )
    )
    and suggestion_row.status in ('submitted', 'under_review')
    and private.can_review_suggestion(org_id, suggestion_row.review_jurisdiction_unit_id)
    and private.can_read_improvement_suggestion(org_id, suggestion_row.id);
  return jsonb_build_object('items', items);
end; $$;

alter function public.get_benefits_list(text, text, text, text, text, uuid, uuid, uuid, integer, integer, uuid) owner to postgres;
revoke all on function public.get_benefits_list(text, text, text, text, text, uuid, uuid, uuid, integer, integer, uuid) from public, anon;
grant execute on function public.get_benefits_list(text, text, text, text, text, uuid, uuid, uuid, integer, integer, uuid) to authenticated;

alter function public.get_benefits_overview(uuid) owner to postgres;
revoke all on function public.get_benefits_overview(uuid) from public, anon;
grant execute on function public.get_benefits_overview(uuid) to authenticated;

alter function public.get_benefit_validation_queue(uuid) owner to postgres;
revoke all on function public.get_benefit_validation_queue(uuid) from public, anon;
grant execute on function public.get_benefit_validation_queue(uuid) to authenticated;

alter function public.get_suggestion_portfolio(text, text, uuid, uuid, uuid, text, integer, integer, text, uuid) owner to postgres;
revoke all on function public.get_suggestion_portfolio(text, text, uuid, uuid, uuid, text, integer, integer, text, uuid) from public, anon;
grant execute on function public.get_suggestion_portfolio(text, text, uuid, uuid, uuid, text, integer, integer, text, uuid) to authenticated;

alter function public.get_suggestions_overview(uuid) owner to postgres;
revoke all on function public.get_suggestions_overview(uuid) from public, anon;
grant execute on function public.get_suggestions_overview(uuid) to authenticated;

alter function public.get_suggestion_review_queue(uuid) owner to postgres;
revoke all on function public.get_suggestion_review_queue(uuid) from public, anon;
grant execute on function public.get_suggestion_review_queue(uuid) to authenticated;
