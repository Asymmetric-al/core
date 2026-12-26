-- Rollback of the migration of the same name: public.web_studio_release_standing
-- returns to the definition 20270357352650 wrote, without a comment, and
-- public.site_pages_withdrawn_for_safety to the one 20270357348200 wrote, with
-- their owners and grants unchanged. No row is read or written. The
-- applications may stay: they read the same columns.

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
COMMENT ON FUNCTION public.web_studio_release_standing(uuid, uuid[]) IS NULL;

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
                   r.referenced_worker_ids || r.ministry_assignment_id,
                   r.referenced_fund_ids || r.fund_id,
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
     ORDER BY d.withdrawn_at DESC, d.doc_kind DESC, d.doc_id;
END;
$function$;
COMMENT ON FUNCTION public.site_pages_withdrawn_for_safety() IS
  'The pages and menus of the request''s organization that a worker restriction took down and nobody has published again, for staff who hold web_studio.edit or web_studio.publish (42501 otherwise). It names no worker, title or reason. safety_hold_lifted says that worker safety no longer holds back the text that was live. It does not look at the pages that text links to, and it does not say that publishing would succeed (AL-2671).';

COMMIT;
