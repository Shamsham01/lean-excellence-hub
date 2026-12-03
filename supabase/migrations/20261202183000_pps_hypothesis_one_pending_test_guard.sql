-- Existing pending rows need a maintainer decision before the unique index can be installed.
do $$
begin
  if exists (
    select 1 from public.problem_solving_hypothesis_tests
    where completed_date is null and cancelled_at is null
    group by organisation_id, hypothesis_id
    having count(*) > 1
  ) then
    raise exception 'cannot enforce one pending test: some hypotheses have multiple pending tests'
      using errcode = '23505',
        hint = 'Resolve the duplicate pending tests with cancellation before retrying this migration.';
  end if;
end;
$$;

create unique index ps_hypothesis_tests_one_pending_idx
  on public.problem_solving_hypothesis_tests (organisation_id, hypothesis_id)
  where completed_date is null and cancelled_at is null;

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

  normalized_expected := nullif(btrim(coalesce(target_expected_result, ''), E' \t\r\n\f'), '');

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

  if hypothesis_row.status in ('verified', 'rejected', 'superseded', 'discarded') then
    raise exception 'cannot create tests for a hypothesis in terminal state'
      using errcode = '55000';
  end if;

  if normalized_expected is null then
    raise exception 'expected result is required' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.problem_solving_hypothesis_tests t
    where t.organisation_id = org_id and t.hypothesis_id = target_hypothesis_id
      and t.completed_date is null and t.cancelled_at is null
  ) then
    raise exception 'a pending test already exists for this hypothesis' using errcode = '55000';
  end if;

  if exists (
    select 1 from public.problem_solving_hypothesis_tests t
    where t.organisation_id = org_id and t.hypothesis_id = target_hypothesis_id
      and t.cancelled_at is null
      and t.voided_at is null
      and lower(btrim(t.test_question)) = lower(btrim(target_test_question))
  ) then
    raise exception 'a test with this question already exists for this hypothesis' using errcode = '55000';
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

-- Create the two records and resolve the proposal in one transaction.
create or replace function private.accept_ai_hypothesis_with_first_test(
  target_ai_proposal_id uuid,
  target_statement text,
  target_test_question text,
  target_expected_result text,
  target_method text,
  target_analysis_node_id uuid default null,
  target_parent_hypothesis_id uuid default null,
  target_category text default null,
  target_rationale text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  proposal_row public.ai_proposals%rowtype;
  node_type text;
  node_hypothesis_id uuid;
  new_hypothesis_id uuid;
  new_test_id uuid;
begin
  select p.* into proposal_row from public.ai_proposals p
  where p.organisation_id = org_id and p.id = target_ai_proposal_id
  for update;

  if not found or proposal_row.proposal_type <> 'hypothesis'
     or proposal_row.problem_solving_case_id is null
     or not private.can_read_ai_session(org_id, proposal_row.ai_session_id)
     or not private.can_manage_problem_solving_case(org_id, proposal_row.problem_solving_case_id) then
    raise exception 'hypothesis proposal acceptance is not authorised' using errcode = '42501';
  end if;
  if proposal_row.status <> 'pending' then
    raise exception 'ai proposal is not pending' using errcode = '55000';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');
  perform private.require_problem_solving_case_open_for_mutation(
    org_id, proposal_row.problem_solving_case_id, 'case is closed; hypothesis cannot be changed'
  );

  if target_analysis_node_id is not null then
    select a.analysis_type, n.linked_hypothesis_id into node_type, node_hypothesis_id
    from public.problem_solving_analysis_nodes n
    join public.problem_solving_analyses a
      on a.organisation_id = n.organisation_id and a.id = n.analysis_id
    where n.organisation_id = org_id and n.id = target_analysis_node_id
      and a.problem_solving_case_id = proposal_row.problem_solving_case_id
    for update of n;

    if not found or node_type not in ('fishbone', 'five_whys') then
      raise exception 'referenced cause is not valid for this case' using errcode = '22023';
    end if;
    if node_hypothesis_id is not null then
      raise exception 'this cause is already linked to a hypothesis' using errcode = '55000';
    end if;
  end if;

  if node_type = 'fishbone' then
    new_hypothesis_id := private.promote_analysis_node_to_hypothesis(
      target_analysis_node_id, target_statement, target_category, proposal_row.problem_solving_case_id
    );
  else
    new_hypothesis_id := private.create_hypothesis(
      proposal_row.problem_solving_case_id, target_statement, target_parent_hypothesis_id,
      target_category, target_rationale
    );
    if target_analysis_node_id is not null then
      -- Five Why steps use their own link path. The row above is locked and case-scoped.
      update public.problem_solving_analysis_nodes n
      set linked_hypothesis_id = new_hypothesis_id
      where n.organisation_id = org_id and n.id = target_analysis_node_id;
    end if;
  end if;

  new_test_id := private.create_hypothesis_test(
    new_hypothesis_id, target_test_question, target_expected_result, target_method
  );
  perform private.record_ai_proposal_accepted(
    target_ai_proposal_id, target_hypothesis_test_id => new_test_id
  );
  return new_hypothesis_id;
end;
$$;

alter function private.accept_ai_hypothesis_with_first_test(uuid, text, text, text, text, uuid, uuid, text, text) owner to lean_hub_private_owner;
revoke all on function private.accept_ai_hypothesis_with_first_test(uuid, text, text, text, text, uuid, uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function private.accept_ai_hypothesis_with_first_test(uuid, text, text, text, text, uuid, uuid, text, text) to lean_hub_private_owner;

create or replace function public.accept_ai_hypothesis_with_first_test(
  target_ai_proposal_id uuid,
  target_statement text,
  target_test_question text,
  target_expected_result text,
  target_method text,
  target_analysis_node_id uuid default null,
  target_parent_hypothesis_id uuid default null,
  target_category text default null,
  target_rationale text default null
)
returns uuid
language sql
volatile
security definer
set search_path = ''
as $$ select private.accept_ai_hypothesis_with_first_test(
  target_ai_proposal_id, target_statement, target_test_question, target_expected_result,
  target_method, target_analysis_node_id, target_parent_hypothesis_id, target_category, target_rationale
) $$;

revoke all on function public.accept_ai_hypothesis_with_first_test(uuid, text, text, text, text, uuid, uuid, text, text) from public, anon, service_role;
grant execute on function public.accept_ai_hypothesis_with_first_test(uuid, text, text, text, text, uuid, uuid, text, text) to authenticated;
