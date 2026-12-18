-- Treat a repeat of an allowed status as a successful read of the current state.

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

  if target_status is null or target_status not in ('testing', 'supported') then
    raise exception 'only testing and supported transitions are allowed via this RPC'
      using errcode = '22023';
  end if;

  if hypothesis_row.status = target_status then
    return true;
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

alter function private.update_hypothesis_status(uuid, text, text)
  owner to lean_hub_private_owner;
revoke all on function private.update_hypothesis_status(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function private.update_hypothesis_status(uuid, text, text)
  to lean_hub_private_owner;
