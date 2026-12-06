-- Migration 20261223050000.
-- Re-screen live heads once under the existing publication lock. The three
-- replacement functions retain their owners, security modes and execute ACLs.
-- Existing app builds keep using the same entry points. Publication now rejects
-- the exact index slug, including intents fulfilled by an older build. Draft
-- documents and immutable releases are retained. The upgrade withdraws live
-- index Pages and existing links to index whose new home target fails screening.
-- Deployment: the head check needs ACCESS EXCLUSIVE on site_release_heads for
-- the cleanup, count and validation; lock_timeout bounds acquisition.
-- Rollback in one transaction: drop site_release_heads_index_reserved, restore
-- normalize_site_page_path from 20261213020000, and restore extract_core_links_from_body
-- and withdraw_site_releases_for_parties from 20261204010000. Withdrawn heads
-- stay withdrawn. Editors may rename and publish their documents again.
-- private.site_release_reference_workers(UUID, UUID) remains available for rollback.
BEGIN;
SET LOCAL lock_timeout = '5s';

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

  PERFORM p.id
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
   ORDER BY p.id
     FOR NO KEY UPDATE;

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

  PERFORM prof.id
    FROM public.profiles AS prof
   WHERE prof.id IN (
           SELECT m.profile_id
             FROM public.missionaries AS m
            WHERE m.tenant_id = p_tenant_id
              AND m.party_id = ANY (v_restricted_parties)
              AND m.profile_id IS NOT NULL
         )
      OR prof.user_id IN (
           SELECT al.user_id
             FROM public.account_links AS al
            WHERE al.tenant_id = p_tenant_id
              AND al.party_id = ANY (v_restricted_parties)
              AND al.user_id IS NOT NULL
         )
   ORDER BY prof.id
     FOR SHARE;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('site_publish_screen:' || p_tenant_id::TEXT, 0)
  );

  IF NOT EXISTS (
    SELECT 1
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
  ) THEN
    RETURN;
  END IF;

  WITH withheld AS MATERIALIZED (
    SELECT private.withheld_folded_names_for_parties(p_tenant_id, NULL) AS names
  ),
  live AS MATERIALIZED (
    SELECT h.id AS head_id, h.release_id, h.site_id, h.locale, h.doc_kind,
           h.path AS live_path, COALESCE(r.path, h.path) AS screened_path,
           r.body, r.reach, r.ministry_assignment_id, r.fund_id
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id AND h.status = 'live'
  ),
  links AS MATERIALIZED (
    SELECT l.head_id, l.site_id, l.locale, x.worker_ids, x.fund_ids, x.page_paths,
           pg_catalog.cardinality(x.unreadable_links) > 0 AS unreadable
      FROM live AS l
     CROSS JOIN LATERAL private.extract_core_links_from_body(p_tenant_id, l.body) AS x
  ),
  -- Resolve one-hop page links against the same pre-withdrawal head snapshot.
  targets AS MATERIALIZED (
    SELECT link.head_id, page.ministry_assignment_id, page.fund_id
      FROM links AS link
     CROSS JOIN LATERAL pg_catalog.unnest(link.page_paths) AS ref(path)
      JOIN live AS page ON page.site_id = link.site_id AND page.locale = link.locale
                       AND page.doc_kind = 'page' AND page.live_path = ref.path
  ),
  funds AS (
    SELECT head_id, fund_id FROM live WHERE fund_id IS NOT NULL
    UNION ALL
    SELECT link.head_id, f.id FROM links AS link CROSS JOIN LATERAL pg_catalog.unnest(link.fund_ids) AS f(id)
    UNION ALL
    SELECT head_id, fund_id FROM targets WHERE fund_id IS NOT NULL
  ),
  workers AS (
    SELECT head_id, ministry_assignment_id AS worker_id FROM live WHERE ministry_assignment_id IS NOT NULL
    UNION ALL
    SELECT link.head_id, w.id FROM links AS link CROSS JOIN LATERAL pg_catalog.unnest(link.worker_ids) AS w(id)
    UNION ALL
    SELECT head_id, ministry_assignment_id FROM targets WHERE ministry_assignment_id IS NOT NULL
    UNION ALL
    SELECT ref.head_id, f.missionary_id FROM funds AS ref
      JOIN public.funds AS f ON f.tenant_id = p_tenant_id AND f.id = ref.fund_id
     WHERE f.missionary_id IS NOT NULL
  ),
  unsafe_workers AS MATERIALIZED (
    SELECT DISTINCT w.head_id
      FROM workers AS w
      JOIN live AS l ON l.head_id = w.head_id
      LEFT JOIN public.missionaries AS m ON m.tenant_id = p_tenant_id AND m.id = w.worker_id
      LEFT JOIN public.parties AS p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
     WHERE (p_include_structural AND w.worker_id = ANY(v_workers))
        OR p.do_not_publish IS TRUE
        OR ((l.doc_kind = 'navigation' OR l.reach = 'listed') AND p.security_level IN ('restricted', 'high_risk'))
  ),
  judged AS MATERIALIZED (
    SELECT l.head_id, l.release_id, link.unreadable
      FROM live AS l
      JOIN links AS link ON link.head_id = l.head_id
      LEFT JOIN unsafe_workers AS unsafe ON unsafe.head_id = l.head_id
     CROSS JOIN withheld
     WHERE link.unreadable OR unsafe.head_id IS NOT NULL
        OR (pg_catalog.cardinality(withheld.names) > 0 AND EXISTS (
             SELECT 1
               FROM private.extract_screened_entries(l.doc_kind,
                      CASE WHEN l.doc_kind = 'page' THEN l.screened_path END, l.body) AS entry
               JOIN pg_catalog.unnest(withheld.names) AS wn(pat)
                 ON pg_catalog.strpos(entry.line, wn.pat) > 0
           ))
  )
  UPDATE public.site_release_heads AS h
     SET status = 'withdrawn',
         release_id = NULL,
         path = NULL,
         withdrawal_cause = CASE WHEN j.unreadable THEN 'manual' ELSE 'worker_restriction' END,
         head_revision = h.head_revision + 1,
         updated_at = pg_catalog.now()
    FROM judged AS j
   WHERE h.tenant_id = p_tenant_id
     AND h.id = j.head_id
     AND h.status = 'live'
     AND h.release_id = j.release_id;

  v_withheld_names := private.withheld_folded_names_for_parties(p_tenant_id, v_restricted_parties);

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

-- Capture individual links before changing either parser. A body can contain
-- both a real home link and an encoded index spelling that never becomes home.
LOCK TABLE public.site_release_heads IN ACCESS EXCLUSIVE MODE;
CREATE TEMP TABLE pg_temp.rescreen_index_candidates ON COMMIT DROP AS
WITH unsafe_homes AS MATERIALIZED (
  SELECT home.tenant_id, home.site_id, home.locale, reach.value AS reach
    FROM public.site_release_heads AS home
    JOIN public.site_releases AS r ON r.tenant_id = home.tenant_id AND r.id = home.release_id
    LEFT JOIN public.funds AS f ON f.tenant_id = r.tenant_id AND f.id = r.fund_id
                               AND f.system_purpose IS NULL
   CROSS JOIN (VALUES ('listed'), ('link_only')) AS reach(value)
   WHERE home.doc_kind = 'page' AND home.status = 'live' AND home.path = '/'
     AND (r.fund_id IS NOT NULL OR r.ministry_assignment_id IS NOT NULL)
     -- Publication checks the fund's existence and its worker. Public giving
     -- visibility is a separate admission rule, so pass only the worker here.
     AND ((r.fund_id IS NOT NULL AND f.id IS NULL) OR NOT private.site_release_servable(
       home.tenant_id, ARRAY[COALESCE(r.ministry_assignment_id, f.missionary_id)],
       '{}'::uuid[], reach.value))
)
SELECT DISTINCT h.tenant_id, h.id AS head_id, h.release_id, link.value AS href
  FROM unsafe_homes AS home
  JOIN public.site_release_heads AS h USING (tenant_id, site_id, locale)
  JOIN public.site_releases AS r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
 CROSS JOIN LATERAL pg_catalog.jsonb_path_query(r.body,
   'strict $.** ? (@.type() == "object").keyvalue() ? (@.key == "primaryCtaHref" || @.key == "buttonHref" || @.key == "href" || @.key == "url").value') AS link(value)
 CROSS JOIN LATERAL private.extract_core_links_from_body(h.tenant_id,
   pg_catalog.jsonb_build_object('href', link.value)) AS old
 WHERE h.status = 'live' AND home.reach = CASE WHEN h.doc_kind = 'navigation' THEN 'listed' ELSE r.reach END
   AND (h.doc_kind <> 'page' OR h.path NOT IN ('/', '/index'))
   AND '/index' = ANY(old.page_paths);

CREATE OR REPLACE FUNCTION private.normalize_site_page_path(p_slug TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_segments TEXT[];
  v_seg TEXT;
  v_first TEXT;
BEGIN
  IF p_slug IS NULL
     OR p_slug IN ('', 'index')
     OR pg_catalog.octet_length(p_slug) > 200 THEN
    RETURN NULL;
  END IF;
  IF p_slug = 'home' THEN
    RETURN '/' COLLATE "C";
  END IF;
  IF pg_catalog.left(p_slug, 1) = '/' OR pg_catalog.right(p_slug, 1) = '/' THEN
    RETURN NULL;
  END IF;
  v_segments := pg_catalog.string_to_array(p_slug, '/');
  IF pg_catalog.cardinality(v_segments) < 1 OR pg_catalog.cardinality(v_segments) > 10 THEN
    RETURN NULL;
  END IF;
  FOREACH v_seg IN ARRAY v_segments LOOP
    IF v_seg IS NULL
       OR pg_catalog.char_length(v_seg) < 1
       OR pg_catalog.char_length(v_seg) > 80
       OR (v_seg COLLATE "C") !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN
      RETURN NULL;
    END IF;
  END LOOP;
  v_first := v_segments[1];
  IF v_first = ANY (ARRAY[
       '_next', 'admin', 'api', 'auth', 'care', 'checkout', 'cookies',
       'donate', 'donor-dashboard', 'forgot-password', 'funds', 'give',
       'help', 'home', 'invite', 'lang', 'login', 'maplibre', 'missionaries',
       'missionary', 'no-access', 'privacy', 'projects', 'register', 'sign',
       'terms', 'web-studio', 'workers'
     ]) THEN
    RETURN NULL;
  END IF;
  RETURN ('/' || p_slug) COLLATE "C";
END;
$$;

CREATE OR REPLACE FUNCTION private.extract_core_links_from_body(
  p_tenant_id UUID,
  p_body JSONB
)
RETURNS TABLE (
  worker_ids UUID[],
  fund_ids UUID[],
  page_paths TEXT[],
  unreadable_links TEXT[]
)
LANGUAGE plpgsql
STABLE
ROWS 1
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_workers UUID[] := '{}'::UUID[];
  v_funds UUID[] := '{}'::UUID[];
  v_paths TEXT[] := '{}'::TEXT[];
  v_unreadable TEXT[] := '{}'::TEXT[];
  v_written TEXT;
  v_href TEXT;
  v_cut INTEGER;
  v_scheme TEXT;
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
  v_reading INTEGER;
  v_page_segs TEXT[];
  v_page_path TEXT;
  v_uuid_re CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_locale_re CONSTANT TEXT := '^[a-z]{2}(-[a-z0-9]{2,8})?$';
  v_page_seg_re CONSTANT TEXT := '^[a-z0-9]+(-[a-z0-9]+)*$';
  v_space_edges CONSTANT TEXT := E'^[\\t\\n\\u000b\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+|[\\t\\n\\u000b\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+$';
BEGIN
  IF p_body IS NULL OR pg_catalog.jsonb_typeof(p_body) <> 'object' THEN
    RETURN QUERY SELECT '{}'::UUID[], '{}'::UUID[], '{}'::TEXT[], '{}'::TEXT[];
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
    v_written := v_href;
    v_href := pg_catalog.regexp_replace(v_href, E'[\\t\\n\\r]+', '', 'g');
    v_href := pg_catalog.regexp_replace(v_href, E'^[\\u0001-\\u0020]+|[\\u0001-\\u0020]+$', '', 'g');
    IF v_href = '' OR pg_catalog.left(v_href, 1) = '#' THEN
      CONTINUE;
    END IF;

    v_cut := pg_catalog.char_length(pg_catalog.substring(v_href, '^[^?#]*'));
    v_href := pg_catalog.replace(pg_catalog.left(v_href, v_cut), E'\\', '/')
      || pg_catalog.substr(v_href, v_cut + 1);

    v_scheme := pg_catalog.lower(pg_catalog.substring(v_href COLLATE "C", '^([A-Za-z][A-Za-z0-9+.-]*):'));
    v_host := NULL;
    v_authority := NULL;
    IF v_scheme IS NOT NULL THEN
      v_after_scheme := pg_catalog.substr(v_href, pg_catalog.char_length(v_scheme) + 2);
      IF v_scheme = 'https' AND pg_catalog.left(v_after_scheme, 2) <> '//' THEN
        v_rest := v_after_scheme;
      ELSIF v_scheme IN ('http', 'https') THEN
        v_authority := pg_catalog.ltrim(v_after_scheme, '/');
      ELSE
        CONTINUE;
      END IF;
    ELSIF pg_catalog.left(v_href, 2) = '//' THEN
      v_authority := pg_catalog.ltrim(v_href, '/');
    ELSE
      v_rest := v_href;
    END IF;

    IF v_authority IS NOT NULL THEN
      v_after_scheme := v_authority;
      v_authority := pg_catalog.substring(v_after_scheme, '^[^/?#]*');
      IF v_authority = '' THEN
        CONTINUE;
      END IF;
      IF (v_authority COLLATE "C") !~ '^[A-Za-z0-9.-]+(:[0-9]{1,5})?$'
         OR COALESCE(pg_catalog.substring(v_authority COLLATE "C", ':([0-9]{1,5})$')::INTEGER, 0) > 65535 THEN
        v_unreadable := v_unreadable || v_written;
        CONTINUE;
      END IF;
      v_host := v_authority;
      v_rest := pg_catalog.substr(v_after_scheme, pg_catalog.char_length(v_authority) + 1);
      IF v_rest = '' THEN
        v_rest := '/';
      END IF;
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
        v_key := pg_catalog.lower(private.plain_link_text(
          pg_catalog.replace(pg_catalog.left(v_pair, v_eq_pos - 1), '+', ' ')
        ));
        v_val := private.plain_link_text(
          pg_catalog.replace(pg_catalog.substr(v_pair, v_eq_pos + 1), '+', ' ')
        );
        IF v_key = ANY (ARRAY[
          'missionary_id', 'workerid', 'missionaryid', 'worker_id',
          'assignmentid', 'assignment_id', 'ministry_assignment_id'
        ]) THEN
          FOREACH v_tok IN ARRAY pg_catalog.string_to_array(v_val, ',') LOOP
            v_tok := pg_catalog.lower(pg_catalog.regexp_replace(v_tok, v_space_edges, '', 'g'));
            IF (v_tok COLLATE "C") ~ v_uuid_re THEN
              v_workers := v_workers || v_tok::UUID;
            END IF;
          END LOOP;
        ELSIF v_key = ANY (ARRAY['fund_id', 'fundid']) THEN
          FOREACH v_tok IN ARRAY pg_catalog.string_to_array(v_val, ',') LOOP
            v_tok := pg_catalog.lower(pg_catalog.regexp_replace(v_tok, v_space_edges, '', 'g'));
            IF (v_tok COLLATE "C") ~ v_uuid_re THEN
              v_funds := v_funds || v_tok::UUID;
            END IF;
          END LOOP;
        END IF;
      END LOOP;
    END IF;

    v_clean_segs := '{}'::TEXT[];
    IF pg_catalog.left(v_raw_path, 1) = '/' THEN
      v_raw_path := pg_catalog.substr(v_raw_path, 2);
    END IF;
    v_segs := pg_catalog.string_to_array(v_raw_path, '/');
    IF v_segs IS NOT NULL THEN
      FOREACH v_seg IN ARRAY v_segs LOOP
        IF pg_catalog.lower(v_seg) IN ('.', '%2e') THEN
          CONTINUE;
        END IF;
        IF pg_catalog.lower(v_seg) IN ('..', '.%2e', '%2e.', '%2e%2e') THEN
          IF pg_catalog.cardinality(v_clean_segs) > 0 THEN
            v_clean_segs := v_clean_segs[1:pg_catalog.cardinality(v_clean_segs) - 1];
          END IF;
          CONTINUE;
        END IF;
        v_clean_segs := v_clean_segs || v_seg;
      END LOOP;
    END IF;
    v_segs := v_clean_segs;
    v_clean_segs := '{}'::TEXT[];
    FOREACH v_seg IN ARRAY v_segs LOOP
      v_seg := pg_catalog.lower(pg_catalog.regexp_replace(private.plain_link_text(v_seg), v_space_edges, '', 'g'));
      IF v_seg <> '' THEN
        v_clean_segs := v_clean_segs || v_seg;
      END IF;
    END LOOP;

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

    FOR v_reading IN 1..2 LOOP
      IF v_reading = 1 THEN
        v_page_segs := v_clean_segs;
      ELSIF pg_catalog.cardinality(v_clean_segs) >= 1
            AND (v_clean_segs[1] COLLATE "C") ~ v_locale_re THEN
        v_page_segs := v_clean_segs[2:pg_catalog.cardinality(v_clean_segs)];
      ELSE
        CONTINUE;
      END IF;
      v_page_path := NULL;
      IF (v_reading = 1 AND (v_segs = ARRAY['index'] OR v_segs = ARRAY['index', '']))
         OR pg_catalog.cardinality(v_page_segs) = 0
         OR (pg_catalog.cardinality(v_page_segs) = 1 AND v_page_segs[1] = 'home') THEN
        v_page_path := '/' COLLATE "C";
      -- Keep the previous candidate for other spellings and locale readings.
      -- The reserved Page cannot supply a live target at that path.
      ELSIF v_page_segs = ARRAY['index'] THEN
        v_page_path := '/index' COLLATE "C";
      ELSIF v_page_segs[1] NOT IN ('workers', 'missionaries', 'funds', 'projects', 'care')
            AND NOT EXISTS (
              SELECT 1
                FROM pg_catalog.unnest(v_page_segs) AS ps(seg)
               WHERE pg_catalog.char_length(ps.seg) > 80
                  OR (ps.seg COLLATE "C") !~ v_page_seg_re
            ) THEN
        v_page_path := private.normalize_site_page_path(
          pg_catalog.array_to_string(v_page_segs, '/')
        );
      END IF;
      IF v_page_path IS NOT NULL THEN
        v_paths := v_paths || v_page_path;
      END IF;
    END LOOP;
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
      (SELECT pg_catalog.array_agg(DISTINCT (p COLLATE "C") ORDER BY (p COLLATE "C")) FROM pg_catalog.unnest(v_paths) AS up(p) WHERE p IS NOT NULL),
      '{}'::TEXT[]
    ),
    COALESCE(
      (SELECT pg_catalog.array_agg(DISTINCT (u COLLATE "C") ORDER BY (u COLLATE "C")) FROM pg_catalog.unnest(v_unreadable) AS uu(u) WHERE u IS NOT NULL),
      '{}'::TEXT[]
    );
END;
$$;



-- Only links whose own target changed from the old index to home qualify.
WITH forbidden AS MATERIALIZED (
  SELECT DISTINCT c.tenant_id, c.head_id, c.release_id
    FROM pg_temp.rescreen_index_candidates AS c
   CROSS JOIN LATERAL private.extract_core_links_from_body(c.tenant_id,
     pg_catalog.jsonb_build_object('href', c.href)) AS current_link
   WHERE '/' = ANY(current_link.page_paths)
)
UPDATE public.site_release_heads AS h
   SET status = 'withdrawn', release_id = NULL, path = NULL,
       withdrawal_cause = 'worker_restriction', head_revision = h.head_revision + 1,
       updated_at = pg_catalog.now()
  FROM forbidden AS f
 WHERE h.status = 'live' AND h.tenant_id = f.tenant_id
   AND h.id = f.head_id AND h.release_id = f.release_id;

DO $reserve_index$
DECLARE
  v_withdrawn BIGINT;
  v_remaining BIGINT;
BEGIN
  UPDATE public.site_release_heads
     SET status = 'withdrawn', release_id = NULL, path = NULL,
         withdrawal_cause = 'manual', head_revision = head_revision + 1,
         updated_at = pg_catalog.now()
   WHERE doc_kind = 'page' AND status = 'live' AND path = '/index';
  GET DIAGNOSTICS v_withdrawn = ROW_COUNT;
  SELECT pg_catalog.count(*) INTO v_remaining
    FROM public.site_release_heads
   WHERE doc_kind = 'page' AND status = 'live' AND path = '/index';
  RAISE NOTICE 'Reserved /index: % live page heads withdrawn, % remain', v_withdrawn, v_remaining;
  IF v_remaining <> 0 THEN RAISE EXCEPTION 'Live /index head remains'; END IF;
END
$reserve_index$;

ALTER TABLE public.site_release_heads ADD CONSTRAINT site_release_heads_index_reserved
  CHECK (doc_kind <> 'page' OR status <> 'live' OR path <> '/index');

COMMIT;
