-- AL-2681: the Eve retention run's record step and artifact step move under
-- the tenant guard as worker entry points; a run summary gets a stored
-- organization; records of no organization get one step of their own.
--
-- 1. Run summaries. public.eve_run_summaries.tenant_id (REFERENCES tenants
--    ON DELETE RESTRICT, as the catalog gate requires of every tenant key) is
--    derived, never a caller's choice. The trigger eve_run_summaries_tenant
--    (BEFORE INSERT OR UPDATE, each row) runs
--    private.derive_eve_run_summary_tenant(), a postgres-owned definer: on an
--    insert, and on an update that gives the summary another initiator, the
--    organization is the initiator profile's; on any other update it stays as
--    it was, whatever the statement wrote into the column. An organization
--    that still has run summaries cannot be deleted: the tenant key refuses
--    it (23503), as every tenant table's key does; the trigger takes no part
--    in that and never puts an organization back. Existing rows take their
--    initiator's organization. A change, by the coordinator's ruling: when an
--    initiator's login is deleted (the profile's ON DELETE SET NULL), the
--    summary keeps its organization and its hold; before, it fell out of its
--    organization and a hold no longer covered it. A summary with no
--    initiator stores no reference to a row that has an organization (the
--    GitHub flows' summaries: an accountable trigger and a target text), so
--    it has none. The table now has a tenant column: row security is forced
--    on it, and it gets the guard's policy.
-- 2. The record step. public.expired_eve_retention_records(limit), 1 to
--    2000 of each kind, lists [{kind, id, tenant_id}]: audit events and run
--    summaries of an organization whose retention ended and that no active
--    hold of that organization covers (the record, or its category), each
--    organization's oldest first, then each one's second, and so on. An
--    audit event that a launch manifest, review or record still cites
--    (audit_id, activation_audit_id, close_audit_id; ON DELETE RESTRICT) is
--    not listed, so such events never fill a page ahead of the
--    organization's other due records. Each is
--    served by one guard command anchored on the record itself:
--      tenant_guard.expire_eve_audit_event(tenant, audit event) and
--      tenant_guard.expire_eve_run_summary(tenant, run summary)
--    enter the organization; take the transaction mutex that
--    set_eve_retention_hold takes for a category, audit-event or run-summary
--    hold, waiting at most two seconds; read the record under the guard's
--    policy with SKIP LOCKED; re-check that it is due and unheld; delete it;
--    and write one records.expired lifecycle row in its organization holding
--    its id, category and times, nothing of its content. A record of the
--    organization that another transaction holds, or whose mutex wait runs
--    out, is answered expired false and busy true, unchanged. A record that
--    something still cites (a launch row's audit event, ON DELETE RESTRICT)
--    is answered expired false and referenced true, unchanged. A record that
--    is absent or of another organization is refused alike (42501), also
--    when the mutex wait runs out.
-- 3. Records of no organization. public.expire_eve_unowned_retention_records
--    (limit), a postgres-owned definer for service_role alone, deletes up to
--    limit due audit events and run summaries whose tenant_id is NULL at the
--    moment of the delete (the DELETE tests it), skips a row another
--    transaction holds, counts a row something still cites as referenced and
--    leaves it, writes no lifecycle row and answers {auditEvents,
--    runSummaries, referenced}. No hold can cover such a row: a hold belongs
--    to an organization. It is the one function of this family outside both
--    models of docs/security/tenant-guard.md: a row of no organization can be
--    served under none.
-- 4. The artifact step. public.expired_eve_replay_artifacts(limit), 1 to 500,
--    lists [{id, tenant_id}] by today's rule (pending, available, or pending
--    deletion with no start or a start more than fifteen minutes ago; expired;
--    no active hold of its organization on it or its category), organizations
--    in turn. Three guard commands anchored on the artifact, each reading it
--    under the guard's policy with SKIP LOCKED (a held artifact is answered
--    busy):
--      tenant_guard.claim_eve_replay_artifact_expiry(tenant, artifact) claims
--        and begins in one call: it re-checks the rule, sets delete_pending
--        with the deletion's start, writes artifact.expiry_claimed and answers
--        the storage location;
--      tenant_guard.release_eve_replay_artifact_deletion(tenant, artifact)
--        clears the start after a failed removal;
--      tenant_guard.finalize_eve_replay_artifact_expiry(tenant, artifact)
--        marks a started artifact that no hold covers expired and writes
--        artifact.expired. A hold set after the claim leaves it pending, as
--        today.
--    An artifact left pending by a run that died, or whose finalize failed
--    after its removal, is served again once its start is fifteen minutes
--    old; removing an object already gone is a success to the run.
-- 5. Each command has a public wrapper of the same name that takes the
--    stored row alone, reads its organization once, writes nothing and
--    forwards; a row that does not exist is answered unknown_anchor. Only
--    service_role executes the thirteen functions (the five commands, their
--    five wrappers, the two lists and the step of no organization); the
--    trigger function of 1 is executable by no role.
-- 6. Dropped: public.claim_eve_replay_artifact_expiry(integer),
--    public.begin_eve_replay_artifact_deletion(uuid),
--    public.release_eve_replay_artifact_deletion(uuid) (replaced by the
--    wrapper of the same signature), public.finalize_eve_replay_artifact_
--    expiry(uuid[]) and public.expire_eve_retention_records(integer). After
--    this file no function writes a lifecycle row without an organization.
-- 7. tenant_guard gets the column grants the commands use and a
--    tenant_guard_isolation policy on eve_audit_events, eve_run_summaries and
--    eve_replay_artifacts. UPDATE (expires_at) on the two record tables is
--    there for the row lock alone (FOR UPDATE needs an UPDATE privilege on a
--    column); no command updates that column.
-- 8. public.set_eve_retention_hold is replaced with its signature, owner
--    and grants kept and an empty search path: a run-summary hold finds the
--    summary through the summary's own organization (the tenant_id of 1),
--    not through its initiator's profile, so a summary whose initiator's
--    login was deleted can still be held; a summary of another organization
--    is refused as missing (missing_eve_run_summary), as before. The other
--    scopes are unchanged.
--
-- Lock order per record call: enter, the mutex, the record row, the delete
-- and the lifecycle insert, as hold creation takes the mutex and then rows.
-- The mutex is held per record call, not across a batch: a hold made between
-- two calls protects every record not yet served. Artifact calls lock the
-- artifact row alone, as today.
--
-- Rows already stored without an organization (the batch rows of the
-- dropped functions, and lifecycle rows whose organization was deleted) stay as they
-- are; only service_role and the owner can read them, and no screen shows
-- them. Count them before and after the release:
--   SELECT action, target_type, count(*) FROM public.eve_retention_lifecycle_events
--    WHERE tenant_id IS NULL GROUP BY 1, 2;
-- Count the run summaries before (the organization each will be given; the
-- column does not exist yet):
--   SELECT p.tenant_id IS NOT NULL AS will_have_organization, count(*)
--     FROM public.eve_run_summaries AS s
--     LEFT JOIN public.profiles AS p ON p.id = s.initiated_by_profile_id
--    GROUP BY 1;
-- and after, where the two counts match:
--   SELECT tenant_id IS NOT NULL AS has_organization, count(*)
--     FROM public.eve_run_summaries GROUP BY 1;
--
-- The build before this one calls claim_eve_replay_artifact_expiry with a
-- limit and expire_eve_retention_records. Between this migration and the
-- deploy of the build that calls the new functions, its retention run fails
-- at its first step with PGRST202 and changes nothing; run it again after the
-- deploy. Its summaries, audit events and notification lane are unchanged.
--
-- Locks, inside the one transaction: ACCESS EXCLUSIVE on eve_run_summaries
-- (the column, the trigger, FORCE and the policy), on eve_audit_events and
-- eve_replay_artifacts (the policies), and on the five dropped functions;
-- SHARE ROW EXCLUSIVE on public.tenants, taken by the new column's
-- REFERENCES and held to COMMIT, so no organization is added, changed or
-- deleted while the file runs (reads go on); one UPDATE of every run summary
-- that has an initiator; then CREATE INDEX eve_run_summaries_tenant_expires_idx
-- over every run summary. lock_timeout = '5s' stops a run rather than let it
-- queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first DROP FUNCTION,
-- public.claim_eve_replay_artifact_expiry(integer) (42883, function does not
-- exist), rolling back and changing nothing. This file has committed when
-- this read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.expired_eve_retention_records(integer)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261223010000.
--
-- Down, an operator's last resort, only after the build that calls these
-- functions is rolled back. Rows written meanwhile stay; run summaries keep
-- the organization they were given until the column is dropped. As written:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.expired_eve_retention_records(integer);
--   DROP FUNCTION public.expired_eve_replay_artifacts(integer);
--   DROP FUNCTION public.expire_eve_unowned_retention_records(integer);
--   DROP FUNCTION public.expire_eve_audit_event(uuid);
--   DROP FUNCTION public.expire_eve_run_summary(uuid);
--   DROP FUNCTION public.claim_eve_replay_artifact_expiry(uuid);
--   DROP FUNCTION public.release_eve_replay_artifact_deletion(uuid);
--   DROP FUNCTION public.finalize_eve_replay_artifact_expiry(uuid);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.expire_eve_audit_event(uuid, uuid);
--   DROP FUNCTION tenant_guard.expire_eve_run_summary(uuid, uuid);
--   DROP FUNCTION tenant_guard.claim_eve_replay_artifact_expiry(uuid, uuid);
--   DROP FUNCTION tenant_guard.release_eve_replay_artifact_deletion(uuid, uuid);
--   DROP FUNCTION tenant_guard.finalize_eve_replay_artifact_expiry(uuid, uuid);
--   RESET ROLE;
--   DROP POLICY tenant_guard_isolation ON public.eve_audit_events;
--   DROP POLICY tenant_guard_isolation ON public.eve_replay_artifacts;
--   DROP POLICY tenant_guard_isolation ON public.eve_run_summaries;
--   REVOKE ALL ON TABLE public.eve_audit_events, public.eve_run_summaries,
--     public.eve_replay_artifacts FROM tenant_guard;
--   REVOKE INSERT (actor_profile_id) ON TABLE public.eve_retention_lifecycle_events FROM tenant_guard;
--   DROP TRIGGER eve_run_summaries_tenant ON public.eve_run_summaries;
--   DROP FUNCTION private.derive_eve_run_summary_tenant();
--   ALTER TABLE public.eve_run_summaries NO FORCE ROW LEVEL SECURITY;
--   ALTER TABLE public.eve_run_summaries DROP COLUMN tenant_id;
--   re-run, verbatim, the CREATE OR REPLACE FUNCTION of
--     public.claim_eve_replay_artifact_expiry(integer),
--     public.begin_eve_replay_artifact_deletion(uuid),
--     public.release_eve_replay_artifact_deletion(uuid),
--     public.finalize_eve_replay_artifact_expiry(uuid[]) and
--     public.expire_eve_retention_records(integer) and
--     public.set_eve_retention_hold(uuid, uuid, text, text, text, text, text)
--     from 20260718022535 with their REVOKE and GRANT;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
--   After the Down, eve_audit_events and eve_replay_artifacts return to
--   docs/security/rls-deny-by-default-exceptions.json.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.claim_eve_replay_artifact_expiry(INTEGER);
DROP FUNCTION public.begin_eve_replay_artifact_deletion(UUID);
DROP FUNCTION public.release_eve_replay_artifact_deletion(UUID);
DROP FUNCTION public.finalize_eve_replay_artifact_expiry(UUID[]);
DROP FUNCTION public.expire_eve_retention_records(INTEGER);

ALTER TABLE public.eve_run_summaries
  ADD COLUMN tenant_id UUID REFERENCES public.tenants(id) ON DELETE RESTRICT;

UPDATE public.eve_run_summaries AS s
   SET tenant_id = p.tenant_id
  FROM public.profiles AS p
 WHERE p.id = s.initiated_by_profile_id
   AND p.tenant_id IS NOT NULL;

CREATE INDEX eve_run_summaries_tenant_expires_idx
  ON public.eve_run_summaries (tenant_id, expires_at);

CREATE FUNCTION private.derive_eve_run_summary_tenant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  IF TG_OP = 'INSERT'
     OR (NEW.initiated_by_profile_id IS NOT NULL
         AND NEW.initiated_by_profile_id IS DISTINCT FROM OLD.initiated_by_profile_id) THEN
    SELECT p.tenant_id INTO v_tenant
      FROM public.profiles AS p
     WHERE p.id = NEW.initiated_by_profile_id;
  ELSE
    v_tenant := OLD.tenant_id;
  END IF;

  NEW.tenant_id := v_tenant;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.derive_eve_run_summary_tenant()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER eve_run_summaries_tenant
  BEFORE INSERT OR UPDATE ON public.eve_run_summaries
  FOR EACH ROW EXECUTE FUNCTION private.derive_eve_run_summary_tenant();

ALTER TABLE public.eve_run_summaries FORCE ROW LEVEL SECURITY;

GRANT SELECT (id, tenant_id, retention_category, created_at, expires_at),
  UPDATE (expires_at), DELETE
  ON TABLE public.eve_audit_events TO tenant_guard;
GRANT SELECT (id, tenant_id, retention_category, created_at, expires_at),
  UPDATE (expires_at), DELETE
  ON TABLE public.eve_run_summaries TO tenant_guard;
GRANT SELECT (id, tenant_id, owner_profile_id, category, storage_bucket,
  storage_path, status, expires_at, deletion_started_at)
  ON TABLE public.eve_replay_artifacts TO tenant_guard;
GRANT UPDATE (status, deletion_started_at, storage_deleted_at, updated_at)
  ON TABLE public.eve_replay_artifacts TO tenant_guard;
GRANT INSERT (actor_profile_id)
  ON TABLE public.eve_retention_lifecycle_events TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.eve_audit_events
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_run_summaries
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_replay_artifacts
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.expire_eve_audit_event(
  p_tenant_id UUID,
  p_audit_event_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_lock_timeout TEXT;
  v_category TEXT;
  v_created_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0)
    );
  EXCEPTION WHEN lock_not_available THEN
    PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);
    IF NOT EXISTS (
      SELECT 1 FROM public.eve_audit_events AS e WHERE e.id = p_audit_event_id
    ) THEN
      RAISE EXCEPTION 'expire_eve_audit_event: audit event not found'
        USING ERRCODE = '42501';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'audit_event_id', p_audit_event_id,
      'expired', FALSE,
      'busy', TRUE
    );
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);

  SELECT e.retention_category, e.created_at, e.expires_at
    INTO v_category, v_created_at, v_expires_at
    FROM public.eve_audit_events AS e
   WHERE e.id = p_audit_event_id
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.eve_audit_events AS e WHERE e.id = p_audit_event_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'audit_event_id', p_audit_event_id,
        'expired', FALSE,
        'busy', TRUE
      );
    END IF;
    RAISE EXCEPTION 'expire_eve_audit_event: audit event not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_expires_at > pg_catalog.clock_timestamp()
     OR EXISTS (
       SELECT 1
         FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = tenant_guard.current_tenant_id()
          AND h.status = 'active'
          AND ((h.scope_type = 'audit_event' AND h.target_id = p_audit_event_id::TEXT)
            OR (h.scope_type = 'category' AND h.target_id = v_category))
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'audit_event_id', p_audit_event_id,
      'expired', FALSE
    );
  END IF;

  BEGIN
    DELETE FROM public.eve_audit_events AS e WHERE e.id = p_audit_event_id;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'audit_event_id', p_audit_event_id,
      'expired', FALSE,
      'referenced', TRUE
    );
  END;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, action, target_type, target_id, detail
  ) VALUES (
    tenant_guard.current_tenant_id(), 'records.expired', 'audit_event',
    p_audit_event_id::TEXT,
    pg_catalog.jsonb_build_object(
      'retentionCategory', v_category,
      'recordCreatedAt', v_created_at,
      'retentionExpiresAt', v_expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'audit_event_id', p_audit_event_id,
    'expired', TRUE
  );
END;
$$;

CREATE FUNCTION tenant_guard.expire_eve_run_summary(
  p_tenant_id UUID,
  p_run_summary_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_lock_timeout TEXT;
  v_category TEXT;
  v_created_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0)
    );
  EXCEPTION WHEN lock_not_available THEN
    PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);
    IF NOT EXISTS (
      SELECT 1 FROM public.eve_run_summaries AS s WHERE s.id = p_run_summary_id
    ) THEN
      RAISE EXCEPTION 'expire_eve_run_summary: run summary not found'
        USING ERRCODE = '42501';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'run_summary_id', p_run_summary_id,
      'expired', FALSE,
      'busy', TRUE
    );
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, TRUE);

  SELECT s.retention_category, s.created_at, s.expires_at
    INTO v_category, v_created_at, v_expires_at
    FROM public.eve_run_summaries AS s
   WHERE s.id = p_run_summary_id
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.eve_run_summaries AS s WHERE s.id = p_run_summary_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'run_summary_id', p_run_summary_id,
        'expired', FALSE,
        'busy', TRUE
      );
    END IF;
    RAISE EXCEPTION 'expire_eve_run_summary: run summary not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_expires_at > pg_catalog.clock_timestamp()
     OR EXISTS (
       SELECT 1
         FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = tenant_guard.current_tenant_id()
          AND h.status = 'active'
          AND ((h.scope_type = 'run_summary' AND h.target_id = p_run_summary_id::TEXT)
            OR (h.scope_type = 'category' AND h.target_id = v_category))
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'run_summary_id', p_run_summary_id,
      'expired', FALSE
    );
  END IF;

  BEGIN
    DELETE FROM public.eve_run_summaries AS s WHERE s.id = p_run_summary_id;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'run_summary_id', p_run_summary_id,
      'expired', FALSE,
      'referenced', TRUE
    );
  END;

  INSERT INTO public.eve_retention_lifecycle_events (
    tenant_id, action, target_type, target_id, detail
  ) VALUES (
    tenant_guard.current_tenant_id(), 'records.expired', 'run_summary',
    p_run_summary_id::TEXT,
    pg_catalog.jsonb_build_object(
      'retentionCategory', v_category,
      'recordCreatedAt', v_created_at,
      'retentionExpiresAt', v_expires_at
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'run_summary_id', p_run_summary_id,
    'expired', TRUE
  );
END;
$$;

CREATE FUNCTION tenant_guard.claim_eve_replay_artifact_expiry(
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
  v_owner UUID;
  v_category TEXT;
  v_bucket TEXT;
  v_path TEXT;
  v_status TEXT;
  v_expires_at TIMESTAMPTZ;
  v_started_at TIMESTAMPTZ;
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

  UPDATE public.eve_replay_artifacts AS a
     SET status = 'delete_pending',
         deletion_started_at = pg_catalog.clock_timestamp(),
         storage_deleted_at = NULL,
         updated_at = pg_catalog.clock_timestamp()
   WHERE a.id = p_artifact_id;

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
    'storage_path', v_path
  );
END;
$$;

CREATE FUNCTION tenant_guard.release_eve_replay_artifact_deletion(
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
  v_status TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT a.status INTO v_status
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

  IF v_status <> 'delete_pending' THEN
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

CREATE FUNCTION tenant_guard.finalize_eve_replay_artifact_expiry(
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

  IF v_status <> 'delete_pending'
     OR v_started_at IS NULL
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
      'expired', FALSE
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

REVOKE ALL ON FUNCTION
  tenant_guard.expire_eve_audit_event(UUID, UUID),
  tenant_guard.expire_eve_run_summary(UUID, UUID),
  tenant_guard.claim_eve_replay_artifact_expiry(UUID, UUID),
  tenant_guard.release_eve_replay_artifact_deletion(UUID, UUID),
  tenant_guard.finalize_eve_replay_artifact_expiry(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.expire_eve_audit_event(UUID, UUID),
  tenant_guard.expire_eve_run_summary(UUID, UUID),
  tenant_guard.claim_eve_replay_artifact_expiry(UUID, UUID),
  tenant_guard.release_eve_replay_artifact_deletion(UUID, UUID),
  tenant_guard.finalize_eve_replay_artifact_expiry(UUID, UUID)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.expire_eve_audit_event(p_audit_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT e.tenant_id INTO v_tenant FROM public.eve_audit_events AS e WHERE e.id = p_audit_event_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'audit_event_id', p_audit_event_id);
  END IF;

  RETURN tenant_guard.expire_eve_audit_event(v_tenant, p_audit_event_id);
END;
$$;

CREATE FUNCTION public.expire_eve_run_summary(p_run_summary_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT s.tenant_id INTO v_tenant FROM public.eve_run_summaries AS s WHERE s.id = p_run_summary_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'run_summary_id', p_run_summary_id);
  END IF;

  RETURN tenant_guard.expire_eve_run_summary(v_tenant, p_run_summary_id);
END;
$$;

CREATE FUNCTION public.claim_eve_replay_artifact_expiry(p_artifact_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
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

  RETURN tenant_guard.claim_eve_replay_artifact_expiry(v_tenant, p_artifact_id);
END;
$$;

CREATE FUNCTION public.release_eve_replay_artifact_deletion(p_artifact_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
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

  RETURN tenant_guard.release_eve_replay_artifact_deletion(v_tenant, p_artifact_id);
END;
$$;

CREATE FUNCTION public.finalize_eve_replay_artifact_expiry(p_artifact_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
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

  RETURN tenant_guard.finalize_eve_replay_artifact_expiry(v_tenant, p_artifact_id);
END;
$$;

CREATE FUNCTION public.expired_eve_retention_records(p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  WITH audit AS (
    SELECT 'audit_event'::TEXT AS kind, e.id, e.tenant_id, e.expires_at,
           pg_catalog.row_number() OVER (
             PARTITION BY e.tenant_id ORDER BY e.expires_at, e.id
           ) AS turn
      FROM public.eve_audit_events AS e
     WHERE e.tenant_id IS NOT NULL
       AND e.expires_at <= pg_catalog.clock_timestamp()
       AND NOT EXISTS (
         SELECT 1
           FROM public.eve_retention_holds AS h
          WHERE h.tenant_id = e.tenant_id
            AND h.status = 'active'
            AND ((h.scope_type = 'audit_event' AND h.target_id = e.id::TEXT)
              OR (h.scope_type = 'category' AND h.target_id = e.retention_category))
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.eve_launch_manifests AS m WHERE m.audit_id = e.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.eve_launch_reviews AS v WHERE v.audit_id = e.id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.eve_launch_records AS l
          WHERE l.activation_audit_id = e.id OR l.close_audit_id = e.id
       )
     ORDER BY turn, e.expires_at, e.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 2000)
  ), summaries AS (
    SELECT 'run_summary'::TEXT AS kind, s.id, s.tenant_id, s.expires_at,
           pg_catalog.row_number() OVER (
             PARTITION BY s.tenant_id ORDER BY s.expires_at, s.id
           ) AS turn
      FROM public.eve_run_summaries AS s
     WHERE s.tenant_id IS NOT NULL
       AND s.expires_at <= pg_catalog.clock_timestamp()
       AND NOT EXISTS (
         SELECT 1
           FROM public.eve_retention_holds AS h
          WHERE h.tenant_id = s.tenant_id
            AND h.status = 'active'
            AND ((h.scope_type = 'run_summary' AND h.target_id = s.id::TEXT)
              OR (h.scope_type = 'category' AND h.target_id = s.retention_category))
       )
     ORDER BY turn, s.expires_at, s.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 2000)
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('kind', l.kind, 'id', l.id, 'tenant_id', l.tenant_id)
             ORDER BY l.kind, l.turn, l.expires_at, l.id
           ),
           '[]'::JSONB
         )
    FROM (
      SELECT a.kind, a.id, a.tenant_id, a.expires_at, a.turn FROM audit AS a
      UNION ALL
      SELECT r.kind, r.id, r.tenant_id, r.expires_at, r.turn FROM summaries AS r
    ) AS l
$fn$;

CREATE FUNCTION public.expired_eve_replay_artifacts(p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', d.id, 'tenant_id', d.tenant_id)
             ORDER BY d.turn, d.expires_at, d.id
           ),
           '[]'::JSONB
         )
    FROM (
      SELECT a.id, a.tenant_id, a.expires_at,
             pg_catalog.row_number() OVER (
               PARTITION BY a.tenant_id ORDER BY a.expires_at, a.id
             ) AS turn
        FROM public.eve_replay_artifacts AS a
       WHERE a.status IN ('upload_pending', 'available', 'delete_pending')
         AND a.expires_at <= pg_catalog.clock_timestamp()
         AND (a.deletion_started_at IS NULL
           OR a.deletion_started_at <= pg_catalog.clock_timestamp() - INTERVAL '15 minutes')
         AND NOT EXISTS (
           SELECT 1
             FROM public.eve_retention_holds AS h
            WHERE h.tenant_id = a.tenant_id
              AND h.status = 'active'
              AND ((h.scope_type = 'artifact' AND h.target_id = a.id::TEXT)
                OR (h.scope_type = 'category' AND h.target_id = a.category))
         )
       ORDER BY turn, a.expires_at, a.id
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 500)
    ) AS d
$fn$;

CREATE FUNCTION public.expire_eve_unowned_retention_records(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit INTEGER;
  v_id UUID;
  v_deleted INTEGER;
  v_audit INTEGER := 0;
  v_runs INTEGER := 0;
  v_referenced INTEGER := 0;
BEGIN
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 1), 1), 2000);

  FOR v_id IN
    SELECT e.id
      FROM public.eve_audit_events AS e
     WHERE e.tenant_id IS NULL
       AND e.expires_at <= pg_catalog.clock_timestamp()
     ORDER BY e.expires_at, e.id
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      DELETE FROM public.eve_audit_events AS e
       WHERE e.id = v_id AND e.tenant_id IS NULL;
      GET DIAGNOSTICS v_deleted = ROW_COUNT;
      v_audit := v_audit + v_deleted;
    EXCEPTION WHEN foreign_key_violation THEN
      v_referenced := v_referenced + 1;
    END;
  END LOOP;

  FOR v_id IN
    SELECT s.id
      FROM public.eve_run_summaries AS s
     WHERE s.tenant_id IS NULL
       AND s.expires_at <= pg_catalog.clock_timestamp()
     ORDER BY s.expires_at, s.id
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      DELETE FROM public.eve_run_summaries AS s
       WHERE s.id = v_id AND s.tenant_id IS NULL;
      GET DIAGNOSTICS v_deleted = ROW_COUNT;
      v_runs := v_runs + v_deleted;
    EXCEPTION WHEN foreign_key_violation THEN
      v_referenced := v_referenced + 1;
    END;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'auditEvents', v_audit,
    'runSummaries', v_runs,
    'referenced', v_referenced
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_eve_retention_hold(
    p_tenant_id UUID,
    p_actor_profile_id UUID,
    p_actor_role TEXT,
    p_hold_type TEXT,
    p_scope_type TEXT,
    p_target_id TEXT,
    p_reason TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE hold_id UUID := pg_catalog.gen_random_uuid();
BEGIN
    -- Row locks cannot serialize a category hold with every record expiry snapshot.
    IF p_scope_type IN ('category', 'audit_event', 'run_summary') THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0)
        );
    END IF;
    PERFORM public.assert_eve_retention_actor(p_tenant_id, p_actor_profile_id, p_actor_role);
    IF p_scope_type = 'artifact' THEN
        PERFORM 1 FROM public.eve_replay_artifacts AS artifact
        WHERE artifact.id::TEXT = p_target_id AND artifact.tenant_id = p_tenant_id
        FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_replay_artifact'; END IF;
        IF EXISTS (
            SELECT 1 FROM public.eve_replay_artifacts AS artifact
            WHERE artifact.id::TEXT = p_target_id AND artifact.tenant_id = p_tenant_id
              AND artifact.deletion_started_at > pg_catalog.now() - INTERVAL '15 minutes'
        ) THEN
            RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
        END IF;
        UPDATE public.eve_replay_artifacts SET
            deletion_started_at = NULL, updated_at = pg_catalog.now()
        WHERE id::TEXT = p_target_id AND tenant_id = p_tenant_id
          AND deletion_started_at <= pg_catalog.now() - INTERVAL '15 minutes';
    ELSIF p_scope_type = 'category' THEN
        PERFORM 1 FROM public.eve_retention_categories AS category
        WHERE category.category = p_target_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_retention_category'; END IF;
        PERFORM 1 FROM public.eve_replay_artifacts AS artifact
        WHERE artifact.tenant_id = p_tenant_id AND artifact.category = p_target_id
          AND artifact.status <> 'expired'
        ORDER BY artifact.id
        FOR UPDATE;
        IF EXISTS (
            SELECT 1 FROM public.eve_replay_artifacts AS artifact
            WHERE artifact.tenant_id = p_tenant_id AND artifact.category = p_target_id
              AND artifact.deletion_started_at > pg_catalog.now() - INTERVAL '15 minutes'
        ) THEN
            RAISE EXCEPTION 'eve_replay_artifact_deletion_in_progress';
        END IF;
        UPDATE public.eve_replay_artifacts SET
            deletion_started_at = NULL, updated_at = pg_catalog.now()
        WHERE tenant_id = p_tenant_id AND category = p_target_id
          AND deletion_started_at <= pg_catalog.now() - INTERVAL '15 minutes';
    ELSIF p_scope_type = 'audit_event' THEN
        PERFORM 1 FROM public.eve_audit_events AS audit_event
        WHERE audit_event.id::TEXT = p_target_id
          AND audit_event.tenant_id = p_tenant_id
        FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_audit_event'; END IF;
    ELSIF p_scope_type = 'run_summary' THEN
        PERFORM 1 FROM public.eve_run_summaries AS run_summary
        WHERE run_summary.id::TEXT = p_target_id
          AND run_summary.tenant_id = p_tenant_id
        FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_run_summary'; END IF;
    END IF;
    INSERT INTO public.eve_retention_holds (
        id, tenant_id, hold_type, scope_type, target_id, reason, set_by_profile_id
    ) VALUES (
        hold_id, p_tenant_id, p_hold_type, p_scope_type, p_target_id,
        pg_catalog.btrim(p_reason), p_actor_profile_id
    );
    INSERT INTO public.eve_retention_lifecycle_events (
        tenant_id, actor_profile_id, action, target_type, target_id, detail
    ) VALUES (
        p_tenant_id, p_actor_profile_id, 'hold.set', p_scope_type, p_target_id,
        pg_catalog.jsonb_build_object('holdId', hold_id, 'holdType', p_hold_type)
    );
    RETURN hold_id;
END;
$$;

REVOKE ALL ON FUNCTION
  public.expire_eve_audit_event(UUID),
  public.expire_eve_run_summary(UUID),
  public.claim_eve_replay_artifact_expiry(UUID),
  public.release_eve_replay_artifact_deletion(UUID),
  public.finalize_eve_replay_artifact_expiry(UUID),
  public.expired_eve_retention_records(INTEGER),
  public.expired_eve_replay_artifacts(INTEGER),
  public.expire_eve_unowned_retention_records(INTEGER),
  public.set_eve_retention_hold(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.expire_eve_audit_event(UUID),
  public.expire_eve_run_summary(UUID),
  public.claim_eve_replay_artifact_expiry(UUID),
  public.release_eve_replay_artifact_deletion(UUID),
  public.finalize_eve_replay_artifact_expiry(UUID),
  public.expired_eve_retention_records(INTEGER),
  public.expired_eve_replay_artifacts(INTEGER),
  public.expire_eve_unowned_retention_records(INTEGER),
  public.set_eve_retention_hold(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
