-- AL-2671 (foundation review FR-226): a protected name is compared in one way,
-- however its joining characters (U+200C and U+200D) are written.
--
-- Persian, Kurdish and several scripts of India use these invisible characters
-- inside a word. The same name is also written joined, with a space or with a
-- hyphen. The fold removed the characters, so a name that has one was found on a
-- page only when the page wrote it joined, and a web address never has one.
--
-- 1. One comparison. private.fold_name_with_joints and
--    private.web_address_segment_with_joints fold as before and keep a place
--    between two letters where a joining character stood (a "joint", written as
--    one U+200C). private.screened_line_names reads a joint, on either side, as
--    nothing or as the end of a word. So a name with a joint is found joined,
--    with the other joining character, with a space or with a hyphen, and a name
--    without one is found in a text that has a joint there. Where neither side
--    has a joint, nothing changes: "Ana Reyes" and "Anareyes" stay two names.
-- 2. Every check uses it: publishing, restricting a worker and its preview,
--    moving pages, old links, fund names, notes and codes, the words shown to
--    donors, the labels shown to staff, and the alias rule. Everything that was
--    withheld before is still withheld. A name of one word is still not
--    withheld, with or without a joint.
-- 3. An alias that equals a name apart from a joint stays usable. Where the
--    alias writes the joint as a space, the joined spelling stays withheld.
--
-- No name, alias, page or release text is changed. site_releases.screened_text
-- keeps its form, without joints, because its rows cannot change and a rollback
-- must be able to read them. private.release_names_withheld reads the joints
-- from the body of the release.
--
-- Re-screen. Before the transaction ends, every live page and menu is compared
-- again. Only those that the earlier comparison missed for a joint are
-- withdrawn: cause 'worker_restriction', one audit row each
-- ('site_release.withdrawn_on_rescreen', without a name, address or text; the
-- release job prints their running total) and one row in
-- private.site_release_withdrawals for each worker who is named. Staff then see
-- the page in their lists, and it stays down until a person changes and
-- publishes it. Nothing is published, edited or approved here. Organization
-- funds are not changed: public.fund_names_to_review lists them for staff.
-- To see the number before the release, run this file on a copy of the database.
-- Release note: public pages can go offline with this release. What to tell each
-- organization, and the query that lists the pages, are in
-- docs/ops/release-job.md, "Joining characters in protected names".
--
-- Locks. Catalog locks on the replaced functions. For every organization, the
-- lock that publishing and restricting a worker take ('site_publish_screen:'),
-- in the order of their ids, until the commit. So both wait across organizations
-- while the live pages are compared. Every organization is locked, because a
-- first publish or a first restriction that is not committed yet cannot be seen:
-- one that began earlier is finished first and then compared, and a later one
-- uses the new comparison. Only the heads that go down are locked as rows.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- check ("Unexpected definition of ...") and changes nothing. The check is true
-- only once this file has committed. Then follow docs/ops/release-job.md, "If
-- the migration committed but its ledger row is missing".
-- Check begins
--   SELECT pg_catalog.to_regprocedure('private.screened_line_names(text,text)') IS NOT NULL
--      AND pg_catalog.to_regprocedure('private.release_names_withheld(text,text,jsonb,text,text[])') IS NOT NULL
--       AS committed;
-- Check ends
--
-- Down: rollback_20270357366915_al2671_protected_name_joiners.sql. It restores
-- every function. Pages that were withdrawn stay withdrawn. Run it before the
-- rollback of any earlier migration for publishing, workers or names: some of
-- those replace a function that this file changed, and do not stop.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF pg_catalog.to_regprocedure('private.fold_name_with_joints(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected definition of %', 'private.fold_name_with_joints(text)';
  END IF;
END
$check$;

-- private.fold_name_for_screening, with each joining character between two
-- letters kept as one U+200C. Without them the two folds are equal.
CREATE FUNCTION private.fold_name_with_joints(p_text text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v text;
BEGIN
  IF p_text IS NULL THEN
    RETURN '';
  END IF;
  IF pg_catalog.strpos(p_text, E'\u200C') = 0 AND pg_catalog.strpos(p_text, E'\u200D') = 0 THEN
    RETURN private.fold_name_for_screening(p_text);
  END IF;
  v := pg_catalog.translate(p_text, E'\u200D', E'\u200C');
  v := pg_catalog.regexp_replace(
    v,
    E'[\u0001-\u0008\u000E-\u001F\u007F-\u0084\u0086-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]+',
    '',
    'g'
  );
  v := normalize(v, NFKD);
  v := pg_catalog.regexp_replace(
    v,
    E'[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]+',
    '',
    'g'
  );
  v := pg_catalog.lower(v);
  v := pg_catalog.replace(v, 'ß', 'ss');
  v := pg_catalog.replace(v, 'æ', 'ae');
  v := pg_catalog.replace(v, 'œ', 'oe');
  v := pg_catalog.translate(v, 'øłđðþ', 'olddt');
  v := pg_catalog.regexp_replace(v, E'[^[:alnum:]\u200C]+', ' ', 'g');
  v := pg_catalog.regexp_replace(v, E'[ \u200C]* [ \u200C]*', ' ', 'g');
  v := pg_catalog.regexp_replace(v, E'\u200C+', E'\u200C', 'g');
  RETURN pg_catalog.btrim(v, E' \u200C');
END;
$function$;
COMMENT ON FUNCTION private.fold_name_with_joints(text) IS
  'private.fold_name_for_screening with each U+200C or U+200D between two letters kept as one U+200C, a place where the word may be joined or split (AL-2671).';

-- The same for one part of a web address, where a joining character was a hyphen.
CREATE FUNCTION private.web_address_segment_with_joints(p_text text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT CASE
    WHEN pg_catalog.strpos(p_text, E'\u200C') = 0 AND pg_catalog.strpos(p_text, E'\u200D') = 0
      THEN private.web_address_segment_for_screening(p_text)
    ELSE pg_catalog.left(
      pg_catalog.btrim(
        pg_catalog.regexp_replace(
          pg_catalog.regexp_replace(
            pg_catalog.regexp_replace(
              pg_catalog.lower(pg_catalog.btrim(pg_catalog.translate(COALESCE(p_text, ''), E'\u200D', E'\u200C'))),
              E'[^a-z0-9\u200C]+', '-', 'g'
            ),
            E'[-\u200C]*-[-\u200C]*', '-', 'g'
          ),
          E'\u200C+', E'\u200C', 'g'
        ),
        E'-\u200C'
      ),
      80
    )
  END;
$function$;
COMMENT ON FUNCTION private.web_address_segment_with_joints(text) IS
  'private.web_address_segment_for_screening with each U+200C or U+200D between two letters or digits kept as one U+200C (AL-2671).';

-- A screened line as it was before joints were kept: what site_releases stores.
CREATE FUNCTION private.plain_screened_line(p_line text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT pg_catalog.replace(
           p_line, E'\u200C', CASE WHEN pg_catalog.left(p_line, 1) = '-' THEN '-' ELSE '' END
         );
$function$;
COMMENT ON FUNCTION private.plain_screened_line(text) IS
  'A screened line without its joints, in the form that site_releases.screened_text keeps (AL-2671).';

-- The comparison where one side has a joint. The first test is quick and refuses
-- almost every line: the letters alone must be there in order.
CREATE FUNCTION private.line_names_with_joints(p_line text, p_name text)
RETURNS boolean
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v_break text := pg_catalog.left(p_name, 1);
  v_ends text := CASE WHEN v_break = '-' THEN E'[-\u200C]' ELSE E'[ \u200C]' END;
  v_body text := pg_catalog.btrim(p_name, E' -\u200C');
BEGIN
  IF v_body = ''
     OR pg_catalog.strpos(
          pg_catalog.translate(p_line, E' -\u200C', ''),
          pg_catalog.translate(v_body, E' -\u200C', '')
        ) = 0 THEN
    RETURN false;
  END IF;
  -- U+0001 stands for the name's own joints while the others are written in.
  v_body := pg_catalog.replace(v_body, E'\u200C', E'\u0001');
  v_body := pg_catalog.regexp_replace(v_body, E'([^- \u0001])(?=[^- \u0001])', E'\\1\u200C?', 'g');
  v_body := pg_catalog.replace(v_body, v_break, v_ends);
  v_body := pg_catalog.replace(v_body, E'\u0001', v_ends || '?');
  RETURN p_line ~ (v_ends || v_body || v_ends);
END;
$function$;
COMMENT ON FUNCTION private.line_names_with_joints(text, text) IS
  'private.screened_line_names where the line or the name has a joint (AL-2671).';

-- It sets no search_path, so that PostgreSQL writes it into the calling query:
-- it runs for each line and each name. It names only qualified functions.
CREATE FUNCTION private.screened_line_names(p_line text, p_name text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER
AS $function$
  SELECT CASE
           WHEN pg_catalog.strpos(p_line, E'\u200C') OPERATOR(pg_catalog.=) 0
            AND pg_catalog.strpos(p_name, E'\u200C') OPERATOR(pg_catalog.=) 0
             THEN pg_catalog.strpos(p_line, p_name) OPERATOR(pg_catalog.>) 0
           ELSE private.line_names_with_joints(p_line, p_name)
         END;
$function$;
COMMENT ON FUNCTION private.screened_line_names(text, text) IS
  'Whether a screened line contains a withheld name, both folded with joints and the name between two spaces or two hyphens. A joint on either side is read as nothing or as the end of a word. The one comparison of protected names (AL-2671).';

-- The same question for all names at once. The letters of a line with a joint
-- are prepared one time, because a restriction compares every live page.
CREATE FUNCTION private.screened_line_names_any(p_line text, p_names text[])
RETURNS boolean
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v_joint boolean := pg_catalog.strpos(p_line, E'\u200C') > 0;
  v_letters text := pg_catalog.translate(p_line, E' -\u200C', '');
BEGIN
  RETURN EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(p_names) AS n(name)
     WHERE CASE
             WHEN v_joint OR pg_catalog.strpos(n.name, E'\u200C') > 0
               THEN pg_catalog.strpos(v_letters, pg_catalog.translate(n.name, E' -\u200C', '')) > 0
                    AND private.line_names_with_joints(p_line, n.name)
             ELSE pg_catalog.strpos(p_line, n.name) > 0
           END
  );
END;
$function$;
COMMENT ON FUNCTION private.screened_line_names_any(text, text[]) IS
  'private.screened_line_names for any of these names (AL-2671).';

CREATE FUNCTION private.same_screened_name(p_one text, p_other text, p_break text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT COALESCE(
           p_one <> '' AND p_other <> ''
           AND pg_catalog.translate(p_one, E' -\u200C', '') = pg_catalog.translate(p_other, E' -\u200C', '')
           AND private.screened_line_names(p_break || p_one || p_break, p_break || p_other || p_break),
           false
         );
$function$;
COMMENT ON FUNCTION private.same_screened_name(text, text, text) IS
  'Whether two folded names are the same name apart from joints, with the sign between words (a space, or a hyphen in an address) (AL-2671).';

-- A stored release: its screened text has no joints, so they are read from its
-- body when it has any.
CREATE FUNCTION private.release_names_withheld(
  p_doc_kind text, p_path text, p_body jsonb, p_screened_text text, p_names text[]
)
RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT CASE
    WHEN private.screened_line_names_any(p_screened_text, p_names) THEN true
    WHEN p_body::text ~* E'[\u200C\u200D]|%E2%80%8[CD]' THEN EXISTS (
      SELECT 1
        FROM private.extract_screened_entries(p_doc_kind, p_path, p_body) AS e
       WHERE private.screened_line_names_any(e.line, p_names)
    )
    ELSE false
  END;
$function$;
COMMENT ON FUNCTION private.release_names_withheld(text, text, jsonb, text, text[]) IS
  'Whether a stored release contains one of these withheld names, with the joints of its body (AL-2671).';

REVOKE ALL ON FUNCTION
  private.fold_name_with_joints(text),
  private.web_address_segment_with_joints(text),
  private.plain_screened_line(text),
  private.line_names_with_joints(text, text),
  private.screened_line_names(text, text),
  private.screened_line_names_any(text, text[]),
  private.same_screened_name(text, text, text),
  private.release_names_withheld(text, text, jsonb, text, text[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  private.fold_name_with_joints(text),
  private.web_address_segment_with_joints(text),
  private.plain_screened_line(text),
  private.line_names_with_joints(text, text),
  private.screened_line_names(text, text),
  private.same_screened_name(text, text, text)
  TO tenant_guard;

-- Each piece must be in the function in force exactly as often as given, or
-- nothing changes. Owners, grants and settings stay as they are.
DO $patch$
DECLARE
  v_function RECORD;
  v_def TEXT;
BEGIN
  FOR v_function IN
    SELECT * FROM (VALUES
      (
        'private.walk_lexical_screened(jsonb)',
        ARRAY[3],
        ARRAY[$b$private.fold_name_for_screening($b$],
        ARRAY[$a$private.fold_name_with_joints($a$]
      ),
      (
        'private.walk_screened_json(text,integer,text,jsonb)',
        ARRAY[1],
        ARRAY[$b$private.fold_name_for_screening($b$],
        ARRAY[$a$private.fold_name_with_joints($a$]
      ),
      (
        'private.extract_screened_entries(text,text,jsonb)',
        ARRAY[5],
        ARRAY[$b$private.fold_name_for_screening($b$],
        ARRAY[$a$private.fold_name_with_joints($a$]
      ),
      (
        'private.screened_address_lines(text)',
        ARRAY[1, 1],
        ARRAY[$b$private.fold_name_for_screening($b$,
$b$private.web_address_segment_for_screening($b$],
        ARRAY[$a$private.fold_name_with_joints($a$,
$a$private.web_address_segment_with_joints($a$]
      ),
      (
        'private.withheld_folded_names_as_if(uuid,uuid[],uuid,text,text,boolean)',
        ARRAY[2, 2, 1],
        ARRAY[$b$private.fold_name_for_screening($b$,
$b$private.web_address_segment_for_screening($b$,
$b$    SELECT ' ' || fn.folded || ' ' AS pat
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
$b$],
        ARRAY[$a$private.fold_name_with_joints($a$,
$a$private.web_address_segment_with_joints($a$,
$a$    SELECT ' ' || CASE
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
$a$]
      ),
      (
        'private.withheld_worker_names(uuid)',
        ARRAY[2, 1, 1],
        ARRAY[$b$private.fold_name_for_screening($b$,
$b$  SELECT DISTINCT w.id, f.name
$b$,
$b$     AND f.name <> w.allowed;$b$],
        ARRAY[$a$private.fold_name_with_joints($a$,
$a$  SELECT DISTINCT w.id,
         CASE
           WHEN private.same_screened_name(f.name, w.allowed, ' ') THEN pg_catalog.replace(f.name, E'\u200C', '')
           ELSE f.name
         END
$a$,
$a$     AND pg_catalog.replace(f.name, E'\u200C', '') <> pg_catalog.replace(w.allowed, E'\u200C', '');$a$]
      ),
      (
        'private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)',
        ARRAY[1],
        ARRAY[$b$     WHERE EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(v_names) AS u(pat)
        WHERE pg_catalog.strpos(e.line, u.pat) > 0
     )
$b$],
        ARRAY[$a$     WHERE private.screened_line_names_any(e.line, v_names)
$a$]
      ),
      (
        'private.judge_live_site_heads(uuid,uuid[],text[])',
        ARRAY[1],
        ARRAY[$b$             JOIN pg_catalog.unnest(p_withheld_names) AS wn(pat)
               ON pg_catalog.strpos(entry.line, wn.pat) > 0
$b$],
        ARRAY[$a$            WHERE private.screened_line_names_any(entry.line, p_withheld_names)
$a$]
      ),
      (
        'private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)',
        ARRAY[1, 1],
        ARRAY[$b$pg_catalog.strpos(al.line, wn.pat) > 0$b$,
$b$                AND EXISTS (
                  SELECT 1
                    FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                   WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
                )
$b$],
        ARRAY[$a$private.screened_line_names(al.line, wn.pat)$a$,
$a$                AND private.release_names_withheld(r.doc_kind, r.path, r.body, r.screened_text, v_withheld_names)
$a$]
      ),
      (
        'public.site_pages_withdrawn_for_safety()',
        ARRAY[1],
        ARRAY[$b$             AND NOT EXISTS (
               SELECT 1
                 FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
             )
$b$],
        ARRAY[$a$             AND NOT private.release_names_withheld(r.doc_kind, r.path, r.body, r.screened_text, v_withheld_names)
$a$]
      ),
      (
        'private.site_page_branch(uuid,uuid,uuid,text)',
        ARRAY[2],
        ARRAY[$b$pg_catalog.strpos(l.line,n.pattern)>0$b$],
        ARRAY[$a$private.screened_line_names(l.line, n.pattern)$a$]
      ),
      (
        'public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)',
        ARRAY[2],
        ARRAY[$b$pg_catalog.strpos(l.line,n.pattern)>0$b$],
        ARRAY[$a$private.screened_line_names(l.line, n.pattern)$a$]
      ),
      (
        'private.extract_release_screened_text(text,jsonb)',
        ARRAY[1],
        ARRAY[$b$      SELECT DISTINCT ent.line
$b$],
        ARRAY[$a$      SELECT DISTINCT private.plain_screened_line(ent.line) AS line
$a$]
      ),
      (
        'private.move_site_page_branch(public.publish_intents,timestamp with time zone)',
        ARRAY[1],
        ARRAY[$b$               SELECT e.line FROM private.extract_screened_entries($b$],
        ARRAY[$a$               SELECT private.plain_screened_line(e.line) FROM private.extract_screened_entries($a$]
      ),
      (
        'private.refuse_worker_name_in_fund(uuid,text,text)',
        ARRAY[2, 1, 1],
        ARRAY[$b$private.fold_name_for_screening($b$,
$b$pg_catalog.strpos(v_name, ' ' || w.folded_name || ' ') > 0$b$,
$b$pg_catalog.strpos(v_note, ' ' || w.folded_name || ' ') > 0$b$],
        ARRAY[$a$private.fold_name_with_joints($a$,
$a$private.screened_line_names(v_name, ' ' || w.folded_name || ' ')$a$,
$a$private.screened_line_names(v_note, ' ' || w.folded_name || ' ')$a$]
      ),
      (
        'public.fund_names_to_review()',
        ARRAY[2, 2, 2],
        ARRAY[$b$private.fold_name_for_screening($b$,
$b$pg_catalog.strpos(t.folded_fund, ' ' || n.folded_name || ' ') > 0$b$,
$b$pg_catalog.strpos(t.folded_note, ' ' || n.folded_name || ' ') > 0$b$],
        ARRAY[$a$private.fold_name_with_joints($a$,
$a$private.screened_line_names(t.folded_fund, ' ' || n.folded_name || ' ')$a$,
$a$private.screened_line_names(t.folded_note, ' ' || n.folded_name || ' ')$a$]
      ),
      (
        'private.texts_naming_withheld_worker(uuid,text[])',
        ARRAY[1, 1],
        ARRAY[$b$private.fold_name_for_screening($b$,
$b$pg_catalog.strpos(f.plain, ' ' || w.folded_name || ' ') > 0$b$],
        ARRAY[$a$private.fold_name_with_joints($a$,
$a$private.screened_line_names(f.plain, ' ' || w.folded_name || ' ')$a$]
      ),
      (
        'private.fund_code_names_worker(uuid,text)',
        ARRAY[1, 1],
        ARRAY[$b$pg_catalog.translate(withheld.name, ' -', '')$b$,
$b$     CROSS JOIN LATERAL (SELECT private.fold_name_for_screening(kept.name) AS name) AS withheld
$b$],
        ARRAY[$a$pg_catalog.translate(withheld.name, E' -\u200C', '')$a$,
$a$     CROSS JOIN LATERAL (
       SELECT private.fold_name_for_screening(kept.name) AS name
       UNION
       SELECT pg_catalog.replace(private.fold_name_with_joints(kept.name), E'\u200C', ' ')
     ) AS withheld
$a$]
      ),
      (
        'private.screened_release_labels(uuid,uuid,uuid[])',
        ARRAY[1, 1, 1, 1],
        ARRAY[$b$           private.web_address_segment_for_screening(pr.legal_name) AS segment
$b$,
$b$     CROSS JOIN LATERAL (SELECT private.fold_name_for_screening(pr.legal_name) AS folded) AS f
$b$,
$b$           SELECT private.fold_name_for_screening(
$b$,
$b$           ON n.words <@ pg_catalog.string_to_array(t.line, ' ')
           OR pg_catalog.strpos(t.line, n.folded) > 0
           OR (n.segment <> '' AND pg_catalog.strpos(t.line, '-' || n.segment || '-') > 0)
$b$],
        ARRAY[$a$           f.joints,
           pg_catalog.string_to_array(pg_catalog.replace(f.joints, E'\u200C', ' '), ' ') AS split_words,
           private.web_address_segment_with_joints(pr.legal_name) AS segment
$a$,
$a$     CROSS JOIN LATERAL (
       SELECT private.fold_name_for_screening(pr.legal_name) AS folded,
              private.fold_name_with_joints(pr.legal_name) AS joints
     ) AS f
$a$,
$a$           SELECT private.fold_name_with_joints(
$a$,
$a$           ON n.words <@ pg_catalog.string_to_array(pg_catalog.replace(t.line, E'\u200C', ''), ' ')
           OR n.split_words <@ pg_catalog.string_to_array(pg_catalog.replace(t.line, E'\u200C', ' '), ' ')
           OR pg_catalog.strpos(pg_catalog.replace(t.line, E'\u200C', ''), n.folded) > 0
           OR private.screened_line_names(' ' || t.line || ' ', ' ' || n.joints || ' ')
           OR (n.segment <> '' AND private.screened_line_names(t.line, '-' || n.segment || '-'))
$a$]
      ),
      (
        'private.alias_repeats_name(text,text)',
        ARRAY[1, 1],
        ARRAY[$b$                 AND pg_catalog.string_to_array(f.name, ' ') <@ pg_catalog.string_to_array(f.alias, ' '))
           ),$b$,
$b$    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_name) AS name) AS f;$b$],
        ARRAY[$a$                 AND pg_catalog.string_to_array(f.name, ' ') <@ pg_catalog.string_to_array(f.alias, ' '))
             OR private.same_screened_name(f.alias_joints, f.name_joints, ' ')
             OR (pg_catalog.strpos(f.alias_split, ' ') > 0
                 AND pg_catalog.string_to_array(f.alias_split, ' ') <@ pg_catalog.string_to_array(f.name_split, ' '))
             OR (pg_catalog.strpos(f.name_split, ' ') > 0
                 AND pg_catalog.string_to_array(f.name_split, ' ') <@ pg_catalog.string_to_array(f.alias_split, ' '))
           ),$a$,
$a$    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_name) AS name,
                 j.alias_joints,
                 j.name_joints,
                 pg_catalog.replace(j.alias_joints, E'\u200C', ' ') AS alias_split,
                 pg_catalog.replace(j.name_joints, E'\u200C', ' ') AS name_split
            FROM (SELECT private.fold_name_with_joints(p_alias) AS alias_joints,
                         private.fold_name_with_joints(p_name) AS name_joints) AS j) AS f;$a$]
      ),
      (
        'private.alias_is_confirmable(text,text)',
        ARRAY[1],
        ARRAY[$b$pg_catalog.string_to_array(f.legal_name, ' '))
    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_legal_name) AS legal_name) AS f;$b$],
        ARRAY[$a$pg_catalog.string_to_array(f.legal_name, ' '))
         AND NOT (pg_catalog.string_to_array(f.alias_split, ' ') && pg_catalog.string_to_array(f.legal_split, ' '))
         AND NOT private.same_screened_name(f.alias_joints, f.legal_joints, ' ')
    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_legal_name) AS legal_name,
                 j.alias_joints,
                 j.legal_joints,
                 pg_catalog.replace(j.alias_joints, E'\u200C', ' ') AS alias_split,
                 pg_catalog.replace(j.legal_joints, E'\u200C', ' ') AS legal_split
            FROM (SELECT private.fold_name_with_joints(p_alias) AS alias_joints,
                         private.fold_name_with_joints(p_legal_name) AS legal_joints) AS j) AS f;$a$]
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


DO $rescreen$
DECLARE
  v_tenant UUID;
  v_head RECORD;
  v_revision BIGINT;
  v_party UUID;
BEGIN
  FOR v_tenant IN
    SELECT t.id
      FROM public.tenants AS t
     ORDER BY t.id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('site_publish_screen:' || v_tenant::TEXT, 0)
    );

    -- Read only under the lock: an uncommitted first publish or first
    -- restriction is not visible before it.
    CONTINUE WHEN NOT EXISTS (
      SELECT 1
        FROM public.site_release_heads AS h
       WHERE h.tenant_id = v_tenant
         AND h.status = 'live'
    );

    FOR v_head IN
      WITH names AS MATERIALIZED (
        SELECT w.id AS party_id, n.name
          FROM (
            SELECT DISTINCT p.id
              FROM public.parties AS p
              JOIN public.missionaries AS m ON m.tenant_id = p.tenant_id AND m.party_id = p.id
             WHERE p.tenant_id = v_tenant
               AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
          ) AS w
         CROSS JOIN LATERAL pg_catalog.unnest(
           private.withheld_folded_names_for_parties(v_tenant, ARRAY[w.id])
         ) AS n(name)
      ), lines AS MATERIALIZED (
        SELECT h.id AS head_id, h.release_id, e.line
          FROM public.site_release_heads AS h
          JOIN public.site_releases AS r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
         CROSS JOIN LATERAL private.extract_screened_entries(
           h.doc_kind, CASE WHEN h.doc_kind = 'page' THEN COALESCE(r.path, h.path) END, r.body
         ) AS e
         WHERE h.tenant_id = v_tenant
           AND h.status = 'live'
           AND EXISTS (SELECT 1 FROM names)
      )
      SELECT l.head_id, l.release_id, pg_catalog.array_agg(DISTINCT n.party_id) AS parties
        FROM lines AS l
        JOIN names AS n
          ON private.screened_line_names(l.line, n.name)
         AND pg_catalog.strpos(private.plain_screened_line(l.line), private.plain_screened_line(n.name)) = 0
       GROUP BY l.head_id, l.release_id
       ORDER BY l.head_id
    LOOP
      UPDATE public.site_release_heads AS h
         SET status = 'withdrawn',
             release_id = NULL,
             path = NULL,
             withdrawal_cause = 'worker_restriction',
             head_revision = h.head_revision + 1,
             updated_at = pg_catalog.now()
       WHERE h.tenant_id = v_tenant
         AND h.id = v_head.head_id
         AND h.status = 'live'
         AND h.release_id = v_head.release_id
      RETURNING h.head_revision INTO v_revision;
      CONTINUE WHEN NOT FOUND;

      FOREACH v_party IN ARRAY v_head.parties LOOP
        INSERT INTO private.site_release_withdrawals
          (tenant_id, head_id, head_revision, party_id, release_id, basis)
        VALUES (v_tenant, v_head.head_id, v_revision, v_party, v_head.release_id, 'name');
      END LOOP;

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        v_tenant, NULL, 'site_release.withdrawn_on_rescreen', 'site_release_head', v_head.head_id::TEXT,
        (SELECT pg_catalog.jsonb_build_object(
                  'migration', '20270357366915',
                  'cause', h.withdrawal_cause,
                  'doc_kind', h.doc_kind,
                  'site_id', h.site_id,
                  'head_revision', h.head_revision
                )
           FROM public.site_release_heads AS h
          WHERE h.tenant_id = v_tenant AND h.id = v_head.head_id)
      );
    END LOOP;
  END LOOP;
END
$rescreen$;

COMMIT;
