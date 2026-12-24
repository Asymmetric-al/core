-- EXPAND-EXCEPTION: Adds two functions and replaces none. Each REVOKE covers a function this file creates, before its one grant, so the running release loses nothing. issue=AL-2671
-- AL-2671 / FR-65: Web Studio says whether a live page is served to visitors
-- and whether people can give on it. "Live" is only the release head. A page
-- can be live and still answer "not found", and it can be served with its
-- giving buttons taken off.
--
-- Both functions are SECURITY DEFINER with EXECUTE for authenticated only, and
-- answer only a caller whose assignment in p_tenant_id holds web_studio.edit.
--
-- 1. web_studio_release_standing(p_tenant_id, p_release_ids) answers one row
--    for each of these releases that is the live release of a page of that
--    organization. More than 100 IDs get no row.
--    served            the page is what public.admit_public_request_v2 answers
--                      to the current donor app at an active address of its
--                      Site. It asks the same functions for the Site, the
--                      path and the people and funds the page names.
--    fund_unavailable  the page names a closed or hidden fund, by
--                      private.unavailable_site_funds, so that fund's button
--                      or section is taken off the page.
--    giving_list_empty the page links to "Support our ministry" on the home
--                      page of its own Site, and that list is empty now. The
--                      link is looked for as a whole text value of the saved
--                      page: the path, or the full address at an active name
--                      of the Site.
--    subject_giving_off the page is about one person or one fund, and checkout
--                      takes no gift for them now, by private.giving_config_for,
--                      so the section about them shows no "Give".
-- 2. web_studio_organization_giving_fund(p_tenant_id) answers one row: a fund
--    of that list, or NULL when the list is empty. These are the funds
--    public.list_public_organization_funds lists and
--    public.checkout_giving_config takes a gift for, among the first 12 by
--    name, as MOST_ASKED in packages/api/src/donate/guest/giving-accepted.ts
--    has the home page ask. Both facts belong to the organization, so no
--    address is asked for. No row without the capability, so "not told" never
--    reads as "empty".
--
-- The switches of the donor app itself (GUEST_GIVING_ENABLED and
-- PUBLIC_RELEASES_ENABLED) are not in the database, and no answer includes them.
--
-- Locks: metadata only, on the two new functions. No table is locked and no
-- row is read or written.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE, public.web_studio_organization_giving_fund (42723). The check is true
-- only once this file has committed. Then follow docs/ops/release-job.md, "If
-- the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.web_studio_organization_giving_fund(uuid)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.web_studio_release_standing(uuid,uuid[])') IS NOT NULL
--     AS committed;
-- Check ends
-- Version: 20270357300000.
--
-- Grants: docs/security/function-execute-grants/al-2671-r38d-release-standing.md.
-- Down: rollback_20270357300000_al2671_release_standing.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.web_studio_organization_giving_fund(p_tenant_id uuid)
RETURNS TABLE (fund_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (
    SELECT f.id
      FROM (
        SELECT o.id
          FROM public.funds AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.fund_kind = 'organization'
           AND o.is_active IS TRUE
           AND o.public_visibility = 'listed'
           AND NOT o.is_reserved_fee_cover
         ORDER BY pg_catalog.lower(o.name), o.id
         LIMIT 12
      ) AS f
     CROSS JOIN LATERAL private.giving_config_for(
             p_tenant_id,
             pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('fund_id', f.id)),
             NULL::uuid,
             NULL::uuid,
             NULL::text
           ) AS c
     LIMIT 1
  )
  WHERE p_tenant_id = authz.current_tenant_id()
    AND authz.assignment_holds('web_studio.edit');
$$;
ALTER FUNCTION public.web_studio_organization_giving_fund(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_organization_giving_fund(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_organization_giving_fund(uuid) TO authenticated;

CREATE FUNCTION public.web_studio_release_standing(p_tenant_id uuid, p_release_ids uuid[])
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
ALTER FUNCTION public.web_studio_release_standing(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_release_standing(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_release_standing(uuid, uuid[]) TO authenticated;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
