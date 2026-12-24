-- Rollback of 20270357372000_al1090_correction_policy.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that shows the rules for corrections is rolled back.
-- It refuses while a version of those rules exists, because a confirmed version is kept.
-- It restores the bodies that 20270277030000, 20270357312000 and 20270357371000 gave the
-- functions this migration replaced.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_policy_versions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM private.accounting_policy_versions AS v
     WHERE v.source_family = 'corrections'
  ) THEN
    RAISE EXCEPTION 'rules for corrections are confirmed; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
      WHERE k.source_family = p_source_family)
    || CASE WHEN private.native_policy_asked(v_ctx.tenant_id, v_entity) THEN
         pg_catalog.jsonb_build_object('native_books', (
           SELECT pg_catalog.jsonb_object_agg(
                    k.choice,
                    COALESCE(
                      v_policy.content::JSONB #> ARRAY['choices', 'native_books', k.choice],
                      pg_catalog.to_jsonb(k.starting_answer)))
             FROM private.accounting_native_policy_choices() AS k))
         ELSE '{}'::JSONB END,
    '{}'::JSONB
  );

  SELECT c.content, c.problem
    INTO v_content, v_problem
    FROM private.accounting_policy_content(p_source_family, p_contract_version, v_choices) AS c;
  v_problem := COALESCE(
    v_problem, private.native_policy_problem(v_ctx.tenant_id, v_entity, v_choices));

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
  v_problem := COALESCE(
    v_problem, private.native_policy_problem(v_ctx.tenant_id, v_entity, p_choices));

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

CREATE OR REPLACE FUNCTION private.accounting_policy_choices()
RETURNS TABLE (
  source_family TEXT,
  choice TEXT,
  answers TEXT[],
  starting_answer TEXT
)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES
    ('posted_contributions', 'refunds',
     ARRAY['within_contribution_income', 'separate_reduction_line'],
     'within_contribution_income'),
    ('posted_contributions', 'lost_disputes',
     ARRAY['within_contribution_income', 'separate_reduction_line'],
     'within_contribution_income');
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_choices()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_choices()
  TO tenant_guard;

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
  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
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
     WHERE given.choice <> 'native_books' AND NOT EXISTS (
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

  IF pg_catalog.jsonb_exists(p_choices, 'native_books') THEN
    problem := private.accounting_native_choices_problem(p_choices -> 'native_books');

    IF problem IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;

  v_refund_role := CASE p_choices ->> 'refunds'
    WHEN 'separate_reduction_line' THEN 'refund' ELSE 'contribution_income' END;
  v_dispute_role := CASE p_choices ->> 'lost_disputes'
    WHEN 'separate_reduction_line' THEN 'dispute' ELSE 'contribution_income' END;

  content := (pg_catalog.jsonb_build_object(
    'rules_version', CASE WHEN v_native THEN 3 ELSE 2 END,
    'source_family', p_source_family,
    'contract_version', v_contract,
    'choices', p_choices,
    'account_roles', pg_catalog.jsonb_build_object(
      'processor_clearing', 'asset',
      'contribution_income', 'revenue',
      'conditional_gift_liability', 'liability',
      'agent_gift_liability', 'liability',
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
      'conditional_gift', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'conditional_gift_liability'
      ),
      'gift_held_as_agent', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'agent_gift_liability'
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
    'fee_cover', 'contribution_income_on_its_own_line_without_donor_restrictions',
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
      'gift_toward_missionary', 'gift_in_kind', 'gift_outside_online_processor', 'gift_in_other_currency',
      'gift_dated_before_the_books', 'gift_dated_in_a_closed_period',
      'exchange_payment', 'processor_fee', 'dispute_fee', 'payout'
    ) OPERATOR(pg_catalog.-) CASE WHEN v_native THEN 'gift_toward_missionary' ELSE '' END,
    'acceptance', CASE WHEN v_native
      THEN 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts and for our books in Asym. '
        'Asym applies the rules and does not certify them.'
      ELSE 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts. Asym applies the rules and does not certify them.'
      END
  ) || CASE WHEN v_native
         THEN pg_catalog.jsonb_build_object(
           'gift_toward_missionary', pg_catalog.jsonb_build_object(
             'fund', 'program_fund_of_the_mapping_version',
             'line_names', 'support_assignment',
             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  TO tenant_guard;

DROP FUNCTION private.correction_preview(UUID, UUID, JSONB, JSONB);
DROP FUNCTION private.correction_policy_evaluation(
  UUID, UUID, TEXT, TEXT, DATE, DATE, DATE, BIGINT, TEXT, TEXT, tenant_guard.command_context);
DROP FUNCTION private.correction_answer(
  UUID, UUID, JSONB, TEXT, TEXT, DATE, DATE, DATE, TEXT, TEXT, tenant_guard.command_context);
DROP FUNCTION private.accounting_policy_books_problem(UUID, UUID, TEXT, JSONB);
DROP FUNCTION private.correction_causes();

ALTER TABLE private.accounting_policy_versions
  DROP CONSTRAINT accounting_policy_versions_books_check,
  DROP CONSTRAINT accounting_policy_versions_family_check,
  ADD CONSTRAINT accounting_policy_versions_family_check
    CHECK (source_family IN ('posted_contributions')),
  DROP COLUMN books_kind;

COMMIT;
