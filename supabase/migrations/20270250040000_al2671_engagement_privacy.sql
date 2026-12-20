-- CONTRACT-MIGRATION: after-release=AL-2671-comment-reader-expand issue=AL-2671
-- Only after the release containing 20270158000000 is healthy and every
-- pre-reader build and rollback target has retired. Never merge or release
-- with expansion. See docs/ops/release-job.md, Member comments.
--
-- AL-2671: a member learns no other member's reactions and no commenter's
-- login id.
--
-- The rule, a product choice made in the private direction: a reaction is
-- read by the member who made it, by the organization's staff and by the
-- worker whose update it is; a comment is read by whoever may read its
-- update, and shows its author by display name, never by login id. Staff
-- still read commenters' login ids, for moderation.
--
-- 1. "post_likes tenant read", "post_prayers tenant read" and "post_fires
--    tenant read" keep their tenant and parent-update conditions and add the
--    readers: the row's own member, staff (authz.staff_read()), or a
--    missionary assignment whose login wrote the update, the same condition
--    "posts tenant read" gives a worker's own updates.
-- 2. public.get_user_post_interactions(uuid, uuid[]) is replaced whole, with
--    its marks unchanged (LANGUAGE sql, STABLE, SECURITY INVOKER, PARALLEL
--    UNSAFE, no search_path). It reads the caller's reactions only, and
--    answers nothing unless p_user_id is the caller: the argument no longer
--    chooses whose reactions are read. The feed passes the caller's own id,
--    so it answers as before. EXECUTE stays authenticated alone.
-- 3. "post_comments tenant read" is dropped; "post_comments staff tenant
--    select" stays for Mission Control's moderation. A member reads comments
--    through public.post_comments_for_reader(uuid): a definer owned by
--    postgres with an empty search path, executable by authenticated only.
--    It answers the comments of an update the request's assignment may read
--    (private.caller_can_read_post, the predicate of "posts tenant read"),
--    each with its author's display name and avatar from
--    authz.post_comment_author_names(uuid), and no user_id.
-- 4. public.post_comment_authors(uuid) is replaced whole, with its marks and
--    grant unchanged (SECURITY INVOKER, STABLE, empty search path,
--    authenticated), to answer no row: it keyed each commenter by login id.
--    The expansion build already uses post_comments_for_reader. Keep that
--    function and its grants unchanged in both directions.
-- 5. authz.post_comment_author_names(uuid) keeps its body; authenticated no
--    longer executes it, as only the postgres-owned definer above calls it.
--
-- Grants: docs/security/function-execute-grants/al-2671-engagement-privacy-and-policy-hygiene-engagement.md.
-- Rollback: rollback_20270250040000_al2671_engagement_privacy.sql.
--
-- Check begins
-- SELECT tablename, policyname, qual
--   FROM pg_catalog.pg_policies
--  WHERE schemaname = 'public'
--    AND tablename IN ('post_likes', 'post_prayers', 'post_fires', 'post_comments');
-- Check ends

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Recorded heads move only after the release's migrations and catalog gates.
-- A fresh disposable replay has no recorded heads. A recorded head alone
-- cannot establish promotion or retirement of old builds.
DO $prerequisite$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM platform.migration_heads
     WHERE ledger = 'supabase' AND head >= '20270158000000'
  ) AND (
    EXISTS (SELECT 1 FROM platform.migration_heads)
    OR NOT EXISTS (SELECT 1 FROM platform.environment WHERE kind = 'disposable')
  ) THEN
    RAISE EXCEPTION 'AL-2671 requires a prior release of the member comment reader'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.has_function_privilege(
    'authenticated', pg_catalog.to_regprocedure('public.post_comments_for_reader(uuid)'), 'EXECUTE'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'AL-2671 requires the authenticated member comment reader'
      USING ERRCODE = '55000';
  END IF;
END;
$prerequisite$;

ALTER POLICY "post_likes tenant read" ON public.post_likes
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (
      SELECT 1 FROM public.posts AS parent_post WHERE parent_post.id = post_likes.post_id
    )
    AND (
      user_id = (SELECT authz.current_user_id())
      OR (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('missionary'::authz.membership_role))
        AND post_id IN (
          SELECT own.id
            FROM public.posts AS own
           WHERE own.tenant_id = (SELECT authz.current_tenant_id())
             AND own.author_user_id = (SELECT authz.current_user_id())
        )
      )
    )
  );

ALTER POLICY "post_prayers tenant read" ON public.post_prayers
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (
      SELECT 1 FROM public.posts AS parent_post WHERE parent_post.id = post_prayers.post_id
    )
    AND (
      user_id = (SELECT authz.current_user_id())
      OR (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('missionary'::authz.membership_role))
        AND post_id IN (
          SELECT own.id
            FROM public.posts AS own
           WHERE own.tenant_id = (SELECT authz.current_tenant_id())
             AND own.author_user_id = (SELECT authz.current_user_id())
        )
      )
    )
  );

ALTER POLICY "post_fires tenant read" ON public.post_fires
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND EXISTS (
      SELECT 1 FROM public.posts AS parent_post WHERE parent_post.id = post_fires.post_id
    )
    AND (
      user_id = (SELECT authz.current_user_id())
      OR (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('missionary'::authz.membership_role))
        AND post_id IN (
          SELECT own.id
            FROM public.posts AS own
           WHERE own.tenant_id = (SELECT authz.current_tenant_id())
             AND own.author_user_id = (SELECT authz.current_user_id())
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public.get_user_post_interactions(p_user_id uuid, p_post_ids uuid[])
RETURNS TABLE(post_id uuid, user_liked boolean, user_prayed boolean, user_fired boolean)
LANGUAGE sql
STABLE
SECURITY INVOKER
PARALLEL UNSAFE
AS $$
    SELECT
        post_ids.id AS post_id,
        EXISTS(
            SELECT 1
            FROM public.post_likes AS likes
            WHERE likes.post_id = post_ids.id
              AND likes.user_id = caller.id
        ) AS user_liked,
        EXISTS(
            SELECT 1
            FROM public.post_prayers AS prayers
            WHERE prayers.post_id = post_ids.id
              AND prayers.user_id = caller.id
        ) AS user_prayed,
        EXISTS(
            SELECT 1
            FROM public.post_fires AS fires
            WHERE fires.post_id = post_ids.id
              AND fires.user_id = caller.id
        ) AS user_fired
    FROM (SELECT auth.uid() AS id) AS caller
    CROSS JOIN (
        SELECT DISTINCT unnest(COALESCE(p_post_ids, ARRAY[]::UUID[])) AS id
    ) AS post_ids
    WHERE p_user_id = caller.id;
$$;

REVOKE ALL ON FUNCTION public.get_user_post_interactions(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_post_interactions(uuid, uuid[]) TO authenticated;

DROP POLICY "post_comments tenant read" ON public.post_comments;

CREATE OR REPLACE FUNCTION public.post_comment_authors(p_post_id uuid)
RETURNS TABLE(user_id uuid, display_name text, avatar_url text)
LANGUAGE sql
STABLE
SECURITY INVOKER
PARALLEL UNSAFE
SET search_path = ''
AS $$
  SELECT NULL::uuid, NULL::text, NULL::text WHERE false;
$$;

COMMENT ON FUNCTION public.post_comment_authors(uuid) IS
  'Answers no row since the AL-2671 contract. Members read comments and display names through public.post_comments_for_reader(uuid).';

REVOKE ALL ON FUNCTION public.post_comment_authors(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.post_comment_authors(uuid) TO authenticated;

REVOKE ALL ON FUNCTION authz.post_comment_author_names(uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
