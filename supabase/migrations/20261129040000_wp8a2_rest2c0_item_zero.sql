-- AL-2681 (WP8a part 2 rest, part C, item zero: issue 2857 items 48 and 54):
-- what guest giving needs before it can be switched on anywhere. Guest giving
-- stays switched off in every deployment; parts B and C go out in one
-- release.
--
-- 1. private.worker_published_name(tenant, worker): the one rule for the name
--    a page may show an anonymous visitor for a worker. It is
--    private.worker_public_name_for (W5-R12: the alias, else the normalized
--    Party display name of a standard or sensitive worker; the alias or
--    nothing for any other level) and nothing at all when the worker's Party
--    is marked do_not_publish (D-16 Q8). A worker without a Party, or of
--    another organization, has no name. The organization's public pages read
--    no worker today (they render demonstration data); when they read one,
--    this is the function that decides its name.
-- 2. public.checkout_giving_config(host, targets, surface, source Site)
--    replaced: as 20261128080100 wrote it, and it also answers
--    recipient_name for exactly one asked target it admitted: for a worker,
--    or a fund tied to a worker, that worker's name by 1; for a fund not
--    tied to a worker, nothing (no page of the public site lists a fund to
--    an anonymous visitor). A refusal is unchanged: no row, the same for
--    every reason, and the name is read only for the row it admits.
--
-- Locks: none on a table; lock_timeout stops a run rather than queue it
-- behind a running call of the function it replaces.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its CREATE FUNCTION private.worker_published_name (42723,
-- function already exists). This file has committed when this read-only
-- check is true:
--   SELECT to_regprocedure('private.worker_published_name(uuid, uuid)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261129040000.
--
-- Down, an operator's last resort, in one transaction:
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.checkout_giving_config(text, jsonb, text, uuid);
--   DROP FUNCTION private.worker_published_name(uuid, uuid);
--   re-run, verbatim, from 20261128080100: the CREATE FUNCTION of
--     public.checkout_giving_config with its ALTER, REVOKE and GRANT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- A build of this pull request reads recipient_name as absent and shows the
-- general line.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.worker_published_name(p_tenant_id UUID, p_worker_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT private.worker_public_name_for(m.tenant_id, m.id)
    FROM public.missionaries AS m
    JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_worker_id
     AND p.do_not_publish IS FALSE;
$fn$;
COMMENT ON FUNCTION private.worker_published_name(UUID, UUID) IS
  'The name a page may show an anonymous visitor for a worker: private.worker_public_name_for, and NULL when the Party is marked do_not_publish, has no Party, or the worker is not of the tenant (AL-2681 part C item 48; W5-R12; D-16 Q8).';
ALTER FUNCTION private.worker_published_name(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_published_name(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID);

CREATE FUNCTION public.checkout_giving_config(
  p_host TEXT,
  p_targets JSONB,
  p_surface TEXT,
  p_source_site UUID
)
RETURNS TABLE (connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH host AS (
    SELECT d.tenant_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t
        ON t.id = d.tenant_id
       AND t.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND (
         (p_surface = 'website'
          AND 'website' = ANY (d.surfaces)
          AND EXISTS (
            SELECT 1
              FROM public.sites AS s
             WHERE s.tenant_id = d.tenant_id
               AND s.id = d.site_id
               AND s.status = 'active'
          ))
         OR (p_surface = 'donor_account'
          AND 'donor_account' = ANY (d.surfaces)
          AND EXISTS (
            SELECT 1
              FROM public.donor_portal_hosts AS h
             WHERE h.tenant_id = d.tenant_id
               AND h.primary_domain = d.host
          ))
       )
  ),
  asked AS (
    SELECT e.value
      FROM pg_catalog.jsonb_array_elements(
             CASE
               WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
                    AND pg_catalog.jsonb_array_length(p_targets) BETWEEN 1 AND 99
               THEN p_targets
               ELSE '[]'::JSONB
             END
           ) AS e(value)
  ),
  resolved AS (
    SELECT f.legal_entity_id AS entity,
           f.missionary_id AS worker
      FROM asked AS a
      JOIN host ON true
      JOIN public.funds AS f
        ON f.tenant_id = host.tenant_id
       AND f.id::TEXT = pg_catalog.lower(a.value ->> 'fund_id')
       AND f.is_active
       AND NOT f.is_reserved_fee_cover
     WHERE NOT (a.value ? 'missionary_id')
    UNION ALL
    SELECT m.legal_entity_id,
           m.id
      FROM asked AS a
      JOIN host ON true
      JOIN public.missionaries AS m
        ON m.tenant_id = host.tenant_id
       AND m.id::TEXT = pg_catalog.lower(a.value ->> 'missionary_id')
     WHERE NOT (a.value ? 'fund_id')
  ),
  entity AS (
    SELECT pg_catalog.min(r.entity::TEXT)::UUID AS id
      FROM resolved AS r
    HAVING pg_catalog.count(*) > 0
       AND pg_catalog.count(*) = (SELECT pg_catalog.count(*) FROM asked)
       AND pg_catalog.count(DISTINCT r.entity) = 1
  ),
  way_back AS (
    SELECT s.primary_domain
      FROM host
      JOIN public.sites AS s
        ON s.tenant_id = host.tenant_id
       AND s.id = p_source_site
       AND s.status = 'active'
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  )
  SELECT b.provider_account_ref,
         (SELECT w.primary_domain FROM way_back AS w LIMIT 1),
         (SELECT private.worker_published_name(host.tenant_id, r.worker)
            FROM resolved AS r
           WHERE r.worker IS NOT NULL
             AND (SELECT pg_catalog.count(*) FROM asked) = 1
           LIMIT 1)
    FROM entity
    JOIN host ON true
    JOIN public.payment_account_bindings AS b
      ON b.tenant_id = host.tenant_id
     AND b.legal_entity_id = entity.id
     AND b.livemode = false
     AND b.status = 'active';
$fn$;

ALTER FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkout_giving_config(TEXT, JSONB, TEXT, UUID) TO anon, authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
