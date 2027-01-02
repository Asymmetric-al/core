-- AL-2671 (foundation review FR-226): a worker's legal name keeps the joining
-- characters (U+200C and U+200D) that it was typed with.
--
-- 20270357366597 kept them in every other name of a person, with
-- private.crm_name_text. A legal name still lost them when it was saved, so the
-- comparison of 20270357366915 could not know where the name may be split, and a
-- web address with a hyphen there was not found. The two commands that save a
-- legal name, the check of an import and the explanation of a refused row now
-- use the same rule. At the start and the end of a name, and beside a space, a
-- digit or a punctuation mark, the characters are still removed.
--
-- Aliases, places and reasons are cleaned as before. No stored name is changed:
-- the characters of a name saved earlier are gone, and staff who type it again
-- put them back, which compares the live pages again.
--
-- An import that was checked before the release keeps the spelling it was
-- checked with. One checked after it can be refused for length (200 characters)
-- with the characters counted.
--
-- Locks: catalog locks on the four functions, bounded by lock_timeout = '5s'.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- check ("Unexpected definition of ...") and changes nothing. The check is true
-- only once this file has committed. Then follow docs/ops/release-job.md, "If
-- the migration committed but its ledger row is missing".
-- Check begins
--   SELECT EXISTS (
--            SELECT 1
--              FROM pg_catalog.pg_proc AS p
--             WHERE p.oid = pg_catalog.to_regprocedure('private.write_worker_identity(uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,uuid,bigint)')
--               AND pg_catalog.strpos(p.prosrc, 'private.crm_name_text(p_legal_name)') > 0
--          ) AS committed;
-- Check ends
--
-- Down: rollback_20270357366916_al2671_legal_name_joiners.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  v_function RECORD;
  v_def TEXT;
BEGIN
  FOR v_function IN
    SELECT * FROM (VALUES
      (
        'private.write_worker_identity(uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,uuid,bigint)',
        ARRAY[1],
        ARRAY[$b$  v_legal := private.normalize_safety_text(p_legal_name);$b$],
        ARRAY[$a$  v_legal := private.crm_name_text(p_legal_name);$a$]
      ),
      (
        'private.import_create_person_or_fund(uuid,uuid,bigint)',
        ARRAY[1],
        ARRAY[$b$    v_legal_name := private.normalize_safety_text(v_payload ->> 'legal_name');$b$],
        ARRAY[$a$    v_legal_name := private.crm_name_text(v_payload ->> 'legal_name');$a$]
      ),
      (
        'tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)',
        ARRAY[1],
        ARRAY[$b$      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);$b$],
        ARRAY[$a$      ELSE
        normalized_name := private.crm_name_text(p_input->>name_key);$a$]
      ),
      (
        'tenant_guard.describe_import_rejection(uuid,uuid,bigint,text,text,jsonb,jsonb)',
        ARRAY[1],
        ARRAY[$b$private.normalize_safety_text(p_row->>'legal_name')$b$],
        ARRAY[$a$private.crm_name_text(p_row->>'legal_name')$a$]
      )
    ) AS f (signature, times, before, after)
  LOOP
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(v_function.signature));
    FOR i IN 1..pg_catalog.cardinality(v_function.before) LOOP
      IF v_def IS NULL
         OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, v_function.before[i])) <> v_function.times[i] + 1 THEN
        RAISE EXCEPTION 'Unexpected definition of %', v_function.signature;
      END IF;
      v_def := pg_catalog.replace(v_def, v_function.before[i], v_function.after[i]);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END
$patch$;


COMMIT;
