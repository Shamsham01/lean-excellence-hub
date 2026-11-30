-- 20261130195000_pps_five_why_and_analysis_delete.sql
--
-- Problem Solving round 2:
--   * Allow update/delete of five_whys analysis nodes (leaf-only delete
--     already enforced). The previous fishbone-only guard made "Confirm
--     remove" on a Why step raise 'only fishbone causes can be changed here'.
--   * Add public.delete_analysis so authorised members can remove a whole
--     5 Why chain or Fishbone after confirmation.
--
-- Do not apply this migration to hosted in this PR. SENTINEL reviews
-- migrations. Repo-filename version: 20261130195000.
--
-- CREATE OR REPLACE of the existing node mutators keeps their owner
-- (lean_hub_private_owner) and ACL. The new delete_analysis functions are
-- granted EXECUTE to authenticated only; PUBLIC and anon are revoked.

create or replace function private.update_analysis_node(
  target_node_id uuid,
  target_label text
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
  node_row public.problem_solving_analysis_nodes%rowtype;
  analysis_case_id uuid;
  analysis_type text;
  rows_affected integer;
  audit_event text;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'analysis node update is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  if btrim(coalesce(target_label, '')) = '' then
    raise exception 'cause label is required'
      using errcode = '22023';
  end if;

  if char_length(btrim(target_label)) > 500 then
    raise exception 'cause label must be 500 characters or fewer'
      using errcode = '22023';
  end if;

  select n.*
  into node_row
  from public.problem_solving_analysis_nodes n
  where n.organisation_id = org_id
    and n.id = target_node_id
  for update;

  if not found then
    raise exception 'analysis node not found'
      using errcode = 'P0002';
  end if;

  select a.problem_solving_case_id, a.analysis_type
  into analysis_case_id, analysis_type
  from public.problem_solving_analyses a
  where a.organisation_id = org_id
    and a.id = node_row.analysis_id;

  if analysis_type is distinct from 'fishbone'
     and analysis_type is distinct from 'five_whys' then
    raise exception 'only fishbone causes and 5 Why steps can be changed here'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(org_id, analysis_case_id) then
    raise exception 'analysis node update is not authorised'
      using errcode = '42501';
  end if;

  perform private.require_problem_solving_case_open_for_mutation(
    org_id,
    analysis_case_id,
    'case is closed; analysis cannot be changed'
  );

  if node_row.linked_hypothesis_id is not null then
    raise exception 'promoted fishbone causes cannot be changed; edit the hypothesis instead'
      using errcode = '55000';
  end if;

  update public.problem_solving_analysis_nodes n
  set label = btrim(target_label)
  where n.organisation_id = org_id
    and n.id = target_node_id
    and n.linked_hypothesis_id is null;

  get diagnostics rows_affected = row_count;
  if rows_affected = 0 then
    raise exception 'analysis node update had no effect'
      using errcode = '55000';
  end if;

  audit_event := case
    when analysis_type = 'five_whys' then 'problem_solving.five_why_step_updated'
    else 'problem_solving.fishbone_cause_updated'
  end;

  perform private.append_business_audit(
    org_id,
    audit_event,
    analysis_case_id,
    'succeeded',
    jsonb_build_object(
      'case_id', analysis_case_id,
      'node_id', target_node_id,
      'analysis_type', analysis_type,
      'label', btrim(target_label)
    )
  );

  return true;
end;
$$;

create or replace function private.delete_analysis_node(
  target_node_id uuid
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
  node_row public.problem_solving_analysis_nodes%rowtype;
  analysis_case_id uuid;
  analysis_type text;
  rows_affected integer;
  audit_event text;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'analysis node deletion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select n.*
  into node_row
  from public.problem_solving_analysis_nodes n
  where n.organisation_id = org_id
    and n.id = target_node_id
  for update;

  if not found then
    raise exception 'analysis node not found'
      using errcode = 'P0002';
  end if;

  select a.problem_solving_case_id, a.analysis_type
  into analysis_case_id, analysis_type
  from public.problem_solving_analyses a
  where a.organisation_id = org_id
    and a.id = node_row.analysis_id;

  if analysis_type is distinct from 'fishbone'
     and analysis_type is distinct from 'five_whys' then
    raise exception 'only fishbone causes and 5 Why steps can be changed here'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(org_id, analysis_case_id) then
    raise exception 'analysis node deletion is not authorised'
      using errcode = '42501';
  end if;

  perform private.require_problem_solving_case_open_for_mutation(
    org_id,
    analysis_case_id,
    'case is closed; analysis cannot be changed'
  );

  if node_row.linked_hypothesis_id is not null then
    raise exception 'promoted fishbone causes cannot be removed; edit the hypothesis instead'
      using errcode = '55000';
  end if;

  if exists (
    select 1
    from public.problem_solving_analysis_nodes child
    where child.organisation_id = org_id
      and child.parent_node_id = target_node_id
  ) then
    raise exception 'remove child causes before deleting this node'
      using errcode = '55000';
  end if;

  delete from public.problem_solving_analysis_nodes n
  where n.organisation_id = org_id
    and n.id = target_node_id
    and n.linked_hypothesis_id is null;

  get diagnostics rows_affected = row_count;
  if rows_affected = 0 then
    raise exception 'analysis node deletion had no effect'
      using errcode = '55000';
  end if;

  audit_event := case
    when analysis_type = 'five_whys' then 'problem_solving.five_why_step_removed'
    else 'problem_solving.fishbone_cause_removed'
  end;

  perform private.append_business_audit(
    org_id,
    audit_event,
    analysis_case_id,
    'succeeded',
    jsonb_build_object(
      'case_id', analysis_case_id,
      'node_id', target_node_id,
      'analysis_type', analysis_type,
      'label', node_row.label
    )
  );

  return true;
end;
$$;

create or replace function private.delete_analysis(
  target_analysis_id uuid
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
  analysis_row public.problem_solving_analyses%rowtype;
  deleted_nodes integer := 0;
  batch_count integer;
  analysis_title text;
begin
  if org_id is null or actor_membership_id is null then
    raise exception 'analysis deletion is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_current_organisation_module_entitled('problem_solving');

  select a.*
  into analysis_row
  from public.problem_solving_analyses a
  where a.organisation_id = org_id
    and a.id = target_analysis_id
  for update;

  if not found then
    raise exception 'analysis not found'
      using errcode = 'P0002';
  end if;

  if analysis_row.analysis_type is distinct from 'fishbone'
     and analysis_row.analysis_type is distinct from 'five_whys' then
    raise exception 'only fishbone analyses and 5 Why chains can be deleted here'
      using errcode = '55000';
  end if;

  if not private.can_manage_problem_solving_case(
    org_id,
    analysis_row.problem_solving_case_id
  ) then
    raise exception 'analysis deletion is not authorised'
      using errcode = '42501';
  end if;

  perform private.require_problem_solving_case_open_for_mutation(
    org_id,
    analysis_row.problem_solving_case_id,
    'case is closed; analysis cannot be changed'
  );

  if exists (
    select 1
    from public.problem_solving_analysis_nodes n
    where n.organisation_id = org_id
      and n.analysis_id = target_analysis_id
      and n.linked_hypothesis_id is not null
  ) then
    raise exception 'promoted fishbone causes cannot be removed; edit the hypothesis instead'
      using errcode = '55000';
  end if;

  -- Parent-node FK is ON DELETE RESTRICT, so remove leaves first.
  loop
    delete from public.problem_solving_analysis_nodes n
    where n.organisation_id = org_id
      and n.analysis_id = target_analysis_id
      and n.linked_hypothesis_id is null
      and not exists (
        select 1
        from public.problem_solving_analysis_nodes child
        where child.organisation_id = org_id
          and child.parent_node_id = n.id
      );
    get diagnostics batch_count = row_count;
    deleted_nodes := deleted_nodes + batch_count;
    exit when batch_count = 0;
  end loop;

  if exists (
    select 1
    from public.problem_solving_analysis_nodes n
    where n.organisation_id = org_id
      and n.analysis_id = target_analysis_id
  ) then
    raise exception 'analysis deletion had no effect'
      using errcode = '55000';
  end if;

  analysis_title := analysis_row.title;

  delete from public.problem_solving_analyses a
  where a.organisation_id = org_id
    and a.id = target_analysis_id;

  if not found then
    raise exception 'analysis deletion had no effect'
      using errcode = '55000';
  end if;

  perform private.append_business_audit(
    org_id,
    'problem_solving.analysis_removed',
    analysis_row.problem_solving_case_id,
    'succeeded',
    jsonb_build_object(
      'case_id', analysis_row.problem_solving_case_id,
      'analysis_id', target_analysis_id,
      'analysis_type', analysis_row.analysis_type,
      'title', analysis_title,
      'deleted_node_count', deleted_nodes
    )
  );

  return true;
end;
$$;

create or replace function public.delete_analysis(target_analysis_id uuid)
returns boolean
language sql
volatile
security definer
set search_path = ''
as $$
  select private.delete_analysis(target_analysis_id)
$$;

revoke all on function public.delete_analysis(uuid) from public, anon;
grant execute on function public.delete_analysis(uuid) to authenticated;

revoke all on function private.delete_analysis(uuid) from public, anon, authenticated, service_role;
grant execute on function private.delete_analysis(uuid) to lean_hub_private_owner;
alter function private.delete_analysis(uuid) owner to lean_hub_private_owner;
