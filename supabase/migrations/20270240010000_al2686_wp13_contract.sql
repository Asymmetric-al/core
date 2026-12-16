-- AL-2686 / AL-2671. WP13 lane 0: first import contract, private tables,
-- core-imports private bucket, sealed state machine, authority checks and
-- raising owner stubs.
--
-- 1. Adds nullable public.parties.import_archived_at (metadata-only expand).
-- 2. Creates private.import_batches, private.import_rows, private.import_gift_deltas,
--    private.import_bindings and private.import_outcomes with forced RLS,
--    tenant_guard isolation policies, immutability and typed-target triggers,
--    per-tenant commit/reverse serialization (including paused), and zero
--    client grants. Worker wrappers read six discovery columns through
--    tenant_guard.import_batch_anchors without access to the private schema.
-- 3. Provisions private bucket core-imports with zero storage.objects policies
--    for anon or authenticated.
-- 4. Installs internal guard-only helpers and raising owner stubs
--    (import_enabled=false, validate_import_row, apply_import_person_or_fund,
--    archive_import_person, post_import_gift).
-- 5. Installs the six human RPCs (issue_import_upload, start_import_dry_run,
--    read_import_batch, commit_import, reverse_import, resume_import) and the
--    four worker RPCs (claim_import_chunk, stage_import_chunk,
--    apply_import_chunk, reverse_import_chunk) in tenant_guard + public.
--    reverse_import checks the requested action under the batch lock. Only a
--    committed batch can be reversed. Stopping a batch paused in apply
--    reverses what the batch applied through the same reversal chunks,
--    frees the organization's commit and reverse slot, and the batch ends
--    'stopped', which nothing resumes, commits or reverses. Each reversal
--    records reversed_at when it ends.
--    Stage sums only new gifts by donor, currency and month. At EOF and
--    confirmation the private capacity check reads those keys and the giving
--    projections, never the whole file. Overflow during posting rolls back
--    the current chunk before recording an apply pause.
-- 6. Seeds five baseline public.field_policies rows for
--    public.parties.import_archived_at only.
--
-- Expand only: one nullable column on public.parties, five new private tables,
-- one worker view, one private bucket, new functions and grants, and five policy rows
-- for the new public column.
-- Nothing is dropped, renamed, or revoked from existing callers.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-2686
--
-- Locks: read on a replay of every migration, ALTER TABLE public.parties ADD
-- COLUMN import_archived_at TIMESTAMPTZ takes a brief ACCESS EXCLUSIVE lock on
-- public.parties with no table scan or rewrite (nullable, no default). The five
-- new private tables are created empty. Literal INSERT into public.field_policies
-- takes ROW EXCLUSIVE. CREATE FUNCTION, ALTER FUNCTION OWNER and GRANT take
-- AccessShareLock on system catalogs only; no existing business table is
-- scanned or rewritten.
--
-- Read-only check:
-- Check begins
-- SELECT to_regclass('private.import_batches') IS NOT NULL
--    AND to_regclass('private.import_rows') IS NOT NULL
--    AND to_regclass('private.import_gift_deltas') IS NOT NULL
--    AND has_function_privilege('tenant_guard', 'private.import_giving_overflow(uuid,uuid)', 'EXECUTE')
--    AND NOT has_function_privilege('service_role', 'private.import_giving_overflow(uuid,uuid)', 'EXECUTE')
--    AND to_regclass('private.import_bindings') IS NOT NULL
--    AND to_regclass('private.import_outcomes') IS NOT NULL
--    AND to_regprocedure('public.issue_import_upload(text,uuid)') IS NOT NULL
--    AND to_regprocedure('public.start_import_dry_run(uuid)') IS NOT NULL
--    AND to_regprocedure('public.read_import_batch(uuid,bigint)') IS NOT NULL
--    AND to_regprocedure('public.commit_import(uuid,text,jsonb,text)') IS NOT NULL
--    AND to_regprocedure('public.reverse_import(uuid,text,text)') IS NOT NULL
--    AND to_regprocedure('public.resume_import(uuid,text,text)') IS NOT NULL
--    AND to_regprocedure('public.claim_import_chunk(text)') IS NOT NULL
--    AND to_regprocedure('public.stage_import_chunk(uuid,bigint,bigint,bigint,jsonb,boolean)') IS NOT NULL
--    AND to_regprocedure('public.apply_import_chunk(uuid,bigint)') IS NOT NULL
--    AND to_regprocedure('public.reverse_import_chunk(uuid,bigint)') IS NOT NULL
--    AND EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'core-imports' AND public IS FALSE)
--    AND EXISTS (
--          SELECT 1 FROM information_schema.columns
--           WHERE table_schema = 'public'
--             AND table_name = 'parties'
--             AND column_name = 'import_archived_at'
--        );
-- Check ends
-- Expected: true.
--
-- Grants: docs/security/function-execute-grants/al-2686-wp13-contract.md.
-- Capacity helper: docs/security/function-execute-grants/al-2686-wp13-giving-capacity.md.
-- Guard reach: tests/unit/acceptance/issue-2250/guard-reach/al-2686-wp13-contract.json.
-- Capacity grant: tests/unit/acceptance/issue-2250/guard-reach/al-2686-wp13-giving-capacity.json.
--
-- Down: roll back application code and later WP13 lanes (lanes 1-4) first so
-- nothing calls the import RPCs or reads parties.import_archived_at, and
-- remove every stored import file through the Storage API. Then two steps,
-- in this order. Step 1, as the migrating postgres role; it refuses with
-- 55000 while the core-imports bucket holds any object, and ends with the
-- empty bucket still in place:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DO $$ BEGIN
--   IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'core-imports') THEN
--     RAISE EXCEPTION 'Down of 20270240010000 refused: stored import files exist' USING ERRCODE = '55000';
--   END IF;
-- END $$;
-- DROP FUNCTION IF EXISTS public.reverse_import_chunk(uuid, bigint);
-- DROP FUNCTION IF EXISTS public.apply_import_chunk(uuid, bigint);
-- DROP FUNCTION IF EXISTS public.stage_import_chunk(uuid, bigint, bigint, bigint, jsonb, boolean);
-- DROP FUNCTION IF EXISTS public.claim_import_chunk(text);
-- DROP FUNCTION IF EXISTS public.resume_import(uuid, text, text);
-- DROP FUNCTION IF EXISTS public.reverse_import(uuid, text, text);
-- DROP FUNCTION IF EXISTS public.commit_import(uuid, text, jsonb, text);
-- DROP FUNCTION IF EXISTS public.read_import_batch(uuid, bigint);
-- DROP FUNCTION IF EXISTS public.start_import_dry_run(uuid);
-- DROP FUNCTION IF EXISTS public.issue_import_upload(text, uuid);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION IF EXISTS tenant_guard.reverse_import_chunk(uuid, uuid, bigint);
-- DROP FUNCTION IF EXISTS tenant_guard.apply_import_chunk(uuid, uuid, bigint);
-- DROP FUNCTION IF EXISTS tenant_guard.stage_import_chunk(uuid, uuid, bigint, bigint, bigint, jsonb, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.claim_import_chunk(uuid, text, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.resume_import(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.reverse_import(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.commit_import(uuid, uuid, text, jsonb, text);
-- DROP FUNCTION IF EXISTS tenant_guard.read_import_batch(uuid, uuid, bigint);
-- DROP FUNCTION IF EXISTS tenant_guard.start_import_dry_run(uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.issue_import_upload(uuid, text, uuid);
-- RESET ROLE;
-- DROP FUNCTION IF EXISTS tenant_guard.post_import_gift(uuid, uuid, bigint);
-- DROP FUNCTION IF EXISTS tenant_guard.archive_import_person(uuid, uuid, bigint);
-- DROP FUNCTION IF EXISTS tenant_guard.apply_import_person_or_fund(uuid, uuid, bigint);
-- DROP FUNCTION IF EXISTS tenant_guard.validate_import_row(uuid, uuid, bigint, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.prove_import_authority(uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.import_batch_status(uuid, uuid, bigint);
-- DROP FUNCTION IF EXISTS tenant_guard.accumulate_import_summary(jsonb, text, text, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.empty_import_summary();
-- DROP FUNCTION IF EXISTS tenant_guard.import_enabled();
-- DROP FUNCTION IF EXISTS private.import_giving_overflow(uuid, uuid);
-- DROP TABLE IF EXISTS private.import_outcomes;
-- DROP TABLE IF EXISTS private.import_bindings;
-- DROP TABLE IF EXISTS private.import_gift_deltas;
-- DROP TABLE IF EXISTS private.import_rows;
-- DROP VIEW IF EXISTS tenant_guard.import_batch_anchors;
-- DROP TABLE IF EXISTS private.import_batches;
-- DROP FUNCTION IF EXISTS private.enforce_import_outcomes_immutable();
-- DROP FUNCTION IF EXISTS private.enforce_import_bindings_integrity();
-- DROP FUNCTION IF EXISTS private.enforce_import_rows_lifecycle();
-- REVOKE UPDATE (import_archived_at) ON TABLE public.parties FROM tenant_guard;
-- ALTER TABLE public.parties DROP COLUMN IF EXISTS import_archived_at;
-- DELETE FROM public.field_policies
--  WHERE tenant_id IS NULL
--    AND record_type = 'parties'
--    AND field_key = 'import_archived_at';
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends
-- Step 2, the Storage API. Storage refuses a direct DELETE on storage.buckets
-- (its statement trigger protect_buckets_delete raises 42501), so the empty
-- bucket is deleted through the Storage API: in the dashboard (Storage,
-- core-imports, Delete bucket), or with the service key,
-- DELETE /storage/v1/bucket/core-imports. Storage refuses to delete a bucket
-- that holds an object, and step 1 refused while one existed.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.parties
  ADD COLUMN import_archived_at TIMESTAMPTZ;

GRANT UPDATE (import_archived_at) ON TABLE public.parties TO tenant_guard;

CREATE TABLE private.import_batches (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  source TEXT NOT NULL,
  request_id UUID NOT NULL,
  object_key TEXT NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  actor_id UUID NOT NULL,
  assignment_id UUID NOT NULL,
  state TEXT NOT NULL,
  phase TEXT,
  attempt BIGINT NOT NULL DEFAULT 0,
  lease_until TIMESTAMPTZ,
  failures INTEGER NOT NULL DEFAULT 0,
  next_at TIMESTAMPTZ,
  byte_offset BIGINT NOT NULL DEFAULT 0,
  cursor BIGINT NOT NULL DEFAULT 0,
  digest TEXT,
  expected JSONB,
  actual JSONB,
  rejected BIGINT NOT NULL DEFAULT 0,
  problem TEXT,
  committed_at TIMESTAMPTZ,
  reverse_until TIMESTAMPTZ,
  reverse_started_at TIMESTAMPTZ,
  reversed_at TIMESTAMPTZ,
  held BOOLEAN NOT NULL DEFAULT FALSE,
  purge_at TIMESTAMPTZ,
  purged_at TIMESTAMPTZ,
  CONSTRAINT import_batches_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT import_batches_tenant_request_id_key UNIQUE (tenant_id, request_id),
  CONSTRAINT import_batches_object_key_key UNIQUE (object_key),
  CONSTRAINT import_batches_source_check CHECK (source ~ '^[A-Za-z0-9_-]{1,100}$'),
  CONSTRAINT import_batches_object_key_check CHECK (
    object_key = tenant_id::text || '/' || id::text || '/input.ndjson'
  ),
  CONSTRAINT import_batches_state_check CHECK (
    state IN (
      'uploading',
      'validating',
      'ready',
      'rejected',
      'committing',
      'committed',
      'reversing',
      'reversed',
      'stopped',
      'paused'
    )
  ),
  CONSTRAINT import_batches_phase_check CHECK (
    phase IS NULL OR phase IN ('validate', 'apply', 'reverse', 'purge')
  ),
  CONSTRAINT import_batches_state_phase_check CHECK (
    (state = 'uploading' AND phase IS NULL)
    OR (state = 'validating' AND phase = 'validate')
    OR (state = 'ready' AND phase IS NULL)
    OR (state = 'rejected' AND phase IS NULL)
    OR (state = 'committing' AND phase = 'apply')
    OR (state = 'committed' AND phase IS NULL)
    OR (state = 'reversing' AND phase = 'reverse')
    OR (state = 'reversed' AND phase IS NULL)
    OR (state = 'stopped' AND phase IS NULL)
    OR (state = 'paused' AND phase IN ('validate', 'apply', 'reverse'))
  ),
  CONSTRAINT import_batches_nonnegative_check CHECK (
    attempt >= 0
    AND failures >= 0
    AND byte_offset >= 0
    AND cursor >= 0
    AND rejected >= 0
  ),
  CONSTRAINT import_batches_digest_check CHECK (
    digest IS NULL OR digest ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT import_batches_problem_check CHECK (
    problem IS NULL OR problem ~ '^[a-z0-9_]{1,64}$'
  )
);

CREATE INDEX import_batches_phase_next_at_id_idx
  ON private.import_batches (phase, next_at, id);

CREATE UNIQUE INDEX import_batches_tenant_commit_reverse_uidx
  ON private.import_batches (tenant_id)
  WHERE state IN ('committing', 'reversing')
     OR (state = 'paused' AND phase IN ('apply', 'reverse'));

ALTER TABLE private.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_batches FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.import_batches
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.import_batches
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE VIEW tenant_guard.import_batch_anchors AS
  SELECT b.id, b.tenant_id, b.phase, b.state, b.lease_until, b.next_at
    FROM private.import_batches AS b;
ALTER VIEW tenant_guard.import_batch_anchors OWNER TO postgres;
REVOKE ALL ON tenant_guard.import_batch_anchors
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.import_batch_anchors TO service_role;

GRANT SELECT, INSERT, UPDATE
  ON TABLE private.import_batches TO tenant_guard;

CREATE TABLE private.import_rows (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL,
  row_no BIGINT NOT NULL,
  kind TEXT,
  external_id TEXT,
  payload JSONB,
  row_hash TEXT NOT NULL,
  code TEXT,
  PRIMARY KEY (tenant_id, batch_id, row_no),
  CONSTRAINT import_rows_batch_same_tenant_fk
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES private.import_batches (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_rows_row_no_check CHECK (row_no >= 1),
  CONSTRAINT import_rows_row_hash_check CHECK (row_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT import_rows_accept_or_reject_check CHECK (
    (
      code IS NULL
      AND kind IN ('worker', 'fund', 'donor', 'gift')
      AND external_id IS NOT NULL
      AND external_id ~ '^[A-Za-z0-9_-]{1,100}$'
      AND payload IS NOT NULL
      AND pg_catalog.jsonb_typeof(payload) = 'object'
    )
    OR (
      code IS NOT NULL
      AND code ~ '^[a-z0-9_]{1,64}$'
      AND kind IS NULL
      AND external_id IS NULL
      AND payload IS NULL
    )
  )
);

CREATE UNIQUE INDEX import_rows_accepted_external_id_uidx
  ON private.import_rows (tenant_id, batch_id, external_id)
  WHERE code IS NULL;

CREATE INDEX import_rows_rejected_row_no_idx
  ON private.import_rows (tenant_id, batch_id, row_no)
  WHERE code IS NOT NULL;

ALTER TABLE private.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_rows FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.import_rows
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.import_rows
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

GRANT SELECT, INSERT, DELETE
  ON TABLE private.import_rows TO tenant_guard;

CREATE FUNCTION private.enforce_import_rows_lifecycle()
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
       OR v_batch.state NOT IN ('uploading', 'ready', 'rejected', 'committed', 'reversed')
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

ALTER FUNCTION private.enforce_import_rows_lifecycle() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.enforce_import_rows_lifecycle()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER enforce_import_rows_lifecycle_row
  BEFORE INSERT OR UPDATE OR DELETE ON private.import_rows
  FOR EACH ROW
  EXECUTE FUNCTION private.enforce_import_rows_lifecycle();

CREATE TRIGGER enforce_import_rows_lifecycle_truncate
  BEFORE TRUNCATE ON private.import_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.enforce_import_rows_lifecycle();

-- The donor can be a reserved ID from this file. Anchor each subtotal to
-- its first staged row so it expires with the file, even after a rejection.
CREATE TABLE private.import_gift_deltas (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL,
  first_row_no BIGINT NOT NULL,
  donor_id UUID NOT NULL,
  currency TEXT NOT NULL,
  month_start DATE NOT NULL,
  amount NUMERIC NOT NULL CHECK (amount > 0),
  gift_count BIGINT NOT NULL CHECK (gift_count > 0),
  PRIMARY KEY (tenant_id, batch_id, donor_id, currency, month_start),
  UNIQUE (tenant_id, batch_id, first_row_no),
  FOREIGN KEY (tenant_id, batch_id, first_row_no)
    REFERENCES private.import_rows (tenant_id, batch_id, row_no) ON DELETE CASCADE
);
ALTER TABLE private.import_gift_deltas ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_gift_deltas FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.import_gift_deltas
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.import_gift_deltas
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND EXISTS (
      SELECT 1 FROM private.import_batches AS b
       WHERE b.tenant_id = import_gift_deltas.tenant_id AND b.id = import_gift_deltas.batch_id
         AND b.state = 'validating' AND b.phase = 'validate'
    )
  );
GRANT SELECT, INSERT, UPDATE (amount, gift_count) ON TABLE private.import_gift_deltas TO tenant_guard;

CREATE TABLE private.import_bindings (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  row_hash TEXT NOT NULL,
  batch_id UUID NOT NULL,
  row_no BIGINT NOT NULL,
  target_id UUID NOT NULL,
  party_id UUID,
  touched_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, source, external_id),
  CONSTRAINT import_bindings_batch_row_key UNIQUE (tenant_id, batch_id, row_no),
  CONSTRAINT import_bindings_tenant_kind_target_key UNIQUE (tenant_id, kind, target_id),
  CONSTRAINT import_bindings_batch_same_tenant_fk
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES private.import_batches (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_bindings_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id)
    REFERENCES public.parties (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_bindings_source_check CHECK (source ~ '^[A-Za-z0-9_-]{1,100}$'),
  CONSTRAINT import_bindings_external_id_check CHECK (external_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  CONSTRAINT import_bindings_kind_check CHECK (kind IN ('worker', 'fund', 'donor', 'gift')),
  CONSTRAINT import_bindings_row_hash_check CHECK (row_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT import_bindings_row_no_check CHECK (row_no >= 1),
  CONSTRAINT import_bindings_kind_party_check CHECK (
    (kind IN ('worker', 'donor') AND party_id IS NOT NULL)
    OR (kind IN ('fund', 'gift') AND party_id IS NULL)
  )
);

CREATE INDEX import_bindings_tenant_party_id_idx
  ON private.import_bindings (tenant_id, party_id);

ALTER TABLE private.import_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_bindings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.import_bindings
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.import_bindings
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

GRANT SELECT, INSERT
  ON TABLE private.import_bindings TO tenant_guard;
GRANT UPDATE (touched_at, archived_at)
  ON TABLE private.import_bindings TO tenant_guard;

CREATE FUNCTION private.enforce_import_bindings_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ok BOOLEAN := FALSE;
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'import_bindings_permanent'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.source IS DISTINCT FROM OLD.source
       OR NEW.external_id IS DISTINCT FROM OLD.external_id
       OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.row_hash IS DISTINCT FROM OLD.row_hash
       OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
       OR NEW.row_no IS DISTINCT FROM OLD.row_no
       OR NEW.target_id IS DISTINCT FROM OLD.target_id
       OR NEW.party_id IS DISTINCT FROM OLD.party_id
       OR (OLD.touched_at IS NOT NULL AND NEW.touched_at IS DISTINCT FROM OLD.touched_at)
       OR (OLD.archived_at IS NOT NULL AND NEW.archived_at IS DISTINCT FROM OLD.archived_at) THEN
      RAISE EXCEPTION 'import_bindings_immutable'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'worker' THEN
      SELECT EXISTS (
        SELECT 1
          FROM public.missionaries AS m
         WHERE m.tenant_id = NEW.tenant_id
           AND m.id = NEW.target_id
           AND m.party_id = NEW.party_id
      ) INTO v_ok;
    ELSIF NEW.kind = 'fund' THEN
      SELECT EXISTS (
        SELECT 1
          FROM public.funds AS f
         WHERE f.tenant_id = NEW.tenant_id
           AND f.id = NEW.target_id
      ) INTO v_ok;
    ELSIF NEW.kind = 'donor' THEN
      SELECT EXISTS (
        SELECT 1
          FROM public.donors AS d
         WHERE d.tenant_id = NEW.tenant_id
           AND d.id = NEW.target_id
           AND d.party_id = NEW.party_id
      ) INTO v_ok;
    ELSIF NEW.kind = 'gift' THEN
      SELECT EXISTS (
        SELECT 1
          FROM public.posted_gifts AS g
         WHERE g.tenant_id = NEW.tenant_id
           AND g.id = NEW.target_id
      ) INTO v_ok;
    END IF;

    IF v_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'import_bindings_target_not_found'
        USING ERRCODE = '23503';
    END IF;

    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.enforce_import_bindings_integrity() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.enforce_import_bindings_integrity()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER enforce_import_bindings_integrity_row
  BEFORE INSERT OR UPDATE OR DELETE ON private.import_bindings
  FOR EACH ROW
  EXECUTE FUNCTION private.enforce_import_bindings_integrity();

CREATE TRIGGER enforce_import_bindings_integrity_truncate
  BEFORE TRUNCATE ON private.import_bindings
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.enforce_import_bindings_integrity();

CREATE TABLE private.import_outcomes (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL,
  row_no BIGINT NOT NULL,
  phase TEXT NOT NULL,
  result TEXT NOT NULL,
  target_id UUID,
  actor_id UUID NOT NULL,
  assignment_id UUID NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, batch_id, phase, row_no),
  CONSTRAINT import_outcomes_batch_same_tenant_fk
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES private.import_batches (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_outcomes_row_no_check CHECK (row_no >= 1),
  CONSTRAINT import_outcomes_phase_result_check CHECK (
    (phase = 'apply' AND result IN ('created', 'unchanged'))
    OR (phase = 'reverse' AND result IN ('archived', 'skipped'))
  )
);

ALTER TABLE private.import_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_outcomes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.import_outcomes
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON private.import_outcomes
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

GRANT SELECT, INSERT
  ON TABLE private.import_outcomes TO tenant_guard;

CREATE FUNCTION private.enforce_import_outcomes_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'import_outcomes_immutable'
    USING ERRCODE = '23514';
END;
$$;

ALTER FUNCTION private.enforce_import_outcomes_immutable() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.enforce_import_outcomes_immutable()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER enforce_import_outcomes_immutable_row
  BEFORE UPDATE OR DELETE ON private.import_outcomes
  FOR EACH ROW
  EXECUTE FUNCTION private.enforce_import_outcomes_immutable();

CREATE TRIGGER enforce_import_outcomes_immutable_truncate
  BEFORE TRUNCATE ON private.import_outcomes
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.enforce_import_outcomes_immutable();

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'core-imports',
  'core-imports',
  FALSE,
  104857600,
  ARRAY[
    'application/x-ndjson',
    'application/ndjson',
    'application/json',
    'text/plain',
    'application/octet-stream'
  ]
)
ON CONFLICT (id) DO UPDATE
SET
  name = EXCLUDED.name,
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types,
  updated_at = pg_catalog.now();

DO $$
DECLARE
  v_problem TEXT;
BEGIN
  SELECT pg_catalog.string_agg(policyname, ', ')
    INTO v_problem
    FROM pg_catalog.pg_policies
   WHERE schemaname = 'storage'
     AND tablename = 'objects'
     AND (
       COALESCE(qual, '') ILIKE '%core-imports%'
       OR COALESCE(with_check, '') ILIKE '%core-imports%'
       OR (
         permissive = 'PERMISSIVE'
         AND roles && ARRAY['public', 'anon', 'authenticated']::NAME[]
         AND (
           (
             cmd IN ('SELECT', 'UPDATE', 'DELETE', 'ALL')
             AND (
               qual IS NULL
               OR qual !~* '^\(*\s*bucket_id\s*=\s*''[^'']+''(::text)?(\s|\)|$)'
               OR qual ~* '\yOR\y'
             )
           )
           OR (
             cmd IN ('INSERT', 'UPDATE', 'ALL')
             AND (
               COALESCE(with_check, qual) IS NULL
               OR COALESCE(with_check, qual) !~* '^\(*\s*bucket_id\s*=\s*''[^'']+''(::text)?(\s|\)|$)'
               OR COALESCE(with_check, qual) ~* '\yOR\y'
             )
           )
         )
       )
     );

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'AL-2686: core-imports bucket must have zero effective storage.objects policies, found: %', v_problem;
  END IF;
END;
$$;

CREATE FUNCTION tenant_guard.import_enabled()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT FALSE;
$$;

ALTER FUNCTION tenant_guard.import_enabled() OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_enabled()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.import_enabled() TO tenant_guard;

CREATE FUNCTION tenant_guard.empty_import_summary()
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'counts', pg_catalog.jsonb_build_object(
      'worker', 0,
      'fund', 0,
      'donor', 0,
      'gift', 0
    ),
    'totals', '{}'::jsonb,
    'created', 0,
    'unchanged', 0
  );
$$;

ALTER FUNCTION tenant_guard.empty_import_summary() OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.empty_import_summary()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.empty_import_summary() TO tenant_guard;

CREATE FUNCTION tenant_guard.accumulate_import_summary(
  p_summary JSONB,
  p_kind TEXT,
  p_result TEXT,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_summary JSONB;
  v_counts JSONB;
  v_totals JSONB;
  v_created BIGINT;
  v_unchanged BIGINT;
  v_key TEXT;
  v_prev NUMERIC;
  v_amt NUMERIC;
BEGIN
  v_summary := COALESCE(p_summary, tenant_guard.empty_import_summary());
  IF p_kind NOT IN ('worker', 'fund', 'donor', 'gift') THEN
    RAISE EXCEPTION 'Invalid import row kind' USING ERRCODE = '22023';
  END IF;

  IF p_result NOT IN ('created', 'unchanged') THEN
    RAISE EXCEPTION 'Invalid import apply result' USING ERRCODE = '22023';
  END IF;

  v_counts := v_summary->'counts';
  v_totals := COALESCE(v_summary->'totals', '{}'::jsonb);
  v_created := COALESCE((v_summary->>'created')::bigint, 0);
  v_unchanged := COALESCE((v_summary->>'unchanged')::bigint, 0);

  v_counts := pg_catalog.jsonb_set(
    v_counts,
    ARRAY[p_kind],
    pg_catalog.to_jsonb(COALESCE((v_counts->>p_kind)::bigint, 0) + 1),
    TRUE
  );

  IF p_result = 'created' THEN
    v_created := v_created + 1;
  ELSE
    v_unchanged := v_unchanged + 1;
  END IF;

  IF p_kind = 'gift' THEN
    v_key := (p_payload->>'legal_entity_id') || '/' || (p_payload->>'currency');
    v_prev := COALESCE((v_totals->>v_key)::numeric, 0);
    v_amt := (p_payload->>'amount')::numeric;
    v_totals := pg_catalog.jsonb_set(
      v_totals,
      ARRAY[v_key],
      pg_catalog.to_jsonb((v_prev + v_amt)::text),
      TRUE
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'counts', v_counts,
    'totals', v_totals,
    'created', v_created,
    'unchanged', v_unchanged
  );
END;
$$;

ALTER FUNCTION tenant_guard.accumulate_import_summary(JSONB, TEXT, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.accumulate_import_summary(JSONB, TEXT, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.accumulate_import_summary(JSONB, TEXT, TEXT, JSONB) TO tenant_guard;

-- The giving tables and their ledger reducers stay postgres-only. Match
-- upkeep: add to a ready row, otherwise use the effective posted history.
-- The donor index and the month balance check both add fee cover. Named
-- giving is a subset, and imported gifts add no fee cover.
CREATE FUNCTION private.import_giving_overflow(p_tenant_id UUID, p_batch_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c_max CONSTANT NUMERIC := 9223372036854775807;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id IS DISTINCT FROM
     NULLIF(pg_catalog.current_setting('app.current_tenant_id', TRUE), '')::uuid THEN
    RAISE EXCEPTION 'Import organization not entered' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.import_batches AS b
     WHERE b.tenant_id = p_tenant_id AND b.id = p_batch_id
       AND (b.state, b.phase) IN (('validating', 'validate'), ('committing', 'apply'))
  ) THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN EXISTS (
    WITH additions AS MATERIALIZED (
      SELECT d.donor_id, d.currency, d.month_start, private.giving_month_shard(d.donor_id) AS shard,
             pg_catalog.sum(d.amount) AS cents, pg_catalog.sum(d.gift_count) AS gifts
        FROM private.import_gift_deltas AS d
       WHERE d.tenant_id = p_tenant_id AND d.batch_id = p_batch_id
       GROUP BY GROUPING SETS (
         (d.donor_id, d.currency),
         (d.currency, d.month_start, private.giving_month_shard(d.donor_id))
       )
    )
    SELECT 1
      FROM additions AS a
      LEFT JOIN private.donor_giving AS g
        ON g.tenant_id = p_tenant_id AND g.donor_id = a.donor_id AND g.currency = a.currency
     WHERE a.donor_id IS NOT NULL
       AND CASE
         WHEN a.cents > c_max THEN TRUE
         WHEN g.ready THEN a.cents + g.designated_cents + g.fee_cover_cents > c_max
                           OR a.gifts + g.gift_count > c_max
         ELSE EXISTS (
           SELECT 1 FROM private.compute_donor_giving_snapshot(p_tenant_id, ARRAY[a.donor_id]) AS s
            WHERE s.currency = a.currency
              AND (a.cents + s.designated_cents + s.fee_cover_cents > c_max
                   OR a.gifts + s.gift_count > c_max)
         )
       END
    UNION ALL
    SELECT 1
      FROM additions AS a
      LEFT JOIN private.giving_month AS g
        ON g.tenant_id = p_tenant_id AND g.currency = a.currency
       AND g.month_start = a.month_start AND g.shard = a.shard
     WHERE a.month_start IS NOT NULL
       AND CASE
         WHEN a.cents > c_max THEN TRUE
         WHEN g.ready THEN a.cents + g.designated_cents + g.fee_cover_cents > c_max
                           OR a.gifts + g.gift_count > c_max
         ELSE EXISTS (
           SELECT 1 FROM private.compute_giving_month_bucket(
             p_tenant_id, a.currency, a.month_start, a.shard
           ) AS s
            WHERE a.cents + s.designated_cents + s.fee_cover_cents > c_max
               OR a.gifts + s.gift_count > c_max
         )
       END
  );
EXCEPTION WHEN numeric_value_out_of_range THEN
  -- A rebuild can itself exceed the bigint result type before adding this file.
  RETURN TRUE;
END;
$$;
ALTER FUNCTION private.import_giving_overflow(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.import_giving_overflow(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.import_giving_overflow(UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.import_batch_status(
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
    'reverse_until', v_batch.reverse_until
  );
END;
$$;

ALTER FUNCTION tenant_guard.import_batch_status(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_batch_status(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.import_batch_status(UUID, UUID, BIGINT) TO tenant_guard;

CREATE FUNCTION tenant_guard.prove_import_authority(
  p_tenant_id UUID,
  p_actor_id UUID,
  p_assignment_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  IF p_tenant_id IS NULL OR p_actor_id IS NULL OR p_assignment_id IS NULL THEN
    RETURN FALSE;
  END IF;

  v_ctx := ROW(p_actor_id, p_tenant_id, p_assignment_id, 'staff', NULL, TRUE)::tenant_guard.command_context;

  BEGIN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN FALSE;
  END;

  IF NOT EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = p_assignment_id
       AND m.user_id = p_actor_id
       AND m.role = 'staff'
       AND m.is_tenant_admin IS TRUE
       AND m.is_active IS TRUE
       AND m.revoked_at IS NULL
  ) THEN
    RETURN FALSE;
  END IF;

  RETURN TRUE;
END;
$$;

ALTER FUNCTION tenant_guard.prove_import_authority(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.prove_import_authority(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.prove_import_authority(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.validate_import_row(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT,
  p_input JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'validate_import_row_not_implemented'
    USING ERRCODE = '0A000';
END;
$$;

ALTER FUNCTION tenant_guard.validate_import_row(UUID, UUID, BIGINT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.validate_import_row(UUID, UUID, BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.validate_import_row(UUID, UUID, BIGINT, JSONB) TO tenant_guard;

CREATE FUNCTION tenant_guard.apply_import_person_or_fund(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'apply_import_person_or_fund_not_implemented'
    USING ERRCODE = '0A000';
END;
$$;

ALTER FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.apply_import_person_or_fund(UUID, UUID, BIGINT) TO tenant_guard;

CREATE FUNCTION tenant_guard.archive_import_person(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'archive_import_person_not_implemented'
    USING ERRCODE = '0A000';
END;
$$;

ALTER FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.archive_import_person(UUID, UUID, BIGINT) TO tenant_guard;

CREATE FUNCTION tenant_guard.post_import_gift(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'post_import_gift_not_implemented'
    USING ERRCODE = '0A000';
END;
$$;

ALTER FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.post_import_gift(UUID, UUID, BIGINT) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.issue_import_upload(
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

REVOKE ALL ON FUNCTION tenant_guard.issue_import_upload(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_import_upload(UUID, TEXT, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.start_import_dry_run(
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
  v_ctx tenant_guard.command_context;
  v_batch private.import_batches%ROWTYPE;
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

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.state = 'validating' AND v_batch.phase = 'validate' THEN
    RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
  END IF;

  IF v_batch.state <> 'uploading' THEN
    RAISE EXCEPTION 'Import batch cannot start dry run from current state'
      USING ERRCODE = '55000';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE private.import_batches AS b
     SET actor_id = v_ctx.actor_id,
         assignment_id = v_ctx.assignment_id,
         state = 'validating',
         phase = 'validate',
         attempt = b.attempt + 1,
         lease_until = NULL,
         failures = 0,
         next_at = v_now,
         byte_offset = 0,
         cursor = 0,
         digest = NULL,
         expected = tenant_guard.empty_import_summary(),
         actual = NULL,
         rejected = 0,
         problem = NULL,
         purge_at = v_now + INTERVAL '14 days'
   WHERE b.tenant_id = v_ctx.tenant_id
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
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'import.dry_run_started',
    'import_batch',
    p_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from_state', 'uploading',
      'to_state', 'validating',
      'phase', 'validate'
    )
  );

  RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_import_dry_run(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.start_import_dry_run(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.read_import_batch(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_after BIGINT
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF tenant_guard.request_assignment_id() IS NULL
     OR v_ctx.role IS DISTINCT FROM 'staff'
     OR v_ctx.is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: active tenant administrator staff assignment is required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF p_after IS NOT NULL AND p_after < 0 THEN
    RAISE EXCEPTION 'Invalid reject cursor' USING ERRCODE = '22023';
  END IF;

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, COALESCE(p_after, 0));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_batch(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_batch(UUID, UUID, BIGINT) TO authenticated;

CREATE FUNCTION tenant_guard.commit_import(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_digest TEXT,
  p_expected JSONB,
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
  v_batch private.import_batches%ROWTYPE;
  v_reason TEXT;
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

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$'
     OR p_expected IS NULL OR pg_catalog.jsonb_typeof(p_expected) <> 'object' THEN
    RAISE EXCEPTION 'Valid sealed digest and expected summary are required'
      USING ERRCODE = '22023';
  END IF;

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.state = 'committing' AND v_batch.phase = 'apply' THEN
    IF v_batch.digest = p_digest AND v_batch.expected = p_expected THEN
      RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
    END IF;

    RAISE EXCEPTION 'Sealed import digest or summary does not match'
      USING ERRCODE = '40001';
  END IF;

  IF v_batch.state <> 'ready' THEN
    RAISE EXCEPTION 'Import batch is not ready to commit'
      USING ERRCODE = '55000';
  END IF;

  IF v_batch.rejected <> 0 THEN
    RAISE EXCEPTION 'Import batch has rejected rows'
      USING ERRCODE = '23514';
  END IF;

  IF v_batch.digest IS DISTINCT FROM p_digest
     OR v_batch.expected IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'Sealed import digest or summary does not match'
      USING ERRCODE = '40001';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE private.import_batches AS b
     SET actor_id = v_ctx.actor_id,
         assignment_id = v_ctx.assignment_id,
         state = 'committing',
         phase = 'apply',
         attempt = b.attempt + 1,
         lease_until = NULL,
         failures = 0,
         next_at = v_now,
         cursor = 0,
         actual = tenant_guard.empty_import_summary(),
         problem = NULL
   WHERE b.tenant_id = v_ctx.tenant_id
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
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'import.commit_confirmed',
    'import_batch',
    p_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'reason', v_reason,
      'from_state', 'ready',
      'to_state', 'committing',
      'digest', v_batch.digest,
      'expected', v_batch.expected
    )
  );

  RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.commit_import(UUID, UUID, TEXT, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.commit_import(UUID, UUID, TEXT, JSONB, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.reverse_import(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_action TEXT,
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
  v_batch private.import_batches%ROWTYPE;
  v_reason TEXT;
  v_now TIMESTAMPTZ;
  v_stop BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF tenant_guard.request_assignment_id() IS NULL
     OR v_ctx.role IS DISTINCT FROM 'staff'
     OR v_ctx.is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: active tenant administrator staff assignment is required'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_action IS NULL OR p_action NOT IN ('stop', 'reverse') THEN
    RAISE EXCEPTION 'Invalid import action' USING ERRCODE = '22023';
  END IF;

  v_stop := p_action = 'stop';
  IF v_batch.state = 'reversing' AND v_batch.phase = 'reverse'
     AND v_stop = (v_batch.committed_at IS NULL) THEN
    RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_stop THEN
    IF v_batch.state <> 'paused' OR v_batch.phase IS DISTINCT FROM 'apply' THEN
      RAISE EXCEPTION 'Import batch is not paused in apply'
        USING ERRCODE = '55000';
    END IF;
  ELSE
    IF v_batch.state <> 'committed' OR v_batch.reverse_started_at IS NOT NULL THEN
      RAISE EXCEPTION 'Import batch cannot be reversed from current state'
        USING ERRCODE = '55000';
    END IF;

    IF v_batch.reverse_until IS NULL OR v_now > v_batch.reverse_until THEN
      RAISE EXCEPTION 'Import reversal window has expired'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  UPDATE private.import_batches AS b
     SET actor_id = v_ctx.actor_id,
         assignment_id = v_ctx.assignment_id,
         state = 'reversing',
         phase = 'reverse',
         attempt = b.attempt + 1,
         lease_until = NULL,
         failures = 0,
         next_at = v_now,
         cursor = 0,
         reverse_started_at = v_now,
         problem = NULL
   WHERE b.tenant_id = v_ctx.tenant_id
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
    v_ctx.tenant_id,
    v_ctx.actor_id,
    CASE WHEN v_stop THEN 'import.stop_confirmed' ELSE 'import.reversal_confirmed' END,
    'import_batch',
    p_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'reason', v_reason,
      'from_state', v_batch.state,
      'previous_problem', v_batch.problem,
      'to_state', 'reversing',
      'reverse_started_at', v_now,
      'reverse_until', v_batch.reverse_until
    )
  );

  RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.reverse_import(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.reverse_import(UUID, UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.resume_import(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_phase TEXT,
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
  v_batch private.import_batches%ROWTYPE;
  v_reason TEXT;
  v_target_state TEXT;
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

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  IF p_phase IS NULL OR p_phase NOT IN ('validate', 'apply', 'reverse') THEN
    RAISE EXCEPTION 'Invalid import phase' USING ERRCODE = '22023';
  END IF;

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  v_target_state := CASE p_phase
    WHEN 'validate' THEN 'validating'
    WHEN 'apply' THEN 'committing'
    WHEN 'reverse' THEN 'reversing'
  END;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.state = v_target_state
     AND v_batch.phase = p_phase
     AND v_batch.actor_id = v_ctx.actor_id
     AND v_batch.assignment_id = v_ctx.assignment_id THEN
    RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
  END IF;

  IF v_batch.state <> 'paused' OR v_batch.phase IS DISTINCT FROM p_phase THEN
    RAISE EXCEPTION 'Import batch is not paused in the requested phase'
      USING ERRCODE = '55000';
  END IF;

  IF p_phase = 'apply' AND NOT tenant_guard.import_enabled() THEN
    RAISE EXCEPTION 'imports_disabled' USING ERRCODE = '0A000';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE private.import_batches AS b
     SET actor_id = v_ctx.actor_id,
         assignment_id = v_ctx.assignment_id,
         state = v_target_state,
         attempt = b.attempt + 1,
         lease_until = NULL,
         failures = 0,
         next_at = v_now,
         problem = NULL
   WHERE b.tenant_id = v_ctx.tenant_id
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
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'import.resumed',
    'import_batch',
    p_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'previous_actor_id', v_batch.actor_id,
      'previous_assignment_id', v_batch.assignment_id,
      'previous_problem', v_batch.problem,
      'phase', p_phase,
      'reason', v_reason,
      'cursor', v_batch.cursor,
      'attempt', v_batch.attempt + 1
    )
  );

  RETURN tenant_guard.import_batch_status(v_ctx.tenant_id, p_batch_id, 0);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.resume_import(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.resume_import(UUID, UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.claim_import_chunk(
  p_tenant_id UUID,
  p_phase TEXT,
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
  v_active_state TEXT;
  v_now TIMESTAMPTZ;
  v_was_expired BOOLEAN;
  v_failures INTEGER;
  v_attempt BIGINT;
  v_lease_until TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_phase = 'purge' THEN
    RETURN NULL;
  END IF;

  IF p_phase IS NULL OR p_phase NOT IN ('validate', 'apply', 'reverse') THEN
    RAISE EXCEPTION 'Invalid import phase' USING ERRCODE = '22023';
  END IF;

  IF p_batch_id IS NULL THEN
    RETURN NULL;
  END IF;

  v_active_state := CASE p_phase
    WHEN 'validate' THEN 'validating'
    WHEN 'apply' THEN 'committing'
    WHEN 'reverse' THEN 'reversing'
  END;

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

  IF v_batch.phase IS DISTINCT FROM p_phase
     OR v_batch.state IS DISTINCT FROM v_active_state THEN
    RETURN NULL;
  END IF;

  IF v_batch.lease_until IS NOT NULL AND v_batch.lease_until > v_now THEN
    RETURN NULL;
  END IF;

  IF v_batch.lease_until IS NULL
     AND v_batch.next_at IS NOT NULL
     AND v_batch.next_at > v_now THEN
    RETURN NULL;
  END IF;

  v_was_expired := v_batch.lease_until IS NOT NULL AND v_batch.lease_until <= v_now;
  v_failures := CASE WHEN v_was_expired THEN v_batch.failures + 1 ELSE v_batch.failures END;

  IF v_was_expired AND v_failures >= 5 THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           failures = v_failures,
           problem = 'lease_losses_exceeded'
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', p_phase,
        'reason', 'lease_losses_exceeded',
        'failures', v_failures,
        'cursor', v_batch.cursor
      )
    );

    RETURN NULL;
  END IF;

  IF NOT tenant_guard.prove_import_authority(p_tenant_id, v_batch.actor_id, v_batch.assignment_id) THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           problem = 'authority_revoked'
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', p_phase,
        'reason', 'authority_revoked',
        'assignment_id', v_batch.assignment_id,
        'cursor', v_batch.cursor
      )
    );

    RETURN NULL;
  END IF;

  v_attempt := v_batch.attempt + 1;
  v_lease_until := pg_catalog.clock_timestamp() + INTERVAL '60 seconds';

  UPDATE private.import_batches AS b
     SET attempt = v_attempt,
         lease_until = v_lease_until,
         failures = v_failures,
         next_at = v_lease_until
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  RETURN pg_catalog.jsonb_build_object(
    'batch_id', v_batch.id,
    'phase', v_batch.phase,
    'attempt', v_attempt,
    'byte_offset', v_batch.byte_offset,
    'object_key', CASE WHEN p_phase IN ('validate', 'purge') THEN v_batch.object_key ELSE NULL END,
    'cursor', v_batch.cursor
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.claim_import_chunk(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_import_chunk(UUID, TEXT, UUID) TO service_role;

CREATE FUNCTION tenant_guard.stage_import_chunk(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_attempt BIGINT,
  p_offset BIGINT,
  p_next BIGINT,
  p_rows JSONB,
  p_eof BOOLEAN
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
  v_cursor BIGINT;
  v_rejected BIGINT;
  v_expected JSONB;
  v_acc BYTEA;
  v_item RECORD;
  v_row_no BIGINT;
  v_raw_hash TEXT;
  v_parse_code TEXT;
  v_row_input JSONB;
  v_validated JSONB;
  v_kind TEXT;
  v_external_id TEXT;
  v_payload JSONB;
  v_row_hash TEXT;
  v_code TEXT;
  v_body_hash BYTEA;
  v_is_repeat BOOLEAN;
  v_next_state TEXT;
  v_next_phase TEXT;
  v_next_at TIMESTAMPTZ;
  v_problem TEXT;
  v_digest TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL
     OR p_attempt IS NULL
     OR p_offset IS NULL OR p_offset < 0
     OR p_next IS NULL OR p_next < p_offset
     OR (NOT p_eof AND p_next = p_offset AND p_rows <> '[]'::jsonb)
     OR (p_next - p_offset) > 262144
     OR p_rows IS NULL
     OR pg_catalog.jsonb_typeof(p_rows) <> 'array'
     OR pg_catalog.jsonb_array_length(p_rows) > 25
     OR p_eof IS NULL THEN
    RAISE EXCEPTION 'Invalid stage_import_chunk arguments' USING ERRCODE = '22023';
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

  IF v_batch.state IS DISTINCT FROM 'validating'
     OR v_batch.phase IS DISTINCT FROM 'validate'
     OR v_batch.attempt IS DISTINCT FROM p_attempt
     OR v_batch.lease_until IS NULL
     OR v_batch.lease_until <= v_now THEN
    RAISE EXCEPTION 'Import chunk lease is stale or expired' USING ERRCODE = '40001';
  END IF;

  IF NOT tenant_guard.prove_import_authority(p_tenant_id, v_batch.actor_id, v_batch.assignment_id) THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           problem = 'authority_revoked'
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', 'validate',
        'reason', 'authority_revoked',
        'assignment_id', v_batch.assignment_id,
        'cursor', v_batch.cursor
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'cursor', v_batch.cursor,
      'problem', 'authority_revoked'
    );
  END IF;

  IF p_offset IS DISTINCT FROM v_batch.byte_offset THEN
    RAISE EXCEPTION 'Import byte offset mismatch' USING ERRCODE = '40001';
  END IF;

  -- An empty, nonterminal range at the current offset yields a late claim.
  IF NOT p_eof AND p_next = p_offset THEN
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           next_at = pg_catalog.clock_timestamp()
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id
       AND b.attempt = p_attempt
       AND b.lease_until > pg_catalog.clock_timestamp();

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Import chunk lease is stale or expired' USING ERRCODE = '40001';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'state', v_batch.state,
      'cursor', v_batch.cursor,
      'problem', v_batch.problem
    );
  END IF;

  v_cursor := v_batch.cursor;
  v_rejected := v_batch.rejected;
  v_expected := COALESCE(v_batch.expected, tenant_guard.empty_import_summary());
  v_acc := CASE
    WHEN v_batch.digest IS NULL THEN pg_catalog.decode(pg_catalog.repeat('00', 32), 'hex')
    ELSE pg_catalog.decode(v_batch.digest, 'hex')
  END;

  -- A missing upload has no input row, byte progress or row error.
  IF p_eof AND p_offset = 0 AND p_next = 0 AND v_cursor = 0
     AND p_rows = '[{"problem":"upload_missing"}]'::jsonb THEN
    v_problem := 'upload_missing';
    p_rows := '[]'::jsonb;
  END IF;

  FOR v_item IN
    SELECT elem.value AS val
      FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS elem(value, ord)
     ORDER BY elem.ord ASC
  LOOP
    IF pg_catalog.jsonb_typeof(v_item.val) <> 'object'
       OR NOT (v_item.val ? 'row_no')
       OR NOT (v_item.val ? 'raw_hash') THEN
      RAISE EXCEPTION 'Malformed parsed row entry' USING ERRCODE = '22023';
    END IF;

    v_row_no := (v_item.val->>'row_no')::bigint;
    v_raw_hash := v_item.val->>'raw_hash';
    v_parse_code := NULLIF(v_item.val->>'code', '');
    v_row_input := v_item.val->'row';

    IF v_row_no IS DISTINCT FROM (v_cursor + 1)
       OR v_raw_hash IS NULL
       OR v_raw_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'Non-contiguous row number or invalid hash' USING ERRCODE = '22023';
    END IF;

    IF v_parse_code IS NOT NULL THEN
      IF v_parse_code !~ '^[a-z0-9_]{1,64}$' THEN
        RAISE EXCEPTION 'Invalid reject code' USING ERRCODE = '22023';
      END IF;

      v_kind := NULL;
      v_external_id := NULL;
      v_payload := NULL;
      v_row_hash := v_raw_hash;
      v_code := v_parse_code;

      IF v_parse_code = 'row_too_large_remaining_rows_unchecked' THEN
        v_problem := v_parse_code;
      END IF;
    ELSE
      IF v_row_input IS NULL OR pg_catalog.jsonb_typeof(v_row_input) <> 'object' THEN
        RAISE EXCEPTION 'Missing parsed row object' USING ERRCODE = '22023';
      END IF;

      v_validated := tenant_guard.validate_import_row(p_tenant_id, p_batch_id, v_row_no, v_row_input);

      IF v_validated IS NULL OR pg_catalog.jsonb_typeof(v_validated) <> 'object' THEN
        RAISE EXCEPTION 'Invalid validator output' USING ERRCODE = '22023';
      END IF;

      v_code := NULLIF(v_validated->>'code', '');
      v_row_hash := COALESCE(NULLIF(v_validated->>'row_hash', ''), v_raw_hash);

      IF v_code IS NOT NULL THEN
        v_kind := NULL;
        v_external_id := NULL;
        v_payload := NULL;
      ELSE
        v_kind := v_validated->>'kind';
        v_external_id := v_validated->>'external_id';
        v_payload := v_validated->'payload';
      END IF;
    END IF;

    INSERT INTO private.import_rows (
      tenant_id,
      batch_id,
      row_no,
      kind,
      external_id,
      payload,
      row_hash,
      code
    )
    VALUES (
      p_tenant_id,
      p_batch_id,
      v_row_no,
      v_kind,
      v_external_id,
      v_payload,
      v_row_hash,
      v_code
    );

    IF v_code IS NOT NULL THEN
      v_rejected := v_rejected + 1;
      v_body_hash := pg_catalog.sha256(pg_catalog.convert_to('reject:' || v_code, 'UTF8'));
    ELSE
      v_body_hash := pg_catalog.sha256(pg_catalog.convert_to(v_payload::text, 'UTF8'));
      SELECT EXISTS (
        SELECT 1
          FROM private.import_bindings AS ib
         WHERE ib.tenant_id = p_tenant_id
           AND ib.source = v_batch.source
           AND ib.external_id = v_external_id
           AND ib.kind = v_kind
           AND ib.row_hash = v_row_hash
           AND ib.archived_at IS NULL
      ) INTO v_is_repeat;

      IF v_kind = 'gift' AND NOT v_is_repeat THEN
        INSERT INTO private.import_gift_deltas AS d (
          tenant_id, batch_id, first_row_no, donor_id, currency, month_start, amount, gift_count
        ) VALUES (
          p_tenant_id, p_batch_id, v_row_no, (v_payload->>'donor_ref')::uuid, v_payload->>'currency',
          pg_catalog.date_trunc('month', (v_payload->>'gift_date')::date::timestamp)::date,
          (v_payload->>'amount')::numeric, 1
        )
        ON CONFLICT (tenant_id, batch_id, donor_id, currency, month_start) DO UPDATE
          SET amount = d.amount + EXCLUDED.amount, gift_count = d.gift_count + 1;
      END IF;

      v_expected := tenant_guard.accumulate_import_summary(
        v_expected,
        v_kind,
        CASE WHEN v_is_repeat THEN 'unchanged' ELSE 'created' END,
        v_payload
      );
    END IF;

    v_acc := pg_catalog.sha256(v_acc || pg_catalog.decode(v_row_hash, 'hex') || v_body_hash);
    v_cursor := v_row_no;
  END LOOP;

  v_digest := pg_catalog.encode(v_acc, 'hex');

  IF p_eof THEN
    IF v_cursor = 0 THEN
      v_next_state := 'rejected';
      v_next_phase := NULL;
      v_next_at := NULL;
      v_problem := COALESCE(v_problem, 'empty_file');
    ELSIF v_rejected > 0 THEN
      v_next_state := 'rejected';
      v_next_phase := NULL;
      v_next_at := NULL;
    ELSIF private.import_giving_overflow(p_tenant_id, p_batch_id) THEN
      v_next_state := 'rejected';
      v_next_phase := NULL;
      v_next_at := NULL;
      v_problem := 'gift_total_overflow';
    ELSE
      v_next_state := 'ready';
      v_next_phase := NULL;
      v_next_at := NULL;
      v_problem := NULL;
    END IF;
  ELSE
    v_next_state := 'validating';
    v_next_phase := 'validate';
    v_next_at := v_now;
    v_problem := NULL;
  END IF;

  UPDATE private.import_batches AS b
     SET state = v_next_state,
         phase = v_next_phase,
         lease_until = NULL,
         failures = 0,
         next_at = v_next_at,
         byte_offset = p_next,
         cursor = v_cursor,
         digest = v_digest,
         expected = v_expected,
         rejected = v_rejected,
         problem = v_problem,
         purge_at = CASE WHEN p_eof THEN v_now + INTERVAL '14 days' ELSE b.purge_at END
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  IF p_eof THEN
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
      v_batch.actor_id,
      'import.dry_run_completed',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_batch.assignment_id,
        'state', v_next_state,
        'cursor', v_cursor,
        'digest', v_digest,
        'expected', v_expected,
        'rejected', v_rejected,
        'problem', v_problem
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', v_next_state,
    'cursor', v_cursor,
    'problem', v_problem
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.stage_import_chunk(UUID, UUID, BIGINT, BIGINT, BIGINT, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.stage_import_chunk(UUID, UUID, BIGINT, BIGINT, BIGINT, JSONB, BOOLEAN) TO service_role;

CREATE FUNCTION tenant_guard.apply_import_chunk(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_attempt BIGINT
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
  v_first RECORD;
  v_limit INTEGER;
  v_row private.import_rows%ROWTYPE;
  v_cursor BIGINT;
  v_actual JSONB;
  v_count INTEGER;
  v_bytes BIGINT;
  v_row_bytes BIGINT;
  v_outcome JSONB;
  v_result TEXT;
  v_target_id UUID;
  v_pause_problem TEXT;
  v_more BOOLEAN;
  v_err_hint TEXT;
  v_err_msg TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_count := 0;
  v_bytes := 0;

  IF p_batch_id IS NULL OR p_attempt IS NULL THEN
    RAISE EXCEPTION 'Invalid apply_import_chunk arguments' USING ERRCODE = '22023';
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

  IF v_batch.state IS DISTINCT FROM 'committing'
     OR v_batch.phase IS DISTINCT FROM 'apply'
     OR v_batch.attempt IS DISTINCT FROM p_attempt
     OR v_batch.lease_until IS NULL
     OR v_batch.lease_until <= v_now THEN
    RAISE EXCEPTION 'Import chunk lease is stale or expired' USING ERRCODE = '40001';
  END IF;

  IF NOT tenant_guard.prove_import_authority(p_tenant_id, v_batch.actor_id, v_batch.assignment_id) THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           problem = 'authority_revoked'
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', 'apply',
        'reason', 'authority_revoked',
        'assignment_id', v_batch.assignment_id,
        'cursor', v_batch.cursor
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'cursor', v_batch.cursor,
      'problem', 'authority_revoked'
    );
  END IF;

  v_cursor := v_batch.cursor;
  v_actual := COALESCE(v_batch.actual, tenant_guard.empty_import_summary());

  SELECT r.row_no, r.kind, r.code
    INTO v_first
    FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no > v_cursor
   ORDER BY r.row_no ASC
   LIMIT 1;

  IF FOUND THEN
    IF v_first.code IS NOT NULL OR v_first.kind IS NULL THEN
      v_pause_problem := 'unexpected_rejected_row';
    ELSE
      v_limit := CASE WHEN v_first.kind = 'gift' THEN 5 ELSE 25 END;

      BEGIN
        FOR v_row IN
          SELECT r.*
            FROM private.import_rows AS r
           WHERE r.tenant_id = p_tenant_id
             AND r.batch_id = p_batch_id
             AND r.row_no > v_cursor
           ORDER BY r.row_no ASC
           LIMIT v_limit
        LOOP
          IF v_row.code IS NOT NULL OR v_row.kind IS NULL THEN
            v_pause_problem := 'unexpected_rejected_row';
            EXIT;
          END IF;

          EXIT WHEN v_row.kind IS DISTINCT FROM v_first.kind;

          v_row_bytes := pg_catalog.octet_length(v_row.payload::text);
          EXIT WHEN v_count > 0 AND (v_bytes + v_row_bytes) > 262144;

          BEGIN
            IF v_row.kind = 'gift' THEN
              v_outcome := tenant_guard.post_import_gift(p_tenant_id, p_batch_id, v_row.row_no);
            ELSE
              v_outcome := tenant_guard.apply_import_person_or_fund(p_tenant_id, p_batch_id, v_row.row_no);
            END IF;
          EXCEPTION WHEN raise_exception THEN
            GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT, v_err_msg = MESSAGE_TEXT;
            IF v_err_hint = 'import_pause' THEN
              v_pause_problem := CASE
                WHEN v_err_msg ~ '^[a-z0-9_]{1,64}$' THEN v_err_msg
                ELSE 'apply_conflict'
              END;
              EXIT;
            END IF;
            RAISE;
          END;

          IF v_outcome IS NULL OR pg_catalog.jsonb_typeof(v_outcome) <> 'object' THEN
            RAISE EXCEPTION 'Invalid apply owner outcome' USING ERRCODE = '22023';
          END IF;

          v_result := v_outcome->>'result';

          IF v_result = 'paused' THEN
            v_pause_problem := COALESCE(NULLIF(v_outcome->>'problem', ''), 'apply_conflict');
            IF v_pause_problem !~ '^[a-z0-9_]{1,64}$' THEN
              v_pause_problem := 'apply_conflict';
            END IF;
            EXIT;
          END IF;

          IF v_result NOT IN ('created', 'unchanged') THEN
            RAISE EXCEPTION 'Invalid apply result' USING ERRCODE = '22023';
          END IF;

          v_target_id := NULLIF(v_outcome->>'target_id', '')::uuid;

          INSERT INTO private.import_outcomes (
            tenant_id,
            batch_id,
            row_no,
            phase,
            result,
            target_id,
            actor_id,
            assignment_id,
            at
          )
          VALUES (
            p_tenant_id,
            p_batch_id,
            v_row.row_no,
            'apply',
            v_result,
            v_target_id,
            v_batch.actor_id,
            v_batch.assignment_id,
            v_now
          );

          v_actual := tenant_guard.accumulate_import_summary(v_actual, v_row.kind, v_result, v_row.payload);
          v_cursor := v_row.row_no;
          v_count := v_count + 1;
          v_bytes := v_bytes + v_row_bytes;
        END LOOP;
      EXCEPTION WHEN numeric_value_out_of_range THEN
        IF v_first.kind IS DISTINCT FROM 'gift' THEN
          RAISE;
        END IF;
        -- A concurrent posting can consume capacity after confirmation.
        -- The subtransaction undid this chunk's writes, but not its locals.
        v_cursor := v_batch.cursor;
        v_actual := v_batch.actual;
        v_pause_problem := 'gift_total_overflow';
      END;
    END IF;
  END IF;

  IF v_pause_problem IS NOT NULL THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           failures = 0,
           cursor = v_cursor,
           actual = v_actual,
           problem = v_pause_problem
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', 'apply',
        'reason', v_pause_problem,
        'assignment_id', v_batch.assignment_id,
        'cursor', v_cursor,
        'actual', v_actual
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'cursor', v_cursor,
      'problem', v_pause_problem
    );
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM private.import_rows AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.batch_id = p_batch_id
       AND r.row_no > v_cursor
  ) INTO v_more;

  IF v_more THEN
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           failures = 0,
           next_at = v_now,
           cursor = v_cursor,
           actual = v_actual,
           problem = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    RETURN pg_catalog.jsonb_build_object(
      'state', 'committing',
      'cursor', v_cursor,
      'problem', NULL
    );
  END IF;

  IF v_actual IS DISTINCT FROM v_batch.expected THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           failures = 0,
           cursor = v_cursor,
           actual = v_actual,
           problem = 'reconciliation_mismatch'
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', 'apply',
        'reason', 'reconciliation_mismatch',
        'assignment_id', v_batch.assignment_id,
        'cursor', v_cursor,
        'expected', v_batch.expected,
        'actual', v_actual
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'cursor', v_cursor,
      'problem', 'reconciliation_mismatch'
    );
  END IF;

  UPDATE private.import_batches AS b
     SET state = 'committed',
         phase = NULL,
         lease_until = NULL,
         next_at = NULL,
         failures = 0,
         cursor = v_cursor,
         actual = v_actual,
         problem = NULL,
         committed_at = v_now,
         reverse_until = v_now + INTERVAL '30 days',
         purge_at = v_now + INTERVAL '30 days'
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
    v_batch.actor_id,
    'import.committed',
    'import_batch',
    p_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_batch.assignment_id,
      'cursor', v_cursor,
      'actual', v_actual,
      'committed_at', v_now,
      'reverse_until', v_now + INTERVAL '30 days'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'state', 'committed',
    'cursor', v_cursor,
    'problem', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.apply_import_chunk(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.apply_import_chunk(UUID, UUID, BIGINT) TO service_role;

CREATE FUNCTION tenant_guard.reverse_import_chunk(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_attempt BIGINT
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
  v_cursor BIGINT;
  v_binding RECORD;
  v_outcome JSONB;
  v_result TEXT;
  v_target_id UUID;
  v_pause_problem TEXT;
  v_more BOOLEAN;
  v_archived_count BIGINT;
  v_skipped_count BIGINT;
  v_err_hint TEXT;
  v_err_msg TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL OR p_attempt IS NULL THEN
    RAISE EXCEPTION 'Invalid reverse_import_chunk arguments' USING ERRCODE = '22023';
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

  IF v_batch.state IS DISTINCT FROM 'reversing'
     OR v_batch.phase IS DISTINCT FROM 'reverse'
     OR v_batch.attempt IS DISTINCT FROM p_attempt
     OR v_batch.lease_until IS NULL
     OR v_batch.lease_until <= v_now THEN
    RAISE EXCEPTION 'Import chunk lease is stale or expired' USING ERRCODE = '40001';
  END IF;

  IF NOT tenant_guard.prove_import_authority(p_tenant_id, v_batch.actor_id, v_batch.assignment_id) THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           problem = 'authority_revoked'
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', 'reverse',
        'reason', 'authority_revoked',
        'assignment_id', v_batch.assignment_id,
        'cursor', v_batch.cursor
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'cursor', v_batch.cursor,
      'problem', 'authority_revoked'
    );
  END IF;

  v_cursor := v_batch.cursor;

  FOR v_binding IN
    SELECT ib.row_no, ib.target_id
      FROM private.import_bindings AS ib
     WHERE ib.tenant_id = p_tenant_id
       AND ib.batch_id = p_batch_id
       AND ib.kind IN ('worker', 'donor')
       AND ib.row_no > v_cursor
     ORDER BY ib.row_no ASC
     LIMIT 25
  LOOP
    BEGIN
      v_outcome := tenant_guard.archive_import_person(p_tenant_id, p_batch_id, v_binding.row_no);
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_err_hint = PG_EXCEPTION_HINT, v_err_msg = MESSAGE_TEXT;
      IF v_err_hint = 'import_pause' THEN
        v_pause_problem := CASE
          WHEN v_err_msg ~ '^[a-z0-9_]{1,64}$' THEN v_err_msg
          ELSE 'reverse_conflict'
        END;
        EXIT;
      END IF;
      RAISE;
    END;

    IF v_outcome IS NULL OR pg_catalog.jsonb_typeof(v_outcome) <> 'object' THEN
      RAISE EXCEPTION 'Invalid reverse owner outcome' USING ERRCODE = '22023';
    END IF;

    v_result := v_outcome->>'result';

    IF v_result = 'paused' THEN
      v_pause_problem := COALESCE(NULLIF(v_outcome->>'problem', ''), 'reverse_conflict');
      IF v_pause_problem !~ '^[a-z0-9_]{1,64}$' THEN
        v_pause_problem := 'reverse_conflict';
      END IF;
      EXIT;
    END IF;

    IF v_result NOT IN ('archived', 'skipped') THEN
      RAISE EXCEPTION 'Invalid reverse result' USING ERRCODE = '22023';
    END IF;

    v_target_id := COALESCE(NULLIF(v_outcome->>'target_id', '')::uuid, v_binding.target_id);

    INSERT INTO private.import_outcomes (
      tenant_id,
      batch_id,
      row_no,
      phase,
      result,
      target_id,
      actor_id,
      assignment_id,
      at
    )
    VALUES (
      p_tenant_id,
      p_batch_id,
      v_binding.row_no,
      'reverse',
      v_result,
      v_target_id,
      v_batch.actor_id,
      v_batch.assignment_id,
      v_now
    );

    v_cursor := v_binding.row_no;
  END LOOP;

  IF v_pause_problem IS NOT NULL THEN
    UPDATE private.import_batches AS b
       SET state = 'paused',
           lease_until = NULL,
           next_at = NULL,
           failures = 0,
           cursor = v_cursor,
           problem = v_pause_problem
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
      v_batch.actor_id,
      'import.paused',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'phase', 'reverse',
        'reason', v_pause_problem,
        'assignment_id', v_batch.assignment_id,
        'cursor', v_cursor
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'state', 'paused',
      'cursor', v_cursor,
      'problem', v_pause_problem
    );
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM private.import_bindings AS ib
     WHERE ib.tenant_id = p_tenant_id
       AND ib.batch_id = p_batch_id
       AND ib.kind IN ('worker', 'donor')
       AND ib.row_no > v_cursor
  ) INTO v_more;

  IF v_more THEN
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           failures = 0,
           next_at = v_now,
           cursor = v_cursor,
           problem = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    RETURN pg_catalog.jsonb_build_object(
      'state', 'reversing',
      'cursor', v_cursor,
      'problem', NULL
    );
  END IF;

  UPDATE private.import_batches AS b
     SET state = CASE WHEN b.committed_at IS NULL THEN 'stopped' ELSE 'reversed' END,
         phase = NULL,
         lease_until = NULL,
         next_at = NULL,
         failures = 0,
         cursor = v_cursor,
         problem = NULL,
         reversed_at = v_now
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  SELECT pg_catalog.count(*) FILTER (WHERE o.result = 'archived'),
         pg_catalog.count(*) FILTER (WHERE o.result = 'skipped')
    INTO v_archived_count, v_skipped_count
    FROM private.import_outcomes AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.batch_id = p_batch_id
     AND o.phase = 'reverse';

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
    v_batch.actor_id,
    CASE WHEN v_batch.committed_at IS NULL THEN 'import.stopped' ELSE 'import.reversed' END,
    'import_batch',
    p_batch_id::text,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_batch.assignment_id,
      'cursor', v_cursor,
      'archived', v_archived_count,
      'skipped', v_skipped_count
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'state', CASE WHEN v_batch.committed_at IS NULL THEN 'stopped' ELSE 'reversed' END,
    'cursor', v_cursor,
    'problem', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.reverse_import_chunk(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.reverse_import_chunk(UUID, UUID, BIGINT) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.issue_import_upload(
  p_source TEXT,
  p_request_id UUID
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
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.issue_import_upload(v_tenant_id, p_source, p_request_id);
END;
$$;

ALTER FUNCTION public.issue_import_upload(TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_import_upload(TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.issue_import_upload(TEXT, UUID) TO authenticated;

CREATE FUNCTION public.start_import_dry_run(
  p_batch_id UUID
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
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.start_import_dry_run(v_tenant_id, p_batch_id);
END;
$$;

ALTER FUNCTION public.start_import_dry_run(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_import_dry_run(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.start_import_dry_run(UUID) TO authenticated;

CREATE FUNCTION public.read_import_batch(
  p_batch_id UUID,
  p_after BIGINT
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
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_import_batch(v_tenant_id, p_batch_id, p_after);
END;
$$;

ALTER FUNCTION public.read_import_batch(UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_batch(UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.read_import_batch(UUID, BIGINT) TO authenticated;

CREATE FUNCTION public.commit_import(
  p_batch_id UUID,
  p_digest TEXT,
  p_expected JSONB,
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
  v_tenant_id UUID;
BEGIN
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.commit_import(v_tenant_id, p_batch_id, p_digest, p_expected, p_reason);
END;
$$;

ALTER FUNCTION public.commit_import(UUID, TEXT, JSONB, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.commit_import(UUID, TEXT, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.commit_import(UUID, TEXT, JSONB, TEXT) TO authenticated;

CREATE FUNCTION public.reverse_import(
  p_batch_id UUID,
  p_action TEXT,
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
  v_tenant_id UUID;
BEGIN
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.reverse_import(v_tenant_id, p_batch_id, p_action, p_reason);
END;
$$;

ALTER FUNCTION public.reverse_import(UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reverse_import(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.reverse_import(UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION public.resume_import(
  p_batch_id UUID,
  p_phase TEXT,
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
  v_tenant_id UUID;
BEGIN
  BEGIN
    v_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_tenant_id := NULL;
  END;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.resume_import(v_tenant_id, p_batch_id, p_phase, p_reason);
END;
$$;

ALTER FUNCTION public.resume_import(UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resume_import(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.resume_import(UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION public.claim_import_chunk(
  p_phase TEXT
)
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
  IF p_phase = 'purge' THEN
    RETURN NULL;
  END IF;

  IF p_phase IS NULL OR p_phase NOT IN ('validate', 'apply', 'reverse') THEN
    RAISE EXCEPTION 'Invalid import phase' USING ERRCODE = '22023';
  END IF;

  SELECT b.id
    INTO v_batch_id
    FROM tenant_guard.import_batch_anchors AS b
   WHERE b.phase = p_phase
     AND b.state = CASE p_phase
                     WHEN 'validate' THEN 'validating'
                     WHEN 'apply' THEN 'committing'
                     WHEN 'reverse' THEN 'reversing'
                   END
     AND (
       (b.lease_until IS NULL AND (b.next_at IS NULL OR b.next_at <= pg_catalog.clock_timestamp()))
       OR b.lease_until <= pg_catalog.clock_timestamp()
     )
   ORDER BY b.next_at ASC NULLS FIRST, b.id ASC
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

  RETURN tenant_guard.claim_import_chunk(v_tenant_id, p_phase, v_batch_id);
END;
$$;

ALTER FUNCTION public.claim_import_chunk(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_import_chunk(TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.claim_import_chunk(TEXT) TO service_role;

CREATE FUNCTION public.stage_import_chunk(
  p_batch_id UUID,
  p_attempt BIGINT,
  p_offset BIGINT,
  p_next BIGINT,
  p_rows JSONB,
  p_eof BOOLEAN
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

  RETURN tenant_guard.stage_import_chunk(
    v_tenant_id,
    p_batch_id,
    p_attempt,
    p_offset,
    p_next,
    p_rows,
    p_eof
  );
END;
$$;

ALTER FUNCTION public.stage_import_chunk(UUID, BIGINT, BIGINT, BIGINT, JSONB, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stage_import_chunk(UUID, BIGINT, BIGINT, BIGINT, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.stage_import_chunk(UUID, BIGINT, BIGINT, BIGINT, JSONB, BOOLEAN) TO service_role;

CREATE FUNCTION public.apply_import_chunk(
  p_batch_id UUID,
  p_attempt BIGINT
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

  RETURN tenant_guard.apply_import_chunk(v_tenant_id, p_batch_id, p_attempt);
END;
$$;

ALTER FUNCTION public.apply_import_chunk(UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.apply_import_chunk(UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.apply_import_chunk(UUID, BIGINT) TO service_role;

CREATE FUNCTION public.reverse_import_chunk(
  p_batch_id UUID,
  p_attempt BIGINT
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

  RETURN tenant_guard.reverse_import_chunk(v_tenant_id, p_batch_id, p_attempt);
END;
$$;

ALTER FUNCTION public.reverse_import_chunk(UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reverse_import_chunk(UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.reverse_import_chunk(UUID, BIGINT) TO service_role;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  tenant_id,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT fields.record_type,
       fields.field_key,
       surfaces.surface,
       NULL,
       fields.mc_visible AND surfaces.surface = 'mission_control',
       FALSE,
       FALSE,
       fields.category::public.field_sensitivity_category
  FROM (
    VALUES
      ('parties', 'import_archived_at', 'internal', TRUE)
  ) AS fields(record_type, field_key, category, mc_visible)
  CROSS JOIN (
    VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')
  ) AS surfaces(surface);

NOTIFY pgrst, 'reload schema';
COMMIT;
