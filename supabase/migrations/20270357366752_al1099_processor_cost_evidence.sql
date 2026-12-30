-- AL-1099, D9 and D19. Only a balance read establishes a cost. A payout
-- list is a separate claim about membership and cannot replace it. Preserve
-- the provider amounts, including their signs, alongside the classification.
-- This does not grant a release or decide which Fund bears the expense.
--
-- Recovery. One transaction. Retry after failure. A second run after commit
-- stops at CREATE FUNCTION (42723) and changes nothing.
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.settlement_processor_costs(uuid,text[])') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366752.
-- Grants: docs/security/function-execute-grants/al-1099-processor-cost-evidence.md.
-- Down: rollback_20270357366752_al1099_processor_cost_evidence.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.settlement_processor_costs(p_account_id UUID, p_component_ids TEXT[])
RETURNS TABLE (
  legal_entity_id UUID, provider_account_id TEXT, livemode BOOLEAN,
  component_id TEXT, revision INTEGER, evidence_sha256 TEXT, provider_created_at TIMESTAMPTZ,
  balance_type TEXT, currency TEXT, source_id TEXT, source_kind TEXT, payment_intent_id TEXT,
  amount BIGINT, fee BIGINT, net BIGINT, fee_parts JSONB,
  class TEXT, state TEXT, cost_role TEXT, cost_minor BIGINT, ordinary_fee_minor BIGINT)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH account AS MATERIALIZED (
    SELECT a.id, a.tenant_id, a.legal_entity_id, a.provider_account_id, a.livemode
      FROM private.settlement_accounts AS a
     WHERE a.tenant_id = tenant_guard.current_tenant_id() AND a.id = p_account_id
  ), transfers AS MATERIALIZED (
    SELECT DISTINCT x.id
      FROM account AS a
      JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
      CROSS JOIN LATERAL (VALUES (p.balance_transaction_id), (p.failure_balance_transaction_id)) AS x(id)
     WHERE x.id IS NOT NULL
  ), facts AS (
    SELECT a.legal_entity_id, a.provider_account_id, a.livemode, b.*,
           private.settlement_component_class(b.type, b.reporting_category) AS class,
           t.id IS NOT NULL AS transfer
      FROM account AS a
      CROSS JOIN (SELECT DISTINCT i.id FROM pg_catalog.unnest(p_component_ids) AS i(id)) AS wanted
      CROSS JOIN LATERAL (
        SELECT c.*
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = a.id AND c.component_id = wanted.id
         ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC LIMIT 1
      ) AS b
      LEFT JOIN transfers AS t ON t.id = b.component_id
  ), checked AS (
    SELECT f.*, parts.ordinary,
           CASE
             WHEN f.from_balance IS NOT TRUE THEN 'not_read'
             WHEN f.class IS NULL THEN 'unknown_kind'
             WHEN f.class IN ('payout', 'payout_reversal') THEN
               CASE WHEN f.fee = 0 AND f.fee_parts = '[]'::JSONB THEN 'transfer'
                    ELSE 'transfer_conflict' END
             WHEN f.transfer OR f.source_kind = 'payout' THEN 'transfer_conflict'
             WHEN f.class IN ('provider_fee', 'tax') AND f.fee <> 0 THEN 'two_costs'
             WHEN parts.unknown THEN 'unknown_part'
             WHEN parts.mixed THEN 'other_currency'
             WHEN parts.repeated THEN 'repeated_part'
             WHEN parts.mixed_signs THEN 'mixed_signs'
             WHEN parts.total <> f.fee THEN 'fee_differs'
             WHEN f.class IN ('provider_fee', 'tax') AND f.amount <> 0 THEN 'cost'
             WHEN f.fee = 0 THEN 'no_cost'
             ELSE 'cost'
           END AS state
      FROM facts AS f
      CROSS JOIN LATERAL (
        SELECT COALESCE(pg_catalog.sum((p.item ->> 'amount')::BIGINT), 0) AS total,
               pg_catalog.bool_or(p.item ->> 'currency' <> f.currency) AS mixed,
               pg_catalog.bool_or(p.item ->> 'type' NOT IN
                 ('stripe_fee', 'tax', 'application_fee', 'payment_method_passthrough_fee', 'withheld_tax')) AS unknown,
               pg_catalog.count(*) <> pg_catalog.count(DISTINCT p.item) AS repeated,
               pg_catalog.bool_or((p.item ->> 'amount')::BIGINT < 0)
                 AND pg_catalog.bool_or((p.item ->> 'amount')::BIGINT > 0) AS mixed_signs,
               COALESCE(pg_catalog.sum((p.item ->> 'amount')::BIGINT)
                 FILTER (WHERE p.item ->> 'type' = 'stripe_fee'), 0) AS ordinary
          FROM pg_catalog.jsonb_array_elements(f.fee_parts) AS p(item)
      ) AS parts
  )
  SELECT e.legal_entity_id, e.provider_account_id, e.livemode,
         e.component_id, e.revision, e.evidence_sha256, e.provider_created_at,
         e.balance_type, e.currency, e.source_id, e.source_kind, e.payment_intent_id,
         e.amount, e.fee, e.net, e.fee_parts, e.class, e.state,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class IN ('dispute', 'dispute_reversal') THEN 'dispute_fee' ELSE 'processor_fee' END END,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class IN ('provider_fee', 'tax') THEN -e.amount ELSE e.fee END END,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class = 'charge' AND e.type IN ('charge', 'payment')
                 AND e.source_kind = 'charge' AND e.source_id IS NOT NULL
                 AND e.ordinary BETWEEN 1 AND e.fee
                THEN e.ordinary::BIGINT ELSE 0 END END
    FROM checked AS e
$$;

REVOKE ALL ON FUNCTION private.settlement_processor_costs(UUID, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_processor_costs(UUID, TEXT[]) TO tenant_guard;
COMMENT ON FUNCTION private.settlement_processor_costs(UUID, TEXT[]) IS
  'One current cost observation per requested balance transaction. Ordinary fee is the provider portion only. Allocation also needs a posted gift, matching currency and a confirmed policy.';

-- Compare the entire frozen list with the balance, including the separately
-- retrieved debit. The page can show the payout equation even if its fees
-- still need review. A partial sum must never be shown as the total cost.
CREATE FUNCTION private.settlement_payout_cost_evidence(
  p_account_id UUID, p_payout_id TEXT, p_revision INTEGER)
RETURNS JSONB
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH pinned AS MATERIALIZED (
    SELECT m.component_id, m.component_revision, FALSE AS debit
      FROM private.settlement_snapshot_members AS m
     WHERE m.settlement_account_id = p_account_id AND m.payout_id = p_payout_id
       AND m.snapshot_revision = p_revision
    UNION ALL
    SELECT s.debit_component_id, s.debit_revision, TRUE
      FROM private.settlement_snapshots AS s
     WHERE s.settlement_account_id = p_account_id AND s.payout_id = p_payout_id
       AND s.revision = p_revision
  ), costs AS MATERIALIZED (
    SELECT * FROM private.settlement_processor_costs(p_account_id, ARRAY(SELECT component_id FROM pinned))
  ), checked AS (
    SELECT c.cost_minor,
           CASE
             WHEN c.state IS NULL OR c.state = 'not_read' THEN 'missing'
             WHEN c.state NOT IN ('cost', 'no_cost', 'transfer') THEN 'unclassified'
             WHEN m.debit AND c.state <> 'transfer' THEN 'differs'
             WHEN (k.amount, k.fee, k.net, k.currency, k.balance_type, k.type, k.reporting_category,
                   k.fee_parts, k.source_id, k.provider_created_at, k.available_on, k.exchange_rate)
               IS DISTINCT FROM
                  (b.amount, b.fee, b.net, b.currency, b.balance_type, b.type, b.reporting_category,
                   b.fee_parts, b.source_id, b.provider_created_at, b.available_on, b.exchange_rate)
               OR k.source_kind <> b.source_kind OR k.payment_intent_id <> b.payment_intent_id
               THEN 'differs'
             ELSE c.state
           END AS state
      FROM pinned AS m
      LEFT JOIN costs AS c ON c.component_id = m.component_id
      LEFT JOIN private.settlement_components AS k
        ON k.settlement_account_id = p_account_id AND k.component_id = m.component_id
       AND k.revision = m.component_revision
      LEFT JOIN private.settlement_components AS b
        ON b.settlement_account_id = p_account_id AND b.component_id = c.component_id
       AND b.revision = c.revision
  )
  SELECT pg_catalog.jsonb_build_object(
    'cost_count', pg_catalog.count(*) FILTER (WHERE state = 'cost'),
    'missing', pg_catalog.count(*) FILTER (WHERE state = 'missing'),
    'unclassified', pg_catalog.count(*) FILTER (WHERE state = 'unclassified'),
    'differs', pg_catalog.count(*) FILTER (WHERE state = 'differs'),
    'total_minor', CASE WHEN pg_catalog.bool_and(state IN ('cost', 'no_cost', 'transfer'))
                       THEN COALESCE(pg_catalog.sum(cost_minor), 0) END)
    FROM checked HAVING pg_catalog.count(*) > 0
$$;

REVOKE ALL ON FUNCTION private.settlement_payout_cost_evidence(UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_payout_cost_evidence(UUID, TEXT, INTEGER) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_payout(
  p_tenant_id UUID, p_legal_entity_id UUID, p_payout_id TEXT, p_after TEXT,
  p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_payout RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');
  IF (p_limit BETWEEN 1 AND 200 AND p_payout_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'payouts_request_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT e.legal_entity_id, e.problem INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;
  -- Resolve membership and attribution in one statement, including the check
  -- of a continuation against the same rows used for its page and totals.
  SELECT e.entry,
         CASE WHEN e.state IN ('exact', 'unknown_kind', 'differs')
                   AND (p_after IS NULL OR p_after ~ '^1/txn_[0-9a-f]{64}$') THEN
           private.settlement_payout_composition(v_ctx.tenant_id, e.settlement_account_id,
             e.payout_id, e.snapshot_revision, p_after, p_limit) END AS composition,
         CASE WHEN e.state = 'exact' THEN
           private.settlement_payout_cost_evidence(
             e.settlement_account_id, e.payout_id, e.snapshot_revision) END AS cost_evidence
    INTO v_payout
    FROM private.settlement_payout_entries(
      v_ctx.tenant_id, v_entity, p_payout_id, NULL, NULL, 1) AS e;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF p_after IS NOT NULL AND v_payout.composition IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'list_changed');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'payout', v_payout.entry,
    'composition', v_payout.composition,
    'cost_evidence', v_payout.cost_evidence,
    'bank_account_count', (
      SELECT pg_catalog.count(*) FROM private.tenant_bank_accounts AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = v_entity
         AND a.currency = v_payout.entry ->> 'currency'),
    'bank_lines', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'observation_id', b.observation_id,
               'bank_account', a.label,
               'bank_date', b.bank_date,
               'description', b.description,
               'amount_minor', b.amount_minor,
               'difference_minor', b.difference_minor) ORDER BY b.place), '[]'::JSONB)
        FROM private.settlement_payout_bank_lines(v_ctx.tenant_id, v_entity,
               v_payout.entry ->> 'currency', (v_payout.entry ->> 'amount_minor')::BIGINT,
               (v_payout.entry ->> 'arrival_date')::DATE, v_payout.entry ->> 'status')
               WITH ORDINALITY AS b(observation_id, bank_account_id, bank_date,
                 description, amount_minor, difference_minor, place)
        JOIN private.tenant_bank_accounts AS a
          ON a.tenant_id = v_ctx.tenant_id AND a.id = b.bank_account_id));
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
