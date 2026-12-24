-- AL-2671 (foundation review FR-73): an import says what is wrong with a
-- rejected row, names its legal entities, counts what a reversal did, and
-- refuses a new gift dated in the future.
--
-- 1. private.import_rows.detail: the field, the reason and, where it is safe
--    to show, the value from the file. It is empty for an accepted row and it
--    is deleted with its row. It is not part of the file's digest.
-- 2. tenant_guard.import_gift_date_in_future: whether a date is after today in
--    the legal entity's tax time zone. While no zone is set, only a date that
--    has not begun anywhere (UTC+14) counts as future.
-- 3. tenant_guard.describe_import_rejection: the words for a row that the check
--    has already rejected. It rejects nothing itself.
-- 4. tenant_guard.stage_import_chunk, replaced from its definition in force:
--    refuses a new gift dated in the future (gift_date_in_future) and stores
--    the explanation of every rejected row.
-- 5. tenant_guard.import_batch_status, replaced from its definition in force:
--    also answers each rejected row's detail, the source, the day the import
--    started, the names of the legal entities in its totals and the counts of
--    a reversal.
--
-- Signatures, owners and grants of the two replaced functions stay the same,
-- and the running release ignores the added keys.
--
-- Locks: ALTER TABLE takes a brief ACCESS EXCLUSIVE lock on
-- private.import_rows and scans it once for the new check. Functions take
-- catalog locks only.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- check of the two definitions and changes nothing. This file has committed
-- when this read-only check is true (false, never an error, before it has):
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
--                 WHERE attrelid = pg_catalog.to_regclass('private.import_rows')
--                   AND attname = 'detail' AND NOT attisdropped)
--    AND pg_catalog.to_regprocedure('tenant_guard.describe_import_rejection(uuid,uuid,bigint,text,text,jsonb,jsonb)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('tenant_guard.import_gift_date_in_future(uuid,uuid,date)') IS NOT NULL
--     AS committed;
-- Check ends
-- When it is true and the ledger row is missing, follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is
-- missing", with this check and this file's version, 20270357335000.
--
-- Down: rollback_20270357335000_al2671_import_explanations.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN SELECT * FROM (VALUES
    ('tenant_guard.stage_import_chunk(uuid,uuid,bigint,bigint,bigint,jsonb,boolean)', 'f2fb5137646c00e8d1538ad9bc8bbf4d'),
    ('tenant_guard.import_batch_status(uuid,uuid,bigint)', '7c682ec88dae4c40c2f242fd57f779f0')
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

ALTER TABLE private.import_rows
  ADD COLUMN detail JSONB,
  ADD CONSTRAINT import_rows_detail_check CHECK (
    CASE
      WHEN detail IS NULL THEN TRUE
      WHEN pg_catalog.jsonb_typeof(detail) <> 'object' THEN FALSE
      ELSE code IS NOT NULL
       AND detail - ARRAY['field', 'reason', 'value', 'total'] = '{}'::jsonb
       AND pg_catalog.octet_length(detail::text) <= 1024
    END
  );

COMMENT ON COLUMN private.import_rows.detail IS
  'Why a rejected row was rejected: field, reason and, where it is safe to show, the value from the file. Never a name, an email, a worker''s identifier or anything Core holds. Deleted with the row.';

CREATE FUNCTION tenant_guard.import_gift_date_in_future(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_gift_date DATE
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- The file's date is a calendar date and is never shifted. Only today
  -- depends on the zone.
  SELECT p_gift_date > COALESCE(
    (SELECT pg_catalog.timezone(e.tax_time_zone, pg_catalog.now())::date
       FROM public.legal_entities AS e
      WHERE e.tenant_id = p_tenant_id
        AND e.id = p_legal_entity_id),
    (pg_catalog.timezone('UTC', pg_catalog.now()) + INTERVAL '14 hours')::date
  )
$$;

CREATE FUNCTION tenant_guard.describe_import_rejection(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT,
  p_source TEXT,
  p_code TEXT,
  p_row JSONB,
  p_parsed JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  slug CONSTANT TEXT := '^[A-Za-z0-9_-]{1,100}$';
  uuid_text CONSTANT TEXT := '[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
  reference CONSTANT TEXT := '^(ext:[A-Za-z0-9_-]{1,100}|core:' || uuid_text || ')$';
  cents CONSTANT TEXT := '^[1-9][0-9]{0,14}$';
  from_file BOOLEAN := pg_catalog.jsonb_typeof(p_row) IS NOT DISTINCT FROM 'object';
  k TEXT;
  lines JSONB := '[]';
  line JSONB;
  ref TEXT;
  ref_kind TEXT;
  target UUID;
  bad BOOLEAN;
  field TEXT;
  why TEXT;
  raw TEXT;
  leaf TEXT;
  shown TEXT;
  total NUMERIC;
BEGIN
  IF NOT from_file THEN
    -- The worker could not read the row, so only its own note is there.
    field := p_parsed->>'field';
    why := p_parsed->>'reason';
    raw := p_parsed->>'value';
  ELSE
    k := p_row->>'kind';
    IF pg_catalog.jsonb_typeof(p_row->'lines') = 'array' THEN
      lines := p_row->'lines';
    END IF;

    CASE p_code
    WHEN 'invalid_row' THEN
      IF p_row->>'source' IS DISTINCT FROM p_source THEN
        field := 'source'; why := 'other_source'; raw := p_row->>'source';
      ELSIF COALESCE(p_row->>'external_id', '') !~ slug THEN
        field := 'external_id'; why := 'format';
      END IF;
    WHEN 'wrong_order' THEN
      field := 'kind'; why := 'order'; raw := k;
    WHEN 'duplicate_id' THEN
      field := 'external_id'; why := 'repeated'; raw := p_row->>'external_id';
    WHEN 'binding_conflict', 'identifier_conflict' THEN
      field := 'external_id'; why := 'already_imported'; raw := p_row->>'external_id';
    WHEN 'invalid_name' THEN
      field := CASE
        WHEN k <> 'worker' THEN 'name'
        WHEN pg_catalog.char_length(private.normalize_safety_text(p_row->>'legal_name')) <= 200 THEN 'alias'
        ELSE 'legal_name'
      END;
      why := 'length';
    WHEN 'fund_text_invalid_characters' THEN
      field := 'name'; why := 'characters';
    WHEN 'invalid_entity' THEN
      field := 'legal_entity_id'; raw := p_row->>'legal_entity_id';
      why := CASE WHEN raw IS NULL THEN 'missing' ELSE 'not_found' END;
    WHEN 'invalid_worker' THEN
      field := 'security_level'; why := 'not_allowed';
    WHEN 'distinct_alias_required' THEN
      field := 'alias'; why := 'needs_other_name';
    WHEN 'invalid_restriction' THEN
      field := 'restriction_class'; why := 'not_allowed'; raw := p_row->>'restriction_class';
    WHEN 'invalid_donor_type' THEN
      field := 'type'; why := 'not_allowed'; raw := p_row->>'type';
    WHEN 'invalid_email' THEN
      field := 'email'; why := 'format';
    WHEN 'email_conflict' THEN
      field := 'email'; why := 'in_use';
    WHEN 'invalid_gift' THEN
      IF pg_catalog.jsonb_typeof(p_row->'amount') IS DISTINCT FROM 'string' OR p_row->>'amount' !~ cents THEN
        field := 'amount'; why := 'amount_format'; raw := p_row->>'amount';
      ELSIF pg_catalog.jsonb_typeof(p_row->'is_anonymous') IS DISTINCT FROM 'boolean' THEN
        field := 'is_anonymous'; why := 'wrong_type';
      ELSIF COALESCE(p_row->>'currency', '') !~ '^[a-z]{3}$' THEN
        field := 'currency'; why := 'format'; raw := p_row->>'currency';
      ELSIF COALESCE(p_row->>'gift_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         OR NOT pg_catalog.pg_input_is_valid(p_row->>'gift_date', 'date') THEN
        field := 'gift_date'; why := 'format'; raw := p_row->>'gift_date';
      ELSE
        field := 'lines'; why := 'count';
      END IF;
    WHEN 'invalid_allocation' THEN
      FOR i IN 1..LEAST(pg_catalog.jsonb_array_length(lines), 20) LOOP
        line := lines->(i - 1);
        IF COALESCE(line->>'kind', '') NOT IN ('worker', 'fund') THEN
          field := 'lines.' || i || '.kind'; why := 'not_allowed'; raw := line->>'kind';
        ELSIF pg_catalog.jsonb_typeof(line->'amount') IS DISTINCT FROM 'string' OR line->>'amount' !~ cents THEN
          field := 'lines.' || i || '.amount'; why := 'amount_format'; raw := line->>'amount';
        END IF;
        EXIT WHEN field IS NOT NULL;
      END LOOP;
    WHEN 'invalid_reference', 'target_unavailable' THEN
      why := CASE WHEN p_code = 'invalid_reference' THEN 'format' ELSE 'not_found' END;
      IF k <> 'gift' THEN
        field := 'external_id'; raw := p_row->>'external_id';
      ELSE
        -- Position zero is the donor, as in the check itself.
        FOR i IN 0..LEAST(pg_catalog.jsonb_array_length(lines), 20) LOOP
          line := CASE WHEN i > 0 THEN lines->(i - 1) END;
          ref_kind := CASE WHEN i = 0 THEN 'donor' ELSE line->>'kind' END;
          ref := COALESCE(CASE WHEN i = 0 THEN p_row->>'donor_ref' ELSE line->>'target_ref' END, '');
          bad := ref !~ reference;

          IF p_code = 'target_unavailable' AND NOT bad THEN
            target := NULL;
            IF ref LIKE 'core:%' THEN
              target := pg_catalog.substr(ref, 6)::uuid;
            ELSE
              SELECT b.target_id INTO target
                FROM private.import_bindings AS b
               WHERE b.tenant_id = p_tenant_id AND b.source = p_source
                 AND b.external_id = pg_catalog.substr(ref, 5)
                 AND b.kind = ref_kind AND b.archived_at IS NULL;
            END IF;

            -- An owner earlier in this file counts until it is imported.
            bad := NOT (
              target IS NULL AND EXISTS (
                SELECT FROM private.import_rows AS r
                 WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id AND r.code IS NULL
                   AND r.kind = ref_kind AND r.external_id = pg_catalog.substr(ref, 5)
                   AND r.row_no < p_row_no)
              OR CASE ref_kind
                WHEN 'donor' THEN EXISTS (
                  SELECT FROM public.donors AS d
                    JOIN public.parties AS p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
                   WHERE d.tenant_id = p_tenant_id AND d.id = target
                     AND d.status = 'active' AND p.import_archived_at IS NULL)
                WHEN 'worker' THEN EXISTS (
                  SELECT FROM public.missionaries AS m
                    JOIN public.parties AS p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
                   WHERE m.tenant_id = p_tenant_id AND m.id = target
                     AND p.import_archived_at IS NULL)
                ELSE EXISTS (
                  SELECT FROM public.funds AS f
                   WHERE f.tenant_id = p_tenant_id AND f.id = target
                     AND f.is_active AND NOT f.is_reserved_fee_cover AND f.system_purpose IS NULL)
              END);
          END IF;

          IF bad THEN
            field := CASE WHEN i = 0 THEN 'donor_ref' ELSE 'lines.' || i || '.target_ref' END;
            -- An imported worker's identifier can spell their name.
            raw := CASE WHEN ref_kind = 'worker' AND ref LIKE 'ext:%' THEN NULL ELSE ref END;
            EXIT;
          END IF;
        END LOOP;
      END IF;
    WHEN 'entity_mismatch' THEN
      field := CASE WHEN k = 'gift' THEN 'lines' ELSE 'legal_entity_id' END;
      why := 'entities_differ';
    WHEN 'allocation_sum' THEN
      field := 'amount'; why := 'lines_differ'; raw := p_row->>'amount';
      SELECT pg_catalog.sum((l.value->>'amount')::numeric)
        INTO total
        FROM pg_catalog.jsonb_array_elements(lines) AS l;
    WHEN 'currency_mismatch' THEN
      field := 'currency'; why := 'entity_currency'; raw := p_row->>'currency';
    WHEN 'gift_date_in_future' THEN
      field := 'gift_date'; why := 'future'; raw := p_row->>'gift_date';
    ELSE
      NULL;
    END CASE;
  END IF;

  IF field !~ '^[A-Za-z][A-Za-z0-9_-]{0,63}(\.[0-9]{1,6}(\.[A-Za-z][A-Za-z0-9_-]{0,63})?)?$' THEN
    field := NULL;
  END IF;
  IF why !~ '^[a-z_]{1,32}$' THEN
    why := NULL;
  END IF;

  -- Show a value only in the form its own field uses. Everything else, and
  -- every value of a worker's row, is left out.
  leaf := pg_catalog.regexp_replace(field, '^lines\.[0-9]+\.', '');
  shown := CASE
    WHEN raw IS NULL OR k = 'worker' THEN NULL
    WHEN NOT from_file AND leaf NOT IN ('kind', 'restriction_class', 'type') THEN NULL
    WHEN leaf IN ('kind', 'restriction_class', 'type') AND raw ~ '^[A-Za-z_]{1,24}$' THEN raw
    WHEN leaf IN ('source', 'external_id') AND raw ~ slug THEN raw
    WHEN leaf = 'legal_entity_id' AND raw ~ ('^' || uuid_text || '$') THEN raw
    WHEN leaf IN ('donor_ref', 'target_ref') AND raw ~ reference THEN raw
    WHEN leaf = 'currency' AND raw ~ '^[A-Za-z]{3}$' THEN raw
    WHEN leaf = 'amount' AND raw ~ '^-?[0-9.,]{1,20}$'
     AND pg_catalog.length(pg_catalog.regexp_replace(raw, '[^0-9]', '', 'g')) <= 12 THEN raw
    WHEN leaf = 'gift_date'
     AND raw ~ '^[0-9]{1,4}[-/.][0-9]{1,2}[-/.][0-9]{1,4}([T ][0-9:.]{0,12}Z?)?$' THEN raw
  END;

  IF field IS NULL AND why IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'field', field,
    'reason', why,
    'value', shown,
    'total', CASE WHEN total <= 999999999999 THEN total::text END
  ));
EXCEPTION WHEN data_exception THEN
  -- An explanation must never stop the check itself.
  RETURN NULL;
END;
$$;

ALTER FUNCTION tenant_guard.import_gift_date_in_future(UUID, UUID, DATE) OWNER TO postgres;
ALTER FUNCTION tenant_guard.describe_import_rejection(UUID, UUID, BIGINT, TEXT, TEXT, JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_gift_date_in_future(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION tenant_guard.describe_import_rejection(UUID, UUID, BIGINT, TEXT, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.import_gift_date_in_future(UUID, UUID, DATE) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.describe_import_rejection(UUID, UUID, BIGINT, TEXT, TEXT, JSONB, JSONB) TO tenant_guard;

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
  v_detail JSONB;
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

        -- The same gift checked again stays unchanged, whatever its date.
        IF v_kind = 'gift' AND NOT v_is_repeat
           AND tenant_guard.import_gift_date_in_future(
                 p_tenant_id, (v_payload->>'legal_entity_id')::uuid, (v_payload->>'gift_date')::date) THEN
          v_code := 'gift_date_in_future';
          v_kind := NULL;
          v_external_id := NULL;
          v_payload := NULL;
        END IF;
      END IF;
    END IF;

    v_detail := CASE WHEN v_code IS NOT NULL THEN tenant_guard.describe_import_rejection(
      p_tenant_id, p_batch_id, v_row_no, v_batch.source, v_code, v_row_input, v_item.val->'detail') END;

    INSERT INTO private.import_rows (
      tenant_id,
      batch_id,
      row_no,
      kind,
      external_id,
      payload,
      row_hash,
      code,
      detail
    )
    VALUES (
      p_tenant_id,
      p_batch_id,
      v_row_no,
      v_kind,
      v_external_id,
      v_payload,
      v_row_hash,
      v_code,
      v_detail
    );

    IF v_code IS NOT NULL THEN
      v_rejected := v_rejected + 1;
      v_body_hash := pg_catalog.sha256(pg_catalog.convert_to('reject:' || v_code, 'UTF8'));
    ELSE
      v_body_hash := pg_catalog.sha256(pg_catalog.convert_to(v_payload::text, 'UTF8'));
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
  v_entities JSONB;
  v_reversal JSONB;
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
             pg_catalog.jsonb_build_object('row_no', err.row_no, 'code', err.code, 'detail', err.detail)
             ORDER BY err.row_no ASC
           ),
           '[]'::jsonb
         )
    INTO v_errors
    FROM (
      SELECT r.row_no, r.code, r.detail
        FROM private.import_rows AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.batch_id = p_batch_id
         AND r.code IS NOT NULL
         AND r.row_no > v_after
       ORDER BY r.row_no ASC
       LIMIT 50
    ) AS err;

  SELECT COALESCE(pg_catalog.jsonb_object_agg(e.id::text, e.name), '{}'::jsonb)
    INTO v_entities
    FROM public.legal_entities AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.id::text IN (
       SELECT pg_catalog.split_part(t.key, '/', 1)
         FROM pg_catalog.jsonb_object_keys(COALESCE(v_batch.expected->'totals', '{}'::jsonb)) AS t(key)
     );

  IF v_batch.reverse_started_at IS NOT NULL THEN
    SELECT pg_catalog.jsonb_build_object(
             'people_archived', pg_catalog.count(*) FILTER (WHERE o.result = 'archived'),
             'people_kept', pg_catalog.count(*) FILTER (WHERE o.result = 'skipped'),
             'gifts_stay', NULL,
             'funds_stay', NULL
           )
      INTO v_reversal
      FROM private.import_outcomes AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.batch_id = p_batch_id
       AND o.phase = 'reverse';

    -- A binding belongs to the import that first brought the record in.
    IF v_batch.state IN ('reversed', 'stopped') THEN
      SELECT v_reversal || pg_catalog.jsonb_build_object(
               'gifts_stay', pg_catalog.count(*) FILTER (WHERE b.kind = 'gift'),
               'funds_stay', pg_catalog.count(*) FILTER (WHERE b.kind = 'fund')
             )
        INTO v_reversal
        FROM private.import_bindings AS b
       WHERE b.tenant_id = p_tenant_id
         AND b.batch_id = p_batch_id;
    END IF;
  END IF;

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
      AND v_batch.problem IS NOT DISTINCT FROM 'expired',
    'source', v_batch.source,
    'created_at', v_batch.created_at,
    'legal_entities', v_entities,
    'reversal', v_reversal
  );
END;
$$;

COMMIT;
