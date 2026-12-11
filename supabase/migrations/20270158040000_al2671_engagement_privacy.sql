-- EXPAND-EXCEPTION: narrows who reads reactions and comment rows, restates get_user_post_interactions' grants (service_role held none since 20270158020000), empties the commenter read the build before this one calls, and takes back authenticated's EXECUTE on the naming definer no signed-in path calls any more issue=AL-2671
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
--    The build before this one still calls it until the release promotes
--    the new one, and then shows no comment to a member, as it now reads none.
--    The release after this one drops it.
-- 5. authz.post_comment_author_names(uuid) keeps its body; authenticated no
--    longer executes it, as only the postgres-owned definer above calls it.
--
-- Grants: docs/security/function-execute-grants/al-2671-engagement-privacy-and-policy-hygiene-engagement.md.
-- Rollback: rollback_20270158040000_al2671_engagement_privacy.sql.
--
-- Check begins
-- SELECT tablename, policyname, qual
--   FROM pg_catalog.pg_policies
--  WHERE schemaname = 'public'
--    AND tablename IN ('post_likes', 'post_prayers', 'post_fires', 'post_comments');
-- Check ends

BEGIN;

SET LOCAL lock_timeout = '5s';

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

CREATE FUNCTION public.post_comments_for_reader(p_post_id uuid)
RETURNS TABLE(
  id uuid,
  post_id uuid,
  parent_id uuid,
  content text,
  created_at timestamptz,
  updated_at timestamptz,
  author_name text,
  author_avatar_url text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, c.post_id, c.parent_id, c.content, c.created_at, c.updated_at,
         names.display_name, names.avatar_url
    FROM authz.request_assignment() AS caller
    JOIN public.posts AS post
      ON post.tenant_id = caller.tenant_id
     AND post.id = p_post_id
    JOIN public.post_comments AS c
      ON c.tenant_id = post.tenant_id
     AND c.post_id = post.id
    LEFT JOIN authz.post_comment_author_names(p_post_id) AS names
      ON names.user_id = c.user_id
   WHERE caller.membership_id IS NOT NULL
     AND private.caller_can_read_post(caller.tenant_id, (SELECT auth.uid()), caller.role, caller.membership_id, post)
   ORDER BY c.created_at, c.id;
$$;

COMMENT ON FUNCTION public.post_comments_for_reader(uuid) IS
  'The comments of an update the request''s assignment may read (private.caller_can_read_post), oldest first, each with its author''s display name and avatar by the rules of authz.post_comment_author_names and no login id (AL-2671).';

ALTER FUNCTION public.post_comments_for_reader(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.post_comments_for_reader(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.post_comments_for_reader(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.post_comment_authors(p_post_id uuid)
RETURNS TABLE(user_id uuid, display_name text, avatar_url text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::uuid, NULL::text, NULL::text WHERE false;
$$;

COMMENT ON FUNCTION public.post_comment_authors(uuid) IS
  'Answers no row since AL-2671: it keyed each commenter by login id. A member reads comments and their authors'' names through public.post_comments_for_reader(uuid). The release after AL-2671''s drops it.';

REVOKE ALL ON FUNCTION public.post_comment_authors(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.post_comment_authors(uuid) TO authenticated;

REVOKE ALL ON FUNCTION authz.post_comment_author_names(uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
