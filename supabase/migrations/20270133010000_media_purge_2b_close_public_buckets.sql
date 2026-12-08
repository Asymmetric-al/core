-- AL-2678 (Media Purge PR 2b): Close legacy public Storage buckets (`profiles`
-- and `document-uploads`) by setting `storage.buckets.public = false` after an
-- automatic fail-closed 7-table legacy public URL preflight gate and a Storage
-- RLS policy safety assertion. Preserves all existing `storage.objects` rows,
-- `email-assets` (`public = true`), `file_size_limit`, `allowed_mime_types`,
-- and all authenticated owner-folder Storage policies.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS SHARE on public.profiles, public.donors, public.missionaries,
--     public.member_care_activities, public.member_care_private_notes,
--     public.posts, public.post_comments, and pg_catalog.pg_policies
--   - ROW EXCLUSIVE on storage.buckets (at most two rows updated: profiles and
--     document-uploads)
--
-- Read-only Recovery completion check:
-- Check begins
--   SELECT (
--     SELECT count(*) = 2
--       FROM storage.buckets
--      WHERE id IN ('profiles', 'document-uploads')
--        AND public = false
--   ) AND EXISTS (
--     SELECT 1
--       FROM storage.buckets
--      WHERE id = 'email-assets'
--        AND public = true
--   ) AS committed;
-- Check ends
--
-- Down rollback SQL (manual emergency revert; no executable rollback .sql file):
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   UPDATE storage.buckets
--      SET public = true
--    WHERE id IN ('profiles', 'document-uploads');
--   COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Step A: Automatic fail-closed 7-table legacy public URL preflight gate.
DO $preflight$
DECLARE
  v_pattern CONSTANT text := '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/';
  v_summary text;
BEGIN
  WITH counts(target, legacy_count) AS (
    SELECT 'public.profiles.avatar_url',
           count(*) FILTER (WHERE avatar_url ~* v_pattern)
      FROM public.profiles
    UNION ALL
    SELECT 'public.donors.avatar_url',
           count(*) FILTER (WHERE avatar_url ~* v_pattern)
      FROM public.donors
    UNION ALL
    SELECT 'public.missionaries.cover_url',
           count(*) FILTER (WHERE cover_url ~* v_pattern)
      FROM public.missionaries
    UNION ALL
    SELECT 'public.member_care_activities.description',
           count(*) FILTER (
             WHERE description ~* v_pattern
                OR pg_catalog.regexp_replace(pg_catalog.replace(description, '\/', '/'), '\\u002f', '/', 'gi') ~* v_pattern
                OR CASE
                     WHEN description IS JSON OBJECT AND description !~* '\\u0000' THEN EXISTS (
                       WITH RECURSIVE nodes(node) AS (
                         SELECT description::jsonb
                         UNION ALL
                         SELECT child
                           FROM nodes
                           CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
                             CASE WHEN pg_catalog.jsonb_typeof(node->'content') = 'array'
                                  THEN node->'content'
                                  ELSE '[]'::jsonb
                             END
                           ) child
                       )
                       SELECT 1
                         FROM nodes
                        WHERE node->>'type' = 'image'
                          AND COALESCE(node #>> '{attrs,src}', '') ~* v_pattern
                     )
                     ELSE false
                   END
           )
      FROM public.member_care_activities
    UNION ALL
    SELECT 'public.member_care_private_notes.content',
           count(*) FILTER (
             WHERE content ~* v_pattern
                OR pg_catalog.regexp_replace(pg_catalog.replace(content, '\/', '/'), '\\u002f', '/', 'gi') ~* v_pattern
                OR CASE
                     WHEN content IS JSON OBJECT AND content !~* '\\u0000' THEN EXISTS (
                       WITH RECURSIVE nodes(node) AS (
                         SELECT content::jsonb
                         UNION ALL
                         SELECT child
                           FROM nodes
                           CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
                             CASE WHEN pg_catalog.jsonb_typeof(node->'content') = 'array'
                                  THEN node->'content'
                                  ELSE '[]'::jsonb
                             END
                           ) child
                       )
                       SELECT 1
                         FROM nodes
                        WHERE node->>'type' = 'image'
                          AND COALESCE(node #>> '{attrs,src}', '') ~* v_pattern
                     )
                     ELSE false
                   END
           )
      FROM public.member_care_private_notes
    UNION ALL
    SELECT 'public.posts.content',
           count(*) FILTER (
             WHERE content ~* v_pattern
                OR pg_catalog.regexp_replace(pg_catalog.replace(content, '\/', '/'), '\\u002f', '/', 'gi') ~* v_pattern
                OR CASE
                     WHEN content IS JSON OBJECT AND content !~* '\\u0000' THEN EXISTS (
                       WITH RECURSIVE nodes(node) AS (
                         SELECT content::jsonb
                         UNION ALL
                         SELECT child
                           FROM nodes
                           CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
                             CASE WHEN pg_catalog.jsonb_typeof(node->'content') = 'array'
                                  THEN node->'content'
                                  ELSE '[]'::jsonb
                             END
                           ) child
                       )
                       SELECT 1
                         FROM nodes
                        WHERE node->>'type' = 'image'
                          AND COALESCE(node #>> '{attrs,src}', '') ~* v_pattern
                     )
                     ELSE false
                   END
           )
      FROM public.posts
    UNION ALL
    SELECT 'public.post_comments.content',
           count(*) FILTER (
             WHERE content ~* v_pattern
                OR pg_catalog.regexp_replace(pg_catalog.replace(content, '\/', '/'), '\\u002f', '/', 'gi') ~* v_pattern
                OR CASE
                     WHEN content IS JSON OBJECT AND content !~* '\\u0000' THEN EXISTS (
                       WITH RECURSIVE nodes(node) AS (
                         SELECT content::jsonb
                         UNION ALL
                         SELECT child
                           FROM nodes
                           CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
                             CASE WHEN pg_catalog.jsonb_typeof(node->'content') = 'array'
                                  THEN node->'content'
                                  ELSE '[]'::jsonb
                             END
                           ) child
                       )
                       SELECT 1
                         FROM nodes
                        WHERE node->>'type' = 'image'
                          AND COALESCE(node #>> '{attrs,src}', '') ~* v_pattern
                     )
                     ELSE false
                   END
           )
      FROM public.post_comments
  )
  SELECT pg_catalog.string_agg(
           pg_catalog.format('%s=%s', target, legacy_count),
           ', '
           ORDER BY target
         )
    INTO v_summary
    FROM counts
   WHERE legacy_count > 0;

  IF v_summary IS NOT NULL THEN
    RAISE EXCEPTION 'media_purge_2b_legacy_public_urls_remain: %', v_summary
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format(
              'Legacy public URLs remain in tables before closing profiles and document-uploads: %s',
              v_summary
            ),
            HINT = 'Run scripts/db/import-care-images.mjs and scripts/db/import-donor-avatars.mjs, and complete manual disposition for missionaries.cover_url, posts.content, post_comments.content, legacy GIFs, unowned keys, and render/image/public URLs before retrying.';
  END IF;
END
$preflight$;

-- Step B: Storage RLS safety assertion (zero permissive anon/PUBLIC SELECT or
-- ALL policies on storage.objects unless strictly allowlisted to a single
-- literal non-target bucket equality predicate).
DO $policy_guard$
DECLARE
  v_offenders text;
BEGIN
  SELECT pg_catalog.string_agg(
           pg_catalog.format(
             '%s (cmd=%s, roles=%s)',
             p.policyname,
             p.cmd,
             COALESCE(pg_catalog.array_to_string(p.roles, ','), '-')
           ),
           '; '
           ORDER BY p.policyname
         )
    INTO v_offenders
    FROM pg_catalog.pg_policies p
   WHERE p.schemaname = 'storage'
     AND p.tablename = 'objects'
     AND p.permissive = 'PERMISSIVE'
     AND p.cmd IN ('SELECT', 'ALL')
     AND (
       p.roles IS NULL
       OR pg_catalog.cardinality(p.roles) = 0
       OR EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(p.roles) AS r(role_name)
          WHERE r.role_name::text IN ('public', 'anon', '-')
             OR EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_roles gr
                WHERE gr.rolname = r.role_name
                  AND pg_catalog.pg_has_role('anon', gr.oid, 'MEMBER')
             )
       )
     )
     AND (
       p.qual IS NULL
       OR pg_catalog.btrim(p.qual) = ''
       OR p.qual ~* '''(profiles|document-uploads)'''
       OR pg_catalog.btrim(p.qual) !~* '^\(*\s*bucket_id\s*=\s*''[^'']+''(?:::text)?\s*\)*$'
     );

  IF v_offenders IS NOT NULL THEN
    RAISE EXCEPTION 'media_purge_2b_unsafe_storage_policy: %', v_offenders
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format(
              'Unsafe permissive anon/PUBLIC SELECT or ALL policy on storage.objects detected: %s',
              v_offenders
            ),
            HINT = 'Drop or restrict the offending storage.objects policy before closing profiles and document-uploads.';
  END IF;
END
$policy_guard$;

-- Step C: Flip exactly two bucket public flags and verify post-state.
UPDATE storage.buckets
   SET public = false
 WHERE id IN ('profiles', 'document-uploads')
   AND public IS DISTINCT FROM false;

DO $verify_buckets$
DECLARE
  v_closed_count integer;
  v_email_public boolean;
BEGIN
  SELECT count(*)
    INTO v_closed_count
    FROM storage.buckets
   WHERE id IN ('profiles', 'document-uploads')
     AND public = false;

  IF v_closed_count IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'media_purge_2b_bucket_closure_incomplete'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format(
              'Expected both profiles and document-uploads to exist with public = false, found %s.',
              COALESCE(v_closed_count, 0)
            );
  END IF;

  SELECT b.public
    INTO v_email_public
    FROM storage.buckets b
   WHERE b.id = 'email-assets';

  IF v_email_public IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'media_purge_2b_email_assets_not_public'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format(
              'Expected email-assets bucket to remain public = true, found %s.',
              COALESCE(v_email_public::text, 'missing')
            );
  END IF;
END
$verify_buckets$;

COMMIT;
