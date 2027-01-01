-- AL-1192 (Phase 21, P21-60), with what it needs of AL-1190 and AL-1191: the
-- reviewer an expense was sent to decides about it (D10, D13, D16, ADR-0099,
-- ADR-0102). Approving it freezes what was approved and records one amount the
-- organization owes. No money moves: payment, the support balance and the books
-- are other facts, and nothing here says anything about them.
--
-- 1. private.expense_decisions: one decision for each item of a sent version,
--    never two. approved, needs_information, rejected and excluded are the
--    accepted four. excluded waits for expenses with several items (AL-1185).
--    Every decision but an approval says why, for the claimant.
-- 2. private.approved_expense_snapshots: what was approved, once for an expense.
--    A check keeps it equal to the approved items of that version, and refuses
--    it while an item is undecided or waits for information.
--    private.reimbursement_obligations: what the organization owes the claimant
--    for it. A foreign key keeps it equal to what was approved. Core has no
--    expense advances yet, so nothing is set against it.
--    No row in any of the three is ever changed or removed.
-- 3. private.expense_claim_end(tenant, claim), replaced: an approved expense
--    can't be changed or sent any more. One that was declined, or that needs
--    information, can: the claimant writes a new version and sends that.
--    private.expense_decision(tenant, claim, version), replaced: the decision
--    that read_own_expenses and read_submitted_expenses already show.
-- 4. decide_expense_claim, for staff (expenses.review), a tenant_guard command
--    with a public wrapper. It takes the person the expense was sent to, signed
--    in as themselves, and nobody else: never the claimant, under any login
--    linked to them, and never someone who can't review for that legal entity
--    any more, or takes part in its work. It checks this at the decision, not
--    only when the expense was sent. It asks for information only while the
--    claimant can answer: one decision for each version means that nobody could
--    ever decide about an unanswerable question.
--
-- The program still can't be turned on in production
-- (private.expense_program_can_start): nobody can record yet that an amount
-- owed was paid.
--
-- Locks, in this order: the tenant and the caller's membership, then the
-- expense, the lock its claimant's commands take too. The foreign keys take
-- SHARE ROW EXCLUSIVE on public.tenants and on the expense tables of
-- 20270357366850 while the empty tables are created. lock_timeout = '5s' stops
-- rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.expense_decisions') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1192-expense-decisions.md.
-- Down: rollback_20270357366851_al1192_expense_decisions.sql, which refuses
-- while a decision exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.expense_decisions (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claim_id UUID NOT NULL,
  version BIGINT NOT NULL,
  item INTEGER NOT NULL,
  disposition TEXT NOT NULL
    CONSTRAINT expense_decisions_disposition_check
    CHECK (disposition IN ('approved', 'needs_information', 'rejected', 'excluded')),
  note TEXT
    CONSTRAINT expense_decisions_note_check
    CHECK (pg_catalog.char_length(note) BETWEEN 1 AND 500 AND note !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT expense_decisions_note_says_why_check
    CHECK ((disposition = 'approved') = (note IS NULL)),
  CONSTRAINT expense_decisions_item_key UNIQUE (tenant_id, claim_id, version, item),
  CONSTRAINT expense_decisions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT expense_decisions_version_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, claim_id, version)
    REFERENCES private.expense_claim_versions (tenant_id, legal_entity_id, claim_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT expense_decisions_item_fk
    FOREIGN KEY (tenant_id, claim_id, version, item)
    REFERENCES private.expense_claim_items (tenant_id, claim_id, version, item) ON DELETE RESTRICT,
  CONSTRAINT expense_decisions_submission_fk
    FOREIGN KEY (tenant_id, claim_id, version)
    REFERENCES private.expense_submissions (tenant_id, claim_id, version) ON DELETE RESTRICT
);

ALTER TABLE private.expense_decisions OWNER TO postgres;
ALTER TABLE private.expense_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_decisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_decisions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_decisions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_decisions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_decisions_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_decisions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_decisions
  ENABLE ALWAYS TRIGGER expense_decisions_no_mutate;

CREATE TRIGGER expense_decisions_no_truncate
  BEFORE TRUNCATE ON private.expense_decisions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_decisions
  ENABLE ALWAYS TRIGGER expense_decisions_no_truncate;

COMMENT ON TABLE private.expense_decisions IS
  'What the reviewer decided about one item of a sent expense, and why. One decision for each item of a version; a later version gets its own (AL-1192).';

CREATE TABLE private.approved_expense_snapshots (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claim_id UUID NOT NULL,
  version BIGINT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor BIGINT NOT NULL
    CONSTRAINT approved_expense_snapshots_amount_minor_check CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT approved_expense_snapshots_claim_key UNIQUE (tenant_id, claim_id),
  CONSTRAINT approved_expense_snapshots_amount_key UNIQUE (tenant_id, legal_entity_id, id, currency, amount_minor),
  CONSTRAINT approved_expense_snapshots_version_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, claim_id, version)
    REFERENCES private.expense_claim_versions (tenant_id, legal_entity_id, claim_id, version)
    ON DELETE RESTRICT
);

ALTER TABLE private.approved_expense_snapshots OWNER TO postgres;
ALTER TABLE private.approved_expense_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.approved_expense_snapshots FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.approved_expense_snapshots
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.approved_expense_snapshots TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.approved_expense_snapshots
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER approved_expense_snapshots_no_mutate
  BEFORE UPDATE OR DELETE ON private.approved_expense_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.approved_expense_snapshots
  ENABLE ALWAYS TRIGGER approved_expense_snapshots_no_mutate;

CREATE TRIGGER approved_expense_snapshots_no_truncate
  BEFORE TRUNCATE ON private.approved_expense_snapshots
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.approved_expense_snapshots
  ENABLE ALWAYS TRIGGER approved_expense_snapshots_no_truncate;

COMMENT ON TABLE private.approved_expense_snapshots IS
  'What was approved of one version of an expense, once. It proves no payment, no support balance and no accounting record (AL-1192).';

CREATE FUNCTION private.check_approved_expense_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (
    SELECT pg_catalog.bool_and(COALESCE(d.disposition IN ('approved', 'rejected', 'excluded'), FALSE))
           AND pg_catalog.sum(i.amount_minor::NUMERIC) FILTER (WHERE d.disposition = 'approved') = NEW.amount_minor
           AND v.currency = NEW.currency
      FROM private.expense_claim_versions AS v
      JOIN private.expense_claim_items AS i
        ON i.tenant_id = v.tenant_id
       AND i.claim_id = v.claim_id
       AND i.version = v.version
      LEFT JOIN private.expense_decisions AS d
        ON d.tenant_id = i.tenant_id
       AND d.claim_id = i.claim_id
       AND d.version = i.version
       AND d.item = i.item
     WHERE v.tenant_id = NEW.tenant_id
       AND v.claim_id = NEW.claim_id
       AND v.version = NEW.version
     GROUP BY v.currency
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'approved_expense_does_not_match_its_decisions'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.check_approved_expense_snapshot() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_approved_expense_snapshot()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_approved_expense_snapshot() IS
  'Refuses an approval that is not the sum of the approved items of its version, or whose version has an item nobody finished deciding about (AL-1192).';

CREATE CONSTRAINT TRIGGER approved_expense_snapshots_match
  AFTER INSERT ON private.approved_expense_snapshots
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_approved_expense_snapshot();
ALTER TABLE private.approved_expense_snapshots
  ENABLE ALWAYS TRIGGER approved_expense_snapshots_match;

CREATE TABLE private.reimbursement_obligations (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  approved_snapshot_id UUID NOT NULL,
  currency TEXT NOT NULL,
  amount_minor BIGINT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT reimbursement_obligations_snapshot_key UNIQUE (tenant_id, approved_snapshot_id),
  CONSTRAINT reimbursement_obligations_whole_approved_amount_fk
    FOREIGN KEY (tenant_id, legal_entity_id, approved_snapshot_id, currency, amount_minor)
    REFERENCES private.approved_expense_snapshots (tenant_id, legal_entity_id, id, currency, amount_minor)
    ON DELETE RESTRICT
);

ALTER TABLE private.reimbursement_obligations OWNER TO postgres;
ALTER TABLE private.reimbursement_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reimbursement_obligations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.reimbursement_obligations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.reimbursement_obligations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.reimbursement_obligations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER reimbursement_obligations_no_mutate
  BEFORE UPDATE OR DELETE ON private.reimbursement_obligations
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reimbursement_obligations
  ENABLE ALWAYS TRIGGER reimbursement_obligations_no_mutate;

CREATE TRIGGER reimbursement_obligations_no_truncate
  BEFORE TRUNCATE ON private.reimbursement_obligations
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reimbursement_obligations
  ENABLE ALWAYS TRIGGER reimbursement_obligations_no_truncate;

COMMENT ON TABLE private.reimbursement_obligations IS
  'What a legal entity owes the claimant for one approved expense: the whole approved amount. That it is owed says nothing about whether it was paid (AL-1192).';

CREATE OR REPLACE FUNCTION private.expense_claim_end(p_tenant_id UUID, p_claim_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN EXISTS (
             SELECT 1
               FROM private.expense_draft_closures AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.claim_id = p_claim_id
           ) THEN 'put_away'
           WHEN EXISTS (
             SELECT 1
               FROM private.approved_expense_snapshots AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.claim_id = p_claim_id
           ) THEN 'approved'
         END;
$$;
COMMENT ON FUNCTION private.expense_claim_end(UUID, UUID) IS
  'Why an expense can no longer be changed or sent, or null (AL-1184, AL-1192).';

CREATE OR REPLACE FUNCTION private.expense_decision(p_tenant_id UUID, p_claim_id UUID, p_version BIGINT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'disposition', d.disposition,
           'note', d.note,
           'decided_at', d.recorded_at,
           'owed_minor', o.amount_minor
         )
    FROM private.expense_decisions AS d
    LEFT JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = d.tenant_id
     AND s.claim_id = d.claim_id
     AND s.version = d.version
    LEFT JOIN private.reimbursement_obligations AS o
      ON o.tenant_id = s.tenant_id
     AND o.approved_snapshot_id = s.id
   WHERE d.tenant_id = p_tenant_id
     AND d.claim_id = p_claim_id
     AND d.version = p_version
     AND d.item = 1;
$$;
COMMENT ON FUNCTION private.expense_decision(UUID, UUID, BIGINT) IS
  'What was decided about one sent version of an expense, why, and what is owed for it, or null while nobody decided (AL-1192).';

CREATE FUNCTION private.expense_claimant_can_answer(p_tenant_id UUID, p_claim_id UUID, p_version BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.expense_claims AS c
      JOIN private.expense_claim_versions AS v
        ON v.tenant_id = c.tenant_id
       AND v.claim_id = c.id
       AND v.version = p_version
      JOIN private.expense_claim_items AS i
        ON i.tenant_id = v.tenant_id
       AND i.claim_id = v.claim_id
       AND i.version = v.version
      JOIN public.account_links AS own
        ON own.tenant_id = c.tenant_id
       AND own.party_id = c.claimant_party_id
      JOIN authz.memberships AS m
        ON m.tenant_id = own.tenant_id
       AND m.user_id = own.user_id
      JOIN LATERAL private.expense_claimant_assignments(m.tenant_id, m.id) AS mine
        ON mine.support_assignment_id = i.support_assignment_id
     WHERE c.tenant_id = p_tenant_id
       AND c.id = p_claim_id
       AND 'expenses.submit_own' = ANY (authz.assignment_capabilities(m.id))
       AND NOT EXISTS (
         SELECT 1
           FROM pg_catalog.unnest(ARRAY[
                  v.incurred_on,
                  (pg_catalog.clock_timestamp()
                     AT TIME ZONE private.expense_program_time_zone(c.tenant_id, c.legal_entity_id))::DATE
                ]) AS needed(day)
          WHERE NOT EXISTS (
            SELECT 1
              FROM private.expense_program_versions AS program
             WHERE program.tenant_id = c.tenant_id
               AND program.legal_entity_id = c.legal_entity_id
               AND program.version
                   = private.expense_program_version_on(c.tenant_id, c.legal_entity_id, needed.day)
               AND program.state = 'on'
          )
       )
  );
$$;
ALTER FUNCTION private.expense_claimant_can_answer(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_claimant_can_answer(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_claimant_can_answer(UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.expense_claimant_can_answer(UUID, UUID, BIGINT) IS
  'Whether the claimant could change this version and send it again now: they still take part and have access, and expenses are on today and on the day of the expense (AL-1192).';

COMMENT ON FUNCTION private.expense_program_can_start(UUID, UUID) IS
  'Whether a Legal Entity may turn its Expense Program on. No in production and without an environment marker, because nobody can record yet that an amount owed was paid (AL-1184, AL-1192).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.decide_expense_claim(
  p_tenant_id UUID,
  p_submission_id UUID,
  p_disposition TEXT,
  p_note TEXT,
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
  v_note TEXT;
  v_sent RECORD;
  v_earlier RECORD;
  v_now TIMESTAMPTZ;
  v_decision_id UUID;
  v_snapshot_id UUID;
  v_obligation_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.review');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_note := pg_catalog.btrim(p_note);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_disposition IN ('approved', 'needs_information', 'rejected')) IS NOT TRUE
     OR (p_disposition = 'approved') <> (v_note IS NULL)
     OR (pg_catalog.char_length(v_note) BETWEEN 1 AND 500 AND v_note !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]') IS FALSE THEN
    RAISE EXCEPTION 'expense_decision_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.review');

  SELECT s.legal_entity_id, s.claim_id, s.version, s.reviewer_assignment_id, c.claimant_party_id
    INTO v_sent
    FROM private.expense_submissions AS s
    JOIN private.expense_claims AS c
      ON c.tenant_id = s.tenant_id
     AND c.id = s.claim_id
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = p_submission_id
     AND s.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id));

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'expense_claim:' || v_ctx.tenant_id::TEXT || ':' || v_sent.claim_id::TEXT, 0)
  );

  SELECT d.recorded_by, d.claim_id, d.version, d.disposition, d.note
    INTO v_earlier
    FROM private.expense_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_earlier.recorded_by, v_earlier.claim_id, v_earlier.version, v_earlier.disposition, v_earlier.note)
       IS DISTINCT FROM
       (v_ctx.actor_id, v_sent.claim_id, v_sent.version, p_disposition, v_note) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', v_sent.claim_id, 'version', v_sent.version,
      'disposition', p_disposition);
  END IF;

  IF EXISTS (
       SELECT 1
         FROM private.expense_decisions AS d
        WHERE d.tenant_id = v_ctx.tenant_id
          AND d.claim_id = v_sent.claim_id
          AND d.version = v_sent.version
     ) OR EXISTS (
       SELECT 1
         FROM private.expense_claim_versions AS later
        WHERE later.tenant_id = v_ctx.tenant_id
          AND later.claim_id = v_sent.claim_id
          AND later.version > v_sent.version
     ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.account_links AS own
     WHERE own.tenant_id = v_ctx.tenant_id
       AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))
       AND own.party_id = v_sent.claimant_party_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'own_expense');
  ELSIF v_sent.reviewer_assignment_id <> v_ctx.assignment_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'sent_to_another');
  ELSIF private.expense_reviewer_problem(
          v_ctx.tenant_id, v_sent.legal_entity_id, v_ctx.assignment_id) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'cannot_review');
  ELSIF p_disposition = 'needs_information'
        AND NOT private.expense_claimant_can_answer(v_ctx.tenant_id, v_sent.claim_id, v_sent.version) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'cannot_answer');
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.expense_decisions (
    tenant_id, legal_entity_id, claim_id, version, item, disposition, note,
    recorded_at, recorded_by, recorded_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_sent.legal_entity_id, v_sent.claim_id, v_sent.version, 1, p_disposition, v_note,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  ON CONFLICT ON CONSTRAINT expense_decisions_command_key DO NOTHING
  RETURNING id INTO v_decision_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  IF p_disposition = 'approved' THEN
    INSERT INTO private.approved_expense_snapshots (
      tenant_id, legal_entity_id, claim_id, version, currency, amount_minor,
      recorded_at, recorded_by, recorded_by_assignment_id, command_id
    )
    SELECT v.tenant_id, v.legal_entity_id, v.claim_id, v.version, v.currency, v.amount_minor,
           v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      FROM private.expense_claim_versions AS v
     WHERE v.tenant_id = v_ctx.tenant_id
       AND v.claim_id = v_sent.claim_id
       AND v.version = v_sent.version
    RETURNING id INTO STRICT v_snapshot_id;

    INSERT INTO private.reimbursement_obligations (
      tenant_id, legal_entity_id, approved_snapshot_id, currency, amount_minor, recorded_at
    )
    SELECT s.tenant_id, s.legal_entity_id, s.id, s.currency, s.amount_minor, s.recorded_at
      FROM private.approved_expense_snapshots AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.id = v_snapshot_id
    RETURNING id INTO STRICT v_obligation_id;
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'expense_claim_decided', 'expense_claim', v_sent.claim_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_sent.legal_entity_id,
      'version', v_sent.version,
      'submission_id', p_submission_id,
      'disposition', p_disposition,
      'decision_id', v_decision_id,
      'approved_snapshot_id', v_snapshot_id,
      'obligation_id', v_obligation_id,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'claim_id', v_sent.claim_id, 'version', v_sent.version,
    'disposition', p_disposition);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.decide_expense_claim(UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_expense_claim(UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.decide_expense_claim(
  p_tenant_id UUID,
  p_submission_id UUID,
  p_disposition TEXT,
  p_note TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.decide_expense_claim(
    p_tenant_id, p_submission_id, p_disposition, p_note, p_command_id, p_correlation_id);
$$;

ALTER FUNCTION public.decide_expense_claim(UUID, UUID, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_expense_claim(UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_expense_claim(UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
