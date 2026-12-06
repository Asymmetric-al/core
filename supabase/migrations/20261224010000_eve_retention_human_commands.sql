-- AL-2681 (the Eve human commands, pull request A). Storing an Eve replay
-- artifact and setting or clearing a retention hold become human commands of
-- the command lane, run on the caller's own session. None takes an
-- organization or an actor: the organization is the request's
-- (authz.request_tenant_id(), which the server sets from the selected
-- assignment) and the actor is the session's caller.
--
-- 1. authz.assignment_capabilities(uuid), replaced whole: its text from
--    20261126200200 with one row added, ('tenant_administration',
--    'eve.manage'), so the tenant-administrator grant alone holds eve.manage
--    (packages/auth/capabilities/registry.ts and bundles.ts; the parity suite
--    issue-2675/capability-parity compares the two). It states PARALLEL SAFE,
--    the mark 20261220030000 gave the function, because a CREATE OR REPLACE
--    resets every mark it does not state; its volatility, security and
--    search path are stated as they stand. Nothing else changes.
-- 2. private.eve_retention_category(category): a category's retention days
--    and whether it is metadata only, for the guard; a postgres-owned
--    definer, so the guard reads one category and not the global table.
-- 3. What the guard may do for the commands, and nothing more: read the
--    run's initiator; read an artifact's kind, insert a pending artifact,
--    complete it and delete it; read a hold's id, insert a hold and clear it.
--    Its existing grants on the four retention tables stay.
-- 4. Five guard-owned definers, each opening with
--    tenant_guard.begin_human_command(<tenant>, 'eve.manage'):
--    prepare_eve_replay_artifact(tenant, run, kind, summary) chooses the id,
--    the path <tenant>/<caller>/<id>.(json|txt) and the expiry, and writes the
--    pending row and its lifecycle row; complete_eve_replay_artifact(tenant,
--    artifact, type, size, sha256) and abandon_eve_replay_artifact(tenant,
--    artifact) act only on a pending row of the organization that the caller
--    registered (missing_eve_replay_artifact otherwise);
--    set_eve_retention_hold(tenant, type, scope, target, reason) and
--    clear_eve_retention_hold(tenant, hold, reason) keep the branches,
--    locks and lifecycle rows of the functions they replace, inside the
--    organization. A run, artifact, record or hold of another organization
--    answers as missing (or, for a run, eve_replay_run_owner_mismatch) and
--    nothing changes there.
--    Each refuses what the route refuses, so a caller who calls it directly
--    can do nothing more: complete needs the type, the size and the hash, and
--    the type of the artifact's kind (text/plain for debug, application/json
--    for replay), or answers 22023 invalid_eve_replay_artifact_upload;
--    abandon removes no artifact that an active artifact or category hold of
--    the organization keeps (eve_replay_artifact_held), and writes an
--    artifact.abandoned lifecycle row; clear needs a reason that is not
--    blank, or answers 22023 invalid_eve_retention_hold_reason.
-- 5. Five public wrappers of the same names (SECURITY INVOKER, authenticated
--    only) pass authz.request_tenant_id() and the caller's arguments.
-- 6. The service-key functions they replace are dropped:
--    prepare_eve_replay_artifact, complete_eve_replay_artifact,
--    set_eve_retention_hold and clear_eve_retention_hold with their actor
--    arguments, and public.assert_eve_retention_actor, which only they
--    called.
-- 7. The service key keeps only SELECT on eve_replay_artifacts,
--    eve_retention_holds, eve_retention_lifecycle_events and
--    eve_retention_categories: the retention page and the download read
--    them (packages/api/src/eve/retention/store.ts, control.ts), and the
--    retention run's invoker lists read them. Its INSERT, UPDATE and DELETE
--    there go.
-- 8. The lifecycle actions of public.eve_retention_lifecycle_events gain
--    artifact.abandoned, abandon's record. The check is replaced whole and
--    every stored row is checked against it.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE on public.eve_retention_lifecycle_events, whose check
--     is replaced and which is read whole to check it, until the commit
--   - ACCESS EXCLUSIVE on the replaced, dropped and new functions, and SHARE
--     UPDATE EXCLUSIVE on those whose owner, grants or comment change
--   - ACCESS SHARE on public.eve_retention_categories and authz.memberships,
--     which the new SQL bodies are checked against
--   - no lock on a table for the GRANT and REVOKE statements, which change
--     the catalog only; no row is read or written
-- If the lock limit stops it, nothing is applied; run it again when the
-- retention tables are quiet. It has run when
--   SELECT to_regprocedure('public.abandon_eve_replay_artifact(uuid)') IS NOT NULL;
-- answers true.
--
-- Between this migration and the deploy, the older build's calls of the
-- dropped functions (storing an artifact, setting or clearing a hold) answer
-- an error and write nothing; its retention page, downloads and retention
-- runs work as before. So no retention run is started between this migration
-- and the promotion of apps/admin: meanwhile nobody can place a hold before
-- it. A hold that exists before the migration is honoured throughout. An
-- upload in flight on the older build leaves one pending row with no file,
-- which expires by itself.
--
-- Down, an operator's last resort, only after the build that calls these
-- commands is rolled back. Rows written meanwhile stay, and the lifecycle
-- actions keep artifact.abandoned, which those rows may hold. It leaves each
-- function it restores as it was before this migration: created by postgres,
-- which owns it, from the text named, then the same REVOKE and GRANT as
-- there, so only service_role may execute the four service-key functions,
-- and public.assert_eve_retention_actor keeps no grant but the one hosted
-- default privileges give service_role. authz.assignment_capabilities is
-- replaced in place, keeps its grants, takes back its comment and keeps the
-- PARALLEL SAFE mark of 20261220030000. As written:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.prepare_eve_replay_artifact(uuid, text, text);
--   DROP FUNCTION public.complete_eve_replay_artifact(uuid, text, bigint, text);
--   DROP FUNCTION public.abandon_eve_replay_artifact(uuid);
--   DROP FUNCTION public.set_eve_retention_hold(text, text, text, text);
--   DROP FUNCTION public.clear_eve_retention_hold(uuid, text);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.prepare_eve_replay_artifact(uuid, uuid, text, text);
--   DROP FUNCTION tenant_guard.complete_eve_replay_artifact(uuid, uuid, text, bigint, text);
--   DROP FUNCTION tenant_guard.abandon_eve_replay_artifact(uuid, uuid);
--   DROP FUNCTION tenant_guard.set_eve_retention_hold(uuid, text, text, text, text);
--   DROP FUNCTION tenant_guard.clear_eve_retention_hold(uuid, uuid, text);
--   RESET ROLE;
--   DROP FUNCTION private.eve_retention_category(text);
--   REVOKE SELECT (initiated_by_profile_id) ON TABLE public.eve_run_summaries FROM tenant_guard;
--   REVOKE SELECT (artifact_kind),
--     INSERT (id, tenant_id, owner_profile_id, run_id, category, artifact_kind,
--     storage_path, redacted_summary, expires_at),
--     UPDATE (content_type, byte_size, sha256, uploaded_at), DELETE
--     ON TABLE public.eve_replay_artifacts FROM tenant_guard;
--   REVOKE SELECT (id),
--     INSERT (id, tenant_id, hold_type, scope_type, target_id, reason, set_by_profile_id),
--     UPDATE (status, cleared_by_profile_id, cleared_reason, cleared_at, updated_at)
--     ON TABLE public.eve_retention_holds FROM tenant_guard;
--   GRANT INSERT, UPDATE, DELETE ON TABLE public.eve_replay_artifacts,
--     public.eve_retention_holds, public.eve_retention_lifecycle_events,
--     public.eve_retention_categories TO service_role;
--   <20261119135600_wp2c_eve_actor_checks_operator_list.sql lines 121-163, verbatim>
--   REVOKE ALL ON FUNCTION public.assert_eve_retention_actor(UUID, UUID, TEXT)
--     FROM PUBLIC, anon, authenticated;
--   <20260718022535_eve_retention_replay_tracer.sql lines 157-215, verbatim>
--   REVOKE ALL ON FUNCTION public.prepare_eve_replay_artifact(UUID, UUID, UUID, TEXT, UUID, TEXT, TEXT, TEXT)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.prepare_eve_replay_artifact(UUID, UUID, UUID, TEXT, UUID, TEXT, TEXT, TEXT)
--     TO service_role;
--   <20260718022535_eve_retention_replay_tracer.sql lines 217-248, verbatim>
--   REVOKE ALL ON FUNCTION public.complete_eve_replay_artifact(UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.complete_eve_replay_artifact(UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT)
--     TO service_role;
--   <20260718022535_eve_retention_replay_tracer.sql lines 341-371, verbatim>
--   REVOKE ALL ON FUNCTION public.clear_eve_retention_hold(UUID, UUID, UUID, TEXT, TEXT)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.clear_eve_retention_hold(UUID, UUID, UUID, TEXT, TEXT)
--     TO service_role;
--   <20261223010000_eve_retention_lane_guard.sql lines 1007-1093, verbatim>
--   REVOKE ALL ON FUNCTION public.set_eve_retention_hold(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.set_eve_retention_hold(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
--     TO service_role;
--   <20261126200200_wp5_rest_add_partner.sql lines 100-224, verbatim: the
--     function and its comment>
--   ALTER FUNCTION authz.assignment_capabilities(uuid) PARALLEL SAFE;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. The capability mirror.
CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id UUID)
RETURNS TEXT[]
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'contributions.retry_crm_post'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.retry_crm_post'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'eve.manage'),

      ('missionary_partners', 'partners.add')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$$;

COMMENT ON FUNCTION authz.assignment_capabilities(UUID) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2681 adds eve.manage to the tenant-administrator grant).';

ALTER FUNCTION authz.assignment_capabilities(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(UUID) TO tenant_guard;

-- 2. A category's retention, for the guard.
CREATE FUNCTION private.eve_retention_category(p_category TEXT)
RETURNS TABLE (retention_days INTEGER, metadata_only BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.retention_days, c.metadata_only
    FROM public.eve_retention_categories AS c
   WHERE c.category = p_category;
$$;

COMMENT ON FUNCTION private.eve_retention_category(TEXT) IS
  'One Eve retention category''s retention days and whether it is metadata '
  'only. For tenant_guard''s Eve human commands only (AL-2681).';

ALTER FUNCTION private.eve_retention_category(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_retention_category(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_retention_category(TEXT) TO tenant_guard;

-- 3. What the guard may do for the commands.
GRANT SELECT (initiated_by_profile_id) ON TABLE public.eve_run_summaries TO tenant_guard;
GRANT SELECT (artifact_kind),
  INSERT (id, tenant_id, owner_profile_id, run_id, category, artifact_kind,
    storage_path, redacted_summary, expires_at),
  UPDATE (content_type, byte_size, sha256, uploaded_at),
  DELETE
  ON TABLE public.eve_replay_artifacts TO tenant_guard;
GRANT SELECT (id),
  INSERT (id, tenant_id, hold_type, scope_type, target_id, reason, set_by_profile_id),
  UPDATE (status, cleared_by_profile_id, cleared_reason, cleared_at, updated_at)
  ON TABLE public.eve_retention_holds TO tenant_guard;

-- 8. Abandon's lifecycle record.
ALTER TABLE public.eve_retention_lifecycle_events
  DROP CONSTRAINT eve_retention_lifecycle_events_action_check,
  ADD CONSTRAINT eve_retention_lifecycle_events_action_check CHECK (action IN (
    'artifact.registered', 'artifact.uploaded', 'artifact.expiry_claimed',
    'artifact.expired', 'artifact.abandoned', 'hold.set', 'hold.cleared',
    'records.expired', 'category.updated'
  ));

-- 6. The service-key functions the commands replace.
DROP FUNCTION public.prepare_eve_replay_artifact(UUID, UUID, UUID, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION public.complete_eve_replay_artifact(UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT);
DROP FUNCTION public.set_eve_retention_hold(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION public.clear_eve_retention_hold(UUID, UUID, UUID, TEXT, TEXT);
DROP FUNCTION public.assert_eve_retention_actor(UUID, UUID, TEXT);

-- 4. The guard's commands.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.prepare_eve_replay_artifact(
  p_tenant_id UUID,
  p_run_id UUID,
  p_artifact_kind TEXT,
  p_redacted_summary TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_days INTEGER;
  v_metadata_only BOOLEAN;
  v_id UUID;
  v_path TEXT;
  v_expires_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_artifact_kind IS NULL OR p_artifact_kind NOT IN ('replay', 'debug') THEN
    RAISE EXCEPTION 'invalid_eve_replay_artifact_kind' USING ERRCODE = '22023';
  END IF;
  IF p_run_id IS NOT NULL THEN
    PERFORM 1 FROM public.eve_run_summaries AS run_summary
     WHERE run_summary.id = p_run_id
       AND run_summary.tenant_id = v_ctx.tenant_id
       AND run_summary.initiated_by_profile_id = v_actor
       FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'eve_replay_run_owner_mismatch'; END IF;
  END IF;
  SELECT c.retention_days, c.metadata_only
    INTO STRICT v_days, v_metadata_only
    FROM private.eve_retention_category('replay_artifact') AS c;
  IF v_metadata_only THEN
    RAISE EXCEPTION 'eve_retention_metadata_only_category_mismatch';
  END IF;
  v_id := pg_catalog.gen_random_uuid();
  v_path := v_ctx.tenant_id::TEXT || '/' || v_actor::TEXT || '/' || v_id::TEXT
    || CASE WHEN p_artifact_kind = 'debug' THEN '.txt' ELSE '.json' END;
  v_expires_at := pg_catalog.now() + pg_catalog.make_interval(days => v_days);
  INSERT INTO public.eve_replay_artifacts (
    id, tenant_id, owner_profile_id, run_id, category, artifact_kind,
    storage_path, redacted_summary, expires_at
  ) VALUES (
    v_id, v_ctx.tenant_id, v_actor, p_run_id, 'replay_artifact',
    p_artifact_kind, v_path, p_redacted_summary, v_expires_at
  );
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'artifact.registered', 'artifact', v_id::TEXT,
    pg_catalog.jsonb_build_object('category', 'replay_artifact', 'expiresAt', v_expires_at)
  );
  RETURN pg_catalog.jsonb_build_object(
    'artifactId', v_id,
    'storagePath', v_path,
    'expiresAt', v_expires_at
  );
END;
$$;

CREATE FUNCTION tenant_guard.complete_eve_replay_artifact(
  p_tenant_id UUID,
  p_artifact_id UUID,
  p_content_type TEXT,
  p_byte_size BIGINT,
  p_sha256 TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_kind TEXT;
  v_type TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_content_type IS NULL OR p_byte_size IS NULL OR p_sha256 IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_replay_artifact_upload' USING ERRCODE = '22023';
  END IF;
  SELECT artifact.artifact_kind INTO v_kind
    FROM public.eve_replay_artifacts AS artifact
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id
     AND artifact.owner_profile_id = v_actor
     AND artifact.status = 'upload_pending'
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_replay_artifact'; END IF;
  v_type := CASE v_kind WHEN 'debug' THEN 'text/plain' ELSE 'application/json' END;
  IF p_content_type <> v_type THEN
    RAISE EXCEPTION 'invalid_eve_replay_artifact_upload' USING ERRCODE = '22023';
  END IF;
  UPDATE public.eve_replay_artifacts AS artifact SET
      content_type = p_content_type, byte_size = p_byte_size,
      sha256 = pg_catalog.lower(p_sha256), status = 'available',
      uploaded_at = pg_catalog.now(), updated_at = pg_catalog.now()
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id;
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'artifact.uploaded', 'artifact', p_artifact_id::TEXT,
    pg_catalog.jsonb_build_object('byteSize', p_byte_size, 'contentType', p_content_type)
  );
  RETURN pg_catalog.jsonb_build_object('artifactId', p_artifact_id, 'completed', true);
END;
$$;

CREATE FUNCTION tenant_guard.abandon_eve_replay_artifact(
  p_tenant_id UUID,
  p_artifact_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_category TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  -- The row lock orders abandon with set_eve_retention_hold, which locks the
  -- artifact rows a hold would keep before it inserts the hold.
  SELECT artifact.category INTO v_category
    FROM public.eve_replay_artifacts AS artifact
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id
     AND artifact.owner_profile_id = v_actor
     AND artifact.status = 'upload_pending'
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_replay_artifact'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.eve_retention_holds AS hold
     WHERE hold.tenant_id = v_ctx.tenant_id
       AND hold.status = 'active'
       AND ((hold.scope_type = 'artifact' AND hold.target_id = p_artifact_id::TEXT)
         OR (hold.scope_type = 'category' AND hold.target_id = v_category))
  ) THEN
    RAISE EXCEPTION 'eve_replay_artifact_held';
  END IF;
  DELETE FROM public.eve_replay_artifacts AS artifact
   WHERE artifact.id = p_artifact_id
     AND artifact.tenant_id = v_ctx.tenant_id;
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'artifact.abandoned', 'artifact', p_artifact_id::TEXT,
    pg_catalog.jsonb_build_object('category', v_category)
  );
  RETURN pg_catalog.jsonb_build_object('artifactId', p_artifact_id, 'abandoned', true);
END;
$$;

CREATE FUNCTION tenant_guard.set_eve_retention_hold(
  p_tenant_id UUID,
  p_hold_type TEXT,
  p_scope_type TEXT,
  p_target_id TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_hold_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  v_hold_id := pg_catalog.gen_random_uuid();
  -- Row locks cannot serialize a category hold with every record expiry snapshot.
  IF p_scope_type IN ('category', 'audit_event', 'run_summary') THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0)
    );
  END IF;
  IF p_scope_type = 'artifact' THEN
    PERFORM 1 FROM public.eve_replay_artifacts AS artifact
     WHERE artifact.id::TEXT = p_target_id
       AND artifact.tenant_id = v_ctx.tenant_id
       FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_replay_artifact'; END IF;
    IF EXISTS (
      SELECT 1 FROM public.eve_replay_artifacts AS artifact
       WHERE artifact.id::TEXT = p_target_id
         AND artifact.tenant_id = v_ctx.tenant_id
         AND artifact.deletion_started_at > pg_catalog.now() - INTERVAL '15 minutes'
    ) THEN
      RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
    END IF;
    UPDATE public.eve_replay_artifacts AS artifact SET
        deletion_started_at = NULL, updated_at = pg_catalog.now()
     WHERE artifact.id::TEXT = p_target_id
       AND artifact.tenant_id = v_ctx.tenant_id
       AND artifact.deletion_started_at <= pg_catalog.now() - INTERVAL '15 minutes';
  ELSIF p_scope_type = 'category' THEN
    PERFORM 1 FROM private.eve_retention_category(p_target_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_retention_category'; END IF;
    PERFORM 1 FROM public.eve_replay_artifacts AS artifact
     WHERE artifact.tenant_id = v_ctx.tenant_id
       AND artifact.category = p_target_id
       AND artifact.status <> 'expired'
     ORDER BY artifact.id
       FOR UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.eve_replay_artifacts AS artifact
       WHERE artifact.tenant_id = v_ctx.tenant_id
         AND artifact.category = p_target_id
         AND artifact.deletion_started_at > pg_catalog.now() - INTERVAL '15 minutes'
    ) THEN
      RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
    END IF;
    UPDATE public.eve_replay_artifacts AS artifact SET
        deletion_started_at = NULL, updated_at = pg_catalog.now()
     WHERE artifact.tenant_id = v_ctx.tenant_id
       AND artifact.category = p_target_id
       AND artifact.deletion_started_at <= pg_catalog.now() - INTERVAL '15 minutes';
  ELSIF p_scope_type = 'audit_event' THEN
    PERFORM 1 FROM public.eve_audit_events AS audit_event
     WHERE audit_event.id::TEXT = p_target_id
       AND audit_event.tenant_id = v_ctx.tenant_id
       FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_audit_event'; END IF;
  ELSIF p_scope_type = 'run_summary' THEN
    PERFORM 1 FROM public.eve_run_summaries AS run_summary
     WHERE run_summary.id::TEXT = p_target_id
       AND run_summary.tenant_id = v_ctx.tenant_id
       FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_run_summary'; END IF;
  END IF;
  INSERT INTO public.eve_retention_holds (
    id, tenant_id, hold_type, scope_type, target_id, reason, set_by_profile_id
  ) VALUES (
    v_hold_id, v_ctx.tenant_id, p_hold_type, p_scope_type, p_target_id,
    pg_catalog.btrim(p_reason), v_actor
  );
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'hold.set', p_scope_type, p_target_id,
    pg_catalog.jsonb_build_object('holdId', v_hold_id, 'holdType', p_hold_type)
  );
  RETURN pg_catalog.jsonb_build_object('holdId', v_hold_id);
END;
$$;

CREATE FUNCTION tenant_guard.clear_eve_retention_hold(
  p_tenant_id UUID,
  p_hold_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_actor UUID;
  v_scope_type TEXT;
  v_target_id TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_actor := private.caller_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR pg_catalog.btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'invalid_eve_retention_hold_reason' USING ERRCODE = '22023';
  END IF;
  SELECT hold.scope_type, hold.target_id
    INTO v_scope_type, v_target_id
    FROM public.eve_retention_holds AS hold
   WHERE hold.id = p_hold_id
     AND hold.tenant_id = v_ctx.tenant_id
     AND hold.status = 'active'
     FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_retention_hold'; END IF;
  UPDATE public.eve_retention_holds AS hold SET
      status = 'cleared', cleared_by_profile_id = v_actor,
      cleared_reason = pg_catalog.btrim(p_reason), cleared_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
   WHERE hold.id = p_hold_id
     AND hold.tenant_id = v_ctx.tenant_id;
  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    v_ctx.tenant_id, v_actor, 'hold.cleared', v_scope_type, v_target_id,
    pg_catalog.jsonb_build_object('holdId', p_hold_id)
  );
  RETURN pg_catalog.jsonb_build_object('holdId', p_hold_id, 'cleared', true);
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.prepare_eve_replay_artifact(UUID, UUID, TEXT, TEXT),
  tenant_guard.complete_eve_replay_artifact(UUID, UUID, TEXT, BIGINT, TEXT),
  tenant_guard.abandon_eve_replay_artifact(UUID, UUID),
  tenant_guard.set_eve_retention_hold(UUID, TEXT, TEXT, TEXT, TEXT),
  tenant_guard.clear_eve_retention_hold(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.prepare_eve_replay_artifact(UUID, UUID, TEXT, TEXT),
  tenant_guard.complete_eve_replay_artifact(UUID, UUID, TEXT, BIGINT, TEXT),
  tenant_guard.abandon_eve_replay_artifact(UUID, UUID),
  tenant_guard.set_eve_retention_hold(UUID, TEXT, TEXT, TEXT, TEXT),
  tenant_guard.clear_eve_retention_hold(UUID, UUID, TEXT)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- 5. The public wrappers.
CREATE FUNCTION public.prepare_eve_replay_artifact(
  p_run_id UUID,
  p_artifact_kind TEXT,
  p_redacted_summary TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.prepare_eve_replay_artifact(
    authz.request_tenant_id(), p_run_id, p_artifact_kind, p_redacted_summary
  );
$$;

CREATE FUNCTION public.complete_eve_replay_artifact(
  p_artifact_id UUID,
  p_content_type TEXT,
  p_byte_size BIGINT,
  p_sha256 TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.complete_eve_replay_artifact(
    authz.request_tenant_id(), p_artifact_id, p_content_type, p_byte_size, p_sha256
  );
$$;

CREATE FUNCTION public.abandon_eve_replay_artifact(p_artifact_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.abandon_eve_replay_artifact(
    authz.request_tenant_id(), p_artifact_id
  );
$$;

CREATE FUNCTION public.set_eve_retention_hold(
  p_hold_type TEXT,
  p_scope_type TEXT,
  p_target_id TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_eve_retention_hold(
    authz.request_tenant_id(), p_hold_type, p_scope_type, p_target_id, p_reason
  );
$$;

CREATE FUNCTION public.clear_eve_retention_hold(
  p_hold_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.clear_eve_retention_hold(
    authz.request_tenant_id(), p_hold_id, p_reason
  );
$$;

ALTER FUNCTION public.prepare_eve_replay_artifact(UUID, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.complete_eve_replay_artifact(UUID, TEXT, BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.abandon_eve_replay_artifact(UUID) OWNER TO postgres;
ALTER FUNCTION public.set_eve_retention_hold(TEXT, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.clear_eve_retention_hold(UUID, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.prepare_eve_replay_artifact(UUID, TEXT, TEXT),
  public.complete_eve_replay_artifact(UUID, TEXT, BIGINT, TEXT),
  public.abandon_eve_replay_artifact(UUID),
  public.set_eve_retention_hold(TEXT, TEXT, TEXT, TEXT),
  public.clear_eve_retention_hold(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.prepare_eve_replay_artifact(UUID, TEXT, TEXT),
  public.complete_eve_replay_artifact(UUID, TEXT, BIGINT, TEXT),
  public.abandon_eve_replay_artifact(UUID),
  public.set_eve_retention_hold(TEXT, TEXT, TEXT, TEXT),
  public.clear_eve_retention_hold(UUID, TEXT)
  TO authenticated;

COMMENT ON FUNCTION public.prepare_eve_replay_artifact(UUID, TEXT, TEXT) IS
  'Eve human command (eve.manage): registers a pending replay or debug '
  'artifact of the request''s organization for the caller; the database '
  'chooses its id, Storage path and expiry (AL-2681).';
COMMENT ON FUNCTION public.complete_eve_replay_artifact(UUID, TEXT, BIGINT, TEXT) IS
  'Eve human command (eve.manage): marks the caller''s own pending artifact '
  'of the request''s organization uploaded, with the type of its kind, its '
  'size and its hash (AL-2681).';
COMMENT ON FUNCTION public.abandon_eve_replay_artifact(UUID) IS
  'Eve human command (eve.manage): removes only a pending artifact of the '
  'request''s organization that the caller registered and could complete, '
  'and that no hold keeps, and records its removal (AL-2681).';
COMMENT ON FUNCTION public.set_eve_retention_hold(TEXT, TEXT, TEXT, TEXT) IS
  'Eve human command (eve.manage): sets a retention hold on a target of the '
  'request''s organization (AL-2681).';
COMMENT ON FUNCTION public.clear_eve_retention_hold(UUID, TEXT) IS
  'Eve human command (eve.manage): clears an active retention hold of the '
  'request''s organization (AL-2681).';

-- 7. The service key reads the retention tables and writes none of them.
REVOKE ALL ON TABLE
  public.eve_replay_artifacts,
  public.eve_retention_holds,
  public.eve_retention_lifecycle_events,
  public.eve_retention_categories
  FROM service_role;
GRANT SELECT ON TABLE
  public.eve_replay_artifacts,
  public.eve_retention_holds,
  public.eve_retention_lifecycle_events,
  public.eve_retention_categories
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
