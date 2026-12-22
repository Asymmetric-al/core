-- AL-2671 (foundation review FR-06). WP13 imports delete what they uploaded
-- and staged once its window ends.
--
-- The commands already date every batch from the import decisions:
-- issue_import_upload sets purge_at 24 hours ahead (ADR-IM-015, unfinished
-- uploads), the dry run 14 days after the file was checked (ADR-IM-019 14,
-- drafts), and the commit 30 days after commit, the end of the reversal
-- window (ADR-IM-015, ADR-IM-018). Nothing deleted anything. This migration
-- adds the worker step that does, and ships it report-only (ADR-IM-015 12):
--
-- 1. private.import_purge_settings, one row, says whether the purge deletes.
--    It ships with deletes false. Only the owner turns deletion on, as
--    postgres, with private.set_import_purge_deletes(boolean, text), which
--    records who, when and why in the row and in one audit row. No tenant,
--    staff, service or tenant_guard role can read or change the row. The
--    view tenant_guard.import_purge_mode shows the worker the switch only.
--    The public wrappers read it: the worker's only way in, since PostgREST
--    exposes no tenant_guard function. tenant_guard itself may hold no
--    privilege on a view (#2250 check 17), so its commands do not read it.
-- 2. tenant_guard.import_purge_due lists the batches the purge would act on
--    now, and public.report_import_purge() reports them, the first 100 in
--    the order the purge takes them, without changing anything. The worker
--    reads the report on every run. While deletes is false it stops there,
--    the claim wrapper returns nothing before it claims anything, and the
--    step wrapper refuses (55000).
-- 3. public.claim_import_purge() and tenant_guard.claim_import_purge(uuid,
--    uuid) lease the next due batch: not held, not purged, and in a state
--    nothing will act on again (rejected, committed, reversed, stopped), or
--    an unfinished upload or unimported check (uploading, ready), which the
--    claim discards first as rejected with problem 'expired', so no command
--    can commit it, dry-run it or reissue its upload. A check paused during
--    validation is a draft too (ADR-IM-019 14): it has written no record,
--    and the claim discards it the same way, clearing its phase. Running
--    batches, and batches paused while importing or reversing, are never
--    claimed. The organization tried least recently comes
--    first, then the batch tried least recently, then the oldest date, so
--    one organization's failing, locked or large batches never hold back
--    another organization's. A batch whose file could not be removed waits
--    one hour before it is tried again. The wrapper passes over a batch that
--    another session holds locked and tries the next, up to ten. Each try
--    runs in its own subtransaction, rolled back with the private code P2671
--    when nothing was claimed, so the organization a passed-over try entered
--    is left again before the next.
-- 4. public.purge_import_chunk(uuid, bigint, text) and
--    tenant_guard.purge_import_chunk(uuid, uuid, bigint, text) finish one
--    leased step. Called after the worker removed the file through the
--    storage module, it deletes up to 1,000 staged rows (their gift subtotals
--    cascade), and once none remain records purged_at and one audit row
--    without row content. Called with a problem code because the file could
--    not be removed, it deletes nothing, records the code in purge_problem
--    and frees the lease.
-- 5. private.import_batches gains purge_problem, with a safe-code check, and
--    purge_tried_at, the time of the batch's last purge claim.
-- 6. tenant_guard.issue_import_upload: a retry that returns the same upload,
--    which the caller signs again, moves purge_at to at least 24 hours after
--    the retry. An abandoned upload is purged within 24 hours and one worker
--    run of its last signing, after every link it was given has expired. The
--    body is otherwise unchanged from 20270240010000. Its owner holds
--    EXECUTE on it for the replace only (the plpgsql validator asks for it).
-- 7. tenant_guard.import_batch_status adds purge_problem, discard_at (the
--    purge date of an upload, a checked file or a paused check that is not
--    held, from 7 days before it, ADR-IM-019 14) and discarded (true once
--    the purge discarded it, ADR-IM-019 7). problem stays the import's own.
-- 8. tenant_guard.import_batch_anchors gains held, purge_at and purged_at.
--    It still shows no key, file or row.
-- 9. private.enforce_import_rows_lifecycle also admits the expired delete
--    for a stopped batch, which nothing resumes, commits or reverses.
-- 10. The trigger renew_import_check_purge_row restarts a check's 14 days
--    whenever it pauses or resumes during validation, so a paused check is
--    discarded 14 days after its last change (ADR-IM-019 14). It moves
--    purge_at later only, and touches no other column or transition.
--
-- The batch row, its counts, digest and outcomes, its bindings, and every
-- Party, donor, worker, fund, gift and external identifier the import wrote
-- with its import_batch_id stay. A held batch is never purged.
--
-- Expand only: two nullable columns on a private table, one with a check; a
-- new private table with one row; two new views and one view replaced in
-- place with three columns appended; three function bodies replaced with
-- unchanged signatures, return types, owners and grants; seven new
-- functions; and one new row trigger on a private table that only moves a
-- date later. Nothing is dropped, renamed or revoked from a caller, and no
-- privilege changes once this transaction commits.
-- EXPAND-EXCEPTION: The two REVOKEs on existing objects remove only this transaction's temporary grants to tenant_guard, CREATE on its schema and EXECUTE on tenant_guard.issue_import_upload, which its owner needs to replace the body. Every role ends with exactly the privileges it had. issue=AL-2671
--
-- Locks: ALTER TABLE private.import_batches ADD COLUMN takes a brief ACCESS
-- EXCLUSIVE lock on that small private table and scans it once for the new
-- check, whose column is empty. CREATE TRIGGER takes a brief SHARE ROW
-- EXCLUSIVE lock on the same table. CREATE TABLE and its one INSERT touch only
-- the new table. CREATE OR REPLACE VIEW and FUNCTION, CREATE FUNCTION, GRANT
-- and REVOKE take catalog locks only. lock_timeout is 5s.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.claim_import_purge()') IS NOT NULL
--    AND to_regprocedure('public.purge_import_chunk(uuid,bigint,text)') IS NOT NULL
--    AND to_regprocedure('public.report_import_purge()') IS NOT NULL
--    AND has_function_privilege('service_role', 'public.purge_import_chunk(uuid,bigint,text)', 'EXECUTE')
--    AND has_function_privilege('service_role', 'public.report_import_purge()', 'EXECUTE')
--    AND NOT has_function_privilege('authenticated', 'public.purge_import_chunk(uuid,bigint,text)', 'EXECUTE')
--    AND NOT has_function_privilege('authenticated', 'public.claim_import_purge()', 'EXECUTE')
--    AND NOT has_function_privilege('service_role', 'private.set_import_purge_deletes(boolean,text)', 'EXECUTE')
--    AND (SELECT count(*) FROM private.import_purge_settings) = 1
--    AND EXISTS (
--          SELECT 1 FROM pg_catalog.pg_trigger
--           WHERE tgrelid = 'private.import_batches'::regclass
--             AND tgname = 'renew_import_check_purge_row'
--        )
--    AND (
--          SELECT count(*) FROM information_schema.columns
--           WHERE table_schema = 'private'
--             AND table_name = 'import_batches'
--             AND column_name IN ('purge_problem', 'purge_tried_at')
--        ) = 2;
-- Check ends
-- Expected: true.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first statement,
-- the ADD COLUMN (42701). This file has committed when this read-only check
-- is true: SELECT to_regprocedure('public.report_import_purge()') IS NOT
-- NULL. Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270258010000, in place of the section's own.
--
-- Grants: docs/security/function-execute-grants/al-2671-import-purge.md.
--
-- Down: roll back the application first, so that no worker calls
-- report_import_purge, claim_import_purge or purge_import_chunk. Files and
-- rows already purged stay deleted; their windows had ended. The columns,
-- the settings table and its row, the anchors view's and the status read's
-- added columns, the upload retry's later date and the trigger's admission
-- of stopped batches stay too: without these functions nothing reads the
-- switch, writes purge_problem or purge_tried_at, or deletes a staged row.
-- The trigger that restarts a paused check's date goes with them.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP TRIGGER IF EXISTS renew_import_check_purge_row ON private.import_batches;
-- DROP FUNCTION IF EXISTS private.renew_import_check_purge();
-- DROP FUNCTION IF EXISTS public.report_import_purge();
-- DROP FUNCTION IF EXISTS public.purge_import_chunk(uuid, bigint, text);
-- DROP FUNCTION IF EXISTS public.claim_import_purge();
-- DROP FUNCTION IF EXISTS private.set_import_purge_deletes(boolean, text);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION IF EXISTS tenant_guard.purge_import_chunk(uuid, uuid, bigint, text);
-- DROP FUNCTION IF EXISTS tenant_guard.claim_import_purge(uuid, uuid);
-- RESET ROLE;
-- DROP VIEW IF EXISTS tenant_guard.import_purge_due;
-- DROP VIEW IF EXISTS tenant_guard.import_purge_mode;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.import_batches
  ADD COLUMN purge_problem TEXT
    CONSTRAINT import_batches_purge_problem_check
      CHECK (purge_problem IS NULL OR purge_problem ~ '^[a-z0-9_]{1,64}$'),
  ADD COLUMN purge_tried_at TIMESTAMPTZ;

CREATE TABLE private.import_purge_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE
    CONSTRAINT import_purge_settings_one_row CHECK (id),
  deletes BOOLEAN NOT NULL DEFAULT FALSE,
  changed_at TIMESTAMPTZ NOT NULL,
  changed_by TEXT NOT NULL,
  reason TEXT NOT NULL
    CONSTRAINT import_purge_settings_reason_check
      CHECK (pg_catalog.char_length(pg_catalog.btrim(reason)) BETWEEN 1 AND 500)
);

ALTER TABLE private.import_purge_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_purge_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.import_purge_settings
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

INSERT INTO private.import_purge_settings (id, deletes, changed_at, changed_by, reason)
VALUES (
  TRUE,
  FALSE,
  pg_catalog.clock_timestamp(),
  'migration 20270258010000',
  'Report-only until the owner turns deletion on (ADR-IM-015 point 12)'
);

CREATE OR REPLACE VIEW tenant_guard.import_batch_anchors AS
  SELECT b.id, b.tenant_id, b.phase, b.state, b.lease_until, b.next_at,
         b.held, b.purge_at, b.purged_at
    FROM private.import_batches AS b;

CREATE VIEW tenant_guard.import_purge_mode AS
  SELECT s.deletes, s.changed_at
    FROM private.import_purge_settings AS s;

ALTER VIEW tenant_guard.import_purge_mode OWNER TO postgres;
REVOKE ALL ON tenant_guard.import_purge_mode
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.import_purge_mode TO service_role;

CREATE VIEW tenant_guard.import_purge_due AS
  SELECT b.id, b.tenant_id, b.state, b.purge_at, b.purge_problem,
         b.purge_tried_at,
         (
           SELECT pg_catalog.max(o.purge_tried_at)
             FROM private.import_batches AS o
            WHERE o.tenant_id = b.tenant_id
         ) AS tenant_tried_at
    FROM private.import_batches AS b
   WHERE b.purged_at IS NULL
     AND NOT b.held
     AND (
       b.state IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
       OR (b.state = 'paused' AND b.phase = 'validate')
     )
     AND b.purge_at <= pg_catalog.clock_timestamp()
     AND (b.lease_until IS NULL OR b.lease_until <= pg_catalog.clock_timestamp())
     AND (
       b.purge_problem IS NULL
       OR b.purge_tried_at IS NULL
       OR b.purge_tried_at <= pg_catalog.clock_timestamp() - INTERVAL '1 hour'
     );

ALTER VIEW tenant_guard.import_purge_due OWNER TO postgres;
REVOKE ALL ON tenant_guard.import_purge_due
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.import_purge_due TO service_role;

CREATE OR REPLACE FUNCTION private.enforce_import_rows_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch RECORD;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT b.state, b.phase
      INTO v_batch
      FROM private.import_batches AS b
     WHERE b.tenant_id = NEW.tenant_id
       AND b.id = NEW.batch_id;

    IF NOT FOUND OR v_batch.state IS DISTINCT FROM 'validating' OR v_batch.phase IS DISTINCT FROM 'validate' THEN
      RAISE EXCEPTION 'import_rows_insert_only_during_validation'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'import_rows_immutable'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    SELECT b.state, b.held, b.purge_at
      INTO v_batch
      FROM private.import_batches AS b
     WHERE b.tenant_id = OLD.tenant_id
       AND b.id = OLD.batch_id;

    IF NOT FOUND
       OR v_batch.held IS TRUE
       OR v_batch.state NOT IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
       OR v_batch.purge_at IS NULL
       OR v_batch.purge_at > pg_catalog.clock_timestamp() THEN
      RAISE EXCEPTION 'import_rows_delete_only_at_expiry'
        USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

CREATE FUNCTION private.renew_import_check_purge()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.purge_at := GREATEST(NEW.purge_at, pg_catalog.clock_timestamp() + INTERVAL '14 days');

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.renew_import_check_purge() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.renew_import_check_purge()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER renew_import_check_purge_row
  BEFORE UPDATE OF state ON private.import_batches
  FOR EACH ROW
  WHEN (
    OLD.phase = 'validate'
    AND NEW.phase = 'validate'
    AND OLD.state IS DISTINCT FROM NEW.state
    AND (OLD.state = 'paused' OR NEW.state = 'paused')
  )
  EXECUTE FUNCTION private.renew_import_check_purge();

CREATE OR REPLACE FUNCTION tenant_guard.import_batch_status(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_after BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_batch private.import_batches%ROWTYPE;
  v_after BIGINT;
  v_errors JSONB;
BEGIN
  v_after := GREATEST(COALESCE(p_after, 0), 0);
  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('row_no', err.row_no, 'code', err.code)
             ORDER BY err.row_no ASC
           ),
           '[]'::jsonb
         )
    INTO v_errors
    FROM (
      SELECT r.row_no, r.code
        FROM private.import_rows AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.batch_id = p_batch_id
         AND r.code IS NOT NULL
         AND r.row_no > v_after
       ORDER BY r.row_no ASC
       LIMIT 50
    ) AS err;

  RETURN pg_catalog.jsonb_build_object(
    'batch_id', v_batch.id,
    'state', v_batch.state,
    'phase', v_batch.phase,
    'cursor', v_batch.cursor,
    'digest', v_batch.digest,
    'expected', v_batch.expected,
    'actual', v_batch.actual,
    'rejected', v_batch.rejected,
    'errors', v_errors,
    'problem', v_batch.problem,
    'purge_problem', v_batch.purge_problem,
    'reverse_until', v_batch.reverse_until,
    'discard_at', CASE
      WHEN (
             v_batch.state IN ('uploading', 'ready')
             OR (v_batch.state = 'paused' AND v_batch.phase = 'validate')
           )
       AND NOT v_batch.held
       AND v_batch.purged_at IS NULL
       AND v_batch.purge_at <= pg_catalog.clock_timestamp() + INTERVAL '7 days'
      THEN v_batch.purge_at
    END,
    'discarded', v_batch.state = 'rejected'
      AND v_batch.problem IS NOT DISTINCT FROM 'expired'
  );
END;
$$;

CREATE FUNCTION private.set_import_purge_deletes(
  p_deletes BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_reason TEXT;
  v_setting private.import_purge_settings%ROWTYPE;
BEGIN
  v_reason := pg_catalog.btrim(p_reason);

  IF p_deletes IS NULL
     OR v_reason IS NULL
     OR pg_catalog.char_length(v_reason) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Invalid import purge setting' USING ERRCODE = '22023';
  END IF;

  UPDATE private.import_purge_settings AS s
     SET deletes = p_deletes,
         changed_at = pg_catalog.clock_timestamp(),
         changed_by = SESSION_USER,
         reason = v_reason
   WHERE s.id
  RETURNING s.* INTO v_setting;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import purge setting not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    NULL,
    NULL,
    'import.purge_deletes_changed',
    'import_purge_settings',
    NULL,
    pg_catalog.jsonb_build_object(
      'deletes', v_setting.deletes,
      'changed_by', v_setting.changed_by,
      'reason', v_setting.reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'deletes', v_setting.deletes,
    'changed_at', v_setting.changed_at,
    'changed_by', v_setting.changed_by,
    'reason', v_setting.reason
  );
END;
$$;

ALTER FUNCTION private.set_import_purge_deletes(BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.set_import_purge_deletes(BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

GRANT EXECUTE ON FUNCTION tenant_guard.issue_import_upload(UUID, TEXT, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.issue_import_upload(
  p_tenant_id UUID,
  p_source TEXT,
  p_request_id UUID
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
  v_existing private.import_batches%ROWTYPE;
  v_batch_id UUID;
  v_object_key TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF tenant_guard.request_assignment_id() IS NULL
     OR v_ctx.role IS DISTINCT FROM 'staff'
     OR v_ctx.is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: active tenant administrator staff assignment is required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF NOT tenant_guard.import_enabled() THEN
    RAISE EXCEPTION 'imports_disabled' USING ERRCODE = '0A000';
  END IF;

  IF p_source IS NULL OR p_source !~ '^[A-Za-z0-9_-]{1,100}$' THEN
    RAISE EXCEPTION 'Invalid import source' USING ERRCODE = '22023';
  END IF;

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Import request id is required' USING ERRCODE = '22004';
  END IF;

  SELECT b.*
    INTO v_existing
    FROM private.import_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.request_id = p_request_id
     FOR UPDATE;

  IF FOUND THEN
    IF v_existing.created_by = v_ctx.actor_id
       AND v_existing.source = p_source
       AND v_existing.state = 'uploading' THEN
      UPDATE private.import_batches AS b
         SET purge_at = GREATEST(b.purge_at, pg_catalog.clock_timestamp() + INTERVAL '24 hours')
       WHERE b.tenant_id = v_ctx.tenant_id
         AND b.id = v_existing.id;

      RETURN pg_catalog.jsonb_build_object(
        'batch_id', v_existing.id,
        'object_key', v_existing.object_key
      );
    END IF;

    RAISE EXCEPTION 'Import request id already used' USING ERRCODE = '23505';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_batch_id := pg_catalog.gen_random_uuid();
  v_object_key := v_ctx.tenant_id::text || '/' || v_batch_id::text || '/input.ndjson';

  INSERT INTO private.import_batches (
    tenant_id,
    id,
    source,
    request_id,
    object_key,
    created_by,
    created_at,
    actor_id,
    assignment_id,
    state,
    phase,
    attempt,
    failures,
    byte_offset,
    cursor,
    rejected,
    held,
    purge_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_batch_id,
    p_source,
    p_request_id,
    v_object_key,
    v_ctx.actor_id,
    v_now,
    v_ctx.actor_id,
    v_ctx.assignment_id,
    'uploading',
    NULL,
    0,
    0,
    0,
    0,
    0,
    FALSE,
    v_now + INTERVAL '24 hours'
  )
  ON CONFLICT ON CONSTRAINT import_batches_tenant_request_id_key DO NOTHING
  RETURNING id, object_key INTO v_batch_id, v_object_key;

  IF v_batch_id IS NULL THEN
    SELECT b.*
      INTO v_existing
      FROM private.import_batches AS b
     WHERE b.tenant_id = v_ctx.tenant_id
       AND b.request_id = p_request_id
       FOR UPDATE;

    IF FOUND
       AND v_existing.created_by = v_ctx.actor_id
       AND v_existing.source = p_source
       AND v_existing.state = 'uploading' THEN
      UPDATE private.import_batches AS b
         SET purge_at = GREATEST(b.purge_at, pg_catalog.clock_timestamp() + INTERVAL '24 hours')
       WHERE b.tenant_id = v_ctx.tenant_id
         AND b.id = v_existing.id;

      RETURN pg_catalog.jsonb_build_object(
        'batch_id', v_existing.id,
        'object_key', v_existing.object_key
      );
    END IF;

    RAISE EXCEPTION 'Import request id already used' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'import.upload_issued',
    'import_batch',
    v_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'source', p_source,
      'state', 'uploading'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'batch_id', v_batch_id,
    'object_key', v_object_key
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION tenant_guard.issue_import_upload(UUID, TEXT, UUID) FROM tenant_guard;

CREATE FUNCTION tenant_guard.claim_import_purge(
  p_tenant_id UUID,
  p_batch_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch private.import_batches%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_attempt BIGINT;
  v_lease_until TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id
     FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_batch.purged_at IS NOT NULL
     OR v_batch.held
     OR NOT (
       v_batch.state IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
       OR (v_batch.state = 'paused' AND v_batch.phase = 'validate')
     )
     OR v_batch.purge_at IS NULL
     OR v_batch.purge_at > v_now
     OR (v_batch.lease_until IS NOT NULL AND v_batch.lease_until > v_now)
     OR (
       v_batch.purge_problem IS NOT NULL
       AND v_batch.purge_tried_at IS NOT NULL
       AND v_batch.purge_tried_at > v_now - INTERVAL '1 hour'
     ) THEN
    RETURN NULL;
  END IF;

  v_attempt := v_batch.attempt + 1;
  v_lease_until := v_now + INTERVAL '60 seconds';

  UPDATE private.import_batches AS b
     SET state = CASE WHEN b.state IN ('uploading', 'ready', 'paused') THEN 'rejected' ELSE b.state END,
         phase = NULL,
         problem = CASE WHEN b.state IN ('uploading', 'ready', 'paused') THEN 'expired' ELSE b.problem END,
         attempt = v_attempt,
         lease_until = v_lease_until,
         next_at = v_lease_until,
         purge_tried_at = v_now
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  RETURN pg_catalog.jsonb_build_object(
    'batch_id', v_batch.id,
    'phase', 'purge',
    'attempt', v_attempt,
    'byte_offset', v_batch.byte_offset,
    'object_key', v_batch.object_key,
    'cursor', v_batch.cursor
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.claim_import_purge(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_import_purge(UUID, UUID) TO service_role;

CREATE FUNCTION tenant_guard.purge_import_chunk(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_attempt BIGINT,
  p_problem TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch private.import_batches%ROWTYPE;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL
     OR p_attempt IS NULL
     OR (p_problem IS NOT NULL AND p_problem !~ '^[a-z0-9_]{1,64}$') THEN
    RAISE EXCEPTION 'Invalid purge_import_chunk arguments' USING ERRCODE = '22023';
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_batch.attempt IS DISTINCT FROM p_attempt
     OR v_batch.lease_until IS NULL
     OR v_batch.lease_until <= v_now
     OR v_batch.purged_at IS NOT NULL
     OR v_batch.held
     OR v_batch.state NOT IN ('rejected', 'committed', 'reversed', 'stopped')
     OR v_batch.purge_at IS NULL
     OR v_batch.purge_at > v_now THEN
    RAISE EXCEPTION 'Import chunk lease is stale or expired' USING ERRCODE = '40001';
  END IF;

  IF p_problem IS NOT NULL THEN
    UPDATE private.import_batches AS b
       SET purge_problem = p_problem,
           lease_until = NULL,
           next_at = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    RETURN pg_catalog.jsonb_build_object(
      'state', v_batch.state,
      'cursor', v_batch.cursor,
      'problem', p_problem
    );
  END IF;

  DELETE FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no IN (
       SELECT s.row_no
         FROM private.import_rows AS s
        WHERE s.tenant_id = p_tenant_id
          AND s.batch_id = p_batch_id
        ORDER BY s.row_no ASC
        LIMIT 1000
     );

  IF EXISTS (
    SELECT 1
      FROM private.import_rows AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.batch_id = p_batch_id
  ) THEN
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           next_at = NULL,
           purge_problem = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;
  ELSE
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           next_at = NULL,
           purge_problem = NULL,
           purged_at = v_now
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'import.purged',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'state', v_batch.state,
        'problem', v_batch.problem,
        'purge_at', v_batch.purge_at,
        'purged_at', v_now
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', v_batch.state,
    'cursor', v_batch.cursor,
    'problem', v_batch.problem
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.purge_import_chunk(UUID, UUID, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.purge_import_chunk(UUID, UUID, BIGINT, TEXT) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.claim_import_purge()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_batch_id UUID;
  v_tenant_id UUID;
  v_claim JSONB;
  v_passed UUID[];
BEGIN
  IF (SELECT m.deletes FROM tenant_guard.import_purge_mode AS m) IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  v_passed := ARRAY[]::UUID[];

  FOR v_try IN 1..10 LOOP
    SELECT d.id
      INTO v_batch_id
      FROM tenant_guard.import_purge_due AS d
     WHERE d.id <> ALL (v_passed)
     ORDER BY d.tenant_tried_at ASC NULLS FIRST,
              d.purge_tried_at ASC NULLS FIRST,
              d.purge_at ASC,
              d.id ASC
     LIMIT 1;

    IF v_batch_id IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT b.tenant_id
      INTO v_tenant_id
      FROM tenant_guard.import_batch_anchors AS b
     WHERE b.id = v_batch_id;

    IF v_tenant_id IS NULL THEN
      RETURN NULL;
    END IF;

    BEGIN
      v_claim := tenant_guard.claim_import_purge(v_tenant_id, v_batch_id);

      IF v_claim IS NULL THEN
        RAISE EXCEPTION 'import_purge_passed' USING ERRCODE = 'P2671';
      END IF;

      RETURN v_claim;
    EXCEPTION
      WHEN SQLSTATE 'P2671' THEN
        v_passed := v_passed || v_batch_id;
    END;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.claim_import_purge() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_import_purge()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.claim_import_purge() TO service_role;

CREATE FUNCTION public.purge_import_chunk(
  p_batch_id UUID,
  p_attempt BIGINT,
  p_problem TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  IF (SELECT m.deletes FROM tenant_guard.import_purge_mode AS m) IS NOT TRUE THEN
    RAISE EXCEPTION 'import_purge_report_only' USING ERRCODE = '55000';
  END IF;

  SELECT b.tenant_id
    INTO v_tenant_id
    FROM tenant_guard.import_batch_anchors AS b
   WHERE b.id = p_batch_id;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN tenant_guard.purge_import_chunk(v_tenant_id, p_batch_id, p_attempt, p_problem);
END;
$$;

ALTER FUNCTION public.purge_import_chunk(UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.purge_import_chunk(UUID, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.purge_import_chunk(UUID, BIGINT, TEXT) TO service_role;

CREATE FUNCTION public.report_import_purge()
RETURNS JSONB
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'deletes',
    COALESCE((SELECT m.deletes FROM tenant_guard.import_purge_mode AS m), FALSE),
    'total',
    (SELECT pg_catalog.count(*) FROM tenant_guard.import_purge_due AS d),
    'due',
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'batch_id', x.id,
                   'tenant_id', x.tenant_id,
                   'state', x.state,
                   'purge_at', x.purge_at,
                   'problem', x.purge_problem
                 )
                 ORDER BY x.tenant_tried_at ASC NULLS FIRST,
                          x.purge_tried_at ASC NULLS FIRST,
                          x.purge_at ASC,
                          x.id ASC
               )
          FROM (
            SELECT d.id, d.tenant_id, d.state, d.purge_at, d.purge_problem,
                   d.purge_tried_at, d.tenant_tried_at
              FROM tenant_guard.import_purge_due AS d
             ORDER BY d.tenant_tried_at ASC NULLS FIRST,
                      d.purge_tried_at ASC NULLS FIRST,
                      d.purge_at ASC,
                      d.id ASC
             LIMIT 100
          ) AS x
      ),
      '[]'::jsonb
    )
  );
$$;

ALTER FUNCTION public.report_import_purge() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.report_import_purge()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.report_import_purge() TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
