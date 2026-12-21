-- AL-2671 (foundation review FR-06). WP13 imports delete what they uploaded
-- and staged once its window ends.
--
-- The commands already date every batch from the import decisions:
-- issue_import_upload sets purge_at 24 hours ahead (ADR-IM-015, unfinished
-- uploads), the dry run 14 days after the file was checked (ADR-IM-019 14,
-- drafts), and the commit 30 days after commit, the end of the reversal
-- window (ADR-IM-015, ADR-IM-018). Nothing deleted anything. This migration
-- adds the worker step that does:
--
-- 1. public.claim_import_purge() and tenant_guard.claim_import_purge(uuid,
--    uuid) lease the batch whose purge_at passed first: not held, not purged,
--    and in a state nothing will act on again (rejected, committed, reversed,
--    stopped), or an unfinished upload or unimported check (uploading,
--    ready), which the claim discards first as rejected with problem
--    'expired', so no command can commit it, dry-run it or reissue its
--    upload. Paused and running batches are never claimed.
-- 2. public.purge_import_chunk(uuid, bigint, text) and
--    tenant_guard.purge_import_chunk(uuid, uuid, bigint, text) finish one
--    leased step. Called after the worker removed the file through the
--    storage module, it deletes up to 1,000 staged rows (their gift subtotals
--    cascade), and once none remain records purged_at and one audit row
--    without row content. Called with a problem code because the file could
--    not be removed, it deletes nothing, records the code in the new column
--    purge_problem and keeps the lease, so the run moves on to other batches
--    and the next run tries again.
-- 3. private.import_batches.purge_problem (nullable) and its safe-code check.
--    tenant_guard.import_batch_status reports it as the batch's problem
--    while it is set, so the staff screen shows a batch that cannot be
--    purged. The batch's own problem is kept and shows again afterwards.
-- 4. tenant_guard.import_batch_anchors gains held, purge_at and purged_at,
--    for the worker's discovery. It still shows no key, file or row.
-- 5. private.enforce_import_rows_lifecycle also admits the expired delete
--    for a stopped batch, which nothing resumes, commits or reverses.
--
-- The batch row, its counts, digest and outcomes, its bindings, and every
-- Party, donor, worker, fund, gift and external identifier the import wrote
-- with its import_batch_id stay. A held batch is never purged.
--
-- Expand only: one nullable column with a check on a private table, a view
-- replaced in place with three columns appended, two function bodies
-- replaced with unchanged signatures, return types, owners and grants, and
-- four new functions. Nothing is dropped, renamed or revoked from a caller.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-2671
--
-- Locks: ALTER TABLE private.import_batches ADD COLUMN takes a brief ACCESS
-- EXCLUSIVE lock on that small private table and scans it once for the new
-- check, whose column is empty. CREATE OR REPLACE VIEW and FUNCTION, CREATE
-- FUNCTION, GRANT and REVOKE take catalog locks only. lock_timeout is 5s.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.claim_import_purge()') IS NOT NULL
--    AND to_regprocedure('public.purge_import_chunk(uuid,bigint,text)') IS NOT NULL
--    AND has_function_privilege('service_role', 'public.purge_import_chunk(uuid,bigint,text)', 'EXECUTE')
--    AND NOT has_function_privilege('authenticated', 'public.purge_import_chunk(uuid,bigint,text)', 'EXECUTE')
--    AND NOT has_function_privilege('authenticated', 'public.claim_import_purge()', 'EXECUTE')
--    AND EXISTS (
--          SELECT 1 FROM information_schema.columns
--           WHERE table_schema = 'private'
--             AND table_name = 'import_batches'
--             AND column_name = 'purge_problem'
--        );
-- Check ends
-- Expected: true.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first statement,
-- the ADD COLUMN (42701). This file has committed when this read-only check
-- is true: SELECT to_regprocedure('public.purge_import_chunk(uuid,bigint,text)')
-- IS NOT NULL. Then follow the steps of docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270258010000, in place of the section's own.
--
-- Grants: docs/security/function-execute-grants/al-2671-import-purge.md.
--
-- Down: roll back the application first, so that no worker calls
-- claim_import_purge or purge_import_chunk. Files and rows already purged
-- stay deleted; their windows had ended. The column, the view's added
-- columns, the status read and the trigger's admission of stopped batches
-- stay too: without these functions nothing writes purge_problem or deletes
-- a staged row, so they change nothing.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP FUNCTION IF EXISTS public.purge_import_chunk(uuid, bigint, text);
-- DROP FUNCTION IF EXISTS public.claim_import_purge();
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION IF EXISTS tenant_guard.purge_import_chunk(uuid, uuid, bigint, text);
-- DROP FUNCTION IF EXISTS tenant_guard.claim_import_purge(uuid, uuid);
-- RESET ROLE;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.import_batches
  ADD COLUMN purge_problem TEXT
  CONSTRAINT import_batches_purge_problem_check
    CHECK (purge_problem IS NULL OR purge_problem ~ '^[a-z0-9_]{1,64}$');

CREATE OR REPLACE VIEW tenant_guard.import_batch_anchors AS
  SELECT b.id, b.tenant_id, b.phase, b.state, b.lease_until, b.next_at,
         b.held, b.purge_at, b.purged_at
    FROM private.import_batches AS b;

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
    'problem', COALESCE(v_batch.purge_problem, v_batch.problem),
    'reverse_until', v_batch.reverse_until
  );
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
     OR v_batch.state NOT IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
     OR v_batch.purge_at IS NULL
     OR v_batch.purge_at > v_now
     OR (v_batch.lease_until IS NOT NULL AND v_batch.lease_until > v_now) THEN
    RETURN NULL;
  END IF;

  v_attempt := v_batch.attempt + 1;
  v_lease_until := v_now + INTERVAL '60 seconds';

  UPDATE private.import_batches AS b
     SET state = CASE WHEN b.state IN ('uploading', 'ready') THEN 'rejected' ELSE b.state END,
         problem = CASE WHEN b.state IN ('uploading', 'ready') THEN 'expired' ELSE b.problem END,
         attempt = v_attempt,
         lease_until = v_lease_until,
         next_at = v_lease_until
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
       SET purge_problem = p_problem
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
BEGIN
  SELECT b.id
    INTO v_batch_id
    FROM tenant_guard.import_batch_anchors AS b
   WHERE b.purged_at IS NULL
     AND NOT b.held
     AND b.state IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
     AND b.purge_at <= pg_catalog.clock_timestamp()
     AND (b.lease_until IS NULL OR b.lease_until <= pg_catalog.clock_timestamp())
   ORDER BY b.purge_at ASC, b.id ASC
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

  RETURN tenant_guard.claim_import_purge(v_tenant_id, v_batch_id);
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

NOTIFY pgrst, 'reload schema';

COMMIT;
