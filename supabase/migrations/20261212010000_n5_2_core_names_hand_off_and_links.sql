-- N5 part 2, PR 1 (AL-2671): sign-in only on names Core controls.
--
-- 1. public.check_website_hand_off: the website hand-off's one read. It
--    answers the organization of an active Site of an active organization
--    that an active website name serves, and whether a given name is an
--    active website name of an active Site of that same organization. It
--    never selects an organization from the name: the Site does. The
--    donor hand-off route reads it with the anonymous key, so it is on
--    docs/security/anon-definer-allowlist.json; anon holds no grant on the
--    tables beneath it (sites, site_domains, tenants).
--
-- The way back (no rollback file ships; run by hand before real data):
--   DROP FUNCTION public.check_website_hand_off(uuid, text);
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.check_website_hand_off(p_site_id uuid, p_host text)
RETURNS TABLE (tenant_id uuid, host_admitted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.tenant_id,
         p_host IS NOT NULL AND EXISTS (
           SELECT 1
             FROM public.site_domains AS d
             JOIN public.sites AS ds ON ds.tenant_id = d.tenant_id AND ds.id = d.site_id
            WHERE d.host = (p_host COLLATE "C")
              AND d.tenant_id = s.tenant_id
              AND d.state = 'active'
              AND 'website' = ANY (d.surfaces)
              AND ds.status = 'active'
         )
    FROM public.sites AS s
    JOIN public.tenants AS t ON t.id = s.tenant_id AND t.status = 'active'
   WHERE s.id = p_site_id
     AND s.status = 'active'
     AND EXISTS (
           SELECT 1
             FROM public.site_domains AS d
            WHERE d.tenant_id = s.tenant_id
              AND d.site_id = s.id
              AND d.state = 'active'
              AND 'website' = ANY (d.surfaces)
         );
$$;
ALTER FUNCTION public.check_website_hand_off(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_website_hand_off(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_website_hand_off(uuid, text)
  TO anon, authenticated, service_role;

COMMIT;
