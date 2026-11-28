-- AL-2678 (WP5 rest, part C; brief stage5/wp5-rest.md, pull request 2,
-- invariants 2 and 3; the inventory's section 7 and the rulings of 28
-- November). The missionary workspace by assignment: what a worker sees and
-- writes is decided by the worker record their sign-in is tied to, in the
-- organization of the request, never by a profile id that can equal another
-- worker's id.
--
-- 1. authz.workspace_assignment(tenant, membership): the resolver. It
--    answers the worker row's id only when all five hold, else NULL:
--    (1) the membership is a live missionary membership in that
--    organization; (2) its login has an account link there; (3) the link's
--    Party has its one worker row (missionaries_tenant_party_key makes it at
--    most one); (4) that row's login is the membership's login; (5) that
--    login holds no other worker row there. account_links_tenant_user_key
--    makes the answer a single row. Beside authz.selected_missionary because
--    service_role has no USAGE on private.
-- 2. Eight entries beside the released handlers, which keep their names,
--    arguments, answers, donor masking and grants (working rule 1):
--    missionary_workspace_record, _record_write, _tasks, _task_write,
--    _activities, _activity_create, _follower_requests,
--    _follower_request_write. Each takes (tenant, membership), never a
--    profile or worker id, resolves the worker once, and:
--    - refuses a caller the resolver cannot place with 55000, hint
--      worker_record_not_set_up: reads and writes alike, never an empty
--      list and never a write;
--    - scopes children by (tenant_id, ministry_assignment_id = the worker);
--      a row with no key is not shown (ruling 3);
--    - checks the key on every row it writes is the resolved worker and
--      refuses with 40001, hint worker_record_changed, rolling back, when a
--      re-link committed between the resolver's read and the write (the
--      key trigger derives a child's key from its login and takes the
--      ministry_assignment_key lock, so the insert sees the re-link);
--    - shows a task's donor only when that donor carries the task's key;
--      returns the donor's masking inputs (giving_preferences,
--      donor_is_restricted_party) for the server's redaction, unchanged;
--    - joins a follower request's donor by (tenant_id, donor_id) in SQL,
--      never through PostgREST's single-column hint (invariant 4).
--    The activity writer's row has no key: it takes the key lock of its
--    organization and login (the lock a re-link of a worker row of that
--    login takes) before it reads the donor, so a re-link either commits
--    first (the donor no longer matches: nothing written) or waits for it.
--
-- All nine: owned by postgres, SECURITY INVOKER, search_path '', EXECUTE for
-- service_role only. The writers need service_role's table privileges,
-- which Supabase's defaults give on the stack and the hosted projects.
--
-- Locks at migration time: none on a table; the functions are new.
--
-- What the running build does: it calls the released handlers, which this
-- file does not change; nothing calls the new entries until the build of
-- this part ships.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first CREATE (42723), rolling back. This file has
-- committed when this read-only check returns true (false before it):
-- Check begins
--   SELECT pg_catalog.to_regprocedure('public.missionary_workspace_follower_request_write(uuid,uuid,text,uuid,text,text)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261127120000.
--
-- Down (after the build that calls the entries is rolled back; one
-- transaction):
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.missionary_workspace_follower_request_write(UUID, UUID, TEXT, UUID, TEXT, TEXT);
--   DROP FUNCTION public.missionary_workspace_follower_requests(UUID, UUID);
--   DROP FUNCTION public.missionary_workspace_activity_create(UUID, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ);
--   DROP FUNCTION public.missionary_workspace_activities(UUID, UUID, UUID[]);
--   DROP FUNCTION public.missionary_workspace_task_write(UUID, UUID, TEXT, UUID, JSONB);
--   DROP FUNCTION public.missionary_workspace_tasks(UUID, UUID);
--   DROP FUNCTION public.missionary_workspace_record_write(UUID, UUID, JSONB);
--   DROP FUNCTION public.missionary_workspace_record(UUID, UUID);
--   DROP FUNCTION authz.workspace_assignment(UUID, UUID);
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. The resolver.
CREATE FUNCTION authz.workspace_assignment(p_tenant_id UUID, p_assignment_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT worker.id
    FROM authz.memberships AS membership
    JOIN public.account_links AS link
      ON link.tenant_id = membership.tenant_id
     AND link.user_id = membership.user_id
    JOIN public.missionaries AS worker
      ON worker.tenant_id = link.tenant_id
     AND worker.party_id = link.party_id
   WHERE membership.id = p_assignment_id
     AND membership.tenant_id = p_tenant_id
     AND membership.role = 'missionary'
     AND membership.is_active
     AND membership.revoked_at IS NULL
     AND worker.profile_id = membership.user_id
     AND NOT EXISTS (
       SELECT 1
         FROM public.missionaries AS other
        WHERE other.tenant_id = worker.tenant_id
          AND other.profile_id = worker.profile_id
          AND other.id <> worker.id
     );
$$;
COMMENT ON FUNCTION authz.workspace_assignment(UUID, UUID) IS
  'The missionary workspace''s resolver (AL-2678, WP5 rest part C): the worker row a selected missionary membership reaches through its login''s account link and that link''s Party, only when that row''s login is the membership''s and the login holds no other worker row in the organization; otherwise NULL.';

-- 2. The entries.
CREATE FUNCTION public.missionary_workspace_record(p_tenant_id UUID, p_assignment_id UUID)
RETURNS SETOF public.missionaries
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN QUERY
  SELECT worker.*
    FROM public.missionaries AS worker
   WHERE worker.tenant_id = p_tenant_id
     AND worker.id = v_worker;
END;
$$;

CREATE FUNCTION public.missionary_workspace_record_write(p_tenant_id UUID, p_assignment_id UUID, p_patch JSONB)
RETURNS SETOF public.missionaries
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
  v_login UUID;
  v_row public.missionaries;
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  SELECT membership.user_id
    INTO v_login
    FROM authz.memberships AS membership
   WHERE membership.id = p_assignment_id;
  UPDATE public.missionaries AS missionary
     SET (phone, bio, tagline, mission_field, location, cover_url, social_links) = (
       SELECT patch.phone, patch.bio, patch.tagline, patch.mission_field,
              patch.location, patch.cover_url, patch.social_links
         FROM pg_catalog.jsonb_populate_record(missionary, COALESCE(p_patch, '{}'::JSONB)) AS patch
     ),
     updated_at = pg_catalog.now()
   WHERE missionary.tenant_id = p_tenant_id
     AND missionary.id = v_worker
     AND missionary.profile_id = v_login
  RETURNING missionary.* INTO v_row;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'The worker record changed during the write; nothing was written.'
      USING ERRCODE = '40001', HINT = 'worker_record_changed';
  END IF;
  RETURN NEXT v_row;
END;
$$;

CREATE FUNCTION public.missionary_workspace_tasks(p_tenant_id UUID, p_assignment_id UUID)
RETURNS SETOF public.missionary_tasks
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN QUERY
  SELECT task.id, task.missionary_id,
    CASE WHEN donor.ministry_assignment_id = task.ministry_assignment_id THEN donor.id END AS donor_id,
    task.title, task.description, task.task_type, task.status, task.priority,
    task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
    task.tenant_id, task.ministry_assignment_id
    FROM public.missionary_tasks AS task
    LEFT JOIN public.donors AS donor
      ON donor.id = task.donor_id
     AND donor.tenant_id = task.tenant_id
   WHERE task.tenant_id = p_tenant_id
     AND task.ministry_assignment_id = v_worker;
END;
$$;

CREATE FUNCTION public.missionary_workspace_task_write(
  p_tenant_id UUID,
  p_assignment_id UUID,
  p_operation TEXT,
  p_id UUID,
  p_patch JSONB
)
RETURNS SETOF public.missionary_tasks
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
  v_login UUID;
  -- A key in a patch is ignored, as the released writer does; the key
  -- trigger derives it.
  v_patch JSONB := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';
  v_task public.missionary_tasks;
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  SELECT membership.user_id
    INTO v_login
    FROM authz.memberships AS membership
   WHERE membership.id = p_assignment_id;

  IF p_operation = 'create' THEN
    INSERT INTO public.missionary_tasks AS task (
      tenant_id, missionary_id, donor_id, title, description, task_type,
      status, priority, sort_key, due_date, completed_at
    )
    SELECT
      p_tenant_id, v_login, patch.donor_id, patch.title, patch.description, patch.task_type,
      COALESCE(patch.status, 'pending'), COALESCE(patch.priority, 'medium'),
      COALESCE(patch.sort_key, 0), patch.due_date, patch.completed_at
      FROM pg_catalog.jsonb_populate_record(NULL::public.missionary_tasks, v_patch) AS patch
      LEFT JOIN public.donors AS donor
        ON donor.id = patch.donor_id
       AND donor.tenant_id = p_tenant_id
       AND donor.ministry_assignment_id = v_worker
     WHERE donor.id IS NOT NULL OR patch.donor_id IS NULL
    RETURNING task.* INTO v_task;

  ELSIF p_operation = 'update' THEN
    WITH hidden_donors AS NOT MATERIALIZED (
      SELECT donor.id
        FROM public.donors AS donor
       WHERE donor.tenant_id = p_tenant_id
         AND donor.ministry_assignment_id IS DISTINCT FROM v_worker
    )
    UPDATE public.missionary_tasks AS task
       SET (
         donor_id, title, description, task_type, status,
         priority, sort_key, due_date, completed_at
       ) = (
         SELECT
           COALESCE(patch.donor_id, (SELECT id FROM hidden_donors WHERE id = task.donor_id)),
           patch.title, patch.description, patch.task_type, patch.status,
           patch.priority, patch.sort_key, patch.due_date, patch.completed_at
           FROM pg_catalog.jsonb_populate_record(task, v_patch) AS patch
       ),
       updated_at = pg_catalog.now()
     WHERE task.id = p_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
       AND (
         NOT (v_patch ? 'donor_id')
         OR (v_patch->>'donor_id') IS NULL
         OR EXISTS (
           SELECT 1
             FROM public.donors AS donor
            WHERE donor.id = (v_patch->>'donor_id')::UUID
              AND donor.tenant_id = p_tenant_id
              AND donor.ministry_assignment_id = v_worker
         )
       )
    RETURNING task.id, task.missionary_id,
      (
        SELECT donor.id
          FROM public.donors AS donor
         WHERE donor.id = task.donor_id
           AND donor.tenant_id = p_tenant_id
           AND donor.ministry_assignment_id = v_worker
      ),
      task.title, task.description, task.task_type, task.status, task.priority,
      task.sort_key, task.due_date, task.completed_at, task.created_at, task.updated_at,
      task.tenant_id, task.ministry_assignment_id
    INTO v_task;

  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.missionary_tasks AS task
     WHERE task.id = p_id
       AND task.tenant_id = p_tenant_id
       AND task.ministry_assignment_id = v_worker
    RETURNING task.* INTO v_task;

  ELSE
    RAISE EXCEPTION 'invalid task operation' USING ERRCODE = '22023';
  END IF;

  IF v_task.id IS NULL THEN
    RETURN;
  END IF;
  IF v_task.ministry_assignment_id IS DISTINCT FROM v_worker THEN
    RAISE EXCEPTION 'The worker record changed during the write; nothing was written.'
      USING ERRCODE = '40001', HINT = 'worker_record_changed';
  END IF;
  RETURN NEXT v_task;
END;
$$;

CREATE FUNCTION public.missionary_workspace_activities(p_tenant_id UUID, p_assignment_id UUID, p_donor_ids UUID[])
RETURNS SETOF public.donor_activities
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN QUERY
  SELECT activity.*
    FROM public.donor_activities AS activity
    JOIN public.donors AS donor
      ON donor.id = activity.donor_id
     AND donor.tenant_id = activity.tenant_id
   WHERE activity.tenant_id = p_tenant_id
     AND activity.donor_id = ANY (p_donor_ids)
     AND donor.ministry_assignment_id = v_worker;
END;
$$;

CREATE FUNCTION public.missionary_workspace_activity_create(
  p_tenant_id UUID,
  p_assignment_id UUID,
  p_donor_id UUID,
  p_type TEXT,
  p_title TEXT,
  p_note TEXT,
  p_date TIMESTAMPTZ
)
RETURNS SETOF public.donor_activities
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
  v_login UUID;
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  SELECT membership.user_id
    INTO v_login
    FROM authz.memberships AS membership
   WHERE membership.id = p_assignment_id;
  -- The key lock of (organization, login), which a re-link of a worker row
  -- of that login also takes (20261127060200): a re-link in flight commits
  -- first and the donor read below sees its re-derived key (nothing
  -- written), or it waits for this transaction.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('ministry_assignment_key'),
    pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_login::TEXT)
  );
  PERFORM 1
     FROM public.donors AS donor
    WHERE donor.id = p_donor_id
      AND donor.tenant_id = p_tenant_id
      AND donor.ministry_assignment_id = v_worker;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  RETURN QUERY
  INSERT INTO public.donor_activities AS activity (tenant_id, donor_id, type, title, description, date)
  VALUES (p_tenant_id, p_donor_id, p_type, p_title, p_note, p_date)
  RETURNING activity.*;
END;
$$;

CREATE FUNCTION public.missionary_workspace_follower_requests(p_tenant_id UUID, p_assignment_id UUID)
RETURNS TABLE (
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_total_given BIGINT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN QUERY
  SELECT request.id, request.donor_id, request.status, request.access_level,
         request.created_at, request.updated_at,
         donor.name, donor.avatar_url, donor.total_given,
         donor.giving_preferences, public.donor_is_restricted_party(donor)
    FROM public.follower_requests AS request
    JOIN public.donors AS donor
      ON donor.id = request.donor_id
     AND donor.tenant_id = request.tenant_id
   WHERE request.tenant_id = p_tenant_id
     AND request.ministry_assignment_id = v_worker;
END;
$$;

CREATE FUNCTION public.missionary_workspace_follower_request_write(
  p_tenant_id UUID,
  p_assignment_id UUID,
  p_operation TEXT,
  p_id UUID,
  p_status TEXT,
  p_access_level TEXT
)
RETURNS TABLE (
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_total_given BIGINT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
  v_request public.follower_requests;
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;

  IF p_operation = 'update' AND p_status IN ('approved', 'rejected') THEN
    UPDATE public.follower_requests AS request
       SET status = p_status,
           resolved_at = pg_catalog.now(),
           updated_at = pg_catalog.now(),
           access_level = CASE
             WHEN p_access_level IN ('view', 'comment') THEN p_access_level
             ELSE request.access_level
           END
     WHERE request.id = p_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.follower_requests AS request
     WHERE request.id = p_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSE
    RAISE EXCEPTION 'invalid follower request operation' USING ERRCODE = '22023';
  END IF;

  IF v_request.id IS NULL THEN
    RETURN;
  END IF;
  IF v_request.ministry_assignment_id IS DISTINCT FROM v_worker THEN
    RAISE EXCEPTION 'The worker record changed during the write; nothing was written.'
      USING ERRCODE = '40001', HINT = 'worker_record_changed';
  END IF;
  RETURN QUERY
  SELECT v_request.id, v_request.donor_id, v_request.status, v_request.access_level,
         v_request.created_at, v_request.updated_at,
         donor.name, donor.avatar_url, donor.total_given,
         donor.giving_preferences, public.donor_is_restricted_party(donor)
    FROM public.donors AS donor
   WHERE donor.id = v_request.donor_id
     AND donor.tenant_id = v_request.tenant_id;
END;
$$;

COMMENT ON FUNCTION public.missionary_workspace_record(UUID, UUID) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the caller''s own worker row through authz.workspace_assignment; 55000 (worker_record_not_set_up) when it places none. Beside missionary_own_record, which the released build calls.';
COMMENT ON FUNCTION public.missionary_workspace_record_write(UUID, UUID, JSONB) IS
  'Missionary workspace (AL-2678, WP5 rest part C): writes the resolved worker row''s profile fields; 55000 when unplaced, 40001 (worker_record_changed) when its login changed during the write.';
COMMENT ON FUNCTION public.missionary_workspace_tasks(UUID, UUID) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the tasks carrying the resolved worker''s key, a donor shown only when it carries the same key; 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_task_write(UUID, UUID, TEXT, UUID, JSONB) IS
  'Missionary workspace (AL-2678, WP5 rest part C): creates, edits or deletes the resolved worker''s tasks; a created task names the worker''s login and the key trigger derives its key, which must be the resolved worker''s (else 40001, worker_record_changed, nothing written); 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_activities(UUID, UUID, UUID[]) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the activities of the named donors that carry the resolved worker''s key; 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_activity_create(UUID, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) IS
  'Missionary workspace (AL-2678, WP5 rest part C): records an activity on a donor carrying the resolved worker''s key, read under the key lock of the organization and login; nothing when it does not; 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the follower requests carrying the resolved worker''s key with their donor joined by (tenant_id, donor_id) and its masking inputs; 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_follower_request_write(UUID, UUID, TEXT, UUID, TEXT, TEXT) IS
  'Missionary workspace (AL-2678, WP5 rest part C): approves, rejects or deletes a follower request carrying the resolved worker''s key, answering it with its donor joined in SQL; 55000 when unplaced.';

DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'authz.workspace_assignment(uuid,uuid)',
    'public.missionary_workspace_record(uuid,uuid)',
    'public.missionary_workspace_record_write(uuid,uuid,jsonb)',
    'public.missionary_workspace_tasks(uuid,uuid)',
    'public.missionary_workspace_task_write(uuid,uuid,text,uuid,jsonb)',
    'public.missionary_workspace_activities(uuid,uuid,uuid[])',
    'public.missionary_workspace_activity_create(uuid,uuid,uuid,text,text,text,timestamptz)',
    'public.missionary_workspace_follower_requests(uuid,uuid)',
    'public.missionary_workspace_follower_request_write(uuid,uuid,text,uuid,text,text)'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
