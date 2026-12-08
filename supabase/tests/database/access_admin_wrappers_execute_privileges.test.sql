begin;

select plan(5);

-- SENTINEL #438 follow-up (20261208040000): the public access-administration
-- wrappers are executable by authenticated only, not by PUBLIC or anon.

create temporary table wrapper_signatures (signature text primary key) on commit drop;
insert into wrapper_signatures (signature)
values
      ('public.add_role_permission(uuid, uuid, text)'),
      ('public.create_organisation_unit(uuid, uuid, text, text, text)'),
      ('public.create_role_draft(uuid, text, text, text)'),
      ('public.grant_role_version(uuid, uuid, uuid, text, uuid)'),
      ('public.issue_organisation_invitation(uuid, text, text, bytea, timestamp with time zone, uuid, text, uuid)'),
      ('public.move_organisation_unit(uuid, uuid, uuid)'),
      ('public.publish_role_version(uuid, uuid)'),
      ('public.revoke_access_grant(uuid, uuid, text)'),
      ('public.set_membership_status(uuid, uuid, text, text)'),
      ('public.set_organisation_unit_status(uuid, uuid, text, text)'),
      ('public.suspend_or_close_organisation(uuid, text, text)');

select is(
  (select count(*)::integer from wrapper_signatures w
   where pg_catalog.to_regprocedure(w.signature) is not null),
  11,
  'all eleven access-administration wrappers exist'
);

select is_empty(
  $q$
    select w.signature
    from wrapper_signatures w
    join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(w.signature)
    cross join lateral pg_catalog.aclexplode(
      coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))
    ) acl
    where acl.privilege_type = 'EXECUTE'
      and acl.grantee in (0, 'anon'::regrole::oid)
  $q$,
  'no wrapper grants EXECUTE to PUBLIC or anon'
);

select is_empty(
  $q$
    select signature from wrapper_signatures
    where pg_catalog.has_function_privilege(
      'anon', pg_catalog.to_regprocedure(signature), 'execute'
    )
  $q$,
  'anon cannot execute any wrapper'
);

select is_empty(
  $q$
    select signature from wrapper_signatures
    where not pg_catalog.has_function_privilege(
      'authenticated', pg_catalog.to_regprocedure(signature), 'execute'
    )
  $q$,
  'authenticated can still execute every wrapper'
);

-- Definer import path: private.process_people_invitation_import_row (owner
-- lean_hub_private_owner) calls public.create_organisation_unit for unit rows.
select ok(
  pg_catalog.has_function_privilege('lean_hub_private_owner',
    'public.create_organisation_unit(uuid,uuid,text,text,text)'::regprocedure, 'execute'),
  'lean_hub_private_owner can still execute create_organisation_unit (import definer path)'
);

select * from finish();

rollback;
