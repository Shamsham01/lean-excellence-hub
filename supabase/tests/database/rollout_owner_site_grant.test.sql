-- Organisation owners can grant an organisation-allowed role at a site created
-- during rollout, including when their published owner role does not list that
-- permission and the new site is not their home site. A member with no
-- delegation authority, and a delegate limited to another site, stay refused.

begin;

select plan(7);

create temp table rollout_ids (
  organisation_id uuid,
  owner_membership_id uuid,
  outsider_membership_id uuid,
  delegate_membership_id uuid,
  home_site_id uuid,
  new_site_id uuid,
  contributor_version_id uuid,
  owner_user_id uuid,
  outsider_user_id uuid,
  delegate_user_id uuid,
  owner_session_id uuid,
  outsider_session_id uuid,
  delegate_session_id uuid
);

grant select, insert on rollout_ids to authenticated;

do $fixture$
declare
  owner_user uuid := gen_random_uuid();
  outsider_user uuid := gen_random_uuid();
  delegate_user uuid := gen_random_uuid();
  owner_session uuid := gen_random_uuid();
  outsider_session uuid := gen_random_uuid();
  delegate_session uuid := gen_random_uuid();
  org uuid;
  owner_member uuid;
  outsider_member uuid;
  delegate_member uuid;
  home_site uuid;
  new_site uuid;
  job_function uuid;
  delegate_role uuid;
  delegate_version uuid;
  owner_version uuid;
  contributor_version uuid;
  removed_permissions integer;
begin
  insert into auth.users (
    id,
    email,
    email_confirmed_at,
    created_at,
    updated_at,
    raw_app_meta_data,
    raw_user_meta_data,
    is_sso_user,
    is_anonymous
  )
  select
    id,
    email,
    now(),
    now(),
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    false,
    false
  from (
    values
      (owner_user, 'rollout-owner@example.test'),
      (outsider_user, 'rollout-outsider@example.test'),
      (delegate_user, 'rollout-delegate@example.test')
  ) as seeded(id, email);

  org := private.provision_organisation(
    owner_user,
    'rollout-owner-grant',
    'Rollout owner grant'
  );

  select id
  into strict owner_member
  from public.organisation_memberships
  where organisation_id = org
    and user_id = owner_user;

  insert into public.organisation_memberships (
    organisation_id,
    user_id,
    status,
    activated_at
  )
  values
    (org, outsider_user, 'active', now()),
    (org, delegate_user, 'active', now());

  select id
  into strict outsider_member
  from public.organisation_memberships
  where organisation_id = org
    and user_id = outsider_user;

  select id
  into strict delegate_member
  from public.organisation_memberships
  where organisation_id = org
    and user_id = delegate_user;

  update private.identity_controls
  set
    status = 'active',
    enrolment_status = 'complete',
    enrolment_completed_at = now()
  where user_id in (outsider_user, delegate_user);

  insert into auth.sessions (id, user_id, created_at, updated_at)
  values
    (owner_session, owner_user, now(), now()),
    (outsider_session, outsider_user, now(), now()),
    (delegate_session, delegate_user, now(), now());

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', owner_user,
      'role', 'authenticated',
      'session_id', owner_session,
      'email', 'rollout-owner@example.test'
    )::text,
    true
  );
  perform public.switch_organisation(org);

  perform public.create_organisation_unit(
    org,
    null,
    'bodmin',
    'Bodmin',
    'site'
  );
  perform public.create_organisation_unit(
    org,
    null,
    'deserts-deluxe',
    'Deserts Deluxe LTD',
    'site'
  );

  select id
  into strict home_site
  from public.organisation_units
  where organisation_id = org
    and code = 'bodmin';

  select id
  into strict new_site
  from public.organisation_units
  where organisation_id = org
    and code = 'deserts-deluxe';

  job_function := public.create_job_function('Operator', 'operator');

  perform public.assign_membership_job_function(
    owner_member,
    job_function,
    true,
    home_site
  );
  perform public.assign_membership_job_function(
    delegate_member,
    job_function,
    true,
    home_site
  );

  insert into public.roles (
    organisation_id,
    canonical_name,
    display_name,
    description,
    status,
    is_owner_role,
    is_protected
  )
  values (
    org,
    'home-site-delegate',
    'Home site delegate',
    'Delegation limited to the home site',
    'active',
    false,
    true
  )
  returning id into delegate_role;

  insert into public.role_versions (
    organisation_id,
    role_id,
    version_number,
    status,
    created_by_membership_id
  )
  values (org, delegate_role, 1, 'draft', owner_member)
  returning id into delegate_version;

  insert into public.role_permissions (
    organisation_id,
    role_version_id,
    permission_key
  )
  values
    (org, delegate_version, 'roles.delegate'),
    (org, delegate_version, 'suggestions.submit');

  update public.role_versions
  set
    status = 'published',
    published_at = now(),
    published_by_membership_id = owner_member
  where id = delegate_version;

  perform private.ensure_role_grant_scope_policies(
    org,
    delegate_role,
    array['unit_subtree']
  );

  perform public.grant_role_version(
    org,
    delegate_member,
    delegate_version,
    'unit_subtree',
    home_site
  );

  select role_version.id
  into strict contributor_version
  from public.roles role_row
  join public.role_versions role_version
    on role_version.organisation_id = role_row.organisation_id
   and role_version.role_id = role_row.id
  where role_row.organisation_id = org
    and role_row.canonical_name = 'suggestions-contributor'
    and role_version.status = 'published';

  select access_grant.role_version_id
  into strict owner_version
  from public.access_grants access_grant
  join public.role_versions role_version
    on role_version.organisation_id = access_grant.organisation_id
   and role_version.id = access_grant.role_version_id
  join public.roles role_row
    on role_row.organisation_id = role_version.organisation_id
   and role_row.id = role_version.role_id
  where access_grant.organisation_id = org
    and access_grant.grantee_membership_id = owner_member
    and access_grant.status = 'active'
    and role_row.is_owner_role;

  -- Published role permissions are immutable. Replica role skips that guard so
  -- the fixture can model an owner role provisioned before suggestions.submit
  -- was attached.
  execute 'set local session_replication_role = replica';
  delete from public.role_permissions
  where organisation_id = org
    and role_version_id = owner_version
    and permission_key = 'suggestions.submit';
  get diagnostics removed_permissions = row_count;
  execute 'set local session_replication_role = origin';

  if removed_permissions <> 1 then
    raise exception 'expected to remove suggestions.submit from the owner role';
  end if;

  delete from public.organisation_unit_closure
  where organisation_id = org
    and descendant_unit_id = new_site;

  insert into rollout_ids values (
    org,
    owner_member,
    outsider_member,
    delegate_member,
    home_site,
    new_site,
    contributor_version,
    owner_user,
    outsider_user,
    delegate_user,
    owner_session,
    outsider_session,
    delegate_session
  );
end;
$fixture$;

select ok(
  not private.membership_can_access_unit_site(
    organisation_id,
    owner_membership_id,
    new_site_id
  ),
  'owner home site does not cover the newly created site'
)
from rollout_ids;

select is(
  (
    select count(*)
    from public.organisation_unit_closure closure
    join rollout_ids fixture
      on fixture.new_site_id = closure.descendant_unit_id
  ),
  0::bigint,
  'new site has no closure row when the owner grants access'
);

set local role authenticated;

select ok(
  public.grant_role_version(
    organisation_id,
    owner_membership_id,
    contributor_version_id,
    'unit_subtree',
    new_site_id
  ) is not null,
  'organisation owner can grant Suggestions Contributor at a new site'
)
from rollout_ids;

select ok(
  exists (
    select 1
    from jsonb_array_elements(
      public.get_delegatable_access_offers() -> 'offers'
    ) offer
    cross join rollout_ids fixture
    where offer ->> 'role_canonical_name' = 'suggestions-contributor'
      and exists (
        select 1
        from jsonb_array_elements(offer -> 'scope_options') scope_option
        where scope_option ->> 'scope_type' = 'unit_subtree'
          and scope_option ->> 'scope_unit_id' = fixture.new_site_id::text
      )
  ),
  'owner is offered Suggestions Contributor at the new site'
);

select set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', outsider_user_id,
    'role', 'authenticated',
    'session_id', outsider_session_id,
    'email', 'rollout-outsider@example.test'
  )::text,
  true
)
from rollout_ids;

select public.switch_organisation(organisation_id)
from rollout_ids;

select throws_ok(
  format(
    'select public.grant_role_version(%L, %L, %L, %L, %L)',
    organisation_id,
    outsider_membership_id,
    contributor_version_id,
    'unit_subtree',
    new_site_id
  ),
  '42501',
  'role delegation is not authorised',
  'an outsider cannot grant access at the new site'
)
from rollout_ids;

select set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', delegate_user_id,
    'role', 'authenticated',
    'session_id', delegate_session_id,
    'email', 'rollout-delegate@example.test'
  )::text,
  true
)
from rollout_ids;

select public.switch_organisation(organisation_id)
from rollout_ids;

select throws_ok(
  format(
    'select public.grant_role_version(%L, %L, %L, %L, %L)',
    organisation_id,
    delegate_membership_id,
    contributor_version_id,
    'unit_subtree',
    new_site_id
  ),
  '42501',
  'role delegation is not authorised',
  'a delegate limited to another site cannot grant access at the new site'
)
from rollout_ids;

select ok(
  public.grant_role_version(
    organisation_id,
    delegate_membership_id,
    contributor_version_id,
    'unit_subtree',
    home_site_id
  ) is not null,
  'the same delegate can still grant Suggestions Contributor at their own site'
)
from rollout_ids;

select * from finish();
rollback;
