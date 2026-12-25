-- Down for the migration of the same name, without rollback_.
-- It restores public.admit_public_media to its text of 20270111010000 and drops
-- the index. Both application releases call the same function, so it can run at
-- any time.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.admit_public_media(p_host text, p_asset_id uuid)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH admitted_name AS (
    SELECT d.tenant_id, d.site_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t ON t.id = d.tenant_id AND t.status = 'active'
      JOIN public.sites AS s
        ON s.tenant_id = d.tenant_id AND s.id = d.site_id AND s.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  ),
  served AS (
    SELECT n.tenant_id, r.id AS release_id, r.subject_kind, r.ministry_assignment_id
      FROM admitted_name AS n
      JOIN public.site_release_heads AS h
        ON h.tenant_id = n.tenant_id
       AND h.site_id = n.site_id
       AND h.doc_kind = 'page'
       AND h.locale = 'en'
       AND h.status = 'live'
      JOIN public.site_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.id = h.release_id
     WHERE pg_catalog.left(h.path, 1) = '/'
       AND private.normalize_site_page_path(
             CASE WHEN h.path = '/' THEN 'home' ELSE pg_catalog.substr(h.path, 2) END
           ) = (h.path COLLATE "C")
       AND private.site_release_servable(
             r.tenant_id,
             r.referenced_worker_ids || r.ministry_assignment_id,
             r.referenced_fund_ids || r.fund_id,
             r.reach
           )
  ),
  shown_workers AS (
    SELECT DISTINCT sv.tenant_id, sv.ministry_assignment_id AS worker_id
      FROM served AS sv
     WHERE sv.subject_kind = 'missionary'
       AND sv.ministry_assignment_id IS NOT NULL
  )
  SELECT a.tenant_id
    FROM admitted_name AS n
    JOIN public.media_assets AS a
      ON a.tenant_id = n.tenant_id
     AND a.id = p_asset_id
     AND a.status = 'ready'
   WHERE EXISTS (
           SELECT 1
             FROM public.media_uses AS u
             JOIN served AS sv
               ON sv.tenant_id = u.tenant_id
              AND sv.release_id = u.release_id
            WHERE u.tenant_id = a.tenant_id
              AND u.asset_id = a.id
         )
      OR EXISTS (
           SELECT 1
             FROM public.media_uses AS u
             JOIN public.posts AS post
               ON post.tenant_id = u.tenant_id
              AND post.id = u.post_id
              AND post.content_version = u.content_version
             JOIN shown_workers AS w
               ON w.tenant_id = post.tenant_id
              AND w.worker_id = post.ministry_assignment_id
             JOIN public.missionaries AS m
               ON m.tenant_id = post.tenant_id
              AND m.id = post.ministry_assignment_id
             JOIN public.parties AS p
               ON p.tenant_id = m.tenant_id
              AND p.id = m.party_id
            WHERE u.tenant_id = a.tenant_id
              AND u.asset_id = a.id
              AND post.review_state = 'approved'
              AND post.status = 'published'
              AND post.visibility = 'public'
              AND post.worker_withheld IS FALSE
              AND p.security_level IN ('standard', 'sensitive')
              AND p.do_not_publish IS FALSE
         )
      OR EXISTS (
           SELECT 1
             FROM public.media_uses AS u
             JOIN shown_workers AS w
               ON w.tenant_id = u.tenant_id
             JOIN LATERAL private.approved_worker_profile(w.tenant_id, w.worker_id) AS prof
               ON prof.id = u.profile_revision_id
              AND prof.photo_asset_id = u.asset_id
            WHERE u.tenant_id = a.tenant_id
              AND u.asset_id = a.id
         );
$$;

DROP INDEX public.site_releases_missionary_idx;

COMMIT;
