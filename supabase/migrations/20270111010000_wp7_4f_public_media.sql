-- WP7 piece 4f, part 1 (AL-2680): anonymous admission of a public image on
-- an organization's name, and the approved photo on the worker frame.
--
-- 1. public.admit_public_media(p_host, p_asset_id): the organization of a
--    ready image that the Site this name admits shows in public, and no row
--    otherwise. The name is read exactly as public.admit_public_request reads
--    it (an active website name of an active Site of an active organization;
--    case, a trailing dot and a port do not matter). The image is admitted
--    in three cases, each bound to that Site:
--    (a) a media use of a release that is the live head of a page on that
--        Site and that admission would serve there;
--    (b) a media use of a post, at its current content version, that is
--        approved, published, public and not withheld, of a standard or
--        sensitive worker who is not do-not-publish, when that worker is the
--        subject of such a live, servable page on that Site;
--    (c) a media use of the worker's approved profile revision
--        (private.approved_worker_profile) whose photo it is, under the same
--        worker rule.
--    A withdrawn or superseded release, an image not ready (uploading,
--    contained, failed or deleted), another organization's or another Site's
--    image, an inactive Site, a suspended organization, a restricted,
--    high-risk, do-not-publish or unreviewed worker, and an unknown or
--    missing argument read no row. It is read by the media route on an
--    organization's name with the anonymous key while
--    PUBLIC_RELEASES_ENABLED is true, so it is on
--    docs/security/anon-definer-allowlist.json.
-- 2. public.read_public_worker_frame(p_host, p_path, p_release_id), replaced
--    whole (DROP then CREATE, since its result gains a column): the same
--    read, owner (postgres), volatility (STABLE), parallel marking (unsafe),
--    SECURITY DEFINER, empty search path and grants, with the approved
--    profile's photo_asset_id as its last column. It is NULL unless
--    public.admit_public_media admits that photo on the same name for the
--    worker's organization: the one test of custody and use the bytes
--    pass, so a contained photo, a photo with no use and another
--    organization's image read NULL while the rest of the frame renders.
-- 3. A check, not a change: anon, and every role anon is a member of, holds
--    no privilege on the tables these reads use.
--
-- Locks: CREATE FUNCTION and DROP FUNCTION take catalog and function object
-- locks; validating the two SQL bodies takes ACCESS SHARE on public.tenants,
-- public.sites, public.site_domains, public.site_release_heads,
-- public.site_releases, public.media_assets, public.media_uses,
-- public.posts, public.missionaries and public.parties (no row is read or
-- written, and ACCESS SHARE conflicts only with ACCESS EXCLUSIVE); the check
-- reads the catalog. The reads are callable by anyone with
-- the publishable key from the moment this migration commits, whatever
-- PUBLIC_RELEASES_ENABLED says; the reload after COMMIT makes the Data API
-- see them at once. The previous donor build reads the frame's first five
-- columns by name, so it is unaffected by the sixth.
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the previous donor build, so no route calls
--    public.admit_public_media.
-- 2. By hand, as written here, in one transaction:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.read_public_worker_frame(text, text, uuid);
--   DROP FUNCTION public.admit_public_media(text, uuid);
--   CREATE FUNCTION public.read_public_worker_frame(p_host text, p_path text, p_release_id uuid)
--   RETURNS TABLE (worker_id uuid, name text, tagline text, story text, updates jsonb)
--   LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
--     SELECT m.id,
--            private.normalize_safety_text(
--              public.worker_public_display_name(p.public_alias, prof.display_name, NULL)
--            ),
--            prof.tagline,
--            prof.story,
--            COALESCE((
--              SELECT pg_catalog.jsonb_agg(
--                       pg_catalog.jsonb_build_object(
--                         'title', u.title,
--                         'content', u.content,
--                         'created_at', u.created_at
--                       )
--                       ORDER BY u.created_at DESC NULLS LAST, u.id DESC
--                     )
--                FROM (
--                  SELECT post.id, post.title, post.content, post.created_at
--                    FROM public.posts AS post
--                   WHERE post.tenant_id = m.tenant_id
--                     AND post.ministry_assignment_id = m.id
--                     AND post.review_state = 'approved'
--                     AND post.status = 'published'
--                     AND post.visibility = 'public'
--                     AND post.worker_withheld IS FALSE
--                     AND p.security_level IN ('standard', 'sensitive')
--                   ORDER BY post.created_at DESC NULLS LAST, post.id DESC
--                   LIMIT 3
--                ) AS u
--            ), '[]'::jsonb)
--       FROM public.admit_public_request(p_host, p_path) AS a
--       JOIN public.site_releases AS r
--         ON r.tenant_id = a.tenant_id
--        AND r.id = a.release_id
--       JOIN public.missionaries AS m
--         ON m.tenant_id = r.tenant_id
--        AND m.id = r.ministry_assignment_id
--       JOIN public.parties AS p
--         ON p.tenant_id = m.tenant_id
--        AND p.id = m.party_id
--       LEFT JOIN LATERAL private.approved_worker_profile(m.tenant_id, m.id) AS prof ON true
--      WHERE a.release_id = p_release_id
--        AND r.subject_kind = 'missionary'
--        AND p.do_not_publish IS FALSE;
--   $$;
--   ALTER FUNCTION public.read_public_worker_frame(text, text, uuid) OWNER TO postgres;
--   REVOKE ALL ON FUNCTION public.read_public_worker_frame(text, text, uuid)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.read_public_worker_frame(text, text, uuid)
--     TO anon, authenticated, service_role;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
--    The drops leave the ledger row: supabase_migrations.schema_migrations
--    still records 20270111010000. From here until step 3's dispatch,
--    releases and preview rebuilds of that environment stay paused: a
--    release would skip the recorded file and its catalog comparison with
--    the CI replay would stop it.
-- 3. Apply it again as docs/ops/release-job.md, "Applying it again after a
--    rollback", does, once the cause is fixed: (a) read recorded (the ledger
--    holds 20270111010000), applied (to_regprocedure(
--    'public.admit_public_media(text,uuid)') is not null) and newest (it is
--    the ledger's highest version). recorded t, applied f, newest t: go on.
--    Both t: it is in place; stop. newest f: stop and remove nothing. (b)
--    Only while it is the newest: SUPABASE_CLI_FORCE_PINNED=1 bun run
--    supabase -- migration repair --status reverted 20270111010000 --db-url
--    "$DB" --yes, then see recorded and applied both f. (c) Dispatch Release
--    for that environment: its db push applies this same file again and the
--    catalog gates compare it with the replay.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.admit_public_media(p_host text, p_asset_id uuid)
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
ALTER FUNCTION public.admit_public_media(text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admit_public_media(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_public_media(text, uuid)
  TO anon, authenticated, service_role;

DROP FUNCTION public.read_public_worker_frame(text, text, uuid);
CREATE FUNCTION public.read_public_worker_frame(p_host text, p_path text, p_release_id uuid)
RETURNS TABLE (worker_id uuid, name text, tagline text, story text, updates jsonb, photo_asset_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id,
         private.normalize_safety_text(
           public.worker_public_display_name(p.public_alias, prof.display_name, NULL)
         ),
         prof.tagline,
         prof.story,
         COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'title', u.title,
                      'content', u.content,
                      'created_at', u.created_at
                    )
                    ORDER BY u.created_at DESC NULLS LAST, u.id DESC
                  )
             FROM (
               SELECT post.id, post.title, post.content, post.created_at
                 FROM public.posts AS post
                WHERE post.tenant_id = m.tenant_id
                  AND post.ministry_assignment_id = m.id
                  AND post.review_state = 'approved'
                  AND post.status = 'published'
                  AND post.visibility = 'public'
                  AND post.worker_withheld IS FALSE
                  AND p.security_level IN ('standard', 'sensitive')
                ORDER BY post.created_at DESC NULLS LAST, post.id DESC
                LIMIT 3
             ) AS u
         ), '[]'::jsonb),
         CASE
           WHEN EXISTS (
             SELECT 1
               FROM public.admit_public_media(p_host, prof.photo_asset_id) AS photo
              WHERE photo.tenant_id = m.tenant_id
           )
           THEN prof.photo_asset_id
         END
    FROM public.admit_public_request(p_host, p_path) AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.missionaries AS m
      ON m.tenant_id = r.tenant_id
     AND m.id = r.ministry_assignment_id
    JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
    LEFT JOIN LATERAL private.approved_worker_profile(m.tenant_id, m.id) AS prof ON true
   WHERE a.release_id = p_release_id
     AND r.subject_kind = 'missionary'
     AND p.do_not_publish IS FALSE;
$$;
ALTER FUNCTION public.read_public_worker_frame(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_public_worker_frame(text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_public_worker_frame(text, text, uuid)
  TO anon, authenticated, service_role;

DO $beneath$
DECLARE
  v_held text;
BEGIN
  SELECT pg_catalog.string_agg(r.rolname || ' ' || c.relname || ' ' || p.privilege, ', '
                               ORDER BY r.rolname, c.relname, p.privilege)
    INTO v_held
    FROM pg_catalog.pg_roles AS r
   CROSS JOIN pg_catalog.pg_class AS c
   CROSS JOIN pg_catalog.unnest(ARRAY[
     'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'
   ]) AS p(privilege)
   WHERE pg_catalog.pg_has_role('anon', r.oid, 'MEMBER')
     AND c.relnamespace = 'public'::regnamespace
     AND c.relname = ANY (ARRAY[
       'site_domains', 'sites', 'tenants', 'site_release_heads', 'site_releases',
       'media_assets', 'media_uses', 'missionaries', 'parties',
       'ministry_profile_revisions', 'posts', 'funds'
     ])
     AND (
       pg_catalog.has_table_privilege(r.oid, c.oid, p.privilege)
       OR (
         p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
         AND EXISTS (
           SELECT 1
             FROM pg_catalog.pg_attribute AS col
            WHERE col.attrelid = c.oid
              AND col.attnum > 0
              AND NOT col.attisdropped
              AND pg_catalog.has_column_privilege(r.oid, c.oid, col.attnum, p.privilege)
         )
       )
     );
  IF v_held IS NOT NULL THEN
    RAISE EXCEPTION 'AL-2680 4f: anon reaches a table beneath the public media reads: %', v_held
      USING ERRCODE = '23514';
  END IF;
END
$beneath$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
