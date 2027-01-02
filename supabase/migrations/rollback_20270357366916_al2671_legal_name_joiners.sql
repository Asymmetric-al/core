-- Rollback for 20270357366916_al2671_legal_name_joiners.sql.
--
-- Restores the four functions byte for byte. Legal names saved with joining
-- characters keep them; the earlier checks read such a name without them.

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
        'tenant_guard.describe_import_rejection(uuid,uuid,bigint,text,text,jsonb,jsonb)',
        ARRAY[1],
        ARRAY[$b$private.crm_name_text(p_row->>'legal_name')$b$],
        ARRAY[$a$private.normalize_safety_text(p_row->>'legal_name')$a$]
      ),
      (
        'tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)',
        ARRAY[1],
        ARRAY[$b$      ELSE
        normalized_name := private.crm_name_text(p_input->>name_key);$b$],
        ARRAY[$a$      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);$a$]
      ),
      (
        'private.import_create_person_or_fund(uuid,uuid,bigint)',
        ARRAY[1],
        ARRAY[$b$    v_legal_name := private.crm_name_text(v_payload ->> 'legal_name');$b$],
        ARRAY[$a$    v_legal_name := private.normalize_safety_text(v_payload ->> 'legal_name');$a$]
      ),
      (
        'private.write_worker_identity(uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,uuid,bigint)',
        ARRAY[1],
        ARRAY[$b$  v_legal := private.crm_name_text(p_legal_name);$b$],
        ARRAY[$a$  v_legal := private.normalize_safety_text(p_legal_name);$a$]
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
