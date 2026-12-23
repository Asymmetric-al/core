-- EXPAND-EXCEPTION: Replaces private.normalize_site_page_path, private.extract_core_links_from_body and public.read_public_worker_frame in place, keeping each signature, return type, marks, owner and grants. issue=AL-2671
-- AL-2671 (foundation review FR-42 and FR-94): an organization can publish a
-- page at /missionaries, and a public worker update carries its organization's
-- time zone.
--
-- 1. private.normalize_site_page_path: its text from 20261225020000 with two
--    changes. missionaries leaves the reserved names, and it follows the rule
--    give has: one segment is a page, anything deeper is not.
-- 2. private.extract_core_links_from_body: its text from 20261223050000 with
--    one change. A link to /missionaries is read as a link to that page, so a
--    menu or page that leads to a worker's page there is screened and withdrawn
--    with it. The two lines that read /missionaries/<worker ID> as a link to
--    the worker are unchanged, and such an address is still never a page.
-- 3. public.read_public_worker_frame: its text from 20270111010000 with two
--    additions. Each update gains the key time_zone, the default_timezone of
--    the organization the frame belongs to. The key sits inside the updates
--    column, so the return type is unchanged.
--
-- The same names are held in packages/lib/cms/public-page.ts,
-- packages/lib/payments/checkout-designations.ts and
-- apps/admin/src/cms/publish-serializer.ts, and change with this file.
--
-- No row is read or written, and nothing needs a backfill: until this file no
-- page could be live at /missionaries, and a restriction reads the links of
-- each live body when it runs.
--
-- Privacy: an organization's default_timezone, a zone name such as
-- Asia/Bangkok, becomes readable to a visitor beside a public update. Nothing
-- else of the organization's row does.
--
-- Grants: docs/security/function-execute-grants/al-2671-r38a-public-paths-and-update-zone.md.
--
-- Locks at migration time: object locks on the functions; no table lock.
--
-- What the running build does: it still refuses /missionaries by its own list
-- and ignores the added key, so it shows dates in UTC as before.
--
-- Recovery. Every statement is CREATE OR REPLACE, so a second run is safe. This
-- file has committed when this read-only check returns true; it returns false
-- before the file runs and after its rollback:
-- Check begins
--   SELECT private.normalize_site_page_path('missionaries') IS NOT DISTINCT FROM '/missionaries'
--      AND private.normalize_site_page_path('missionaries/x') IS NULL
--      AND private.normalize_site_page_path('give') IS NOT DISTINCT FROM '/give'
--      AND private.normalize_site_page_path('give/x') IS NULL
--      AND private.normalize_site_page_path('workers') IS NULL
--      AND pg_catalog.pg_get_functiondef('private.extract_core_links_from_body(uuid,jsonb)'::regprocedure)
--            LIKE '%NOT IN (''workers'', ''funds'', ''projects'', ''care'')%'
--      AND pg_catalog.pg_get_functiondef('public.read_public_worker_frame(text,text,uuid)'::regprocedure)
--            LIKE '%default_timezone%' AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270335010000.
--
-- Down: roll the applications back first, then run
-- rollback_20270335010000_al2671_r38a_public_paths_and_update_zone.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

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
  IF v_first IN ('give', 'missionaries') AND pg_catalog.cardinality(v_segments) > 1 THEN
    RETURN NULL;
  END IF;
  IF v_first = ANY (ARRAY[
       '_next', 'admin', 'api', 'auth', 'care', 'checkout', 'cookies',
       'donor-dashboard', 'forgot-password', 'funds', 'help', 'home',
       'invite', 'lang', 'login', 'maplibre', 'missionary',
       'no-access', 'privacy', 'projects', 'register', 'sign', 'terms',
       'web-studio', 'workers'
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
      ELSIF v_page_segs[1] NOT IN ('workers', 'funds', 'projects', 'care')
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

CREATE OR REPLACE FUNCTION public.read_public_worker_frame(p_host text, p_path text, p_release_id uuid)
RETURNS TABLE (worker_id uuid, name text, tagline text, story text, updates jsonb, photo_asset_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id,
         private.normalize_safety_text(
           public.worker_public_display_name(p.public_alias, prof.display_name, NULL)
         ),
         prof.tagline,
         prof.story,
         COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'title', u.title,
                      'content', u.content,
                      'created_at', u.created_at,
                      'time_zone', t.default_timezone
                    )
                    ORDER BY u.created_at DESC NULLS LAST, u.id DESC
                  )
             FROM (
               SELECT post.id, post.title, post.content, post.created_at
                 FROM public.posts AS post
                WHERE post.tenant_id = m.tenant_id
                  AND post.ministry_assignment_id = m.id
                  AND post.review_state = 'approved'
                  AND post.status = 'published'
                  AND post.visibility = 'public'
                  AND post.worker_withheld IS FALSE
                  AND p.security_level IN ('standard', 'sensitive')
                ORDER BY post.created_at DESC NULLS LAST, post.id DESC
                LIMIT 3
             ) AS u
         ), '[]'::jsonb),
         CASE
           WHEN EXISTS (
             SELECT 1
               FROM public.admit_public_media(p_host, prof.photo_asset_id) AS photo
              WHERE photo.tenant_id = m.tenant_id
           )
           THEN prof.photo_asset_id
         END
    FROM public.admit_public_request(p_host, p_path) AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.missionaries AS m
      ON m.tenant_id = r.tenant_id
     AND m.id = r.ministry_assignment_id
    JOIN public.tenants AS t
      ON t.id = m.tenant_id
    JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
    LEFT JOIN LATERAL private.approved_worker_profile(m.tenant_id, m.id) AS prof ON true
   WHERE a.release_id = p_release_id
     AND r.subject_kind = 'missionary'
     AND p.do_not_publish IS FALSE;
$$;

COMMIT;
