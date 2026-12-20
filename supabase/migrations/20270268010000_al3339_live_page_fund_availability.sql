-- AL-3339 ISM-03. Publication and binding still require an available
-- organization fund. A later closure or visibility change affects giving,
-- not the safety of the release. No head, release or fund is rewritten.
-- Existing functions retain ownership and grants via CREATE OR REPLACE.
-- To revert, restore the original four readers from 20261213020000,
-- 20261218040000, 20261225010000 and 20270116010000 in a forward migration.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.site_release_servable(
  p_tenant_id uuid,
  p_worker_ids uuid[],
  p_fund_ids uuid[],
  p_reach text
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH named_funds AS (
    SELECT DISTINCT u.fund_id
      FROM pg_catalog.unnest(COALESCE(p_fund_ids, '{}'::uuid[])) AS u(fund_id)
     WHERE u.fund_id IS NOT NULL
  ),
  found_funds AS (
    SELECT f.id, f.missionary_id
      FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id IN (SELECT n.fund_id FROM named_funds AS n)
       AND f.system_purpose IS NULL
  ),
  named_workers AS (
    SELECT DISTINCT w.worker_id
      FROM (
        SELECT u.worker_id
          FROM pg_catalog.unnest(COALESCE(p_worker_ids, '{}'::uuid[])) AS u(worker_id)
        UNION ALL
        SELECT ff.missionary_id FROM found_funds AS ff
      ) AS w
     WHERE w.worker_id IS NOT NULL
  ),
  found_workers AS (
    SELECT m.id, m.party_id
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id IN (SELECT n.worker_id FROM named_workers AS n)
  )
  SELECT (SELECT pg_catalog.count(*) FROM found_funds)
           = (SELECT pg_catalog.count(*) FROM named_funds)
     AND (SELECT pg_catalog.count(*) FROM found_workers)
           = (SELECT pg_catalog.count(*) FROM named_workers)
     AND NOT EXISTS (SELECT 1 FROM found_workers AS fw WHERE fw.party_id IS NULL)
     AND NOT EXISTS (
           SELECT 1
             FROM public.parties AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.id IN (SELECT fw.party_id FROM found_workers AS fw)
              AND (
                p.do_not_publish IS TRUE
                OR p.security_level_source = 'unreviewed_default'
                OR (p_reach = 'listed' AND p.security_level IN ('restricted', 'high_risk'))
              )
         );
$$;

CREATE FUNCTION private.unavailable_site_funds(p_tenant_id uuid, p_fund_ids uuid[])
RETURNS uuid[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT ARRAY(
    SELECT f.id FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id = ANY (p_fund_ids)
       AND f.fund_kind = 'organization'
       AND (f.is_active IS NOT TRUE OR f.public_visibility = 'hidden')
  );
$$;
ALTER FUNCTION private.unavailable_site_funds(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.unavailable_site_funds(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Only a release with an unavailable fund needs a walk. Inspect the very same
-- fields and URL forms as publish, including encoded and absolute own-site
-- checkout links. Blank the whole destination so no generic checkout remains.
CREATE FUNCTION private.hide_unavailable_fund_links(
  p_tenant_id uuid, p_body jsonb, p_unavailable uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_path text[];
BEGIN
  IF pg_catalog.cardinality(p_unavailable) = 0 THEN
    RETURN p_body;
  END IF;

  IF p_body->>'fundId' = ANY (p_unavailable::text[]) THEN
    p_body := p_body - 'fundId';
  END IF;

  FOR v_path IN
    WITH RECURSIVE nodes(path, val) AS (
      SELECT ARRAY[]::text[], p_body
      UNION ALL
      SELECT n.path || item.key, item.val
        FROM nodes AS n
       CROSS JOIN LATERAL (
         SELECT e.key, e.value FROM pg_catalog.jsonb_each(
           CASE WHEN pg_catalog.jsonb_typeof(n.val) = 'object' THEN n.val ELSE '{}'::jsonb END
         ) AS e
         UNION ALL
         SELECT (a.pos - 1)::text, a.val FROM pg_catalog.jsonb_array_elements(
           CASE WHEN pg_catalog.jsonb_typeof(n.val) = 'array' THEN n.val ELSE '[]'::jsonb END
         ) WITH ORDINALITY AS a(val, pos)
       ) AS item(key, val)
    )
    SELECT n.path
      FROM nodes AS n
     WHERE n.path[pg_catalog.cardinality(n.path)] IN ('primaryCtaHref', 'buttonHref', 'href', 'url')
       AND pg_catalog.jsonb_typeof(n.val) = 'string'
       AND EXISTS (
         SELECT 1 FROM private.extract_core_links_from_body(
           p_tenant_id, pg_catalog.jsonb_build_object('href', n.val)
         ) AS link
          WHERE link.fund_ids && p_unavailable
       )
  LOOP
    p_body := pg_catalog.jsonb_set(p_body, v_path, '""'::jsonb);
  END LOOP;
  RETURN p_body;
END;
$$;
ALTER FUNCTION private.hide_unavailable_fund_links(uuid, jsonb, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.hide_unavailable_fund_links(uuid, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.read_public_project_frame(p_host text, p_path text, p_release_id uuid)
RETURNS TABLE (fund_id uuid, name text, public_note text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id,
         CASE WHEN f.missionary_id IS NULL
              THEN f.name
              ELSE COALESCE(
                     private.normalize_safety_text(
                       public.worker_public_display_name(p.public_alias, prof.display_name, NULL)
                     ),
                     'Project'
                   )
         END,
         CASE WHEN f.missionary_id IS NULL THEN f.public_note END
    FROM public.admit_public_request(p_host, p_path) AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.funds AS f
      ON f.tenant_id = r.tenant_id
     AND f.id = r.fund_id
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = f.tenant_id
     AND m.id = f.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
    LEFT JOIN LATERAL private.approved_worker_profile(m.tenant_id, m.id) AS prof ON true
   WHERE a.release_id = p_release_id
     AND r.subject_kind = 'project'
     AND f.system_purpose IS NULL
     AND (f.fund_kind <> 'organization'
          OR (f.is_active IS TRUE AND f.public_visibility <> 'hidden'))
     AND (f.missionary_id IS NULL OR p.do_not_publish IS FALSE);
$$;

CREATE OR REPLACE FUNCTION public.read_public_release(p_host text, p_path text, p_release_id uuid)
RETURNS TABLE (body jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN r.fund_id IS NULL AND pg_catalog.cardinality(r.referenced_fund_ids) = 0
              THEN r.body
              ELSE private.hide_unavailable_fund_links(
                     r.tenant_id, r.body,
                     private.unavailable_site_funds(r.tenant_id, r.referenced_fund_ids || r.fund_id)
                   ) || '{"hasFundReferences": true}'::jsonb
         END
    FROM public.admit_public_request(p_host, p_path) AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
   WHERE a.release_id = p_release_id;
$$;

CREATE OR REPLACE FUNCTION public.read_public_site(p_host text)
RETURNS TABLE (
  name text,
  navigation jsonb,
  footer_credit boolean,
  site_id uuid,
  generation bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.name,
         (SELECT private.hide_unavailable_fund_links(
                   nav.tenant_id, nav.body,
                   private.unavailable_site_funds(nav.tenant_id, nav.referenced_fund_ids)
                 )
            FROM public.site_release_heads AS h
            JOIN public.site_releases AS nav
              ON nav.tenant_id = h.tenant_id
             AND nav.id = h.release_id
           WHERE h.tenant_id = r.tenant_id
             AND h.site_id = r.site_id
             AND h.doc_kind = 'navigation'
             AND h.locale = 'en'
             AND h.status = 'live'
             AND nav.doc_kind = 'navigation'
             AND private.site_release_servable(
                   nav.tenant_id,
                   nav.referenced_worker_ids,
                   nav.referenced_fund_ids,
                   'listed'
                 )),
         s.footer_credit,
         a.site_id,
         a.generation
    FROM public.admit_public_request(p_host, '/') AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.sites AS s
      ON s.tenant_id = r.tenant_id
     AND s.id = r.site_id;
$$;


CREATE FUNCTION public.web_studio_release_fund_unavailable(p_tenant_id uuid, p_release_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id
       AND h.release_id = p_release_id
       AND h.status = 'live'
       AND p_tenant_id = authz.current_tenant_id()
       AND authz.assignment_holds('web_studio.edit')
       AND pg_catalog.cardinality(private.unavailable_site_funds(
             r.tenant_id, r.referenced_fund_ids || r.fund_id
           )) > 0
  );
$$;
ALTER FUNCTION public.web_studio_release_fund_unavailable(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_release_fund_unavailable(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_release_fund_unavailable(uuid, uuid) TO authenticated;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
