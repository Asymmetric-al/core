-- EXPAND-EXCEPTION: Adds one private function and replaces private.normalize_site_page_path and public.web_studio_release_standing in place, keeping each signature, return type, marks, owner and grants. The one REVOKE covers the function this file creates. issue=AL-2671
-- AL-2671 (foundation review FR-167 and FR-168): Web Studio offers no page
-- address the donor app keeps for itself, and knows every spelling of a link
-- to "Support our ministry" on the home page.
--
-- 1. private.normalize_site_page_path: its text from 20270335010000 with two
--    more reserved names, choose-organization and operator. The donor app
--    keeps both for signing in (SESSION_ROOTS in
--    packages/auth/organization-name.ts) and answers "Page not found" there on
--    an organization's own name, so a page there never had a visitor.
-- 2. private.link_opens_giving_list(p_href, p_page_path, p_site_hosts) is new.
--    It says whether a link opens the home page at #support-our-ministry, by
--    the address a browser opens and not by its text: the fragment alone on
--    the home page itself, /home, /index, a query, repeated slashes (the site
--    redirects them to one), and a full link in any letter case, with a port or
--    without the last slash, to one of the names given. It reads a link as
--    opensGivingList in packages/lib/payments/checkout-designations.ts does.
-- 3. public.web_studio_release_standing: its text from 20270357330000 with two
--    changes to giving_list_empty. It reads the page's links (primaryCtaHref,
--    buttonHref and url, as readLinkAddresses in
--    apps/admin/src/cms/publish-serializer.ts does) with that function. And the
--    list is also empty while visitors get no home page on the page's Site.
--
-- The same reserved names are held in PERMANENT_PUBLIC_PAGE_SEGMENTS in
-- packages/lib/cms/public-page.ts, and change with this file.
--
-- Pages that already have such an address: no row is read or changed. Such a
-- page stays as it is and Web Studio says "Not showing to visitors". Its next
-- save or publish asks for another address. Withdrawing it does not depend on
-- the address. To list the live ones, read only:
--   SELECT tenant_id, site_id, doc_id, path
--     FROM public.site_release_heads
--    WHERE status = 'live'
--      AND pg_catalog.split_part(path, '/', 2) IN ('choose-organization', 'operator');
--
-- Locks: object locks on the three functions; no table lock.
--
-- What the running build does: it can still save such an address by its own
-- list, and the publish is then refused. It reads the same columns as before.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE
-- FUNCTION private.link_opens_giving_list (42723). This file has committed when
-- this read-only check returns true; it returns false before the file runs and
-- after its rollback:
-- Check begins
--   SELECT pg_catalog.to_regprocedure('private.link_opens_giving_list(text,text,text[])') IS NOT NULL
--      AND private.normalize_site_page_path('operator') IS NULL
--      AND private.normalize_site_page_path('choose-organization') IS NULL
--      AND private.normalize_site_page_path('give') IS NOT DISTINCT FROM '/give'
--      AND pg_catalog.pg_get_functiondef('public.web_studio_release_standing(uuid,uuid[])'::regprocedure)
--            LIKE '%private.link_opens_giving_list(%' AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270357352650.
--
-- Grants: docs/security/function-execute-grants/al-2671-r57-link-advice.md.
-- Down: rollback_20270357352650_al2671_link_advice.sql.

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
       '_next', 'admin', 'api', 'auth', 'care', 'checkout',
       'choose-organization', 'cookies',
       'donor-dashboard', 'forgot-password', 'funds', 'help', 'home',
       'invite', 'lang', 'login', 'maplibre', 'missionary',
       'no-access', 'operator', 'privacy', 'projects', 'register', 'sign', 'terms',
       'web-studio', 'workers'
     ]) THEN
    RETURN NULL;
  END IF;
  RETURN ('/' || p_slug) COLLATE "C";
END;
$$;

CREATE FUNCTION private.link_opens_giving_list(
  p_href text,
  p_page_path text,
  p_site_hosts text[]
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_link text;
  v_cut integer;
  v_scheme text;
  v_rest text;
  v_authority text;
  v_seg text;
  v_opened text[] := '{}';
BEGIN
  v_link := pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(p_href, E'[\\t\\n\\r]+', '', 'g'),
    E'^[\\u0001-\\u0020]+|[\\u0001-\\u0020]+$', '', 'g'
  );
  v_cut := pg_catalog.strpos(v_link, '#');
  IF v_cut = 0
     OR private.plain_link_text(pg_catalog.substr(v_link, v_cut + 1))
        IS DISTINCT FROM 'support-our-ministry' THEN
    RETURN false;
  END IF;
  IF v_cut = 1 THEN
    RETURN p_page_path IS NOT DISTINCT FROM '/';
  END IF;

  v_rest := pg_catalog.replace(
    pg_catalog.split_part(pg_catalog.left(v_link, v_cut - 1), '?', 1), E'\\', '/'
  );
  v_scheme := pg_catalog.lower(
    pg_catalog.substring(v_rest COLLATE "C", '^([A-Za-z][A-Za-z0-9+.-]*):')
  );
  IF v_scheme IS NOT NULL THEN
    v_rest := pg_catalog.substr(v_rest, pg_catalog.char_length(v_scheme) + 2);
    IF v_scheme NOT IN ('http', 'https') THEN
      RETURN false;
    END IF;
  END IF;

  IF v_scheme IS NOT DISTINCT FROM 'http' OR pg_catalog.left(v_rest, 2) = '//' THEN
    v_rest := pg_catalog.ltrim(v_rest, '/');
    v_authority := pg_catalog.split_part(v_rest, '/', 1);
    IF (v_authority COLLATE "C") !~ '^[A-Za-z0-9.-]+(:[0-9]{1,5})?$'
       OR COALESCE(pg_catalog.substring(v_authority COLLATE "C", ':([0-9]{1,5})$')::integer, 0) > 65535
       OR (pg_catalog.lower(
             pg_catalog.regexp_replace(v_authority, '\.?(:[0-9]+)?$', '')
           ) = ANY (p_site_hosts)) IS NOT TRUE THEN
      RETURN false;
    END IF;
    v_rest := pg_catalog.substr(v_rest, pg_catalog.char_length(v_authority) + 1);
  END IF;

  FOREACH v_seg IN ARRAY pg_catalog.string_to_array(
    pg_catalog.regexp_replace(v_rest, '^/', ''), '/'
  ) LOOP
    IF pg_catalog.lower(v_seg) IN ('..', '.%2e', '%2e.', '%2e%2e') THEN
      v_opened := v_opened[1:pg_catalog.cardinality(v_opened) - 1];
    ELSIF pg_catalog.lower(v_seg) NOT IN ('.', '%2e') THEN
      v_opened := pg_catalog.array_append(v_opened, v_seg);
    END IF;
  END LOOP;
  v_opened := pg_catalog.array_remove(v_opened, '');

  RETURN pg_catalog.cardinality(v_opened) = 0
    OR (pg_catalog.cardinality(v_opened) = 1
        AND (v_opened[1] = 'index' OR private.plain_link_text(v_opened[1]) = 'home'));
END;
$$;
ALTER FUNCTION private.link_opens_giving_list(text, text, text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.link_opens_giving_list(text, text, text[])
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.web_studio_release_standing(p_tenant_id uuid, p_release_ids uuid[])
RETURNS TABLE (
  release_id uuid,
  served boolean,
  fund_unavailable boolean,
  giving_list_empty boolean,
  subject_giving_off boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH live AS MATERIALIZED (
    SELECT h.site_id, h.locale, h.path, h.release_id
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.doc_kind = 'page'
       AND h.status = 'live'
       AND pg_catalog.cardinality(p_release_ids) <= 100
       AND h.release_id = ANY (p_release_ids)
       AND p_tenant_id = authz.current_tenant_id()
       AND authz.assignment_holds('web_studio.edit')
  ),
  live_sites AS MATERIALIZED (
    SELECT s.site_id,
           ARRAY(
             SELECT d.host
               FROM public.site_domains AS d
              CROSS JOIN LATERAL public.admit_public_request(d.host, NULL) AS a
              WHERE d.tenant_id = p_tenant_id
                AND d.site_id = s.site_id
                AND a.site_id = s.site_id
           ) AS hosts,
           EXISTS (
             SELECT 1
               FROM public.site_release_heads AS h
               JOIN public.site_releases AS r
                 ON r.tenant_id = h.tenant_id AND r.id = h.release_id
              WHERE h.tenant_id = p_tenant_id
                AND h.site_id = s.site_id
                AND h.doc_kind = 'page'
                AND h.locale = 'en'
                AND h.path = '/'
                AND h.status = 'live'
                AND private.site_release_servable(
                      r.tenant_id,
                      r.referenced_worker_ids || r.ministry_assignment_id,
                      r.referenced_fund_ids || r.fund_id,
                      r.reach
                    )
           ) AS home_served
      FROM (SELECT DISTINCT l.site_id FROM live AS l) AS s
  ),
  giving AS MATERIALIZED (
    SELECT f.fund_id IS NOT NULL AS open
      FROM public.web_studio_organization_giving_fund(p_tenant_id) AS f
  )
  SELECT l.release_id,
         pg_catalog.cardinality(s.hosts) > 0
           AND l.locale = 'en'
           AND COALESCE(private.normalize_site_page_path(
                 CASE WHEN l.path = '/' THEN 'home' ELSE pg_catalog.substr(l.path, 2) END
               ) = l.path, false)
           AND private.site_release_servable(
                 r.tenant_id,
                 r.referenced_worker_ids || r.ministry_assignment_id,
                 r.referenced_fund_ids || r.fund_id,
                 r.reach
               ),
         COALESCE(pg_catalog.cardinality(private.unavailable_site_funds(r)), 0) > 0,
         CASE
           WHEN g.open AND s.home_served THEN false
           WHEN pg_catalog.strpos(r.body::text, '#') = 0 THEN false
           ELSE EXISTS (
             SELECT 1
               FROM pg_catalog.unnest(ARRAY[
                      'strict $.**.primaryCtaHref',
                      'strict $.**.buttonHref',
                      'strict $.**.url'
                    ]::pg_catalog.jsonpath[]) AS f(field)
              CROSS JOIN LATERAL pg_catalog.jsonb_path_query(r.body, f.field) AS v(link)
              WHERE pg_catalog.jsonb_typeof(v.link) = 'string'
                AND private.link_opens_giving_list(v.link #>> '{}', l.path, s.hosts)
           )
         END,
         COALESCE(r.ministry_assignment_id, r.fund_id) IS NOT NULL
           AND NOT EXISTS (
             SELECT 1
               FROM private.giving_config_for(
                      p_tenant_id,
                      pg_catalog.jsonb_build_array(pg_catalog.jsonb_strip_nulls(
                        pg_catalog.jsonb_build_object(
                          'missionary_id', r.ministry_assignment_id,
                          'fund_id', r.fund_id
                        )
                      )),
                      NULL::uuid,
                      NULL::uuid,
                      NULL::text
                    )
           )
    FROM live AS l
    JOIN live_sites AS s ON s.site_id = l.site_id
    JOIN public.site_releases AS r
      ON r.tenant_id = p_tenant_id AND r.id = l.release_id
   CROSS JOIN giving AS g;
$$;

COMMIT;
