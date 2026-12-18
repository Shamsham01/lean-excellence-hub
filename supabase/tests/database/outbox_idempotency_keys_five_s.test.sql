begin;

select plan(8);

insert into auth.users (
  id, email, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous
)
values (
  '93000000-0000-0000-0000-000000000001',
  'outbox-keys-five-s@example.test',
  statement_timestamp(), statement_timestamp(), statement_timestamp(),
  '{"provider":"email","providers":["email"]}', '{}', false, false
);

create temporary table outbox_five_s_ids (
  key text primary key,
  id uuid not null
) on commit drop;

grant select, insert on outbox_five_s_ids to authenticated;

insert into outbox_five_s_ids (key, id)
values (
  'organisation',
  private.provision_organisation(
    '93000000-0000-0000-0000-000000000001',
    'outbox-keys-five-s-org',
    'Outbox Keys Five S Organisation'
  )
);

insert into auth.sessions (id, user_id, created_at, updated_at)
values (
  '93100000-0000-0000-0000-000000000001',
  '93000000-0000-0000-0000-000000000001',
  statement_timestamp(), statement_timestamp()
);

select set_config(
  'request.jwt.claims',
  '{"sub":"93000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"93100000-0000-0000-0000-000000000001","email":"outbox-keys-five-s@example.test"}',
  true
);
set local role authenticated;

select ok(
  public.switch_organisation((select id from outbox_five_s_ids where key = 'organisation')),
  'five_s owner selects organisation'
);

insert into outbox_five_s_ids (key, id)
select 'standard', public.create_five_s_standard_draft('Scoring Standard', 'Scoring test', 90);

insert into outbox_five_s_ids (key, id)
select 'version', version_row.id
from public.five_s_standard_versions version_row
where version_row.standard_id = (select id from outbox_five_s_ids where key = 'standard')
  and version_row.version_number = 1;

insert into outbox_five_s_ids (key, id)
select 'section', public.add_five_s_section(
  (select id from outbox_five_s_ids where key = 'version'),
  'Sort',
  1
);

select lives_ok(
  format(
    'select public.add_five_s_question(%L::uuid, %L::uuid, ''yes_no'', ''Meets standard?'', 1, true, false, null, null, true, ''{"type":"yes_no","yes_value":100,"no_value":0}''::jsonb, 1)',
    (select id from outbox_five_s_ids where key = 'version'),
    (select id from outbox_five_s_ids where key = 'section')
  ),
  'can add scored yes_no question'
);

select lives_ok(
  format(
    'select public.create_organisation_unit(%L::uuid, null, ''outbox-keys-five-s-unit'', ''Outbox Keys Five S Unit'', ''site'')',
    (select id from outbox_five_s_ids where key = 'organisation')
  ),
  'can create unit for five_s audit scope'
);

insert into outbox_five_s_ids (key, id)
select 'unit', organisation_unit.id
from public.organisation_units organisation_unit
where organisation_unit.organisation_id = (select id from outbox_five_s_ids where key = 'organisation')
  and organisation_unit.code = 'outbox-keys-five-s-unit';

select public.set_five_s_standard_applicable_units(
  (select id from outbox_five_s_ids where key = 'standard'),
  array[(select id from outbox_five_s_ids where key = 'unit')]
);

select lives_ok(
  format(
    'select public.publish_five_s_standard_version(%L::uuid)',
    (select id from outbox_five_s_ids where key = 'version')
  ),
  'can publish five_s standard'
);

insert into outbox_five_s_ids (key, id)
select 'audit', public.start_five_s_audit(
  (select id from outbox_five_s_ids where key = 'standard'),
  (select id from outbox_five_s_ids where key = 'unit')
);

select lives_ok(
  format(
    $$
      do $inner$
      declare
        question_row record;
      begin
        for question_row in
          select question.id
          from public.template_questions question
          join public.five_s_standard_versions version_row
            on version_row.template_version_id = question.template_version_id
          where version_row.id = %L::uuid
        loop
          perform public.upsert_five_s_audit_answer(
            %L::uuid,
            question_row.id,
            false,
            'yes',
            null
          );
        end loop;
      end
      $inner$;
    $$,
    (select id from outbox_five_s_ids where key = 'version'),
    (select id from outbox_five_s_ids where key = 'audit')
  ),
  'can answer all scored questions yes'
);

select lives_ok(
  format(
    'select public.complete_five_s_audit(%L::uuid)',
    (select id from outbox_five_s_ids where key = 'audit')
  ),
  'can complete five_s audit'
);

reset role;

select is(
  (
    select string_agg(counted.event_type || '=' || counted.event_count, ',' order by counted.event_type)
    from (
      select event_row.event_type, count(*) as event_count
      from private.domain_event_outbox event_row
      where event_row.organisation_id = (select id from outbox_five_s_ids where key = 'organisation')
        and event_row.resource_record_id = (select id from outbox_five_s_ids where key = 'audit')
        and event_row.event_type in ('FiveSAuditStarted', 'FiveSAuditCompleted')
      group by event_row.event_type
    ) counted
  ),
  'FiveSAuditCompleted=1,FiveSAuditStarted=1',
  'a completed 5S audit enqueues FiveSAuditCompleted after FiveSAuditStarted'
);

select is(
  (
    select event_row.idempotency_key
    from private.domain_event_outbox event_row
    where event_row.organisation_id = (select id from outbox_five_s_ids where key = 'organisation')
      and event_row.event_type = 'FiveSAuditCompleted'
      and event_row.resource_record_id = (select id from outbox_five_s_ids where key = 'audit')
  ),
  'FiveSAuditCompleted:' || (select id from outbox_five_s_ids where key = 'audit')::text,
  'FiveSAuditCompleted uses a typed idempotency key'
);

select * from finish();
rollback;
