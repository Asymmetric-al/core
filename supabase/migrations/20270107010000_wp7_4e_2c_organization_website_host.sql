-- WP7 piece 4e-2 Cut 3 (AL-2680): the signed-in read of an organization's
-- live public website host for donor portal empty states and staff test sends.
--
-- 1. public.organization_website_host(): returns the default Site's
--    primary_domain for the caller's currently active organization, resolved
--    through authz.request_assignment() (using the request's x-asym-tenant and
--    x-asym-assignment headers only when the caller holds a live membership
--    there) and restricted to selected 'donor' or 'staff' assignments alone
--    (matching sites.primary_domain's field policy, which hides the column from
--    missionaries), ONLY while that primary_domain is bound to that default
--    Site and public.admit_public_request(primary_domain, NULL) admits it for
--    that organization (active tenant, active default Site, active website
--    domain). Takes no tenant argument; a missionary-only caller, an unverified
--    or cross-tenant header, or a revoked membership returns no row. A person
--    with memberships in more than one organization receives only the currently
--    selected organization's live host (or no row when that organization has no
--    admitted default Site). Granted to authenticated alone — never anon.
-- 2. Field policy of sites.primary_domain: visible on the donor surface
--    (donor: v--) in addition to mission_control. Its category (internal),
--    editable (false), exportable (false), and remaining surfaces stay
--    unchanged. The step asserts all five baseline rows match the manifest.
--
-- Locks: CREATE FUNCTION (catalog only); step 2 updates one row of
-- public.field_policies (ROW EXCLUSIVE). Safe between migration and app
-- deploy: the previous build never calls public.organization_website_host().
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the previous donor and admin builds so nothing calls
--    public.organization_website_host().
-- 2. By hand, in one transaction (BEGIN; SET LOCAL lock_timeout = '5s'; ...
--    COMMIT; then SELECT pg_notify('pgrst', 'reload schema');):
--   DROP FUNCTION public.organization_website_host();
--   UPDATE public.field_policies
--      SET visible = (surface = 'mission_control')
--    WHERE tenant_id IS NULL
--      AND record_type = 'sites'
--      AND field_key = 'primary_domain';
-- 3. Apply again after fixing the cause via migration repair --status reverted
--    20270107010000 and Release dispatch, per docs/ops/release-job.md.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.organization_website_host()
RETURNS TABLE (host text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.primary_domain
    FROM authz.request_assignment() AS caller
    JOIN public.sites AS s
      ON s.tenant_id = caller.tenant_id
    JOIN public.site_domains AS d
      ON d.tenant_id = s.tenant_id
     AND d.site_id = s.id
     AND d.host = s.primary_domain
   WHERE caller.tenant_id IS NOT NULL
     AND caller.role IN ('donor', 'staff')
     AND s.is_default IS TRUE
     AND s.status = 'active'
     AND EXISTS (
       SELECT 1
         FROM public.admit_public_request(s.primary_domain, NULL) AS a
        WHERE a.tenant_id = s.tenant_id
     );
$$;
ALTER FUNCTION public.organization_website_host() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.organization_website_host()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.organization_website_host()
  TO authenticated;

DO $policy$
DECLARE
  v_rows bigint;
BEGIN
  UPDATE public.field_policies
     SET visible = true
   WHERE tenant_id IS NULL
     AND record_type = 'sites'
     AND field_key = 'primary_domain'
     AND surface = 'donor';
  SELECT pg_catalog.count(*)
    INTO v_rows
    FROM public.field_policies AS p
   WHERE p.tenant_id IS NULL
     AND p.record_type = 'sites'
     AND p.field_key = 'primary_domain'
     AND p.surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
     AND p.sensitivity_category::text = 'internal'
     AND p.visible = (p.surface IN ('mission_control', 'donor'))
     AND p.editable IS FALSE
     AND p.exportable IS FALSE;
  IF v_rows <> 5 THEN
    RAISE EXCEPTION 'Site primary_domain field policy: % of 5 baseline rows are as the manifest records', v_rows;
  END IF;
END
$policy$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
