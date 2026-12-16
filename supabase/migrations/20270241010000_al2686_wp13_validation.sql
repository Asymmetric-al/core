-- AL-2686 / AL-2671. Validate one staged import row in the tenant of the
-- locked batch. The caller owns assignment proof, sequencing and sealing.
-- Expand only. The previous app can run throughout. No activation or writes
-- to owner records. Only the guard can call this invoker.
-- A gift and each of its lines hold at most 15 digits of minor units, the
-- most the commit posts, so the dry run never accepts a row apply refuses.
--
-- Locks: the partial indexes take ShareLock on private.import_rows, which
-- has no producer while imports are disabled. CREATE POLICY briefly takes
-- AccessExclusiveLock on external_identifiers. Bound the wait to five seconds.
--
-- Read-only check:
-- Check begins
-- SELECT to_regclass('private.import_rows_email_idx') IS NOT NULL
--    AND to_regclass('private.import_rows_order_idx') IS NOT NULL
--    AND has_function_privilege('tenant_guard', 'tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)', 'EXECUTE')
--    AND NOT has_function_privilege('service_role', 'tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)', 'EXECUTE')
--    AND position('invalid_allocation' in pg_get_functiondef('tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)'::regprocedure)) > 0;
-- Check ends
-- Expected: true.
--
-- Roll back the app first, disable new starts and drain workers. Retain all
-- sealed data and bindings. Only before any later owner depends on the grants:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- CREATE OR REPLACE FUNCTION tenant_guard.validate_import_row(
--   p_tenant_id UUID, p_batch_id UUID, p_row_no BIGINT, p_input JSONB
-- ) RETURNS JSONB LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
-- SET search_path = '' AS $$
-- BEGIN
--   RAISE EXCEPTION 'validate_import_row_not_implemented' USING ERRCODE = '0A000';
-- END;
-- $$;
-- DROP INDEX private.import_rows_email_idx;
-- DROP INDEX private.import_rows_order_idx;
-- DROP POLICY import_identifier_read ON public.external_identifiers;
-- REVOKE SELECT (tenant_id, source, external_id, target_type, target_id) ON public.external_identifiers FROM tenant_guard;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX import_rows_order_idx ON private.import_rows (tenant_id, batch_id, row_no DESC)
  WHERE code IS NULL;
CREATE INDEX import_rows_email_idx ON private.import_rows
  (tenant_id, batch_id, public.normalize_email(payload->>'email'))
  WHERE code IS NULL AND kind = 'donor';

GRANT SELECT (tenant_id, source, external_id, target_type, target_id)
  ON public.external_identifiers TO tenant_guard;
CREATE POLICY import_identifier_read ON public.external_identifiers
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE OR REPLACE FUNCTION tenant_guard.validate_import_row(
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
DECLARE
  kinds CONSTANT TEXT[] := ARRAY['worker','fund','donor','gift'];
  slug CONSTANT TEXT := '^[A-Za-z0-9_-]{1,100}$';
  uuid_pattern CONSTANT TEXT := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
  amount_pattern CONSTANT TEXT := '^[1-9][0-9]{0,14}$';
  src TEXT;
  k TEXT := p_input->>'kind';
  ext TEXT := p_input->>'external_id';
  hash TEXT := encode(sha256(convert_to(p_input::text, 'UTF8')), 'hex');
  payload JSONB := p_input;
  allowed TEXT[];
  previous TEXT;
  binding private.import_bindings%ROWTYPE;
  ident RECORD;
  target UUID;
  entity UUID;
  target_entity UUID;
  name_key TEXT := CASE WHEN k = 'worker' THEN 'legal_name' ELSE 'name' END;
  normalized_name TEXT;
  normalized_alias TEXT;
  level_name TEXT;
  email_key TEXT;
  line JSONB;
  lines JSONB := '[]';
  pos INTEGER;
  ref TEXT;
  ref_kind TEXT;
  ref_id UUID;
  ref_party UUID;
  staged JSONB;
  v_donor_id UUID;
  total NUMERIC := 0;
  problem TEXT;
BEGIN
  SELECT b.source INTO STRICT src FROM private.import_batches b
   WHERE b.tenant_id = p_tenant_id AND b.id = p_batch_id AND b.state = 'validating';

  <<validate>>
  BEGIN
    allowed := ARRAY['kind','source','external_id'] || CASE k
      WHEN 'worker' THEN ARRAY['legal_name','alias','security_level','legal_entity_id']
      WHEN 'fund' THEN ARRAY['name','restriction_class','legal_entity_id']
      WHEN 'donor' THEN ARRAY['name','email']
      WHEN 'gift' THEN ARRAY['donor_ref','gift_date','currency','amount','is_anonymous','lines']
    END;
    IF k IS NULL OR NOT k = ANY(kinds)
       OR jsonb_typeof(p_input->'source') IS DISTINCT FROM 'string'
       OR p_input->>'source' IS DISTINCT FROM src
       OR jsonb_typeof(p_input->'external_id') IS DISTINCT FROM 'string'
       OR ext !~ slug OR p_input - allowed <> '{}'::jsonb THEN
      problem := 'invalid_row';
      EXIT validate;
    END IF;

    SELECT r.kind INTO previous FROM private.import_rows r
     WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id
       AND r.row_no < p_row_no AND r.code IS NULL
     ORDER BY r.row_no DESC LIMIT 1;
    IF array_position(kinds, previous) > array_position(kinds, k) THEN
      problem := 'wrong_order';
      EXIT validate;
    END IF;
    IF EXISTS (SELECT FROM private.import_rows r WHERE r.tenant_id = p_tenant_id
        AND r.batch_id = p_batch_id AND r.code IS NULL AND r.external_id = ext) THEN
      problem := 'duplicate_id';
      EXIT validate;
    END IF;

    SELECT ib.* INTO binding FROM private.import_bindings ib
     WHERE ib.tenant_id = p_tenant_id AND ib.source = src AND ib.external_id = ext;
    IF FOUND AND (binding.kind <> k OR binding.row_hash <> hash OR binding.archived_at IS NOT NULL) THEN
      problem := 'binding_conflict';
      EXIT validate;
    END IF;
    SELECT e.target_type, e.target_id INTO ident FROM public.external_identifiers e
     WHERE e.tenant_id = p_tenant_id AND e.source = src AND e.external_id = ext;
    IF FOUND AND (ident.target_id IS DISTINCT FROM binding.target_id OR
       ident.target_type <> CASE WHEN k = 'worker' THEN 'missionary' ELSE k END) THEN
      problem := 'identifier_conflict';
      EXIT validate;
    END IF;
    target := coalesce(binding.target_id, gen_random_uuid());

    IF k <> 'gift' THEN
      IF jsonb_typeof(p_input->name_key) IS DISTINCT FROM 'string' THEN
        problem := 'invalid_name';
        EXIT validate;
      END IF;
      IF k = 'fund' THEN
        BEGIN
          normalized_name := private.normalize_fund_text(p_input->>'name');
        EXCEPTION WHEN invalid_parameter_value THEN
          problem := 'fund_text_invalid_characters';
          EXIT validate;
        END;
        IF char_length(normalized_name) NOT BETWEEN 1 AND 160
           OR private.normalize_safety_text(normalized_name) IS NULL THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);
        IF normalized_name IS NULL OR char_length(normalized_name) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      END IF;
    END IF;
    IF k IN ('worker','fund') THEN
      -- An exact repeat with no explicit entity inherits it from the live target below.
      IF binding.target_id IS NULL OR p_input->>'legal_entity_id' IS NOT NULL THEN
        IF p_input->>'legal_entity_id' IS NULL THEN
          SELECT (array_agg(e.id))[1] INTO entity FROM public.legal_entities e
           WHERE e.tenant_id = p_tenant_id HAVING count(*) = 1;
        ELSIF p_input->>'legal_entity_id' ~ uuid_pattern THEN
          SELECT e.id INTO entity FROM public.legal_entities e
           WHERE e.tenant_id = p_tenant_id AND e.id = (p_input->>'legal_entity_id')::uuid;
        END IF;
        IF entity IS NULL THEN
          problem := 'invalid_entity';
          EXIT validate;
        END IF;
      END IF;
      IF k = 'worker' THEN
        level_name := coalesce(p_input->>'security_level', 'standard');
        IF level_name NOT IN ('standard','sensitive','restricted','high_risk')
           OR jsonb_typeof(p_input->'alias') NOT IN ('string','null') THEN
          problem := 'invalid_worker';
          EXIT validate;
        END IF;
        normalized_alias := private.normalize_safety_text(p_input->>'alias');
        IF char_length(normalized_alias) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
        IF level_name IN ('restricted','high_risk') AND (
           normalized_alias IS NULL OR
           lower(private.normalize_safety_text(pg_catalog.normalize(normalized_alias,'NFKC'))) =
           lower(private.normalize_safety_text(pg_catalog.normalize(normalized_name,'NFKC')))) THEN
          problem := 'distinct_alias_required';
          EXIT validate;
        END IF;
        payload := payload || jsonb_build_object('security_level',level_name,
          'security_level_source',CASE WHEN p_input->>'security_level' IS NULL THEN 'unreviewed_default' ELSE 'manual' END);
      ELSIF coalesce(p_input->>'restriction_class','') NOT IN ('unrestricted','purpose_restricted') THEN
        problem := 'invalid_restriction';
        EXIT validate;
      END IF;
    ELSIF k = 'donor' AND p_input->>'email' IS NOT NULL THEN
      email_key := public.normalize_email(p_input->>'email');
      IF jsonb_typeof(p_input->'email') <> 'string' OR email_key IS NULL OR octet_length(email_key) > 254
         OR email_key !~ '^[^[:space:]@]+@[^[:space:]@]+$' THEN
        problem := 'invalid_email';
        EXIT validate;
      END IF;
      IF EXISTS (SELECT FROM private.import_rows r
          WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id AND r.code IS NULL
            AND r.kind = 'donor' AND public.normalize_email(r.payload->>'email') = email_key)
         OR EXISTS (SELECT FROM public.donors d WHERE d.tenant_id = p_tenant_id
              AND d.email_normalized = email_key AND d.id IS DISTINCT FROM binding.target_id) THEN
        problem := 'email_conflict';
        EXIT validate;
      END IF;
    END IF;
    IF k = 'gift' THEN
      IF jsonb_typeof(p_input->'amount') IS DISTINCT FROM 'string'
         OR p_input->>'amount' !~ amount_pattern
         OR jsonb_typeof(p_input->'is_anonymous') IS DISTINCT FROM 'boolean'
         OR coalesce(p_input->>'currency','') !~ '^[a-z]{3}$'
         OR coalesce(p_input->>'gift_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         OR NOT pg_input_is_valid(p_input->>'gift_date','date')
         OR jsonb_typeof(p_input->'lines') IS DISTINCT FROM 'array' THEN
        problem := 'invalid_gift';
        EXIT validate;
      END IF;
      IF jsonb_array_length(p_input->'lines') NOT BETWEEN 1 AND 20 THEN
        problem := 'invalid_gift';
        EXIT validate;
      END IF;
    END IF;

    -- Position zero is the donor. Reuse the same live-target checks for
    -- repeats of an owner row, even when no gift references that owner.
    IF k = 'gift' OR binding.target_id IS NOT NULL THEN
      FOR pos IN 0..coalesce(jsonb_array_length(p_input->'lines'),0) LOOP
        ref_party := NULL;
        target_entity := NULL;
        staged := NULL;
        IF k <> 'gift' THEN
          ref_kind := k;
          ref_id := binding.target_id;
          ref_party := binding.party_id;
        ELSE
          IF pos = 0 THEN
            ref_kind := 'donor';
            ref := p_input->>'donor_ref';
          ELSE
            line := p_input->'lines'->(pos-1);
            IF jsonb_typeof(line) IS DISTINCT FROM 'object' THEN
              problem := 'invalid_allocation';
              EXIT validate;
            END IF;
            ref_kind := line->>'kind';
            ref := line->>'target_ref';
            IF coalesce(ref_kind,'') NOT IN ('worker','fund')
               OR line - ARRAY['kind','target_ref','amount'] <> '{}'::jsonb
               OR jsonb_typeof(line->'amount') IS DISTINCT FROM 'string'
               OR line->>'amount' !~ amount_pattern THEN
              problem := 'invalid_allocation';
              EXIT validate;
            END IF;
            total := total + (line->>'amount')::numeric;
          END IF;
          IF left(ref,4) = 'ext:' AND substr(ref,5) ~ slug THEN
            SELECT r.payload INTO staged FROM private.import_rows r
             WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id
               AND r.external_id = substr(ref,5) AND r.code IS NULL
               AND r.kind = ref_kind AND r.row_no < p_row_no;
            -- Only a new staged owner can be used without a live target.
            IF FOUND AND NOT EXISTS (
              SELECT FROM private.import_bindings ib
               WHERE ib.tenant_id = p_tenant_id AND ib.source = src
                 AND ib.external_id = substr(ref,5)
            ) THEN
              ref_id := (staged->>'id')::uuid;
              target_entity := (staged->>'legal_entity_id')::uuid;
            ELSE
              SELECT ib.target_id, ib.party_id INTO ref_id, ref_party
                FROM private.import_bindings ib
               WHERE ib.tenant_id = p_tenant_id AND ib.source = src
                 AND ib.external_id = substr(ref,5) AND ib.kind = ref_kind
                 AND ib.archived_at IS NULL
                 AND (staged IS NULL OR ib.target_id = (staged->>'id')::uuid)
                 AND NOT EXISTS (SELECT FROM public.external_identifiers e
                   WHERE e.tenant_id = p_tenant_id AND e.source = src
                     AND e.external_id = ib.external_id AND (e.target_id <> ib.target_id
                       OR e.target_type <> CASE WHEN ref_kind = 'worker' THEN 'missionary' ELSE ref_kind END));
              staged := NULL;
            END IF;
          ELSIF left(ref,5) = 'core:' AND substr(ref,6) ~ uuid_pattern THEN
            ref_id := substr(ref,6)::uuid;
          ELSE
            problem := 'invalid_reference';
            EXIT validate;
          END IF;
        END IF;

        IF staged IS NULL THEN
          IF ref_kind = 'donor' THEN
            SELECT d.id INTO ref_id FROM public.donors d
              JOIN public.parties p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
             WHERE d.tenant_id = p_tenant_id AND d.id = ref_id AND d.status = 'active'
               AND (ref_party IS NULL OR p.id = ref_party) AND p.import_archived_at IS NULL;
          ELSIF ref_kind = 'worker' THEN
            SELECT m.id, m.legal_entity_id INTO ref_id, target_entity FROM public.missionaries m
              JOIN public.parties p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
             WHERE m.tenant_id = p_tenant_id AND m.id = ref_id
               AND (ref_party IS NULL OR p.id = ref_party) AND p.import_archived_at IS NULL;
          ELSE
            SELECT f.id, f.legal_entity_id INTO ref_id, target_entity FROM public.funds f
             WHERE f.tenant_id = p_tenant_id AND f.id = ref_id AND f.is_active
               AND NOT f.is_reserved_fee_cover AND f.system_purpose IS NULL;
          END IF;
        END IF;
        IF ref_id IS NULL THEN
          problem := 'target_unavailable';
          EXIT validate;
        END IF;
        IF ref_kind = 'donor' THEN
          v_donor_id := ref_id;
        ELSE
          entity := coalesce(entity,target_entity);
          IF target_entity IS NULL OR target_entity <> entity THEN
            problem := 'entity_mismatch';
            EXIT validate;
          END IF;
          IF k = 'gift' THEN
            lines := lines || jsonb_build_array(line || jsonb_build_object('target_ref',ref_id));
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF k IN ('worker','fund') THEN
      payload := payload || jsonb_build_object('legal_entity_id',entity);
    ELSIF k = 'gift' THEN
      IF total <> (p_input->>'amount')::numeric THEN
        problem := 'allocation_sum';
        EXIT validate;
      END IF;
      IF NOT EXISTS (SELECT FROM public.legal_entities e
          WHERE e.tenant_id = p_tenant_id AND e.id = entity AND e.currency = p_input->>'currency') THEN
        problem := 'currency_mismatch';
        EXIT validate;
      END IF;
      IF binding.target_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.posted_gifts g
         WHERE g.tenant_id = p_tenant_id AND g.id = target AND g.posting_kind = 'import'
           AND g.legal_entity_id = entity AND g.donor_id = v_donor_id
           AND g.source_occurrence_key = src || ':' || ext
           AND (SELECT jsonb_agg(jsonb_build_object(
                       'kind',CASE WHEN l.missionary_id IS NULL THEN 'fund' ELSE 'worker' END,
                       'target_ref',coalesce(l.missionary_id,l.fund_id),'amount',l.amount::text)
                       ORDER BY l.line_number)
                  FROM public.posted_gift_lines l
                 WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id) = lines
      ) THEN
        problem := 'binding_conflict';
        EXIT validate;
      END IF;
      payload := payload || jsonb_build_object('donor_ref',v_donor_id,'lines',lines,'legal_entity_id',entity);
    END IF;
  END validate;

  IF problem IS NOT NULL THEN
    RETURN jsonb_build_object('kind',NULL,'external_id',NULL,'payload',NULL,'row_hash',hash,'code',problem);
  END IF;
  RETURN jsonb_build_object('kind',k,'external_id',ext,'payload',payload || jsonb_build_object('id',target),
                            'row_hash',hash,'code',NULL);
END;
$$;

COMMIT;
