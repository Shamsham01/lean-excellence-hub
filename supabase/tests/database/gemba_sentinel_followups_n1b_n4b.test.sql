-- SENTINEL #428 follow-ups N1b / N4b / N5: exact ACL pins for the Gemba RPCs
-- and the evidence predicate, plus the unified denial message.
begin;
select plan(23);

select is((select proacl::text from pg_proc where oid = 'public.remove_gemba_definition(uuid)'::regprocedure),
  '{postgres=X/postgres,authenticated=X/postgres}',
  'public.remove_gemba_definition ACL is exactly postgres + authenticated');
select is((select proacl::text from pg_proc where oid = 'public.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  '{postgres=X/postgres,authenticated=X/postgres}',
  'public.save_gemba_prompt_capture ACL is exactly postgres + authenticated');
select is((select proacl::text from pg_proc where oid = 'private.remove_gemba_definition(uuid)'::regprocedure),
  '{lean_hub_private_owner=X/lean_hub_private_owner}',
  'private.remove_gemba_definition is owner-only');
select is((select proacl::text from pg_proc where oid = 'private.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  '{lean_hub_private_owner=X/lean_hub_private_owner}',
  'private.save_gemba_prompt_capture is owner-only');
select is((select proacl::text from pg_proc where oid = 'private.can_read_gemba_action_evidence(uuid,uuid)'::regprocedure),
  '{lean_hub_private_owner=X/lean_hub_private_owner,authenticated=X/lean_hub_private_owner}',
  'private.can_read_gemba_action_evidence ACL is exactly owner + authenticated');
select ok(not has_function_privilege('service_role', 'private.can_read_gemba_action_evidence(uuid,uuid)', 'EXECUTE'),
  'N1b: service_role cannot execute the evidence predicate');
-- N1 (SENTINEL #439 review): exact occurrence counts in the function body.
select is((select (length(prosrc) - length(replace(prosrc, 'Definition management is not authorised', '')))
    / length('Definition management is not authorised')
  from pg_proc where oid = 'private.remove_gemba_definition(uuid)'::regprocedure),
  2,
  'N4b: removal raises the authorisation denial exactly twice (unauthorised and missing definition)');
select is((select (length(prosrc) - length(replace(prosrc, 'Definition not found', '')))
    / length('Definition not found')
  from pg_proc where oid = 'private.remove_gemba_definition(uuid)'::regprocedure),
  0,
  'N4b: missing definitions no longer get a distinct message');

-- N3 (SENTINEL #439 review): pin owner, SECURITY DEFINER and search_path as the
-- migrations produce them. The public wrappers are deliberately owned by postgres
-- (20261125220000_gemba_rpc_execute_hardening.sql); private writers and the
-- evidence predicate are owned by lean_hub_private_owner.
select is((select pg_get_userbyid(proowner)::text from pg_proc where oid = 'public.remove_gemba_definition(uuid)'::regprocedure),
  'postgres', 'public.remove_gemba_definition is owned by postgres');
select is((select prosecdef from pg_proc where oid = 'public.remove_gemba_definition(uuid)'::regprocedure),
  true, 'public.remove_gemba_definition is SECURITY DEFINER');
select is((select proconfig from pg_proc where oid = 'public.remove_gemba_definition(uuid)'::regprocedure),
  array['search_path=""']::text[], 'public.remove_gemba_definition pins an empty search_path');
select is((select pg_get_userbyid(proowner)::text from pg_proc where oid = 'public.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  'postgres', 'public.save_gemba_prompt_capture is owned by postgres');
select is((select prosecdef from pg_proc where oid = 'public.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  true, 'public.save_gemba_prompt_capture is SECURITY DEFINER');
select is((select proconfig from pg_proc where oid = 'public.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  array['search_path=""']::text[], 'public.save_gemba_prompt_capture pins an empty search_path');
select is((select pg_get_userbyid(proowner)::text from pg_proc where oid = 'private.remove_gemba_definition(uuid)'::regprocedure),
  'lean_hub_private_owner', 'private.remove_gemba_definition is owned by lean_hub_private_owner');
select is((select prosecdef from pg_proc where oid = 'private.remove_gemba_definition(uuid)'::regprocedure),
  true, 'private.remove_gemba_definition is SECURITY DEFINER');
select is((select proconfig from pg_proc where oid = 'private.remove_gemba_definition(uuid)'::regprocedure),
  array['search_path=""']::text[], 'private.remove_gemba_definition pins an empty search_path');
select is((select pg_get_userbyid(proowner)::text from pg_proc where oid = 'private.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  'lean_hub_private_owner', 'private.save_gemba_prompt_capture is owned by lean_hub_private_owner');
select is((select prosecdef from pg_proc where oid = 'private.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  true, 'private.save_gemba_prompt_capture is SECURITY DEFINER');
select is((select proconfig from pg_proc where oid = 'private.save_gemba_prompt_capture(uuid,uuid,text,boolean,text,boolean)'::regprocedure),
  array['search_path=""']::text[], 'private.save_gemba_prompt_capture pins an empty search_path');
select is((select pg_get_userbyid(proowner)::text from pg_proc where oid = 'private.can_read_gemba_action_evidence(uuid,uuid)'::regprocedure),
  'lean_hub_private_owner', 'private.can_read_gemba_action_evidence is owned by lean_hub_private_owner');
select is((select prosecdef from pg_proc where oid = 'private.can_read_gemba_action_evidence(uuid,uuid)'::regprocedure),
  true, 'private.can_read_gemba_action_evidence is SECURITY DEFINER');
select is((select proconfig from pg_proc where oid = 'private.can_read_gemba_action_evidence(uuid,uuid)'::regprocedure),
  array['search_path=""']::text[], 'private.can_read_gemba_action_evidence pins an empty search_path');

select * from finish();
rollback;
