-- Rollback of 20270268120000_al3544_imported_donor_type.sql: each patched place
-- in tenant_guard.validate_import_row, private.import_create_person_or_fund and
-- public.crm_relationships_page returns to the text before it, as its owner and
-- with the same marks and grants. Any other change to those functions is kept.
--
-- Roll the application back first: a release that sends type on a donor row gets
-- invalid_row from the restored validator. No stored row changes. A donor whose
-- type is not known keeps NULL, and CRM relationships lists it as a person
-- again, or as a church when its name contains church or ministry.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  v_target REGPROCEDURE;
  v_definition TEXT;
  v_patch TEXT[];
  v_patches CONSTANT TEXT[] := ARRAY[
    ARRAY['tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)',
      $before$WHEN 'donor' THEN ARRAY['name','email','type']$before$,
      $after$WHEN 'donor' THEN ARRAY['name','email']$after$],
    ARRAY['tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)',
      $before$    IF k = 'donor' AND coalesce(p_input->'type', 'null')
       NOT IN ('null','"individual"','"church"','"foundation"','"organization"') THEN
      problem := 'invalid_donor_type';
      EXIT validate;
    END IF;
    IF k IN ('worker','fund') THEN
      -- An exact repeat$before$,
      $after$    IF k IN ('worker','fund') THEN
      -- An exact repeat$after$],
    ARRAY['private.import_create_person_or_fund(uuid,uuid,bigint)',
      $before$    IF v_name IS NULL OR pg_catalog.char_length(v_name) > 200
       OR v_payload ->> 'type' NOT IN ('individual', 'church', 'foundation', 'organization') THEN$before$,
      $after$    IF v_name IS NULL OR pg_catalog.char_length(v_name) > 200 THEN$after$],
    ARRAY['private.import_create_person_or_fund(uuid,uuid,bigint)',
      $before$ministry_assignment_id, name, email, type, status,$before$,
      $after$ministry_assignment_id, name, email, status,$after$],
    ARRAY['private.import_create_person_or_fund(uuid,uuid,bigint)',
      $before$v_party, NULL, v_name, v_email, v_payload ->> 'type', 'active',$before$,
      $after$v_party, NULL, v_name, v_email, 'active',$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$WHEN r.type_key = '' THEN 'unknown'
             WHEN r.type_key = 'foundation' THEN 'organization'
             WHEN r.type_key = 'church' OR r.display_name ~* '(church|ministry)' THEN 'church'$before$,
      $after$WHEN r.type_key = 'church' OR r.display_name ~* '(church|ministry)' THEN 'church'$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$WHEN 'organization' THEN 'organizations' WHEN 'unknown' THEN 'unknown' ELSE 'people' END AS domain$before$,
      $after$WHEN 'organization' THEN 'organizations' ELSE 'people' END AS domain$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$        'unknown', pg_catalog.count(*) FILTER (WHERE r.domain = 'unknown'),
        'people', pg_catalog.count(*) FILTER (WHERE r.domain = 'people'),$before$,
      $after$        'people', pg_catalog.count(*) FILTER (WHERE r.domain = 'people'),$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$'domain', CASE o.domain WHEN 'unknown' THEN 'people' ELSE o.domain END,
                  'typeKnown', o.domain <> 'unknown',$before$,
      $after$'domain', o.domain,$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$'recordKind', CASE o.record_kind WHEN 'unknown' THEN 'person' ELSE o.record_kind END,$before$,
      $after$'recordKind', o.record_kind,$after$]
  ];
BEGIN
  FOREACH v_patch SLICE 1 IN ARRAY v_patches LOOP
    v_target := v_patch[1]::REGPROCEDURE;
    v_definition := pg_catalog.pg_get_functiondef(v_target);

    CONTINUE WHEN pg_catalog.strpos(v_definition, v_patch[2]) = 0
      AND pg_catalog.strpos(v_definition, v_patch[3]) > 0;

    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_patch[2])) <> 2 THEN
      RAISE EXCEPTION 'AL-3544 rollback: expected exactly one place to restore in %: %', v_target, v_patch[2];
    END IF;

    EXECUTE pg_catalog.replace(v_definition, v_patch[2], v_patch[3]);
  END LOOP;
END
$patch$;

COMMIT;
