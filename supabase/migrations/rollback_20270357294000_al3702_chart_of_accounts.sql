-- Rollback of 20270357294000_al3702_chart_of_accounts.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that calls these functions is rolled back. It
-- refuses while any account, request about one or designation exists, while a preparation carries a
-- chart, and while a policy version holds choices for Native books. It restores the
-- six functions of 20270357110000 and 20270277030000 that the migration replaced.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_native_preparations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE private.accounting_policy_versions IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE private.accounting_accounts IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_account_commands IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_board_designations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_accounts)
     OR EXISTS (SELECT 1 FROM private.accounting_account_commands)
     OR EXISTS (SELECT 1 FROM private.accounting_board_designations)
     OR EXISTS (
       SELECT 1 FROM private.accounting_native_preparations AS p
        WHERE pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'chart'))
     OR EXISTS (
       SELECT 1 FROM private.accounting_policy_versions AS v
        WHERE pg_catalog.jsonb_exists(v.content::JSONB -> 'choices', 'native_books')) THEN
    RAISE EXCEPTION 'the chart of accounts holds rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.record_board_designation(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, TEXT, DATE, TEXT, UUID, UUID);
DROP FUNCTION public.change_accounting_account(UUID, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.read_accounting_chart(UUID, UUID);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_board_designation(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, TEXT, DATE, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.change_accounting_account(UUID, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_chart(UUID, UUID);

CREATE OR REPLACE FUNCTION tenant_guard.approve_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
  p_reason TEXT,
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
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_open private.accounting_native_preparations;
  v_decision private.accounting_native_decisions;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_preparation IS NULL
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_decision
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_decision.decided_by = v_ctx.actor_id
        AND v_decision.legal_entity_id = v_entity
        AND v_decision.preparation = p_preparation
        AND v_decision.outcome = 'approved'
        AND v_decision.reason = v_reason
        AND v_decision.content_sha256 = p_content_sha256
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_decision.preparation
    );
  END IF;

  SELECT * INTO v_open
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_native_decisions AS d
        WHERE d.tenant_id = p.tenant_id
          AND d.legal_entity_id = p.legal_entity_id
          AND d.preparation = p.preparation
     );

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF v_open.content_sha256 <> p_content_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_ctx.tenant_id::TEXT, 2896)
  );

  v_problem := (private.native_books_waiting_for(
    v_ctx.tenant_id, v_entity, p_preparation, v_ctx.actor_id))[1];

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
    tenant_id, legal_entity_id, preparation, outcome, content_sha256, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_preparation, 'approved', v_open.content_sha256, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO private.accounting_destinations (
    tenant_id, legal_entity_id, sequence, kind, effective_from,
    native_preparation, native_outcome
  )
  VALUES (
    v_ctx.tenant_id, v_entity, 1, 'core_ledger', v_now, p_preparation, 'approved'
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_approved', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_preparation,
      'content_sha256', v_open.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_preparation
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_policy(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_policy private.accounting_policy_versions;
  v_choices JSONB;
  v_content TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, p_source_family);

  v_choices := COALESCE(
    p_choices,
    (SELECT pg_catalog.jsonb_object_agg(
              k.choice,
              CASE WHEN v_policy.content::JSONB #>> ARRAY['choices', k.choice] = ANY (k.answers)
                THEN v_policy.content::JSONB #>> ARRAY['choices', k.choice]
                ELSE k.starting_answer
              END)
       FROM private.accounting_policy_choices() AS k
      WHERE k.source_family = p_source_family),
    '{}'::JSONB
  );

  SELECT c.content, c.problem
    INTO v_content, v_problem
    FROM private.accounting_policy_content(p_source_family, p_contract_version, v_choices) AS c;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'version', COALESCE(v_policy.version, 0),
    'proposed', pg_catalog.jsonb_build_object(
      'content', v_content::JSONB,
      'content_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex')
    ),
    'versions', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'version', v.version,
                 'content', v.content::JSONB,
                 'content_sha256', v.content_sha256,
                 'reason', v.reason,
                 'effective_from', v.effective_from,
                 'confirmed_at', v.confirmed_at,
                 'confirmed_by_name', NULLIF(
                   private.profile_display_name(v.confirmed_by), v.confirmed_by::TEXT)
               ) ORDER BY v.version DESC
             ), '[]'::JSONB)
        FROM private.accounting_policy_versions AS v
       WHERE v.tenant_id = v_ctx.tenant_id
         AND v.legal_entity_id = v_entity
         AND v.source_family = p_source_family
         AND v.version <= COALESCE(v_policy.version, 0)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_accounting_policy(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  p_expected_version BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
  p_reason TEXT,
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
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_entity UUID;
  v_problem TEXT;
  v_policy private.accounting_policy_versions;
  v_version BIGINT;
  v_content TEXT;
  v_digest TEXT;
  v_reason TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.confirm_policy');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_version IS NULL
     OR p_expected_version < 0
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_policy_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;
  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('accounting.confirm_policy' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_policy
    FROM private.accounting_policy_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.command_id = p_command_id;

  IF FOUND THEN
    IF (v_policy.confirmed_by = v_ctx.actor_id
        AND v_policy.legal_entity_id = v_entity
        AND v_policy.source_family = p_source_family
        AND v_policy.contract_version = p_contract_version
        AND v_policy.content::JSONB -> 'choices' = p_choices
        AND v_policy.content_sha256 = p_content_sha256
        AND v_policy.replaces_version = p_expected_version
        AND v_policy.reason IS NOT DISTINCT FROM v_reason
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'version', v_policy.version,
      'content_sha256', v_policy.content_sha256,
      'effective_from', v_policy.effective_from
    );
  END IF;

  SELECT c.content, c.problem
    INTO v_content, v_problem
    FROM private.accounting_policy_content(p_source_family, p_contract_version, p_choices) AS c;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex');

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, p_source_family);
  v_version := COALESCE(v_policy.version, 0);

  IF p_expected_version <> v_version OR p_content_sha256 <> v_digest THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'version', v_version);
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_version > 0 AND v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF v_version = 0 AND v_reason IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_not_expected');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_policy.effective_from + INTERVAL '1 microsecond'
  );

  INSERT INTO private.accounting_policy_versions (
    tenant_id, legal_entity_id, source_family, version, replaces_version,
    contract_version, rules_version, content, content_sha256, reason,
    effective_from, confirmed_at, confirmed_by, confirmed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_source_family, v_version + 1, v_version,
    p_contract_version, (v_content::JSONB ->> 'rules_version')::INTEGER, v_content, v_digest,
    v_reason, v_now, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'accounting_policy_confirmed',
    'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'source_family', p_source_family,
      'version', v_version + 1,
      'content_sha256', v_digest,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'version', v_version + 1,
    'content_sha256', v_digest,
    'effective_from', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.native_books_opening(
  p_legal_entity_id UUID,
  p_answers JSONB,
  OUT content TEXT,
  OUT opening_date DATE,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_month INTEGER;
BEGIN
  IF (pg_catalog.jsonb_typeof(p_answers) = 'object') IS NOT TRUE
     OR (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
           FROM pg_catalog.jsonb_object_keys(p_answers) AS k(name)
        ) IS DISTINCT FROM ARRAY[
          'basis', 'currency', 'field_offices', 'fiscal_year_first_month',
          'foreign_items', 'opening_date', 'outside_books'
        ]
     OR (p_answers -> 'outside_books' IN ('"none"', '"exist"')
         AND p_answers -> 'basis' IN ('"accrual"', '"other"')
         AND p_answers -> 'currency' IN ('"usd"', '"other"')
         AND p_answers -> 'foreign_items' IN ('"none"', '"exist"')
         AND p_answers -> 'field_offices' IN ('"none"', '"all_usd"', '"not_confirmed"')
         AND p_answers ->> 'fiscal_year_first_month' ~ '^([1-9]|1[0-2])$'
         AND pg_catalog.jsonb_typeof(p_answers -> 'fiscal_year_first_month') = 'number'
         AND pg_catalog.jsonb_typeof(p_answers -> 'opening_date') = 'string'
         AND p_answers ->> 'opening_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND pg_catalog.pg_input_is_valid(p_answers ->> 'opening_date', 'date')) IS NOT TRUE
  THEN
    problem := 'answers_malformed';
    RETURN;
  END IF;

  problem := CASE
    WHEN p_answers ->> 'outside_books' = 'exist' THEN 'existing_books'
    WHEN p_answers ->> 'basis' = 'other' THEN 'basis_not_accrual'
    WHEN p_answers ->> 'currency' = 'other' THEN 'currency_not_usd'
    WHEN p_answers ->> 'foreign_items' = 'exist' THEN 'foreign_items'
    WHEN p_answers ->> 'field_offices' = 'not_confirmed' THEN 'field_office_not_confirmed'
  END;

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  v_month := (p_answers ->> 'fiscal_year_first_month')::INTEGER;
  opening_date := (p_answers ->> 'opening_date')::DATE;

  IF EXTRACT(DAY FROM opening_date) <> 1 OR EXTRACT(MONTH FROM opening_date) <> v_month THEN
    problem := 'opening_date_not_fiscal_year_start';
    RETURN;
  END IF;

  content := pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'legal_entity_id', p_legal_entity_id,
    'path', 'from_nothing',
    'opening', 'zero',
    'answers', p_answers,
    'earlier_activity', pg_catalog.jsonb_build_object(
      'gifts', 'none', 'deposits', 'none', 'field_accounts', 'none',
      'releases', 'none', 'books', 'none'
    ),
    'limits', pg_catalog.jsonb_build_array(
      'no_move_from_native_books_yet', 'no_year_close_with_offline_gifts_yet'
    ),
    'attestation', private.native_books_attestation(),
    'acceptance', 'I have the authority to approve this for our organization. I confirm that '
      'the statement above is true, and I approve that these books open at zero on that date.'
  )::TEXT;
END;
$$;

ALTER FUNCTION private.native_books_opening(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_opening(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_opening(UUID, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_books_waiting_for(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_approver UUID
)
RETURNS TEXT[]
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.array_remove(ARRAY[
           private.native_books_refusal(p_tenant_id, p_legal_entity_id),
           CASE WHEN p.content IS DISTINCT FROM (
             SELECT o.content
               FROM private.native_books_opening(
                 p_legal_entity_id, p.content::JSONB -> 'answers') AS o
           ) THEN 'preparation_out_of_date' END,
           CASE WHEN p.opening_date > (
             SELECT (pg_catalog.clock_timestamp()
                     AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
               FROM public.legal_entities AS le
              WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
           ) THEN 'opening_date_not_reached' END,
           CASE WHEN p.attested_by = p_approver AND EXISTS (
             SELECT 1 FROM public.contribution_approval_policies AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.ownership_mode = 'separation_of_duties'
           ) THEN 'second_person_needed' END,
           CASE WHEN private.native_books_can_start(p_tenant_id, p_legal_entity_id) IS NOT TRUE
             THEN 'books_not_usable_yet' END
         ], NULL)
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_preparation;
$$;

ALTER FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_policy_content(
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  OUT content TEXT,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_contract INTEGER;
  v_refund_role TEXT;
  v_dispute_role TEXT;
BEGIN
  SELECT c.contract_version
    INTO v_contract
    FROM private.accounting_source_contracts() AS c
   WHERE c.source_family = p_source_family;

  IF NOT FOUND THEN
    problem := 'source_family_unknown';
    RETURN;
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
  ) THEN
    problem := 'source_family_not_covered';
    RETURN;
  ELSIF p_contract_version IS DISTINCT FROM v_contract THEN
    problem := 'contract_unsupported';
    RETURN;
  ELSIF (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN
    problem := 'choices_malformed';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
     WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_policy_choices() AS k
        WHERE k.source_family = p_source_family AND k.choice = given.choice
     )
  ) THEN
    problem := 'choice_unknown';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND NOT pg_catalog.jsonb_exists(p_choices, k.choice)
  ) THEN
    problem := 'choice_missing';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND (pg_catalog.jsonb_typeof(p_choices -> k.choice) = 'string'
            AND (p_choices ->> k.choice) = ANY (k.answers)) IS NOT TRUE
  ) THEN
    problem := 'choice_answer_unknown';
    RETURN;
  END IF;

  v_refund_role := CASE p_choices ->> 'refunds'
    WHEN 'separate_reduction_line' THEN 'refund' ELSE 'contribution_income' END;
  v_dispute_role := CASE p_choices ->> 'lost_disputes'
    WHEN 'separate_reduction_line' THEN 'dispute' ELSE 'contribution_income' END;

  content := pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'source_family', p_source_family,
    'contract_version', v_contract,
    'choices', p_choices,
    'account_roles', pg_catalog.jsonb_build_object(
      'processor_clearing', 'asset',
      'contribution_income', 'revenue',
      'refund', 'reduction_of_contributions',
      'dispute', 'reduction_of_contributions'
    ),
    'events', pg_catalog.jsonb_build_object(
      'gift_posted', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'contribution_income'
      ),
      'refund', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_refund_role,
        'credit', 'processor_clearing'
      ),
      'refund_returned', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'refund'
      ),
      'dispute_lost', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_dispute_role,
        'credit', 'not_covered_yet'
      ),
      'dispute_won_after_loss', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'dispute_lost'
      )
    ),
    'fee_cover', 'contribution_income_on_its_own_line',
    'reductions', pg_catalog.jsonb_build_object(
      'order', pg_catalog.jsonb_build_array('liability', 'revenue', 'promise_receivable'),
      'covered', pg_catalog.jsonb_build_array('revenue')
    ),
    'currency', 'legal_entity_currency_only',
    'kept_apart', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array('contribution', 'exchange'),
      pg_catalog.jsonb_build_array('conditional', 'unconditional'),
      pg_catalog.jsonb_build_array('donor_restriction', 'internal_designation'),
      pg_catalog.jsonb_build_array('natural_expense', 'functional_expense')
    ),
    'donor_restriction_comes_from', 'terms_the_donor_accepted',
    'gift_with_undecided_terms', 'waits',
    'excluded', pg_catalog.jsonb_build_array('gift_recorded_outside_asym'),
    'not_covered_yet', pg_catalog.jsonb_build_array(
      'open_dispute', 'gift_correction', 'gift_void', 'gift_write_off',
      'conditional_gift', 'gift_held_as_agent', 'gift_toward_missionary',
      'gift_in_kind', 'gift_outside_online_processor', 'gift_in_other_currency',
      'gift_dated_before_the_books', 'gift_dated_in_a_closed_period',
      'exchange_payment', 'processor_fee', 'dispute_fee', 'payout'
    ),
    'acceptance', 'Our organization and its accountant decide how our books are kept. '
      'We confirm these rules for our gifts. Asym applies the rules and does not certify them.'
  )::TEXT;
END;
$$;

ALTER FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB) TO tenant_guard;

DROP FUNCTION private.native_posting_admission(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT[]);
DROP FUNCTION private.native_policy_problem(UUID, UUID, JSONB);
DROP FUNCTION private.native_policy_undecided(JSONB);
DROP FUNCTION private.native_policy_asked(UUID, UUID);
DROP FUNCTION private.accounting_native_choices_problem(JSONB);
DROP FUNCTION private.accounting_native_policy_choices();
DROP FUNCTION private.accounting_designations_on(UUID, UUID, BIGINT, DATE);
DROP TABLE private.accounting_board_designations;
DROP TABLE private.accounting_account_commands;
DROP TABLE private.accounting_accounts;
DROP FUNCTION private.check_accounting_chart();
DROP FUNCTION private.guard_accounting_account();
DROP FUNCTION private.accounting_account_is_used(UUID, UUID);
DROP FUNCTION private.accounting_chart_problem(JSONB);
DROP FUNCTION private.accounting_account_text_problem(TEXT, TEXT);
DROP FUNCTION private.accounting_account_roles();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
