-- AL-2681: the Eve retention lane's late findings 10, 13, 14 and 15.
--
-- 1. A held summary keeps its organization (finding 13).
--    private.derive_eve_run_summary_tenant() of 20261224030000 is replaced
--    whole, its owner (postgres), definer, search path, grants and marks
--    (VOLATILE, PARALLEL UNSAFE) restated. An update that names a new
--    initiator still takes that initiator's organization, as before, with
--    two exceptions. While an active hold of the summary's organization
--    covers it (the summary itself, or its retention category, before or
--    after the update), its organization does not change. And a summary
--    that has an organization never goes to none: when the new initiator
--    has no organization, the summary keeps its own. With no hold, a new
--    initiator of another organization moves the summary there, and
--    clearing the initiator keeps its organization, both as before. A hold
--    on the summary itself is set under a row lock on the summary
--    (tenant_guard.set_eve_retention_hold of 20261224010000), so an update
--    waits for it and then sees it. A category hold locks no summary; an
--    update that commits while a category hold is being set can still move
--    the summary before the hold is visible to it.
-- 2. A release clears only the start its own claim wrote (finding 14).
--    tenant_guard.claim_eve_replay_artifact_expiry(tenant, artifact) of
--    20261223010000 is replaced whole (owner tenant_guard, definer, search
--    path, grants and marks kept): its answer also holds
--    deletion_started_at, the start it wrote, and reclaimed, true when it
--    took over the start of an earlier attempt (one whose removal's outcome
--    is unknown, item 5). The release takes that start:
--    tenant_guard.release_eve_replay_artifact_deletion(tenant, artifact)
--    and public.release_eve_replay_artifact_deletion(artifact) are dropped,
--    and tenant_guard.release_eve_replay_artifact_deletion(tenant, artifact,
--    start) and public.release_eve_replay_artifact_deletion(artifact, start
--    DEFAULT NULL) take their place, with the same owners, definer and
--    invoker, search path and grants. A release clears the start only when
--    the artifact is pending deletion and its start is the one given;
--    otherwise, and when no start is given, it answers released false and
--    changes nothing. So a release repeated after another worker claimed the
--    artifact leaves that claim's start, and the hold writer still refuses a
--    hold while the removal may be running.
-- 3. A finalize names a hold (finding 10).
--    tenant_guard.finalize_eve_replay_artifact_expiry(tenant, artifact) of
--    20261223010000 is replaced whole (owner, definer, search path, grants
--    and marks kept). For an artifact pending deletion with a start that an
--    active hold of its organization covers, it answers expired false and
--    held true, unchanged, so the run counts it as still to do. An artifact
--    no longer pending deletion, or with no start, is answered expired false
--    as before, with no held.
-- 4. The enqueue locks its finding (finding 15).
--    tenant_guard.ensure_eve_notification_channels(tenant, finding) and
--    tenant_guard.enqueue_eve_notification_record(tenant, finding, ...) of
--    20261223020000 are replaced whole (owner, definer, search path, grants
--    and marks kept). Each re-reads its finding under the guard's policy
--    with FOR NO KEY UPDATE before it writes, as docs/security/tenant-guard.md
--    asks of a worker entry point that writes. A concurrent delete of the
--    finding is waited for; once it commits, the finding is not found and
--    the command is refused (42501), with nothing written: no channel
--    defaults, and no record (before, the enqueue then failed with 23503).
--    The lock needs UPDATE on a column: the guard gains UPDATE (updated_at)
--    on public.eve_engineering_findings, which no function uses to write.
-- 5. A hold waits for a removal whose outcome is unknown (review blocking 1).
--    tenant_guard.set_eve_retention_hold(tenant, type, scope, target,
--    reason) of 20261224010000 is replaced whole (owner tenant_guard,
--    definer, search path, grants and marks VOLATILE, PARALLEL UNSAFE kept,
--    the parallel mark now stated). An artifact hold, or a category hold
--    over an artifact, is refused (eve_replay_artifact_deletion_in_progress)
--    while the artifact holds any deletion start, however old: the hold no
--    longer clears a start older than fifteen minutes and takes it over. A
--    start stays on the row while Storage may have removed the object: the
--    run releases it only after Storage definitely refused a first attempt
--    (401 or 403); after a thrown call, a 5xx, a 429 or an error with no
--    status, or a refusal of an artifact its claim took over, the run leaves
--    it, and so does a run that died. Fifteen minutes after the start the
--    lister serves the artifact again and the claim takes it over; a later
--    run removes the object again (a removal of an object already gone
--    succeeds) and the finalize marks it expired, after which a hold on it
--    is refused as before.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE on the two dropped functions,
--     public.release_eve_replay_artifact_deletion(uuid) and
--     tenant_guard.release_eve_replay_artifact_deletion(uuid, uuid): a
--     release running at that moment is waited for
--   - ACCESS SHARE on the schemas private and tenant_guard, the roles
--     service_role and tenant_guard, and the language plpgsql, which the
--     new and replaced functions name
--   - no lock on the replaced functions (the hold writer among them), whose CREATE OR REPLACE rewrites
--     their catalog rows only, and none on a table: the GRANT on
--     public.eve_engineering_findings changes the catalog only, the
--     plpgsql bodies are not checked against tables, and no row is read or
--     written
-- If the lock limit stops it, nothing is applied; run it again when the
-- retention run and the notification lane are quiet. It has run when
--   SELECT to_regprocedure('public.release_eve_replay_artifact_deletion(uuid, timestamptz)') IS NOT NULL;
-- answers true.
--
-- Between this migration and the promotion of apps/admin, the older build's
-- release names no start, so it releases nothing: an artifact whose Storage
-- removal failed stays pending deletion with its start, the run reports it
-- as still to do, and fifteen minutes after its start it is listed and
-- claimed again, as an artifact whose run died is today. Meanwhile the
-- hold writer refuses a hold on it, as it does during any removal, and
-- now also after those fifteen minutes, until a run finalizes it: the
-- older build also leaves a start after a Storage call whose outcome is
-- unknown. The older build reads the claim's and the finalize's answers as
-- before; it ignores deletion_started_at, reclaimed and held, and counts a
-- held artifact as skipped, as before.
--
-- Down, an operator's last resort, only after the build that passes the
-- claim's start to the release is rolled back. Rows keep what they hold. As
-- written:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   <20261224030000_eve_monitor_decision_organization.sql lines 51-81, verbatim:
--     the organization of a summary as it was>
--   DROP FUNCTION public.release_eve_replay_artifact_deletion(uuid, timestamptz);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.claim_eve_replay_artifact_expiry(uuid, uuid);
--   DROP FUNCTION tenant_guard.release_eve_replay_artifact_deletion(uuid, uuid, timestamptz);
--   DROP FUNCTION tenant_guard.finalize_eve_replay_artifact_expiry(uuid, uuid);
--   DROP FUNCTION tenant_guard.ensure_eve_notification_channels(uuid, uuid);
--   DROP FUNCTION tenant_guard.enqueue_eve_notification_record(uuid, uuid, text, text, uuid, jsonb, text, text, integer);
--   DROP FUNCTION tenant_guard.set_eve_retention_hold(uuid, text, text, text, text);
--   RESET ROLE;
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   <20261223010000_eve_retention_lane_guard.sql lines 502-717, verbatim:
--     the claim, the release and the finalize as they were>
--   <20261223020000_eve_notification_enqueue_guard.sql lines 156-279, verbatim:
--     the channel setup and the enqueue as they were>
--   <20261224010000_eve_retention_human_commands.sql lines 518-616, verbatim:
--     the hold writer as it was>
--   REVOKE ALL ON FUNCTION tenant_guard.set_eve_retention_hold(UUID, TEXT, TEXT, TEXT, TEXT)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION tenant_guard.set_eve_retention_hold(UUID, TEXT, TEXT, TEXT, TEXT) TO authenticated;
--   REVOKE ALL ON FUNCTION
--     tenant_guard.claim_eve_replay_artifact_expiry(UUID, UUID),
--     tenant_guard.release_eve_replay_artifact_deletion(UUID, UUID),
--     tenant_guard.finalize_eve_replay_artifact_expiry(UUID, UUID),
--     tenant_guard.ensure_eve_notification_channels(UUID, UUID),
--     tenant_guard.enqueue_eve_notification_record(UUID, UUID, TEXT, TEXT, UUID, JSONB, TEXT, TEXT, INTEGER)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION
--     tenant_guard.claim_eve_replay_artifact_expiry(UUID, UUID),
--     tenant_guard.release_eve_replay_artifact_deletion(UUID, UUID),
--     tenant_guard.finalize_eve_replay_artifact_expiry(UUID, UUID),
--     tenant_guard.ensure_eve_notification_channels(UUID, UUID),
--     tenant_guard.enqueue_eve_notification_record(UUID, UUID, TEXT, TEXT, UUID, JSONB, TEXT, TEXT, INTEGER)
--     TO service_role;
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   <20261223010000_eve_retention_lane_guard.sql lines 798-816, verbatim:
--     the public release as it was>
--   REVOKE ALL ON FUNCTION public.release_eve_replay_artifact_deletion(UUID)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.release_eve_replay_artifact_deletion(UUID) TO service_role;
--   REVOKE UPDATE (updated_at) ON TABLE public.eve_engineering_findings FROM tenant_guard;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. A held summary keeps its organization.
CREATE OR REPLACE FUNCTION private.derive_eve_run_summary_tenant()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.tenant_id IS NOT NULL
     AND NOT (NEW.initiated_by_profile_id IS NOT NULL
              AND NEW.initiated_by_profile_id IS DISTINCT FROM OLD.initiated_by_profile_id) THEN
    NEW.tenant_id := OLD.tenant_id;
    RETURN NEW;
  END IF;

  IF NEW.initiated_by_profile_id IS NOT NULL THEN
    SELECT p.tenant_id INTO v_tenant
      FROM public.profiles AS p
     WHERE p.id = NEW.initiated_by_profile_id;
  ELSE
    SELECT r.tenant_id INTO v_tenant
      FROM public.eve_engineering_monitor_runs AS r
     WHERE r.id = NEW.id;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.tenant_id IS NOT NULL
     AND (v_tenant IS NULL
          OR (v_tenant <> OLD.tenant_id
              AND EXISTS (
                SELECT 1
                  FROM public.eve_retention_holds AS h
                 WHERE h.tenant_id = OLD.tenant_id
                   AND h.status = 'active'
                   AND ((h.scope_type = 'run_summary'
                         AND h.target_id IN (OLD.id::TEXT, NEW.id::TEXT))
                     OR (h.scope_type = 'category'
                         AND h.target_id IN (OLD.retention_category, NEW.retention_category)))
              ))) THEN
    v_tenant := OLD.tenant_id;
  END IF;

  NEW.tenant_id := v_tenant;
  RETURN NEW;
END;
$$;

-- 4. The guard may lock a finding before it writes.
GRANT UPDATE (updated_at) ON TABLE public.eve_engineering_findings TO tenant_guard;

DROP FUNCTION public.release_eve_replay_artifact_deletion(UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.release_eve_replay_artifact_deletion(UUID, UUID);

-- 2. The claim answers its start; the release takes it.
CREATE OR REPLACE FUNCTION tenant_guard.claim_eve_replay_artifact_expiry(
  p_tenant_id UUID,
  p_artifact_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner UUID;
  v_category TEXT;
  v_bucket TEXT;
  v_path TEXT;
  v_status TEXT;
  v_expires_at TIMESTAMPTZ;
  v_started_at TIMESTAMPTZ;
  v_reclaimed BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT a.owner_profile_id, a.category, a.storage_bucket, a.storage_path,
         a.status, a.expires_at, a.deletion_started_at
    INTO v_owner, v_category, v_bucket, v_path, v_status, v_expires_at, v_started_at
    FROM public.eve_replay_artifacts AS a
   WHERE a.id = p_artifact_id
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.eve_replay_artifacts AS a WHERE a.id = p_artifact_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'artifact_id', p_artifact_id,
        'claimed', FALSE,
        'busy', TRUE
      );
    END IF;
    RAISE EXCEPTION 'claim_eve_replay_artifact_expiry: artifact not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_status NOT IN ('upload_pending', 'available', 'delete_pending')
     OR v_expires_at > pg_catalog.clock_timestamp()
     OR v_started_at > pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
     OR EXISTS (
       SELECT 1
         FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = tenant_guard.current_tenant_id()
          AND h.status = 'active'
          AND ((h.scope_type = 'artifact' AND h.target_id = p_artifact_id::TEXT)
            OR (h.scope_type = 'category' AND h.target_id = v_category))
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'artifact_id', p_artifact_id,
      'claimed', FALSE
    );
  END IF;

  v_reclaimed := v_started_at IS NOT NULL;

  UPDATE public.eve_replay_artifacts AS a
     SET status = 'delete_pending',
         deletion_started_at = pg_catalog.clock_timestamp(),
         storage_deleted_at = NULL,
         updated_at = pg_catalog.clock_timestamp()
   WHERE a.id = p_artifact_id
  RETURNING a.deletion_started_at INTO v_started_at;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id, detail
  ) VALUES (
    tenant_guard.current_tenant_id(), v_owner, 'artifact.expiry_claimed',
    'artifact', p_artifact_id::TEXT,
    pg_catalog.jsonb_build_object('status', 'delete_pending')
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'artifact_id', p_artifact_id,
    'claimed', TRUE,
    'storage_bucket', v_bucket,
    'storage_path', v_path,
    'deletion_started_at', v_started_at,
    'reclaimed', v_reclaimed
  );
END;
$$;

CREATE FUNCTION tenant_guard.release_eve_replay_artifact_deletion(
  p_tenant_id UUID,
  p_artifact_id UUID,
  p_deletion_started_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status TEXT;
  v_started_at TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT a.status, a.deletion_started_at INTO v_status, v_started_at
    FROM public.eve_replay_artifacts AS a
   WHERE a.id = p_artifact_id
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.eve_replay_artifacts AS a WHERE a.id = p_artifact_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'artifact_id', p_artifact_id,
        'released', FALSE,
        'busy', TRUE
      );
    END IF;
    RAISE EXCEPTION 'release_eve_replay_artifact_deletion: artifact not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_status <> 'delete_pending'
     OR p_deletion_started_at IS NULL
     OR v_started_at IS DISTINCT FROM p_deletion_started_at THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'artifact_id', p_artifact_id,
      'released', FALSE
    );
  END IF;

  UPDATE public.eve_replay_artifacts AS a
     SET deletion_started_at = NULL,
         updated_at = pg_catalog.clock_timestamp()
   WHERE a.id = p_artifact_id;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'artifact_id', p_artifact_id,
    'released', TRUE
  );
END;
$$;

-- 3. A finalize names a hold.
CREATE OR REPLACE FUNCTION tenant_guard.finalize_eve_replay_artifact_expiry(
  p_tenant_id UUID,
  p_artifact_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner UUID;
  v_category TEXT;
  v_status TEXT;
  v_started_at TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT a.owner_profile_id, a.category, a.status, a.deletion_started_at
    INTO v_owner, v_category, v_status, v_started_at
    FROM public.eve_replay_artifacts AS a
   WHERE a.id = p_artifact_id
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.eve_replay_artifacts AS a WHERE a.id = p_artifact_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'artifact_id', p_artifact_id,
        'expired', FALSE,
        'busy', TRUE
      );
    END IF;
    RAISE EXCEPTION 'finalize_eve_replay_artifact_expiry: artifact not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_status <> 'delete_pending' OR v_started_at IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'artifact_id', p_artifact_id,
      'expired', FALSE
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.eve_retention_holds AS h
     WHERE h.tenant_id = tenant_guard.current_tenant_id()
       AND h.status = 'active'
       AND ((h.scope_type = 'artifact' AND h.target_id = p_artifact_id::TEXT)
         OR (h.scope_type = 'category' AND h.target_id = v_category))
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'artifact_id', p_artifact_id,
      'expired', FALSE,
      'held', TRUE
    );
  END IF;

  UPDATE public.eve_replay_artifacts AS a
     SET status = 'expired',
         deletion_started_at = NULL,
         storage_deleted_at = pg_catalog.clock_timestamp(),
         updated_at = pg_catalog.clock_timestamp()
   WHERE a.id = p_artifact_id;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, actor_profile_id, action, target_type, target_id
  ) VALUES (
    tenant_guard.current_tenant_id(), v_owner, 'artifact.expired', 'artifact',
    p_artifact_id::TEXT
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'artifact_id', p_artifact_id,
    'expired', TRUE
  );
END;
$$;

-- 4. The enqueue locks its finding.
CREATE OR REPLACE FUNCTION tenant_guard.ensure_eve_notification_channels(
  p_tenant_id UUID,
  p_finding_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy_version BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT f.policy_version INTO v_policy_version
    FROM public.eve_engineering_findings AS f
   WHERE f.id = p_finding_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ensure_eve_notification_channels: finding not found'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.eve_notification_channel_configs (
    tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
    destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
    policy_version
  ) VALUES
    (tenant_guard.current_tenant_id(), 'email', FALSE, TRUE, 'medium', FALSE,
     'platform-owners', 21600, 3, 60, v_policy_version),
    (tenant_guard.current_tenant_id(), 'discord', FALSE, TRUE, 'high', FALSE,
     'discord:ops-primary', 3600, 3, 60, v_policy_version)
  ON CONFLICT (tenant_id, channel) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'finding_id', p_finding_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.enqueue_eve_notification_record(
  p_tenant_id UUID,
  p_finding_id UUID,
  p_channel TEXT,
  p_destination_class TEXT,
  p_recipient_profile_id UUID,
  p_envelope JSONB,
  p_dedupe_key TEXT,
  p_idempotency_key TEXT,
  p_delivery_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_delivery_seconds IS NULL OR p_delivery_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'invalid_eve_notification_deadline' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.eve_engineering_findings AS f
   WHERE f.id = p_finding_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'enqueue_eve_notification_record: finding not found'
      USING ERRCODE = '42501';
  END IF;

  IF p_channel = 'email' AND NOT EXISTS (
    SELECT 1
      FROM public.eve_notification_recipient_configs AS rc
     WHERE rc.profile_id = p_recipient_profile_id
       AND rc.enabled
       AND NOT rc.opted_out
  ) THEN
    RAISE EXCEPTION 'enqueue_eve_notification_record: recipient not found'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.eve_notification_records (
    id, tenant_id, finding_id, channel, destination_class, recipient_profile_id,
    safe_envelope, dedupe_key, idempotency_key, status, attempt_count,
    next_attempt_at, delivery_expires_at, retention_category,
    retention_expires_at
  ) VALUES (
    pg_catalog.gen_random_uuid(), tenant_guard.current_tenant_id(),
    p_finding_id, p_channel, p_destination_class, p_recipient_profile_id,
    p_envelope, p_dedupe_key, p_idempotency_key, 'pending', 0,
    pg_catalog.clock_timestamp(),
    pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_delivery_seconds),
    'notification_record',
    pg_catalog.clock_timestamp() + INTERVAL '180 days'
  )
  ON CONFLICT (tenant_id, dedupe_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'finding_id', p_finding_id,
      'notification_id', v_id,
      'created', TRUE
    );
  END IF;

  SELECT r.id INTO v_id
    FROM public.eve_notification_records AS r
   WHERE r.dedupe_key = p_dedupe_key;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'finding_id', p_finding_id,
    'notification_id', v_id,
    'created', FALSE
  );
END;
$$;

-- 5. A hold waits for a removal whose outcome is unknown.
CREATE OR REPLACE FUNCTION tenant_guard.set_eve_retention_hold(
  p_tenant_id UUID,
  p_hold_type TEXT,
  p_scope_type TEXT,
  p_target_id TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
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
         AND artifact.deletion_started_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
    END IF;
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
         AND artifact.deletion_started_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
    END IF;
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

REVOKE ALL ON FUNCTION
  tenant_guard.release_eve_replay_artifact_deletion(UUID, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.release_eve_replay_artifact_deletion(UUID, UUID, TIMESTAMPTZ)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.release_eve_replay_artifact_deletion(
  p_artifact_id UUID,
  p_deletion_started_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM public.eve_replay_artifacts AS a WHERE a.id = p_artifact_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'artifact_id', p_artifact_id);
  END IF;

  RETURN tenant_guard.release_eve_replay_artifact_deletion(
    v_tenant, p_artifact_id, p_deletion_started_at
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.release_eve_replay_artifact_deletion(UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.release_eve_replay_artifact_deletion(UUID, TIMESTAMPTZ)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
