-- Rollback for 20270357366597_al620_name_joiners.sql.
--
-- Restores the exact bodies of the seven patched functions in place. No rows
-- or grants were modified by the forward migration.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $rollback_guard$
DECLARE
  v_fn REGPROCEDURE;
  v_before TEXT[];
  v_after TEXT[];
  v_def TEXT;
  v_idx INTEGER;
BEGIN
  FOR v_fn, v_before, v_after IN
    VALUES
      (
        'tenant_guard.add_partner(uuid,uuid,text,text,text,text,text,uuid)'::REGPROCEDURE,
        ARRAY[
          $b$  v_key TEXT;
  v_name TEXT;
  v_stored_name TEXT;
  v_phone TEXT;$b$,
          $b$  v_name := private.normalize_safety_text(p_name);
  v_stored_name := private.crm_name_text(p_name);
  v_phone := private.normalize_safety_text(p_phone);
  v_location := private.normalize_safety_text(p_location);

  IF v_key IS NULL
     OR COALESCE(pg_catalog.char_length(v_name), 0) NOT BETWEEN 2 AND 200
     OR COALESCE(pg_catalog.char_length(v_stored_name), 0) NOT BETWEEN 2 AND 200$b$,
          $b$  v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_stored_name, NULL);$b$,
          $b$      v_stored_name,
      v_phone,
      CASE WHEN v_phone IS NOT NULL THEN 'phone' END,$b$
        ],
        ARRAY[
          $a$  v_key TEXT;
  v_name TEXT;
  v_phone TEXT;$a$,
          $a$  v_name := private.normalize_safety_text(p_name);
  v_phone := private.normalize_safety_text(p_phone);
  v_location := private.normalize_safety_text(p_location);

  IF v_key IS NULL
     OR COALESCE(pg_catalog.char_length(v_name), 0) NOT BETWEEN 2 AND 200$a$,
          $a$  v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_name, NULL);$a$,
          $a$      v_name,
      v_phone,
      CASE WHEN v_phone IS NOT NULL THEN 'phone' END,$a$
        ]
      ),
      (
        'tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)'::REGPROCEDURE,
        ARRAY[$b$  v_display := private.crm_name_text(p_display_name);$b$],
        ARRAY[$a$  v_display := private.normalize_safety_text(p_display_name);$a$]
      ),
      (
        'tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)'::REGPROCEDURE,
        ARRAY[$b$    v_display := private.crm_name_text(p_display_name);$b$],
        ARRAY[$a$    v_display := private.normalize_safety_text(p_display_name);$a$]
      )
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v_fn);
    FOR v_idx IN 1..pg_catalog.cardinality(v_before) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(v_def, v_before[v_idx])) <> 2 THEN
        RAISE EXCEPTION 'AL-620 name joiners rollback: % does not match expected fragment %', v_fn, v_idx;
      END IF;
      v_def := pg_catalog.replace(v_def, v_before[v_idx], v_after[v_idx]);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END;
$rollback_guard$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $rollback$
DECLARE
  v_fn REGPROCEDURE;
  v_before TEXT[];
  v_after TEXT[];
  v_def TEXT;
  v_idx INTEGER;
BEGIN
  FOR v_fn, v_before, v_after IN
    VALUES
      (
        'public.donor_party_for_insert(uuid,uuid,text,text)'::REGPROCEDURE,
        ARRAY[$b$  SELECT COALESCE(
           private.crm_name_text(p_name),
           private.crm_name_text(p.display_name),
           private.crm_name_text(p.full_name),
           private.normalize_safety_text(p_email),
           'Unnamed supporter'
         )$b$],
        ARRAY[$a$  SELECT COALESCE(
           private.normalize_safety_text(p_name),
           private.normalize_safety_text(p.display_name),
           private.normalize_safety_text(p.full_name),
           private.normalize_safety_text(p_email),
           'Unnamed supporter'
         )$a$]
      ),
      (
        'private.import_create_person_or_fund(uuid,uuid,bigint)'::REGPROCEDURE,
        ARRAY[$b$  ELSIF v_row.kind = 'donor' THEN
    v_name := private.crm_name_text(v_payload ->> 'name');$b$],
        ARRAY[$a$  ELSIF v_row.kind = 'donor' THEN
    v_name := private.normalize_safety_text(v_payload ->> 'name');$a$]
      ),
      (
        'tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)'::REGPROCEDURE,
        ARRAY[$b$      ELSIF k = 'donor' THEN
        normalized_name := private.crm_name_text(p_input->>name_key);
        IF normalized_name IS NULL OR char_length(normalized_name) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);
        IF normalized_name IS NULL OR char_length(normalized_name) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      END IF;$b$],
        ARRAY[$a$      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);
        IF normalized_name IS NULL OR char_length(normalized_name) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      END IF;$a$]
      ),
      (
        'authz.search_term(text)'::REGPROCEDURE,
        ARRAY[
          $b$  typed AS (
    SELECT pg_catalog.regexp_replace(
             pg_catalog.translate(
               normalize(pg_catalog.lower(p_term COLLATE pg_catalog.pg_c_utf8), NFC),
               E'\u200C\u200D',
               ''
             ),$b$,
          $b$             WHEN l.letter IS NOT NULL THEN '[' || l.forms || '][\u0300-\u036f\u200c\u200d]*'
             ELSE pg_catalog.regexp_replace(c.ch, '([][\\^$.|?*+(){}])', '\\\1')
           END, '[\u200c\u200d]*' ORDER BY c.n)$b$
        ],
        ARRAY[
          $a$  typed AS (
    SELECT pg_catalog.regexp_replace(
             normalize(pg_catalog.lower(p_term COLLATE pg_catalog.pg_c_utf8), NFC),$a$,
          $a$             WHEN l.letter IS NOT NULL THEN '[' || l.forms || '][\u0300-\u036f]*'
             ELSE pg_catalog.regexp_replace(c.ch, '([][\\^$.|?*+(){}])', '\\\1')
           END, '' ORDER BY c.n)$a$
        ]
      )
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v_fn);
    FOR v_idx IN 1..pg_catalog.cardinality(v_before) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(v_def, v_before[v_idx])) <> 2 THEN
        RAISE EXCEPTION 'AL-620 name joiners rollback: % does not match expected fragment %', v_fn, v_idx;
      END IF;
      v_def := pg_catalog.replace(v_def, v_before[v_idx], v_after[v_idx]);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END;
$rollback$;

NOTIFY pgrst, 'reload schema';

COMMIT;
