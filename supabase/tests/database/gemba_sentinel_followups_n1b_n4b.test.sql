-- SENTINEL #428 follow-ups N1b / N4b / N5: exact ACL pins for the Gemba RPCs
-- and the evidence predicate, plus the unified denial message.
begin;
select plan(8);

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
select ok(position('Definition not found' in pg_get_functiondef('private.remove_gemba_definition(uuid)'::regprocedure)) = 0,
  'N4b: missing definitions no longer get a distinct message');
select ok(position('Definition management is not authorised' in pg_get_functiondef('private.remove_gemba_definition(uuid)'::regprocedure)) > 0,
  'N4b: removal keeps the authorisation denial message');

select * from finish();
rollback;
