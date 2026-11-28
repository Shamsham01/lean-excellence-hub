-- 20261128190000_gemba_sentinel_followups_n1b_n4b.sql
--
-- SENTINEL non-blocking follow-ups from the #428 review (Gemba RPC hardening):
--   N1b: explicitly revoke service_role EXECUTE on the RLS evidence predicate
--        private.can_read_gemba_action_evidence. Hosted (read 2026-11-28) already
--        has ACL {lean_hub_private_owner=X/lean_hub_private_owner,
--        authenticated=X/lean_hub_private_owner}, so this pins intent and is a
--        no-op there.
--   N4b: after authorisation, a missing definition raised the distinct message
--        'Definition not found', letting an authorised manager tell a missing id
--        from a present one. Use the same denial message (errcode unchanged).
--   N5:  exact proacl pins live in the matching pgTAP test.
--
-- CREATE OR REPLACE keeps the existing owner (lean_hub_private_owner) and ACL.
-- Idempotent: no DML; REVOKE is a no-op on re-run.

create or replace function private.remove_gemba_definition(target_definition_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  org uuid := private.current_organisation_id();
  actor uuid := private.current_membership_id(org);
begin
  if actor is null or not coalesce(private.membership_can_author_gemba_definition(org, actor, target_definition_id), false) then
    raise exception 'Definition management is not authorised' using errcode='42501';
  end if;
  perform 1 from public.gemba_definitions where organisation_id=org and id=target_definition_id for update;
  if not found then raise exception 'Definition management is not authorised' using errcode='42501'; end if;
  perform 1 from public.gemba_definition_versions where definition_id=target_definition_id for update;
  if exists (select 1 from public.gemba_walks w join public.gemba_definition_versions v on v.id=w.definition_version_id
    where v.definition_id=target_definition_id)
    or exists(select 1 from public.schedule_definitions where activity_resource_id=target_definition_id) then
    update public.gemba_definitions set archived_at=statement_timestamp() where id=target_definition_id;
    update public.gemba_definition_versions set status='archived', archived_at=statement_timestamp() where definition_id=target_definition_id and status <> 'archived';
    return 'archived';
  end if;
  delete from public.gemba_definition_applicable_units where definition_id=target_definition_id;
  delete from public.gemba_definition_versions where definition_id=target_definition_id;
  delete from public.gemba_definitions where id=target_definition_id;
  return 'deleted';
end;
$$;

revoke execute on function private.can_read_gemba_action_evidence(uuid, uuid) from service_role;
