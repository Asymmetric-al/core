-- AL-1144: refuse an entity outside the assignment before taking its lock.
-- Repeat the check after waiting in case authority changed. The reader already
-- searches without accents since 20270357366585 and stays unchanged.
-- Recovery. One transaction. A second run stops before replacing the writer
-- with P0001 and changes nothing. Check for the assignment test on both sides
-- of the advisory lock before marking applied.
-- SELECT prosrc LIKE '%assignment_legal_entities%field_accounts:%assignment_legal_entities%'
-- FROM pg_catalog.pg_proc WHERE pronamespace = 'tenant_guard'::regnamespace
-- AND proname = 'set_field_support_source';
-- Down: rollback_20270357366786_al1144_support_source_scope.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure(
         'tenant_guard.set_field_support_source(uuid,uuid,uuid,jsonb,uuid,uuid)')
       AND p.prosrc LIKE '%assignment_legal_entities%field_accounts:%assignment_legal_entities%'
  ) THEN
    RAISE EXCEPTION 'tenant_guard.set_field_support_source already checks legal entity scope before its lock'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_field_support_source(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_support_assignment_id UUID,
  p_sources JSONB,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_well_formed BOOLEAN;
  v_count INTEGER;
  v_replayed BOOLEAN;
  v_exact BOOLEAN;
  v_source RECORD;
  v_stale BOOLEAN;
  v_unchanged BOOLEAN;
  v_constraint TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_assignments');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_well_formed := p_command_id IS NOT NULL
    AND p_correlation_id IS NOT NULL
    AND pg_catalog.jsonb_typeof(p_sources) IS NOT DISTINCT FROM 'array';

  IF v_well_formed THEN
    v_count := pg_catalog.jsonb_array_length(p_sources);
    v_well_formed := v_count BETWEEN 1 AND 200;
  END IF;

  IF v_well_formed THEN
    SELECT pg_catalog.bool_and(
             CASE WHEN pg_catalog.jsonb_typeof(c.entry) = 'object'
               THEN c.entry - 'kind' - 'id' - 'version' = '{}'::JSONB
                    AND c.entry ->> 'kind' IN ('fund', 'missionary')
                    AND pg_catalog.jsonb_typeof(c.entry -> 'id') = 'string'
                    AND pg_catalog.pg_input_is_valid(c.entry ->> 'id', 'uuid')
                    AND pg_catalog.jsonb_typeof(c.entry -> 'version') = 'number'
                    AND c.entry ->> 'version' ~ '^[0-9]{1,15}$'
             END IS TRUE)
      INTO v_well_formed
      FROM pg_catalog.jsonb_array_elements(p_sources) AS c(entry);
  END IF;

  IF v_well_formed THEN
    SELECT pg_catalog.count(DISTINCT c.id) = v_count
      INTO v_well_formed
      FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT);
  END IF;

  IF NOT v_well_formed THEN
    RAISE EXCEPTION 'field_support_source_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_assignments');

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || COALESCE(p_legal_entity_id::TEXT, ''), 0)
  );

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE
     OR (p_support_assignment_id IS NOT NULL AND NOT EXISTS (
       SELECT 1
         FROM private.field_support_assignments AS a
        WHERE a.tenant_id = v_ctx.tenant_id
          AND a.legal_entity_id = p_legal_entity_id
          AND a.id = p_support_assignment_id
     ))
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
        WHERE CASE c.kind
                WHEN 'fund' THEN NOT EXISTS (
                  SELECT 1 FROM public.funds AS f
                   WHERE f.tenant_id = v_ctx.tenant_id
                     AND f.legal_entity_id = p_legal_entity_id
                     AND f.id = c.id
                     AND NOT f.is_reserved_fee_cover)
                ELSE NOT EXISTS (
                  SELECT 1 FROM public.missionaries AS m
                   WHERE m.tenant_id = v_ctx.tenant_id
                     AND m.legal_entity_id = p_legal_entity_id
                     AND m.id = c.id)
              END
     ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  FOR v_source IN
    SELECT c.id
      FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
     ORDER BY c.id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('field_support_source:' || v_source.id::TEXT, 0));
  END LOOP;

  SELECT pg_catalog.count(*) > 0,
         pg_catalog.count(*) = v_count AND pg_catalog.bool_and((
           s.recorded_by = v_ctx.actor_id
           AND s.legal_entity_id = p_legal_entity_id
           AND s.support_assignment_id IS NOT DISTINCT FROM p_support_assignment_id
           AND EXISTS (
             SELECT 1
               FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
              WHERE c.kind = s.target_kind
                AND c.id = COALESCE(s.fund_id, s.missionary_id)
                AND c.version = s.version - 1)
         ) IS TRUE)
    INTO v_replayed, v_exact
    FROM private.field_support_sources AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.command_id = p_command_id;

  IF v_replayed AND NOT v_exact THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  ELSIF v_replayed THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'legal_entity_id', p_legal_entity_id,
      'support_assignment_id', p_support_assignment_id,
      'changed', v_count
    );
  END IF;

  SELECT pg_catalog.bool_or(c.version <> COALESCE(l.version, 0)),
         pg_catalog.bool_or(l.support_assignment_id IS NOT DISTINCT FROM p_support_assignment_id)
    INTO v_stale, v_unchanged
    FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
    LEFT JOIN LATERAL private.field_support_target_link(
      v_ctx.tenant_id, c.kind, c.id, 'infinity') AS l ON TRUE;

  IF v_stale THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_unchanged THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'nothing_changed');
  END IF;

  SELECT GREATEST(
           pg_catalog.clock_timestamp(),
           pg_catalog.max(l.recorded_at) + INTERVAL '1 microsecond')
    INTO v_now
    FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT)
    CROSS JOIN LATERAL private.field_support_target_link(
      v_ctx.tenant_id, c.kind, c.id, 'infinity') AS l;

  BEGIN
    INSERT INTO private.field_support_sources (
      tenant_id, legal_entity_id, target_kind, fund_id, missionary_id, version,
      support_assignment_id, effective_from, recorded_at, recorded_by,
      recorded_by_assignment_id, command_id, command_line
    )
    SELECT v_ctx.tenant_id, p_legal_entity_id, c.kind,
           CASE WHEN c.kind = 'fund' THEN c.id END,
           CASE WHEN c.kind = 'missionary' THEN c.id END,
           c.version + 1, p_support_assignment_id,
           CASE WHEN c.version = 0 THEN '-infinity'::TIMESTAMPTZ ELSE v_now END,
           v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id,
           pg_catalog.row_number() OVER (ORDER BY c.id)
      FROM pg_catalog.jsonb_to_recordset(p_sources) AS c(kind TEXT, id UUID, version BIGINT);
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint <> 'field_support_sources_command_key' THEN
      RAISE;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  SELECT v_ctx.tenant_id, v_ctx.actor_id, 'field_support_source_set',
         s.target_kind, COALESCE(s.fund_id, s.missionary_id)::TEXT,
         pg_catalog.jsonb_build_object(
           'assignment_id', v_ctx.assignment_id,
           'legal_entity_id', p_legal_entity_id,
           'support_assignment_id', s.support_assignment_id,
           'version', s.version,
           'command_id', p_command_id,
           'correlation_id', p_correlation_id
         )
    FROM private.field_support_sources AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.command_id = p_command_id
   ORDER BY s.command_line;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'legal_entity_id', p_legal_entity_id,
    'support_assignment_id', p_support_assignment_id,
    'changed', v_count
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
