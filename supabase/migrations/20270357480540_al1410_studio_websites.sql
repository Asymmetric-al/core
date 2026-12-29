-- AL-1410. Editors choose among active websites in their current organization.
-- Return an address only when that website is serving it. A website without an
-- address is still available to prepare in Web Studio.
-- Grants are recorded in docs/security/function-execute-grants/al-1410-studio-websites.md.
--
-- Recovery. A second run has the same effect. Reapplying it replaces
-- the same body and restores the same owner and grants. Check for commit with
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.web_studio_active_sites(uuid)') IS NOT NULL AS committed;
-- Check ends
--
-- Down after reverting the Web Studio consumer, rollback_20270357480540_al1410_studio_websites.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.web_studio_active_sites(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $sites$
  SELECT CASE
    WHEN p_tenant_id = authz.current_tenant_id()
      AND authz.assignment_holds('web_studio.edit')
    THEN (
      SELECT coalesce(
        jsonb_agg(jsonb_build_object('id', s.id, 'host', address.host)
                  ORDER BY s.is_default DESC, s.id),
        '[]'::jsonb
      )
        FROM public.sites AS s
        LEFT JOIN LATERAL public.web_studio_site_live_host(s.tenant_id, s.id) AS address ON true
       WHERE s.tenant_id = p_tenant_id AND s.status = 'active'
    )
  END;
$sites$;

ALTER FUNCTION public.web_studio_active_sites(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_active_sites(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_active_sites(uuid) TO authenticated;

COMMIT;
