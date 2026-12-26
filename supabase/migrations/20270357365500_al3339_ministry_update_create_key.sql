-- AL-3339, ISM-06: a missionary's new update is created once, however often its
-- save is sent again.
--
-- The page creates an update with save_ministry_update and no update id. When
-- the answer is lost, the page keeps what was written and the missionary saves
-- again; with no id that second save inserted a second update. The page now
-- names the update it is creating with a key, and sends the key with every retry.
--
-- 1. private.ministry_update_create_keys: one row per (tenant, author, key),
--    naming the update the key created and the revision this command last stored
--    in it. Only tenant_guard reaches it. The row goes with its update, so after
--    the update is deleted the key creates a new one, as a save without a key does.
-- 2. tenant_guard.create_ministry_update, in the own-ministry lane. It opens with
--    the checks of save_ministry_update (tenant, live assignment, own ministry,
--    worker record linked to the sign-in) on every path, then serializes on the key:
--    - an unknown key creates the update through save_ministry_update and records
--      the key;
--    - a known key with the same words answers the update's id and current revision
--      and writes nothing;
--    - a known key with other words saves them into that update, when it still
--      holds the stored revision, and moves the stored revision on;
--    - a known key with other words, when the update changed elsewhere, writes
--      nothing and answers {"id": ..., "changed": true}.
--    public.create_ministry_update is its invoker wrapper.
--
-- The running release keeps calling save_ministry_update, which is not changed.
--
-- Locks: a new table and new functions. The new foreign keys lock public.posts and
-- public.tenants against writes only while the empty table is created.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE TABLE
-- (42P07) and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.ministry_update_create_keys') IS NOT NULL AND pg_catalog.to_regprocedure('public.create_ministry_update(uuid,uuid,text,text,jsonb,text,text,boolean)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357365500.
--
-- Grants: docs/security/function-execute-grants/al-3339-ministry-update-create-key.md.
-- Down: rollback_20270357365500_al3339_ministry_update_create_key.sql, only after the build
-- that calls create_ministry_update is rolled back.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE private.ministry_update_create_keys (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  author_user_id UUID NOT NULL,
  create_key UUID NOT NULL,
  post_id UUID NOT NULL,
  stored_revision TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, author_user_id, create_key),
  FOREIGN KEY (tenant_id, post_id) REFERENCES public.posts (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX ministry_update_create_keys_post
  ON private.ministry_update_create_keys (tenant_id, post_id);

COMMENT ON TABLE private.ministry_update_create_keys IS
  'AL-3339 ISM-06: the update each composer key created and the revision last stored under that key, so a retried create reaches the same update.';

ALTER TABLE private.ministry_update_create_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ministry_update_create_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_guard_isolation ON private.ministry_update_create_keys
  AS PERMISSIVE FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.ministry_update_create_keys FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE (stored_revision) ON private.ministry_update_create_keys TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.create_ministry_update(
  p_tenant_id UUID,
  p_create_key UUID,
  p_title TEXT,
  p_content TEXT,
  p_media JSONB,
  p_visibility TEXT,
  p_post_type TEXT,
  p_publish BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_worker RECORD;
  v_key RECORD;
  v_post RECORD;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF p_create_key IS NULL THEN
    RAISE EXCEPTION 'A new update needs its create key' USING ERRCODE = '22023';
  END IF;
  SELECT (
           SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(link.user_id))[1] END
             FROM public.account_links AS link
            WHERE link.tenant_id = worker.tenant_id
              AND link.party_id = worker.party_id
         ) AS profile_id,
         worker.party_id
    INTO v_worker
    FROM public.missionaries AS worker
   WHERE worker.tenant_id = v_ctx.tenant_id
     AND worker.id = v_ministry;
  PERFORM 1
    FROM public.parties AS party
   WHERE party.tenant_id = v_ctx.tenant_id
     AND party.id = v_worker.party_id
     FOR SHARE;
  IF v_worker.profile_id IS DISTINCT FROM v_ctx.actor_id THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s worker record is not linked to their sign-in'
      USING ERRCODE = '42501', HINT = 'worker_not_linked';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'ministry_update_create_key:' || v_ctx.tenant_id::TEXT || ':' || v_ctx.actor_id::TEXT || ':' || p_create_key::TEXT,
      0
    )
  );
  SELECT created.post_id, created.stored_revision
    INTO v_key
    FROM private.ministry_update_create_keys AS created
   WHERE created.tenant_id = v_ctx.tenant_id
     AND created.author_user_id = v_ctx.actor_id
     AND created.create_key = p_create_key;

  IF FOUND THEN
    SELECT post.id, post.title, post.content, post.media, post.visibility, post.post_type,
           post.status, post.updated_at, post.ministry_assignment_id, post.author_user_id
      INTO v_post
      FROM public.posts AS post
     WHERE post.tenant_id = v_ctx.tenant_id
       AND post.id = v_key.post_id
       FOR UPDATE;
  END IF;

  -- No key, or its update was deleted while this call waited for the row: the
  -- key went with the update, so the insert below cannot meet it.
  IF NOT FOUND THEN
    v_answer := tenant_guard.save_ministry_update(
      p_tenant_id, NULL, p_title, p_content, p_media, p_visibility, p_post_type, p_publish, NULL, false
    );
    INSERT INTO private.ministry_update_create_keys (
      tenant_id, author_user_id, create_key, post_id, stored_revision
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, p_create_key,
      (v_answer ->> 'id')::UUID, (v_answer ->> 'revision')::TIMESTAMPTZ
    );
    RETURN v_answer;
  END IF;

  IF v_post.ministry_assignment_id IS DISTINCT FROM v_ministry
     OR v_post.author_user_id IS DISTINCT FROM v_ctx.actor_id THEN
    RAISE EXCEPTION 'tenant_guard: the update is not the caller''s own'
      USING ERRCODE = '42501';
  END IF;

  IF v_post.title IS NOT DISTINCT FROM p_title
     AND v_post.content IS NOT DISTINCT FROM p_content
     AND v_post.media IS NOT DISTINCT FROM COALESCE(p_media, '[]'::JSONB)
     AND v_post.visibility IS NOT DISTINCT FROM p_visibility
     AND v_post.post_type IS NOT DISTINCT FROM COALESCE(p_post_type, 'Update')
     AND v_post.status IS NOT DISTINCT FROM (CASE WHEN p_publish THEN 'published' ELSE 'draft' END) THEN
    RETURN pg_catalog.jsonb_build_object('id', v_post.id, 'revision', v_post.updated_at);
  END IF;

  IF v_post.updated_at IS DISTINCT FROM v_key.stored_revision THEN
    RETURN pg_catalog.jsonb_build_object('id', v_post.id, 'changed', true);
  END IF;

  v_answer := tenant_guard.save_ministry_update(
    p_tenant_id, v_post.id, p_title, p_content, COALESCE(p_media, '[]'::JSONB), p_visibility,
    COALESCE(p_post_type, 'Update'), p_publish, v_key.stored_revision, false
  );
  UPDATE private.ministry_update_create_keys AS created
     SET stored_revision = (v_answer ->> 'revision')::TIMESTAMPTZ
   WHERE created.tenant_id = v_ctx.tenant_id
     AND created.author_user_id = v_ctx.actor_id
     AND created.create_key = p_create_key;
  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_ministry_update(
  p_tenant_id UUID,
  p_create_key UUID,
  p_title TEXT,
  p_content TEXT,
  p_media JSONB,
  p_visibility TEXT,
  p_post_type TEXT,
  p_publish BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_ministry_update(
    p_tenant_id, p_create_key, p_title, p_content, p_media, p_visibility, p_post_type, p_publish
  );
$$;

ALTER FUNCTION public.create_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
