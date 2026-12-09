-- WP7 pull request 1e, "the server is the guard" (AL-2680; issue 2850
-- items 27 and 28): a save's revision comes from that save, and every
-- stored update has a revision from the moment it is created.
--
-- 1. public.posts.updated_at, the update's revision, is never null: the
--    rows where it is null take their created_at (now() where that is
--    null too), and the column becomes NOT NULL. Its default stays now(),
--    so the command's insert and every other insert keep stamping it.
--    The backfill changes no review column: posts_review_on_write keeps a
--    post's review state, version and author when no text, media, image,
--    visibility, type or status changes.
-- 2. tenant_guard.save_ministry_update: the own-ministry lane's save
--    (Q2: begin_human_command(<tenant>, NULL), a live missionary
--    assignment, the caller's own ministry only), with the same checks,
--    the same preconditions and the same audit row as
--    submit_ministry_update, answering the update's id together with the
--    revision its own write stored ({"id": ..., "revision": ...}), so no
--    separate read decides what the next save expects. public.
--    save_ministry_update is its invoker wrapper. submit_ministry_update
--    is unchanged: release 8's pages call it until the contract step.
--
-- Not in this file (the release after, once no page sends a null
-- expectation): the save of an existing update refuses a null expected
-- revision. The running release's page sends null whenever it holds no
-- revision (apps/missionary/app/feed/post-write-queue.ts at bf45f6c62,
-- line 62), so the refusal waits.
--
-- Locks. Right after lock_timeout the file takes ACCESS EXCLUSIVE on
-- public.posts, held to COMMIT: readers and writers of posts wait while
-- the backfill runs and SET NOT NULL scans the table once. On develop's
-- seed (36 posts, 176 kB) the backfill set 0 rows. The count goes to the
-- release job's log as one NOTICE. lock_timeout stops a run rather than
-- queue it.
--
-- Recovery. A run lost between its COMMIT and its ledger row runs again
-- cleanly up to CREATE FUNCTION, which stops it (42723, the function
-- exists), rolling back. This file has committed when this read-only check
-- is true: SELECT to_regprocedure('tenant_guard.save_ministry_update(uuid,
-- uuid, text, text, jsonb, text, text, boolean, timestamptz, boolean)')
-- IS NOT NULL. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this
-- file's version, 20261129060000.
--
-- Down, only after the build that calls save_ministry_update is rolled
-- back, in one transaction: DROP FUNCTION public.save_ministry_update;
-- SET LOCAL ROLE tenant_guard; DROP FUNCTION tenant_guard.save_ministry_update
-- (both with the ten argument types above); RESET ROLE;
-- ALTER TABLE public.posts ALTER COLUMN updated_at DROP NOT NULL;
-- then NOTIFY pgrst, 'reload schema'. The backfilled revisions stay.

BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.posts IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_backfilled BIGINT;
BEGIN
  UPDATE public.posts AS post
     SET updated_at = COALESCE(post.created_at, pg_catalog.now())
   WHERE post.updated_at IS NULL;
  GET DIAGNOSTICS v_backfilled = ROW_COUNT;
  RAISE NOTICE 'wp7_1e_save_revision: % posts given a revision', v_backfilled;
END;
$$;

ALTER TABLE public.posts ALTER COLUMN updated_at SET NOT NULL;

CREATE FUNCTION tenant_guard.save_ministry_update(
  p_tenant_id UUID,
  p_post_id UUID,
  p_title TEXT,
  p_content TEXT,
  p_media JSONB,
  p_visibility TEXT,
  p_post_type TEXT,
  p_publish BOOLEAN,
  p_expected_updated_at TIMESTAMPTZ,
  p_expected_draft BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_worker RECORD;
  v_post UUID;
  v_state TEXT;
  v_revision TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF p_visibility IS NULL OR p_visibility NOT IN ('public', 'partners_only') THEN
    RAISE EXCEPTION 'Unknown visibility' USING ERRCODE = '22023';
  END IF;
  IF p_media IS NOT NULL AND pg_catalog.jsonb_typeof(p_media) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Media must be a list' USING ERRCODE = '22023';
  END IF;
  SELECT worker.profile_id, worker.party_id
    INTO v_worker
    FROM public.missionaries AS worker
   WHERE worker.tenant_id = v_ctx.tenant_id
     AND worker.id = v_ministry;
  PERFORM 1
    FROM public.parties AS party
   WHERE party.tenant_id = v_ctx.tenant_id
     AND party.id = v_worker.party_id
     FOR SHARE;
  IF v_worker.profile_id IS NULL
     OR (
       SELECT pg_catalog.count(*)
         FROM public.missionaries AS other
        WHERE other.tenant_id = v_ctx.tenant_id
          AND other.profile_id = v_worker.profile_id
     ) <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s worker record is not linked to their sign-in'
      USING ERRCODE = '42501', HINT = 'worker_not_linked';
  END IF;
  IF p_post_id IS NULL THEN
    INSERT INTO public.posts (
      tenant_id, missionary_id, ministry_assignment_id, author_user_id, title, content,
      media, visibility, post_type, status
    )
    VALUES (
      v_ctx.tenant_id, v_worker.profile_id, v_ministry, v_ctx.actor_id, p_title, p_content,
      COALESCE(p_media, '[]'::JSONB), p_visibility, COALESCE(p_post_type, 'Update'),
      CASE WHEN p_publish THEN 'published' ELSE 'draft' END
    )
    RETURNING id, review_state, updated_at INTO v_post, v_state, v_revision;
  ELSE
    UPDATE public.posts AS post
       SET title = p_title,
           content = p_content,
           media = COALESCE(p_media, post.media),
           visibility = p_visibility,
           post_type = COALESCE(p_post_type, post.post_type),
           status = CASE WHEN p_publish THEN 'published' ELSE 'draft' END,
           updated_at = pg_catalog.now()
     WHERE post.id = p_post_id
       AND post.tenant_id = v_ctx.tenant_id
       AND post.ministry_assignment_id = v_ministry
       AND post.author_user_id = v_ctx.actor_id
       AND (p_expected_updated_at IS NULL OR post.updated_at = p_expected_updated_at)
       AND (p_expected_draft IS NOT TRUE OR post.status = 'draft')
    RETURNING post.id, post.review_state, post.updated_at INTO v_post, v_state, v_revision;
    IF v_post IS NULL THEN
      PERFORM 1
        FROM public.posts AS post
       WHERE post.id = p_post_id
         AND post.tenant_id = v_ctx.tenant_id
         AND post.ministry_assignment_id = v_ministry
         AND post.author_user_id = v_ctx.actor_id;
      IF FOUND THEN
        RAISE EXCEPTION 'Post changed since it was loaded' USING ERRCODE = '40001';
      END IF;
      RAISE EXCEPTION 'tenant_guard: the update is not the caller''s own'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'ministry_update.submit',
    'post',
    v_post::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'ministry_assignment_id', v_ministry,
      'review_state', v_state,
      'published', COALESCE(p_publish, false)
    )
  );
  RETURN pg_catalog.jsonb_build_object('id', v_post, 'revision', v_revision);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BOOLEAN) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.save_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BOOLEAN) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.save_ministry_update(
  p_tenant_id UUID,
  p_post_id UUID,
  p_title TEXT,
  p_content TEXT,
  p_media JSONB,
  p_visibility TEXT,
  p_post_type TEXT,
  p_publish BOOLEAN,
  p_expected_updated_at TIMESTAMPTZ,
  p_expected_draft BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_ministry_update(
    p_tenant_id, p_post_id, p_title, p_content, p_media, p_visibility, p_post_type, p_publish,
    p_expected_updated_at, p_expected_draft
  );
$$;

ALTER FUNCTION public.save_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BOOLEAN) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
