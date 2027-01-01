-- AL-1195 (Phase 21, D10, D14): what the organization's card paid of an expense that says the
-- claimant paid. The reviewer's finding stays with the expense, so a later version can't ask for
-- the same money again.
--
-- Until now such a finding was the reason of an ordinary decision, a text. The claimant could send
-- the whole amount once more, and an approval then owed them what the card had paid.
--
-- 1. private.expense_card_findings: how much of one item of a sent version the card paid. It
--    belongs to the decision on that version, which tells who found it, when and with which
--    command. Each finding covers a further portion, of what that version still claims. It is what
--    the reviewer says they established, not evidence of the card's issuer. No row is ever changed
--    or removed.
-- 2. private.expense_claim_card_limit(tenant, claim, currency): the most a later version of the
--    expense may claim, or null while there is no finding. It is what the version with the finding
--    claimed, less what the card paid. Nothing is left in another currency.
-- 3. record_expense_card_payment, for staff (expenses.review), a tenant_guard command with a
--    public wrapper. It decides through decide_expense_claim, so every check of a decision applies.
--    An expense the card paid whole is declined. For a part, the claimant is asked to send only
--    what they paid. When they can't answer now, it is declined as well: a finding is never lost
--    because the claimant is away. A repeated command answers what it did, also once the claimant
--    has sent a newer version.
-- 4. submit_expense_claim refuses a version above the limit (paid_by_card).
--    private.check_approved_expense_snapshot refuses an approval above it, whoever writes it.
-- 5. private.expense_decision tells what the card paid, read_own_expenses the limit, and
--    read_submitted_expenses the limit and the decision on the version sent before.
--
-- Decisions from before this file have only their text. Nothing here reads an amount or a payer out
-- of it, or fills in a finding. The reviewer sees that text beside the newer version, and can
-- record a finding on it.
--
-- One expense is compared with itself alone. No merchant, amount or day is matched, so two equal
-- purchases stay two purchases.
--
-- Locks. The foreign keys take SHARE ROW EXCLUSIVE on public.tenants, private.expense_claim_versions
-- and private.expense_decisions while the empty table is created. The command locks the tenant and
-- the caller's membership, then the expense, in the order of decide_expense_claim. lock_timeout =
-- '5s' stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and can
-- run again as it is. After a run that committed, a second run stops at the CREATE TABLE (42P07)
-- and changes nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.expense_card_findings') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1195-expense-card-findings.md.
-- Down: rollback_20270357366857_al1195_expense_card_findings.sql, which refuses while a finding
-- exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.expense_card_findings (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claim_id UUID NOT NULL,
  version BIGINT NOT NULL,
  item INTEGER NOT NULL,
  currency TEXT NOT NULL,
  amount_minor BIGINT NOT NULL
    CONSTRAINT expense_card_findings_amount_minor_check CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  evidence TEXT NOT NULL
    CONSTRAINT expense_card_findings_evidence_check CHECK (evidence = 'recorded_by_reviewer'),
  CONSTRAINT expense_card_findings_pkey PRIMARY KEY (tenant_id, claim_id, version, item),
  CONSTRAINT expense_card_findings_version_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, claim_id, version)
    REFERENCES private.expense_claim_versions (tenant_id, legal_entity_id, claim_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT expense_card_findings_decision_fk
    FOREIGN KEY (tenant_id, claim_id, version, item)
    REFERENCES private.expense_decisions (tenant_id, claim_id, version, item) ON DELETE RESTRICT
);

ALTER TABLE private.expense_card_findings OWNER TO postgres;
ALTER TABLE private.expense_card_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_card_findings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_card_findings
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_card_findings TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_card_findings
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_card_findings_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_card_findings
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_card_findings
  ENABLE ALWAYS TRIGGER expense_card_findings_no_mutate;

CREATE TRIGGER expense_card_findings_no_truncate
  BEFORE TRUNCATE ON private.expense_card_findings
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_card_findings
  ENABLE ALWAYS TRIGGER expense_card_findings_no_truncate;

COMMENT ON TABLE private.expense_card_findings IS
  'How much of one item of a sent expense the organization''s card paid, as its reviewer established. Each covers a further portion, of what that version still claimed. It belongs to the decision on that version and is no evidence of the card''s issuer (AL-1195).';

CREATE FUNCTION private.check_expense_card_finding()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM private.expense_claim_versions AS v
      JOIN private.expense_claim_items AS i
        ON i.tenant_id = v.tenant_id
       AND i.claim_id = v.claim_id
       AND i.version = v.version
       AND i.item = NEW.item
      JOIN private.expense_decisions AS d
        ON d.tenant_id = i.tenant_id
       AND d.claim_id = i.claim_id
       AND d.version = i.version
       AND d.item = i.item
     WHERE v.tenant_id = NEW.tenant_id
       AND v.claim_id = NEW.claim_id
       AND v.version = NEW.version
       AND v.currency = NEW.currency
       AND (NEW.amount_minor = i.amount_minor AND d.disposition = 'rejected'
            OR NEW.amount_minor < i.amount_minor AND d.disposition IN ('needs_information', 'rejected'))
  ) THEN
    RAISE EXCEPTION 'expense_card_finding_does_not_match_its_decision'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.check_expense_card_finding() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_expense_card_finding()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_expense_card_finding() IS
  'Refuses a finding in another currency than its version, above what the item claimed, or on an item that was approved (AL-1195).';

CREATE CONSTRAINT TRIGGER expense_card_findings_match
  AFTER INSERT ON private.expense_card_findings
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_expense_card_finding();
ALTER TABLE private.expense_card_findings
  ENABLE ALWAYS TRIGGER expense_card_findings_match;

CREATE FUNCTION private.expense_claim_card_limit(p_tenant_id UUID, p_claim_id UUID, p_currency TEXT)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.min(CASE WHEN f.currency = p_currency THEN i.amount_minor - f.amount_minor ELSE 0 END)
    FROM private.expense_card_findings AS f
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = f.tenant_id
     AND i.claim_id = f.claim_id
     AND i.version = f.version
     AND i.item = f.item
   WHERE f.tenant_id = p_tenant_id
     AND f.claim_id = p_claim_id;
$$;
ALTER FUNCTION private.expense_claim_card_limit(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_claim_card_limit(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_claim_card_limit(UUID, UUID, TEXT) TO tenant_guard;

COMMENT ON FUNCTION private.expense_claim_card_limit(UUID, UUID, TEXT) IS
  'The most a later version of an expense may claim in this currency, because the organization''s card paid the rest, or null while nobody found that it did (AL-1195).';

CREATE OR REPLACE FUNCTION private.check_approved_expense_snapshot()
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

  IF NEW.amount_minor > private.expense_claim_card_limit(NEW.tenant_id, NEW.claim_id, NEW.currency) THEN
    RAISE EXCEPTION 'approved_expense_includes_what_the_card_paid'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.check_approved_expense_snapshot() IS
  'Refuses an approval that is not the sum of the approved items of its version, whose version has an item nobody finished deciding about, or that includes what the organization''s card paid (AL-1192, AL-1195).';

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
           'owed_minor', o.owed_minor,
           'reimbursement', CASE WHEN o.obligation_id IS NOT NULL THEN
             pg_catalog.jsonb_build_object(
               'stage', o.stage,
               'covered_minor', o.covered_minor,
               'overpaid_minor', o.overpaid_minor,
               'paid_on', o.paid_on
             )
           END,
           'card_paid_minor', card.amount_minor
         )
    FROM private.expense_decisions AS d
    LEFT JOIN private.expense_card_findings AS card
      ON card.tenant_id = d.tenant_id
     AND card.claim_id = d.claim_id
     AND card.version = d.version
     AND card.item = d.item
    LEFT JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = d.tenant_id
     AND s.claim_id = d.claim_id
     AND s.version = d.version
    LEFT JOIN private.reimbursement_obligations AS owed
      ON owed.tenant_id = s.tenant_id
     AND owed.approved_snapshot_id = s.id
    LEFT JOIN private.reimbursement_standing(p_tenant_id) AS o
      ON o.obligation_id = owed.id
   WHERE d.tenant_id = p_tenant_id
     AND d.claim_id = p_claim_id
     AND d.version = p_version
     AND d.item = 1;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

-- The functions change in the named places only, so whatever else their text says stays.
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$  SELECT v.version, v.incurred_on, v.currency, i.support_assignment_id
$old$,
       $new$  SELECT v.version, v.incurred_on, v.currency, v.amount_minor, i.support_assignment_id
$new$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'other_currency');
$old$,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'other_currency');
  ELSIF v_newest.amount_minor
        > private.expense_claim_card_limit(v_ctx.tenant_id, p_claim_id, v_newest.currency) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'paid_by_card');
$new$),
      ('tenant_guard.read_own_expenses(uuid,uuid,boolean)', 1,
       $old$               'previous_submission', previous.submission,
$old$,
       $new$               'previous_submission', previous.submission,
               'card_limit_minor', CASE WHEN page.sent_visible THEN
                 private.expense_claim_card_limit(v_ctx.tenant_id, page.claim_id, page.currency)
               END,
$new$),
      ('tenant_guard.read_submitted_expenses(uuid,uuid)', 1,
       $old$               'previous_submission', previous.submission,
$old$,
       $new$               'previous_submission', previous.submission,
               'previous_decision', (
                 SELECT pg_catalog.jsonb_build_object(
                          'disposition', d.disposition,
                          'note', d.note,
                          'decided_at', d.recorded_at,
                          'card_paid_minor', card.amount_minor
                        )
                   FROM private.expense_decisions AS d
                   LEFT JOIN private.expense_card_findings AS card
                     ON card.tenant_id = d.tenant_id
                    AND card.claim_id = d.claim_id
                    AND card.version = d.version
                    AND card.item = d.item
                  WHERE d.tenant_id = page.tenant_id
                    AND d.claim_id = page.claim_id
                    AND d.version = (previous.submission ->> 'version')::BIGINT
                    AND d.item = 1
               ),
               'card_limit_minor',
                 private.expense_claim_card_limit(page.tenant_id, page.claim_id, v.currency),
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    SET LOCAL ROLE tenant_guard;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.record_expense_card_payment(
  p_tenant_id UUID,
  p_submission_id UUID,
  p_claim_id UUID,
  p_version BIGINT,
  p_currency TEXT,
  p_amount_minor BIGINT,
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
  v_sent RECORD;
  v_earlier RECORD;
  v_part BOOLEAN;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.review');

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_version >= 1) IS NOT TRUE
     OR (p_currency ~ '^[a-z]{3}$') IS NOT TRUE
     OR (p_amount_minor BETWEEN 1 AND 9007199254740991) IS NOT TRUE THEN
    RAISE EXCEPTION 'expense_card_payment_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.review');

  SELECT s.legal_entity_id, s.version, v.currency, i.item, i.amount_minor
    INTO v_sent
    FROM private.expense_submissions AS s
    JOIN private.expense_claim_versions AS v
      ON v.tenant_id = s.tenant_id
     AND v.claim_id = s.claim_id
     AND v.version = s.version
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = v.tenant_id
     AND i.claim_id = v.claim_id
     AND i.version = v.version
     AND i.item = 1
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = p_submission_id
     AND s.claim_id = p_claim_id
     AND s.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id));

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'expense_claim:' || v_ctx.tenant_id::TEXT || ':' || p_claim_id::TEXT, 0)
  );

  SELECT d.legal_entity_id, d.recorded_by, d.claim_id, d.version, d.disposition, f.currency, f.amount_minor
    INTO v_earlier
    FROM private.expense_decisions AS d
    LEFT JOIN private.expense_card_findings AS f
      ON f.tenant_id = d.tenant_id
     AND f.claim_id = d.claim_id
     AND f.version = d.version
     AND f.item = d.item
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_earlier.recorded_by, v_earlier.claim_id, v_earlier.version, v_earlier.currency, v_earlier.amount_minor)
       IS DISTINCT FROM
       (v_ctx.actor_id, p_claim_id, p_version, p_currency, p_amount_minor) THEN
      RETURN private.field_command_reused(v_ctx.assignment_id, v_earlier.legal_entity_id);
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', p_claim_id, 'version', p_version,
      'disposition', v_earlier.disposition);
  END IF;

  IF p_version < v_sent.version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF p_version > v_sent.version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF p_currency <> v_sent.currency OR p_amount_minor > v_sent.amount_minor THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid');
  END IF;

  v_part := p_amount_minor < v_sent.amount_minor;
  v_answer := tenant_guard.decide_expense_claim(
    p_tenant_id,
    p_submission_id,
    CASE
      WHEN v_part AND private.expense_claimant_can_answer(v_ctx.tenant_id, p_claim_id, p_version)
        THEN 'needs_information'
      ELSE 'rejected'
    END,
    pg_catalog.concat(
      'The organization paid ', pg_catalog.upper(p_currency), ' ',
      private.minor_units_text(p_amount_minor, p_currency), ' by card.',
      CASE WHEN v_part THEN ' Please submit only what you paid.' END),
    p_command_id,
    p_correlation_id);

  IF v_answer ->> 'outcome' <> 'applied' THEN
    RETURN v_answer;
  END IF;

  INSERT INTO private.expense_card_findings (
    tenant_id, legal_entity_id, claim_id, version, item, currency, amount_minor, evidence
  )
  VALUES (
    v_ctx.tenant_id, v_sent.legal_entity_id, p_claim_id, p_version, v_sent.item, p_currency, p_amount_minor,
    'recorded_by_reviewer'
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'expense_card_payment_found', 'expense_claim', p_claim_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_sent.legal_entity_id,
      'version', p_version,
      'submission_id', p_submission_id,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN v_answer;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.record_expense_card_payment(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_expense_card_payment(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.record_expense_card_payment(
  p_tenant_id UUID,
  p_submission_id UUID,
  p_claim_id UUID,
  p_version BIGINT,
  p_currency TEXT,
  p_amount_minor BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.record_expense_card_payment(
    p_tenant_id, p_submission_id, p_claim_id, p_version, p_currency, p_amount_minor, p_command_id,
    p_correlation_id);
$$;

ALTER FUNCTION public.record_expense_card_payment(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_expense_card_payment(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_expense_card_payment(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
