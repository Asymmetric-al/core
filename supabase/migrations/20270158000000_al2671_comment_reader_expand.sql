-- AL-2671 expansion. Publish the reader before promoting either app.
-- Keep the previous reader, its naming grant and all existing policies
-- until the pre-reader builds and rollback targets retire in a later release.
-- Grants: docs/security/function-execute-grants/al-2671-comment-reader-expand.md.
-- Rollback: rollback_20270158000000_al2671_comment_reader_expand.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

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

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
