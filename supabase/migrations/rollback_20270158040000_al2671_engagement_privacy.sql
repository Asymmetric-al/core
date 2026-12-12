-- Rollback of 20270158040000_al2671_engagement_privacy.sql: the three
-- reaction read policies keep only their tenant and parent-update
-- conditions again, as 20261127070100 wrote them;
-- public.get_user_post_interactions(uuid, uuid[]) reads p_user_id's
-- reactions again, as 20260223120000 wrote it, with the grant
-- 20270158020000 gave it; "post_comments tenant read" is recreated as
-- 20261127070100 wrote it; public.post_comments_for_reader(uuid) is dropped;
-- public.post_comment_authors(uuid) names commenters again, as
-- 20261129070000 wrote it; and authenticated executes
-- authz.post_comment_author_names(uuid) again.
--
-- The build that reads public.post_comments_for_reader stops showing
-- comments once this runs, so roll the apps back first.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER POLICY "post_likes tenant read" ON public.post_likes
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.posts AS parent_post WHERE parent_post.id = post_likes.post_id)
  );

ALTER POLICY "post_prayers tenant read" ON public.post_prayers
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.posts AS parent_post WHERE parent_post.id = post_prayers.post_id)
  );

ALTER POLICY "post_fires tenant read" ON public.post_fires
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.posts AS parent_post WHERE parent_post.id = post_fires.post_id)
  );

CREATE OR REPLACE FUNCTION public.get_user_post_interactions(p_user_id uuid, p_post_ids uuid[])
RETURNS TABLE(post_id uuid, user_liked boolean, user_prayed boolean, user_fired boolean)
LANGUAGE sql
STABLE
SECURITY INVOKER
PARALLEL UNSAFE
AS $function$
    SELECT
        post_ids.id AS post_id,
        EXISTS(
            SELECT 1
            FROM public.post_likes AS likes
            WHERE likes.post_id = post_ids.id
              AND likes.user_id = p_user_id
        ) AS user_liked,
        EXISTS(
            SELECT 1
            FROM public.post_prayers AS prayers
            WHERE prayers.post_id = post_ids.id
              AND prayers.user_id = p_user_id
        ) AS user_prayed,
        EXISTS(
            SELECT 1
            FROM public.post_fires AS fires
            WHERE fires.post_id = post_ids.id
              AND fires.user_id = p_user_id
        ) AS user_fired
    FROM (
        SELECT DISTINCT unnest(COALESCE(p_post_ids, ARRAY[]::UUID[])) AS id
    ) AS post_ids;
$function$;

REVOKE ALL ON FUNCTION public.get_user_post_interactions(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_post_interactions(uuid, uuid[]) TO authenticated;

CREATE POLICY "post_comments tenant read" ON public.post_comments
  FOR SELECT TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (SELECT 1 FROM public.posts AS parent_post WHERE parent_post.id = post_comments.post_id)
  );

DROP FUNCTION public.post_comments_for_reader(uuid);

CREATE OR REPLACE FUNCTION public.post_comment_authors(p_post_id uuid)
RETURNS TABLE(user_id uuid, display_name text, avatar_url text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT names.user_id, names.display_name, names.avatar_url
    FROM authz.post_comment_author_names(p_post_id) AS names
   WHERE EXISTS (
     SELECT 1
       FROM public.posts AS post
      WHERE post.id = p_post_id
        AND post.tenant_id = (SELECT authz.current_tenant_id())
        AND post.status = 'published'
        AND post.review_state = 'approved'
        AND NOT post.worker_withheld
   )
   ORDER BY names.user_id;
$$;

COMMENT ON FUNCTION public.post_comment_authors(uuid) IS
  'One row for each person who commented on a published, approved, not withheld post of the request''s organization that the caller''s own read returns (public, or partners-only to a follower, its author and a reviewer): the display name and the avatar by the rules of authz.post_comment_author_names, given only to a caller with a live membership in the post''s organization (AL-2675 JB11, AL-2678 r2a). Since AL-2680 WP7 PR 2a (issue 2850 item 12) it is an invoker, so whoever may read an approved partners-only update reads its commenters'' names and nobody else does.';

REVOKE ALL ON FUNCTION public.post_comment_authors(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.post_comment_authors(uuid) TO authenticated;

REVOKE ALL ON FUNCTION authz.post_comment_author_names(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.post_comment_author_names(uuid) TO authenticated;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
