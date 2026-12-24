-- Down for 20270357335000_al2671_import_explanations.sql. Run it only while
-- that file is the newest migration; the application may stay as it is.
-- Explanations of rejected rows are lost. Rows, codes, digests and states are
-- not: a row rejected as gift_date_in_future stays rejected, and its file can
-- be checked again.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN SELECT * FROM (VALUES
    ('tenant_guard.stage_import_chunk(uuid,uuid,bigint,bigint,bigint,jsonb,boolean)', '247021123251bace1f2886ff16f1586a'),
    ('tenant_guard.import_batch_status(uuid,uuid,bigint)', '142b22125b364b44d02ca9cdfc280d23')
  ) AS f (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.stage_import_chunk(UUID, UUID, BIGINT, BIGINT, BIGINT, JSONB, BOOLEAN) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.stage_import_chunk(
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

REVOKE EXECUTE ON FUNCTION tenant_guard.stage_import_chunk(UUID, UUID, BIGINT, BIGINT, BIGINT, JSONB, BOOLEAN) FROM tenant_guard;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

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

DROP FUNCTION tenant_guard.describe_import_rejection(UUID, UUID, BIGINT, TEXT, TEXT, JSONB, JSONB);
DROP FUNCTION tenant_guard.import_gift_date_in_future(UUID, UUID, DATE);
ALTER TABLE private.import_rows DROP COLUMN detail;

COMMIT;
