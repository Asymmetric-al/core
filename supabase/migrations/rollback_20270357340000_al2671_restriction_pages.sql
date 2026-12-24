-- Rollback of 20270357340000_al2671_restriction_pages.sql. The three replaced
-- functions return, byte for byte, to the text in force before that file, with
-- their owner, grants and comments unchanged; the new functions and
-- private.site_release_withdrawals are dropped. The links between pages and
-- workers are lost; the audit rows stay. No page goes up or down in either
-- direction. Roll the admin release back first, or leave it: its lists then say
-- they couldn't load.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.site_pages_withdrawn_for_safety();
DROP FUNCTION public.worker_withdrawn_pages(uuid);
DROP FUNCTION public.preview_worker_restriction(uuid, text, text, boolean);

CREATE OR REPLACE FUNCTION private.withdraw_restricted_site_releases()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_escalated BOOLEAN;
BEGIN
  v_escalated :=
    (NEW.security_level = 'restricted' AND OLD.security_level NOT IN ('restricted', 'high_risk'))
    OR (NEW.security_level = 'high_risk' AND OLD.security_level IS DISTINCT FROM 'high_risk')
    OR (NEW.do_not_publish IS TRUE AND OLD.do_not_publish IS NOT TRUE);
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.id], v_escalated);
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_for_parties(p_tenant_id uuid, p_party_ids uuid[], p_include_structural boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_restricted_parties UUID[];
  v_workers UUID[];
  v_withheld_names TEXT[];
BEGIN
  IF p_tenant_id IS NULL OR p_party_ids IS NULL OR pg_catalog.cardinality(p_party_ids) = 0 THEN
    RETURN;
  END IF;

  PERFORM p.id
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
   ORDER BY p.id
     FOR NO KEY UPDATE;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT p.id), '{}'::UUID[]),
         COALESCE(pg_catalog.array_agg(DISTINCT m.id), '{}'::UUID[])
    INTO v_restricted_parties, v_workers
    FROM public.parties AS p
    JOIN public.missionaries AS m
      ON m.tenant_id = p.tenant_id
     AND m.party_id = p.id
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
     AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'));

  IF pg_catalog.cardinality(v_workers) = 0 THEN
    RETURN;
  END IF;

  PERFORM prof.id
    FROM public.profiles AS prof
   WHERE prof.user_id IN (
           SELECT al.user_id
             FROM public.account_links AS al
            WHERE al.tenant_id = p_tenant_id
              AND al.party_id = ANY (v_restricted_parties)
              AND al.user_id IS NOT NULL
         )
   ORDER BY prof.id
     FOR SHARE;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('site_publish_screen:' || p_tenant_id::TEXT, 0)
  );

  IF NOT EXISTS (
    SELECT 1
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
  ) THEN
    RETURN;
  END IF;

  WITH withheld AS MATERIALIZED (
    SELECT private.withheld_folded_names_for_parties(p_tenant_id, NULL) AS names
  ),
  live AS MATERIALIZED (
    SELECT h.id AS head_id, h.release_id, h.site_id, h.locale, h.doc_kind,
           h.path AS live_path, COALESCE(r.path, h.path) AS screened_path,
           r.body, r.reach, r.ministry_assignment_id, r.fund_id
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id AND h.status = 'live'
  ),
  links AS MATERIALIZED (
    SELECT l.head_id, l.site_id, l.locale, x.worker_ids, x.fund_ids, x.page_paths,
           pg_catalog.cardinality(x.unreadable_links) > 0 AS unreadable
      FROM live AS l
     CROSS JOIN LATERAL private.extract_core_links_from_body(p_tenant_id, l.body) AS x
  ),
  -- Resolve one-hop page links against the same pre-withdrawal head snapshot.
  targets AS MATERIALIZED (
    SELECT link.head_id, page.ministry_assignment_id, page.fund_id
      FROM links AS link
     CROSS JOIN LATERAL pg_catalog.unnest(link.page_paths) AS ref(path)
      JOIN live AS page ON page.site_id = link.site_id AND page.locale = link.locale
                       AND page.doc_kind = 'page' AND page.live_path = ref.path
  ),
  funds AS (
    SELECT head_id, fund_id FROM live WHERE fund_id IS NOT NULL
    UNION ALL
    SELECT link.head_id, f.id FROM links AS link CROSS JOIN LATERAL pg_catalog.unnest(link.fund_ids) AS f(id)
    UNION ALL
    SELECT head_id, fund_id FROM targets WHERE fund_id IS NOT NULL
  ),
  workers AS (
    SELECT head_id, ministry_assignment_id AS worker_id FROM live WHERE ministry_assignment_id IS NOT NULL
    UNION ALL
    SELECT link.head_id, w.id FROM links AS link CROSS JOIN LATERAL pg_catalog.unnest(link.worker_ids) AS w(id)
    UNION ALL
    SELECT head_id, ministry_assignment_id FROM targets WHERE ministry_assignment_id IS NOT NULL
    UNION ALL
    SELECT ref.head_id, f.missionary_id FROM funds AS ref
      JOIN public.funds AS f ON f.tenant_id = p_tenant_id AND f.id = ref.fund_id
     WHERE f.missionary_id IS NOT NULL
  ),
  unsafe_workers AS MATERIALIZED (
    SELECT DISTINCT w.head_id
      FROM workers AS w
      JOIN live AS l ON l.head_id = w.head_id
      LEFT JOIN public.missionaries AS m ON m.tenant_id = p_tenant_id AND m.id = w.worker_id
      LEFT JOIN public.parties AS p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
     WHERE (p_include_structural AND w.worker_id = ANY(v_workers))
        OR p.do_not_publish IS TRUE
        OR ((l.doc_kind = 'navigation' OR l.reach = 'listed') AND p.security_level IN ('restricted', 'high_risk'))
  ),
  judged AS MATERIALIZED (
    SELECT l.head_id, l.release_id, link.unreadable
      FROM live AS l
      JOIN links AS link ON link.head_id = l.head_id
      LEFT JOIN unsafe_workers AS unsafe ON unsafe.head_id = l.head_id
     CROSS JOIN withheld
     WHERE link.unreadable OR unsafe.head_id IS NOT NULL
        OR (pg_catalog.cardinality(withheld.names) > 0 AND EXISTS (
             SELECT 1
               FROM private.extract_screened_entries(l.doc_kind,
                      CASE WHEN l.doc_kind = 'page' THEN l.screened_path END, l.body) AS entry
               JOIN pg_catalog.unnest(withheld.names) AS wn(pat)
                 ON pg_catalog.strpos(entry.line, wn.pat) > 0
           ))
  )
  UPDATE public.site_release_heads AS h
     SET status = 'withdrawn',
         release_id = NULL,
         path = NULL,
         withdrawal_cause = CASE WHEN j.unreadable THEN 'manual' ELSE 'worker_restriction' END,
         head_revision = h.head_revision + 1,
         updated_at = pg_catalog.now()
    FROM judged AS j
   WHERE h.tenant_id = p_tenant_id
     AND h.id = j.head_id
     AND h.status = 'live'
     AND h.release_id = j.release_id;

  v_withheld_names := private.withheld_folded_names_for_parties(p_tenant_id, v_restricted_parties);

  UPDATE public.site_release_heads AS h
     SET path = NULL,
         updated_at = pg_catalog.now()
   WHERE h.tenant_id = p_tenant_id
     AND h.status = 'withdrawn'
     AND h.path IS NOT NULL
     AND (
       (
         pg_catalog.cardinality(v_withheld_names) > 0
         AND EXISTS (
           SELECT 1
             FROM private.screened_address_lines(h.path) AS al(line)
             JOIN pg_catalog.unnest(v_withheld_names) AS wn(pat)
               ON pg_catalog.strpos(al.line, wn.pat) > 0
         )
       )
       OR EXISTS (
         SELECT 1
           FROM public.site_releases AS r
          WHERE r.tenant_id = h.tenant_id
            AND r.site_id = h.site_id
            AND r.doc_kind = h.doc_kind
            AND r.doc_id = h.doc_id
            AND r.locale = h.locale
            AND (
              (p_include_structural AND r.referenced_worker_ids && v_workers)
              OR (
                pg_catalog.cardinality(v_withheld_names) > 0
                AND EXISTS (
                  SELECT 1
                    FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                   WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
                )
              )
            )
       )
     );
END;
$function$;

CREATE OR REPLACE FUNCTION private.withheld_folded_names_for_parties(p_tenant_id uuid, p_party_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH target_workers AS (
    SELECT p.id AS party_id,
           p.public_alias,
           p.do_not_publish,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.fold_name_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.web_address_segment_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias_slug
      FROM public.missionaries AS m
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE m.tenant_id = p_tenant_id
       AND (p_party_ids IS NULL OR p.id = ANY (p_party_ids))
       AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
  ),
  raw_names AS (
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, kn.raw_name
      FROM private.worker_known_names(
             p_tenant_id, ARRAY(SELECT t.party_id FROM target_workers AS t)
           ) AS kn
      JOIN target_workers AS tw
        ON tw.party_id = kn.party_id
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.public_alias AS raw_name
      FROM target_workers AS tw
     WHERE tw.do_not_publish IS TRUE
       AND tw.public_alias IS NOT NULL
  ),
  folded_names AS (
    SELECT private.fold_name_for_screening(rn.raw_name) AS folded,
           private.web_address_segment_for_screening(rn.raw_name) AS addr_slug,
           rn.allowed_alias,
           rn.allowed_alias_slug
      FROM raw_names AS rn
     WHERE rn.raw_name IS NOT NULL
  ),
  patterns AS (
    SELECT ' ' || fn.folded || ' ' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
    UNION
    SELECT '-' || fn.addr_slug || '-' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND pg_catalog.strpos(fn.addr_slug, '-') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
       AND (fn.allowed_alias_slug IS NULL OR fn.addr_slug <> fn.allowed_alias_slug)
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT pt.pat ORDER BY pt.pat), '{}'::TEXT[])
    FROM patterns AS pt;
$function$;

DROP FUNCTION private.screened_release_labels(uuid, uuid, uuid[]);
DROP FUNCTION private.judge_live_site_heads(uuid, uuid[], text[]);
DROP FUNCTION private.withheld_folded_names_as_if(uuid, uuid[], uuid, text, text, boolean);
DROP FUNCTION private.restriction_rises(text, boolean, text, boolean);
DROP TABLE private.site_release_withdrawals;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
