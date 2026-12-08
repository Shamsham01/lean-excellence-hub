-- SENTINEL #438 follow-up: remove PUBLIC/anon EXECUTE from the public
-- access-administration wrappers created in 20260824201825.
--
-- These SECURITY INVOKER wrappers only delegate to private.* functions that
-- authenticated may execute and anon, PUBLIC and service_role may not, so an
-- anon call already fails inside the private function. Revoking the wrapper
-- EXECUTE makes the boundary explicit and stops anon reaching them at all.
-- The explicit authenticated grant is restated (idempotent). service_role
-- loses only the implicit PUBLIC EXECUTE; it could never complete these
-- calls because the private functions deny it.
--
-- No function body, owner or signature changes.

do $$
declare
  function_signature regprocedure;
begin
  foreach function_signature in array array[
    'public.add_role_permission(uuid,uuid,text)'::regprocedure,
    'public.create_organisation_unit(uuid,uuid,text,text,text)'::regprocedure,
    'public.create_role_draft(uuid,text,text,text)'::regprocedure,
    'public.grant_role_version(uuid,uuid,uuid,text,uuid)'::regprocedure,
    'public.issue_organisation_invitation(uuid,text,text,bytea,timestamptz,uuid,text,uuid)'::regprocedure,
    'public.move_organisation_unit(uuid,uuid,uuid)'::regprocedure,
    'public.publish_role_version(uuid,uuid)'::regprocedure,
    'public.revoke_access_grant(uuid,uuid,text)'::regprocedure,
    'public.set_membership_status(uuid,uuid,text,text)'::regprocedure,
    'public.set_organisation_unit_status(uuid,uuid,text,text)'::regprocedure,
    'public.suspend_or_close_organisation(uuid,text,text)'::regprocedure
  ]
  loop
    execute format('revoke execute on function %s from public, anon', function_signature);
    execute format('grant execute on function %s to authenticated', function_signature);
  end loop;
end
$$;

-- Colleague CSV import of unit rows runs inside
-- private.process_people_invitation_import_row (SECURITY DEFINER, owner
-- lean_hub_private_owner; 20261107190000:1235), which calls this wrapper.
-- lean_hub_private_owner is not a member of authenticated and held EXECUTE on
-- the wrapper only through PUBLIC, so without this explicit grant every unit
-- row would fail with "permission denied for function
-- create_organisation_unit". Same pattern as public.member_has_permission
-- (20260925122602). PUBLIC and anon stay revoked.
grant execute on function public.create_organisation_unit(uuid,uuid,text,text,text) to lean_hub_private_owner;
