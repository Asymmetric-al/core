-- EXPAND-EXCEPTION: Every function REVOKE clears the default PUBLIC grant on a function this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1042
-- AL-1042 (Phase 20, P20-02): each source family stays dark on its own until
-- its producer's exact contract is ready.
--
-- 1. private.accounting_source_contracts(): the closed list. One family for
--    each producer contract of Phase 20 D1: posted contributions (Phase 13),
--    credit adjustments (Phase 14), frozen Deposit Groups (Phase 15) and the
--    expense handoff (Phase 21, whose occurrence catalog D18 closes). Each
--    names its owner, the one contract version Core supports and the
--    occurrence types it may offer. A new family is a new migration, and a
--    declaration may name only types in this list, so a new type ships with
--    the migration that extends it. The four expense types without a prefix
--    are D18's launch catalog. phase21_d16.cause_linked_correction@1 corrects
--    only a phase21_d16 predecessor; every other expense correction is
--    expense_accounting_correction.
-- 2. private.accounting_source_readiness_changes: what a producer declared for
--    one tenant, Legal Entity and family. A change is a new row, so the newest
--    row is the current record and the rows before it are the evidence of
--    every change: from which state, to which, by what, when and why. The
--    evidence itself is named by digest only. Nothing changes or removes a
--    row. There is no second copy in public.audit_logs, which every staff
--    member of the organization can read.
-- 3. private.accounting_source_readiness(tenant, entity): the one decision.
--    Every family with 'ready', 'partly_ready' when its producer offers only
--    some of its types, or the reason it is dark. The Accounting
--    doorway shows it and private.accounting_source_admission asks it.
-- 4. private.accounting_source_admission(...): what the command that admits
--    source work (#1053) calls first. It answers 'ready' or one reason and
--    writes nothing. It waits for a readiness change in progress and holds the
--    next one back until the caller's transaction ends. It refuses any
--    isolation level but READ COMMITTED, where it could not see that change.
-- 5. private.record_accounting_source_readiness(...): the writer. No role
--    holds EXECUTE but its owner. A producer's own migration grants it. A
--    producer command owned by tenant_guard also needs INSERT on the table
--    and an insert policy keyed on the guard's tenant, from that migration.
-- 6. tenant_guard.read_accounting_doorway, replaced whole with
--    'source_families' added to a found answer.
-- 7. A record counts only in an environment of the kind it was made in. Core
--    keeps the kind (disposable, shared, production) and no identity of the
--    database, so a producer records its readiness again after a copy into
--    another database of the same kind.
--    private.accounting_environment() tells tenant_guard the marker's kind and
--    leaves the guard without any privilege in platform. The catalog gate lets
--    no definer outside the command schemas name one, so the marker is read by
--    private.accounting_environment_marker(), an invoker only its owner may
--    execute, as private.is_disposable_environment() is for the media purge.
--
-- No family is ready after this file: it writes no row. No reconciliation
-- run, contribution batch, gift, posted entry or receipt is read.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- public.legal_entities while the empty table is created. lock_timeout = '5s' stops rather than
-- queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE FUNCTION (42723) and
-- changes nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.accounting_source_readiness_changes') IS NOT NULL;
-- Down: rollback_20270271010000_al1042_source_family_readiness.sql, which
-- refuses while any readiness row exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_source_contracts()
RETURNS TABLE (
  ordinal INTEGER,
  source_family TEXT,
  owner_domain TEXT,
  contract_version INTEGER,
  occurrence_types TEXT[]
)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES
    (1, 'posted_contributions', 'contributions', 1,
     ARRAY['posted_contribution']),
    (2, 'credit_adjustments', 'donor_credit', 1,
     ARRAY['admitted_credit_adjustment']),
    (3, 'deposit_groups', 'offline_giving', 1,
     ARRAY['frozen_deposit_group']),
    (4, 'expense_handoffs', 'field_accounts', 1,
     ARRAY[
       'organization_paid_expense_cleared',
       'reimbursement_obligation_approved',
       'reimbursement_payment_confirmed',
       'expense_accounting_correction',
       'phase21_d16.expense_advance_issuance@1',
       'phase21_d16.expense_advance_application_effect@1',
       'phase21_d16.cash_claimant_return@1',
       'phase21_d16.expense_advance_return@1',
       'phase21_d16.cause_linked_correction@1'
     ]);
$$;

ALTER FUNCTION private.accounting_source_contracts() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_source_contracts()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_source_contracts() TO tenant_guard;

CREATE FUNCTION private.accounting_environment_marker()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.environment_kind();
$$;

ALTER FUNCTION private.accounting_environment_marker() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_environment_marker()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.accounting_environment()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.accounting_environment_marker();
$$;

ALTER FUNCTION private.accounting_environment() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_environment()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_environment() TO tenant_guard;

CREATE TABLE private.accounting_source_readiness_changes (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  source_family TEXT NOT NULL
    CONSTRAINT accounting_source_readiness_family_check CHECK (source_family IN (
      'posted_contributions', 'credit_adjustments', 'deposit_groups', 'expense_handoffs'
    )),
  revision BIGINT NOT NULL
    CONSTRAINT accounting_source_readiness_revision_check CHECK (revision >= 1),
  environment TEXT NOT NULL
    CONSTRAINT accounting_source_readiness_environment_check
      CHECK (environment IN ('disposable', 'shared', 'production')),
  is_enabled BOOLEAN NOT NULL,
  owner_domain TEXT NOT NULL,
  contract_version INTEGER NOT NULL
    CONSTRAINT accounting_source_readiness_version_check CHECK (contract_version >= 1),
  attributes_legal_entity BOOLEAN NOT NULL,
  occurrence_types TEXT[] NOT NULL
    CONSTRAINT accounting_source_readiness_types_check
      CHECK (pg_catalog.cardinality(occurrence_types) >= 1),
  evidence_sha256 TEXT NOT NULL
    CONSTRAINT accounting_source_readiness_evidence_check
      CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  proved_at TIMESTAMPTZ NOT NULL,
  valid_until TIMESTAMPTZ NOT NULL,
  change_reason TEXT NOT NULL
    CONSTRAINT accounting_source_readiness_reason_check CHECK (change_reason IN (
      'contract_certified', 'evidence_renewed', 'contract_changed', 'fault_found', 'contract_withdrawn'
    )),
  recorded_by TEXT NOT NULL
    CONSTRAINT accounting_source_readiness_recorded_by_check
      CHECK (recorded_by ~ '^[a-z0-9][a-z0-9_.:-]{2,99}$'),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, legal_entity_id, source_family, revision),
  CONSTRAINT accounting_source_readiness_window_check CHECK (valid_until > proved_at),
  CONSTRAINT accounting_source_readiness_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_source_readiness_changes OWNER TO postgres;
ALTER TABLE private.accounting_source_readiness_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_source_readiness_changes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_source_readiness_changes
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE private.accounting_source_readiness_changes TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_source_readiness_changes
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_source_readiness_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_source_readiness_changes
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_source_readiness_changes
  ENABLE ALWAYS TRIGGER accounting_source_readiness_no_mutate;

CREATE TRIGGER accounting_source_readiness_no_truncate
  BEFORE TRUNCATE ON private.accounting_source_readiness_changes
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_source_readiness_changes
  ENABLE ALWAYS TRIGGER accounting_source_readiness_no_truncate;

COMMENT ON TABLE private.accounting_source_readiness_changes IS
  'What each source producer declared about its accounting contract, one appended row per change. It carries no gift, amount, donor or provider fact (AL-1042).';

CREATE FUNCTION private.accounting_source_readiness(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS TABLE (
  ordinal INTEGER,
  source_family TEXT,
  status TEXT,
  occurrence_types TEXT[]
)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.ordinal,
         c.source_family,
         CASE
           WHEN r.revision IS NULL
             OR r.environment IS DISTINCT FROM (SELECT private.accounting_environment())
             THEN 'not_recorded'
           WHEN r.is_enabled IS NOT TRUE THEN 'disabled'
           WHEN r.contract_version IS DISTINCT FROM c.contract_version
             OR r.owner_domain IS DISTINCT FROM c.owner_domain
             THEN 'contract_unsupported'
           WHEN r.attributes_legal_entity IS NOT TRUE THEN 'entity_not_attributed'
           WHEN (r.proved_at <= pg_catalog.clock_timestamp()
                 AND r.valid_until > pg_catalog.clock_timestamp()) IS NOT TRUE
             THEN 'evidence_stale'
           WHEN (r.occurrence_types @> c.occurrence_types) IS NOT TRUE THEN 'partly_ready'
           ELSE 'ready'
         END,
         r.occurrence_types
    FROM private.accounting_source_contracts() AS c
    LEFT JOIN LATERAL (
      SELECT h.*
        FROM private.accounting_source_readiness_changes AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.legal_entity_id = p_legal_entity_id
         AND h.source_family = c.source_family
       ORDER BY h.revision DESC
       LIMIT 1
    ) AS r ON TRUE;
$$;

ALTER FUNCTION private.accounting_source_readiness(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_source_readiness(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_source_readiness(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.accounting_source_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_occurrence_type TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_contract RECORD;
  v_current RECORD;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT c.contract_version, c.occurrence_types
    INTO v_contract
    FROM private.accounting_source_contracts() AS c
   WHERE c.source_family = p_source_family;

  IF NOT FOUND THEN
    RETURN 'source_family_unknown';
  ELSIF (p_occurrence_type = ANY (v_contract.occurrence_types)) IS NOT TRUE THEN
    RETURN 'occurrence_unknown';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      pg_catalog.format('accounting_source:%s:%s:%s', p_tenant_id, p_legal_entity_id, p_source_family), 0
    )
  );

  SELECT s.status, s.occurrence_types
    INTO v_current
    FROM private.accounting_source_readiness(p_tenant_id, p_legal_entity_id) AS s
   WHERE s.source_family = p_source_family;

  IF (v_current.status IN ('ready', 'partly_ready')) IS NOT TRUE THEN
    RETURN COALESCE(v_current.status, 'not_recorded');
  ELSIF p_contract_version IS DISTINCT FROM v_contract.contract_version THEN
    RETURN 'contract_unsupported';
  ELSIF (p_occurrence_type = ANY (v_current.occurrence_types)) IS NOT TRUE THEN
    RETURN 'occurrence_not_offered';
  END IF;

  RETURN 'ready';
END;
$$;

ALTER FUNCTION private.accounting_source_admission(UUID, UUID, TEXT, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_source_admission(UUID, UUID, TEXT, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_source_admission(UUID, UUID, TEXT, INTEGER, TEXT)
  TO tenant_guard;

CREATE FUNCTION private.record_accounting_source_readiness(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_expected_revision BIGINT,
  p_is_enabled BOOLEAN,
  p_owner_domain TEXT,
  p_contract_version INTEGER,
  p_attributes_legal_entity BOOLEAN,
  p_occurrence_types TEXT[],
  p_evidence_sha256 TEXT,
  p_proved_at TIMESTAMPTZ,
  p_valid_until TIMESTAMPTZ,
  p_change_reason TEXT,
  p_recorded_by TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_revision BIGINT;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF NOT EXISTS (
       SELECT 1
         FROM private.accounting_source_contracts() AS c
        WHERE c.source_family = p_source_family
          AND c.owner_domain = p_owner_domain
          AND c.occurrence_types @> p_occurrence_types
     )
     OR p_expected_revision IS NULL
     OR (p_proved_at <= pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_source_readiness_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('accounting_source:%s:%s:%s', p_tenant_id, p_legal_entity_id, p_source_family), 0
    )
  );

  SELECT COALESCE(pg_catalog.max(h.revision), 0)
    INTO v_revision
    FROM private.accounting_source_readiness_changes AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.legal_entity_id = p_legal_entity_id
     AND h.source_family = p_source_family;

  IF p_expected_revision <> v_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_revision);
  END IF;

  INSERT INTO private.accounting_source_readiness_changes (
    tenant_id, legal_entity_id, source_family, revision, environment, is_enabled,
    owner_domain, contract_version, attributes_legal_entity, occurrence_types,
    evidence_sha256, proved_at, valid_until, change_reason, recorded_by
  )
  VALUES (
    p_tenant_id, p_legal_entity_id, p_source_family, v_revision + 1,
    private.accounting_environment(), p_is_enabled, p_owner_domain, p_contract_version,
    p_attributes_legal_entity, p_occurrence_types, p_evidence_sha256, p_proved_at,
    p_valid_until, p_change_reason, p_recorded_by
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'revision', v_revision + 1);
END;
$$;

ALTER FUNCTION private.record_accounting_source_readiness(
  UUID, UUID, TEXT, BIGINT, BOOLEAN, TEXT, INTEGER, BOOLEAN, TEXT[], TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT
) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_accounting_source_readiness(
  UUID, UUID, TEXT, BIGINT, BOOLEAN, TEXT, INTEGER, BOOLEAN, TEXT[], TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT
) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_doorway(
  p_tenant_id UUID,
  p_legal_entity_id UUID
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
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', le.tenant_id,
           'legal_entity_id', le.id,
           'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
           'revision', COALESCE(r.revision, 0),
           'started_at', r.started_at,
           'observed_at', pg_catalog.statement_timestamp(),
           'source_families', (
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'source_family', s.source_family, 'status', s.status
                      ) ORDER BY s.ordinal
                    )
               FROM private.accounting_source_readiness(le.tenant_id, le.id) AS s
           )
         )
    INTO v_answer
    FROM public.legal_entities AS le
    LEFT JOIN public.accounting_roots AS r
      ON r.tenant_id = le.tenant_id
     AND r.legal_entity_id = le.id
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_entity;

  RETURN v_answer;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
