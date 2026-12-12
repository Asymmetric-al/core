BEGIN;

CREATE FUNCTION public.admit_public_request_v2(p_host text, p_path text)
RETURNS TABLE (
  tenant_id uuid,
  release_id uuid,
  listed boolean,
  site_id uuid,
  generation bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE WHEN p_path IS NULL OR page.release_id IS NOT NULL THEN n.tenant_id END,
         page.release_id, page.listed, n.site_id, n.generation
    FROM public.admit_public_request(p_host, NULL) AS n
    LEFT JOIN LATERAL (
      SELECT h.release_id, r.reach = 'listed' AS listed
        FROM public.site_release_heads AS h
        JOIN public.site_releases AS r
          ON r.tenant_id = h.tenant_id AND r.id = h.release_id
       WHERE h.tenant_id = n.tenant_id
         AND h.site_id = n.site_id
         AND h.doc_kind = 'page'
         AND h.locale = 'en'
         AND h.status = 'live'
         AND h.path = (p_path COLLATE "C")
         AND pg_catalog.left(p_path, 1) = '/'
         AND private.normalize_site_page_path(
               CASE WHEN p_path = '/' THEN 'home' ELSE pg_catalog.substr(p_path, 2) END
             ) = (p_path COLLATE "C")
         AND private.site_release_servable(
               r.tenant_id,
               r.referenced_worker_ids || r.ministry_assignment_id,
               r.referenced_fund_ids || r.fund_id,
               r.reach
             )
    ) AS page ON true;
$$;

ALTER FUNCTION public.admit_public_request_v2(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admit_public_request_v2(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_public_request_v2(text, text)
  TO anon, authenticated, service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
