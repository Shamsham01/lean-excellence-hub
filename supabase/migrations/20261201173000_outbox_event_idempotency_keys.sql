-- SENTINEL F1: stop non-creation domain events being silently dropped by the
-- outbox idempotency constraint.
--
-- private.domain_event_outbox has UNIQUE (organisation_id, idempotency_key) and
-- private.enqueue_domain_event inserts with ON CONFLICT DO NOTHING. Many
-- transition functions passed the bare resource id as the idempotency key, the
-- same value the resource's creation event (or an earlier transition) had
-- already used, so every later event for that resource was dropped without
-- error (found on hosted 1 Dec 2026; PR #461 fixed HypothesisTestDeleted only).
--
-- Key scheme (the creation events keep their bare ids, so existing rows and
-- any later backfill de-duplicate against them):
--   * One-shot terminal transitions, guarded by a state check that cannot
--     repeat for the same resource:  '<EventType>:' || <resource id>
--   * Transitions that can legitimately repeat for the same resource (state
--     machines that loop, re-recorded results, repeated edits):
--       - function already writes a business audit row: the audit row id is
--         captured (audit_event_id := append_business_audit(...)) and appended:
--         '<EventType>:' || <resource id> || ':' || <audit id>. This is unique
--         per occurrence and joins the outbox row back to its audit row.
--       - function writes no audit row (Gemba observation update, bulk
--         observation delete, training requirement update): a random uuid is
--         appended, because each call is a distinct occurrence and none of
--         them is replayed by the caller.
--   * Wrapper creates that call an inner create in the same transaction:
--     the inner creation event keeps its bare new-row id; the wrapper key is
--     '<EventType>:' || <new row id> so both events land. Covers
--     SuggestionProjectCreated, BenefitCreatedFromCiProject and
--     BenefitCreatedFromSuggestion (review of #463).
--
-- Only the idempotency key argument of private.enqueue_domain_event changes,
-- plus, for the audit-id keys, one declared variable and capturing the return
-- value of the existing append_business_audit call. Every other line of each
-- function is as currently deployed (CREATE OR REPLACE keeps owner, grants,
-- SECURITY DEFINER and the empty search_path). CRLF line endings that three
-- functions carried were normalised to LF (approve_maturity_assessment,
-- deactivate_schedule_definition, submit_maturity_assessment); this is
-- whitespace only. begin_suggestion_review, added after SENTINEL M1, also
-- had CRLF and was normalised the same way.
-- The three wrapper creates above were added after independent review of #463;
-- they follow the same mechanical rule. begin_suggestion_review was added
-- after SENTINEL M1 so a parked suggestion returning to review is not
-- dropped (the already-prefixed key now also includes the audit id).
-- No data backfill here: events already dropped are not recreated by this
-- migration.

CREATE OR REPLACE FUNCTION private.approve_maturity_assessment(target_assessment_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  current_status text;
  assessment_unit_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'maturity assessment approval is not authorised'
      using errcode = '42501';
  end if;

  select assessment_row.status, assessment_row.unit_id
  into current_status, assessment_unit_id
  from public.maturity_assessments assessment_row
  where assessment_row.organisation_id = org_id
    and assessment_row.id = target_assessment_id
    and assessment_row.assessment_type = 'formal'
    and assessment_row.status = 'assessor_review'
  for update;

  if not found then
    raise exception 'maturity assessment is not approvable'
      using errcode = '55000';
  end if;

  if not private.has_scoped_permission(org_id, 'maturity.approve', null, assessment_unit_id) then
    raise exception 'maturity assessment approval is not authorised'
      using errcode = '42501';
  end if;

  perform private.calculate_maturity_assessment_scores(target_assessment_id);

  update public.maturity_assessments
  set status = 'approved',
      approved_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where organisation_id = org_id
    and id = target_assessment_id;

  perform private.append_maturity_assessment_transition(
    org_id,
    target_assessment_id,
    current_status,
    'approved',
    actor_membership_id
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'maturity.assessment.approved',
    target_assessment_id,
    'succeeded',
    '{}'::jsonb
  );

  perform private.enqueue_domain_event(
    org_id,
    target_assessment_id,
    'AssessmentApproved',
    'AssessmentApproved:' || target_assessment_id::text || ':' || audit_event_id::text,
    jsonb_build_object('assessment_id', target_assessment_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.approve_project(target_project_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project approval is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status <> 'submitted' then
    raise exception 'project is not approvable'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project approval is not authorised'
      using errcode = '42501';
  end if;

  update public.ci_projects project_table
  set status = 'approved',
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    'submitted',
    'approved',
    actor_membership_id,
    null
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.approved',
    target_project_id,
    'succeeded',
    '{}'::jsonb
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectApproved',
    'CiProjectApproved:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.cancel_benefit(target_benefit_id uuid, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  benefit_row public.improvement_benefits%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit cancellation is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('benefits');

  select benefit_table.*
  into benefit_row
  from public.improvement_benefits benefit_table
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id
  for update;

  if not found then
    raise exception 'benefit was not found'
      using errcode = 'P0002';
  end if;

  if benefit_row.status in ('realised', 'withdrawn', 'cancelled') then
    raise exception 'benefit is not cancellable'
      using errcode = '55000';
  end if;

  if not private.can_manage_benefit_in_unit(org_id, benefit_row.organisational_unit_id) then
    raise exception 'benefit cancellation is not authorised'
      using errcode = '42501';
  end if;

  if benefit_row.status = 'submitted' then
    update public.benefit_validation_assignments assignment_table
    set status = 'completed',
        completed_at = statement_timestamp()
    where assignment_table.organisation_id = org_id
      and assignment_table.benefit_id = target_benefit_id
      and assignment_table.status = 'active';
  end if;

  update public.improvement_benefits benefit_table
  set status = 'cancelled',
      updated_at = statement_timestamp()
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id;

  perform private.append_benefit_status_history(
    org_id,
    target_benefit_id,
    benefit_row.status,
    'cancelled',
    actor_membership_id,
    target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'benefit.cancelled',
    target_benefit_id,
    'succeeded',
    jsonb_build_object('reason', target_reason)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_benefit_id,
    'BenefitCancelled',
    'BenefitCancelled:' || target_benefit_id::text || ':' || audit_event_id::text,
    jsonb_build_object('benefit_id', target_benefit_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.cancel_problem_solving_case(target_case_id uuid, target_cancellation_rationale text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  case_row public.problem_solving_cases%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'case cancellation is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  if target_cancellation_rationale is null or btrim(target_cancellation_rationale) = '' then
    raise exception 'cancellation requires a rationale'
      using errcode = '22023';
  end if;

  select ps_case.*
  into case_row
  from public.problem_solving_cases ps_case
  where ps_case.organisation_id = org_id
    and ps_case.id = target_case_id
  for update;

  if not found then
    raise exception 'problem solving case not found'
      using errcode = 'P0002';
  end if;

  if case_row.status in ('closed', 'cancelled') then
    raise exception 'case cannot be cancelled from current status'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(org_id, target_case_id) then
    raise exception 'case cancellation is not authorised'
      using errcode = '42501';
  end if;

  update public.problem_solving_cases ps_case
  set status = 'cancelled',
      cancellation_rationale = btrim(target_cancellation_rationale),
      cancelled_at = statement_timestamp(),
      cancelled_by_membership_id = actor_membership_id,
      updated_at = statement_timestamp()
  where ps_case.organisation_id = org_id
    and ps_case.id = target_case_id;

  insert into public.problem_solving_status_history (
    organisation_id,
    case_id,
    from_status,
    to_status,
    changed_by_membership_id,
    rationale
  )
  values (
    org_id,
    target_case_id,
    case_row.status,
    'cancelled',
    actor_membership_id,
    target_cancellation_rationale
  );

  perform private.append_business_audit(
    org_id,
    'problem_solving.case_cancelled',
    target_case_id,
    'succeeded',
    jsonb_build_object('rationale', target_cancellation_rationale)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_case_id,
    'ProblemSolvingCaseCancelled',
    'ProblemSolvingCaseCancelled:' || target_case_id::text,
    jsonb_build_object(
      'case_id', target_case_id,
      'rationale', target_cancellation_rationale
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.cancel_project(target_project_id uuid, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project cancellation is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status in ('completed', 'cancelled') then
    raise exception 'project is not cancellable'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project cancellation is not authorised'
      using errcode = '42501';
  end if;

  update public.ci_projects project_table
  set status = 'cancelled',
      actual_end_at = coalesce(project_table.actual_end_at, statement_timestamp()),
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    project_row.status,
    'cancelled',
    actor_membership_id,
    target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.cancelled',
    target_project_id,
    'succeeded',
    jsonb_build_object('reason', target_reason)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectCancelled',
    'CiProjectCancelled:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.close_problem_solving_case(target_case_id uuid, target_closure_outcome text, target_closure_rationale text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  case_row public.problem_solving_cases%rowtype;
  has_verified_cause boolean;
  has_corrective_countermeasures boolean;
  has_effectiveness_checks boolean;
  all_effectiveness_passed boolean;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'case closure is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select ps_case.*
  into case_row
  from public.problem_solving_cases ps_case
  where ps_case.organisation_id = org_id
    and ps_case.id = target_case_id
  for update;

  if not found then
    raise exception 'problem solving case not found'
      using errcode = 'P0002';
  end if;

  if case_row.status not in ('draft', 'active') then
    raise exception 'case cannot be closed from current status'
      using errcode = '55000';
  end if;

  if not private.can_close_problem_solving_case(org_id, target_case_id) then
    raise exception 'case closure is not authorised'
      using errcode = '42501';
  end if;

  if target_closure_outcome not in (
    'resolved_verified_cause',
    'resolved_without_verified_cause',
    'transferred'
  ) then
    raise exception 'invalid closure outcome'
      using errcode = '22023';
  end if;

  select exists (
    select 1
    from public.problem_solving_hypotheses h
    where h.organisation_id = org_id
      and h.problem_solving_case_id = target_case_id
      and h.status = 'verified'
  )
  into has_verified_cause;

  select exists (
    select 1
    from public.problem_solving_countermeasures cm
    where cm.organisation_id = org_id
      and cm.problem_solving_case_id = target_case_id
      and cm.status in ('selected', 'implementing', 'implemented', 'effective')
  )
  into has_corrective_countermeasures;

  if target_closure_outcome = 'resolved_verified_cause' then
    if not has_verified_cause then
      raise exception 'resolved_verified_cause requires at least one verified hypothesis'
        using errcode = '22023';
    end if;
  end if;

  if target_closure_outcome = 'resolved_without_verified_cause' then
    if target_closure_rationale is null or btrim(target_closure_rationale) = '' then
      raise exception 'resolved_without_verified_cause requires a closure rationale'
        using errcode = '22023';
    end if;

    if has_corrective_countermeasures then
      select exists (
        select 1
        from public.problem_solving_effectiveness_checks eff
        where eff.organisation_id = org_id
          and eff.case_id = target_case_id
      )
      into has_effectiveness_checks;

      if not has_effectiveness_checks then
        raise exception 'corrective countermeasures require effectiveness checks before closure'
          using errcode = '22023';
      end if;
    end if;
  end if;

  select exists (
    select 1
    from public.problem_solving_effectiveness_checks eff
    where eff.organisation_id = org_id
      and eff.case_id = target_case_id
  )
  into has_effectiveness_checks;

  if has_effectiveness_checks then
    select not exists (
      select 1
      from public.problem_solving_effectiveness_checks eff
      where eff.organisation_id = org_id
        and eff.case_id = target_case_id
        and (eff.result is null or eff.result in ('fail', 'inconclusive'))
    )
    into all_effectiveness_passed;

    if not all_effectiveness_passed and target_closure_outcome <> 'transferred' then
      raise exception 'all effectiveness checks must pass before closing as resolved'
        using errcode = '22023';
    end if;
  end if;

  update public.problem_solving_cases ps_case
  set status = 'closed',
      closure_outcome = target_closure_outcome,
      closure_rationale = target_closure_rationale,
      closed_at = statement_timestamp(),
      closed_by_membership_id = actor_membership_id,
      updated_at = statement_timestamp()
  where ps_case.organisation_id = org_id
    and ps_case.id = target_case_id;

  insert into public.problem_solving_status_history (
    organisation_id,
    case_id,
    from_status,
    to_status,
    changed_by_membership_id,
    rationale
  )
  values (
    org_id,
    target_case_id,
    case_row.status,
    'closed',
    actor_membership_id,
    target_closure_outcome || coalesce(': ' || target_closure_rationale, '')
  );

  perform private.append_business_audit(
    org_id,
    'problem_solving.case_closed',
    target_case_id,
    'succeeded',
    jsonb_build_object(
      'closure_outcome', target_closure_outcome,
      'has_verified_cause', has_verified_cause
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    target_case_id,
    'ProblemSolvingCaseClosed',
    'ProblemSolvingCaseClosed:' || target_case_id::text,
    jsonb_build_object(
      'case_id', target_case_id,
      'closure_outcome', target_closure_outcome
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.complete_five_s_audit(target_audit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  audit_row public.five_s_audits%rowtype;
  standard_row public.five_s_standards%rowtype;
  standard_version_row public.five_s_standard_versions%rowtype;
  template_version_row public.template_versions%rowtype;
  unit_row public.organisation_units%rowtype;
  section_row record;
  question_link record;
  derived_result_status text;
  question_scores numeric[];
  question_weights numeric[];
  question_score numeric;
  computed_section_score numeric;
begin
  if not private.can_edit_five_s_audit(org_id, target_audit_id) then
    raise exception '5S audit completion is not authorised'
      using errcode = '42501';
  end if;

  select audit_item.*
  into audit_row
  from public.five_s_audits audit_item
  where audit_item.organisation_id = org_id
    and audit_item.id = target_audit_id
  for update;

  if exists (
    select 1
    from public.template_answers answer_item
    join public.template_questions question_item
      on question_item.organisation_id = answer_item.organisation_id
     and question_item.id = answer_item.question_id
    join public.five_s_standard_versions standard_version
      on standard_version.organisation_id = audit_row.organisation_id
     and standard_version.id = audit_row.standard_version_id
    where answer_item.organisation_id = org_id
      and answer_item.submission_id = audit_row.submission_id
      and coalesce(answer_item.is_not_applicable, false) = false
      and question_item.question_type in ('score', 'number', 'percentage')
      and answer_item.number_value is not null
      and not private.five_s_score_is_on_scale(
        answer_item.number_value,
        private.five_s_resolve_scoring_scale(standard_version.scoring_scale)
      )
  ) then
    raise exception '5S audit has a score outside the published scale'
      using errcode = '22023';
  end if;

  perform private.calculate_five_s_audit_scores(target_audit_id);

  select audit_item.*
  into audit_row
  from public.five_s_audits audit_item
  where audit_item.organisation_id = org_id
    and audit_item.id = target_audit_id;

  select standard_item.*
  into standard_row
  from public.five_s_standards standard_item
  join public.five_s_standard_versions standard_version
    on standard_version.organisation_id = standard_item.organisation_id
   and standard_version.standard_id = standard_item.id
  where standard_version.organisation_id = org_id
    and standard_version.id = audit_row.standard_version_id;

  select standard_version_item.*
  into standard_version_row
  from public.five_s_standard_versions standard_version_item
  where standard_version_item.organisation_id = org_id
    and standard_version_item.id = audit_row.standard_version_id;

  select template_version_item.*
  into template_version_row
  from public.template_versions template_version_item
  where template_version_item.organisation_id = org_id
    and template_version_item.id = standard_version_row.template_version_id;

  select unit_item.*
  into unit_row
  from public.organisation_units unit_item
  where unit_item.organisation_id = org_id
    and unit_item.id = audit_row.unit_id;

  derived_result_status := private.derive_five_s_result_status(
    audit_row.overall_score_percent,
    standard_version_row.result_status_mappings
  );

  for section_row in
    select
      section_item.id,
      section_item.title,
      coalesce(weight_row.weight, 1) as weight
    from public.template_sections section_item
    join public.five_s_standard_versions standard_version
      on standard_version.organisation_id = section_item.organisation_id
     and standard_version.template_version_id = section_item.template_version_id
    left join public.five_s_section_weights weight_row
      on weight_row.organisation_id = section_item.organisation_id
     and weight_row.standard_version_id = standard_version.id
     and weight_row.section_id = section_item.id
    where section_item.organisation_id = org_id
      and standard_version.id = audit_row.standard_version_id
    order by section_item.position
  loop
    question_scores := array[]::numeric[];
    question_weights := array[]::numeric[];

    for question_link in
        select
          question_scoring.weight,
          question_scoring.scoring_metadata,
          question_item.question_type,
          answer_item.is_not_applicable,
          answer_item.text_value,
          answer_item.number_value,
          answer_item.json_value
        from public.five_s_question_scoring question_scoring
        join public.template_questions question_item
          on question_item.organisation_id = question_scoring.organisation_id
         and question_item.id = question_scoring.question_id
         and question_item.section_id = section_row.id
        left join public.template_answers answer_item
          on answer_item.organisation_id = question_scoring.organisation_id
         and answer_item.submission_id = audit_row.submission_id
         and answer_item.question_id = question_scoring.question_id
        where question_scoring.organisation_id = org_id
          and question_scoring.standard_version_id = audit_row.standard_version_id
          and question_scoring.contributes_to_score = true
      loop
        question_score := private.extract_scored_answer_value(
          question_link.question_type,
          question_link.scoring_metadata,
          coalesce(question_link.is_not_applicable, false),
          question_link.text_value,
          question_link.number_value,
          question_link.json_value
        );
        if question_link.question_type in ('score', 'number', 'percentage')
          and question_score is not null
          and not private.five_s_score_is_on_scale(
            question_score,
            private.five_s_resolve_scoring_scale(standard_version_row.scoring_scale)
          ) then
          raise exception '5S audit has a score outside the published scale'
            using errcode = '22023';
        end if;
        if question_link.question_type in ('score', 'number', 'percentage') then
          question_score := private.five_s_normalise_score_percent(
            question_link.question_type,
            question_score,
            standard_version_row.scoring_scale
          );
        end if;
        if question_score is not null then
          question_scores := array_append(question_scores, question_score);
          question_weights := array_append(question_weights, question_link.weight);
        end if;
      end loop;

      computed_section_score := private.weighted_average(
        question_scores,
        question_weights,
        standard_version_row.weighting_enabled
      );

      insert into public.five_s_audit_score_snapshots (
        organisation_id, audit_id, section_id, section_name_snapshot, score_percent, weight
      )
      values (
        org_id,
        target_audit_id,
        section_row.id,
        section_row.title,
        round(coalesce(computed_section_score, 0), 2),
        section_row.weight
      );
  end loop;

  update public.five_s_audits
  set status = 'completed',
      completed_at = statement_timestamp(),
      target_percent = standard_version_row.target_threshold_percent,
      result_status = derived_result_status,
      standard_name_snapshot = standard_row.display_name,
      template_version_number_snapshot = template_version_row.version_number,
      unit_name_snapshot = unit_row.name,
      unit_code_snapshot = unit_row.code
  where organisation_id = org_id
    and id = target_audit_id;

  perform private.complete_template_submission(audit_row.submission_id);

  if audit_row.schedule_occurrence_id is not null then
    perform private.complete_schedule_occurrence(
      audit_row.schedule_occurrence_id,
      target_audit_id
    );
  end if;

  perform private.append_business_audit(
    org_id, 'five_s.audit.completed', target_audit_id, 'succeeded',
    jsonb_build_object('overall_score_percent', audit_row.overall_score_percent)
  );

  perform private.enqueue_domain_event(
    org_id, target_audit_id, 'FiveSAuditCompleted', 'FiveSAuditCompleted:' || target_audit_id::text,
    jsonb_build_object('audit_id', target_audit_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.complete_gemba_walk(target_walk_id uuid, target_summary_notes text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  walk_row public.gemba_walks%rowtype;
  definition_row public.gemba_definitions%rowtype;
  definition_version_row public.gemba_definition_versions%rowtype;
  template_version_row public.template_versions%rowtype;
  unit_row public.organisation_units%rowtype;
begin
  if not private.can_edit_gemba_walk(org_id, target_walk_id) then
    raise exception 'gemba walk completion is not authorised'
      using errcode = '42501';
  end if;

  select walk_item.*
  into walk_row
  from public.gemba_walks walk_item
  where walk_item.organisation_id = org_id
    and walk_item.id = target_walk_id
  for update;

  if private.count_unanswered_required_gemba_questions(
    org_id,
    target_walk_id
  ) > 0 then
    raise exception 'required gemba walk questions are unanswered'
      using errcode = '55000';
  end if;

  select definition_item.*
  into definition_row
  from public.gemba_definitions definition_item
  join public.gemba_definition_versions definition_version
    on definition_version.organisation_id = definition_item.organisation_id
   and definition_version.definition_id = definition_item.id
  where definition_version.organisation_id = org_id
    and definition_version.id = walk_row.definition_version_id;

  select definition_version_item.*
  into definition_version_row
  from public.gemba_definition_versions definition_version_item
  where definition_version_item.organisation_id = org_id
    and definition_version_item.id = walk_row.definition_version_id;

  select template_version_item.*
  into template_version_row
  from public.template_versions template_version_item
  where template_version_item.organisation_id = org_id
    and template_version_item.id = definition_version_row.template_version_id;

  select unit_item.*
  into unit_row
  from public.organisation_units unit_item
  where unit_item.organisation_id = org_id
    and unit_item.id = walk_row.unit_id;

  update public.gemba_walks
  set status = 'completed',
      completed_at = statement_timestamp(),
      summary_notes = target_summary_notes,
      definition_name_snapshot = definition_row.display_name,
      template_version_number_snapshot = template_version_row.version_number,
      unit_name_snapshot = unit_row.name,
      unit_code_snapshot = unit_row.code
  where organisation_id = org_id
    and id = target_walk_id;

  perform private.complete_template_submission(walk_row.submission_id);

  if walk_row.schedule_occurrence_id is not null then
    perform private.complete_schedule_occurrence(
      walk_row.schedule_occurrence_id,
      target_walk_id
    );
  end if;

  perform private.enqueue_domain_event(
    org_id, target_walk_id, 'GembaWalkCompleted', 'GembaWalkCompleted:' || target_walk_id::text,
    jsonb_build_object('walk_id', target_walk_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.complete_hypothesis_test(target_hypothesis_test_id uuid, target_actual_result text, target_conclusion text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  test_row public.problem_solving_hypothesis_tests%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'hypothesis test completion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  if target_conclusion not in ('supports', 'refutes', 'inconclusive') then
    raise exception 'invalid conclusion; must be supports, refutes, or inconclusive'
      using errcode = '22023';
  end if;

  if target_actual_result is null or btrim(target_actual_result) = '' then
    raise exception 'actual_result is required to complete a test'
      using errcode = '22023';
  end if;

  select t.*
  into test_row
  from public.problem_solving_hypothesis_tests t
  where t.organisation_id = org_id
    and t.id = target_hypothesis_test_id
  for update;

  if not found then
    raise exception 'hypothesis test not found'
      using errcode = 'P0002';
  end if;

  if test_row.completed_date is not null then
    raise exception 'hypothesis test is already completed'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(
    org_id,
    test_row.problem_solving_case_id
  ) then
    raise exception 'hypothesis test completion is not authorised'
      using errcode = '42501';
  end if;

  update public.problem_solving_hypothesis_tests t
  set actual_result  = btrim(target_actual_result),
      conclusion     = target_conclusion,
      completed_date = current_date,
      updated_at     = statement_timestamp()
  where t.organisation_id = org_id
    and t.id = target_hypothesis_test_id;

  perform private.append_business_audit(
    org_id,
    'hypothesis_test.completed',
    test_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'test_id', target_hypothesis_test_id,
      'hypothesis_id', test_row.hypothesis_id,
      'conclusion', target_conclusion
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    test_row.problem_solving_case_id,
    'HypothesisTestCompleted',
    'HypothesisTestCompleted:' || target_hypothesis_test_id::text,
    jsonb_build_object(
      'test_id', target_hypothesis_test_id,
      'hypothesis_id', test_row.hypothesis_id,
      'conclusion', target_conclusion,
      'case_id', test_row.problem_solving_case_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.complete_problem_solving_session(target_session_id uuid, target_summary text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  session_row public.problem_solving_sessions%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'session completion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select ps_session.*
  into session_row
  from public.problem_solving_sessions ps_session
  where ps_session.organisation_id = org_id
    and ps_session.id = target_session_id
  for update;

  if not found then
    raise exception 'session not found'
      using errcode = 'P0002';
  end if;

  if session_row.status <> 'in_progress' then
    raise exception 'only in-progress sessions can be completed'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(org_id, session_row.case_id)
    and session_row.facilitator_membership_id <> actor_membership_id then
    raise exception 'session completion is not authorised'
      using errcode = '42501';
  end if;

  update public.problem_solving_sessions ps_session
  set status = 'completed',
      completed_at = statement_timestamp(),
      summary = target_summary,
      updated_at = statement_timestamp()
  where ps_session.organisation_id = org_id
    and ps_session.id = target_session_id;

  perform private.append_business_audit(
    org_id,
    'problem_solving.session_completed',
    session_row.case_id,
    'succeeded',
    jsonb_build_object('session_id', target_session_id)
  );

  perform private.enqueue_domain_event(
    org_id,
    session_row.case_id,
    'ProblemSolvingSessionCompleted',
    'ProblemSolvingSessionCompleted:' || target_session_id::text,
    jsonb_build_object(
      'case_id', session_row.case_id,
      'session_id', target_session_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.complete_project(target_project_id uuid, target_outcome_summary text, target_lessons_learned text DEFAULT NULL::text, target_sustainment_summary text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project completion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  if target_outcome_summary is null or btrim(target_outcome_summary) = '' then
    raise exception 'project completion requires an outcome summary'
      using errcode = '22023';
  end if;

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status not in ('active', 'on_hold') then
    raise exception 'project is not completable'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project completion is not authorised'
      using errcode = '42501';
  end if;

  insert into public.ci_project_completion_snapshots (
    organisation_id,
    project_id,
    outcome_summary,
    lessons_learned,
    sustainment_summary,
    captured_by_membership_id
  )
  values (
    org_id,
    target_project_id,
    btrim(target_outcome_summary),
    target_lessons_learned,
    target_sustainment_summary,
    actor_membership_id
  );

  update public.ci_projects project_table
  set status = 'completed',
      actual_end_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    project_row.status,
    'completed',
    actor_membership_id,
    null
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.completed',
    target_project_id,
    'succeeded',
    jsonb_build_object('outcome_summary', btrim(target_outcome_summary))
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectCompleted',
    'CiProjectCompleted:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.deactivate_schedule_definition(target_schedule_definition_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  schedule_timezone text;
begin
  if org_id is null
    or not private.can_manage_schedule_definition(org_id, target_schedule_definition_id) then
    raise exception 'schedule deactivation is not authorised'
      using errcode = '42501';
  end if;

  update public.schedule_definitions schedule_row
  set status = 'inactive',
      version_number = schedule_row.version_number + 1
  where schedule_row.organisation_id = org_id
    and schedule_row.id = target_schedule_definition_id
    and schedule_row.status = 'active';

  if not found then
    raise exception 'schedule definition is not active'
      using errcode = '55000';
  end if;

  select schedule_row.timezone
  into schedule_timezone
  from public.schedule_definitions schedule_row
  where schedule_row.organisation_id = org_id
    and schedule_row.id = target_schedule_definition_id;

  update public.schedule_occurrences occurrence_row
  set lifecycle_status = 'cancelled'
  where occurrence_row.organisation_id = org_id
    and occurrence_row.schedule_definition_id = target_schedule_definition_id
    and occurrence_row.lifecycle_status = 'open'
    and occurrence_row.planned_local_date >= timezone(schedule_timezone, statement_timestamp())::date;

  audit_event_id := private.append_business_audit(
    org_id,
    'schedule.deactivated',
    target_schedule_definition_id,
    'succeeded',
    jsonb_build_object('schedule_definition_id', target_schedule_definition_id)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_schedule_definition_id,
    'ScheduleUpdated',
    target_schedule_definition_id::text || ':deactivated:' || audit_event_id::text,
    jsonb_build_object('status', 'inactive')
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.delete_gemba_observation(target_walk_id uuid, target_observation_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
begin
  perform private.require_editable_gemba_observation(
    target_walk_id,
    target_observation_id
  );

  perform private.unlink_gemba_observation_evidence(
    org_id,
    target_walk_id,
    array[target_observation_id]
  );

  delete from public.gemba_walk_observations
  where organisation_id = org_id
    and id = target_observation_id
    and walk_id = target_walk_id;

  perform private.enqueue_domain_event(
    org_id,
    target_walk_id,
    'GembaObservationDeleted',
    'GembaObservationDeleted:' || target_observation_id::text,
    jsonb_build_object('observation_id', target_observation_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.delete_gemba_observations(target_walk_id uuid, target_observation_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  requested_ids uuid[];
  deleted_count integer;
begin
  if org_id is null
    or not private.can_edit_gemba_walk(org_id, target_walk_id) then
    raise exception 'gemba observation deletion is not authorised'
      using errcode = '42501';
  end if;

  select coalesce(array_agg(distinct observation_id), array[]::uuid[])
  into requested_ids
  from unnest(coalesce(target_observation_ids, array[]::uuid[])) as observation_id
  where observation_id is not null;

  if coalesce(array_length(requested_ids, 1), 0) = 0 then
    raise exception 'gemba observation ids are required'
      using errcode = '22023';
  end if;

  if (
    select count(*)
    from public.gemba_walk_observations observation_item
    where observation_item.organisation_id = org_id
      and observation_item.walk_id = target_walk_id
      and observation_item.id = any(requested_ids)
  ) <> array_length(requested_ids, 1) then
    raise exception 'gemba observation deletion is not authorised'
      using errcode = '42501';
  end if;

  perform private.unlink_gemba_observation_evidence(
    org_id,
    target_walk_id,
    requested_ids
  );

  delete from public.gemba_walk_observations
  where organisation_id = org_id
    and walk_id = target_walk_id
    and id = any(requested_ids);

  get diagnostics deleted_count = row_count;

  perform private.enqueue_domain_event(
    org_id,
    target_walk_id,
    'GembaObservationsDeleted',
    'GembaObservationsDeleted:' || target_walk_id::text || ':' || gen_random_uuid()::text,
    jsonb_build_object(
      'observation_ids', to_jsonb(requested_ids),
      'deleted_count', deleted_count
    )
  );

  return deleted_count;
end;
$function$;

CREATE OR REPLACE FUNCTION private.hold_project(target_project_id uuid, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project hold is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status <> 'active' then
    raise exception 'project is not holdable'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project hold is not authorised'
      using errcode = '42501';
  end if;

  update public.ci_projects project_table
  set status = 'on_hold',
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    'active',
    'on_hold',
    actor_membership_id,
    target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.held',
    target_project_id,
    'succeeded',
    jsonb_build_object('reason', target_reason)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectHeld',
    'CiProjectHeld:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.mark_benefit_realised(target_benefit_id uuid, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  benefit_row public.improvement_benefits%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit realisation completion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('benefits');

  select benefit_table.*
  into benefit_row
  from public.improvement_benefits benefit_table
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id
  for update;

  if not found or benefit_row.status <> 'realising' then
    raise exception 'benefit cannot be marked realised'
      using errcode = '55000';
  end if;

  if not private.can_manage_benefit_in_unit(org_id, benefit_row.organisational_unit_id) then
    raise exception 'benefit realisation completion is not authorised'
      using errcode = '42501';
  end if;

  update public.improvement_benefits benefit_table
  set status = 'realised',
      updated_at = statement_timestamp()
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id;

  perform private.append_benefit_status_history(
    org_id,
    target_benefit_id,
    'realising',
    'realised',
    actor_membership_id,
    target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'benefit.realised',
    target_benefit_id,
    'succeeded',
    jsonb_build_object('reason', target_reason)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_benefit_id,
    'BenefitRealised',
    'BenefitRealised:' || target_benefit_id::text || ':' || audit_event_id::text,
    jsonb_build_object('benefit_id', target_benefit_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.move_problem_solving_stage(target_case_id uuid, target_stage_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  case_row public.problem_solving_cases%rowtype;
  stage_belongs boolean;
  previous_stage_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'stage movement is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select ps_case.*
  into case_row
  from public.problem_solving_cases ps_case
  where ps_case.organisation_id = org_id
    and ps_case.id = target_case_id
  for update;

  if not found then
    raise exception 'problem solving case not found'
      using errcode = 'P0002';
  end if;

  if case_row.status <> 'active' then
    raise exception 'stage movement requires an active case'
      using errcode = '55000';
  end if;

  if case_row.method_version_id is null then
    raise exception 'case has no pinned method version'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(org_id, target_case_id) then
    raise exception 'stage movement is not authorised'
      using errcode = '42501';
  end if;

  select exists (
    select 1
    from public.problem_solving_method_stages stage
    where stage.organisation_id = org_id
      and stage.id = target_stage_id
      and stage.method_version_id = case_row.method_version_id
  )
  into stage_belongs;

  if not stage_belongs then
    raise exception 'target stage does not belong to the pinned method version'
      using errcode = '22023';
  end if;

  previous_stage_id := case_row.current_method_stage_id;

  update public.problem_solving_cases ps_case
  set current_method_stage_id = target_stage_id,
      updated_at = statement_timestamp()
  where ps_case.organisation_id = org_id
    and ps_case.id = target_case_id;

  insert into public.problem_solving_stage_history (
    organisation_id,
    case_id,
    from_stage_id,
    to_stage_id,
    changed_by_membership_id
  )
  values (
    org_id,
    target_case_id,
    previous_stage_id,
    target_stage_id,
    actor_membership_id
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'problem_solving.stage_moved',
    target_case_id,
    'succeeded',
    jsonb_build_object(
      'from_stage_id', previous_stage_id,
      'to_stage_id', target_stage_id
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    target_case_id,
    'ProblemSolvingStageMoved',
    'ProblemSolvingStageMoved:' || target_case_id::text || ':' || audit_event_id::text,
    jsonb_build_object(
      'case_id', target_case_id,
      'from_stage_id', previous_stage_id,
      'to_stage_id', target_stage_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.record_effectiveness_result(target_effectiveness_check_id uuid, target_result text, target_actual_numeric numeric DEFAULT NULL::numeric, target_verification_rationale text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  check_row public.problem_solving_effectiveness_checks%rowtype;
  note_text text;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'effectiveness result recording is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  if target_result not in ('pass', 'fail', 'inconclusive') then
    raise exception 'invalid effectiveness result'
      using errcode = '22023';
  end if;

  note_text := nullif(btrim(coalesce(target_verification_rationale, '')), '');

  if target_result in ('fail', 'inconclusive') and note_text is null then
    raise exception 'result note is required for fail and inconclusive'
      using errcode = '22023';
  end if;

  select eff.*
  into check_row
  from public.problem_solving_effectiveness_checks eff
  where eff.organisation_id = org_id
    and eff.id = target_effectiveness_check_id
  for update;

  if not found then
    raise exception 'effectiveness check not found'
      using errcode = 'P0002';
  end if;

  if not private.can_manage_problem_solving_case(org_id, check_row.case_id) then
    raise exception 'effectiveness result recording is not authorised'
      using errcode = '42501';
  end if;

  perform private.require_problem_solving_case_open_for_mutation(
    org_id,
    check_row.case_id,
    'case is closed; effectiveness cannot be changed'
  );

  update public.problem_solving_effectiveness_checks eff
  set result = target_result,
      actual_numeric = target_actual_numeric,
      result_rationale = note_text,
      verified_by_membership_id = actor_membership_id,
      verified_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where eff.organisation_id = org_id
    and eff.id = target_effectiveness_check_id;

  audit_event_id := private.append_business_audit(
    org_id,
    'problem_solving.effectiveness_recorded',
    check_row.case_id,
    'succeeded',
    jsonb_build_object(
      'effectiveness_check_id', target_effectiveness_check_id,
      'result', target_result,
      'note', note_text
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    check_row.case_id,
    'ProblemSolvingEffectivenessRecorded',
    'ProblemSolvingEffectivenessRecorded:' || target_effectiveness_check_id::text || ':' || audit_event_id::text,
    jsonb_build_object(
      'case_id', check_row.case_id,
      'effectiveness_check_id', target_effectiveness_check_id,
      'result', target_result
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.reject_cause_hypothesis(target_hypothesis_id uuid, target_rejection_rationale text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  hypothesis_row public.problem_solving_hypotheses%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'hypothesis rejection is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select h.*
  into hypothesis_row
  from public.problem_solving_hypotheses h
  where h.organisation_id = org_id
    and h.id = target_hypothesis_id
  for update;

  if not found then
    raise exception 'hypothesis not found'
      using errcode = 'P0002';
  end if;

  if hypothesis_row.status in ('verified', 'rejected', 'superseded') then
    raise exception 'hypothesis is not in a rejectable state'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(
    org_id,
    hypothesis_row.problem_solving_case_id
  ) then
    raise exception 'hypothesis rejection is not authorised'
      using errcode = '42501';
  end if;

  update public.problem_solving_hypotheses h
  set status                  = 'rejected',
      rejected_by_membership_id = actor_membership_id,
      rejected_at             = statement_timestamp(),
      rejection_rationale     = target_rejection_rationale,
      updated_at              = statement_timestamp()
  where h.organisation_id = org_id
    and h.id = target_hypothesis_id;

  perform private.append_hypothesis_status_history(
    org_id, target_hypothesis_id,
    hypothesis_row.status, 'rejected',
    actor_membership_id, target_rejection_rationale
  );

  perform private.append_business_audit(
    org_id,
    'hypothesis.rejected',
    hypothesis_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'hypothesis_id', target_hypothesis_id,
      'from_status', hypothesis_row.status,
      'rationale', target_rejection_rationale
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    hypothesis_row.problem_solving_case_id,
    'HypothesisRejected',
    'HypothesisRejected:' || target_hypothesis_id::text,
    jsonb_build_object(
      'hypothesis_id', target_hypothesis_id,
      'case_id', hypothesis_row.problem_solving_case_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.reject_countermeasure(target_countermeasure_id uuid, target_rationale text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  cm_row public.problem_solving_countermeasures%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'countermeasure rejection is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select cm.*
  into cm_row
  from public.problem_solving_countermeasures cm
  where cm.organisation_id = org_id
    and cm.id = target_countermeasure_id
  for update;

  if not found then
    raise exception 'countermeasure not found'
      using errcode = 'P0002';
  end if;

  if cm_row.status <> 'proposed' then
    raise exception 'countermeasure is not in proposed status'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(org_id, cm_row.problem_solving_case_id) then
    raise exception 'countermeasure rejection is not authorised'
      using errcode = '42501';
  end if;

  update public.problem_solving_countermeasures cm_table
  set status = 'rejected',
      rejected_by_membership_id = actor_membership_id,
      rejected_at = statement_timestamp(),
      rejected_rationale = target_rationale,
      updated_at = statement_timestamp()
  where cm_table.organisation_id = org_id
    and cm_table.id = target_countermeasure_id;

  perform private.append_business_audit(
    org_id,
    'problem_solving.countermeasure_rejected',
    cm_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object('countermeasure_id', target_countermeasure_id)
  );

  perform private.enqueue_domain_event(
    org_id,
    cm_row.problem_solving_case_id,
    'ProblemSolvingCountermeasureRejected',
    'ProblemSolvingCountermeasureRejected:' || target_countermeasure_id::text,
    jsonb_build_object(
      'case_id', cm_row.problem_solving_case_id,
      'countermeasure_id', target_countermeasure_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.release_containment(target_containment_id uuid, target_release_rationale text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  containment_row public.problem_solving_containments%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'containment release is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select c.*
  into containment_row
  from public.problem_solving_containments c
  where c.organisation_id = org_id
    and c.id = target_containment_id
  for update;

  if not found then
    raise exception 'containment not found'
      using errcode = 'P0002';
  end if;

  if containment_row.status = 'released' then
    raise exception 'containment is already released'
      using errcode = '55000';
  end if;

  if containment_row.status = 'proposed' then
    raise exception 'proposed containments cannot be released without activation'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(
    org_id,
    containment_row.problem_solving_case_id
  ) then
    raise exception 'containment release is not authorised'
      using errcode = '42501';
  end if;

  update public.problem_solving_containments c
  set status            = 'released',
      is_still_required = false,
      released_at       = statement_timestamp(),
      release_rationale = target_release_rationale,
      updated_at        = statement_timestamp()
  where c.organisation_id = org_id
    and c.id = target_containment_id;

  perform private.append_business_audit(
    org_id,
    'containment.released',
    containment_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'containment_id', target_containment_id,
      'release_rationale', target_release_rationale
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    containment_row.problem_solving_case_id,
    'ContainmentReleased',
    'ContainmentReleased:' || target_containment_id::text,
    jsonb_build_object(
      'containment_id', target_containment_id,
      'case_id', containment_row.problem_solving_case_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.remove_training_requirement(target_requirement_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  requirement_row public.training_requirements%rowtype;
  version_row public.training_curriculum_versions%rowtype;
begin
  if org_id is null
    or not private.can_manage_training_curriculum(org_id) then
    raise exception 'training requirement removal is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('training');

  select requirement_registry.*
  into requirement_row
  from public.training_requirements requirement_registry
  where requirement_registry.organisation_id = org_id
    and requirement_registry.id = target_requirement_id;

  if not found then
    raise exception 'training requirement not found'
      using errcode = 'P0002';
  end if;

  select version_registry.*
  into version_row
  from public.training_curriculum_versions version_registry
  where version_registry.organisation_id = org_id
    and version_registry.id = requirement_row.curriculum_version_id
    and version_registry.status = 'draft'
  for update;

  if not found then
    raise exception 'draft curriculum version not found'
      using errcode = 'P0002';
  end if;

  delete from public.training_requirements requirement_registry
  where requirement_registry.organisation_id = org_id
    and requirement_registry.id = target_requirement_id;

  perform private.enqueue_domain_event(
    org_id,
    requirement_row.course_id,
    'TrainingRequirementChanged',
    'TrainingRequirementChanged:removed:' || target_requirement_id::text,
    jsonb_build_object(
      'curriculum_version_id', requirement_row.curriculum_version_id,
      'removed', true
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.resume_project(target_project_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project resume is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status <> 'on_hold' then
    raise exception 'project is not resumable'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project resume is not authorised'
      using errcode = '42501';
  end if;

  update public.ci_projects project_table
  set status = 'active',
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    'on_hold',
    'active',
    actor_membership_id,
    null
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.resumed',
    target_project_id,
    'succeeded',
    '{}'::jsonb
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectResumed',
    'CiProjectResumed:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.return_benefit_to_draft(target_benefit_id uuid, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  benefit_row public.improvement_benefits%rowtype;
  forecast_version_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit return to draft is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('benefits');

  select benefit_table.*
  into benefit_row
  from public.improvement_benefits benefit_table
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id
  for update;

  if not found or benefit_row.status <> 'submitted' then
    raise exception 'benefit cannot be returned to draft'
      using errcode = '55000';
  end if;

  if benefit_row.owner_membership_id <> actor_membership_id
    and not private.can_manage_benefit_in_unit(org_id, benefit_row.organisational_unit_id) then
    raise exception 'benefit return to draft is not authorised'
      using errcode = '42501';
  end if;

  update public.benefit_validation_assignments assignment_table
  set status = 'completed',
      completed_at = statement_timestamp()
  where assignment_table.organisation_id = org_id
    and assignment_table.benefit_id = target_benefit_id
    and assignment_table.status = 'active';

  forecast_version_id := benefit_row.current_forecast_version_id;

  if forecast_version_id is not null then
    update public.benefit_forecast_versions version_table
    set lifecycle = 'draft',
        submitted_at = null
    where version_table.organisation_id = org_id
      and version_table.id = forecast_version_id
      and version_table.lifecycle = 'submitted';
  end if;

  update public.improvement_benefits benefit_table
  set status = 'draft',
      updated_at = statement_timestamp()
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id;

  perform private.append_benefit_status_history(
    org_id,
    target_benefit_id,
    'submitted',
    'draft',
    actor_membership_id,
    target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'benefit.returned_to_draft',
    target_benefit_id,
    'succeeded',
    jsonb_build_object('reason', target_reason)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_benefit_id,
    'BenefitReturnedToDraft',
    'BenefitReturnedToDraft:' || target_benefit_id::text || ':' || audit_event_id::text,
    jsonb_build_object('benefit_id', target_benefit_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.return_project_to_draft(target_project_id uuid, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project return to draft is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status not in ('submitted', 'approved') then
    raise exception 'project cannot be returned to draft'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project return to draft is not authorised'
      using errcode = '42501';
  end if;

  update public.ci_projects project_table
  set status = 'draft',
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    project_row.status,
    'draft',
    actor_membership_id,
    target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.returned_to_draft',
    target_project_id,
    'succeeded',
    jsonb_build_object('reason', target_reason)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectReturnedToDraft',
    'CiProjectReturnedToDraft:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.revoke_recognition(target_award_id uuid, target_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  award_row public.recognition_awards%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'recognition revoke is not authorised' using errcode = '42501';
  end if;
  perform private.assert_current_organisation_module_entitled('recognition');

  select award_table.* into award_row from public.recognition_awards award_table
  where award_table.organisation_id = org_id and award_table.id = target_award_id for update;
  if not found then raise exception 'recognition award not found' using errcode = 'P0002'; end if;
  if award_row.status = 'revoked' then
    raise exception 'recognition award is already revoked' using errcode = '55000';
  end if;
  if not private.has_scoped_permission(org_id, 'recognition.manage', null, null)
    and not private.has_scoped_permission(org_id, 'recognition.manage', null, award_row.organisational_unit_id) then
    raise exception 'recognition revoke is not authorised' using errcode = '42501';
  end if;
  insert into public.recognition_revocations (
    organisation_id, recognition_award_id, revoked_by_membership_id, reason
  ) values (org_id, target_award_id, actor_membership_id, btrim(target_reason));
  update public.recognition_awards set status = 'revoked'
  where organisation_id = org_id and id = target_award_id;
  perform private.append_business_audit(org_id, 'recognition.revoked', target_award_id, 'succeeded', '{}'::jsonb);
  perform private.enqueue_domain_event(org_id, target_award_id, 'RecognitionRevoked', 'RecognitionRevoked:' || target_award_id::text, '{}'::jsonb);
  return true;
end; $function$;

CREATE OR REPLACE FUNCTION private.revoke_training_completion(target_completion_id uuid, target_notes text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
begin
  if org_id is null
    or not private.can_manage_training_completions(org_id) then
    raise exception 'training completion revoke is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('training');

  update public.training_completions completion_row
  set
    status = 'revoked',
    notes = coalesce(target_notes, completion_row.notes),
    updated_at = statement_timestamp()
  where completion_row.organisation_id = org_id
    and completion_row.id = target_completion_id
    and completion_row.status = 'completed';

  if not found then
    raise exception 'active completion not found'
      using errcode = 'P0002';
  end if;

  perform private.enqueue_domain_event(
    org_id,
    target_completion_id,
    'TrainingCompletionRevoked',
    'TrainingCompletionRevoked:' || target_completion_id::text,
    '{}'::jsonb
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.select_countermeasure(target_countermeasure_id uuid, target_rationale text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  cm_row public.problem_solving_countermeasures%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'countermeasure selection is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select cm.*
  into cm_row
  from public.problem_solving_countermeasures cm
  where cm.organisation_id = org_id
    and cm.id = target_countermeasure_id
  for update;

  if not found then
    raise exception 'countermeasure not found'
      using errcode = 'P0002';
  end if;

  if cm_row.status <> 'proposed' then
    raise exception 'countermeasure is not in proposed status'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(org_id, cm_row.problem_solving_case_id) then
    raise exception 'countermeasure selection is not authorised'
      using errcode = '42501';
  end if;

  update public.problem_solving_countermeasures cm_table
  set status = 'selected',
      selected_by_membership_id = actor_membership_id,
      selected_at = statement_timestamp(),
      selected_rationale = target_rationale,
      updated_at = statement_timestamp()
  where cm_table.organisation_id = org_id
    and cm_table.id = target_countermeasure_id;

  perform private.append_business_audit(
    org_id,
    'problem_solving.countermeasure_selected',
    cm_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object('countermeasure_id', target_countermeasure_id)
  );

  perform private.enqueue_domain_event(
    org_id,
    cm_row.problem_solving_case_id,
    'ProblemSolvingCountermeasureSelected',
    'ProblemSolvingCountermeasureSelected:' || target_countermeasure_id::text,
    jsonb_build_object(
      'case_id', cm_row.problem_solving_case_id,
      'countermeasure_id', target_countermeasure_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.start_benefit_realisation(target_benefit_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  benefit_row public.improvement_benefits%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit realisation start is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('benefits');

  select benefit_table.*
  into benefit_row
  from public.improvement_benefits benefit_table
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id
  for update;

  if not found or benefit_row.status <> 'approved' then
    raise exception 'benefit cannot start realisation'
      using errcode = '55000';
  end if;

  if not private.can_manage_benefit_in_unit(org_id, benefit_row.organisational_unit_id) then
    raise exception 'benefit realisation start is not authorised'
      using errcode = '42501';
  end if;

  update public.improvement_benefits benefit_table
  set status = 'realising',
      updated_at = statement_timestamp()
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id;

  perform private.append_benefit_status_history(
    org_id,
    target_benefit_id,
    'approved',
    'realising',
    actor_membership_id,
    null
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'benefit.realisation_started',
    target_benefit_id,
    'succeeded',
    '{}'::jsonb
  );

  perform private.enqueue_domain_event(
    org_id,
    target_benefit_id,
    'BenefitRealisationStarted',
    'BenefitRealisationStarted:' || target_benefit_id::text || ':' || audit_event_id::text,
    jsonb_build_object('benefit_id', target_benefit_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.start_project(target_project_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project start is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status <> 'approved' then
    raise exception 'project is not startable'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project start is not authorised'
      using errcode = '42501';
  end if;

  perform private.instantiate_ci_project_phases(org_id, target_project_id);

  update public.ci_projects project_table
  set status = 'active',
      actual_start_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.lock_ci_project_metrics(org_id, target_project_id);

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    'approved',
    'active',
    actor_membership_id,
    null
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.started',
    target_project_id,
    'succeeded',
    '{}'::jsonb
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectStarted',
    'CiProjectStarted:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.submit_maturity_assessment(target_assessment_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  current_status text;
  missing_required integer;
begin
  if org_id is null
    or actor_membership_id is null
    or not private.can_edit_maturity_assessment(org_id, target_assessment_id) then
    raise exception 'maturity assessment submission is not authorised'
      using errcode = '42501';
  end if;

  select assessment_row.status
  into current_status
  from public.maturity_assessments assessment_row
  where assessment_row.organisation_id = org_id
    and assessment_row.id = target_assessment_id
    and assessment_row.assessment_type = 'formal'
    and assessment_row.status = 'in_progress'
  for update;

  if not found then
    raise exception 'maturity assessment is not submittable'
      using errcode = '55000';
  end if;

  select count(*)
  into missing_required
  from public.maturity_criterion_questions question_link
  join public.template_questions question_row
    on question_row.organisation_id = question_link.organisation_id
   and question_row.id = question_link.question_id
  join public.maturity_criteria criterion_row
    on criterion_row.organisation_id = question_link.organisation_id
   and criterion_row.id = question_link.criterion_id
  join public.maturity_pillars pillar_row
    on pillar_row.organisation_id = criterion_row.organisation_id
   and pillar_row.id = criterion_row.pillar_id
  join public.maturity_assessments assessment_row
    on assessment_row.organisation_id = pillar_row.organisation_id
   and assessment_row.model_version_id = pillar_row.model_version_id
   and assessment_row.id = target_assessment_id
  left join public.template_answers answer_row
    on answer_row.organisation_id = assessment_row.organisation_id
   and answer_row.submission_id = assessment_row.submission_id
   and answer_row.question_id = question_link.question_id
  where question_link.organisation_id = org_id
    and question_row.is_required = true
    and (
      answer_row.id is null
      or (
        not answer_row.is_not_applicable
        and answer_row.text_value is null
        and answer_row.number_value is null
        and answer_row.date_value is null
        and answer_row.json_value is null
      )
    );

  if missing_required > 0 then
    raise exception 'required maturity assessment questions are unanswered'
      using errcode = '55000';
  end if;

  update public.maturity_assessments
  set status = 'submitted',
      submitted_at = statement_timestamp(),
      updated_at = statement_timestamp()
  where organisation_id = org_id
    and id = target_assessment_id;

  perform private.append_maturity_assessment_transition(
    org_id,
    target_assessment_id,
    current_status,
    'submitted',
    actor_membership_id
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'maturity.assessment.submitted',
    target_assessment_id,
    'succeeded',
    '{}'::jsonb
  );

  perform private.enqueue_domain_event(
    org_id,
    target_assessment_id,
    'AssessmentSubmitted',
    'AssessmentSubmitted:' || target_assessment_id::text || ':' || audit_event_id::text,
    jsonb_build_object('assessment_id', target_assessment_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.submit_project(target_project_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
  methodology_published boolean;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project submission is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('projects');

  select project_table.*
  into project_row
  from public.ci_projects project_table
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id
  for update;

  if not found then
    raise exception 'project not found'
      using errcode = 'P0002';
  end if;

  if project_row.status <> 'draft' then
    raise exception 'project is not submittable'
      using errcode = '55000';
  end if;

  if not private.can_manage_ci_project_in_unit(org_id, project_row.unit_id) then
    raise exception 'project submission is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_ci_project_charter_complete(project_row);

  if not private.ci_project_has_exactly_one_active_owner(org_id, target_project_id) then
    raise exception 'project requires exactly one active owner before submission'
      using errcode = '22023';
  end if;

  select exists (
    select 1
    from public.ci_project_methodology_versions version_table
    where version_table.organisation_id = org_id
      and version_table.id = project_row.methodology_version_id
      and version_table.status = 'published'
  )
  into methodology_published;

  if not methodology_published then
    raise exception 'project methodology version is not published'
      using errcode = '22023';
  end if;

  update public.ci_projects project_table
  set status = 'submitted',
      charter_submitted_at = statement_timestamp(),
      charter_submitted_by_membership_id = actor_membership_id,
      updated_at = statement_timestamp()
  where project_table.organisation_id = org_id
    and project_table.id = target_project_id;

  perform private.append_ci_project_status_history(
    org_id,
    target_project_id,
    'draft',
    'submitted',
    actor_membership_id,
    null
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'ci_project.submitted',
    target_project_id,
    'succeeded',
    '{}'::jsonb
  );

  perform private.enqueue_domain_event(
    org_id,
    target_project_id,
    'CiProjectSubmitted',
    'CiProjectSubmitted:' || target_project_id::text || ':' || audit_event_id::text,
    jsonb_build_object('project_id', target_project_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.update_gemba_observation(target_walk_id uuid, target_observation_id uuid, target_observation_text text, target_observation_type text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  normalized_text text;
  normalized_type text;
begin
  perform private.require_editable_gemba_observation(
    target_walk_id,
    target_observation_id
  );

  normalized_text := private.normalize_gemba_observation_text(
    target_observation_text
  );
  normalized_type := private.assert_gemba_observation_type(
    target_observation_type
  );

  update public.gemba_walk_observations
  set observation_text = normalized_text,
      observation_type = normalized_type
  where organisation_id = org_id
    and id = target_observation_id
    and walk_id = target_walk_id;

  perform private.enqueue_domain_event(
    org_id,
    target_walk_id,
    'GembaObservationUpdated',
    'GembaObservationUpdated:' || target_observation_id::text || ':' || gen_random_uuid()::text,
    jsonb_build_object('observation_id', target_observation_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.update_hypothesis_status(target_hypothesis_id uuid, target_status text, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  hypothesis_row public.problem_solving_hypotheses%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'hypothesis status update is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  if target_status not in ('testing', 'supported') then
    raise exception 'only testing and supported transitions are allowed via this RPC'
      using errcode = '22023';
  end if;

  select h.*
  into hypothesis_row
  from public.problem_solving_hypotheses h
  where h.organisation_id = org_id
    and h.id = target_hypothesis_id
  for update;

  if not found then
    raise exception 'hypothesis not found'
      using errcode = 'P0002';
  end if;

  if not private.can_manage_problem_solving_case(
    org_id,
    hypothesis_row.problem_solving_case_id
  ) then
    raise exception 'hypothesis status update is not authorised'
      using errcode = '42501';
  end if;

  if target_status = 'testing' and hypothesis_row.status not in ('proposed') then
    raise exception 'only proposed hypotheses can move to testing'
      using errcode = '55000';
  end if;

  if target_status = 'supported' and hypothesis_row.status not in ('proposed', 'testing') then
    raise exception 'only proposed or testing hypotheses can move to supported'
      using errcode = '55000';
  end if;

  update public.problem_solving_hypotheses h
  set status     = target_status,
      updated_at = statement_timestamp()
  where h.organisation_id = org_id
    and h.id = target_hypothesis_id;

  perform private.append_hypothesis_status_history(
    org_id, target_hypothesis_id,
    hypothesis_row.status, target_status,
    actor_membership_id, target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'hypothesis.status_updated',
    hypothesis_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'hypothesis_id', target_hypothesis_id,
      'from', hypothesis_row.status,
      'to', target_status
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    hypothesis_row.problem_solving_case_id,
    'HypothesisStatusUpdated',
    'HypothesisStatusUpdated:' || target_hypothesis_id::text || ':' || audit_event_id::text,
    jsonb_build_object(
      'hypothesis_id', target_hypothesis_id,
      'from_status', hypothesis_row.status,
      'to_status', target_status
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.update_training_requirement(target_requirement_id uuid, target_course_id uuid, target_job_function_id uuid DEFAULT NULL::uuid, target_organisational_unit_id uuid DEFAULT NULL::uuid, target_applies_to_all_members boolean DEFAULT false, target_mandatory boolean DEFAULT true, target_required_within_days integer DEFAULT NULL::integer, target_validity_days_override integer DEFAULT NULL::integer, target_grace_period_days integer DEFAULT NULL::integer, target_notes text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  requirement_row public.training_requirements%rowtype;
  version_row public.training_curriculum_versions%rowtype;
begin
  if org_id is null
    or not private.can_manage_training_curriculum(org_id) then
    raise exception 'training requirement update is not authorised'
      using errcode = '42501';
  end if;

  select requirement_registry.*
  into requirement_row
  from public.training_requirements requirement_registry
  where requirement_registry.organisation_id = org_id
    and requirement_registry.id = target_requirement_id;

  if not found then
    raise exception 'training requirement not found'
      using errcode = 'P0002';
  end if;

  select version_registry.*
  into version_row
  from public.training_curriculum_versions version_registry
  where version_registry.organisation_id = org_id
    and version_registry.id = requirement_row.curriculum_version_id
    and version_registry.status = 'draft'
  for update;

  if not found then
    raise exception 'draft curriculum version not found'
      using errcode = 'P0002';
  end if;

  if not exists (
    select 1
    from public.training_courses course_row
    where course_row.organisation_id = org_id
      and course_row.id = target_course_id
  ) then
    raise exception 'training course not found'
      using errcode = 'P0002';
  end if;

  if target_job_function_id is not null
    and not exists (
      select 1
      from public.job_functions job_function_row
      where job_function_row.organisation_id = org_id
        and job_function_row.id = target_job_function_id
    ) then
    raise exception 'job function not found'
      using errcode = 'P0002';
  end if;

  if target_organisational_unit_id is not null
    and not exists (
      select 1
      from public.organisation_units unit_row
      where unit_row.organisation_id = org_id
        and unit_row.id = target_organisational_unit_id
    ) then
    raise exception 'organisational unit not found'
      using errcode = 'P0002';
  end if;

  update public.training_requirements requirement_registry
  set
    course_id = target_course_id,
    job_function_id = target_job_function_id,
    organisational_unit_id = target_organisational_unit_id,
    applies_to_all_members = target_applies_to_all_members,
    mandatory = target_mandatory,
    required_within_days = target_required_within_days,
    validity_days_override = target_validity_days_override,
    grace_period_days = target_grace_period_days,
    notes = target_notes
  where requirement_registry.organisation_id = org_id
    and requirement_registry.id = target_requirement_id;

  perform private.enqueue_domain_event(
    org_id,
    target_course_id,
    'TrainingRequirementChanged',
    'TrainingRequirementChanged:updated:' || target_requirement_id::text || ':' || gen_random_uuid()::text,
    jsonb_build_object(
      'curriculum_version_id', requirement_row.curriculum_version_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.verify_cause_hypothesis(target_hypothesis_id uuid, target_verification_rationale text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  hypothesis_row public.problem_solving_hypotheses%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'hypothesis verification is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select h.*
  into hypothesis_row
  from public.problem_solving_hypotheses h
  where h.organisation_id = org_id
    and h.id = target_hypothesis_id
  for update;

  if not found then
    raise exception 'hypothesis not found'
      using errcode = 'P0002';
  end if;

  if not private.can_verify_cause_problem_solving_case(
    org_id,
    hypothesis_row.problem_solving_case_id
  ) then
    raise exception 'verify_cause permission is required'
      using errcode = '42501';
  end if;

  perform private.require_problem_solving_case_open_for_mutation(
    org_id,
    hypothesis_row.problem_solving_case_id,
    'case is closed; hypothesis cannot be changed'
  );

  if hypothesis_row.status = 'proposed' then
    raise exception 'proposed hypotheses cannot be directly verified; advance to testing or supported first'
      using errcode = '55000';
  end if;

  if hypothesis_row.status not in ('testing', 'supported') then
    raise exception 'hypothesis is not in a verifiable state'
      using errcode = '55000';
  end if;

  if target_verification_rationale is null
    or btrim(target_verification_rationale) = '' then
    raise exception 'verification_rationale is required'
      using errcode = '22023';
  end if;

  perform private.hypothesis_verify_cause_allowed(org_id, target_hypothesis_id);

  if not private.hypothesis_has_verification_basis(
    org_id,
    target_hypothesis_id,
    target_verification_rationale
  ) then
    raise exception 'verification requires a completed test with supports conclusion or hypothesis evidence with verification rationale'
      using errcode = '55000';
  end if;

  update public.problem_solving_hypotheses h
  set status                  = 'verified',
      verified_by_membership_id = actor_membership_id,
      verified_at             = statement_timestamp(),
      verification_rationale  = btrim(target_verification_rationale),
      updated_at              = statement_timestamp()
  where h.organisation_id = org_id
    and h.id = target_hypothesis_id;

  perform private.append_hypothesis_status_history(
    org_id, target_hypothesis_id,
    hypothesis_row.status, 'verified',
    actor_membership_id, target_verification_rationale
  );

  perform private.append_business_audit(
    org_id,
    'hypothesis.verified',
    hypothesis_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'hypothesis_id', target_hypothesis_id,
      'from_status', hypothesis_row.status,
      'rationale', target_verification_rationale
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    hypothesis_row.problem_solving_case_id,
    'HypothesisVerified',
    'HypothesisVerified:' || target_hypothesis_id::text,
    jsonb_build_object(
      'hypothesis_id', target_hypothesis_id,
      'case_id', hypothesis_row.problem_solving_case_id
    )
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.withdraw_benefit(target_benefit_id uuid, target_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  benefit_row public.improvement_benefits%rowtype;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit withdraw is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('benefits');

  select benefit_table.*
  into benefit_row
  from public.improvement_benefits benefit_table
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id
  for update;

  if not found or benefit_row.status not in ('draft', 'submitted') then
    raise exception 'benefit cannot be withdrawn'
      using errcode = '55000';
  end if;

  if benefit_row.owner_membership_id <> actor_membership_id
    and not private.can_manage_benefit_in_unit(org_id, benefit_row.organisational_unit_id) then
    raise exception 'benefit withdraw is not authorised'
      using errcode = '42501';
  end if;

  if benefit_row.status = 'submitted' then
    update public.benefit_validation_assignments assignment_table
    set status = 'completed',
        completed_at = statement_timestamp()
    where assignment_table.organisation_id = org_id
      and assignment_table.benefit_id = target_benefit_id
      and assignment_table.status = 'active';
  end if;

  update public.improvement_benefits benefit_table
  set status = 'withdrawn',
      updated_at = statement_timestamp()
  where benefit_table.organisation_id = org_id
    and benefit_table.id = target_benefit_id;

  perform private.append_benefit_status_history(
    org_id,
    target_benefit_id,
    benefit_row.status,
    'withdrawn',
    actor_membership_id,
    target_reason
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'benefit.withdrawn',
    target_benefit_id,
    'succeeded',
    jsonb_build_object('reason', target_reason)
  );

  perform private.enqueue_domain_event(
    org_id,
    target_benefit_id,
    'BenefitWithdrawn',
    'BenefitWithdrawn:' || target_benefit_id::text || ':' || audit_event_id::text,
    jsonb_build_object('benefit_id', target_benefit_id)
  );

  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.create_improvement_project_from_suggestion(target_suggestion_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  suggestion_row public.improvement_suggestions%rowtype;
  new_project_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'project creation from suggestion is not authorised' using errcode = '42501';
  end if;
  perform private.assert_current_organisation_module_entitled('projects');

  select suggestion_table.* into suggestion_row from public.improvement_suggestions suggestion_table
  where suggestion_table.organisation_id = org_id and suggestion_table.id = target_suggestion_id;
  if not found then raise exception 'suggestion not found' using errcode = 'P0002'; end if;
  if suggestion_row.status not in ('accepted', 'implementing') then
    raise exception 'suggestion is not eligible for project creation' using errcode = '55000';
  end if;
  if not private.can_read_improvement_suggestion(org_id, target_suggestion_id) then
    raise exception 'project creation from suggestion is not authorised' using errcode = '42501';
  end if;
  new_project_id := private.create_improvement_project(
    suggestion_row.title,
    suggestion_row.review_jurisdiction_unit_id,
    suggestion_row.problem_or_opportunity,
    suggestion_row.proposed_idea,
    suggestion_row.expected_benefit_summary,
    target_suggestion_id
  );
  insert into public.suggestion_implementation_links (
    organisation_id, suggestion_id, implementation_resource_id, implementation_role, created_by_membership_id
  ) values (org_id, target_suggestion_id, new_project_id, 'ci_project', actor_membership_id);
  perform private.enqueue_domain_event(org_id, target_suggestion_id, 'SuggestionProjectCreated', 'SuggestionProjectCreated:' || new_project_id::text, '{}'::jsonb);
  return new_project_id;
end; $function$;

CREATE OR REPLACE FUNCTION private.create_benefit_from_ci_project(target_project_id uuid, target_benefit_class text, target_title text DEFAULT NULL::text, target_description text DEFAULT NULL::text, target_financial_type text DEFAULT NULL::text, target_non_financial_type text DEFAULT NULL::text, target_category_id uuid DEFAULT NULL::uuid, target_organisational_unit_id uuid DEFAULT NULL::uuid, target_owner_membership_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  project_row public.ci_projects%rowtype;
  resolved_unit_id uuid;
  resolved_title text;
  resolved_description text;
  resolved_owner_membership_id uuid;
  new_benefit_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit creation from project is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('benefits');

  if not private.can_read_ci_project(org_id, target_project_id) then
    raise exception 'benefit creation from project is not authorised'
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

  resolved_unit_id := coalesce(target_organisational_unit_id, project_row.unit_id);

  if not private.can_create_benefit_in_unit(org_id, resolved_unit_id) then
    raise exception 'benefit creation from project is not authorised'
      using errcode = '42501';
  end if;

  resolved_title := coalesce(nullif(btrim(target_title), ''), project_row.title);
  resolved_description := coalesce(
    target_description,
    private.build_benefit_description_from_ci_project(
      project_row.problem_statement,
      project_row.objective,
      project_row.expected_impact_summary
    )
  );
  resolved_owner_membership_id := coalesce(
    target_owner_membership_id,
    project_row.created_by_membership_id
  );

  new_benefit_id := private.create_benefit_draft(
    resolved_title,
    resolved_unit_id,
    target_benefit_class,
    resolved_description,
    target_financial_type,
    target_non_financial_type,
    target_category_id,
    resolved_owner_membership_id,
    false,
    target_project_id
  );

  perform private.append_business_audit(
    org_id,
    'benefit.created_from_ci_project',
    new_benefit_id,
    'succeeded',
    jsonb_build_object(
      'benefit_id', new_benefit_id,
      'project_id', target_project_id
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    new_benefit_id,
    'BenefitCreatedFromCiProject',
    'BenefitCreatedFromCiProject:' || new_benefit_id::text,
    jsonb_build_object(
      'benefit_id', new_benefit_id,
      'project_id', target_project_id
    )
  );

  return new_benefit_id;
end;
$function$;

CREATE OR REPLACE FUNCTION private.create_benefit_from_suggestion(target_suggestion_id uuid, target_benefit_class text, target_title text DEFAULT NULL::text, target_description text DEFAULT NULL::text, target_financial_type text DEFAULT NULL::text, target_non_financial_type text DEFAULT NULL::text, target_category_id uuid DEFAULT NULL::uuid, target_organisational_unit_id uuid DEFAULT NULL::uuid, target_owner_membership_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  suggestion_row public.improvement_suggestions%rowtype;
  resolved_unit_id uuid;
  resolved_title text;
  resolved_description text;
  resolved_owner_membership_id uuid;
  new_benefit_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'benefit creation from suggestion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('benefits');

  if not private.can_read_improvement_suggestion(org_id, target_suggestion_id) then
    raise exception 'benefit creation from suggestion is not authorised'
      using errcode = '42501';
  end if;

  select suggestion_table.*
  into suggestion_row
  from public.improvement_suggestions suggestion_table
  where suggestion_table.organisation_id = org_id
    and suggestion_table.id = target_suggestion_id;

  if not found then
    raise exception 'suggestion not found'
      using errcode = 'P0002';
  end if;

  if suggestion_row.status not in ('accepted', 'implementing', 'implemented') then
    raise exception 'suggestion is not eligible for benefit creation'
      using errcode = '55000';
  end if;

  resolved_unit_id := coalesce(
    target_organisational_unit_id,
    suggestion_row.target_unit_id,
    suggestion_row.origin_unit_id
  );

  if not private.can_create_benefit_in_unit(org_id, resolved_unit_id) then
    raise exception 'benefit creation from suggestion is not authorised'
      using errcode = '42501';
  end if;

  resolved_title := coalesce(nullif(btrim(target_title), ''), suggestion_row.title);
  resolved_description := coalesce(
    target_description,
    private.build_benefit_description_from_suggestion(
      suggestion_row.problem_or_opportunity,
      suggestion_row.proposed_idea,
      suggestion_row.expected_benefit_summary
    )
  );
  resolved_owner_membership_id := coalesce(
    target_owner_membership_id,
    suggestion_row.author_membership_id
  );

  new_benefit_id := private.create_benefit_draft(
    resolved_title,
    resolved_unit_id,
    target_benefit_class,
    resolved_description,
    target_financial_type,
    target_non_financial_type,
    target_category_id,
    resolved_owner_membership_id,
    false,
    target_suggestion_id
  );

  perform private.append_business_audit(
    org_id,
    'benefit.created_from_suggestion',
    new_benefit_id,
    'succeeded',
    jsonb_build_object(
      'benefit_id', new_benefit_id,
      'suggestion_id', target_suggestion_id
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    new_benefit_id,
    'BenefitCreatedFromSuggestion',
    'BenefitCreatedFromSuggestion:' || new_benefit_id::text,
    jsonb_build_object(
      'benefit_id', new_benefit_id,
      'suggestion_id', target_suggestion_id
    )
  );

  return new_benefit_id;
end;
$function$;

CREATE OR REPLACE FUNCTION private.begin_suggestion_review(target_suggestion_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  audit_event_id uuid;
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  suggestion_row public.improvement_suggestions%rowtype;
  from_status text;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'review start is not authorised' using errcode = '42501';
  end if;

  select suggestion_table.*
  into suggestion_row
  from public.improvement_suggestions suggestion_table
  where suggestion_table.organisation_id = org_id
    and suggestion_table.id = target_suggestion_id
  for update;

  if not found then
    raise exception 'suggestion not found' using errcode = 'P0002';
  end if;

  if suggestion_row.status not in ('submitted', 'parked') then
    raise exception 'suggestion is not reviewable' using errcode = '55000';
  end if;

  if not private.can_act_as_active_suggestion_reviewer(
    org_id,
    target_suggestion_id,
    actor_membership_id
  ) then
    raise exception 'review start is not authorised' using errcode = '42501';
  end if;

  from_status := suggestion_row.status;

  update public.improvement_suggestions suggestion_table
  set status = 'under_review',
      updated_at = statement_timestamp()
  where suggestion_table.organisation_id = org_id
    and suggestion_table.id = target_suggestion_id;

  perform private.append_suggestion_status_history(
    org_id,
    target_suggestion_id,
    from_status,
    'under_review',
    actor_membership_id,
    'review started'
  );

  audit_event_id := private.append_business_audit(
    org_id,
    'suggestion.review_started',
    target_suggestion_id,
    'succeeded',
    '{}'::jsonb
  );
  perform private.enqueue_domain_event(
    org_id,
    target_suggestion_id,
    'SuggestionReviewStarted',
    'SuggestionReviewStarted:' || target_suggestion_id::text || ':' || audit_event_id::text,
    '{}'::jsonb
  );

  return true;
end;
$function$;
