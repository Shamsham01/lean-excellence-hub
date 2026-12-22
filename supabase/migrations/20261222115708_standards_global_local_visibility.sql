-- Existing standards remain Local. Keep catalogue RLS and historical records unchanged.
alter table public.five_s_standards add column if not exists visibility_scope text not null default 'site';
alter table public.gemba_definitions add column if not exists visibility_scope text not null default 'site';
alter table public.five_s_standards drop constraint if exists five_s_standards_visibility_scope_check;
alter table public.five_s_standards add constraint five_s_standards_visibility_scope_check check (visibility_scope in ('site', 'org'));
alter table public.gemba_definitions drop constraint if exists gemba_definitions_visibility_scope_check;
alter table public.gemba_definitions add constraint gemba_definitions_visibility_scope_check check (visibility_scope in ('site', 'org'));

create or replace function private.five_s_standard_applies_to_unit(
  target_organisation_id uuid, target_standard_id uuid, target_unit_id uuid
)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.five_s_standards catalogue
    join public.organisation_units unit_row
      on unit_row.organisation_id = catalogue.organisation_id
      and unit_row.id = target_unit_id and unit_row.status = 'active'
    where catalogue.organisation_id = target_organisation_id
      and catalogue.id = target_standard_id
      and (
        (catalogue.visibility_scope = 'org' and (
          not private.organisation_requires_site_boundary(target_organisation_id)
          or private.resolve_site_unit_id(target_organisation_id, target_unit_id) is not null
        ))
        or (catalogue.visibility_scope = 'site' and exists (
          select 1 from public.five_s_standard_applicable_units mapping
          where mapping.organisation_id = target_organisation_id
            and mapping.standard_id = target_standard_id
            and mapping.unit_id = target_unit_id
        ))
      )
  )
$$;
alter function private.five_s_standard_applies_to_unit(uuid, uuid, uuid) owner to lean_hub_private_owner;
revoke execute on function private.five_s_standard_applies_to_unit(uuid, uuid, uuid) from public, anon;

create or replace function private.membership_can_author_five_s_standard(
  target_organisation_id uuid,
  target_membership_id uuid,
  target_standard_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    private.membership_has_scoped_permission(
      target_membership_id,
      target_organisation_id,
      'five_s.standards.manage',
      null,
      null
    )
    or (
      exists (
        select 1 from public.five_s_standards catalogue
        where catalogue.organisation_id = target_organisation_id
          and catalogue.id = target_standard_id
          and catalogue.visibility_scope = 'site'
      )
      and exists (
        select 1
        from public.five_s_standard_applicable_units applicability_row
        where applicability_row.organisation_id = target_organisation_id
          and applicability_row.standard_id = target_standard_id
      )
      and not exists (
        select 1
        from public.five_s_standard_applicable_units applicability_row
        where applicability_row.organisation_id = target_organisation_id
          and applicability_row.standard_id = target_standard_id
          and not private.membership_can_configure_operational_unit(
            target_organisation_id,
            target_membership_id,
            'five_s.standards.manage',
            applicability_row.unit_id
          )
      )
    );
$$;
alter function private.membership_can_author_five_s_standard(uuid, uuid, uuid) owner to lean_hub_private_owner;
revoke execute on function private.membership_can_author_five_s_standard(uuid, uuid, uuid) from public, anon;

create or replace function private.set_five_s_standard_visibility_scope(
  target_standard_id uuid, target_visibility_scope text
)
returns boolean language plpgsql volatile security definer set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  prior_scope text;
begin
  if target_visibility_scope is null or target_visibility_scope not in ('site', 'org') then
    raise exception 'Visibility must be site or org' using errcode = '22023';
  end if;
  if org_id is null or actor_membership_id is null or not private.membership_has_scoped_permission(
    actor_membership_id, org_id, 'five_s.standards.manage', null, null
  ) then
    raise exception 'Organisation-wide management permission is required to change visibility' using errcode = '42501';
  end if;
  -- Serialize the scope change with schedule mutations, so an active
  -- schedule cannot be inserted between the applicability check and update.
  lock table public.schedule_definitions in share row exclusive mode;
  select catalogue.visibility_scope into prior_scope
  from public.five_s_standards catalogue
  where catalogue.id = target_standard_id and catalogue.organisation_id = org_id
  for update;
  if not found then
    raise exception 'Catalogue record was not found' using errcode = '23503';
  end if;
  if prior_scope = target_visibility_scope then return true; end if;
  if target_visibility_scope = 'site' and exists (
    select 1 from public.schedule_definitions schedule_row
    where schedule_row.organisation_id = org_id
      and schedule_row.activity_resource_id = target_standard_id
      and schedule_row.status = 'active'
      and not exists (
        select 1 from public.five_s_standard_applicable_units mapping
        where mapping.organisation_id = org_id and mapping.standard_id = target_standard_id
          and mapping.unit_id = schedule_row.unit_id
      )
  ) then
    raise exception 'Deactivate or move schedules on other sites before making this standard site-only.' using errcode = '22023';
  end if;
  update public.five_s_standards set visibility_scope = target_visibility_scope
  where id = target_standard_id and organisation_id = org_id;
  perform private.append_business_audit(org_id, 'five_s.standard.visibility_updated', target_standard_id, 'succeeded',
    jsonb_build_object('previous_scope', prior_scope, 'visibility_scope', target_visibility_scope));
  return true;
end;
$$;
alter function private.set_five_s_standard_visibility_scope(uuid, text) owner to lean_hub_private_owner;
revoke all on function private.set_five_s_standard_visibility_scope(uuid, text) from public, anon, authenticated, service_role;

create or replace function public.set_five_s_standard_visibility_scope(target_standard_id uuid, target_visibility_scope text)
returns boolean language sql volatile security definer set search_path = ''
as $$ select private.set_five_s_standard_visibility_scope(target_standard_id, target_visibility_scope) $$;
revoke all on function public.set_five_s_standard_visibility_scope(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.set_five_s_standard_visibility_scope(uuid, text) to authenticated;

drop function if exists public.create_five_s_standard_draft_from_definition(text, jsonb, uuid[]);
drop function if exists public.create_five_s_standard_draft(text, text, numeric, uuid[]);

drop function if exists private.create_five_s_standard_draft_from_definition(text, jsonb, uuid[]);
drop function if exists private.create_five_s_standard_draft(text, text, numeric, uuid[]);

create or replace function private.create_five_s_standard_draft(
  target_display_name text,
  target_description text default null,
  target_threshold_percent numeric default 90,
  target_unit_ids uuid[] default null,
  target_visibility_scope text default 'site'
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
  new_standard_id uuid;
  new_template_id uuid;
  new_template_version_id uuid;
  new_standard_version_id uuid;
begin
  if org_id is null
    or actor_membership_id is null
    or not private.membership_can_initiate_operational_configuration(org_id, actor_membership_id, 'five_s.standards.manage') then
    raise exception '5S standard creation is not authorised'
      using errcode = '42501';
  end if;

  if target_visibility_scope is null or target_visibility_scope not in ('site', 'org') then
    raise exception 'Visibility must be site or org' using errcode = '22023';
  end if;
  if target_visibility_scope = 'org' and not private.membership_has_scoped_permission(
    actor_membership_id, org_id, 'five_s.standards.manage', null, null
  ) then
    raise exception 'Organisation-wide management permission is required to create a Global standard' using errcode = '42501';
  end if;

  perform private.require_operational_draft_applicability_for_site_scoped_author(
    org_id,
    actor_membership_id,
    'five_s.standards.manage',
    target_unit_ids
  );

  new_standard_id := private.register_resource_record(
    org_id,
    'five_s_standard',
    gen_random_uuid(),
    actor_membership_id
  );

  new_template_id := private.register_resource_record(
    org_id,
    'template',
    gen_random_uuid(),
    actor_membership_id
  );

  insert into public.templates (
    id, organisation_id, experience_type, display_name, description, created_by_membership_id
  )
  values (
    new_template_id, org_id, 'five_s_audit', target_display_name, target_description, actor_membership_id
  );

  insert into public.five_s_standards (
    id, organisation_id, template_id, display_name, description, created_by_membership_id, visibility_scope
  )
  values (
    new_standard_id, org_id, new_template_id, target_display_name, target_description, actor_membership_id, target_visibility_scope
  );

  insert into public.template_versions (
    organisation_id, template_id, version_number, status, created_by_membership_id
  )
  values (org_id, new_template_id, 1, 'draft', actor_membership_id)
  returning id into new_template_version_id;

  insert into public.five_s_standard_versions (
    organisation_id, standard_id, template_version_id, version_number, status,
    target_threshold_percent, created_by_membership_id
  )
  values (
    org_id, new_standard_id, new_template_version_id, 1, 'draft',
    target_threshold_percent, actor_membership_id
  )
  returning id into new_standard_version_id;

  if target_unit_ids is not null then
    perform private.set_five_s_standard_applicable_units(
      new_standard_id,
      target_unit_ids
    );
  end if;

  perform private.append_business_audit(
    org_id, 'five_s.standard.created', new_standard_id, 'succeeded',
    jsonb_build_object('template_id', new_template_id)
  );

  return new_standard_id;
end;
$$;
alter function private.create_five_s_standard_draft(text, text, numeric, uuid[], text) owner to lean_hub_private_owner;
revoke all on function private.create_five_s_standard_draft(text, text, numeric, uuid[], text) from public, anon, authenticated, service_role;

create or replace function public.create_five_s_standard_draft(target_display_name text, target_description text default null, target_threshold_percent numeric default 90, target_unit_ids uuid[] default null, target_visibility_scope text default 'site')
returns uuid language sql volatile security definer set search_path = ''
as $$ select private.create_five_s_standard_draft(target_display_name, target_description, target_threshold_percent, target_unit_ids, target_visibility_scope) $$;
revoke all on function public.create_five_s_standard_draft(text, text, numeric, uuid[], text) from public, anon, authenticated, service_role;
grant execute on function public.create_five_s_standard_draft(text, text, numeric, uuid[], text) to authenticated;

create or replace function private.create_five_s_standard_draft_from_definition(
  target_declared_template_key text,
  target_definition jsonb,
  target_unit_ids uuid[],
  target_visibility_scope text default 'site'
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
  definition jsonb;
  declared_key text;
  definition_key text;
  display_name text;
  display_description text;
  threshold_text text;
  threshold_percent numeric;
  categories_json jsonb;
  questions_json jsonb;
  category_item jsonb;
  question_item jsonb;
  category_name text;
  question_prompt text;
  question_type text;
  help_text text;
  contributes boolean;
  scoring_metadata jsonb;
  has_scored_question boolean := false;
  requested_scale jsonb;
  category_count integer := 0;
  question_count integer := 0;
  questions_in_category integer;
  new_standard_id uuid;
  new_version_id uuid;
  new_section_id uuid;
  category_position integer;
  question_position integer;
begin
  if org_id is null
    or actor_membership_id is null
    or not private.membership_can_initiate_operational_configuration(org_id, actor_membership_id, 'five_s.standards.manage') then
    raise exception '5S standard creation is not authorised'
      using errcode = '42501';
  end if;

  if target_visibility_scope is null or target_visibility_scope not in ('site', 'org') then
    raise exception 'Visibility must be site or org' using errcode = '22023';
  end if;
  if target_visibility_scope = 'org' and not private.membership_has_scoped_permission(
    actor_membership_id, org_id, 'five_s.standards.manage', null, null
  ) then
    raise exception 'Organisation-wide management permission is required to create a Global standard' using errcode = '42501';
  end if;

  perform private.require_operational_draft_applicability_for_site_scoped_author(
    org_id,
    actor_membership_id,
    'five_s.standards.manage',
    target_unit_ids
  );

  declared_key := btrim(coalesce(target_declared_template_key, ''));
  if declared_key = ''
    or char_length(declared_key) > 80
    or declared_key !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' then
    raise exception 'declared template key is invalid'
      using errcode = '22023';
  end if;

  if target_definition is null
    or pg_catalog.jsonb_typeof(target_definition) is distinct from 'object' then
    raise exception '5S standard definition is required'
      using errcode = '22023';
  end if;

  definition := target_definition;
  definition_key := private.module_setup_require_text(definition -> 'key', 'key', 1, 80, true);
  if definition_key !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    or definition_key is distinct from declared_key then
    raise exception 'declared template key does not match the definition'
      using errcode = '22023';
  end if;

  display_name := private.module_setup_require_text(definition -> 'name', 'name', 1, 160, true);
  display_description := private.module_setup_require_text(
    definition -> 'description',
    'description',
    1,
    600,
    true
  );

  threshold_text := definition ->> 'thresholdPercent';
  if threshold_text is null
    or threshold_text !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' then
    raise exception '5S standard threshold must be a number from 0 to 100'
      using errcode = '22023';
  end if;
  threshold_percent := threshold_text::numeric;
  if threshold_percent < 0 or threshold_percent > 100 then
    raise exception '5S standard threshold must be a number from 0 to 100'
      using errcode = '22023';
  end if;

  if target_unit_ids is null or cardinality(target_unit_ids) < 1 then
    raise exception '5S standard requires at least one applicable organisational unit'
      using errcode = '22023';
  end if;
  if cardinality(target_unit_ids) > 50 then
    raise exception '5S standard applicability is too large'
      using errcode = '22023';
  end if;

  categories_json := private.module_setup_require_array(
    definition -> 'categories',
    'categories',
    1,
    8
  );

  if (
    select count(*)
    from (
      select lower(btrim(category_row.value ->> 'name')) as normalised_name
      from jsonb_array_elements(categories_json) as category_row(value)
    ) named_categories
  ) <> (
    select count(distinct named_categories.normalised_name)
    from (
      select lower(btrim(category_row.value ->> 'name')) as normalised_name
      from jsonb_array_elements(categories_json) as category_row(value)
    ) named_categories
  ) then
    raise exception '5S standard definition has duplicate category names'
      using errcode = '22023';
  end if;

  question_count := 0;
  for category_item in
    select value
    from jsonb_array_elements(categories_json)
  loop
    perform private.module_setup_require_object(category_item, 'category');
    perform private.module_setup_require_text(category_item -> 'name', 'category name', 1, 160, true);
    questions_json := private.module_setup_require_array(
      category_item -> 'questions',
      'questions',
      1,
      6
    );
    questions_in_category := 0;
    for question_item in
      select value
      from jsonb_array_elements(questions_json)
    loop
      perform private.module_setup_require_object(question_item, 'question');
      perform private.module_setup_require_text(question_item -> 'prompt', 'question prompt', 1, 500, true);
      question_type := private.module_setup_require_text(
        question_item -> 'questionType',
        'question type',
        1,
        32,
        true
      );
      if question_type not in ('yes_no', 'score') then
        raise exception '5S standard definition has an unsupported question type'
          using errcode = '22023';
      end if;
      if question_type = 'score' then
        has_scored_question := true;
      end if;
      perform private.module_setup_require_text(
        question_item -> 'helpText',
        'question guidance',
        1,
        400,
        false
      );
      questions_in_category := questions_in_category + 1;
    end loop;
    question_count := question_count + questions_in_category;
  end loop;

  if question_count > 30 then
    raise exception '5S standard definition has too many questions'
      using errcode = '22023';
  end if;

  requested_scale := definition -> 'scoringScale';
  if requested_scale is null
    or pg_catalog.jsonb_typeof(requested_scale) = 'null' then
    requested_scale := null;
  end if;
  if has_scored_question and requested_scale is null then
    raise exception '5S standard definition requires an explicit scoring scale'
      using errcode = '22023';
  end if;
  if requested_scale is not null
    and not private.five_s_scoring_scale_is_valid(requested_scale) then
    raise exception '5S scoring scale is not valid'
      using errcode = '22023';
  end if;

  new_standard_id := private.create_five_s_standard_draft(
    display_name,
    display_description,
    threshold_percent,
    target_unit_ids,
    target_visibility_scope
  );

  select standard_version.id
  into new_version_id
  from public.five_s_standard_versions standard_version
  where standard_version.organisation_id = org_id
    and standard_version.standard_id = new_standard_id
    and standard_version.status = 'draft';

  if new_version_id is null then
    raise exception '5S standard draft could not be prepared'
      using errcode = '55000';
  end if;

  if requested_scale is not null then
    update public.five_s_standard_versions version_row
    set scoring_scale = requested_scale
    where version_row.organisation_id = org_id
      and version_row.id = new_version_id
      and version_row.status = 'draft';
  end if;

  category_position := 0;
  for category_item in
    select value
    from jsonb_array_elements(categories_json)
  loop
    category_position := category_position + 1;
    category_name := private.module_setup_require_text(
      category_item -> 'name',
      'category name',
      1,
      160,
      true
    );
    new_section_id := private.add_five_s_section(
      new_version_id,
      category_name,
      category_position
    );
    category_count := category_count + 1;
    question_position := 0;
    for question_item in
      select value
      from jsonb_array_elements(category_item -> 'questions')
    loop
      question_position := question_position + 1;
      question_prompt := private.module_setup_require_text(
        question_item -> 'prompt',
        'question prompt',
        1,
        500,
        true
      );
      question_type := private.module_setup_require_text(
        question_item -> 'questionType',
        'question type',
        1,
        32,
        true
      );
      help_text := private.module_setup_require_text(
        question_item -> 'helpText',
        'question guidance',
        1,
        400,
        false
      );
      if question_type = 'yes_no' then
        contributes := true;
        scoring_metadata := jsonb_build_object(
          'type', 'yes_no',
          'yes_value', 100,
          'no_value', 0
        );
      elsif question_type = 'score' then
        contributes := true;
        scoring_metadata := jsonb_build_object('type', 'direct');
      else
        contributes := false;
        scoring_metadata := null;
      end if;

      perform private.add_five_s_question(
        new_version_id,
        new_section_id,
        question_type,
        question_prompt,
        question_position,
        true,
        false,
        help_text,
        null,
        contributes,
        scoring_metadata,
        1
      );
    end loop;
  end loop;

  perform private.append_business_audit(
    org_id,
    'five_s.standard.draft_created_from_definition',
    new_standard_id,
    'succeeded',
    jsonb_build_object(
      'declared_template_key', declared_key,
      'standard_version_id', new_version_id,
      'status', 'draft',
      'category_count', category_count,
      'question_count', question_count
    )
  );

  return new_standard_id;
end;
$$;
alter function private.create_five_s_standard_draft_from_definition(text, jsonb, uuid[], text) owner to lean_hub_private_owner;
revoke all on function private.create_five_s_standard_draft_from_definition(text, jsonb, uuid[], text) from public, anon, authenticated, service_role;

grant execute on function private.create_five_s_standard_draft_from_definition(text, jsonb, uuid[], text) to authenticated;

create or replace function public.create_five_s_standard_draft_from_definition(target_declared_template_key text, target_definition jsonb, target_unit_ids uuid[], target_visibility_scope text default 'site')
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.create_five_s_standard_draft_from_definition(target_declared_template_key, target_definition, target_unit_ids, target_visibility_scope) $$;
revoke all on function public.create_five_s_standard_draft_from_definition(text, jsonb, uuid[], text) from public, anon, authenticated, service_role;
grant execute on function public.create_five_s_standard_draft_from_definition(text, jsonb, uuid[], text) to authenticated;

create or replace function private.gemba_definition_applies_to_unit(
  target_organisation_id uuid, target_definition_id uuid, target_unit_id uuid
)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.gemba_definitions catalogue
    join public.organisation_units unit_row
      on unit_row.organisation_id = catalogue.organisation_id
      and unit_row.id = target_unit_id and unit_row.status = 'active'
    where catalogue.organisation_id = target_organisation_id
      and catalogue.id = target_definition_id
      and (
        (catalogue.visibility_scope = 'org' and (
          not private.organisation_requires_site_boundary(target_organisation_id)
          or private.resolve_site_unit_id(target_organisation_id, target_unit_id) is not null
        ))
        or (catalogue.visibility_scope = 'site' and exists (
          select 1 from public.gemba_definition_applicable_units mapping
          where mapping.organisation_id = target_organisation_id
            and mapping.definition_id = target_definition_id
            and mapping.unit_id = target_unit_id
        ))
      )
  )
$$;
alter function private.gemba_definition_applies_to_unit(uuid, uuid, uuid) owner to lean_hub_private_owner;
revoke execute on function private.gemba_definition_applies_to_unit(uuid, uuid, uuid) from public, anon;

create or replace function private.membership_can_author_gemba_definition(
  target_organisation_id uuid,
  target_membership_id uuid,
  target_definition_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    private.membership_has_scoped_permission(
      target_membership_id,
      target_organisation_id,
      'gemba.definitions.manage',
      null,
      null
    )
    or (
      exists (
        select 1 from public.gemba_definitions catalogue
        where catalogue.organisation_id = target_organisation_id
          and catalogue.id = target_definition_id
          and catalogue.visibility_scope = 'site'
      )
      and exists (
        select 1
        from public.gemba_definition_applicable_units applicability_row
        where applicability_row.organisation_id = target_organisation_id
          and applicability_row.definition_id = target_definition_id
      )
      and not exists (
        select 1
        from public.gemba_definition_applicable_units applicability_row
        where applicability_row.organisation_id = target_organisation_id
          and applicability_row.definition_id = target_definition_id
          and not private.membership_can_configure_operational_unit(
            target_organisation_id,
            target_membership_id,
            'gemba.definitions.manage',
            applicability_row.unit_id
          )
      )
    );
$$;
alter function private.membership_can_author_gemba_definition(uuid, uuid, uuid) owner to lean_hub_private_owner;
revoke execute on function private.membership_can_author_gemba_definition(uuid, uuid, uuid) from public, anon;

create or replace function private.set_gemba_definition_visibility_scope(
  target_definition_id uuid, target_visibility_scope text
)
returns boolean language plpgsql volatile security definer set search_path = ''
as $$
declare
  org_id uuid := private.current_organisation_id();
  actor_membership_id uuid := private.current_membership_id(org_id);
  prior_scope text;
begin
  if target_visibility_scope is null or target_visibility_scope not in ('site', 'org') then
    raise exception 'Visibility must be site or org' using errcode = '22023';
  end if;
  if org_id is null or actor_membership_id is null or not private.membership_has_scoped_permission(
    actor_membership_id, org_id, 'gemba.definitions.manage', null, null
  ) then
    raise exception 'Organisation-wide management permission is required to change visibility' using errcode = '42501';
  end if;
  -- Serialize the scope change with schedule mutations, so an active
  -- schedule cannot be inserted between the applicability check and update.
  lock table public.schedule_definitions in share row exclusive mode;
  select catalogue.visibility_scope into prior_scope
  from public.gemba_definitions catalogue
  where catalogue.id = target_definition_id and catalogue.organisation_id = org_id
  for update;
  if not found then
    raise exception 'Catalogue record was not found' using errcode = '23503';
  end if;
  if prior_scope = target_visibility_scope then return true; end if;
  if target_visibility_scope = 'site' and exists (
    select 1 from public.schedule_definitions schedule_row
    where schedule_row.organisation_id = org_id
      and schedule_row.activity_resource_id = target_definition_id
      and schedule_row.status = 'active'
      and not exists (
        select 1 from public.gemba_definition_applicable_units mapping
        where mapping.organisation_id = org_id and mapping.definition_id = target_definition_id
          and mapping.unit_id = schedule_row.unit_id
      )
  ) then
    raise exception 'Deactivate or move schedules on other sites before making this standard site-only.' using errcode = '22023';
  end if;
  update public.gemba_definitions set visibility_scope = target_visibility_scope
  where id = target_definition_id and organisation_id = org_id;
  perform private.append_business_audit(org_id, 'gemba.definition.visibility_updated', target_definition_id, 'succeeded',
    jsonb_build_object('previous_scope', prior_scope, 'visibility_scope', target_visibility_scope));
  return true;
end;
$$;
alter function private.set_gemba_definition_visibility_scope(uuid, text) owner to lean_hub_private_owner;
revoke all on function private.set_gemba_definition_visibility_scope(uuid, text) from public, anon, authenticated, service_role;

create or replace function public.set_gemba_definition_visibility_scope(target_definition_id uuid, target_visibility_scope text)
returns boolean language sql volatile security definer set search_path = ''
as $$ select private.set_gemba_definition_visibility_scope(target_definition_id, target_visibility_scope) $$;
revoke all on function public.set_gemba_definition_visibility_scope(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.set_gemba_definition_visibility_scope(uuid, text) to authenticated;

drop function if exists public.create_gemba_definition_draft_from_definition(text, jsonb, uuid[]);
drop function if exists public.create_gemba_definition_draft(text, text, integer, uuid[]);

drop function if exists private.create_gemba_definition_draft_from_definition(text, jsonb, uuid[]);
drop function if exists private.create_gemba_definition_draft(text, text, integer, uuid[]);

create or replace function private.create_gemba_definition_draft(
  target_display_name text,
  target_description text default null,
  target_expected_duration_minutes integer default null,
  target_unit_ids uuid[] default null,
  target_visibility_scope text default 'site'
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
  new_definition_id uuid;
  new_template_id uuid;
  new_template_version_id uuid;
begin
  if org_id is null
    or actor_membership_id is null
    or not private.membership_can_initiate_operational_configuration(org_id, actor_membership_id, 'gemba.definitions.manage') then
    raise exception 'gemba definition creation is not authorised'
      using errcode = '42501';
  end if;

  if target_visibility_scope is null or target_visibility_scope not in ('site', 'org') then
    raise exception 'Visibility must be site or org' using errcode = '22023';
  end if;
  if target_visibility_scope = 'org' and not private.membership_has_scoped_permission(
    actor_membership_id, org_id, 'gemba.definitions.manage', null, null
  ) then
    raise exception 'Organisation-wide management permission is required to create a Global standard' using errcode = '42501';
  end if;

  perform private.require_operational_draft_applicability_for_site_scoped_author(
    org_id,
    actor_membership_id,
    'gemba.definitions.manage',
    target_unit_ids
  );

  new_definition_id := private.register_resource_record(
    org_id, 'gemba_definition', gen_random_uuid(), actor_membership_id
  );

  new_template_id := private.register_resource_record(
    org_id, 'template', gen_random_uuid(), actor_membership_id
  );

  insert into public.templates (
    id, organisation_id, experience_type, display_name, description, created_by_membership_id
  )
  values (
    new_template_id, org_id, 'gemba_walk', target_display_name, target_description, actor_membership_id
  );

  insert into public.gemba_definitions (
    id, organisation_id, template_id, display_name, description, created_by_membership_id, visibility_scope
  )
  values (
    new_definition_id, org_id, new_template_id, target_display_name, target_description, actor_membership_id, target_visibility_scope
  );

  insert into public.template_versions (
    organisation_id, template_id, version_number, status, created_by_membership_id
  )
  values (org_id, new_template_id, 1, 'draft', actor_membership_id)
  returning id into new_template_version_id;

  insert into public.gemba_definition_versions (
    organisation_id, definition_id, template_version_id, version_number, status,
    expected_duration_minutes, created_by_membership_id
  )
  values (
    org_id, new_definition_id, new_template_version_id, 1, 'draft',
    target_expected_duration_minutes, actor_membership_id
  );

  if target_unit_ids is not null then
    perform private.set_gemba_definition_applicable_units(
      new_definition_id,
      target_unit_ids
    );
  end if;

  return new_definition_id;
end;
$$;
alter function private.create_gemba_definition_draft(text, text, integer, uuid[], text) owner to lean_hub_private_owner;
revoke all on function private.create_gemba_definition_draft(text, text, integer, uuid[], text) from public, anon, authenticated, service_role;

create or replace function public.create_gemba_definition_draft(target_display_name text, target_description text default null, target_expected_duration_minutes integer default null, target_unit_ids uuid[] default null, target_visibility_scope text default 'site')
returns uuid language sql volatile security definer set search_path = ''
as $$ select private.create_gemba_definition_draft(target_display_name, target_description, target_expected_duration_minutes, target_unit_ids, target_visibility_scope) $$;
revoke all on function public.create_gemba_definition_draft(text, text, integer, uuid[], text) from public, anon, authenticated, service_role;
grant execute on function public.create_gemba_definition_draft(text, text, integer, uuid[], text) to authenticated;

create or replace function private.create_gemba_definition_draft_from_definition(
  target_declared_template_key text,
  target_definition jsonb,
  target_unit_ids uuid[],
  target_visibility_scope text default 'site'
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
  definition jsonb;
  declared_key text;
  definition_key text;
  display_name text;
  display_description text;
  duration_text text;
  expected_duration integer;
  sections_json jsonb;
  prompts_json jsonb;
  section_item jsonb;
  prompt_item jsonb;
  section_name text;
  prompt_text text;
  help_text text;
  section_count integer := 0;
  prompt_count integer := 0;
  prompts_in_section integer;
  new_definition_id uuid;
  new_version_id uuid;
  new_section_id uuid;
  section_position integer;
  prompt_position integer;
begin
  if org_id is null
    or actor_membership_id is null
    or not private.membership_can_initiate_operational_configuration(org_id, actor_membership_id, 'gemba.definitions.manage') then
    raise exception 'gemba definition creation is not authorised'
      using errcode = '42501';
  end if;

  if target_visibility_scope is null or target_visibility_scope not in ('site', 'org') then
    raise exception 'Visibility must be site or org' using errcode = '22023';
  end if;
  if target_visibility_scope = 'org' and not private.membership_has_scoped_permission(
    actor_membership_id, org_id, 'gemba.definitions.manage', null, null
  ) then
    raise exception 'Organisation-wide management permission is required to create a Global standard' using errcode = '42501';
  end if;

  perform private.require_operational_draft_applicability_for_site_scoped_author(
    org_id,
    actor_membership_id,
    'gemba.definitions.manage',
    target_unit_ids
  );

  declared_key := btrim(coalesce(target_declared_template_key, ''));
  if declared_key = ''
    or char_length(declared_key) > 80
    or declared_key !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' then
    raise exception 'declared template key is invalid'
      using errcode = '22023';
  end if;

  if target_definition is null
    or pg_catalog.jsonb_typeof(target_definition) is distinct from 'object' then
    raise exception 'gemba definition is required'
      using errcode = '22023';
  end if;

  definition := target_definition;
  definition_key := private.module_setup_require_text(definition -> 'key', 'key', 1, 80, true);
  if definition_key !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    or definition_key is distinct from declared_key then
    raise exception 'declared template key does not match the definition'
      using errcode = '22023';
  end if;

  display_name := private.module_setup_require_text(definition -> 'name', 'name', 1, 160, true);
  display_description := private.module_setup_require_text(
    definition -> 'description',
    'description',
    1,
    600,
    true
  );

  if definition ? 'expectedDurationMinutes'
    and definition -> 'expectedDurationMinutes' is distinct from 'null'::jsonb then
    duration_text := definition ->> 'expectedDurationMinutes';
    if duration_text is null or duration_text !~ '^[0-9]{1,3}$' then
      raise exception 'gemba definition duration is invalid'
        using errcode = '22023';
    end if;
    expected_duration := duration_text::integer;
    if expected_duration < 10 or expected_duration > 240 then
      raise exception 'gemba definition duration is invalid'
        using errcode = '22023';
    end if;
  else
    expected_duration := null;
  end if;

  if target_unit_ids is null or cardinality(target_unit_ids) < 1 then
    raise exception 'gemba definition requires at least one applicable organisational unit'
      using errcode = '22023';
  end if;
  if cardinality(target_unit_ids) > 50 then
    raise exception 'gemba definition applicability is too large'
      using errcode = '22023';
  end if;

  sections_json := private.module_setup_require_array(
    definition -> 'sections',
    'sections',
    1,
    8
  );

  if (
    select count(*)
    from (
      select lower(btrim(section_row.value ->> 'name')) as normalised_name
      from jsonb_array_elements(sections_json) as section_row(value)
    ) named_sections
  ) <> (
    select count(distinct named_sections.normalised_name)
    from (
      select lower(btrim(section_row.value ->> 'name')) as normalised_name
      from jsonb_array_elements(sections_json) as section_row(value)
    ) named_sections
  ) then
    raise exception 'gemba definition has duplicate section names'
      using errcode = '22023';
  end if;

  prompt_count := 0;
  for section_item in
    select value
    from jsonb_array_elements(sections_json)
  loop
    perform private.module_setup_require_object(section_item, 'section');
    perform private.module_setup_require_text(section_item -> 'name', 'section name', 1, 160, true);
    prompts_json := private.module_setup_require_array(
      section_item -> 'prompts',
      'prompts',
      1,
      5
    );
    prompts_in_section := 0;
    for prompt_item in
      select value
      from jsonb_array_elements(prompts_json)
    loop
      perform private.module_setup_require_object(prompt_item, 'prompt');
      perform private.module_setup_require_text(prompt_item -> 'prompt', 'prompt', 1, 500, true);
      perform private.module_setup_require_text(
        prompt_item -> 'helpText',
        'prompt guidance',
        1,
        400,
        false
      );
      prompts_in_section := prompts_in_section + 1;
    end loop;
    prompt_count := prompt_count + prompts_in_section;
  end loop;

  if prompt_count > 24 then
    raise exception 'gemba definition has too many prompts'
      using errcode = '22023';
  end if;

  new_definition_id := private.create_gemba_definition_draft(
    display_name,
    display_description,
    expected_duration,
    target_unit_ids,
    target_visibility_scope
  );

  select definition_version.id
  into new_version_id
  from public.gemba_definition_versions definition_version
  where definition_version.organisation_id = org_id
    and definition_version.definition_id = new_definition_id
    and definition_version.status = 'draft';

  if new_version_id is null then
    raise exception 'gemba definition draft could not be prepared'
      using errcode = '55000';
  end if;

  section_position := 0;
  for section_item in
    select value
    from jsonb_array_elements(sections_json)
  loop
    section_position := section_position + 1;
    section_name := private.module_setup_require_text(
      section_item -> 'name',
      'section name',
      1,
      160,
      true
    );
    new_section_id := private.add_gemba_section(
      new_version_id,
      section_name,
      section_position
    );
    section_count := section_count + 1;
    prompt_position := 0;
    for prompt_item in
      select value
      from jsonb_array_elements(section_item -> 'prompts')
    loop
      prompt_position := prompt_position + 1;
      prompt_text := private.module_setup_require_text(
        prompt_item -> 'prompt',
        'prompt',
        1,
        500,
        true
      );
      help_text := private.module_setup_require_text(
        prompt_item -> 'helpText',
        'prompt guidance',
        1,
        400,
        false
      );
      perform private.add_gemba_question(
        new_version_id,
        new_section_id,
        'short_text',
        prompt_text,
        prompt_position,
        true,
        false,
        help_text,
        null
      );
    end loop;
  end loop;

  perform private.append_business_audit(
    org_id,
    'gemba.definition.draft_created_from_definition',
    new_definition_id,
    'succeeded',
    jsonb_build_object(
      'declared_template_key', declared_key,
      'definition_version_id', new_version_id,
      'status', 'draft',
      'section_count', section_count,
      'prompt_count', prompt_count
    )
  );

  return new_definition_id;
end;
$$;
alter function private.create_gemba_definition_draft_from_definition(text, jsonb, uuid[], text) owner to lean_hub_private_owner;
revoke all on function private.create_gemba_definition_draft_from_definition(text, jsonb, uuid[], text) from public, anon, authenticated, service_role;

grant execute on function private.create_gemba_definition_draft_from_definition(text, jsonb, uuid[], text) to authenticated;

create or replace function public.create_gemba_definition_draft_from_definition(target_declared_template_key text, target_definition jsonb, target_unit_ids uuid[], target_visibility_scope text default 'site')
returns uuid language sql volatile security invoker set search_path = ''
as $$ select private.create_gemba_definition_draft_from_definition(target_declared_template_key, target_definition, target_unit_ids, target_visibility_scope) $$;
revoke all on function public.create_gemba_definition_draft_from_definition(text, jsonb, uuid[], text) from public, anon, authenticated, service_role;
grant execute on function public.create_gemba_definition_draft_from_definition(text, jsonb, uuid[], text) to authenticated;

create or replace function private.set_five_s_standard_applicable_units(
  target_standard_id uuid,
  target_unit_ids uuid[]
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
  unique_unit_ids uuid[];
  candidate_unit_id uuid;
  candidate_unit_status text;
begin
  if org_id is null
    or actor_membership_id is null
    or not private.membership_can_initiate_operational_configuration(
      org_id,
      actor_membership_id,
      'five_s.standards.manage'
    ) then
    raise exception '5S standard applicability update is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_five_s_standard_visible_to_actor(target_standard_id);

  if not exists (
    select 1
    from public.five_s_standards standard_row
    where standard_row.organisation_id = org_id
      and standard_row.id = target_standard_id
  ) then
    raise exception '5S standard was not found'
      using errcode = '23503';
  end if;

  select array_agg(distinct candidate.unit_id)
  into unique_unit_ids
  from unnest(coalesce(target_unit_ids, array[]::uuid[])) as candidate(unit_id)
  where candidate.unit_id is not null;

  if unique_unit_ids is null or cardinality(unique_unit_ids) = 0 then
    raise exception
      '5S standard requires at least one applicable organisational unit'
      using errcode = '22023';
  end if;

  perform private.guard_operational_configuration_unit_ids(
    org_id,
    actor_membership_id,
    'five_s.standards.manage',
    unique_unit_ids
  );

  foreach candidate_unit_id in array unique_unit_ids
  loop
    select unit_row.status
    into candidate_unit_status
    from public.organisation_units unit_row
    where unit_row.organisation_id = org_id
      and unit_row.id = candidate_unit_id;

    if candidate_unit_status is null then
      raise exception
        '5S standard applicability includes an invalid organisational unit'
        using errcode = '23503';
    end if;

    if candidate_unit_status is distinct from 'active' then
      raise exception
        '5S standard applicability includes an inactive organisational unit'
        using errcode = '22023';
    end if;
  end loop;

  if not exists (
    select 1 from public.five_s_standards catalogue
    where catalogue.organisation_id = org_id
      and catalogue.id = target_standard_id
      and catalogue.visibility_scope = 'org'
  ) and exists (
    select 1
    from public.schedule_definitions schedule_row
    where schedule_row.organisation_id = org_id
      and schedule_row.activity_resource_id = target_standard_id
      and schedule_row.status = 'active'
      and not (schedule_row.unit_id = any (unique_unit_ids))
  ) then
    raise exception
      'Cannot remove 5S applicability from an organisational unit that still has an active schedule. Reassign or deactivate the schedule first.'
      using errcode = '22023';
  end if;

  delete from public.five_s_standard_applicable_units applicability_row
  where applicability_row.organisation_id = org_id
    and applicability_row.standard_id = target_standard_id;

  insert into public.five_s_standard_applicable_units (
    organisation_id,
    standard_id,
    unit_id
  )
  select
    org_id,
    target_standard_id,
    candidate.unit_id
  from unnest(unique_unit_ids) as candidate(unit_id);

  perform private.append_business_audit(
    org_id,
    'five_s.standard.applicability_updated',
    target_standard_id,
    'succeeded',
    jsonb_build_object('unit_ids', unique_unit_ids)
  );

  return true;
end;
$$;

create or replace function private.set_gemba_definition_applicable_units(
  target_definition_id uuid,
  target_unit_ids uuid[]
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
  unique_unit_ids uuid[];
  candidate_unit_id uuid;
  candidate_unit_status text;
begin
  if org_id is null
    or actor_membership_id is null
    or not private.membership_can_initiate_operational_configuration(
      org_id,
      actor_membership_id,
      'gemba.definitions.manage'
    ) then
    raise exception 'gemba definition applicability update is not authorised'
      using errcode = '42501';
  end if;

  perform private.assert_gemba_definition_visible_to_actor(target_definition_id);

  if not exists (
    select 1
    from public.gemba_definitions definition_row
    where definition_row.organisation_id = org_id
      and definition_row.id = target_definition_id
  ) then
    raise exception 'gemba definition was not found'
      using errcode = '23503';
  end if;

  select array_agg(distinct candidate.unit_id)
  into unique_unit_ids
  from unnest(coalesce(target_unit_ids, array[]::uuid[])) as candidate(unit_id)
  where candidate.unit_id is not null;

  if unique_unit_ids is null or cardinality(unique_unit_ids) = 0 then
    raise exception
      'gemba definition requires at least one applicable organisational unit'
      using errcode = '22023';
  end if;

  perform private.guard_operational_configuration_unit_ids(
    org_id,
    actor_membership_id,
    'gemba.definitions.manage',
    unique_unit_ids
  );

  foreach candidate_unit_id in array unique_unit_ids
  loop
    select unit_row.status
    into candidate_unit_status
    from public.organisation_units unit_row
    where unit_row.organisation_id = org_id
      and unit_row.id = candidate_unit_id;

    if candidate_unit_status is null then
      raise exception
        'gemba definition applicability includes an invalid organisational unit'
        using errcode = '23503';
    end if;

    if candidate_unit_status is distinct from 'active' then
      raise exception
        'gemba definition applicability includes an inactive organisational unit'
        using errcode = '22023';
    end if;
  end loop;

  if not exists (
    select 1 from public.gemba_definitions catalogue
    where catalogue.organisation_id = org_id
      and catalogue.id = target_definition_id
      and catalogue.visibility_scope = 'org'
  ) and exists (
    select 1
    from public.schedule_definitions schedule_row
    where schedule_row.organisation_id = org_id
      and schedule_row.activity_resource_id = target_definition_id
      and schedule_row.status = 'active'
      and not (schedule_row.unit_id = any (unique_unit_ids))
  ) then
    raise exception
      'Cannot remove Gemba applicability from an organisational unit that still has an active schedule. Reassign or deactivate the schedule first.'
      using errcode = '22023';
  end if;

  delete from public.gemba_definition_applicable_units applicability_row
  where applicability_row.organisation_id = org_id
    and applicability_row.definition_id = target_definition_id;

  insert into public.gemba_definition_applicable_units (
    organisation_id,
    definition_id,
    unit_id
  )
  select
    org_id,
    target_definition_id,
    candidate.unit_id
  from unnest(unique_unit_ids) as candidate(unit_id);

  perform private.append_business_audit(
    org_id,
    'gemba.definition.applicability_updated',
    target_definition_id,
    'succeeded',
    jsonb_build_object('unit_ids', unique_unit_ids)
  );

  return true;
end;
$$;
