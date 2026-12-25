-- AL-2671 (foundation review FR-14): admitting a public image reads the pages
-- that could show that image, and no longer every live page of the Site.
--
-- 1. public.site_releases_missionary_idx, new: finds the releases about one
--    worker. The table had no index that starts with the worker.
-- 2. public.admit_public_media: replaced in place, with the same signature,
--    result, marks, owner and grants, and the same answer for every name and
--    image. It starts from the uses of the image (media_uses_asset_idx),
--    collects the live pages of the admitted Site that show it, and only then
--    checks each of those pages, stopping at the first that is served. The
--    three cases, the rule of each and the servability check are those of
--    20270111010000. Admission is still live on every request.
--    The check takes the organization from the page, not from the release, so
--    that no plan can run it on a release that is not one of those pages.
--
-- Measured on analyzed tables: before, an image used on one page read 970
-- buffers on a Site with 24 live pages and 72,000 with 2,000; now it reads
-- about 150 on either. An image that very many pages use costs in proportion to
-- its own uses: a logo on all 2,000 pages reads 5,013. On tables without
-- statistics, as after a restore until the first ANALYZE, an unknown image and
-- a logo read more than before (0.7 to 1.4 s with 2,000 pages): run ANALYZE
-- after a restore.
--
-- No row is written and nothing needs a backfill. The running release calls the
-- same function with the same arguments and reads the same column.
--
-- Locks: CREATE INDEX takes SHARE on public.site_releases, which lets every
-- read through and holds a publish back while it builds (12 ms on 9,099
-- releases). Replacing the function takes a lock on the function only.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE INDEX (42P07). This file has committed when this read-only check
-- is true:
-- Check begins
--   SELECT pg_catalog.to_regclass('public.site_releases_missionary_idx') IS NOT NULL
--      AND pg_catalog.pg_get_functiondef('public.admit_public_media(text,uuid)'::regprocedure)
--            LIKE '%live_pages AS MATERIALIZED%' AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version.
--
-- Grants: docs/security/function-execute-grants/al-2671-r68-public-image-admission.md.
-- Down: this file's rollback_ file, at any time. No application change is needed.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX site_releases_missionary_idx
  ON public.site_releases (tenant_id, ministry_assignment_id)
  WHERE subject_kind = 'missionary';

CREATE OR REPLACE FUNCTION public.admit_public_media(p_host text, p_asset_id uuid)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH image AS MATERIALIZED (
    SELECT d.tenant_id, d.site_id, a.id AS asset_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t ON t.id = d.tenant_id AND t.status = 'active'
      JOIN public.sites AS s
        ON s.tenant_id = d.tenant_id AND s.id = d.site_id AND s.status = 'active'
      JOIN public.media_assets AS a
        ON a.tenant_id = d.tenant_id AND a.id = p_asset_id AND a.status = 'ready'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  ),
  image_uses AS MATERIALIZED (
    SELECT i.tenant_id, i.site_id, i.asset_id,
           u.release_id, u.post_id, u.content_version, u.profile_revision_id
      FROM image AS i
      JOIN public.media_uses AS u
        ON u.tenant_id = i.tenant_id
       AND u.asset_id = i.asset_id
  ),
  shown_workers AS MATERIALIZED (
    SELECT u.tenant_id, u.site_id, m.id AS worker_id
      FROM image_uses AS u
      JOIN public.posts AS post
        ON post.tenant_id = u.tenant_id
       AND post.id = u.post_id
       AND post.content_version = u.content_version
      JOIN public.missionaries AS m
        ON m.tenant_id = post.tenant_id
       AND m.id = post.ministry_assignment_id
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE post.review_state = 'approved'
       AND post.status = 'published'
       AND post.visibility = 'public'
       AND post.worker_withheld IS FALSE
       AND p.security_level IN ('standard', 'sensitive')
       AND p.do_not_publish IS FALSE
    UNION
    SELECT u.tenant_id, u.site_id, prof.ministry_assignment_id
      FROM image_uses AS u
      JOIN public.ministry_profile_revisions AS revision
        ON revision.tenant_id = u.tenant_id
       AND revision.id = u.profile_revision_id
      JOIN LATERAL private.approved_worker_profile(revision.tenant_id, revision.ministry_assignment_id) AS prof
        ON prof.id = revision.id
       AND prof.photo_asset_id = u.asset_id
  ),
  live_pages AS MATERIALIZED (
    SELECT h.tenant_id, h.release_id, h.path
      FROM image_uses AS u
      JOIN public.site_release_heads AS h
        ON h.tenant_id = u.tenant_id
       AND h.site_id = u.site_id
       AND h.release_id = u.release_id
       AND h.doc_kind = 'page'
       AND h.locale = 'en'
       AND h.status = 'live'
    UNION ALL
    SELECT h.tenant_id, h.release_id, h.path
      FROM shown_workers AS w
      JOIN public.site_releases AS r
        ON r.tenant_id = w.tenant_id
       AND r.ministry_assignment_id = w.worker_id
       AND r.subject_kind = 'missionary'
      JOIN public.site_release_heads AS h
        ON h.tenant_id = r.tenant_id
       AND h.site_id = w.site_id
       AND h.release_id = r.id
       AND h.doc_kind = 'page'
       AND h.locale = 'en'
       AND h.status = 'live'
  )
  SELECT i.tenant_id
    FROM image AS i
   WHERE EXISTS (
           SELECT 1
             FROM live_pages AS page
             JOIN public.site_releases AS r
               ON r.tenant_id = page.tenant_id
              AND r.id = page.release_id
            WHERE pg_catalog.left(page.path, 1) = '/'
              AND private.normalize_site_page_path(
                    CASE WHEN page.path = '/' THEN 'home' ELSE pg_catalog.substr(page.path, 2) END
                  ) = (page.path COLLATE "C")
              AND private.site_release_servable(
                    page.tenant_id,
                    r.referenced_worker_ids || r.ministry_assignment_id,
                    r.referenced_fund_ids || r.fund_id,
                    r.reach
                  )
         );
$$;

COMMIT;
