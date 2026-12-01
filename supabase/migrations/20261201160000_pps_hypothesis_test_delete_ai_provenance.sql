-- Allow deleting a pending hypothesis test that was created by accepting a
-- LeanAI proposal.
--
-- Bug (1 Dec 2026, Harbourfield 5 Why case): tests accepted from LeanAI
-- proposals each have an ai_acceptance_provenance row, and
-- private.delete_hypothesis_test refused to delete any test with AI
-- provenance (55000), so every AI-accepted pending test was undeletable.
--
-- Change: provenance no longer blocks deletion. The provenance row is kept
-- (proposal, run, accepter, accepted_at stay intact) and re-pointed to the
-- owning case via the existing case-level column, satisfying the
-- exactly-one-target check and the ON DELETE RESTRICT FK. The re-pointed
-- provenance ids and proposal ids (plus a count) are recorded in the immutable
-- hypothesis_test.deleted audit metadata and the HypothesisTestDeleted event
-- payload, so the proposal -> deleted test link is never lost. Linked evidence
-- and LeanAI source references still block deletion (message reworded to drop
-- "AI provenance", which no longer blocks).
--
-- Also fixes the HypothesisTestDeleted outbox idempotency key: it reused the
-- bare test id (already taken by HypothesisTestCreated), so the delete event
-- was never enqueued. Hosted has no delete events or audits yet (verified
-- read-only 1 Dec 2026), so no backfill is needed.

create or replace function private.delete_hypothesis_test(
  target_test_id uuid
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
  test_row public.problem_solving_hypothesis_tests%rowtype;
  hypothesis_row public.problem_solving_hypotheses%rowtype;
  reassigned_provenance_ids uuid[] := '{}'::uuid[];
  reassigned_proposal_ids uuid[] := '{}'::uuid[];
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'hypothesis test deletion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select test_table.*
  into test_row
  from public.problem_solving_hypothesis_tests test_table
  where test_table.organisation_id = org_id
    and test_table.id = target_test_id;

  if not found
    or not private.can_manage_problem_solving_case(
      org_id,
      test_row.problem_solving_case_id
    ) then
    raise exception 'hypothesis test deletion is not authorised'
      using errcode = '42501';
  end if;

  perform private.require_problem_solving_case_open_for_mutation(
    org_id,
    test_row.problem_solving_case_id,
    'case is closed; hypothesis cannot be changed'
  );

  select test_table.*
  into test_row
  from public.problem_solving_hypothesis_tests test_table
  where test_table.organisation_id = org_id
    and test_table.id = target_test_id
  for update;

  if not found then
    raise exception 'hypothesis test deletion is not authorised'
      using errcode = '42501';
  end if;

  select hypothesis_table.*
  into hypothesis_row
  from public.problem_solving_hypotheses hypothesis_table
  where hypothesis_table.organisation_id = org_id
    and hypothesis_table.id = test_row.hypothesis_id;

  if hypothesis_row.status in ('verified', 'rejected', 'superseded') then
    raise exception 'cannot delete tests for a hypothesis in terminal state'
      using errcode = '55000';
  end if;

  if test_row.completed_date is not null then
    raise exception 'only pending hypothesis tests can be deleted'
      using errcode = '55000';
  end if;

  if exists (
    select 1
    from public.problem_solving_evidence_links link_row
    where link_row.organisation_id = org_id
      and link_row.hypothesis_test_id = target_test_id
  )
  or exists (
    select 1
    from public.ai_source_references ref_row
    where ref_row.organisation_id = org_id
      and ref_row.hypothesis_test_id = target_test_id
  )
  then
    raise exception 'hypothesis test has linked evidence or LeanAI source references and cannot be deleted'
      using errcode = '55000';
  end if;

  -- A pending test that came from an accepted LeanAI proposal keeps its
  -- acceptance provenance (who accepted which proposal from which run), but the
  -- provenance is re-pointed to the case so the FK no longer pins the test.
  -- The re-pointed provenance and proposal ids are written to the immutable
  -- audit row and the domain event so the proposal -> test link survives.
  with moved as (
    update public.ai_acceptance_provenance prov_row
    set hypothesis_test_id = null,
        problem_solving_case_id = test_row.problem_solving_case_id
    where prov_row.organisation_id = org_id
      and prov_row.hypothesis_test_id = target_test_id
    returning prov_row.id, prov_row.ai_proposal_id
  )
  select
    coalesce(array_agg(moved.id order by moved.id), '{}'::uuid[]),
    coalesce(array_agg(moved.ai_proposal_id order by moved.id), '{}'::uuid[])
  into reassigned_provenance_ids, reassigned_proposal_ids
  from moved;

  delete from public.problem_solving_client_mutations mutation_row
  where mutation_row.organisation_id = org_id
    and mutation_row.resource_type = 'hypothesis_test'
    and mutation_row.resource_id = target_test_id;

  delete from public.problem_solving_hypothesis_tests test_table
  where test_table.organisation_id = org_id
    and test_table.id = target_test_id
    and test_table.completed_date is null;

  perform private.append_business_audit(
    org_id,
    'hypothesis_test.deleted',
    test_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'test_id', target_test_id,
      'hypothesis_id', test_row.hypothesis_id,
      'case_id', test_row.problem_solving_case_id,
      'ai_provenance_reassigned_to_case', cardinality(reassigned_provenance_ids),
      'ai_provenance_ids', to_jsonb(reassigned_provenance_ids),
      'ai_proposal_ids', to_jsonb(reassigned_proposal_ids)
    )
  );

  perform private.enqueue_domain_event(
    org_id,
    test_row.problem_solving_case_id,
    'HypothesisTestDeleted',
    -- Distinct key: the bare test id is already used by HypothesisTestCreated,
    -- so ON CONFLICT DO NOTHING silently dropped every delete event.
    'HypothesisTestDeleted:' || target_test_id::text,
    jsonb_build_object(
      'test_id', target_test_id,
      'hypothesis_id', test_row.hypothesis_id,
      'case_id', test_row.problem_solving_case_id,
      'ai_provenance_ids', to_jsonb(reassigned_provenance_ids),
      'ai_proposal_ids', to_jsonb(reassigned_proposal_ids)
    )
  );

  return true;
end;
$$;

alter function private.delete_hypothesis_test(uuid) owner to lean_hub_private_owner;

revoke all on function private.delete_hypothesis_test(uuid)
  from public, anon, authenticated, service_role;

grant execute on function private.delete_hypothesis_test(uuid) to lean_hub_private_owner;

comment on column public.ai_acceptance_provenance.problem_solving_case_id is
  'Case-level acceptance target (problem statement, target condition, graph analyses). Rows whose proposal has proposal_type = ''hypothesis_test'' are former test-level acceptances re-pointed here when the pending hypothesis test was deleted; the original test id and these provenance/proposal ids are recorded in the hypothesis_test.deleted business audit event and the HypothesisTestDeleted domain event.';
