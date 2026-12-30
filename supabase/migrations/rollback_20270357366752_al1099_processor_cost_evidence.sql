-- AL-1099. This reader keeps no state. Removing it leaves the immutable
-- observations and payout snapshots in place. Do not cascade to dependents.
BEGIN;
SET LOCAL lock_timeout = '5s';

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
             e.payout_id, e.snapshot_revision, p_after, p_limit) END AS composition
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

DROP FUNCTION private.settlement_payout_cost_evidence(UUID, TEXT, INTEGER);
DROP FUNCTION private.settlement_processor_costs(UUID, TEXT[]);
COMMIT;
