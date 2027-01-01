-- Rollback for 20270357366876_al2671_protected_name_joiners.sql.
--
-- Roll back 20270357366877_al2671_legal_name_joiners.sql first. This restores
-- each replaced function byte for byte and drops the added ones. Pages that the
-- re-screen withdrew stay withdrawn, with their audit rows and records: putting
-- a page with a protected name back is a decision for staff. Names that differ
-- only in how a joining character is written are then missed again.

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
        'private.alias_is_confirmable(text,text)',
        ARRAY[1],
        ARRAY[$b$pg_catalog.string_to_array(f.legal_name, ' '))
         AND NOT (pg_catalog.string_to_array(f.alias_split, ' ') && pg_catalog.string_to_array(f.legal_split, ' '))
         AND NOT private.same_screened_name(f.alias_joints, f.legal_joints, ' ')
    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_legal_name) AS legal_name,
                 j.alias_joints,
                 j.legal_joints,
                 pg_catalog.replace(j.alias_joints, E'\u200C', ' ') AS alias_split,
                 pg_catalog.replace(j.legal_joints, E'\u200C', ' ') AS legal_split
            FROM (SELECT private.fold_name_with_joints(p_alias) AS alias_joints,
                         private.fold_name_with_joints(p_legal_name) AS legal_joints) AS j) AS f;$b$],
        ARRAY[$a$pg_catalog.string_to_array(f.legal_name, ' '))
    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_legal_name) AS legal_name) AS f;$a$]
      ),
      (
        'private.alias_repeats_name(text,text)',
        ARRAY[1, 1],
        ARRAY[$b$    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_name) AS name,
                 j.alias_joints,
                 j.name_joints,
                 pg_catalog.replace(j.alias_joints, E'\u200C', ' ') AS alias_split,
                 pg_catalog.replace(j.name_joints, E'\u200C', ' ') AS name_split
            FROM (SELECT private.fold_name_with_joints(p_alias) AS alias_joints,
                         private.fold_name_with_joints(p_name) AS name_joints) AS j) AS f;$b$,
$b$                 AND pg_catalog.string_to_array(f.name, ' ') <@ pg_catalog.string_to_array(f.alias, ' '))
             OR private.same_screened_name(f.alias_joints, f.name_joints, ' ')
             OR (pg_catalog.strpos(f.alias_split, ' ') > 0
                 AND pg_catalog.string_to_array(f.alias_split, ' ') <@ pg_catalog.string_to_array(f.name_split, ' '))
             OR (pg_catalog.strpos(f.name_split, ' ') > 0
                 AND pg_catalog.string_to_array(f.name_split, ' ') <@ pg_catalog.string_to_array(f.alias_split, ' '))
           ),$b$],
        ARRAY[$a$    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_name) AS name) AS f;$a$,
$a$                 AND pg_catalog.string_to_array(f.name, ' ') <@ pg_catalog.string_to_array(f.alias, ' '))
           ),$a$]
      ),
      (
        'private.screened_release_labels(uuid,uuid,uuid[])',
        ARRAY[1, 1, 1, 1],
        ARRAY[$b$           ON n.words <@ pg_catalog.string_to_array(pg_catalog.replace(t.line, E'\u200C', ''), ' ')
           OR n.split_words <@ pg_catalog.string_to_array(pg_catalog.replace(t.line, E'\u200C', ' '), ' ')
           OR pg_catalog.strpos(pg_catalog.replace(t.line, E'\u200C', ''), n.folded) > 0
           OR private.screened_line_names(' ' || t.line || ' ', ' ' || n.joints || ' ')
           OR (n.segment <> '' AND private.screened_line_names(t.line, '-' || n.segment || '-'))
$b$,
$b$           SELECT private.fold_name_with_joints(
$b$,
$b$     CROSS JOIN LATERAL (
       SELECT private.fold_name_for_screening(pr.legal_name) AS folded,
              private.fold_name_with_joints(pr.legal_name) AS joints
     ) AS f
$b$,
$b$           f.joints,
           pg_catalog.string_to_array(pg_catalog.replace(f.joints, E'\u200C', ' '), ' ') AS split_words,
           private.web_address_segment_with_joints(pr.legal_name) AS segment
$b$],
        ARRAY[$a$           ON n.words <@ pg_catalog.string_to_array(t.line, ' ')
           OR pg_catalog.strpos(t.line, n.folded) > 0
           OR (n.segment <> '' AND pg_catalog.strpos(t.line, '-' || n.segment || '-') > 0)
$a$,
$a$           SELECT private.fold_name_for_screening(
$a$,
$a$     CROSS JOIN LATERAL (SELECT private.fold_name_for_screening(pr.legal_name) AS folded) AS f
$a$,
$a$           private.web_address_segment_for_screening(pr.legal_name) AS segment
$a$]
      ),
      (
        'private.fund_code_names_worker(uuid,text)',
        ARRAY[1, 1],
        ARRAY[$b$     CROSS JOIN LATERAL (
       SELECT private.fold_name_for_screening(kept.name) AS name
       UNION
       SELECT pg_catalog.replace(private.fold_name_with_joints(kept.name), E'\u200C', ' ')
     ) AS withheld
$b$,
$b$pg_catalog.translate(withheld.name, E' -\u200C', '')$b$],
        ARRAY[$a$     CROSS JOIN LATERAL (SELECT private.fold_name_for_screening(kept.name) AS name) AS withheld
$a$,
$a$pg_catalog.translate(withheld.name, ' -', '')$a$]
      ),
      (
        'private.texts_naming_withheld_worker(uuid,text[])',
        ARRAY[1, 1],
        ARRAY[$b$private.screened_line_names(f.plain, ' ' || w.folded_name || ' ')$b$,
$b$private.fold_name_with_joints($b$],
        ARRAY[$a$pg_catalog.strpos(f.plain, ' ' || w.folded_name || ' ') > 0$a$,
$a$private.fold_name_for_screening($a$]
      ),
      (
        'public.fund_names_to_review()',
        ARRAY[2, 2, 2],
        ARRAY[$b$private.screened_line_names(t.folded_note, ' ' || n.folded_name || ' ')$b$,
$b$private.screened_line_names(t.folded_fund, ' ' || n.folded_name || ' ')$b$,
$b$private.fold_name_with_joints($b$],
        ARRAY[$a$pg_catalog.strpos(t.folded_note, ' ' || n.folded_name || ' ') > 0$a$,
$a$pg_catalog.strpos(t.folded_fund, ' ' || n.folded_name || ' ') > 0$a$,
$a$private.fold_name_for_screening($a$]
      ),
      (
        'private.refuse_worker_name_in_fund(uuid,text,text)',
        ARRAY[1, 1, 2],
        ARRAY[$b$private.screened_line_names(v_note, ' ' || w.folded_name || ' ')$b$,
$b$private.screened_line_names(v_name, ' ' || w.folded_name || ' ')$b$,
$b$private.fold_name_with_joints($b$],
        ARRAY[$a$pg_catalog.strpos(v_note, ' ' || w.folded_name || ' ') > 0$a$,
$a$pg_catalog.strpos(v_name, ' ' || w.folded_name || ' ') > 0$a$,
$a$private.fold_name_for_screening($a$]
      ),
      (
        'private.move_site_page_branch(public.publish_intents,timestamp with time zone)',
        ARRAY[1],
        ARRAY[$b$               SELECT private.plain_screened_line(e.line) FROM private.extract_screened_entries($b$],
        ARRAY[$a$               SELECT e.line FROM private.extract_screened_entries($a$]
      ),
      (
        'private.extract_release_screened_text(text,jsonb)',
        ARRAY[1],
        ARRAY[$b$      SELECT DISTINCT private.plain_screened_line(ent.line) AS line
$b$],
        ARRAY[$a$      SELECT DISTINCT ent.line
$a$]
      ),
      (
        'public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)',
        ARRAY[2],
        ARRAY[$b$private.screened_line_names(l.line, n.pattern)$b$],
        ARRAY[$a$pg_catalog.strpos(l.line,n.pattern)>0$a$]
      ),
      (
        'private.site_page_branch(uuid,uuid,uuid,text)',
        ARRAY[2],
        ARRAY[$b$private.screened_line_names(l.line, n.pattern)$b$],
        ARRAY[$a$pg_catalog.strpos(l.line,n.pattern)>0$a$]
      ),
      (
        'public.site_pages_withdrawn_for_safety()',
        ARRAY[1],
        ARRAY[$b$             AND NOT private.release_names_withheld(r.doc_kind, r.path, r.body, r.screened_text, v_withheld_names)
$b$],
        ARRAY[$a$             AND NOT EXISTS (
               SELECT 1
                 FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
             )
$a$]
      ),
      (
        'private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)',
        ARRAY[1, 1],
        ARRAY[$b$                AND private.release_names_withheld(r.doc_kind, r.path, r.body, r.screened_text, v_withheld_names)
$b$,
$b$private.screened_line_names(al.line, wn.pat)$b$],
        ARRAY[$a$                AND EXISTS (
                  SELECT 1
                    FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                   WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
                )
$a$,
$a$pg_catalog.strpos(al.line, wn.pat) > 0$a$]
      ),
      (
        'private.judge_live_site_heads(uuid,uuid[],text[])',
        ARRAY[1],
        ARRAY[$b$            WHERE private.screened_line_names_any(entry.line, p_withheld_names)
$b$],
        ARRAY[$a$             JOIN pg_catalog.unnest(p_withheld_names) AS wn(pat)
               ON pg_catalog.strpos(entry.line, wn.pat) > 0
$a$]
      ),
      (
        'private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)',
        ARRAY[1],
        ARRAY[$b$     WHERE private.screened_line_names_any(e.line, v_names)
$b$],
        ARRAY[$a$     WHERE EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(v_names) AS u(pat)
        WHERE pg_catalog.strpos(e.line, u.pat) > 0
     )
$a$]
      ),
      (
        'private.withheld_worker_names(uuid)',
        ARRAY[1, 1, 2],
        ARRAY[$b$     AND pg_catalog.replace(f.name, E'\u200C', '') <> pg_catalog.replace(w.allowed, E'\u200C', '');$b$,
$b$  SELECT DISTINCT w.id,
         CASE
           WHEN private.same_screened_name(f.name, w.allowed, ' ') THEN pg_catalog.replace(f.name, E'\u200C', '')
           ELSE f.name
         END
$b$,
$b$private.fold_name_with_joints($b$],
        ARRAY[$a$     AND f.name <> w.allowed;$a$,
$a$  SELECT DISTINCT w.id, f.name
$a$,
$a$private.fold_name_for_screening($a$]
      ),
      (
        'private.withheld_folded_names_as_if(uuid,uuid[],uuid,text,text,boolean)',
        ARRAY[1, 2, 2],
        ARRAY[$b$    SELECT ' ' || CASE
                    WHEN private.same_screened_name(fn.folded, fn.allowed_alias, ' ')
                      THEN pg_catalog.replace(fn.folded, E'\u200C', '')
                    ELSE fn.folded
                  END || ' ' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND (fn.allowed_alias IS NULL
            OR pg_catalog.replace(fn.folded, E'\u200C', '') <> pg_catalog.replace(fn.allowed_alias, E'\u200C', ''))
    UNION
    SELECT '-' || CASE
                    WHEN private.same_screened_name(fn.addr_slug, fn.allowed_alias_slug, '-')
                      THEN pg_catalog.replace(fn.addr_slug, E'\u200C', '-')
                    ELSE fn.addr_slug
                  END || '-' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND pg_catalog.strpos(pg_catalog.replace(fn.addr_slug, E'\u200C', '-'), '-') > 0
       AND (fn.allowed_alias IS NULL
            OR pg_catalog.replace(fn.folded, E'\u200C', '') <> pg_catalog.replace(fn.allowed_alias, E'\u200C', ''))
       AND (fn.allowed_alias_slug IS NULL
            OR pg_catalog.replace(fn.addr_slug, E'\u200C', '-') <> pg_catalog.replace(fn.allowed_alias_slug, E'\u200C', '-'))
$b$,
$b$private.web_address_segment_with_joints($b$,
$b$private.fold_name_with_joints($b$],
        ARRAY[$a$    SELECT ' ' || fn.folded || ' ' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
    UNION
    SELECT '-' || fn.addr_slug || '-' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND pg_catalog.strpos(fn.addr_slug, '-') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
       AND (fn.allowed_alias_slug IS NULL OR fn.addr_slug <> fn.allowed_alias_slug)
$a$,
$a$private.web_address_segment_for_screening($a$,
$a$private.fold_name_for_screening($a$]
      ),
      (
        'private.screened_address_lines(text)',
        ARRAY[1, 1],
        ARRAY[$b$private.web_address_segment_with_joints($b$,
$b$private.fold_name_with_joints($b$],
        ARRAY[$a$private.web_address_segment_for_screening($a$,
$a$private.fold_name_for_screening($a$]
      ),
      (
        'private.extract_screened_entries(text,text,jsonb)',
        ARRAY[5],
        ARRAY[$b$private.fold_name_with_joints($b$],
        ARRAY[$a$private.fold_name_for_screening($a$]
      ),
      (
        'private.walk_screened_json(text,integer,text,jsonb)',
        ARRAY[1],
        ARRAY[$b$private.fold_name_with_joints($b$],
        ARRAY[$a$private.fold_name_for_screening($a$]
      ),
      (
        'private.walk_lexical_screened(jsonb)',
        ARRAY[3],
        ARRAY[$b$private.fold_name_with_joints($b$],
        ARRAY[$a$private.fold_name_for_screening($a$]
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


DROP FUNCTION private.release_names_withheld(text, text, jsonb, text, text[]);
DROP FUNCTION private.same_screened_name(text, text, text);
DROP FUNCTION private.screened_line_names_any(text, text[]);
DROP FUNCTION private.screened_line_names(text, text);
DROP FUNCTION private.line_names_with_joints(text, text);
DROP FUNCTION private.plain_screened_line(text);
DROP FUNCTION private.web_address_segment_with_joints(text);
DROP FUNCTION private.fold_name_with_joints(text);

COMMIT;
