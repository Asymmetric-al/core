-- AL-2671 (foundation review FR-180 and FR-182): Web Studio reads the links of
-- a page's text when it says whether giving works there, and whether worker
-- safety still holds a page back.
--
-- 1. public.web_studio_release_standing: its text from 20270357352650 with one
--    change to subject_giving_off. It is now also true when a link on the page
--    opens checkout for a person or a fund and checkout takes no gift for them,
--    by the same question it asks about the page's own person or fund
--    (private.giving_config_for). It reads primaryCtaHref, buttonHref and url,
--    as the function's other answer about links does. Whom a link is for it
--    reads as checkout does (readCheckoutTarget in
--    packages/lib/payments/checkout-designations.ts): missionary_id, then
--    workerId, then fund_id, each by its first value; a name written otherwise
--    says nothing to checkout, and neither does a person that is no ID.
-- 2. public.site_pages_withdrawn_for_safety: its text from 20270357348200 with
--    one change to safety_hold_lifted. Besides the workers and funds stored
--    with the release it asks about those the text links to today. A full
--    address that was nobody's when the page was published counts once it has
--    become one of the organization's own.
--
-- Limits. The first knows what the database holds: a closed fund, a missing
-- payment account. It cannot see that the donor app itself was started with
-- giving switched off. It reads an address as it is written: one that a browser
-- first shortens to checkout ("/team/../checkout?...") gets no answer; Core
-- writes none. The second still does not look at the pages a text links to.
--
-- Locks: object locks on the two functions; no table lock, no row written.
--
-- What the running build does: signatures, columns and grants stay as they are.
-- It says "Giving is off" on more pages, and its sentence there names the
-- person or fund the page is about even when it is a link.
--
-- Recovery. This file runs in one transaction and may run twice. It has
-- committed when this read-only check returns true; it returns false before the
-- file runs and after its rollback:
-- Check begins
--   SELECT pg_catalog.pg_get_functiondef('public.web_studio_release_standing(uuid,uuid[])'::regprocedure)
--            LIKE '%checkout_off AS MATERIALIZED%'
--      AND pg_catalog.pg_get_functiondef('public.site_pages_withdrawn_for_safety()'::regprocedure)
--            LIKE '%linked.worker_ids%' AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version.
--
-- Grants: docs/security/function-execute-grants/al-2671-r65-link-standing.md.
-- Down: the rollback_ file of the same name.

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
  ),
  checkout_links AS MATERIALIZED (
    SELECT DISTINCT l.release_id, t.target
      FROM live AS l
      JOIN public.site_releases AS r
        ON r.tenant_id = p_tenant_id AND r.id = l.release_id
     CROSS JOIN LATERAL pg_catalog.unnest(ARRAY[
             'strict $.**.primaryCtaHref',
             'strict $.**.buttonHref',
             'strict $.**.url'
           ]::pg_catalog.jsonpath[]) AS f(field)
     CROSS JOIN LATERAL pg_catalog.jsonb_path_query(r.body, f.field) AS v(link)
     CROSS JOIN LATERAL pg_catalog.regexp_match(
             CASE WHEN pg_catalog.jsonb_typeof(v.link) = 'string' THEN v.link #>> '{}' END,
             '^(?:[Hh][Tt][Tt][Pp][Ss]?://([^/?#]+))?/checkout/?[?]([^#]*)'
           ) AS m(part)
     CROSS JOIN LATERAL (
             SELECT CASE
                      WHEN w.person ~* w.id_form
                      THEN pg_catalog.jsonb_build_object('missionary_id', pg_catalog.lower(w.person))
                      WHEN w.fund ~* w.id_form
                      THEN pg_catalog.jsonb_build_object('fund_id', pg_catalog.lower(w.fund))
                    END AS target
               FROM (
                 SELECT COALESCE(
                          pg_catalog.max(q.value) FILTER (WHERE q.name = 'missionary_id'),
                          pg_catalog.max(q.value) FILTER (WHERE q.name = 'workerId')
                        ) AS person,
                        pg_catalog.max(q.value) FILTER (WHERE q.name = 'fund_id') AS fund,
                        '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' AS id_form
                   FROM (
                     SELECT DISTINCT ON (n.name) n.name,
                            NULLIF(pg_catalog.btrim(private.plain_link_text(
                              pg_catalog.regexp_replace(p.pair, '^[^=]*=?', '')
                            )), '') AS value
                       FROM pg_catalog.unnest(pg_catalog.string_to_array(
                              pg_catalog.replace(m.part[2], '+', ' '), '&'
                            )) WITH ORDINALITY AS p(pair, place)
                      CROSS JOIN LATERAL private.plain_link_text(
                              pg_catalog.split_part(p.pair, '=', 1)
                            ) AS n(name)
                      ORDER BY n.name, p.place
                   ) AS q
               ) AS w
           ) AS t
     WHERE pg_catalog.strpos(r.body::text, '/checkout') > 0
       AND t.target IS NOT NULL
       AND private.is_core_publish_host(p_tenant_id, m.part[1])
  ),
  checkout_off AS MATERIALIZED (
    SELECT c.target
      FROM (SELECT DISTINCT o.target FROM checkout_links AS o) AS c
     WHERE NOT EXISTS (
             SELECT 1
               FROM private.giving_config_for(
                      p_tenant_id,
                      pg_catalog.jsonb_build_array(c.target),
                      NULL::uuid,
                      NULL::uuid,
                      NULL::text
                    )
           )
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
         (COALESCE(r.ministry_assignment_id, r.fund_id) IS NOT NULL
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
           ))
           OR EXISTS (
             SELECT 1
               FROM checkout_links AS c
               JOIN checkout_off AS o ON o.target = c.target
              WHERE c.release_id = l.release_id
           )
    FROM live AS l
    JOIN live_sites AS s ON s.site_id = l.site_id
    JOIN public.site_releases AS r
      ON r.tenant_id = p_tenant_id AND r.id = l.release_id
   CROSS JOIN giving AS g;
$$;
COMMENT ON FUNCTION public.web_studio_release_standing(uuid, uuid[]) IS
  'What visitors get from up to 100 live pages of the request''s organization, for staff who hold web_studio.edit (AL-2671). subject_giving_off is true when checkout takes no gift for the person or fund the page is about, or for one that a checkout link on the page names. It reads what the database holds, not the donor app''s own switches.';

CREATE OR REPLACE FUNCTION public.site_pages_withdrawn_for_safety()
 RETURNS TABLE(doc_kind text, doc_id uuid, site_id uuid, locale text, withdrawn_at timestamptz, safety_hold_lifted boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id UUID := authz.current_tenant_id();
  v_withheld_names TEXT[];
BEGIN
  IF v_tenant_id IS NULL
     OR (authz.assignment_holds('web_studio.edit') OR authz.assignment_holds('web_studio.publish')) IS NOT TRUE THEN
    RAISE EXCEPTION 'The caller does not hold the capability this list requires' USING ERRCODE = '42501';
  END IF;

  v_withheld_names := private.withheld_folded_names_for_parties(v_tenant_id, NULL);

  RETURN QUERY
    WITH down AS MATERIALIZED (
      SELECT h.doc_kind, h.doc_id, h.site_id, h.locale, w.release_id, w.withdrawn_at,
             pg_catalog.bool_or(
               w.basis = 'unreadable' OR p.do_not_publish OR p.security_level IN ('restricted', 'high_risk')
             ) AS held
        FROM private.site_release_withdrawals AS w
        JOIN public.site_release_heads AS h
          ON h.tenant_id = w.tenant_id
         AND h.id = w.head_id
         AND h.head_revision = w.head_revision
         AND h.status = 'withdrawn'
        JOIN public.parties AS p
          ON p.tenant_id = w.tenant_id
         AND p.id = w.party_id
       WHERE w.tenant_id = v_tenant_id
       GROUP BY h.id, w.release_id, w.withdrawn_at
    )
    SELECT d.doc_kind, d.doc_id, d.site_id, d.locale, d.withdrawn_at,
           NOT d.held
             AND private.site_release_servable(
                   r.tenant_id,
                   r.referenced_worker_ids || r.ministry_assignment_id || linked.worker_ids,
                   r.referenced_fund_ids || r.fund_id || linked.fund_ids,
                   r.reach
                 )
             AND NOT EXISTS (
               SELECT 1
                 FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
             )
      FROM down AS d
      JOIN public.site_releases AS r
        ON r.tenant_id = v_tenant_id
       AND r.id = d.release_id
     CROSS JOIN LATERAL private.extract_core_links_from_body(r.tenant_id, r.body) AS linked
     ORDER BY d.withdrawn_at DESC, d.doc_kind DESC, d.doc_id;
END;
$function$;
COMMENT ON FUNCTION public.site_pages_withdrawn_for_safety() IS
  'The pages and menus of the request''s organization that a worker restriction took down and nobody has published again, for staff who hold web_studio.edit or web_studio.publish (42501 otherwise). It names no worker, title or reason. safety_hold_lifted says that worker safety no longer holds back the text that was live, by the links Core reads in it today. It does not look at the pages that text links to, and it does not say that publishing would succeed (AL-2671).';

COMMIT;
