-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1052
-- AL-1052 (Phase 20, P20-12, first part): the organization confirms how its
-- gifts are recorded in the books.
--
-- 1. private.accounting_policy_choices(): the closed list of what an
--    organization may choose, its answers and the starting answer.
-- 2. private.accounting_policy_content(family, contract, choices): the one
--    builder of a policy's text. The caller sends choices only. Every event,
--    date, account role and rule comes from here, and so does the sentence the
--    person accepts, so the digest covers it. An unknown family, contract,
--    choice or answer is refused with its own reason. The text is jsonb
--    printed by PostgreSQL, whose key order does not depend on the input, so
--    the same choices always give the same bytes.
--    What the rules say, and where it was decided:
--    - Dates. A gift uses its date as Giving decides it. A refund or dispute
--      names only its source-effective date (D11). The accounting date and
--      period of those are not covered yet: #1090 owns them. No column of the
--      ledger entry holds the source's own date today;
--      posted_gift_entries.effective_at is when Core wrote the row.
--    - A gift dated before the books begin, or in a closed period, is not
--      covered either (#1090).
--    - Disputes. Core writes dispute_reversal only when a dispute is lost and
--      dispute_reinstatement only when it is won after that. An open dispute
--      is not covered. A loss clears the receivable an open dispute makes, so
--      its credit side is not covered either.
--    - A refund that comes back, and a dispute won after a loss, name what they
--      undo and no account. They take the exact opposite of the lines booked
--      for it, whatever the version in force says by then.
--    - Account roles are D7's names. 'refund' and 'dispute' are lines that
--      lower contributions, never an expense.
--    - The order in which a reduction is taken is a fixed rule: liability,
--      revenue, then the receivable of a promise. These versions have an
--      account role for the revenue part only, so any other part waits.
--    - Fee cover is contribution income on its own line (ADR-0060). The
--      processor's fee has its own policy (#1099).
--    - A gift recorded outside Asym gets no accounting, nor do its refunds.
-- 3. private.accounting_policy_versions: what was confirmed, one appended row
--    per version. Nothing changes or removes a row. A version holds until the
--    next one starts, so two never overlap. It belongs to the accounting root
--    (#1041) and names no destination: it counts for the Legal Entity whatever
--    its books are. The ticket that adds the destination adds the pin.
-- 4. private.accounting_policy_in_force(...): the one answer to which version
--    counts now. The page shows it and private.accounting_policy_admission
--    asks it.
-- 5. private.accounting_policy_admission(...): what the command that admits
--    source work (#1053) calls beside private.accounting_source_admission. It
--    answers the version in force when it is asked, not on the gift's date,
--    and event_date_not_covered while that version has no accounting date for
--    the event. It
--    waits for a confirmation in progress and holds the next one back until
--    the caller's transaction ends, and writes nothing. Readiness and policy
--    stay two questions.
-- 6. tenant_guard.read_accounting_policy (accounting.view) and
--    tenant_guard.confirm_accounting_policy (accounting.confirm_policy, with a
--    fresh identity proof), with their public wrappers. A confirmation names
--    the version it replaces and the digest of the text that was shown.
-- 7. authz.assignment_capabilities(uuid), replaced whole with
--    accounting.confirm_policy added to staff_finance and
--    tenant_administration, as packages/auth/capabilities/bundles.ts reads.
--
-- Expand only: nothing is backfilled and no existing row changes. Confirming
-- books nothing and makes no source family ready.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- public.accounting_roots while the empty table is created.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE FUNCTION (42723) and
-- changes nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.accounting_policy_versions') IS NOT NULL;
-- Down: rollback_20270276110000_al1052_accounting_policy.sql, which refuses
-- while any version exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_policy_choices()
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

ALTER FUNCTION private.accounting_policy_choices() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_policy_choices()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_choices() TO tenant_guard;

CREATE FUNCTION private.accounting_policy_content(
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

CREATE TABLE private.accounting_policy_versions (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  source_family TEXT NOT NULL
    CONSTRAINT accounting_policy_versions_family_check
      CHECK (source_family IN ('posted_contributions')),
  version BIGINT NOT NULL
    CONSTRAINT accounting_policy_versions_version_check CHECK (version >= 1),
  replaces_version BIGINT NOT NULL
    CONSTRAINT accounting_policy_versions_lineage_check CHECK (replaces_version = version - 1),
  contract_version INTEGER NOT NULL
    CONSTRAINT accounting_policy_versions_contract_check CHECK (contract_version >= 1),
  rules_version INTEGER NOT NULL
    CONSTRAINT accounting_policy_versions_rules_check CHECK (rules_version >= 1),
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  reason TEXT,
  effective_from TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL,
  confirmed_by UUID NOT NULL,
  confirmed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, source_family, version),
  CONSTRAINT accounting_policy_versions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_policy_versions_start_key
    UNIQUE (tenant_id, legal_entity_id, source_family, effective_from),
  CONSTRAINT accounting_policy_versions_digest_check CHECK (
    content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex')
  ),
  CONSTRAINT accounting_policy_versions_reason_check CHECK (
    CASE WHEN version = 1 THEN reason IS NULL
         ELSE reason IS NOT NULL
              AND reason ~ '[^[:space:]]'
              AND pg_catalog.char_length(reason) <= 500
    END
  ),
  CONSTRAINT accounting_policy_versions_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_policy_versions OWNER TO postgres;
ALTER TABLE private.accounting_policy_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_policy_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_policy_versions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_policy_versions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_policy_versions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_policy_versions_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_policy_versions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_policy_versions
  ENABLE ALWAYS TRIGGER accounting_policy_versions_no_mutate;

CREATE TRIGGER accounting_policy_versions_no_truncate
  BEFORE TRUNCATE ON private.accounting_policy_versions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_policy_versions
  ENABLE ALWAYS TRIGGER accounting_policy_versions_no_truncate;

COMMENT ON TABLE private.accounting_policy_versions IS
  'How a Legal Entity confirmed that one source family is recorded in its books, one appended row per version. It carries no gift, amount, donor or provider fact (AL-1052).';

CREATE FUNCTION private.accounting_policy_in_force(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT
)
RETURNS SETOF private.accounting_policy_versions
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT v.*
    FROM private.accounting_policy_versions AS v
   WHERE v.tenant_id = p_tenant_id
     AND v.legal_entity_id = p_legal_entity_id
     AND v.source_family = p_source_family
   ORDER BY v.version DESC
   LIMIT 1;
$$;

ALTER FUNCTION private.accounting_policy_in_force(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_policy_in_force(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_in_force(UUID, UUID, TEXT) TO tenant_guard;

CREATE FUNCTION private.accounting_policy_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_event TEXT,
  OUT status TEXT,
  OUT policy_version BIGINT,
  OUT content_sha256 TEXT,
  OUT content JSONB
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_contract INTEGER;
  v_policy private.accounting_policy_versions;
  v_content JSONB;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT c.contract_version
    INTO v_contract
    FROM private.accounting_source_contracts() AS c
   WHERE c.source_family = p_source_family;

  IF NOT FOUND THEN
    status := 'source_family_unknown';
    RETURN;
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
  ) THEN
    status := 'source_family_not_covered';
    RETURN;
  ELSIF p_contract_version IS DISTINCT FROM v_contract THEN
    status := 'contract_unsupported';
    RETURN;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(p_tenant_id, p_legal_entity_id, p_source_family);

  IF NOT FOUND OR v_policy.contract_version <> v_contract THEN
    status := 'not_confirmed';
    RETURN;
  END IF;

  v_content := v_policy.content::JSONB;

  IF pg_catalog.jsonb_exists(v_content -> 'not_covered_yet', p_event) THEN
    status := 'event_not_covered';
  ELSIF pg_catalog.jsonb_exists(v_content -> 'excluded', p_event) THEN
    status := 'event_excluded';
  ELSIF pg_catalog.jsonb_exists(v_content -> 'events', p_event) IS NOT TRUE THEN
    status := 'event_unknown';
  ELSIF v_content #>> ARRAY['events', p_event, 'accounting_date'] = 'not_covered_yet' THEN
    status := 'event_date_not_covered';
  ELSE
    status := 'confirmed';
    policy_version := v_policy.version;
    content_sha256 := v_policy.content_sha256;
    content := v_content;
  END IF;
END;
$$;

ALTER FUNCTION private.accounting_policy_admission(UUID, UUID, TEXT, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_policy_admission(UUID, UUID, TEXT, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_admission(UUID, UUID, TEXT, INTEGER, TEXT)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_policy(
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

CREATE FUNCTION tenant_guard.confirm_accounting_policy(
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

CREATE FUNCTION public.read_accounting_policy(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_policy(
    p_tenant_id, p_legal_entity_id, p_source_family, p_contract_version, p_choices
  );
$$;

ALTER FUNCTION public.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  TO authenticated;

CREATE FUNCTION public.confirm_accounting_policy(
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
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_accounting_policy(
    p_tenant_id, p_legal_entity_id, p_source_family, p_contract_version, p_choices,
    p_expected_version, p_content_sha256, p_accepted, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) TO authenticated;

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'accounting.view'),
      ('tenant_administration', 'accounting.manage_setup'),
      ('tenant_administration', 'accounting.confirm_policy'),

      ('missionary_partners', 'partners.add')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2910 leaves eve.manage with no holder; AL-2681 retires '
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
