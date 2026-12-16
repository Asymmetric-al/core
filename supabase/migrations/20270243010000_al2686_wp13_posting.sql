-- AL-2686 / AL-2671. WP13 lane 3: import posting and reconciliation.
--
-- 1. tenant_guard.post_import_gift(uuid, uuid, bigint) replaces lane 0's
--    raising stub. Called by tenant_guard.apply_import_chunk for one staged
--    gift row, it writes public.posted_gifts and its public.posted_gift_lines
--    and binds the row's external identifier in private.import_bindings, all
--    in the caller's transaction. The gift carries source_occurrence_key
--    '<source>:<external_id>', posting_kind, entry_surface and posted_by_mode
--    'import', its import batch, recorded_outside_asym, receipt eligibility
--    and reason 'recorded_outside_asym', a zero fee, the committing
--    administrator and assignment, and no donation, staged gift, merchant
--    binding, Site or source code. It writes no receipt fact and no mail.
--    An exact repeat (same source, external identifier, row hash and target,
--    binding not archived) returns unchanged and writes nothing. A binding
--    that changed, an identifier already posted, a donor, fund, worker or
--    legal entity that is not in the organization, archived or of another
--    entity, a currency that is not the entity's, or a malformed or
--    unbalanced payload pauses the batch with a safe problem code and writes
--    nothing for the row. A donor must still be active and a fund still open
--    and not a system fund, as the dry run requires. For a new gift the
--    transaction holds shared row locks on the entity, donor, parties and
--    allocation targets through posting. Targets lock in kind and UUID
--    order regardless of the order of the lines in the file.
-- 2. tenant_guard.commit_import(uuid, uuid, text, jsonb, text) refuses with
--    55000 dry_run_stale when, after this batch was created, another batch
--    of the same organization and source committed, or another batch of the
--    organization from any source started a reversal or stop or was still
--    reversing. A reversal can archive a person the sealed dry run resolved,
--    and a second upload of the same file would pause on its first gift; in
--    both cases the batch would hold the organization's commit slot. The
--    check runs after the batch takes the slot, so a commit that waited on
--    another batch's final apply sees that commit. At the same point it
--    refuses a dry run if intervening giving exhausted a donor or monthly
--    shard's capacity for the new gifts.
-- 3. tenant_guard.import_enabled() returns true.
--
-- Expand only: three function bodies replaced in place with the same
-- signatures, return types, volatility, parallel marks, security, search
-- path, owners and grants. No table, column, policy or table grant changes.
-- tenant_guard owns commit_import but holds no EXECUTE on it, and
-- PostgreSQL's validator needs EXECUTE to replace a body, so the owner grants
-- itself EXECUTE inside the transaction and revokes it after the
-- replacement: the function's ACL ends as it began.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-2686
--
-- Locks: read on a replay of every migration, CREATE OR REPLACE FUNCTION and
-- the GRANT and REVOKE of CREATE on schema tenant_guard take locks on their
-- catalog rows only. No table is locked, scanned or rewritten; reads and
-- writes of private.import_batches, public.posted_gifts and
-- public.posted_gift_lines are not blocked.
--
-- Read-only check:
-- Check begins
-- SELECT tenant_guard.import_enabled()
--    AND position('post_import_gift_not_implemented' IN (SELECT prosrc FROM pg_proc WHERE oid = 'tenant_guard.post_import_gift(uuid,uuid,bigint)'::regprocedure)) = 0
--    AND position('dry_run_stale' IN (SELECT prosrc FROM pg_proc WHERE oid = 'tenant_guard.commit_import(uuid,uuid,text,jsonb,text)'::regprocedure)) > 0
--    AND has_function_privilege('authenticated', 'tenant_guard.commit_import(uuid,uuid,text,jsonb,text)', 'EXECUTE')
--    AND has_function_privilege('tenant_guard', 'tenant_guard.post_import_gift(uuid,uuid,bigint)', 'EXECUTE')
--    AND NOT has_function_privilege('authenticated', 'tenant_guard.post_import_gift(uuid,uuid,bigint)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Grants: docs/security/function-execute-grants/al-2686-wp13-posting.md.
--
-- Down: pause upload, validation-start, commit and apply-resume requests.
-- Let in-flight requests finish before running the first transaction below.
-- It disables those four entry points without replacing the gift writer.
-- Keep the import app and worker running until no batch is committing.
-- The second transaction refuses while that work remains. Retry only that
-- transaction after the worker finishes or staff stop a paused import.
-- A paused apply can be stopped but cannot resume against the posting stub.
-- A new dry run can start only after the posting migration is restored.
-- Keep a compatible status, stop, validation and reversal app and worker for
-- unfinished batches and open reversal windows. The previous app alone has
-- no import worker. Retire this worker only after all such work has ended.
-- Posted gifts remain on record. Correct mistakes with forward voids.
-- The dry_run_stale refusal remains compatible with the previous release.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- CREATE OR REPLACE FUNCTION tenant_guard.import_enabled()
-- RETURNS BOOLEAN LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
-- AS $$ SELECT FALSE; $$;
-- COMMIT;
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL row_security = off;
-- DO $drain$
-- BEGIN
--   IF EXISTS (SELECT 1 FROM private.import_batches WHERE state = 'committing') THEN
--     RAISE EXCEPTION 'Import workers must finish committing before rollback' USING ERRCODE = '55000';
--   END IF;
-- END $drain$;
-- CREATE OR REPLACE FUNCTION tenant_guard.post_import_gift(p_tenant_id UUID, p_batch_id UUID, p_row_no BIGINT)
-- RETURNS JSONB LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
-- AS $$ BEGIN RAISE EXCEPTION 'post_import_gift_not_implemented' USING ERRCODE = '0A000'; END; $$;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION tenant_guard.import_enabled()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT TRUE;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.post_import_gift(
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
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_cents CONSTANT TEXT := '^[1-9][0-9]{0,14}$';
  v_source TEXT;
  v_actor_id UUID;
  v_assignment_id UUID;
  v_kind TEXT;
  v_external_id TEXT;
  v_payload JSONB;
  v_row_hash TEXT;
  v_code TEXT;
  v_lines JSONB;
  v_id UUID;
  v_key TEXT;
  v_donor_id UUID;
  v_entity_id UUID;
  v_entity_currency TEXT;
  v_currency TEXT;
  v_amount BIGINT;
  v_gift_date DATE;
  v_is_anonymous BOOLEAN;
  v_line_count BIGINT;
  v_bad_lines BIGINT;
  v_line_total NUMERIC;
  v_target RECORD;
  v_binding private.import_bindings%ROWTYPE;
BEGIN
  SELECT b.source, b.actor_id, b.assignment_id
    INTO v_source, v_actor_id, v_assignment_id
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.kind, r.external_id, r.payload, r.row_hash, r.code
    INTO v_kind, v_external_id, v_payload, v_row_hash, v_code
    FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no = p_row_no;

  IF NOT FOUND OR v_kind IS DISTINCT FROM 'gift' OR v_code IS NOT NULL THEN
    RAISE EXCEPTION 'Import gift row not found' USING ERRCODE = 'P0002';
  END IF;

  v_lines := v_payload->'lines';

  IF pg_catalog.jsonb_typeof(v_payload) IS DISTINCT FROM 'object'
     OR (v_payload->>'external_id') IS DISTINCT FROM v_external_id
     OR COALESCE(v_payload->>'id', '') !~* c_uuid
     OR COALESCE(v_payload->>'donor_ref', '') !~* c_uuid
     OR COALESCE(v_payload->>'legal_entity_id', '') !~* c_uuid
     OR COALESCE(v_payload->>'currency', '') !~ '^[a-z]{3}$'
     OR COALESCE(v_payload->>'amount', '') !~ c_cents
     OR COALESCE(v_payload->>'gift_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     OR pg_catalog.jsonb_typeof(v_payload->'is_anonymous') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(v_lines) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'gift_payload_invalid' USING HINT = 'import_pause';
  END IF;

  BEGIN
    v_gift_date := (v_payload->>'gift_date')::date;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'gift_payload_invalid' USING HINT = 'import_pause';
  END;

  v_id := (v_payload->>'id')::uuid;
  v_donor_id := (v_payload->>'donor_ref')::uuid;
  v_entity_id := (v_payload->>'legal_entity_id')::uuid;
  v_currency := v_payload->>'currency';
  v_amount := (v_payload->>'amount')::bigint;
  v_is_anonymous := (v_payload->>'is_anonymous')::boolean;
  v_key := v_source || ':' || v_external_id;

  SELECT pg_catalog.count(*),
         pg_catalog.count(*) FILTER (
           WHERE pg_catalog.jsonb_typeof(l.value) IS DISTINCT FROM 'object'
              OR COALESCE(l.value->>'kind', '') NOT IN ('fund', 'worker')
              OR COALESCE(l.value->>'target_ref', '') !~* c_uuid
              OR COALESCE(l.value->>'amount', '') !~ c_cents
         ),
         pg_catalog.sum(
           CASE
             WHEN COALESCE(l.value->>'amount', '') ~ c_cents THEN (l.value->>'amount')::numeric
           END
         )
    INTO v_line_count, v_bad_lines, v_line_total
    FROM pg_catalog.jsonb_array_elements(v_lines) AS l(value);

  IF v_line_count = 0 OR v_bad_lines > 0 THEN
    RAISE EXCEPTION 'gift_payload_invalid' USING HINT = 'import_pause';
  END IF;

  IF v_line_total IS DISTINCT FROM v_amount::numeric THEN
    RAISE EXCEPTION 'gift_unbalanced' USING HINT = 'import_pause';
  END IF;

  SELECT ib.*
    INTO v_binding
    FROM private.import_bindings AS ib
   WHERE ib.tenant_id = p_tenant_id
     AND ib.source = v_source
     AND ib.external_id = v_external_id;

  IF FOUND THEN
    IF v_binding.kind = 'gift'
       AND v_binding.row_hash = v_row_hash
       AND v_binding.archived_at IS NULL
       AND v_binding.target_id = v_id THEN
      RETURN pg_catalog.jsonb_build_object(
        'result', 'unchanged',
        'target_id', v_binding.target_id
      );
    END IF;

    RAISE EXCEPTION 'gift_binding_conflict' USING HINT = 'import_pause';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND (
         g.id = v_id
         OR (g.source_occurrence_key = v_key AND g.posting_kind = 'import')
       )
  ) THEN
    RAISE EXCEPTION 'gift_binding_conflict' USING HINT = 'import_pause';
  END IF;

  SELECT le.currency
    INTO v_entity_currency
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id
     AND le.id = v_entity_id
     FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'gift_target_unavailable' USING HINT = 'import_pause';
  END IF;

  IF v_entity_currency IS DISTINCT FROM v_currency THEN
    RAISE EXCEPTION 'gift_currency_mismatch' USING HINT = 'import_pause';
  END IF;

  PERFORM 1
    FROM public.donors AS d
    JOIN public.parties AS p
      ON p.tenant_id = d.tenant_id
     AND p.id = d.party_id
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_donor_id
     AND d.status = 'active'
     AND p.import_archived_at IS NULL
     FOR SHARE OF d, p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'gift_target_unavailable' USING HINT = 'import_pause';
  END IF;

  FOR v_target IN
    SELECT DISTINCT l.value->>'kind' AS kind, (l.value->>'target_ref')::uuid AS id
      FROM pg_catalog.jsonb_array_elements(v_lines) AS l(value)
     ORDER BY kind, id
  LOOP
    IF v_target.kind = 'fund' THEN
      PERFORM 1
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = v_target.id
         AND f.legal_entity_id = v_entity_id
         AND f.is_active
         AND f.is_reserved_fee_cover IS FALSE
         AND f.system_purpose IS NULL
         FOR SHARE;
    ELSE
      PERFORM 1
        FROM public.missionaries AS m
        JOIN public.parties AS p
          ON p.tenant_id = m.tenant_id
         AND p.id = m.party_id
       WHERE m.tenant_id = p_tenant_id
         AND m.id = v_target.id
         AND m.legal_entity_id = v_entity_id
         AND p.import_archived_at IS NULL
         FOR SHARE OF m, p;
    END IF;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'gift_target_unavailable' USING HINT = 'import_pause';
    END IF;
  END LOOP;

  INSERT INTO public.posted_gifts (
    id,
    tenant_id,
    source_occurrence_key,
    posting_kind,
    donor_id,
    legal_entity_id,
    is_anonymous,
    amount,
    fee_cover_amount_cents,
    currency,
    gift_date,
    entry_surface,
    recorded_outside_asym,
    import_batch_id,
    receipt_eligibility,
    receipt_ineligibility_reason,
    posted_by_mode,
    posted_by_user_id,
    posted_by_assignment_id
  )
  VALUES (
    v_id,
    p_tenant_id,
    v_key,
    'import',
    v_donor_id,
    v_entity_id,
    v_is_anonymous,
    v_amount,
    0,
    v_currency,
    v_gift_date,
    'import',
    TRUE,
    p_batch_id,
    'recorded_outside_asym',
    'recorded_outside_asym',
    'import',
    v_actor_id,
    v_assignment_id
  );

  INSERT INTO public.posted_gift_lines (
    tenant_id,
    posted_gift_id,
    legal_entity_id,
    currency,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount
  )
  SELECT p_tenant_id,
         v_id,
         v_entity_id,
         v_currency,
         l.ord::integer,
         CASE WHEN l.value->>'kind' = 'fund' THEN (l.value->>'target_ref')::uuid END,
         CASE WHEN l.value->>'kind' = 'worker' THEN (l.value->>'target_ref')::uuid END,
         FALSE,
         (l.value->>'amount')::bigint
    FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS l(value, ord)
   ORDER BY l.ord;

  INSERT INTO private.import_bindings (
    tenant_id,
    source,
    external_id,
    kind,
    row_hash,
    batch_id,
    row_no,
    target_id,
    party_id
  )
  VALUES (
    p_tenant_id,
    v_source,
    v_external_id,
    'gift',
    v_row_hash,
    p_batch_id,
    p_row_no,
    v_id,
    NULL
  );

  RETURN pg_catalog.jsonb_build_object(
    'result', 'created',
    'target_id', v_id
  );
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.commit_import(UUID, UUID, TEXT, JSONB, TEXT) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.commit_import(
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

  IF EXISTS (
    SELECT 1
      FROM private.import_batches AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.id <> v_batch.id
       AND (
         (o.source = v_batch.source AND o.committed_at > v_batch.created_at)
         OR (
           o.reverse_started_at IS NOT NULL
           AND (o.reversed_at IS NULL OR o.reversed_at > v_batch.created_at)
         )
       )
  ) OR private.import_giving_overflow(v_ctx.tenant_id, p_batch_id) THEN
    RAISE EXCEPTION 'dry_run_stale' USING ERRCODE = '55000';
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

REVOKE EXECUTE ON FUNCTION tenant_guard.commit_import(UUID, UUID, TEXT, JSONB, TEXT) FROM tenant_guard;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
