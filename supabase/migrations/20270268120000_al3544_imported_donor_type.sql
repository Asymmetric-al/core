-- AL-3544: an imported donor keeps its type, and a missing type stays not known.
--
-- public.donors.type already allows NULL and defaults to 'individual'. The
-- import never named the column, so every imported donor became an individual.
-- The default stays: the public gift path relies on it. The import now writes
-- the value it means, and NULL when the row carries none.
--
-- 1. tenant_guard.validate_import_row accepts the key type on a donor row, with
--    the four values the CRM uses (individual, church, foundation,
--    organization) or null. Any other value is refused as invalid_donor_type.
-- 2. private.import_create_person_or_fund writes the type to the donor it
--    creates and refuses a sealed row with any other value.
-- 3. public.crm_relationships_page no longer counts a donor whose type is not
--    known as a person. It is its own domain, unknown, in the domain filter and
--    in domainCounts, and each row says typeKnown. The row keeps recordKind
--    person and domain people, because the running release accepts only the
--    words it knows; it ignores the two new keys. A foundation is listed as an
--    organization instead of a person. Both come before the older rule that
--    lists a donor as a church when its name contains church or ministry. That
--    rule still holds for every other type, because a stored individual may be
--    the old default.
--
-- No stored row is read or changed. A donor imported before this file keeps the
-- type it has. A batch staged before it has no type and becomes not known.
--
-- Each function is patched in the text now in force, at places that must each
-- occur exactly once, so another change to the same function is kept. A place
-- that is already patched is skipped.
--
-- Locks: CREATE OR REPLACE FUNCTION takes catalog locks only.
--
-- Grants: no signature, owner, mark or grant changes.
--
-- Guard reach: unchanged.
--
-- Recovery: a second run changes nothing. This file has committed when this
-- read-only check is true.
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)'::regprocedure), 'invalid_donor_type') > 0
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'private.import_create_person_or_fund(uuid,uuid,bigint)'::regprocedure), 'v_payload ->> ''type''') > 0
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)'::regprocedure), '''typeKnown''') > 0
--     AS committed;
-- Check ends
--
-- Down: rollback_20270268120000_al3544_imported_donor_type.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  v_target REGPROCEDURE;
  v_definition TEXT;
  v_patch TEXT[];
  v_patches CONSTANT TEXT[] := ARRAY[
    ARRAY['tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)',
      $before$WHEN 'donor' THEN ARRAY['name','email']$before$,
      $after$WHEN 'donor' THEN ARRAY['name','email','type']$after$],
    ARRAY['tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)',
      $before$    IF k IN ('worker','fund') THEN
      -- An exact repeat$before$,
      $after$    IF k = 'donor' AND coalesce(p_input->'type', 'null')
       NOT IN ('null','"individual"','"church"','"foundation"','"organization"') THEN
      problem := 'invalid_donor_type';
      EXIT validate;
    END IF;
    IF k IN ('worker','fund') THEN
      -- An exact repeat$after$],
    ARRAY['private.import_create_person_or_fund(uuid,uuid,bigint)',
      $before$    IF v_name IS NULL OR pg_catalog.char_length(v_name) > 200 THEN$before$,
      $after$    IF v_name IS NULL OR pg_catalog.char_length(v_name) > 200
       OR v_payload ->> 'type' NOT IN ('individual', 'church', 'foundation', 'organization') THEN$after$],
    ARRAY['private.import_create_person_or_fund(uuid,uuid,bigint)',
      $before$ministry_assignment_id, name, email, status,$before$,
      $after$ministry_assignment_id, name, email, type, status,$after$],
    ARRAY['private.import_create_person_or_fund(uuid,uuid,bigint)',
      $before$v_party, NULL, v_name, v_email, 'active',$before$,
      $after$v_party, NULL, v_name, v_email, v_payload ->> 'type', 'active',$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$WHEN r.type_key = 'church' OR r.display_name ~* '(church|ministry)' THEN 'church'$before$,
      $after$WHEN r.type_key = '' THEN 'unknown'
             WHEN r.type_key = 'foundation' THEN 'organization'
             WHEN r.type_key = 'church' OR r.display_name ~* '(church|ministry)' THEN 'church'$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$WHEN 'organization' THEN 'organizations' ELSE 'people' END AS domain$before$,
      $after$WHEN 'organization' THEN 'organizations' WHEN 'unknown' THEN 'unknown' ELSE 'people' END AS domain$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$        'people', pg_catalog.count(*) FILTER (WHERE r.domain = 'people'),$before$,
      $after$        'unknown', pg_catalog.count(*) FILTER (WHERE r.domain = 'unknown'),
        'people', pg_catalog.count(*) FILTER (WHERE r.domain = 'people'),$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$'domain', o.domain,$before$,
      $after$'domain', CASE o.domain WHEN 'unknown' THEN 'people' ELSE o.domain END,
                  'typeKnown', o.domain <> 'unknown',$after$],
    ARRAY['public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)',
      $before$'recordKind', o.record_kind,$before$,
      $after$'recordKind', CASE o.record_kind WHEN 'unknown' THEN 'person' ELSE o.record_kind END,$after$]
  ];
BEGIN
  FOREACH v_patch SLICE 1 IN ARRAY v_patches LOOP
    v_target := v_patch[1]::REGPROCEDURE;
    v_definition := pg_catalog.pg_get_functiondef(v_target);

    CONTINUE WHEN pg_catalog.strpos(v_definition, v_patch[3]) > 0;

    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_patch[2])) <> 2 THEN
      RAISE EXCEPTION 'AL-3544: expected exactly one place to patch in %: %', v_target, v_patch[2];
    END IF;

    EXECUTE pg_catalog.replace(v_definition, v_patch[2], v_patch[3]);
  END LOOP;
END
$patch$;

COMMIT;
