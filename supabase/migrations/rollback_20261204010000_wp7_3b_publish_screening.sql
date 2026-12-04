\set ON_ERROR_STOP on
-- AL-2680 (WP7 pull request 3b, "Complete Web Studio publish name
-- screening"): standalone rollback for
-- 20261204010000_wp7_3b_publish_screening.sql.
--
-- Run it only once the admin app is back on a build that does not send
-- p_expected_release_id to withdraw_site_release, or while Web Studio
-- withdrawals are stopped: after this file, a build that sends that argument
-- cannot withdraw a release. Between the admin app's switch to that older
-- build and this file, the older build cannot withdraw either: the
-- six-argument withdraw commands it calls exist again only once this file
-- restores them. So stop withdrawals for the whole procedure, or run the two
-- steps together.
--
-- Not a migration: the runner applies only files named <14 digits>_<name>.sql,
-- and this file is never applied by it. An operator's last resort, only while
-- 20261204010000 is the newest migration applied, and only when no release
-- job and no preview rebuild is running and none can start: the coordinator
-- holds releases for its length. Run it as postgres by this command line,
-- never pasted into an interactive session:
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261204010000_wp7_3b_publish_screening.sql
-- The file also sets ON_ERROR_STOP itself: any refusal or error ends psql at
-- once with a non-zero status, and nothing after it runs.
--
-- What it does, in one transaction: restores the 20261202011100 definitions
-- and grants that 20261204010000 replaced (the name fold, the rich-text
-- walker, the link reader with its three-column answer, the address lines of
-- the name screen, the party withdrawal and its profile trigger, the request
-- and fulfil commands, the SECURITY DEFINER release text extractor, and the
-- six-argument withdraw commands with their grants), drops the functions
-- 20261204010000 added (private.site_release_reference_workers,
-- private.plain_link_text and the seven-argument withdraw commands), and
-- removes only version 20261204010000 from
-- supabase_migrations.schema_migrations so a future release applies it again.
--
-- What it keeps: no head row changes. Heads the re-screen withdrew stay
-- withdrawn (their causes, 'manual' and 'worker_restriction', are the ones
-- site_release_heads_withdrawal_cause_check already allows), and the
-- re-screen's audit rows stay. After this rollback, gate 18 is not met: no
-- pull request that lets anyone beyond signed-in staff read a release, head
-- or its media merges until 20261204010000 is applied again.
--
-- Refusals (before any change):
--   - 55P03 wp7_3b_screening_down_busy: a required table or the migration
--     ledger was held by another transaction on each of 40 NOWAIT tries.
--   - 55000 wp7_3b_screening_down_refused: a migration newer than
--     20261204010000 is recorded in supabase_migrations.schema_migrations.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

-- 0. Every lock at once or none, never waiting while holding one.
DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.site_release_heads IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.site_releases IN SHARE MODE NOWAIT;
      LOCK TABLE public.parties IN SHARE MODE NOWAIT;
      LOCK TABLE private.party_restricted IN SHARE MODE NOWAIT;
      LOCK TABLE public.profiles IN SHARE MODE NOWAIT;
      LOCK TABLE public.ministry_profile_revisions IN SHARE MODE NOWAIT;
      LOCK TABLE public.funds IN SHARE MODE NOWAIT;
      LOCK TABLE public.account_links IN SHARE MODE NOWAIT;
      LOCK TABLE public.missionaries IN SHARE MODE NOWAIT;
      LOCK TABLE public.publish_intents IN SHARE MODE NOWAIT;
      IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT';
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp7_3b_screening_down_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table or the migration ledger on each of 40 tries; no lock is held and nothing changed.',
                HINT = 'Run the rollback file again once no conflicting transaction is active.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

-- 1. Precondition refusal before any change.
DO $refuse$
DECLARE
  v_later TEXT;
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT pg_catalog.max(version) FROM supabase_migrations.schema_migrations WHERE version > ''20261204010000'''
      INTO v_later;
    IF v_later IS NOT NULL THEN
      RAISE EXCEPTION 'wp7_3b_screening_down_refused'
        USING ERRCODE = '55000',
              DETAIL = pg_catalog.format('A later migration is applied (%s); this rollback is only for 20261204010000 as the newest.', v_later);
    END IF;
  END IF;
END
$refuse$;

-- 2. The 20261202011100 definitions, text for text.
CREATE OR REPLACE FUNCTION private.fold_name_for_screening(p_text TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v TEXT;
BEGIN
  IF p_text IS NULL THEN
    RETURN '';
  END IF;
  v := pg_catalog.regexp_replace(
    p_text,
    E'[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]+',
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
  v := pg_catalog.regexp_replace(v, '[^[:alnum:]]+', ' ', 'g');
  RETURN pg_catalog.btrim(v);
END;
$$;

CREATE OR REPLACE FUNCTION private.walk_lexical_screened(p_node JSONB)
RETURNS TABLE (
  label_name TEXT,
  ord INTEGER,
  line TEXT
)
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_type TEXT;
  v_inline TEXT := '';
  v_folded TEXT;
  v_url TEXT;
  v_child JSONB;
BEGIN
  IF p_node IS NULL OR pg_catalog.jsonb_typeof(p_node) <> 'object' THEN
    RETURN;
  END IF;
  v_type := COALESCE(p_node->>'type', '');
  IF v_type = 'upload' THEN
    v_folded := private.fold_name_for_screening(p_node->>'alt');
    IF v_folded <> '' THEN
      label_name := 'image alt text';
      ord := 6;
      line := ' ' || v_folded || ' ';
      RETURN NEXT;
    END IF;
    RETURN;
  END IF;
  IF v_type IN ('link', 'autolink') THEN
    v_url := COALESCE(p_node->'fields'->>'url', p_node->>'url');
    IF NULLIF(v_url, '') IS NOT NULL THEN
      RETURN QUERY
        SELECT 'link address'::TEXT, 9::INTEGER, al.line
          FROM private.screened_address_lines(v_url) AS al(line);
    END IF;
  END IF;
  IF pg_catalog.jsonb_typeof(p_node->'children') = 'array' THEN
    IF v_type IN ('root', 'paragraph', 'heading', 'listitem', 'quote', 'tablecell', 'tableheader') THEN
      FOR v_child IN
        SELECT t.elem
          FROM pg_catalog.jsonb_array_elements(p_node->'children') WITH ORDINALITY AS t(elem, idx)
         ORDER BY t.idx
      LOOP
        v_inline := v_inline || private.lexical_inline_text(v_child);
      END LOOP;
      v_folded := private.fold_name_for_screening(v_inline);
      IF v_folded <> '' THEN
        label_name := 'page content';
        ord := 12;
        line := ' ' || v_folded || ' ';
        RETURN NEXT;
      END IF;
    END IF;
    FOR v_child IN
      SELECT t.elem
        FROM pg_catalog.jsonb_array_elements(p_node->'children') WITH ORDINALITY AS t(elem, idx)
       ORDER BY t.idx
    LOOP
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_lexical_screened(v_child) AS w;
    END LOOP;
  END IF;
END;
$$;

DROP FUNCTION private.extract_core_links_from_body(UUID, JSONB);
CREATE FUNCTION private.extract_core_links_from_body(
  p_tenant_id UUID,
  p_body JSONB
)
RETURNS TABLE (
  worker_ids UUID[],
  fund_ids UUID[],
  page_paths TEXT[]
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_workers UUID[] := '{}'::UUID[];
  v_funds UUID[] := '{}'::UUID[];
  v_paths TEXT[] := '{}'::TEXT[];
  v_href TEXT;
  v_after_scheme TEXT;
  v_authority TEXT;
  v_host TEXT;
  v_rest TEXT;
  v_no_frag TEXT;
  v_raw_path TEXT;
  v_raw_query TEXT;
  v_pair TEXT;
  v_eq_pos INTEGER;
  v_key TEXT;
  v_val TEXT;
  v_tok TEXT;
  v_segs TEXT[];
  v_clean_segs TEXT[];
  v_seg TEXT;
  v_slice TEXT[];
  v_slice_idx INTEGER;
  v_cand_id TEXT;
  v_page_segs TEXT[];
  v_page_path TEXT;
  v_uuid_re CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_locale_re CONSTANT TEXT := '^[a-z]{2}(-[a-z0-9]{2,8})?$';
BEGIN
  IF p_body IS NULL OR pg_catalog.jsonb_typeof(p_body) <> 'object' THEN
    RETURN QUERY SELECT '{}'::UUID[], '{}'::UUID[], '{}'::TEXT[];
    RETURN;
  END IF;

  FOR v_href IN
    WITH RECURSIVE nodes(val) AS (
      SELECT p_body
      UNION ALL
      SELECT CASE
        WHEN pg_catalog.jsonb_typeof(n.val) = 'object' THEN e.value
        WHEN pg_catalog.jsonb_typeof(n.val) = 'array' THEN a.elem
      END
      FROM nodes AS n
      LEFT JOIN LATERAL pg_catalog.jsonb_each(
        CASE WHEN pg_catalog.jsonb_typeof(n.val) = 'object' THEN n.val ELSE '{}'::JSONB END
      ) AS e(key, value) ON pg_catalog.jsonb_typeof(n.val) = 'object'
      LEFT JOIN LATERAL pg_catalog.jsonb_array_elements(
        CASE WHEN pg_catalog.jsonb_typeof(n.val) = 'array' THEN n.val ELSE '[]'::JSONB END
      ) AS a(elem) ON pg_catalog.jsonb_typeof(n.val) = 'array'
      WHERE pg_catalog.jsonb_typeof(n.val) IN ('object', 'array')
    )
    SELECT DISTINCT e.value
      FROM nodes AS n
      CROSS JOIN LATERAL pg_catalog.jsonb_each_text(n.val) AS e(key, value)
     WHERE pg_catalog.jsonb_typeof(n.val) = 'object'
       AND e.key IN ('primaryCtaHref', 'buttonHref', 'href', 'url')
       AND e.value IS NOT NULL
  LOOP
    v_href := pg_catalog.btrim(v_href);
    IF v_href = '' OR pg_catalog.left(v_href, 1) = '#' THEN
      CONTINUE;
    END IF;

    IF (v_href COLLATE "C") ~* '^https?://' THEN
      v_after_scheme := pg_catalog.regexp_replace(v_href, '^https?://', '', 'i');
      v_authority := pg_catalog.split_part(
        pg_catalog.split_part(
          pg_catalog.split_part(v_after_scheme, '/', 1),
          '?', 1
        ),
        '#', 1
      );
      v_host := pg_catalog.regexp_replace(v_authority, '^.*@', '');
      v_rest := pg_catalog.substr(v_after_scheme, pg_catalog.char_length(v_authority) + 1);
      IF v_rest = '' THEN
        v_rest := '/';
      END IF;
    ELSIF pg_catalog.left(v_href, 2) = '//' THEN
      v_after_scheme := pg_catalog.substr(v_href, 3);
      v_authority := pg_catalog.split_part(
        pg_catalog.split_part(
          pg_catalog.split_part(v_after_scheme, '/', 1),
          '?', 1
        ),
        '#', 1
      );
      v_host := pg_catalog.regexp_replace(v_authority, '^.*@', '');
      v_rest := pg_catalog.substr(v_after_scheme, pg_catalog.char_length(v_authority) + 1);
      IF v_rest = '' THEN
        v_rest := '/';
      END IF;
    ELSIF (v_href COLLATE "C") ~* '^[a-z][a-z0-9+.-]*:' THEN
      CONTINUE;
    ELSE
      v_host := NULL;
      v_rest := v_href;
    END IF;

    IF NOT private.is_core_publish_host(p_tenant_id, v_host) THEN
      CONTINUE;
    END IF;

    v_no_frag := pg_catalog.split_part(v_rest, '#', 1);
    v_raw_path := pg_catalog.split_part(v_no_frag, '?', 1);
    v_raw_query := CASE
      WHEN pg_catalog.strpos(v_no_frag, '?') > 0
        THEN pg_catalog.substr(v_no_frag, pg_catalog.strpos(v_no_frag, '?') + 1)
      ELSE ''
    END;

    IF v_raw_query <> '' THEN
      FOREACH v_pair IN ARRAY pg_catalog.string_to_array(v_raw_query, '&') LOOP
        v_eq_pos := pg_catalog.strpos(v_pair, '=');
        IF v_eq_pos <= 1 THEN
          CONTINUE;
        END IF;
        v_key := pg_catalog.lower(pg_catalog.btrim(pg_catalog.left(v_pair, v_eq_pos - 1)));
        v_val := pg_catalog.substr(v_pair, v_eq_pos + 1);
        v_val := pg_catalog.replace(v_val, '+', ' ');
        v_val := pg_catalog.regexp_replace(v_val, '%20', ' ', 'gi');
        v_val := pg_catalog.regexp_replace(v_val, '%2c', ',', 'gi');
        IF v_key = ANY (ARRAY[
          'missionary_id', 'workerid', 'missionaryid', 'worker_id',
          'assignmentid', 'assignment_id', 'ministry_assignment_id'
        ]) THEN
          FOREACH v_tok IN ARRAY pg_catalog.string_to_array(v_val, ',') LOOP
            v_tok := pg_catalog.lower(pg_catalog.btrim(v_tok));
            IF (v_tok COLLATE "C") ~ v_uuid_re THEN
              v_workers := v_workers || v_tok::UUID;
            END IF;
          END LOOP;
        ELSIF v_key = ANY (ARRAY['fund_id', 'fundid']) THEN
          FOREACH v_tok IN ARRAY pg_catalog.string_to_array(v_val, ',') LOOP
            v_tok := pg_catalog.lower(pg_catalog.btrim(v_tok));
            IF (v_tok COLLATE "C") ~ v_uuid_re THEN
              v_funds := v_funds || v_tok::UUID;
            END IF;
          END LOOP;
        END IF;
      END LOOP;
    END IF;

    v_clean_segs := '{}'::TEXT[];
    v_segs := pg_catalog.string_to_array(pg_catalog.btrim(v_raw_path, '/'), '/');
    IF v_segs IS NOT NULL THEN
      FOREACH v_seg IN ARRAY v_segs LOOP
        v_seg := pg_catalog.lower(
          pg_catalog.btrim(pg_catalog.regexp_replace(v_seg, '%20', ' ', 'gi'))
        );
        IF v_seg <> '' THEN
          v_clean_segs := v_clean_segs || v_seg;
        END IF;
      END LOOP;
    END IF;

    FOR v_slice_idx IN 1..3 LOOP
      IF v_slice_idx = 1 THEN
        v_slice := v_clean_segs;
      ELSIF v_slice_idx = 2 THEN
        IF pg_catalog.cardinality(v_clean_segs) >= 2
           AND ((v_clean_segs[1] COLLATE "C") ~ v_locale_re
                OR v_clean_segs[1] IN ('admin', 'missionary')) THEN
          v_slice := v_clean_segs[2:pg_catalog.cardinality(v_clean_segs)];
        ELSE
          CONTINUE;
        END IF;
      ELSE
        IF pg_catalog.cardinality(v_clean_segs) >= 3
           AND (
             ((v_clean_segs[1] COLLATE "C") ~ v_locale_re AND v_clean_segs[2] IN ('admin', 'missionary'))
             OR (v_clean_segs[1] IN ('admin', 'missionary') AND (v_clean_segs[2] COLLATE "C") ~ v_locale_re)
           ) THEN
          v_slice := v_clean_segs[3:pg_catalog.cardinality(v_clean_segs)];
        ELSE
          CONTINUE;
        END IF;
      END IF;

      IF pg_catalog.cardinality(v_slice) >= 2 THEN
        IF v_slice[1] IN ('workers', 'missionaries') THEN
          v_cand_id := v_slice[2];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] IN ('funds', 'projects') THEN
          v_cand_id := v_slice[2];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_funds := v_funds || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'care' AND v_slice[2] = 'directory' AND pg_catalog.cardinality(v_slice) >= 3 THEN
          v_cand_id := v_slice[3];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'api' AND v_slice[2] = 'missionaries' AND pg_catalog.cardinality(v_slice) >= 3 THEN
          v_cand_id := v_slice[3];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'api' AND v_slice[2] = 'admin' AND pg_catalog.cardinality(v_slice) >= 4
              AND v_slice[3] = 'workers' THEN
          v_cand_id := v_slice[4];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'api' AND v_slice[2] = 'admin' AND pg_catalog.cardinality(v_slice) >= 5
              AND v_slice[3] = 'member-care' AND v_slice[4] = 'directory' THEN
          v_cand_id := v_slice[5];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        END IF;
      END IF;
    END LOOP;

    v_page_segs := v_clean_segs;
    IF pg_catalog.cardinality(v_page_segs) >= 1
       AND (v_page_segs[1] COLLATE "C") ~ v_locale_re THEN
      v_page_segs := v_page_segs[2:pg_catalog.cardinality(v_page_segs)];
    END IF;
    IF pg_catalog.cardinality(v_page_segs) = 0
       OR (pg_catalog.cardinality(v_page_segs) = 1 AND v_page_segs[1] = 'home') THEN
      v_page_path := '/' COLLATE "C";
    ELSIF v_page_segs[1] NOT IN ('workers', 'missionaries', 'funds', 'projects', 'care') THEN
      v_page_path := private.normalize_site_page_path(
        pg_catalog.array_to_string(v_page_segs, '/')
      );
    ELSE
      v_page_path := NULL;
    END IF;
    IF v_page_path IS NOT NULL THEN
      v_paths := v_paths || v_page_path;
    END IF;
  END LOOP;

  RETURN QUERY
  SELECT
    COALESCE(
      (SELECT pg_catalog.array_agg(DISTINCT w ORDER BY w) FROM pg_catalog.unnest(v_workers) AS uw(w) WHERE w IS NOT NULL),
      '{}'::UUID[]
    ),
    COALESCE(
      (SELECT pg_catalog.array_agg(DISTINCT f ORDER BY f) FROM pg_catalog.unnest(v_funds) AS uf(f) WHERE f IS NOT NULL),
      '{}'::UUID[]
    ),
    COALESCE(
      (SELECT pg_catalog.array_agg(DISTINCT p ORDER BY p) FROM pg_catalog.unnest(v_paths) AS up(p) WHERE p IS NOT NULL),
      '{}'::TEXT[]
    );
END;
$$;

ALTER FUNCTION private.extract_core_links_from_body(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.extract_core_links_from_body(UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.extract_core_links_from_body(UUID, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.screened_address_lines(p_address TEXT)
RETURNS SETOF TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT ' ' || f.folded || ' '
    FROM (SELECT private.fold_name_for_screening(p_address) AS folded) AS f
   WHERE f.folded <> ''
  UNION
  SELECT '-' || s.seg || '-'
    FROM (
      SELECT private.web_address_segment_for_screening(raw_seg) AS seg
        FROM pg_catalog.regexp_split_to_table(
          pg_catalog.split_part(pg_catalog.split_part(COALESCE(p_address, ''), '#', 1), '?', 1),
          '/'
        ) AS raw_seg
    ) AS s
   WHERE s.seg <> '';
$$;


DROP FUNCTION private.plain_link_text(TEXT);

ALTER FUNCTION private.extract_release_screened_text(TEXT, JSONB) SECURITY DEFINER;
REVOKE EXECUTE ON FUNCTION private.extract_screened_entries(TEXT, TEXT, JSONB) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION private.walk_lexical_screened(JSONB) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION private.walk_screened_json(TEXT, INTEGER, TEXT, JSONB) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION private.lexical_inline_text(JSONB) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION private.screened_address_lines(TEXT) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION private.web_address_segment_for_screening(TEXT) FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_for_parties(
  p_tenant_id UUID,
  p_party_ids UUID[],
  p_include_structural BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_restricted_parties UUID[];
  v_workers UUID[];
  v_withheld_names TEXT[];
BEGIN
  IF p_tenant_id IS NULL OR p_party_ids IS NULL OR pg_catalog.cardinality(p_party_ids) = 0 THEN
    RETURN;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT p.id), '{}'::UUID[]),
         COALESCE(pg_catalog.array_agg(DISTINCT m.id), '{}'::UUID[])
    INTO v_restricted_parties, v_workers
    FROM public.parties AS p
    JOIN public.missionaries AS m
      ON m.tenant_id = p.tenant_id
     AND m.party_id = p.id
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
     AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'));

  IF pg_catalog.cardinality(v_workers) = 0 THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
  ) THEN
    RETURN;
  END IF;

  v_withheld_names := private.withheld_folded_names_for_parties(p_tenant_id, v_restricted_parties);
  IF NOT p_include_structural AND pg_catalog.cardinality(v_withheld_names) = 0 THEN
    RETURN;
  END IF;

  WITH direct_heads AS (
    SELECT h.id
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id
       AND h.status = 'live'
       AND (
         (p_include_structural AND r.referenced_worker_ids && v_workers)
         OR (
           pg_catalog.cardinality(v_withheld_names) > 0
           AND EXISTS (
             SELECT 1
               FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
              WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
           )
         )
       )
  ),
  linked_target_pages AS (
    SELECT h.site_id, h.locale, h.path
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id
       AND h.doc_kind = 'page'
       AND h.status = 'live'
       AND h.path IS NOT NULL
       AND (
         (
           p_include_structural
           AND (
             r.ministry_assignment_id = ANY (v_workers)
             OR (
               r.fund_id IS NOT NULL
               AND EXISTS (
                 SELECT 1
                   FROM public.funds AS f
                  WHERE f.tenant_id = p_tenant_id
                    AND f.id = r.fund_id
                    AND f.missionary_id = ANY (v_workers)
               )
             )
           )
         )
         OR (
           pg_catalog.cardinality(v_withheld_names) > 0
           AND EXISTS (
             SELECT 1
               FROM private.screened_address_lines(h.path) AS al(line)
               JOIN pg_catalog.unnest(v_withheld_names) AS wn(pat)
                 ON pg_catalog.strpos(al.line, wn.pat) > 0
           )
         )
       )
  ),
  withdrawn_heads AS (
    SELECT dh.id
      FROM direct_heads AS dh
    UNION
    SELECT h2.id
      FROM linked_target_pages AS ltp
      JOIN public.site_release_heads AS h2
        ON h2.tenant_id = p_tenant_id
       AND h2.site_id = ltp.site_id
       AND h2.locale = ltp.locale
       AND h2.status = 'live'
      JOIN public.site_releases AS r2
        ON r2.tenant_id = h2.tenant_id
       AND r2.id = h2.release_id
     WHERE ltp.path = ANY (r2.referenced_page_paths)
  )
  UPDATE public.site_release_heads AS h
     SET status = 'withdrawn',
         release_id = NULL,
         path = NULL,
         withdrawal_cause = 'worker_restriction',
         head_revision = h.head_revision + 1,
         updated_at = pg_catalog.now()
   WHERE h.id IN (SELECT w.id FROM withdrawn_heads AS w);

  UPDATE public.site_release_heads AS h
     SET path = NULL,
         updated_at = pg_catalog.now()
   WHERE h.tenant_id = p_tenant_id
     AND h.status = 'withdrawn'
     AND h.path IS NOT NULL
     AND (
       (
         pg_catalog.cardinality(v_withheld_names) > 0
         AND EXISTS (
           SELECT 1
             FROM private.screened_address_lines(h.path) AS al(line)
             JOIN pg_catalog.unnest(v_withheld_names) AS wn(pat)
               ON pg_catalog.strpos(al.line, wn.pat) > 0
         )
       )
       OR EXISTS (
         SELECT 1
           FROM public.site_releases AS r
          WHERE r.tenant_id = h.tenant_id
            AND r.site_id = h.site_id
            AND r.doc_kind = h.doc_kind
            AND r.doc_id = h.doc_id
            AND r.locale = h.locale
            AND (
              (p_include_structural AND r.referenced_worker_ids && v_workers)
              OR (
                pg_catalog.cardinality(v_withheld_names) > 0
                AND EXISTS (
                  SELECT 1
                    FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                   WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
                )
              )
            )
       )
     );
END;
$$;

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_on_profile_name()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row RECORD;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.full_name IS NOT DISTINCT FROM OLD.full_name
     AND NEW.display_name IS NOT DISTINCT FROM OLD.display_name
     AND NEW.first_name IS NOT DISTINCT FROM OLD.first_name
     AND NEW.last_name IS NOT DISTINCT FROM OLD.last_name THEN
    RETURN NULL;
  END IF;
  FOR v_row IN
    SELECT tenant_id, pg_catalog.array_agg(DISTINCT party_id) AS party_ids
      FROM (
        SELECT m.tenant_id, m.party_id
          FROM public.missionaries AS m
          JOIN public.parties AS p
            ON p.tenant_id = m.tenant_id
           AND p.id = m.party_id
         WHERE m.profile_id = NEW.id
           AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
        UNION
        SELECT al.tenant_id, al.party_id
          FROM public.account_links AS al
          JOIN public.parties AS p
            ON p.tenant_id = al.tenant_id
           AND p.id = al.party_id
         WHERE NEW.user_id IS NOT NULL
           AND al.user_id = NEW.user_id
           AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
      ) AS matched
     GROUP BY tenant_id
  LOOP
    PERFORM private.withdraw_site_releases_for_parties(v_row.tenant_id, v_row.party_ids, FALSE);
  END LOOP;
  RETURN NULL;
END;
$$;


DROP FUNCTION private.site_release_reference_workers(UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.request_site_publish(
  p_tenant_id UUID,
  p_site_id UUID,
  p_page_doc_id UUID,
  p_page_version_id UUID,
  p_page_slug TEXT,
  p_subject_kind TEXT,
  p_ministry_assignment_id UUID,
  p_fund_id UUID,
  p_referenced_worker_ids UUID[],
  p_referenced_fund_ids UUID[],
  p_navigation_doc_id UUID,
  p_navigation_updated_at TIMESTAMPTZ,
  p_reach TEXT,
  p_locale TEXT,
  p_navigation_referenced_worker_ids UUID[] DEFAULT '{}'::UUID[],
  p_navigation_referenced_fund_ids UUID[] DEFAULT '{}'::UUID[],
  p_page_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_navigation_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_page_body JSONB DEFAULT NULL,
  p_navigation_body JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_site_status TEXT;
  v_locale TEXT;
  v_org_default TEXT;
  v_resolved_reach TEXT;
  v_path TEXT;
  v_worker_ids UUID[];
  v_fund_ids UUID[];
  v_clean_page_funds UUID[];
  v_page_ref_paths TEXT[];
  v_page_path_targets RECORD;
  v_checked_workers UUID[];
  v_nav_worker_ids UUID[];
  v_nav_fund_ids UUID[];
  v_nav_clean_funds UUID[];
  v_nav_ref_paths TEXT[];
  v_nav_path_targets RECORD;
  v_nav_checked_workers UUID[];
  v_offending_fields TEXT[];
  v_expected_page_rev BIGINT;
  v_expected_nav_rev BIGINT;
  v_intent_id UUID;
  v_expires_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'web_studio.publish');

  IF p_site_id IS NULL THEN
    RAISE EXCEPTION 'Site is required' USING ERRCODE = '22023';
  END IF;

  SELECT s.status
    INTO v_site_status
    FROM public.sites AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = p_site_id
     FOR SHARE;
  IF NOT FOUND OR v_site_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Site is missing, foreign, or inactive'
      USING ERRCODE = '42501', HINT = 'site_unavailable';
  END IF;

  IF (p_page_doc_id IS NULL) <> (p_page_version_id IS NULL) THEN
    RAISE EXCEPTION 'Page document and version must be paired' USING ERRCODE = '22023';
  END IF;
  IF (p_navigation_doc_id IS NULL) <> (p_navigation_updated_at IS NULL) THEN
    RAISE EXCEPTION 'Navigation document and updatedAt must be paired' USING ERRCODE = '22023';
  END IF;
  IF p_page_doc_id IS NULL AND p_navigation_doc_id IS NULL THEN
    RAISE EXCEPTION 'Publish set must include a page, navigation, or both' USING ERRCODE = '22023';
  END IF;

  v_locale := COALESCE(NULLIF(pg_catalog.btrim(p_locale), ''), 'en');
  IF (v_locale COLLATE "C") !~ '^[a-z]{2}(-[a-z0-9]{2,8})*$' THEN
    RAISE EXCEPTION 'Invalid locale' USING ERRCODE = '22023';
  END IF;

  IF p_reach IS NOT NULL AND p_reach NOT IN ('listed', 'link_only') THEN
    RAISE EXCEPTION 'Unknown reach' USING ERRCODE = '22023';
  END IF;

  PERFORM p.id
    FROM public.parties AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.id IN (
       SELECT m.party_id
         FROM public.missionaries AS m
        WHERE m.tenant_id = v_ctx.tenant_id
          AND m.party_id IS NOT NULL
     )
   ORDER BY p.id
     FOR SHARE;

  IF p_navigation_doc_id IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_nav_ref_paths
      FROM pg_catalog.unnest(COALESCE(p_navigation_referenced_page_paths, '{}'::TEXT[])) AS u(p_item)
     WHERE p_item IS NOT NULL AND pg_catalog.btrim(p_item) <> '';
    SELECT t.worker_ids, t.fund_ids
      INTO v_nav_path_targets
      FROM private.resolve_referenced_page_targets(v_ctx.tenant_id, p_site_id, v_locale, v_nav_ref_paths) AS t;
    v_nav_worker_ids := COALESCE(p_navigation_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.worker_ids, '{}'::UUID[]);
    v_nav_fund_ids := COALESCE(p_navigation_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.fund_ids, '{}'::UUID[]);
  ELSE
    v_nav_ref_paths := '{}'::TEXT[];
    v_nav_worker_ids := '{}'::UUID[];
    v_nav_fund_ids := '{}'::UUID[];
  END IF;

  IF p_page_doc_id IS NOT NULL THEN
    IF p_reach IS NULL THEN
      SELECT d.default_reach
        INTO v_org_default
        FROM public.publication_reach_defaults AS d
       WHERE d.tenant_id = v_ctx.tenant_id;
      IF v_org_default IS NULL THEN
        RAISE EXCEPTION 'Choose a reach or set an organization default reach first'
          USING ERRCODE = '22023', HINT = 'reach_required';
      END IF;
      v_resolved_reach := v_org_default;
    ELSE
      v_resolved_reach := p_reach;
    END IF;

    v_path := private.normalize_site_page_path(p_page_slug);
    IF v_path IS NULL THEN
      RAISE EXCEPTION 'Page address is invalid or reserved'
        USING ERRCODE = '22023', HINT = 'invalid_page_path';
    END IF;

    IF p_subject_kind IS NULL OR p_subject_kind NOT IN ('standard', 'missionary', 'project') THEN
      RAISE EXCEPTION 'Unknown page family' USING ERRCODE = '22023';
    END IF;
    IF (p_subject_kind = 'missionary' AND (p_ministry_assignment_id IS NULL OR p_fund_id IS NOT NULL))
       OR (p_subject_kind = 'project' AND (p_fund_id IS NULL OR p_ministry_assignment_id IS NOT NULL))
       OR (p_subject_kind = 'standard' AND (p_ministry_assignment_id IS NOT NULL OR p_fund_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'Page subject does not match its family' USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_page_ref_paths
      FROM pg_catalog.unnest(COALESCE(p_page_referenced_page_paths, '{}'::TEXT[])) AS u(p_item)
     WHERE p_item IS NOT NULL
       AND pg_catalog.btrim(p_item) <> ''
       AND pg_catalog.lower(pg_catalog.btrim(p_item)) <> v_path;
    SELECT t.worker_ids, t.fund_ids
      INTO v_page_path_targets
      FROM private.resolve_referenced_page_targets(v_ctx.tenant_id, p_site_id, v_locale, v_page_ref_paths) AS t;

    v_worker_ids := COALESCE(p_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.worker_ids, '{}'::UUID[]);
    IF p_ministry_assignment_id IS NOT NULL THEN
      v_worker_ids := v_worker_ids || p_ministry_assignment_id;
    END IF;
    v_fund_ids := COALESCE(p_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.fund_ids, '{}'::UUID[]);
    IF p_fund_id IS NOT NULL THEN
      v_fund_ids := v_fund_ids || p_fund_id;
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_clean_page_funds
      FROM pg_catalog.unnest(v_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    IF p_navigation_doc_id IS NOT NULL AND v_path = ANY (v_nav_ref_paths) THEN
      v_nav_worker_ids := v_nav_worker_ids || v_worker_ids;
      v_nav_fund_ids := v_nav_fund_ids || v_clean_page_funds;
    END IF;

    IF p_navigation_doc_id IS NOT NULL THEN
      PERFORM p.id
        FROM public.parties AS p
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.id IN (
           SELECT m.party_id
             FROM public.missionaries AS m
            WHERE m.tenant_id = v_ctx.tenant_id
              AND m.party_id IS NOT NULL
              AND (
                m.id = ANY (v_worker_ids || v_nav_worker_ids)
                OR m.id IN (
                  SELECT f.missionary_id
                    FROM public.funds AS f
                   WHERE f.tenant_id = v_ctx.tenant_id
                     AND f.id = ANY (v_clean_page_funds || v_nav_fund_ids)
                     AND f.missionary_id IS NOT NULL
                )
              )
         )
       ORDER BY p.id
         FOR SHARE;
    END IF;

    v_checked_workers := private.check_publish_worker_safety(
      v_ctx.tenant_id,
      v_worker_ids,
      v_clean_page_funds,
      v_resolved_reach
    );

    IF pg_catalog.cardinality(v_checked_workers) > 0
       AND EXISTS (
         SELECT 1
           FROM public.missionaries AS m
           JOIN public.parties AS p
             ON p.tenant_id = m.tenant_id
            AND p.id = m.party_id
          WHERE m.tenant_id = v_ctx.tenant_id
            AND m.id = ANY (v_checked_workers)
            AND p.security_level IN ('restricted', 'high_risk')
       )
       AND EXISTS (
         SELECT 1
           FROM public.site_release_heads AS h
           JOIN public.site_releases AS r
             ON r.tenant_id = h.tenant_id
            AND r.id = h.release_id
          WHERE h.tenant_id = v_ctx.tenant_id
            AND h.site_id = p_site_id
            AND h.locale = v_locale
            AND h.status = 'live'
            AND r.reach = 'listed'
            AND v_path = ANY (r.referenced_page_paths)
            AND NOT (h.doc_kind = 'page' AND h.doc_id = p_page_doc_id)
       ) THEN
      RAISE EXCEPTION 'A live listed page or navigation already links to this address; update or withdraw it before publishing a restricted worker here'
        USING ERRCODE = '42501', HINT = 'worker_listed_restricted';
    END IF;

    SELECT COALESCE(
      (SELECT h.head_revision
         FROM public.site_release_heads AS h
        WHERE h.tenant_id = v_ctx.tenant_id
          AND h.site_id = p_site_id
          AND h.doc_kind = 'page'
          AND h.doc_id = p_page_doc_id
          AND h.locale = v_locale),
      0
    ) INTO v_expected_page_rev;
  ELSE
    v_resolved_reach := 'listed';
    v_path := NULL;
    v_checked_workers := '{}'::UUID[];
    v_clean_page_funds := '{}'::UUID[];
    v_page_ref_paths := '{}'::TEXT[];
    v_expected_page_rev := NULL;
  END IF;

  IF p_navigation_doc_id IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_nav_clean_funds
      FROM pg_catalog.unnest(v_nav_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    v_nav_checked_workers := private.check_publish_worker_safety(
      v_ctx.tenant_id,
      v_nav_worker_ids,
      v_nav_clean_funds,
      'listed'
    );

    SELECT COALESCE(
      (SELECT h.head_revision
         FROM public.site_release_heads AS h
        WHERE h.tenant_id = v_ctx.tenant_id
          AND h.site_id = p_site_id
          AND h.doc_kind = 'navigation'
          AND h.doc_id = p_navigation_doc_id
          AND h.locale = v_locale),
      0
    ) INTO v_expected_nav_rev;
  ELSE
    v_nav_checked_workers := '{}'::UUID[];
    v_nav_clean_funds := '{}'::UUID[];
    v_expected_nav_rev := NULL;
  END IF;

  v_offending_fields := private.screen_publish_withheld_names(
    v_ctx.tenant_id,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_page_slug ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_page_body ELSE NULL END,
    CASE WHEN p_navigation_doc_id IS NOT NULL THEN p_navigation_body ELSE NULL END
  );
  IF pg_catalog.cardinality(v_offending_fields) > 0 THEN
    RAISE EXCEPTION 'Cannot publish: withheld worker name found in %. Update those fields before publishing.',
      pg_catalog.array_to_string(v_offending_fields, ', ')
      USING ERRCODE = '42501', HINT = 'withheld_name_in_content';
  END IF;

  v_expires_at := pg_catalog.now() + INTERVAL '5 minutes';

  INSERT INTO public.publish_intents (
    tenant_id, site_id, requested_by, assignment_id,
    requested_reach, resolved_reach, locale,
    page_doc_id, page_version_id, page_path, expected_page_head_revision,
    subject_kind, ministry_assignment_id, fund_id,
    referenced_worker_ids, referenced_fund_ids, referenced_page_paths,
    navigation_doc_id, navigation_updated_at,
    navigation_referenced_worker_ids, navigation_referenced_fund_ids, navigation_referenced_page_paths,
    expected_nav_head_revision,
    expires_at
  )
  VALUES (
    v_ctx.tenant_id, p_site_id, v_ctx.actor_id, v_ctx.assignment_id,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_reach ELSE NULL END, v_resolved_reach, v_locale,
    p_page_doc_id, p_page_version_id, v_path, v_expected_page_rev,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_subject_kind ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_ministry_assignment_id ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_fund_id ELSE NULL END,
    v_checked_workers, v_clean_page_funds, v_page_ref_paths,
    p_navigation_doc_id, p_navigation_updated_at,
    v_nav_checked_workers, v_nav_clean_funds, v_nav_ref_paths,
    v_expected_nav_rev,
    v_expires_at
  )
  RETURNING id INTO v_intent_id;

  RETURN pg_catalog.jsonb_build_object(
    'intent_id', v_intent_id,
    'tenant_id', v_ctx.tenant_id,
    'site_id', p_site_id,
    'resolved_reach', v_resolved_reach,
    'locale', v_locale,
    'page_path', v_path,
    'expires_at', v_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.fulfil_site_publish(
  p_tenant_id UUID,
  p_intent_id UUID,
  p_page_doc_id UUID,
  p_page_version_id UUID,
  p_page_slug TEXT,
  p_page_body JSONB,
  p_page_media_asset_ids UUID[],
  p_page_referenced_worker_ids UUID[],
  p_page_referenced_fund_ids UUID[],
  p_navigation_doc_id UUID,
  p_navigation_updated_at TIMESTAMPTZ,
  p_navigation_body JSONB,
  p_content_digest TEXT,
  p_navigation_referenced_worker_ids UUID[] DEFAULT '{}'::UUID[],
  p_navigation_referenced_fund_ids UUID[] DEFAULT '{}'::UUID[],
  p_page_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_navigation_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_intent_peek RECORD;
  v_member RECORD;
  v_site_status TEXT;
  v_intent public.publish_intents%ROWTYPE;
  v_reach TEXT;
  v_path TEXT;
  v_page_body_links RECORD;
  v_page_ref_paths TEXT[];
  v_page_path_targets RECORD;
  v_worker_ids UUID[];
  v_fund_ids UUID[];
  v_clean_page_funds UUID[];
  v_checked_workers UUID[];
  v_nav_body_links RECORD;
  v_nav_ref_paths TEXT[];
  v_nav_path_targets RECORD;
  v_nav_worker_ids UUID[];
  v_nav_fund_ids UUID[];
  v_nav_clean_funds UUID[];
  v_nav_checked_workers UUID[];
  v_offending_fields TEXT[];
  v_clean_media UUID[];
  v_ready_media BIGINT;
  v_now TIMESTAMPTZ;
  v_nav_release_id UUID;
  v_page_release_id UUID;
  v_head RECORD;
  v_nav_rev BIGINT;
  v_page_rev BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_intent_id IS NULL THEN
    RAISE EXCEPTION 'Publish intent is required' USING ERRCODE = '22004';
  END IF;
  IF p_content_digest IS NULL OR (p_content_digest COLLATE "C") !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Valid SHA-256 content digest is required' USING ERRCODE = '22023';
  END IF;

  SELECT i.site_id, i.assignment_id, i.requested_by
    INTO v_intent_peek
    FROM public.publish_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_intent_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Publish intent not found' USING ERRCODE = 'P0002';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_member
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = v_intent_peek.assignment_id
     FOR SHARE;

  SELECT s.status
    INTO v_site_status
    FROM public.sites AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.id = v_intent_peek.site_id
     FOR SHARE;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;
  IF v_member.user_id IS DISTINCT FROM v_intent_peek.requested_by
     OR v_member.tenant_id IS DISTINCT FROM p_tenant_id
     OR v_member.is_active IS NOT TRUE
     OR v_member.revoked_at IS NOT NULL
     OR NOT ('web_studio.publish' = ANY (authz.assignment_capabilities(v_intent_peek.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: publishing assignment is no longer live or authorized'
      USING ERRCODE = '42501';
  END IF;
  IF v_site_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Site is not active' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_intent
    FROM public.publish_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_intent_id
     FOR UPDATE;

  IF v_intent.page_doc_id IS DISTINCT FROM p_page_doc_id
     OR v_intent.page_version_id IS DISTINCT FROM p_page_version_id
     OR v_intent.navigation_doc_id IS DISTINCT FROM p_navigation_doc_id
     OR v_intent.navigation_updated_at IS DISTINCT FROM p_navigation_updated_at THEN
    RAISE EXCEPTION 'Publish payload does not match intent pairs'
      USING ERRCODE = '22023', HINT = 'intent_pair_mismatch';
  END IF;

  IF v_intent.status = 'fulfilled' THEN
    IF v_intent.fulfil_digest = p_content_digest THEN
      SELECT
        pg_catalog.max(r.id::TEXT) FILTER (WHERE r.doc_kind = 'page')::UUID,
        pg_catalog.max(r.id::TEXT) FILTER (WHERE r.doc_kind = 'navigation')::UUID
        INTO v_page_release_id, v_nav_release_id
        FROM public.site_releases AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.intent_id = p_intent_id;
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'intent_id', p_intent_id,
        'site_id', v_intent.site_id,
        'page_release_id', v_page_release_id,
        'navigation_release_id', v_nav_release_id,
        'reach', v_intent.resolved_reach,
        'path', v_intent.page_path,
        'already_fulfilled', true
      );
    END IF;
    RAISE EXCEPTION 'Publish intent was already fulfilled with different content'
      USING ERRCODE = '22023', HINT = 'intent_already_fulfilled';
  END IF;

  v_now := pg_catalog.now();
  IF v_intent.expires_at <= v_now THEN
    RAISE EXCEPTION 'Publish intent has expired'
      USING ERRCODE = '22023', HINT = 'intent_expired';
  END IF;

  PERFORM p.id
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.id IN (
       SELECT m.party_id
         FROM public.missionaries AS m
        WHERE m.tenant_id = p_tenant_id
          AND m.party_id IS NOT NULL
     )
   ORDER BY p.id
     FOR SHARE;

  IF v_intent.navigation_doc_id IS NOT NULL THEN
    IF p_navigation_body IS NULL OR pg_catalog.jsonb_typeof(p_navigation_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Serialized navigation body is required' USING ERRCODE = '22023';
    END IF;
    SELECT l.worker_ids, l.fund_ids, l.page_paths
      INTO v_nav_body_links
      FROM private.extract_core_links_from_body(p_tenant_id, p_navigation_body) AS l;
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_nav_ref_paths
      FROM pg_catalog.unnest(
        COALESCE(v_intent.navigation_referenced_page_paths, '{}'::TEXT[])
        || COALESCE(p_navigation_referenced_page_paths, '{}'::TEXT[])
        || COALESCE(v_nav_body_links.page_paths, '{}'::TEXT[])
      ) AS u(p_item)
     WHERE p_item IS NOT NULL AND pg_catalog.btrim(p_item) <> '';
    SELECT t.worker_ids, t.fund_ids
      INTO v_nav_path_targets
      FROM private.resolve_referenced_page_targets(p_tenant_id, v_intent.site_id, v_intent.locale, v_nav_ref_paths) AS t;
    v_nav_worker_ids := COALESCE(v_intent.navigation_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(p_navigation_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_nav_body_links.worker_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.worker_ids, '{}'::UUID[]);
    v_nav_fund_ids := COALESCE(v_intent.navigation_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(p_navigation_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_nav_body_links.fund_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.fund_ids, '{}'::UUID[]);
  ELSE
    v_nav_ref_paths := '{}'::TEXT[];
    v_nav_worker_ids := '{}'::UUID[];
    v_nav_fund_ids := '{}'::UUID[];
  END IF;

  IF v_intent.page_doc_id IS NOT NULL THEN
    v_reach := v_intent.resolved_reach;

    v_path := private.normalize_site_page_path(p_page_slug);
    IF v_path IS NULL OR v_path IS DISTINCT FROM v_intent.page_path THEN
      RAISE EXCEPTION 'Page address is invalid, altered, or reserved'
        USING ERRCODE = '22023', HINT = 'invalid_page_path';
    END IF;

    IF p_page_body IS NULL OR pg_catalog.jsonb_typeof(p_page_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Serialized page body is required' USING ERRCODE = '22023';
    END IF;

    SELECT l.worker_ids, l.fund_ids, l.page_paths
      INTO v_page_body_links
      FROM private.extract_core_links_from_body(p_tenant_id, p_page_body) AS l;
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_page_ref_paths
      FROM pg_catalog.unnest(
        COALESCE(v_intent.referenced_page_paths, '{}'::TEXT[])
        || COALESCE(p_page_referenced_page_paths, '{}'::TEXT[])
        || COALESCE(v_page_body_links.page_paths, '{}'::TEXT[])
      ) AS u(p_item)
     WHERE p_item IS NOT NULL
       AND pg_catalog.btrim(p_item) <> ''
       AND pg_catalog.lower(pg_catalog.btrim(p_item)) <> v_path;
    SELECT t.worker_ids, t.fund_ids
      INTO v_page_path_targets
      FROM private.resolve_referenced_page_targets(p_tenant_id, v_intent.site_id, v_intent.locale, v_page_ref_paths) AS t;

    v_worker_ids := COALESCE(v_intent.referenced_worker_ids, '{}'::UUID[])
      || COALESCE(p_page_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_page_body_links.worker_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.worker_ids, '{}'::UUID[]);
    IF v_intent.ministry_assignment_id IS NOT NULL THEN
      v_worker_ids := v_worker_ids || v_intent.ministry_assignment_id;
    END IF;
    v_fund_ids := COALESCE(v_intent.referenced_fund_ids, '{}'::UUID[])
      || COALESCE(p_page_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_page_body_links.fund_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.fund_ids, '{}'::UUID[]);
    IF v_intent.fund_id IS NOT NULL THEN
      v_fund_ids := v_fund_ids || v_intent.fund_id;
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_clean_page_funds
      FROM pg_catalog.unnest(v_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    IF v_intent.navigation_doc_id IS NOT NULL AND v_path = ANY (v_nav_ref_paths) THEN
      v_nav_worker_ids := v_nav_worker_ids || v_worker_ids;
      v_nav_fund_ids := v_nav_fund_ids || v_clean_page_funds;
    END IF;

    IF v_intent.navigation_doc_id IS NOT NULL THEN
      PERFORM p.id
        FROM public.parties AS p
       WHERE p.tenant_id = p_tenant_id
         AND p.id IN (
           SELECT m.party_id
             FROM public.missionaries AS m
            WHERE m.tenant_id = p_tenant_id
              AND m.party_id IS NOT NULL
              AND (
                m.id = ANY (v_worker_ids || v_nav_worker_ids)
                OR m.id IN (
                  SELECT f.missionary_id
                    FROM public.funds AS f
                   WHERE f.tenant_id = p_tenant_id
                     AND f.id = ANY (v_clean_page_funds || v_nav_fund_ids)
                     AND f.missionary_id IS NOT NULL
                )
              )
         )
       ORDER BY p.id
         FOR SHARE;
    END IF;

    v_checked_workers := private.check_publish_worker_safety(
      p_tenant_id,
      v_worker_ids,
      v_clean_page_funds,
      v_reach
    );

    IF pg_catalog.cardinality(v_checked_workers) > 0
       AND EXISTS (
         SELECT 1
           FROM public.missionaries AS m
           JOIN public.parties AS p
             ON p.tenant_id = m.tenant_id
            AND p.id = m.party_id
          WHERE m.tenant_id = p_tenant_id
            AND m.id = ANY (v_checked_workers)
            AND p.security_level IN ('restricted', 'high_risk')
       )
       AND EXISTS (
         SELECT 1
           FROM public.site_release_heads AS h
           JOIN public.site_releases AS r
             ON r.tenant_id = h.tenant_id
            AND r.id = h.release_id
          WHERE h.tenant_id = p_tenant_id
            AND h.site_id = v_intent.site_id
            AND h.locale = v_intent.locale
            AND h.status = 'live'
            AND r.reach = 'listed'
            AND v_path = ANY (r.referenced_page_paths)
            AND NOT (h.doc_kind = 'page' AND h.doc_id = v_intent.page_doc_id)
       ) THEN
      RAISE EXCEPTION 'A live listed page or navigation already links to this address; update or withdraw it before publishing a restricted worker here'
        USING ERRCODE = '42501', HINT = 'worker_listed_restricted';
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT a_id ORDER BY a_id), '{}'::UUID[])
      INTO v_clean_media
      FROM pg_catalog.unnest(COALESCE(p_page_media_asset_ids, '{}'::UUID[])) AS u(a_id)
     WHERE a_id IS NOT NULL;

    IF pg_catalog.cardinality(v_clean_media) > 0 THEN
      SELECT pg_catalog.count(*)
        INTO v_ready_media
        FROM (
          SELECT a.id
            FROM public.media_assets AS a
           WHERE a.tenant_id = p_tenant_id
             AND a.id = ANY (v_clean_media)
             AND a.status = 'ready'
             AND NOT EXISTS (
               SELECT 1
                 FROM public.ministry_media_uploads AS u
                WHERE u.tenant_id = a.tenant_id
                  AND u.asset_id = a.id
             )
           ORDER BY a.id
             FOR SHARE
        ) AS checked_media;
      IF v_ready_media <> pg_catalog.cardinality(v_clean_media) THEN
        RAISE EXCEPTION 'Referenced media asset is missing, foreign, or unavailable'
          USING ERRCODE = '42501', HINT = 'media_asset_unavailable';
      END IF;
    END IF;
  ELSE
    v_reach := 'listed';
    v_path := NULL;
    v_checked_workers := '{}'::UUID[];
    v_clean_page_funds := '{}'::UUID[];
    v_page_ref_paths := '{}'::TEXT[];
    v_clean_media := '{}'::UUID[];
  END IF;

  IF v_intent.navigation_doc_id IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_nav_clean_funds
      FROM pg_catalog.unnest(v_nav_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    v_nav_checked_workers := private.check_publish_worker_safety(
      p_tenant_id,
      v_nav_worker_ids,
      v_nav_clean_funds,
      'listed'
    );
  ELSE
    v_nav_checked_workers := '{}'::UUID[];
    v_nav_clean_funds := '{}'::UUID[];
  END IF;

  v_offending_fields := private.screen_publish_withheld_names(
    p_tenant_id,
    CASE WHEN v_intent.page_doc_id IS NOT NULL THEN p_page_slug ELSE NULL END,
    CASE WHEN v_intent.page_doc_id IS NOT NULL THEN p_page_body ELSE NULL END,
    CASE WHEN v_intent.navigation_doc_id IS NOT NULL THEN p_navigation_body ELSE NULL END
  );
  IF pg_catalog.cardinality(v_offending_fields) > 0 THEN
    RAISE EXCEPTION 'Cannot publish: withheld worker name found in %. Update those fields before publishing.',
      pg_catalog.array_to_string(v_offending_fields, ', ')
      USING ERRCODE = '42501', HINT = 'withheld_name_in_content';
  END IF;

  UPDATE public.publish_intents
     SET status = 'fulfilled',
         fulfilled_at = v_now,
         fulfil_digest = p_content_digest
   WHERE tenant_id = p_tenant_id
     AND id = p_intent_id;

  IF v_intent.navigation_doc_id IS NOT NULL THEN
    INSERT INTO public.site_releases (
      tenant_id, site_id, intent_id, doc_kind, doc_id,
      doc_version_id, doc_updated_at, locale, path,
      subject_kind, ministry_assignment_id, fund_id, referenced_worker_ids, referenced_fund_ids, referenced_page_paths,
      reach, content_digest, body, screened_text,
      published_by, published_by_assignment_id, published_at
    )
    VALUES (
      p_tenant_id, v_intent.site_id, p_intent_id, 'navigation', v_intent.navigation_doc_id,
      NULL, v_intent.navigation_updated_at, v_intent.locale, NULL,
      NULL, NULL, NULL, v_nav_checked_workers, v_nav_clean_funds, v_nav_ref_paths,
      'listed', p_content_digest, p_navigation_body,
      private.extract_release_screened_text(NULL, p_navigation_body),
      v_intent.requested_by, v_intent.assignment_id, v_now
    )
    RETURNING id INTO v_nav_release_id;

    SELECT h.id, h.head_revision
      INTO v_head
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.site_id = v_intent.site_id
       AND h.doc_kind = 'navigation'
       AND h.doc_id = v_intent.navigation_doc_id
       AND h.locale = v_intent.locale
       FOR UPDATE;
    IF FOUND THEN
      IF v_head.head_revision IS DISTINCT FROM v_intent.expected_nav_head_revision THEN
        RAISE EXCEPTION 'Navigation head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      UPDATE public.site_release_heads
         SET release_id = v_nav_release_id,
             status = 'live',
             withdrawal_cause = NULL,
             head_revision = head_revision + 1,
             updated_at = v_now
       WHERE id = v_head.id
      RETURNING head_revision INTO v_nav_rev;
    ELSE
      IF v_intent.expected_nav_head_revision <> 0 THEN
        RAISE EXCEPTION 'Navigation head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      INSERT INTO public.site_release_heads (
        tenant_id, site_id, doc_kind, doc_id, locale, path,
        release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'navigation', v_intent.navigation_doc_id, v_intent.locale, NULL,
        v_nav_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_nav_rev;
    END IF;
  END IF;

  IF v_intent.page_doc_id IS NOT NULL THEN
    INSERT INTO public.site_releases (
      tenant_id, site_id, intent_id, doc_kind, doc_id,
      doc_version_id, doc_updated_at, locale, path,
      subject_kind, ministry_assignment_id, fund_id, referenced_worker_ids, referenced_fund_ids, referenced_page_paths,
      reach, content_digest, body, screened_text,
      published_by, published_by_assignment_id, published_at
    )
    VALUES (
      p_tenant_id, v_intent.site_id, p_intent_id, 'page', v_intent.page_doc_id,
      v_intent.page_version_id, NULL, v_intent.locale, v_path,
      v_intent.subject_kind, v_intent.ministry_assignment_id, v_intent.fund_id, v_checked_workers, v_clean_page_funds, v_page_ref_paths,
      v_reach, p_content_digest, p_page_body,
      private.extract_release_screened_text(v_path, p_page_body),
      v_intent.requested_by, v_intent.assignment_id, v_now
    )
    RETURNING id INTO v_page_release_id;

    IF pg_catalog.cardinality(v_clean_media) > 0 THEN
      INSERT INTO public.media_uses (tenant_id, asset_id, release_id, created_by)
      SELECT p_tenant_id, u.a_id, v_page_release_id, v_intent.requested_by
        FROM pg_catalog.unnest(v_clean_media) AS u(a_id);
    END IF;

    SELECT h.id, h.head_revision
      INTO v_head
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.site_id = v_intent.site_id
       AND h.doc_kind = 'page'
       AND h.doc_id = v_intent.page_doc_id
       AND h.locale = v_intent.locale
       FOR UPDATE;
    IF FOUND THEN
      IF v_head.head_revision IS DISTINCT FROM v_intent.expected_page_head_revision THEN
        RAISE EXCEPTION 'Page head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      UPDATE public.site_release_heads
         SET path = v_path,
             release_id = v_page_release_id,
             status = 'live',
             withdrawal_cause = NULL,
             head_revision = head_revision + 1,
             updated_at = v_now
       WHERE id = v_head.id
      RETURNING head_revision INTO v_page_rev;
    ELSE
      IF v_intent.expected_page_head_revision <> 0 THEN
        RAISE EXCEPTION 'Page head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      INSERT INTO public.site_release_heads (
        tenant_id, site_id, doc_kind, doc_id, locale, path,
        release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'page', v_intent.page_doc_id, v_intent.locale, v_path,
        v_page_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_page_rev;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_intent.requested_by,
    'site_release.published',
    'site',
    v_intent.site_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_intent.assignment_id,
      'intent_id', p_intent_id,
      'page_release_id', v_page_release_id,
      'navigation_release_id', v_nav_release_id,
      'reach', v_reach,
      'locale', v_intent.locale
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'intent_id', p_intent_id,
    'site_id', v_intent.site_id,
    'page_release_id', v_page_release_id,
    'navigation_release_id', v_nav_release_id,
    'page_head_revision', v_page_rev,
    'navigation_head_revision', v_nav_rev,
    'reach', v_reach,
    'path', v_path,
    'already_fulfilled', false
  );
END;
$$;


DROP FUNCTION tenant_guard.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID);

CREATE FUNCTION tenant_guard.withdraw_site_release(
  p_tenant_id UUID,
  p_site_id UUID,
  p_doc_kind TEXT,
  p_doc_id UUID,
  p_locale TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_locale TEXT;
  v_head RECORD;
  v_now TIMESTAMPTZ;
  v_new_rev BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'web_studio.publish');

  IF p_site_id IS NULL OR p_doc_id IS NULL OR p_doc_kind NOT IN ('page', 'navigation') THEN
    RAISE EXCEPTION 'Site, document kind, and document ID are required' USING ERRCODE = '22023';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of at most 500 characters is required' USING ERRCODE = '22023';
  END IF;
  v_locale := COALESCE(NULLIF(pg_catalog.btrim(p_locale), ''), 'en');

  PERFORM 1
    FROM public.sites AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = p_site_id
     FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Site not found in this organization' USING ERRCODE = '42501';
  END IF;

  SELECT h.id, h.status, h.release_id, h.head_revision
    INTO v_head
    FROM public.site_release_heads AS h
   WHERE h.tenant_id = v_ctx.tenant_id
     AND h.site_id = p_site_id
     AND h.doc_kind = p_doc_kind
     AND h.doc_id = p_doc_id
     AND h.locale = v_locale
     FOR UPDATE;
  IF NOT FOUND OR v_head.status IS DISTINCT FROM 'live' THEN
    RAISE EXCEPTION 'No live release to withdraw' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.site_release_heads
     SET status = 'withdrawn',
         release_id = NULL,
         withdrawal_cause = 'manual',
         head_revision = head_revision + 1,
         updated_at = v_now
   WHERE id = v_head.id
  RETURNING head_revision INTO v_new_rev;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'site_release.withdrawn',
    'site_release_head',
    v_head.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'site_id', p_site_id,
      'doc_kind', p_doc_kind,
      'doc_id', p_doc_id,
      'locale', v_locale,
      'withdrawn_release_id', v_head.release_id,
      'head_revision', v_new_rev,
      'reason', v_reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'head_id', v_head.id,
    'withdrawn_release_id', v_head.release_id,
    'head_revision', v_new_rev,
    'status', 'withdrawn'
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID);

CREATE FUNCTION public.withdraw_site_release(
  p_tenant_id UUID,
  p_site_id UUID,
  p_doc_kind TEXT,
  p_doc_id UUID,
  p_locale TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.withdraw_site_release(
    p_tenant_id, p_site_id, p_doc_kind, p_doc_id, p_locale, p_reason
  );
$$;
ALTER FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) TO authenticated;

-- 3. Remove only this version from the migration ledger, in the same
-- transaction.
DO $ledger$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM supabase_migrations.schema_migrations WHERE version = ''20261204010000''';
  END IF;
END
$ledger$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
