alter table public.problem_solving_hypothesis_tests
  add column cancelled_at timestamptz,
  add column cancelled_by_membership_id uuid,
  add column cancelled_reason text,
  add column voided_at timestamptz,
  add column voided_by_membership_id uuid,
  add column voided_reason text,
  add column completed_by_membership_id uuid,
  add constraint ps_hypothesis_tests_completed_by_fkey
    foreign key (organisation_id, completed_by_membership_id)
    references public.organisation_memberships (organisation_id, id) on delete restrict,
  add constraint ps_hypothesis_tests_cancelled_by_fkey
    foreign key (organisation_id, cancelled_by_membership_id)
    references public.organisation_memberships (organisation_id, id) on delete restrict,
  add constraint ps_hypothesis_tests_voided_by_fkey
    foreign key (organisation_id, voided_by_membership_id)
    references public.organisation_memberships (organisation_id, id) on delete restrict,
  add constraint ps_hypothesis_tests_cancel_semantics_check check (
    (cancelled_at is null and cancelled_by_membership_id is null and cancelled_reason is null)
    or (
      cancelled_at is not null and cancelled_by_membership_id is not null and cancelled_reason is not null
      and cancelled_reason = btrim(cancelled_reason, E' \t\r\n\f')
      and char_length(cancelled_reason) between 1 and 2000
      and voided_at is null
      and completed_date is null and actual_result is null and conclusion is null
    )
  ),
  add constraint ps_hypothesis_tests_void_semantics_check check (
    (voided_at is null and voided_by_membership_id is null and voided_reason is null)
    or (
      voided_at is not null and voided_by_membership_id is not null and voided_reason is not null
      and voided_reason = btrim(voided_reason, E' \t\r\n\f')
      and char_length(voided_reason) between 1 and 2000
      and completed_date is not null and actual_result is not null and conclusion is not null
    )
  );

-- Recover the recorder from completed-test audit events, when available.
with completion_actors as (
  select distinct on (a.organisation_id, a.resource_record_id, a.metadata ->> 'test_id')
    a.organisation_id, a.resource_record_id, a.metadata ->> 'test_id' as test_id,
    a.actor_membership_id
  from public.business_audit_events a
  where a.event_action = 'hypothesis_test.completed'
    and a.event_outcome = 'succeeded'
    and a.actor_membership_id is not null
  order by a.organisation_id, a.resource_record_id, a.metadata ->> 'test_id',
    a.created_at desc, a.id desc
)
update public.problem_solving_hypothesis_tests t
set completed_by_membership_id = actor.actor_membership_id
from completion_actors actor
where t.organisation_id = actor.organisation_id
  and t.problem_solving_case_id = actor.resource_record_id
  and t.id::text = actor.test_id
  and t.completed_date is not null;

alter table public.problem_solving_hypotheses
  drop constraint problem_solving_hypotheses_status_check,
  add constraint problem_solving_hypotheses_status_check check (
    status in ('proposed', 'testing', 'supported', 'verified', 'rejected', 'superseded', 'discarded')
  );

create or replace function private.lock_manageable_hypothesis_test(
  target_organisation_id uuid,
  target_test_id uuid
)
returns public.problem_solving_hypothesis_tests
language plpgsql
volatile
set search_path = ''
as $$
declare
  test_row public.problem_solving_hypothesis_tests%rowtype;
  hypothesis_status text;
begin
  select t.* into test_row
  from public.problem_solving_hypothesis_tests t
  where t.organisation_id = target_organisation_id and t.id = target_test_id;

  if not found or not private.can_manage_problem_solving_case(
    target_organisation_id, test_row.problem_solving_case_id
  ) then
    raise exception 'hypothesis test change is not authorised' using errcode = '42501';
  end if;

  -- Serialize test disposition with hypothesis status changes and verification.
  select h.status into hypothesis_status
  from public.problem_solving_hypotheses h
  where h.organisation_id = target_organisation_id and h.id = test_row.hypothesis_id
  for update;

  perform private.require_problem_solving_case_open_for_mutation(
    target_organisation_id, test_row.problem_solving_case_id,
    'case is closed; hypothesis cannot be changed'
  );

  if hypothesis_status in ('verified', 'rejected', 'superseded', 'discarded') then
    raise exception 'cannot change tests for a hypothesis in terminal state' using errcode = '55000';
  end if;

  select t.* into test_row
  from public.problem_solving_hypothesis_tests t
  where t.organisation_id = target_organisation_id and t.id = target_test_id
  for update;

  if not found then
    raise exception 'hypothesis test not found' using errcode = 'P0002';
  end if;

  return test_row;
end;
$$;

alter function private.lock_manageable_hypothesis_test(uuid, uuid) owner to lean_hub_private_owner;
revoke all on function private.lock_manageable_hypothesis_test(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.lock_manageable_hypothesis_test(uuid, uuid) to lean_hub_private_owner;

create or replace function private.cancel_hypothesis_test(target_test_id uuid, target_reason text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_id uuid := private.current_membership_id(org_id);
  reason text := btrim(coalesce(target_reason, ''), E' \t\r\n\f');
  test_row public.problem_solving_hypothesis_tests%rowtype;
  event_payload jsonb;
begin
  if org_id is null or actor_id is null then
    raise exception 'hypothesis test cancellation is not authorised' using errcode = '42501';
  end if;
  perform private.assert_current_organisation_module_entitled('problem_solving');
  test_row := private.lock_manageable_hypothesis_test(org_id, target_test_id);

  if char_length(reason) not between 1 and 2000 then
    raise exception 'a reason of 1 to 2000 characters is required to cancel a test' using errcode = '22023';
  end if;
  if test_row.cancelled_at is not null then
    raise exception 'hypothesis test is already cancelled' using errcode = '55000';
  end if;
  if test_row.completed_date is not null or test_row.voided_at is not null then
    raise exception 'only pending hypothesis tests can be cancelled' using errcode = '55000';
  end if;

  update public.problem_solving_hypothesis_tests t
  set cancelled_at = statement_timestamp(), cancelled_by_membership_id = actor_id, cancelled_reason = reason
  where t.organisation_id = org_id and t.id = target_test_id;

  event_payload := jsonb_build_object(
    'test_id', target_test_id, 'hypothesis_id', test_row.hypothesis_id,
    'case_id', test_row.problem_solving_case_id, 'reason', reason
  );
  perform private.append_business_audit(
    org_id, 'hypothesis_test.cancelled', test_row.problem_solving_case_id, 'succeeded', event_payload
  );
  perform private.enqueue_domain_event(
    org_id, test_row.problem_solving_case_id, 'HypothesisTestCancelled',
    'HypothesisTestCancelled:' || target_test_id::text, event_payload
  );
  return true;
end;
$$;

alter function private.cancel_hypothesis_test(uuid, text) owner to lean_hub_private_owner;
revoke all on function private.cancel_hypothesis_test(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.cancel_hypothesis_test(uuid, text) to lean_hub_private_owner;

create or replace function public.cancel_hypothesis_test(target_test_id uuid, target_reason text)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$ select private.cancel_hypothesis_test(target_test_id, target_reason) $$;

revoke all on function public.cancel_hypothesis_test(uuid, text) from public, anon, service_role;
grant execute on function public.cancel_hypothesis_test(uuid, text) to authenticated;

create or replace function private.hypothesis_verification_evidence_blocker(
  target_organisation_id uuid,
  target_hypothesis_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  interview_only_support boolean := false;
  latest_refutes_blocks boolean := false;
begin
  select coalesce(
    (
      select bool_and(btrim(coalesce(test_row.method, '')) = 'Interview')
      from public.problem_solving_hypothesis_tests test_row
      where test_row.organisation_id = target_organisation_id
        and test_row.hypothesis_id = target_hypothesis_id
        and test_row.completed_date is not null
        and test_row.cancelled_at is null
        and test_row.voided_at is null
        and test_row.conclusion = 'supports'
    ),
    false
  )
  into interview_only_support;

  if interview_only_support then
    return 'Confirm with observation, data or a trial';
  end if;

  select exists (
    with completed as (
      select
        test_row.conclusion,
        test_row.completed_date,
        test_row.created_at
      from public.problem_solving_hypothesis_tests test_row
      where test_row.organisation_id = target_organisation_id
        and test_row.hypothesis_id = target_hypothesis_id
        and test_row.completed_date is not null
        and test_row.cancelled_at is null
        and test_row.voided_at is null
        and test_row.conclusion is not null
    ),
    newest as (
      select completed.conclusion, completed.completed_date, completed.created_at
      from completed
      order by completed.completed_date desc, completed.created_at desc
      limit 1
    )
    select 1
    from newest
    where newest.conclusion = 'refutes'
      and not exists (
        select 1
        from completed other
        where other.conclusion = 'supports'
          and (
            other.completed_date > newest.completed_date
            or (
              other.completed_date = newest.completed_date
              and other.created_at > newest.created_at
            )
          )
      )
  )
  into latest_refutes_blocks;

  if latest_refutes_blocks then
    return 'The latest completed test refutes this hypothesis. Record a newer supporting test before verifying.';
  end if;

  return null;
end;
$$;

alter function private.hypothesis_verification_evidence_blocker(uuid, uuid) owner to lean_hub_private_owner;
revoke all on function private.hypothesis_verification_evidence_blocker(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.hypothesis_verification_evidence_blocker(uuid, uuid) to lean_hub_private_owner;

create or replace function private.void_hypothesis_test(target_test_id uuid, target_reason text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_id uuid := private.current_membership_id(org_id);
  reason text := btrim(coalesce(target_reason, ''), E' \t\r\n\f');
  test_row public.problem_solving_hypothesis_tests%rowtype;
  event_payload jsonb;
  evidence_was_blocked boolean;
  status_audit_id uuid;
begin
  if org_id is null or actor_id is null then
    raise exception 'hypothesis test voiding is not authorised' using errcode = '42501';
  end if;
  perform private.assert_current_organisation_module_entitled('problem_solving');
  test_row := private.lock_manageable_hypothesis_test(org_id, target_test_id);

  if char_length(reason) not between 1 and 2000 then
    raise exception 'a reason of 1 to 2000 characters is required to void a result' using errcode = '22023';
  end if;
  if test_row.voided_at is not null then
    raise exception 'hypothesis test result is already voided' using errcode = '55000';
  end if;
  if test_row.completed_date is null or test_row.cancelled_at is not null then
    raise exception 'only completed hypothesis test results can be voided' using errcode = '55000';
  end if;

  evidence_was_blocked := private.hypothesis_verification_evidence_blocker(
    org_id, test_row.hypothesis_id
  ) is not null;

  update public.problem_solving_hypothesis_tests t
  set voided_at = statement_timestamp(), voided_by_membership_id = actor_id, voided_reason = reason
  where t.organisation_id = org_id and t.id = target_test_id;

  -- Check evidence eligibility independently of who can review a high-severity case.
  if evidence_was_blocked
    and private.hypothesis_verification_evidence_blocker(org_id, test_row.hypothesis_id) is null
    and not private.can_verify_cause_problem_solving_case(org_id, test_row.problem_solving_case_id)
  then
    raise exception 'verify_cause permission is required' using errcode = '42501';
  end if;

  update public.problem_solving_hypotheses h
  set status = 'testing', updated_at = statement_timestamp()
  where h.organisation_id = org_id and h.id = test_row.hypothesis_id
    and h.status = 'supported'
    and not exists (
      select 1 from public.problem_solving_hypothesis_tests t
      where t.organisation_id = org_id and t.hypothesis_id = h.id
        and t.completed_date is not null and t.conclusion = 'supports'
        and t.cancelled_at is null and t.voided_at is null
    )
    and not exists (
      select 1 from public.problem_solving_evidence_links evidence_row
      where evidence_row.organisation_id = org_id and evidence_row.hypothesis_id = h.id
    );

  if found then
    perform private.append_hypothesis_status_history(
      org_id, test_row.hypothesis_id, 'supported', 'testing', actor_id, 'Test result voided: ' || reason
    );
    status_audit_id := private.append_business_audit(
      org_id, 'hypothesis.status_updated', test_row.problem_solving_case_id, 'succeeded',
      jsonb_build_object(
        'hypothesis_id', test_row.hypothesis_id, 'from', 'supported', 'to', 'testing',
        'test_id', target_test_id, 'reason', reason
      )
    );
    perform private.enqueue_domain_event(
      org_id, test_row.problem_solving_case_id, 'HypothesisStatusUpdated',
      'HypothesisStatusUpdated:' || test_row.hypothesis_id::text || ':' || status_audit_id::text,
      jsonb_build_object(
        'hypothesis_id', test_row.hypothesis_id, 'from_status', 'supported', 'to_status', 'testing'
      )
    );
  end if;

  event_payload := jsonb_build_object(
    'test_id', target_test_id, 'hypothesis_id', test_row.hypothesis_id,
    'case_id', test_row.problem_solving_case_id, 'reason', reason
  );
  perform private.append_business_audit(
    org_id, 'hypothesis_test.voided', test_row.problem_solving_case_id, 'succeeded', event_payload
  );
  perform private.enqueue_domain_event(
    org_id, test_row.problem_solving_case_id, 'HypothesisTestVoided',
    'HypothesisTestVoided:' || target_test_id::text, event_payload
  );
  return true;
end;
$$;

alter function private.void_hypothesis_test(uuid, text) owner to lean_hub_private_owner;
revoke all on function private.void_hypothesis_test(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.void_hypothesis_test(uuid, text) to lean_hub_private_owner;

create or replace function public.void_hypothesis_test(target_test_id uuid, target_reason text)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$ select private.void_hypothesis_test(target_test_id, target_reason) $$;

revoke all on function public.void_hypothesis_test(uuid, text) from public, anon, service_role;
grant execute on function public.void_hypothesis_test(uuid, text) to authenticated;

create or replace function private.discard_hypothesis(target_hypothesis_id uuid, target_reason text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_id uuid := private.current_membership_id(org_id);
  reason text := btrim(coalesce(target_reason, ''), E' \t\r\n\f');
  hypothesis_row public.problem_solving_hypotheses%rowtype;
  event_payload jsonb;
begin
  if org_id is null or actor_id is null then
    raise exception 'hypothesis discard is not authorised' using errcode = '42501';
  end if;
  perform private.assert_current_organisation_module_entitled('problem_solving');

  select h.* into hypothesis_row from public.problem_solving_hypotheses h
  where h.organisation_id = org_id and h.id = target_hypothesis_id
  for update;

  if not found or not private.can_manage_problem_solving_case(org_id, hypothesis_row.problem_solving_case_id) then
    raise exception 'hypothesis discard is not authorised' using errcode = '42501';
  end if;
  perform private.require_problem_solving_case_open_for_mutation(
    org_id, hypothesis_row.problem_solving_case_id, 'case is closed; hypothesis cannot be changed'
  );

  if char_length(reason) not between 1 and 2000 then
    raise exception 'a reason of 1 to 2000 characters is required to discard an idea' using errcode = '22023';
  end if;
  if hypothesis_row.status in ('verified', 'rejected', 'superseded', 'discarded') then
    raise exception 'hypothesis is not in a discardable state' using errcode = '55000';
  end if;
  if exists (
    select 1 from public.problem_solving_hypothesis_tests t
    where t.organisation_id = org_id and t.hypothesis_id = target_hypothesis_id
  ) then
    raise exception 'only hypotheses with no tests can be discarded' using errcode = '55000';
  end if;

  update public.problem_solving_hypotheses h
  set status = 'discarded'
  where h.organisation_id = org_id and h.id = target_hypothesis_id;

  perform private.append_hypothesis_status_history(
    org_id, target_hypothesis_id, hypothesis_row.status, 'discarded', actor_id, reason
  );
  event_payload := jsonb_build_object(
    'hypothesis_id', target_hypothesis_id, 'case_id', hypothesis_row.problem_solving_case_id,
    'from_status', hypothesis_row.status, 'reason', reason
  );
  perform private.append_business_audit(
    org_id, 'hypothesis.discarded', hypothesis_row.problem_solving_case_id, 'succeeded', event_payload
  );
  perform private.enqueue_domain_event(
    org_id, hypothesis_row.problem_solving_case_id, 'HypothesisDiscarded',
    'HypothesisDiscarded:' || target_hypothesis_id::text, event_payload
  );
  return true;
end;
$$;

alter function private.discard_hypothesis(uuid, text) owner to lean_hub_private_owner;
revoke all on function private.discard_hypothesis(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.discard_hypothesis(uuid, text) to lean_hub_private_owner;

create or replace function public.discard_hypothesis(target_hypothesis_id uuid, target_reason text)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$ select private.discard_hypothesis(target_hypothesis_id, target_reason) $$;

revoke all on function public.discard_hypothesis(uuid, text) from public, anon, service_role;
grant execute on function public.discard_hypothesis(uuid, text) to authenticated;

create or replace function public.get_hypothesis_test_disposition_names(target_case_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
begin
  if org_id is null or not private.can_read_problem_solving_case(org_id, target_case_id) then
    raise exception 'hypothesis test history is not authorised' using errcode = '42501';
  end if;

  return private.membership_public_display_names(
    org_id,
    array(
      select distinct actor.id
      from public.problem_solving_hypothesis_tests t
      cross join lateral (values (t.cancelled_by_membership_id), (t.voided_by_membership_id)) actor(id)
      where t.organisation_id = org_id and t.problem_solving_case_id = target_case_id
        and actor.id is not null
    )
  );
end;
$$;

revoke all on function public.get_hypothesis_test_disposition_names(uuid) from public, anon, service_role;
grant execute on function public.get_hypothesis_test_disposition_names(uuid) to authenticated;

-- Share the hypothesis lock with discard before checking for and inserting tests.
create or replace function private.create_hypothesis_test(
  target_hypothesis_id uuid,
  target_test_question text,
  target_expected_result text default null,
  target_method text default null,
  target_owner_membership_id uuid default null,
  target_planned_date date default null,
  target_mutation_key text default null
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
  hypothesis_row public.problem_solving_hypotheses%rowtype;
  resolved_owner_membership_id uuid;
  normalized_expected text;
  normalized_method text;
  normalized_mutation_key text;
  mapping_row public.problem_solving_client_mutations%rowtype;
  replay_is_active boolean;
  new_id uuid;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'hypothesis test creation is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  normalized_mutation_key := nullif(btrim(coalesce(target_mutation_key, '')), '');

  if btrim(coalesce(target_test_question, '')) = '' then
    raise exception 'test question is required'
      using errcode = '22023';
  end if;

  normalized_method := nullif(btrim(coalesce(target_method, '')), '');
  if normalized_method is null then
    raise exception 'verification method is required'
      using errcode = '22023';
  end if;

  normalized_expected := nullif(btrim(coalesce(target_expected_result, '')), '');

  select hypothesis_table.*
  into hypothesis_row
  from public.problem_solving_hypotheses hypothesis_table
  where hypothesis_table.organisation_id = org_id
    and hypothesis_table.id = target_hypothesis_id
  for update;

  if not found then
    raise exception 'hypothesis not found'
      using errcode = 'P0002';
  end if;

  if not private.can_manage_problem_solving_case(
    org_id,
    hypothesis_row.problem_solving_case_id
  ) then
    raise exception 'hypothesis test creation is not authorised'
      using errcode = '42501';
  end if;

  perform private.require_problem_solving_case_open_for_mutation(
    org_id,
    hypothesis_row.problem_solving_case_id,
    'case is closed; hypothesis cannot be changed'
  );

  if hypothesis_row.status in ('verified', 'rejected', 'superseded', 'discarded') then
    raise exception 'cannot create tests for a hypothesis in terminal state'
      using errcode = '55000';
  end if;

  resolved_owner_membership_id := coalesce(target_owner_membership_id, actor_membership_id);

  if normalized_mutation_key is not null then
    new_id := gen_random_uuid();

    insert into public.problem_solving_client_mutations (
      organisation_id,
      membership_id,
      case_id,
      parent_id,
      mutation_key,
      resource_type,
      resource_id
    )
    values (
      org_id,
      actor_membership_id,
      hypothesis_row.problem_solving_case_id,
      target_hypothesis_id,
      normalized_mutation_key,
      'hypothesis_test',
      new_id
    )
    on conflict (organisation_id, mutation_key) do nothing;

    if not found then
      select mutation_row.*
      into mapping_row
      from public.problem_solving_client_mutations mutation_row
      where mutation_row.organisation_id = org_id
        and mutation_row.mutation_key = normalized_mutation_key;

      if mapping_row.membership_id <> actor_membership_id
        or mapping_row.resource_type <> 'hypothesis_test'
        or mapping_row.parent_id <> target_hypothesis_id then
        raise exception 'mutation key reused for a different request'
          using errcode = '23505';
      end if;

      select test_row.cancelled_at is null
      into replay_is_active
      from public.problem_solving_hypothesis_tests test_row
      where test_row.organisation_id = org_id
        and test_row.hypothesis_id = target_hypothesis_id
        and test_row.id = mapping_row.resource_id;

      if not found then
        raise exception 'mutation already applied; resource was removed'
          using errcode = '55000';
      end if;
      if not replay_is_active then
        raise exception 'This test was cancelled. Plan a new test instead.'
          using errcode = '55000';
      end if;

      return mapping_row.resource_id;
    end if;

    insert into public.problem_solving_hypothesis_tests (
      id,
      organisation_id,
      problem_solving_case_id,
      hypothesis_id,
      test_question,
      expected_result,
      method,
      owner_membership_id,
      planned_date,
      created_by_membership_id
    )
    values (
      new_id,
      org_id,
      hypothesis_row.problem_solving_case_id,
      target_hypothesis_id,
      btrim(target_test_question),
      normalized_expected,
      normalized_method,
      resolved_owner_membership_id,
      target_planned_date,
      actor_membership_id
    );
  else
    insert into public.problem_solving_hypothesis_tests (
      organisation_id,
      problem_solving_case_id,
      hypothesis_id,
      test_question,
      expected_result,
      method,
      owner_membership_id,
      planned_date,
      created_by_membership_id
    )
    values (
      org_id,
      hypothesis_row.problem_solving_case_id,
      target_hypothesis_id,
      btrim(target_test_question),
      normalized_expected,
      normalized_method,
      resolved_owner_membership_id,
      target_planned_date,
      actor_membership_id
    )
    returning id into new_id;
  end if;

  perform private.append_business_audit(
    org_id,
    'hypothesis_test.created',
    hypothesis_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'test_id', new_id,
      'hypothesis_id', target_hypothesis_id,
      'case_id', hypothesis_row.problem_solving_case_id
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    hypothesis_row.problem_solving_case_id,
    'HypothesisTestCreated',
    new_id::text,
    jsonb_build_object(
      'test_id', new_id,
      'hypothesis_id', target_hypothesis_id,
      'case_id', hypothesis_row.problem_solving_case_id
    )
  );

  return new_id;
end;
$$;

alter function private.create_hypothesis_test(uuid, text, text, text, uuid, date, text) owner to lean_hub_private_owner;
revoke all on function private.create_hypothesis_test(uuid, text, text, text, uuid, date, text) from public, anon, authenticated, service_role;
grant execute on function private.create_hypothesis_test(uuid, text, text, text, uuid, date, text) to lean_hub_private_owner;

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

  if hypothesis_row.status in ('verified', 'rejected', 'superseded', 'discarded') then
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

alter function private.reject_cause_hypothesis(uuid, text) owner to lean_hub_private_owner;
revoke all on function private.reject_cause_hypothesis(uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.reject_cause_hypothesis(uuid, text) to lean_hub_private_owner;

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

  -- Keep verification and disposition decisions stable while recording a result.
  perform 1
  from public.problem_solving_hypotheses h
  join public.problem_solving_hypothesis_tests t
    on t.organisation_id = h.organisation_id and t.hypothesis_id = h.id
  where t.organisation_id = org_id and t.id = target_hypothesis_test_id
  for update of h;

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

  if test_row.cancelled_at is not null then
    raise exception 'cancelled hypothesis tests cannot be completed'
      using errcode = '55000';
  end if;

  update public.problem_solving_hypothesis_tests t
  set actual_result  = btrim(target_actual_result),
      conclusion     = target_conclusion,
      completed_date = current_date,
      completed_by_membership_id = actor_membership_id,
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

alter function private.complete_hypothesis_test(uuid, text, text) owner to lean_hub_private_owner;
revoke all on function private.complete_hypothesis_test(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function private.complete_hypothesis_test(uuid, text, text) to lean_hub_private_owner;

revoke execute on function public.delete_hypothesis_test(uuid) from authenticated, anon, public;
revoke execute on function private.delete_hypothesis_test(uuid) from authenticated, anon, public;
drop function public.delete_hypothesis_test(uuid);
drop function private.delete_hypothesis_test(uuid);

create or replace function private.hypothesis_has_verification_basis(
  target_organisation_id uuid,
  target_hypothesis_id uuid,
  target_verification_rationale text
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  has_supporting_test boolean;
  has_hypothesis_evidence boolean;
begin
  select exists (
    select 1
    from public.problem_solving_hypothesis_tests test_row
    where test_row.organisation_id = target_organisation_id
      and test_row.hypothesis_id = target_hypothesis_id
      and test_row.completed_date is not null
      and test_row.cancelled_at is null
      and test_row.voided_at is null
      and test_row.conclusion = 'supports'
  ) into has_supporting_test;

  select exists (
    select 1
    from public.problem_solving_evidence_links evidence_row
    where evidence_row.organisation_id = target_organisation_id
      and evidence_row.hypothesis_id = target_hypothesis_id
  ) into has_hypothesis_evidence;

  return has_supporting_test
    or (
      has_hypothesis_evidence
      and target_verification_rationale is not null
      and btrim(target_verification_rationale) <> ''
    );
end;
$$;

alter function private.hypothesis_has_verification_basis(uuid, uuid, text) owner to lean_hub_private_owner;
revoke all on function private.hypothesis_has_verification_basis(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function private.hypothesis_has_verification_basis(uuid, uuid, text) to lean_hub_private_owner;

create or replace function private.hypothesis_verify_cause_allowed(
  target_organisation_id uuid,
  target_hypothesis_id uuid
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor_id uuid := private.current_membership_id(target_organisation_id);
  evidence_blocker text;
begin
  if exists (
    select 1
    from public.problem_solving_hypotheses h
    join public.problem_solving_cases c
      on c.organisation_id = h.organisation_id and c.id = h.problem_solving_case_id
    join public.problem_solving_hypothesis_tests t
      on t.organisation_id = h.organisation_id and t.hypothesis_id = h.id
    where h.organisation_id = target_organisation_id and h.id = target_hypothesis_id
      and c.severity in ('major', 'critical')
      and t.cancelled_at is null
      and (
        (t.conclusion = 'supports' and t.completed_date is not null and t.voided_at is null
          and t.completed_by_membership_id = actor_id)
        or (t.conclusion = 'refutes' and t.voided_at is not null
          and t.voided_by_membership_id = actor_id)
      )
  ) then
    raise exception 'A different reviewer must verify this cause. Add another verifier to the case, or lower the case severity.'
      using errcode = '42501';
  end if;

  evidence_blocker := private.hypothesis_verification_evidence_blocker(
    target_organisation_id, target_hypothesis_id
  );
  if evidence_blocker is not null then
    raise exception '%', evidence_blocker using errcode = '55000';
  end if;
end;
$$;

alter function private.hypothesis_verify_cause_allowed(uuid, uuid) owner to lean_hub_private_owner;
revoke all on function private.hypothesis_verify_cause_allowed(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.hypothesis_verify_cause_allowed(uuid, uuid) to lean_hub_private_owner;

create or replace function public.get_problem_solving_list(
  target_search text default null,
  target_status text default null,
  target_severity text default null,
  target_unit_id uuid default null,
  target_owner_membership_id uuid default null,
  target_facilitator_membership_id uuid default null,
  target_page integer default 1,
  target_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  offset_val integer;
  items jsonb;
  total_count integer;
begin
  if org_id is null then
    raise exception 'problem solving list is not authorised'
      using errcode = '42501';
  end if;

  offset_val := greatest((target_page - 1) * target_page_size, 0);

  select count(*)
  into total_count
  from public.problem_solving_cases ps_case
  where ps_case.organisation_id = org_id
    and private.can_read_problem_solving_case(org_id, ps_case.id)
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
    );

  select coalesce(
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
      order by ps_case.updated_at desc
    ),
    '[]'::jsonb
  )
  into items
  from public.problem_solving_cases ps_case
  where ps_case.organisation_id = org_id
    and private.can_read_problem_solving_case(org_id, ps_case.id)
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
  limit target_page_size
  offset offset_val;

  return jsonb_build_object(
    'items', items,
    'total_count', total_count,
    'page', target_page,
    'page_size', target_page_size
  );
end;
$$;

alter function public.get_problem_solving_list(
  text, text, text, uuid, uuid, uuid, integer, integer
) owner to postgres;
grant execute on function public.get_problem_solving_list(
  text, text, text, uuid, uuid, uuid, integer, integer
) to authenticated;
revoke all on function public.get_problem_solving_list(
  text, text, text, uuid, uuid, uuid, integer, integer
) from public, anon, service_role;
