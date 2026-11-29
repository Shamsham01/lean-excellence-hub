begin;

select plan(4);

-- INVARIANT (SENTINEL #438 non-blocking item 1): exact allowlist of public
-- schema functions that PUBLIC or anon can EXECUTE.
--
-- Adding, removing or re-signing a PUBLIC/anon-executable function in schema
-- public must update these lists deliberately in the same PR and get SENTINEL
-- review. Do not "fix" a failure here by just regenerating the lists.
--
-- Source: hosted snapshot (project zsadfvjtknbbfomlmttv), 29 Nov 2026:
-- 59 functions with PUBLIC EXECUTE and 62 with anon EXECUTE (direct grant or
-- via PUBLIC). Extension-owned functions are excluded (none today).
-- public.rls_auto_enable() is platform-managed and exists only on hosted
-- (deferred in 20260925122602), so it is excluded here so local CI and hosted
-- agree: 58 PUBLIC and 61 anon below.
--
-- PUBLIC EXECUTE comes from proacl containing grantee 0, or a NULL proacl
-- (the default ACL grants PUBLIC EXECUTE on functions).

select ok(
  pg_catalog.to_regrole('anon') is not null,
  'anon role exists'
);

select set_eq(
  $q$
    select pg_catalog.format(
      '%s.%s(%s)', n.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes)
    )
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.oid <> coalesce(pg_catalog.to_regprocedure('public.rls_auto_enable()'), 0)
      and not exists (
        select 1
        from pg_catalog.pg_depend d
        where d.classid = 'pg_catalog.pg_proc'::regclass
          and d.objid = p.oid
          and d.deptype = 'e'
      )
      and exists (
        select 1
        from pg_catalog.aclexplode(
          coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
        ) acl
        where acl.privilege_type = 'EXECUTE'
          and acl.grantee = 0
      )
  $q$,
  $v$
    values
      ('public.accept_organisation_invitation(bytea)'),
      ('public.add_maturity_level(uuid, integer, text, text, text, text)'),
      ('public.add_role_permission(uuid, uuid, text)'),
      ('public.add_template_question(uuid, uuid, text, text, integer, boolean, boolean, text, jsonb)'),
      ('public.add_template_section(uuid, text, integer)'),
      ('public.approve_maturity_assessment(uuid)'),
      ('public.authentication_rate_limit_allows(text, text, bytea, integer, integer)'),
      ('public.begin_assessor_review(uuid)'),
      ('public.calculate_maturity_assessment_scores(uuid)'),
      ('public.can_read_maturity_assessment(uuid, uuid)'),
      ('public.cancel_maturity_assessment(uuid, text)'),
      ('public.complete_self_assessment(uuid)'),
      ('public.complete_template_submission(uuid)'),
      ('public.confirm_attachment_upload(uuid)'),
      ('public.consume_authentication_rate_limit(text, text, bytea, integer, integer, integer)'),
      ('public.create_action(text, text, text, uuid, uuid, timestamp with time zone, text)'),
      ('public.create_comment(uuid, text)'),
      ('public.create_maturity_action(text, uuid, uuid, uuid, uuid, text, text, timestamp with time zone)'),
      ('public.create_maturity_model_draft(text, text)'),
      ('public.create_maturity_model_successor_version(uuid)'),
      ('public.create_organisation_unit(uuid, uuid, text, text, text)'),
      ('public.create_protected_role_draft(uuid, text, text, text)'),
      ('public.create_role_draft(uuid, text, text, text)'),
      ('public.create_template_draft(text, text)'),
      ('public.create_template_submission(uuid)'),
      ('public.create_template_successor_version(uuid)'),
      ('public.current_identity_state()'),
      ('public.current_workforce_login_identifier()'),
      ('public.disable_workforce_identity(uuid, text)'),
      ('public.edit_comment(uuid, text)'),
      ('public.expire_organisation_security_state(uuid)'),
      ('public.finalise_identity_enrolment(uuid)'),
      ('public.grant_role_version(uuid, uuid, uuid, text, uuid)'),
      ('public.initiate_attachment_upload(uuid, text, text, bigint)'),
      ('public.issue_organisation_invitation(uuid, text, text, bytea, timestamp with time zone, uuid, text, uuid)'),
      ('public.link_criterion_question(uuid, uuid, boolean, jsonb)'),
      ('public.link_maturity_evidence(uuid, uuid, uuid, uuid)'),
      ('public.move_organisation_unit(uuid, uuid, uuid)'),
      ('public.provision_organisation(uuid, text, text, text, text, text)'),
      ('public.provision_workforce_identity(uuid, uuid, uuid, text, text, text)'),
      ('public.publish_maturity_model_version(uuid)'),
      ('public.publish_official_maturity_result(uuid)'),
      ('public.publish_role_version(uuid, uuid)'),
      ('public.publish_template_version(uuid)'),
      ('public.record_authentication_security_event(text, text, uuid)'),
      ('public.release_authentication_rate_limit(text, text, bytea, integer, integer)'),
      ('public.resolve_workforce_login(text, text)'),
      ('public.restore_organisation(uuid, text)'),
      ('public.revoke_access_grant(uuid, uuid, text)'),
      ('public.revoke_identity_sessions(uuid, text)'),
      ('public.revoke_organisation_invitation(uuid, uuid, text)'),
      ('public.set_membership_status(uuid, uuid, text, text)'),
      ('public.set_organisation_unit_status(uuid, uuid, text, text)'),
      ('public.submit_maturity_assessment(uuid)'),
      ('public.suspend_or_close_organisation(uuid, text, text)'),
      ('public.switch_organisation(uuid)'),
      ('public.upsert_maturity_assessment_answer(uuid, uuid, boolean, text, numeric, date, jsonb)'),
      ('public.upsert_template_answer(uuid, uuid, boolean, text, numeric, date, jsonb)')
  $v$,
  'public functions with PUBLIC EXECUTE match the allowlist exactly'
);

select set_eq(
  $q$
    select pg_catalog.format(
      '%s.%s(%s)', n.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes)
    )
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.oid <> coalesce(pg_catalog.to_regprocedure('public.rls_auto_enable()'), 0)
      and not exists (
        select 1
        from pg_catalog.pg_depend d
        where d.classid = 'pg_catalog.pg_proc'::regclass
          and d.objid = p.oid
          and d.deptype = 'e'
      )
      and exists (
        select 1
        from pg_catalog.aclexplode(
          coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
        ) acl
        where acl.privilege_type = 'EXECUTE'
          and acl.grantee in (0, 'anon'::regrole::oid)
      )
  $q$,
  $v$
    values
      ('public.accept_organisation_invitation(bytea)'),
      ('public.add_maturity_level(uuid, integer, text, text, text, text)'),
      ('public.add_role_permission(uuid, uuid, text)'),
      ('public.add_template_question(uuid, uuid, text, text, integer, boolean, boolean, text, jsonb)'),
      ('public.add_template_section(uuid, text, integer)'),
      ('public.approve_maturity_assessment(uuid)'),
      ('public.authentication_rate_limit_allows(text, text, bytea, integer, integer)'),
      ('public.begin_assessor_review(uuid)'),
      ('public.calculate_maturity_assessment_scores(uuid)'),
      ('public.can_read_maturity_assessment(uuid, uuid)'),
      ('public.cancel_maturity_assessment(uuid, text)'),
      ('public.complete_self_assessment(uuid)'),
      ('public.complete_template_submission(uuid)'),
      ('public.confirm_attachment_upload(uuid)'),
      ('public.consume_authentication_rate_limit(text, text, bytea, integer, integer, integer)'),
      ('public.create_action(text, text, text, uuid, uuid, timestamp with time zone, text)'),
      ('public.create_comment(uuid, text)'),
      ('public.create_maturity_action(text, uuid, uuid, uuid, uuid, text, text, timestamp with time zone)'),
      ('public.create_maturity_model_draft(text, text)'),
      ('public.create_maturity_model_successor_version(uuid)'),
      ('public.create_organisation_unit(uuid, uuid, text, text, text)'),
      ('public.create_protected_role_draft(uuid, text, text, text)'),
      ('public.create_role_draft(uuid, text, text, text)'),
      ('public.create_template_draft(text, text)'),
      ('public.create_template_submission(uuid)'),
      ('public.create_template_successor_version(uuid)'),
      ('public.current_identity_state()'),
      ('public.current_workforce_login_identifier()'),
      ('public.disable_workforce_identity(uuid, text)'),
      ('public.edit_comment(uuid, text)'),
      ('public.expire_organisation_security_state(uuid)'),
      ('public.finalise_identity_enrolment(uuid)'),
      ('public.grant_role_version(uuid, uuid, uuid, text, uuid)'),
      ('public.initiate_attachment_upload(uuid, text, text, bigint)'),
      ('public.issue_organisation_invitation(uuid, text, text, bytea, timestamp with time zone, uuid, text, uuid)'),
      ('public.link_criterion_question(uuid, uuid, boolean, jsonb)'),
      ('public.link_maturity_evidence(uuid, uuid, uuid, uuid)'),
      ('public.move_organisation_unit(uuid, uuid, uuid)'),
      ('public.prepare_organisation_invitation_signup_binding(bytea)'),
      ('public.preview_organisation_invitation(bytea)'),
      ('public.provision_organisation(uuid, text, text, text, text, text)'),
      ('public.provision_workforce_identity(uuid, uuid, uuid, text, text, text)'),
      ('public.publish_maturity_model_version(uuid)'),
      ('public.publish_official_maturity_result(uuid)'),
      ('public.publish_role_version(uuid, uuid)'),
      ('public.publish_template_version(uuid)'),
      ('public.record_authentication_security_event(text, text, uuid)'),
      ('public.release_authentication_rate_limit(text, text, bytea, integer, integer)'),
      ('public.resolve_workforce_login(text, text)'),
      ('public.restore_organisation(uuid, text)'),
      ('public.revoke_access_grant(uuid, uuid, text)'),
      ('public.revoke_identity_sessions(uuid, text)'),
      ('public.revoke_organisation_invitation(uuid, uuid, text)'),
      ('public.set_membership_status(uuid, uuid, text, text)'),
      ('public.set_organisation_unit_status(uuid, uuid, text, text)'),
      ('public.submit_maturity_assessment(uuid)'),
      ('public.suspend_or_close_organisation(uuid, text, text)'),
      ('public.switch_organisation(uuid)'),
      ('public.upsert_maturity_assessment_answer(uuid, uuid, boolean, text, numeric, date, jsonb)'),
      ('public.upsert_template_answer(uuid, uuid, boolean, text, numeric, date, jsonb)'),
      ('public.validate_organisation_invitation_inbox_proof_staging(bytea, bytea)')
  $v$,
  'public functions anon can EXECUTE (direct or via PUBLIC) match the allowlist exactly'
);

-- Cross-check the ACL-based anon set against has_function_privilege.
select set_eq(
  $q$
    select pg_catalog.format(
      '%s.%s(%s)', n.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes)
    )
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.oid <> coalesce(pg_catalog.to_regprocedure('public.rls_auto_enable()'), 0)
      and not exists (
        select 1
        from pg_catalog.pg_depend d
        where d.classid = 'pg_catalog.pg_proc'::regclass
          and d.objid = p.oid
          and d.deptype = 'e'
      )
      and pg_catalog.has_function_privilege('anon', p.oid, 'execute')
  $q$,
  $v$
    values
      ('public.accept_organisation_invitation(bytea)'),
      ('public.add_maturity_level(uuid, integer, text, text, text, text)'),
      ('public.add_role_permission(uuid, uuid, text)'),
      ('public.add_template_question(uuid, uuid, text, text, integer, boolean, boolean, text, jsonb)'),
      ('public.add_template_section(uuid, text, integer)'),
      ('public.approve_maturity_assessment(uuid)'),
      ('public.authentication_rate_limit_allows(text, text, bytea, integer, integer)'),
      ('public.begin_assessor_review(uuid)'),
      ('public.calculate_maturity_assessment_scores(uuid)'),
      ('public.can_read_maturity_assessment(uuid, uuid)'),
      ('public.cancel_maturity_assessment(uuid, text)'),
      ('public.complete_self_assessment(uuid)'),
      ('public.complete_template_submission(uuid)'),
      ('public.confirm_attachment_upload(uuid)'),
      ('public.consume_authentication_rate_limit(text, text, bytea, integer, integer, integer)'),
      ('public.create_action(text, text, text, uuid, uuid, timestamp with time zone, text)'),
      ('public.create_comment(uuid, text)'),
      ('public.create_maturity_action(text, uuid, uuid, uuid, uuid, text, text, timestamp with time zone)'),
      ('public.create_maturity_model_draft(text, text)'),
      ('public.create_maturity_model_successor_version(uuid)'),
      ('public.create_organisation_unit(uuid, uuid, text, text, text)'),
      ('public.create_protected_role_draft(uuid, text, text, text)'),
      ('public.create_role_draft(uuid, text, text, text)'),
      ('public.create_template_draft(text, text)'),
      ('public.create_template_submission(uuid)'),
      ('public.create_template_successor_version(uuid)'),
      ('public.current_identity_state()'),
      ('public.current_workforce_login_identifier()'),
      ('public.disable_workforce_identity(uuid, text)'),
      ('public.edit_comment(uuid, text)'),
      ('public.expire_organisation_security_state(uuid)'),
      ('public.finalise_identity_enrolment(uuid)'),
      ('public.grant_role_version(uuid, uuid, uuid, text, uuid)'),
      ('public.initiate_attachment_upload(uuid, text, text, bigint)'),
      ('public.issue_organisation_invitation(uuid, text, text, bytea, timestamp with time zone, uuid, text, uuid)'),
      ('public.link_criterion_question(uuid, uuid, boolean, jsonb)'),
      ('public.link_maturity_evidence(uuid, uuid, uuid, uuid)'),
      ('public.move_organisation_unit(uuid, uuid, uuid)'),
      ('public.prepare_organisation_invitation_signup_binding(bytea)'),
      ('public.preview_organisation_invitation(bytea)'),
      ('public.provision_organisation(uuid, text, text, text, text, text)'),
      ('public.provision_workforce_identity(uuid, uuid, uuid, text, text, text)'),
      ('public.publish_maturity_model_version(uuid)'),
      ('public.publish_official_maturity_result(uuid)'),
      ('public.publish_role_version(uuid, uuid)'),
      ('public.publish_template_version(uuid)'),
      ('public.record_authentication_security_event(text, text, uuid)'),
      ('public.release_authentication_rate_limit(text, text, bytea, integer, integer)'),
      ('public.resolve_workforce_login(text, text)'),
      ('public.restore_organisation(uuid, text)'),
      ('public.revoke_access_grant(uuid, uuid, text)'),
      ('public.revoke_identity_sessions(uuid, text)'),
      ('public.revoke_organisation_invitation(uuid, uuid, text)'),
      ('public.set_membership_status(uuid, uuid, text, text)'),
      ('public.set_organisation_unit_status(uuid, uuid, text, text)'),
      ('public.submit_maturity_assessment(uuid)'),
      ('public.suspend_or_close_organisation(uuid, text, text)'),
      ('public.switch_organisation(uuid)'),
      ('public.upsert_maturity_assessment_answer(uuid, uuid, boolean, text, numeric, date, jsonb)'),
      ('public.upsert_template_answer(uuid, uuid, boolean, text, numeric, date, jsonb)'),
      ('public.validate_organisation_invitation_inbox_proof_staging(bytea, bytea)')
  $v$,
  'has_function_privilege(anon) agrees with the anon EXECUTE allowlist'
);

select * from finish();

rollback;
