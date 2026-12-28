-- AL-620 (comment of 26 December 2026): keep Unicode joiners U+200C (ZWNJ) and
-- U+200D (ZWJ) in stored person names where they join letters or marks, using
-- the existing private.crm_name_text(text) rule, and let the search find a name
-- whether or not its joiners are typed. The few names where that does not work
-- are described under "Search" below.
--
-- Writers patched in place to clean stored names with private.crm_name_text:
--   - public.donor_party_for_insert (p_name, profiles.display_name,
--     profiles.full_name; p_email stays private.normalize_safety_text). This
--     also covers tenant_guard.create_person, private.recurring_giver, and
--     tenant_guard.money_apply_payment_event.
--   - tenant_guard.add_partner (v_name stays private.normalize_safety_text in
--     the first check and in v_payload so repeated submissions match across
--     release and rollback; after the repeat check, v_stored_name is cleaned
--     with private.crm_name_text, checked to be 2 to 200 characters, and
--     written to donor_party_for_insert and donors.name; phone and location
--     stay private.normalize_safety_text).
--   - private.import_create_person_or_fund and
--     tenant_guard.validate_import_row (donor branch only; worker legal names
--     and aliases stay private.normalize_safety_text).
--   - tenant_guard.create_worker (10-argument overload, called by the
--     9-argument overload) and tenant_guard.invite_worker (new-worker branch):
--     v_display only; legal name, alias, and reason stay
--     private.normalize_safety_text.
--
-- Import rows checked before the release and applied after it: if a donor name
-- is longer than 200 characters only because of joiners, the batch pauses in
-- apply with invalid_staged_row. Staged rows are immutable and resuming apply
-- hits the same row again, so the batch must be stopped (reverse_import with
-- action 'stop'). Stopping also takes back the earlier rows of the batch: each
-- person it had created and nobody has used since is archived, together with
-- the link to the ID in the source system. Read the outcome of every row before
-- a new file is made. The new file may hold only the rows that had not been
-- applied, with the long name shortened. A file that repeats a row that was
-- taken back is rejected with binding_conflict, and no command restores an
-- archived person, so such a row needs a decision of its own.
--
-- Search patched in place for U+200C/U+200D:
--   - authz.search_term composes NFC first, then removes U+200C/U+200D, then
--     drops combining accents after Latin letters, and gives each pattern
--     element its own optional joiner class once (no double quantifier).
--     authz.search_matches stays unchanged.
--   - When NFC composes the characters around a removed joiner into one
--     character, a name can be found with the joiner and not without it (such
--     as Arabic U+0627 U+200D U+0654, Cyrillic U+0438 U+200C U+0306, or Hangul
--     U+1100 U+200C U+1161). Latin letters with an accent are found both ways,
--     because the search drops their accents.
--
-- Stored rows: existing parties.display_name values stay as they are; no rows
-- are read or changed in this migration. To check after release whether any
-- party lost a joiner that its donor record still keeps, run this read-only
-- query (if it returns 0, nothing is left to do):
--
--   SELECT pg_catalog.count(DISTINCT p.id) AS affected_parties
--     FROM public.parties AS p
--     JOIN public.donors AS d
--       ON d.tenant_id = p.tenant_id
--      AND d.party_id = p.id
--    WHERE d.name ~ E'[\u200C\u200D]'
--      AND private.crm_name_text(d.name) IS DISTINCT FROM p.display_name
--      AND private.normalize_safety_text(d.name) = p.display_name;
--
-- No new function, no grant change, no table change, no row written. Locks:
-- catalog only. lock_timeout = '5s' bounds waits.
--
-- Recovery. This file runs in one transaction. A second run stops when the
-- first expected fragment is already replaced and changes nothing. It has
-- committed when this read-only check is true:
-- Check begins
-- SELECT EXISTS (
--          SELECT 1
--            FROM pg_catalog.pg_proc
--           WHERE oid = pg_catalog.to_regprocedure('public.donor_party_for_insert(uuid,uuid,text,text)')
--             AND pg_catalog.strpos(prosrc, 'private.crm_name_text') > 0
--        )
--        AND EXISTS (
--          SELECT 1
--            FROM pg_catalog.pg_proc
--           WHERE oid = pg_catalog.to_regprocedure('authz.search_term(text)')
--             AND pg_catalog.strpos(prosrc, 'pg_catalog.translate') > 0
--        )
--        AND EXISTS (
--          SELECT 1
--            FROM pg_catalog.pg_proc
--           WHERE oid = pg_catalog.to_regprocedure('tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)')
--             AND pg_catalog.strpos(prosrc, 'private.crm_name_text') > 0
--        )
--        AND EXISTS (
--          SELECT 1
--            FROM pg_catalog.pg_proc
--           WHERE oid = pg_catalog.to_regprocedure('tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)')
--             AND pg_catalog.strpos(prosrc, 'private.crm_name_text') > 0
--        )
--     AS committed;
-- Check ends
--
-- Down: rollback_20270357366597_al620_name_joiners.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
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
           private.normalize_safety_text(p_name),
           private.normalize_safety_text(p.display_name),
           private.normalize_safety_text(p.full_name),
           private.normalize_safety_text(p_email),
           'Unnamed supporter'
         )$b$],
        ARRAY[$a$  SELECT COALESCE(
           private.crm_name_text(p_name),
           private.crm_name_text(p.display_name),
           private.crm_name_text(p.full_name),
           private.normalize_safety_text(p_email),
           'Unnamed supporter'
         )$a$]
      ),
      (
        'private.import_create_person_or_fund(uuid,uuid,bigint)'::REGPROCEDURE,
        ARRAY[$b$  ELSIF v_row.kind = 'donor' THEN
    v_name := private.normalize_safety_text(v_payload ->> 'name');$b$],
        ARRAY[$a$  ELSIF v_row.kind = 'donor' THEN
    v_name := private.crm_name_text(v_payload ->> 'name');$a$]
      ),
      (
        'tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)'::REGPROCEDURE,
        ARRAY[$b$      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);
        IF normalized_name IS NULL OR char_length(normalized_name) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      END IF;$b$],
        ARRAY[$a$      ELSIF k = 'donor' THEN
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
      END IF;$a$]
      ),
      (
        'authz.search_term(text)'::REGPROCEDURE,
        ARRAY[
          $b$  typed AS (
    SELECT pg_catalog.regexp_replace(
             normalize(pg_catalog.lower(p_term COLLATE pg_catalog.pg_c_utf8), NFC),$b$,
          $b$             WHEN l.letter = 'σ' THEN '[' || l.forms || ']'
             WHEN l.letter IS NOT NULL THEN '[' || l.forms || '][\u0300-\u036f]*'
             ELSE pg_catalog.regexp_replace(c.ch, '([][\\^$.|?*+(){}])', '\\\1')
           END, '' ORDER BY c.n)$b$
        ],
        ARRAY[
          $a$  typed AS (
    SELECT pg_catalog.regexp_replace(
             pg_catalog.translate(
               normalize(pg_catalog.lower(p_term COLLATE pg_catalog.pg_c_utf8), NFC),
               E'\u200C\u200D',
               ''
             ),$a$,
          $a$             WHEN l.letter = 'σ' THEN '[' || l.forms || '][\u200c\u200d]*'
             WHEN l.letter IS NOT NULL THEN '[' || l.forms || '][\u0300-\u036f\u200c\u200d]*'
             ELSE pg_catalog.regexp_replace(c.ch, '([][\\^$.|?*+(){}])', '\\\1') || '[\u200c\u200d]*'
           END, '' ORDER BY c.n)$a$
        ]
      )
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v_fn);
    FOR v_idx IN 1..pg_catalog.cardinality(v_before) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(v_def, v_before[v_idx])) <> 2 THEN
        RAISE EXCEPTION 'AL-620 name joiners: % does not match expected fragment %', v_fn, v_idx;
      END IF;
      v_def := pg_catalog.replace(v_def, v_before[v_idx], v_after[v_idx]);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END;
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch_guard$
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
  v_phone TEXT;$b$,
          $b$  v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_name, NULL);$b$,
          $b$      v_name,
      v_phone,
      CASE WHEN v_phone IS NOT NULL THEN 'phone' END,$b$
        ],
        ARRAY[
          $a$  v_key TEXT;
  v_name TEXT;
  v_stored_name TEXT;
  v_phone TEXT;$a$,
          $a$  v_stored_name := private.crm_name_text(p_name);
  IF COALESCE(pg_catalog.char_length(v_stored_name), 0) NOT BETWEEN 2 AND 200 THEN
    RAISE EXCEPTION 'tenant_guard: the partner is not valid'
      USING ERRCODE = '22023';
  END IF;

  v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_stored_name, NULL);$a$,
          $a$      v_stored_name,
      v_phone,
      CASE WHEN v_phone IS NOT NULL THEN 'phone' END,$a$
        ]
      ),
      (
        'tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)'::REGPROCEDURE,
        ARRAY[$b$  v_display := private.normalize_safety_text(p_display_name);$b$],
        ARRAY[$a$  v_display := private.crm_name_text(p_display_name);$a$]
      ),
      (
        'tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)'::REGPROCEDURE,
        ARRAY[$b$    v_display := private.normalize_safety_text(p_display_name);$b$],
        ARRAY[$a$    v_display := private.crm_name_text(p_display_name);$a$]
      )
  LOOP
    v_def := pg_catalog.pg_get_functiondef(v_fn);
    FOR v_idx IN 1..pg_catalog.cardinality(v_before) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(v_def, v_before[v_idx])) <> 2 THEN
        RAISE EXCEPTION 'AL-620 name joiners: % does not match expected fragment %', v_fn, v_idx;
      END IF;
      v_def := pg_catalog.replace(v_def, v_before[v_idx], v_after[v_idx]);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END;
$patch_guard$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
