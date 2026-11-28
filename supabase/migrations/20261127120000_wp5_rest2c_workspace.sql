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
-- 2. authz.workspace_place_for_write(tenant, membership): the writers'
--    placement. It takes the key lock (ministry_assignment_key,
--    organization:login) first, the lock every write of a worker row of
--    that login takes for its old and new login (20261127060200), then
--    resolves, so a re-link either commits first and the caller it no
--    longer places is refused (55000), or waits until the write commits
--    (fix round C6).
-- 3. Ten entries beside the released handlers, which keep their names,
--    arguments, answers, donor masking and grants (working rule 1):
--    missionary_workspace_record, _record_write, _tasks, _task_write,
--    _activities, _activity_create, _follower_requests,
--    _follower_request_write, _post_delete and _donor_write. Each takes
--    (tenant, membership), never a profile or worker id, resolves the
--    worker once, and:
--    - refuses a caller the resolver cannot place with 55000, hint
--      worker_record_not_set_up: reads and writes alike, never an empty
--      list and never a write;
--    - scopes children by (tenant_id, ministry_assignment_id = the worker);
--      a row with no key is not shown (ruling 3);
--    - shows a task's donor only when that donor carries the task's key;
--      returns the donor's masking inputs (giving_preferences,
--      donor_is_restricted_party) for the server's redaction, unchanged;
--    - joins a follower request's donor by (tenant_id, donor_id) in SQL,
--      never through PostgREST's single-column hint (invariant 4).
--    The task, activity, follower-request, update-delete and partner-edit
--    writers place through workspace_place_for_write, then decide in the
--    statement that writes; they answer nothing (the routes' 404) for a
--    row that is not the worker's. The update delete removes only an
--    update the caller authored under the worker's key (the own lane's one
--    predicate, fix round C3) and writes its audit row; the partner edit
--    and the activity write only a partner carrying the key that is shown:
--    explicitly not anonymous and no restricted person (fix round C2); the
--    edit writes only its own columns. The record write is the one writer
--    that locks no key: it writes the worker row itself, which a re-link
--    holds before it asks for the key, so its UPDATE re-reads the row's
--    login under the row lock and refuses with 40001, hint
--    worker_record_changed, when a re-link changed it.
--
-- All twelve: owned by postgres, SECURITY INVOKER, search_path '', EXECUTE
-- for service_role only. The writers need service_role's table privileges,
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
--   DROP FUNCTION public.missionary_workspace_donor_write(UUID, UUID, UUID, JSONB);
--   DROP FUNCTION public.missionary_workspace_post_delete(UUID, UUID, UUID, TEXT, TEXT);
--   DROP FUNCTION public.missionary_workspace_follower_request_write(UUID, UUID, TEXT, UUID, TEXT, TEXT);
--   DROP FUNCTION public.missionary_workspace_follower_requests(UUID, UUID);
--   DROP FUNCTION public.missionary_workspace_activity_create(UUID, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ);
--   DROP FUNCTION public.missionary_workspace_activities(UUID, UUID, UUID[]);
--   DROP FUNCTION public.missionary_workspace_task_write(UUID, UUID, TEXT, UUID, JSONB);
--   DROP FUNCTION public.missionary_workspace_tasks(UUID, UUID);
--   DROP FUNCTION public.missionary_workspace_record_write(UUID, UUID, JSONB);
--   DROP FUNCTION public.missionary_workspace_record(UUID, UUID);
--   DROP FUNCTION authz.workspace_place_for_write(UUID, UUID);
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

-- 2. The writers' placement.
CREATE FUNCTION authz.workspace_place_for_write(
  p_tenant_id UUID,
  p_assignment_id UUID,
  OUT worker UUID,
  OUT login UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  SELECT membership.user_id
    INTO login
    FROM authz.memberships AS membership
   WHERE membership.id = p_assignment_id
     AND membership.tenant_id = p_tenant_id;
  IF login IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('ministry_assignment_key'),
      pg_catalog.hashtext(p_tenant_id::TEXT || ':' || login::TEXT)
    );
  END IF;
  SELECT authz.workspace_assignment(p_tenant_id, p_assignment_id)
    INTO worker;
  IF worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
END;
$$;
COMMENT ON FUNCTION authz.workspace_place_for_write(UUID, UUID) IS
  'The missionary workspace writers'' placement (AL-2678, WP5 rest part C, fix round C6): takes the key lock (ministry_assignment_key, organization:login) of the membership''s login, which every write of a worker row of that login takes, then answers authz.workspace_assignment and the login; 55000 (worker_record_not_set_up) when it places none. A re-link either commits first and is seen, or waits until the caller''s transaction ends.';

-- 3. The entries.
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
  v_worker UUID;
  v_login UUID;
  -- A key in a patch is ignored, as the released writer does; the key
  -- trigger derives it.
  v_patch JSONB := COALESCE(p_patch, '{}'::JSONB) - 'ministry_assignment_id';
  v_task public.missionary_tasks;
BEGIN
  SELECT placed.worker, placed.login
    INTO v_worker, v_login
    FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;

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
  v_worker UUID;
BEGIN
  SELECT placed.worker
    INTO v_worker
    FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;
  RETURN QUERY
  INSERT INTO public.donor_activities AS activity (tenant_id, donor_id, type, title, description, date)
  SELECT p_tenant_id, donor.id, p_type, p_title, p_note, p_date
    FROM public.donors AS donor
   WHERE donor.id = p_donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.ministry_assignment_id = v_worker
     AND donor.giving_preferences @> '{"defaultAnonymousToRecipient": false}'::JSONB
     AND NOT public.donor_is_restricted_party(donor)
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
  v_worker UUID;
  v_request public.follower_requests;
BEGIN
  SELECT placed.worker
    INTO v_worker
    FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;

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

CREATE FUNCTION public.missionary_workspace_post_delete(
  p_tenant_id UUID,
  p_assignment_id UUID,
  p_post_id UUID,
  p_ip_address TEXT,
  p_user_agent TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID;
  v_login UUID;
  v_post UUID;
BEGIN
  SELECT placed.worker, placed.login
    INTO v_worker, v_login
    FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;
  DELETE FROM public.posts AS post
   WHERE post.id = p_post_id
     AND post.tenant_id = p_tenant_id
     AND post.ministry_assignment_id = v_worker
     AND post.author_user_id = v_login
  RETURNING post.id INTO v_post;
  IF v_post IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details, ip_address, user_agent
  )
  VALUES (
    p_tenant_id, v_login, 'post_deleted', 'post', v_post::TEXT, '{}'::JSONB, p_ip_address, p_user_agent
  );
  RETURN v_post;
END;
$$;

CREATE FUNCTION public.missionary_workspace_donor_write(
  p_tenant_id UUID,
  p_assignment_id UUID,
  p_donor_id UUID,
  p_patch JSONB
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID;
  v_patch JSONB := COALESCE(p_patch, '{}'::JSONB);
  v_donor UUID;
BEGIN
  SELECT placed.worker
    INTO v_worker
    FROM authz.workspace_place_for_write(p_tenant_id, p_assignment_id) AS placed;
  UPDATE public.donors AS donor
     SET (
       name, phone, mobile, work_phone, preferred_contact, type, status,
       frequency, location, website, organization, title, spouse, birthday,
       anniversary, notes, address, tags
     ) = (
       SELECT patch.name, patch.phone, patch.mobile, patch.work_phone,
              patch.preferred_contact, patch.type, patch.status, patch.frequency,
              patch.location, patch.website, patch.organization, patch.title,
              patch.spouse, patch.birthday, patch.anniversary, patch.notes,
              patch.address, patch.tags
         FROM pg_catalog.jsonb_populate_record(donor, v_patch) AS patch
     ),
     updated_at = pg_catalog.now()
   WHERE donor.id = p_donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.ministry_assignment_id = v_worker
     AND donor.giving_preferences @> '{"defaultAnonymousToRecipient": false}'::JSONB
     AND NOT public.donor_is_restricted_party(donor)
  RETURNING donor.id INTO v_donor;
  RETURN v_donor;
END;
$$;

COMMENT ON FUNCTION public.missionary_workspace_record(UUID, UUID) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the caller''s own worker row through authz.workspace_assignment; 55000 (worker_record_not_set_up) when it places none. Beside missionary_own_record, which the released build calls.';
COMMENT ON FUNCTION public.missionary_workspace_record_write(UUID, UUID, JSONB) IS
  'Missionary workspace (AL-2678, WP5 rest part C): writes the resolved worker row''s profile fields, re-reading its login under the row lock; 55000 when unplaced, 40001 (worker_record_changed) when a re-link changed its login during the write. It takes no key lock: a re-link holds the worker row before it asks for the key.';
COMMENT ON FUNCTION public.missionary_workspace_tasks(UUID, UUID) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the tasks carrying the resolved worker''s key, a donor shown only when it carries the same key; 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_task_write(UUID, UUID, TEXT, UUID, JSONB) IS
  'Missionary workspace (AL-2678, WP5 rest part C): creates, edits or deletes the resolved worker''s tasks, placed through authz.workspace_place_for_write under the login''s key lock; a created task names the worker''s login, so the key trigger derives the worker''s key; nothing for a task not the worker''s; 55000 when unplaced, also when a re-link committed first.';
COMMENT ON FUNCTION public.missionary_workspace_activities(UUID, UUID, UUID[]) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the activities of the named donors that carry the resolved worker''s key; 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_activity_create(UUID, UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) IS
  'Missionary workspace (AL-2678, WP5 rest part C): records an activity on a donor that carries the resolved worker''s key and is shown (explicitly not anonymous, no restricted person), decided in the insert, placed under the login''s key lock; nothing when it is not; 55000 when unplaced, also when a re-link committed first.';
COMMENT ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) IS
  'Missionary workspace (AL-2678, WP5 rest part C): the follower requests carrying the resolved worker''s key with their donor joined by (tenant_id, donor_id) and its masking inputs; 55000 when unplaced.';
COMMENT ON FUNCTION public.missionary_workspace_follower_request_write(UUID, UUID, TEXT, UUID, TEXT, TEXT) IS
  'Missionary workspace (AL-2678, WP5 rest part C): approves, rejects or deletes a follower request carrying the resolved worker''s key, placed under the login''s key lock, answering it with its donor joined in SQL; nothing for a request not the worker''s; 55000 when unplaced, also when a re-link committed first.';
COMMENT ON FUNCTION public.missionary_workspace_post_delete(UUID, UUID, UUID, TEXT, TEXT) IS
  'Missionary workspace (AL-2678, WP5 rest part C, fix rounds C2 and C3): deletes an update the caller authored under the resolved worker''s key (the own lane''s one predicate) and writes its post_deleted audit row, placed under the login''s key lock; NULL for any other update; 55000 when unplaced, also when a re-link committed first.';
COMMENT ON FUNCTION public.missionary_workspace_donor_write(UUID, UUID, UUID, JSONB) IS
  'Missionary workspace (AL-2678, WP5 rest part C, fix round C2): writes a partner''s editable columns (name, phones, preferred contact, type, status, frequency, location, website, organization, title, spouse, dates, notes, address, tags) from the patch, only on a partner carrying the resolved worker''s key that is shown (explicitly not anonymous, no restricted person), decided in the update, placed under the login''s key lock; NULL otherwise; 55000 when unplaced, also when a re-link committed first.';

DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'authz.workspace_assignment(uuid,uuid)',
    'authz.workspace_place_for_write(uuid,uuid)',
    'public.missionary_workspace_post_delete(uuid,uuid,uuid,text,text)',
    'public.missionary_workspace_donor_write(uuid,uuid,uuid,jsonb)',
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
