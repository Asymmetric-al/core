-- Rollback of 20270357352650_al2671_link_advice.sql:
-- private.normalize_site_page_path returns to the definition 20270335010000
-- wrote and public.web_studio_release_standing to the one 20270357330000
-- wrote, with their owners and grants unchanged, and
-- private.link_opens_giving_list goes. No row is read or written.
--
-- Roll the applications back first. A page can then again be published at
-- /operator or /choose-organization, where the donor app shows no page.

BEGIN;
SET LOCAL lock_timeout = '5s';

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
           ) AS hosts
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
           WHEN g.open THEN false
           ELSE EXISTS (
             SELECT 1
               FROM pg_catalog.unnest('{""}'::text[] || s.hosts) AS n(host)
              WHERE pg_catalog.strpos(
                      r.body::text,
                      pg_catalog.to_jsonb(
                        CASE WHEN n.host = '' THEN '' ELSE 'https://' || n.host END
                          || '/#support-our-ministry'
                      )::text
                    ) > 0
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

DROP FUNCTION private.link_opens_giving_list(text, text, text[]);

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

COMMIT;
