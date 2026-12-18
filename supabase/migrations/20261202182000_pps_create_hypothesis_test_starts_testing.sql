-- Plan the first test and enter testing in the same transaction.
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
  new_id uuid := gen_random_uuid();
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

  end if;

  if normalized_expected is null then
    raise exception 'expected result is required' using errcode = '22023';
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

  -- The hypothesis remains locked from the first read. A replay returns above.
  if hypothesis_row.status = 'proposed' then
    perform private.update_hypothesis_status(target_hypothesis_id, 'testing', 'Test planned');
  end if;

  return new_id;
end;
$$;

alter function private.create_hypothesis_test(uuid, text, text, text, uuid, date, text) owner to lean_hub_private_owner;
revoke all on function private.create_hypothesis_test(uuid, text, text, text, uuid, date, text) from public, anon, authenticated, service_role;
grant execute on function private.create_hypothesis_test(uuid, text, text, text, uuid, date, text) to lean_hub_private_owner;

-- Keep creation and the optional verified-cause link atomic.
create or replace function private.create_countermeasure_for_verified_cause(
  target_case_id uuid,
  target_hypothesis_id uuid,
  target_title text,
  target_description text default null,
  target_rationale text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  new_id uuid;
begin
  new_id := private.create_countermeasure(
    target_case_id, target_title, target_description, target_rationale
  );

  if not exists (
    select 1 from public.problem_solving_hypotheses h
    where h.organisation_id = private.current_organisation_id()
      and h.problem_solving_case_id = target_case_id
      and h.id = target_hypothesis_id
      and h.status = 'verified'
  ) then
    raise exception 'select a verified cause from this case' using errcode = '22023';
  end if;

  perform private.link_countermeasure_causes(new_id, array[target_hypothesis_id]);
  return new_id;
end;
$$;

alter function private.create_countermeasure_for_verified_cause(uuid, uuid, text, text, text) owner to lean_hub_private_owner;
revoke all on function private.create_countermeasure_for_verified_cause(uuid, uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function private.create_countermeasure_for_verified_cause(uuid, uuid, text, text, text) to lean_hub_private_owner;

create or replace function public.create_countermeasure_for_verified_cause(
  target_case_id uuid,
  target_hypothesis_id uuid,
  target_title text,
  target_description text default null,
  target_rationale text default null
)
returns uuid
language sql
volatile
security definer
set search_path = ''
as $$ select private.create_countermeasure_for_verified_cause(
  target_case_id, target_hypothesis_id, target_title, target_description, target_rationale
) $$;

revoke all on function public.create_countermeasure_for_verified_cause(uuid, uuid, text, text, text) from public, anon, service_role;
grant execute on function public.create_countermeasure_for_verified_cause(uuid, uuid, text, text, text) to authenticated;
