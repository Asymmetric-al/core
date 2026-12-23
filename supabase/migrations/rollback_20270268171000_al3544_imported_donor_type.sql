-- Rollback of 20270268171000_al3544_imported_donor_type.sql: each patched place
-- in tenant_guard.validate_import_row, private.import_create_person_or_fund and
-- public.crm_relationships_page returns to the text before it, as its owner and
-- with the same marks and grants. Any other change to those functions is kept.
--
-- Roll the application back first: a release that sends type on a donor row gets
-- invalid_row from the restored validator. No stored row changes. A donor whose
-- type is not known keeps NULL, and CRM relationships lists it as a person
-- again, or as a church when its name contains church or ministry.
--
-- The restored writer leaves type out, so a donor row that was checked before
-- this file runs and written after it would be stored as an individual. While an
-- open import can still write a donor, this file stops with
--   ERROR:  55000: AL-3544 rollback refused: N open import(s) ...
-- and nothing has changed. This read-only query lists those imports:
--
--   SELECT b.tenant_id, b.id, b.state, b.phase, b.problem
--     FROM private.import_batches AS b
--    WHERE b.state IN ('validating', 'ready', 'committing', 'paused')
--      AND b.phase IS DISTINCT FROM 'reverse'
--      AND b.rejected = 0
--      AND EXISTS (
--        SELECT 1 FROM private.import_rows AS r
--         WHERE r.tenant_id = b.tenant_id AND r.batch_id = b.id AND r.kind = 'donor'
--           AND (b.phase IS DISTINCT FROM 'apply' OR r.row_no > b.cursor)
--      );
--
-- Keep the import worker running until validating and committing imports end. On
-- the Imports page, staff resume a paused import, or stop it if it was paused
-- while it was written. A ready import ends when staff import it, and they can
-- reverse it afterwards. Only while the purge's deletes are on does the purge
-- discard a ready or paused check, 14 days after its last change.
--
-- Lock: EXCLUSIVE on private.import_batches, taken first and held to COMMIT. A
-- running import step finishes before the check, and a later one waits and then
-- uses the restored functions. Reads go on. A step that runs for more than five
-- seconds stops this file with a lock timeout and nothing has changed: run it
-- again.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

LOCK TABLE private.import_batches IN EXCLUSIVE MODE;

DO $refuse$
DECLARE
  v_open BIGINT;
BEGIN
  SELECT pg_catalog.count(*)
    INTO v_open
    FROM private.import_batches AS b
   WHERE b.state IN ('validating', 'ready', 'committing', 'paused')
     AND b.phase IS DISTINCT FROM 'reverse'
     AND b.rejected = 0
     AND EXISTS (
       SELECT 1
         FROM private.import_rows AS r
        WHERE r.tenant_id = b.tenant_id
          AND r.batch_id = b.id
          AND r.kind = 'donor'
          AND (b.phase IS DISTINCT FROM 'apply' OR r.row_no > b.cursor)
     );
  IF v_open > 0 THEN
    RAISE EXCEPTION 'AL-3544 rollback refused: % open import(s) hold donors that are not written yet and would lose their type. Let each import finish, or stop one that is paused while it is written, then run this file again; or use a forward fix instead.', v_open
      USING ERRCODE = '55000';
  END IF;
END
$refuse$;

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
