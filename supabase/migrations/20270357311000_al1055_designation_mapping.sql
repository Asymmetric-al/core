-- AL-1055 (Phase 20, P20-15, first part): every Designation resolves to one
-- exact Fund of Core's own books.
--
-- 1. private.accounting_mapping_versions: one line of versions per Legal
--    Entity, destination and source family, as private.accounting_policy_versions
--    is built. A version holds until the next one starts, so two never overlap.
--    It names the policy version the organization had confirmed (ADR-0246: Core
--    posts nothing that depends on a policy nobody confirmed).
--    The destination is Core's own ledger and nothing else. It is named by its
--    kind, not by a row of private.accounting_destinations, because Finance maps
--    while the books are being prepared and that row exists only once they
--    start. An entity has one Core ledger, so the kind names it exactly. The
--    slice that adds QuickBooks or Xero widens the check, and adds its own
--    company and target columns; the rows written here stay as they are.
-- 2. private.accounting_mapping_assignments: the Fund each missionary has in a
--    version. The target is Giving's own Fund, by key: no copy and no name. The
--    key also proves the same organization and Legal Entity, and that it is not
--    the reserved fee-cover Fund. Rows and text are proved equal when they are
--    written, and a version never gains a row afterwards.
-- 3. private.accounting_mapping_content(...): the one builder of a version's
--    text. The fixed rule is written there: a gift to a Designation that is not
--    a missionary goes to that Designation's own Fund, the reserved fee-cover
--    Fund included, also when Giving has closed it, because a closed Fund still
--    takes what Giving posts there. A missionary's gift goes to the Fund assigned
--    to the missionary. There is no default and no fallback.
-- 4. private.accounting_mapping_books(...): whether Core's ledger keeps the
--    entity's books, or a preparation for it is open. Everyone else has no
--    mapping and gets no question about one.
-- 5. private.accounting_mapping_in_force(...) and
--    private.accounting_mapping_resolution(...): the version that counts now, and
--    what one pinned version answers for posted gift lines. Every line asked for
--    gets exactly one row: a Fund and why, or needs_mapping and why. The only
--    fact read live is whether Giving still has the assigned Fund open.
-- 6. private.accounting_mapping_coverage(...): the manifest over the coverage
--    units of admitted effects (#1053). It answers a text and its digest, or the
--    problem that stops it, and stores nothing. The release (#1062, #1063) pins it.
-- 7. private.accounting_mapping_waiting(...): how many posted gifts, and how much
--    money, a missionary without a usable Fund holds back. It counts gifts dated
--    from the opening of the books that Core will record, so not a gift recorded
--    outside Asym, a void, a written-off gift, a test payment in production, or
--    one already in the books.
-- 8. tenant_guard.read_accounting_fund_mapping (accounting.view) and
--    tenant_guard.activate_accounting_fund_mapping (accounting.manage_setup), with
--    their public wrappers. The reader masks a worker's name as the staff giving
--    report does. An activation names the version it replaces and only what
--    changes, so an assignment whose Fund was closed meanwhile is kept as it is,
--    keeps answering needs_mapping, and never holds back the others.
--
-- gift_toward_missionary stays a waiting reason of private.accounting_gift_kind
-- and stays in the policy's not_covered_yet. Nothing posts.
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks. An activation locks, in this order: the tenant row FOR SHARE, the
-- caller's assignment FOR SHARE, accounting_books of the organization (shared),
-- accounting_policy of the organization (shared), accounting_mapping of the
-- organization (exclusive), the assigned Funds FOR KEY SHARE in the order of
-- their ids, then the key-share locks of the foreign keys. So it follows a
-- start of the books or a policy that is being saved, and they wait for it.
-- Giving takes none of the advisory locks and reads neither table. Closing a
-- Fund in Giving waits only for an activation that is being written at that
-- moment, exactly as it waits for a gift that is being posted to that Fund; an
-- activation that comes second reads the closed Fund and is refused.
-- A release that pins a version takes accounting_mapping shared, after
-- accounting_policy.
-- This file itself takes SHARE ROW EXCLUSIVE on public.tenants,
-- public.accounting_roots, public.funds, public.missionaries and
-- private.accounting_policy_versions while the empty tables are created.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.accounting_mapping_versions') IS NOT NULL;
-- Down: rollback_20270357311000_al1055_designation_mapping.sql, which refuses
-- while any version exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_mapping_versions (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  destination TEXT NOT NULL
    CONSTRAINT accounting_mapping_versions_destination_check
      CHECK (destination IN ('core_ledger')),
  source_family TEXT NOT NULL
    CONSTRAINT accounting_mapping_versions_family_check
      CHECK (source_family IN ('posted_contributions')),
  version BIGINT NOT NULL
    CONSTRAINT accounting_mapping_versions_version_check CHECK (version >= 1),
  replaces_version BIGINT NOT NULL
    CONSTRAINT accounting_mapping_versions_lineage_check CHECK (replaces_version = version - 1),
  contract_version INTEGER NOT NULL
    CONSTRAINT accounting_mapping_versions_contract_check CHECK (contract_version >= 1),
  policy_version BIGINT NOT NULL,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  reason TEXT,
  effective_from TIMESTAMPTZ NOT NULL,
  activated_at TIMESTAMPTZ NOT NULL,
  activated_by UUID NOT NULL,
  activated_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, destination, source_family, version),
  CONSTRAINT accounting_mapping_versions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_mapping_versions_start_key
    UNIQUE (tenant_id, legal_entity_id, destination, source_family, effective_from),
  CONSTRAINT accounting_mapping_versions_digest_check CHECK (
    content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex')
  ),
  CONSTRAINT accounting_mapping_versions_reason_check CHECK (
    CASE WHEN version = 1 THEN reason IS NULL
         ELSE reason IS NOT NULL
              AND reason ~ '[^[:space:]]'
              AND pg_catalog.char_length(reason) <= 500
    END
  ),
  CONSTRAINT accounting_mapping_versions_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_mapping_versions_policy_fk
    FOREIGN KEY (tenant_id, legal_entity_id, source_family, policy_version)
    REFERENCES private.accounting_policy_versions
      (tenant_id, legal_entity_id, source_family, version) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_mapping_versions OWNER TO postgres;
ALTER TABLE private.accounting_mapping_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_mapping_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_mapping_versions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_mapping_versions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_mapping_versions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_mapping_versions_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_mapping_versions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_mapping_versions
  ENABLE ALWAYS TRIGGER accounting_mapping_versions_no_mutate;

CREATE TRIGGER accounting_mapping_versions_no_truncate
  BEFORE TRUNCATE ON private.accounting_mapping_versions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_mapping_versions
  ENABLE ALWAYS TRIGGER accounting_mapping_versions_no_truncate;

COMMENT ON TABLE private.accounting_mapping_versions IS
  'Which Fund of a Legal Entity''s own books each Designation goes to, one appended row per version. It carries no gift, amount, donor or worker name (AL-1055).';

CREATE TABLE private.accounting_mapping_assignments (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  destination TEXT NOT NULL,
  source_family TEXT NOT NULL,
  version BIGINT NOT NULL,
  missionary_id UUID NOT NULL,
  fund_id UUID NOT NULL,
  fund_is_fee_cover BOOLEAN NOT NULL DEFAULT false
    CONSTRAINT accounting_mapping_assignments_fund_check CHECK (NOT fund_is_fee_cover),
  PRIMARY KEY (tenant_id, legal_entity_id, destination, source_family, version, missionary_id),
  CONSTRAINT accounting_mapping_assignments_version_fk
    FOREIGN KEY (tenant_id, legal_entity_id, destination, source_family, version)
    REFERENCES private.accounting_mapping_versions
      (tenant_id, legal_entity_id, destination, source_family, version) ON DELETE RESTRICT,
  CONSTRAINT accounting_mapping_assignments_missionary_fk
    FOREIGN KEY (tenant_id, missionary_id, legal_entity_id)
    REFERENCES public.missionaries (tenant_id, id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_mapping_assignments_fund_fk
    FOREIGN KEY (tenant_id, fund_id, legal_entity_id, fund_is_fee_cover)
    REFERENCES public.funds (tenant_id, id, legal_entity_id, is_reserved_fee_cover)
    ON DELETE RESTRICT
);

ALTER TABLE private.accounting_mapping_assignments OWNER TO postgres;
ALTER TABLE private.accounting_mapping_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_mapping_assignments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_mapping_assignments
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_mapping_assignments TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_mapping_assignments
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_mapping_assignments_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_mapping_assignments
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_mapping_assignments
  ENABLE ALWAYS TRIGGER accounting_mapping_assignments_no_mutate;

CREATE TRIGGER accounting_mapping_assignments_no_truncate
  BEFORE TRUNCATE ON private.accounting_mapping_assignments
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_mapping_assignments
  ENABLE ALWAYS TRIGGER accounting_mapping_assignments_no_truncate;

COMMENT ON TABLE private.accounting_mapping_assignments IS
  'The Fund each missionary has in one mapping version. The rows say what the version''s text says (AL-1055).';

CREATE FUNCTION private.accounting_mapping_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_written RECORD;
BEGIN
  FOR v_written IN
    SELECT v.content::JSONB -> 'assignments' AS assignments,
           v.content::JSONB - 'assignments' AS facts,
           pg_catalog.jsonb_build_object(
             'destination', v.destination,
             'source_family', v.source_family,
             'contract_version', v.contract_version) AS named,
           v.content::JSONB #> '{policy,version}' = pg_catalog.to_jsonb(v.policy_version) AS policy_named,
           (SELECT COALESCE(pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'missionary_id', a.missionary_id, 'fund_id', a.fund_id)
                     ORDER BY a.missionary_id), '[]'::JSONB)
              FROM private.accounting_mapping_assignments AS a
             WHERE a.tenant_id = v.tenant_id
               AND a.legal_entity_id = v.legal_entity_id
               AND a.destination = v.destination
               AND a.source_family = v.source_family
               AND a.version = v.version) AS stored
      FROM (
        SELECT DISTINCT n.tenant_id, n.legal_entity_id, n.destination, n.source_family, n.version
          FROM new_rows AS n
      ) AS w
      JOIN private.accounting_mapping_versions AS v
        ON v.tenant_id = w.tenant_id
       AND v.legal_entity_id = w.legal_entity_id
       AND v.destination = w.destination
       AND v.source_family = w.source_family
       AND v.version = w.version
  LOOP
    IF (v_written.assignments = v_written.stored
        AND v_written.facts @> v_written.named
        AND v_written.policy_named) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounting_mapping_incomplete'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_mapping_complete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_mapping_complete()
  FROM PUBLIC, anon, authenticated, service_role;

-- A version and its rows are written by one statement, so both triggers see both.
CREATE TRIGGER accounting_mapping_versions_complete
  AFTER INSERT ON private.accounting_mapping_versions
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.accounting_mapping_complete();
ALTER TABLE private.accounting_mapping_versions
  ENABLE ALWAYS TRIGGER accounting_mapping_versions_complete;

CREATE TRIGGER accounting_mapping_assignments_complete
  AFTER INSERT ON private.accounting_mapping_assignments
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.accounting_mapping_complete();
ALTER TABLE private.accounting_mapping_assignments
  ENABLE ALWAYS TRIGGER accounting_mapping_assignments_complete;

CREATE FUNCTION private.accounting_mapping_content(
  p_destination TEXT,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_policy_version BIGINT,
  p_policy_sha256 TEXT,
  p_assignments JSONB
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'destination', p_destination,
    'source_family', p_source_family,
    'contract_version', p_contract_version,
    'policy', pg_catalog.jsonb_build_object(
      'version', p_policy_version, 'sha256', p_policy_sha256),
    'rules', pg_catalog.jsonb_build_object(
      'designation', 'its_own_fund',
      'fee_cover', 'its_own_fund',
      'missionary', 'the_assigned_fund',
      'missionary_without_a_fund', 'needs_mapping',
      'missionary_whose_fund_is_closed', 'needs_mapping'
    ),
    'assignments', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'missionary_id', a.missionary_id, 'fund_id', a.fund_id)
               ORDER BY a.missionary_id), '[]'::JSONB)
        FROM pg_catalog.jsonb_to_recordset(p_assignments) AS a(missionary_id UUID, fund_id UUID)
    )
  )::TEXT;
$$;

ALTER FUNCTION private.accounting_mapping_content(TEXT, TEXT, INTEGER, BIGINT, TEXT, JSONB)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_mapping_content(TEXT, TEXT, INTEGER, BIGINT, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_content(TEXT, TEXT, INTEGER, BIGINT, TEXT, JSONB)
  TO tenant_guard;

CREATE FUNCTION private.accounting_mapping_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT needed BOOLEAN,
  OUT started BOOLEAN,
  OUT opening_date DATE
)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT b.state = 'native' OR o.opening_date IS NOT NULL,
         b.state = 'native',
         COALESCE(k.opening_date, o.opening_date)
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
    LEFT JOIN private.accounting_native_preparations AS k
      ON k.tenant_id = p_tenant_id
     AND k.legal_entity_id = p_legal_entity_id
     AND k.preparation = b.native_preparation
    LEFT JOIN LATERAL (
      SELECT p.opening_date
        FROM private.accounting_native_preparations AS p
       WHERE p.tenant_id = p_tenant_id
         AND p.legal_entity_id = p_legal_entity_id
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_native_decisions AS d
            WHERE d.tenant_id = p.tenant_id
              AND d.legal_entity_id = p.legal_entity_id
              AND d.preparation = p.preparation)
       ORDER BY p.preparation DESC
       LIMIT 1
    ) AS o ON TRUE;
$$;

ALTER FUNCTION private.accounting_mapping_books(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_mapping_books(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_books(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.accounting_mapping_in_force(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_destination TEXT,
  p_source_family TEXT
)
RETURNS SETOF private.accounting_mapping_versions
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT v.*
    FROM private.accounting_mapping_versions AS v
   WHERE v.tenant_id = p_tenant_id
     AND v.legal_entity_id = p_legal_entity_id
     AND v.destination = p_destination
     AND v.source_family = p_source_family
   ORDER BY v.version DESC
   LIMIT 1;
$$;

ALTER FUNCTION private.accounting_mapping_in_force(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_mapping_in_force(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_in_force(UUID, UUID, TEXT, TEXT) TO tenant_guard;

CREATE FUNCTION private.accounting_mapping_resolution(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_destination TEXT,
  p_source_family TEXT,
  p_version BIGINT,
  p_posted_gift_line_ids UUID[]
)
RETURNS TABLE (
  posted_gift_line_id UUID,
  amount BIGINT,
  currency TEXT,
  outcome TEXT,
  fund_id UUID,
  basis TEXT,
  reason TEXT,
  missionary_id UUID
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_mapping_versions AS v
     WHERE v.tenant_id = p_tenant_id
       AND v.legal_entity_id = p_legal_entity_id
       AND v.destination = p_destination
       AND v.source_family = p_source_family
       AND v.version = p_version
  ) THEN
    RAISE EXCEPTION 'accounting_mapping_version_unknown'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  WITH line AS (
    SELECT asked.id AS asked_id, l.id, l.amount, l.currency, l.legal_entity_id, l.fund_id,
           l.missionary_id IS NOT NULL
             OR COALESCE(f.missionary_id IS NOT NULL OR f.fund_kind = 'missionary', false)
             OR COALESCE(l.purpose_snapshot #>> '{identity,kind}' = 'ministry_assignment', false)
             OR COALESCE(l.purpose_snapshot #>> '{identity,fund_kind}' = 'missionary', false)
             OR l.purpose_snapshot #>> '{identity,missionary_id}' IS NOT NULL AS toward_missionary,
           ARRAY(
             SELECT DISTINCT n.id
               FROM pg_catalog.unnest(ARRAY[
                 l.missionary_id::TEXT,
                 f.missionary_id::TEXT,
                 l.purpose_snapshot #>> '{identity,missionary_id}'
               ]) AS n(id)
              WHERE n.id IS NOT NULL
           ) AS missionaries
      FROM (SELECT DISTINCT u.id FROM pg_catalog.unnest(p_posted_gift_line_ids) AS u(id)) AS asked
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id AND l.id = asked.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
  ), answered AS (
    SELECT n.*, a.missionary_id AS assigned_missionary, a.fund_id AS assigned_fund,
           CASE
             WHEN n.id IS NULL THEN 'line_unknown'
             WHEN n.legal_entity_id <> p_legal_entity_id THEN 'outside_entity'
             WHEN NOT n.toward_missionary THEN NULL
             WHEN pg_catalog.cardinality(n.missionaries) <> 1 THEN 'missionary_unclear'
             WHEN a.fund_id IS NULL THEN 'missionary_not_assigned'
             WHEN t.is_active IS NOT TRUE THEN 'fund_closed'
           END AS problem
      FROM line AS n
      LEFT JOIN private.accounting_mapping_assignments AS a
        ON a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.destination = p_destination
       AND a.source_family = p_source_family
       AND a.version = p_version
       AND n.toward_missionary
       AND pg_catalog.cardinality(n.missionaries) = 1
       AND a.missionary_id::TEXT = n.missionaries[1]
      LEFT JOIN public.funds AS t
        ON t.tenant_id = a.tenant_id AND t.id = a.fund_id
  )
  SELECT r.asked_id,
         r.amount,
         r.currency,
         CASE WHEN r.problem IS NULL THEN 'resolved' ELSE 'needs_mapping' END,
         CASE WHEN r.problem IS NOT NULL THEN NULL
              WHEN r.toward_missionary THEN r.assigned_fund
              ELSE r.fund_id END,
         CASE WHEN r.problem IS NOT NULL THEN NULL
              WHEN r.toward_missionary THEN 'assignment'
              ELSE 'fixed_rule' END,
         r.problem,
         CASE WHEN r.problem IS DISTINCT FROM 'outside_entity'
                   AND pg_catalog.cardinality(r.missionaries) = 1
              THEN r.missionaries[1]::UUID END
    FROM answered AS r
   ORDER BY r.asked_id;
END;
$$;

ALTER FUNCTION private.accounting_mapping_resolution(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_mapping_resolution(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_resolution(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  TO tenant_guard;

CREATE FUNCTION private.accounting_mapping_coverage(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_destination TEXT,
  p_source_family TEXT,
  p_version BIGINT,
  p_posting_intent_ids UUID[],
  OUT outcome TEXT,
  OUT problem TEXT,
  OUT content TEXT,
  OUT content_sha256 TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_intents UUID[];
  v_mapping_sha256 TEXT;
  v_sources JSONB;
  v_units JSONB;
  v_unit_count BIGINT;
  v_line_count BIGINT;
  v_answer_count BIGINT;
  v_source_count BIGINT;
  v_amounts_agree BOOLEAN;
  v_funds_agree BOOLEAN;
  v_waiting BOOLEAN;
  v_totals JSONB;
BEGIN
  SELECT pg_catalog.array_agg(DISTINCT u.id) INTO v_intents
    FROM pg_catalog.unnest(p_posting_intent_ids) AS u(id);

  SELECT v.content_sha256 INTO v_mapping_sha256
    FROM private.accounting_mapping_versions AS v
   WHERE v.tenant_id = p_tenant_id
     AND v.legal_entity_id = p_legal_entity_id
     AND v.destination = p_destination
     AND v.source_family = p_source_family
     AND v.version = p_version;

  IF NOT FOUND THEN
    problem := 'mapping_version_unknown';
    RETURN;
  END IF;

  SELECT pg_catalog.count(*),
         pg_catalog.bool_and(
           (i.amount = e.credited AND i.amount = e.debited AND i.amount = c.covered) IS TRUE),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posting_intent_id', i.id,
             'currency', i.currency,
             'source_coverage', c.covered,
             'canonical_effect', e.credited,
             'effect_sha256', i.effect_sha256,
             'coverage_sha256', i.coverage_sha256)
           ORDER BY i.id)
    INTO v_source_count, v_amounts_agree, v_sources
    FROM private.accounting_posting_intents AS i
   CROSS JOIN LATERAL (
     SELECT pg_catalog.sum(l.credit_amount) AS credited, pg_catalog.sum(l.debit_amount) AS debited
       FROM private.accounting_effect_lines AS l
      WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id
   ) AS e
   CROSS JOIN LATERAL (
     SELECT pg_catalog.sum(u.amount) AS covered
       FROM private.accounting_coverage_units AS u
      WHERE u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
   ) AS c
   WHERE i.tenant_id = p_tenant_id
     AND i.legal_entity_id = p_legal_entity_id
     AND i.source_family = p_source_family
     AND i.id = ANY (v_intents);

  IF v_source_count = 0
     OR v_source_count IS DISTINCT FROM pg_catalog.cardinality(v_intents)::BIGINT THEN
    problem := 'posting_intent_unknown';
    RETURN;
  END IF;

  WITH unit AS MATERIALIZED (
    SELECT u.posting_intent_id, u.posted_gift_line_id, u.amount, u.currency,
           l.credit_amount, l.fund_id AS source_fund
      FROM private.accounting_coverage_units AS u
      LEFT JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = u.tenant_id
       AND l.posting_intent_id = u.posting_intent_id
       AND l.ordinal = u.covered_by_ordinal
     WHERE u.tenant_id = p_tenant_id
       AND u.posting_intent_id = ANY (v_intents)
  ), resolved AS (
    SELECT u.posting_intent_id, u.posted_gift_line_id, u.amount, u.currency,
           u.credit_amount, u.source_fund,
           r.outcome, r.fund_id, r.basis, r.reason, r.amount AS posted_amount, r.currency AS posted_currency
      FROM unit AS u
      LEFT JOIN private.accounting_mapping_resolution(
        p_tenant_id, p_legal_entity_id, p_destination, p_source_family, p_version,
        (SELECT pg_catalog.array_agg(x.posted_gift_line_id) FROM unit AS x)
      ) AS r
        ON r.posted_gift_line_id = u.posted_gift_line_id
  ), total AS (
    SELECT t.currency,
           pg_catalog.jsonb_build_object(
             'currency', t.currency,
             'source_coverage', pg_catalog.sum(t.amount),
             'canonical_effect', pg_catalog.sum(t.credit_amount),
             'resolved', COALESCE(pg_catalog.sum(t.amount) FILTER (WHERE t.outcome = 'resolved'), 0),
             'needs_mapping', COALESCE(pg_catalog.sum(t.amount) FILTER (WHERE t.outcome = 'needs_mapping'), 0)
           ) AS amounts
      FROM resolved AS t
     GROUP BY t.currency
  )
  SELECT pg_catalog.count(*),
         pg_catalog.count(DISTINCT t.posted_gift_line_id),
         pg_catalog.count(t.outcome),
         v_amounts_agree AND pg_catalog.bool_and(
           (t.amount = t.posted_amount
            AND t.amount = t.credit_amount
            AND t.currency = t.posted_currency) IS TRUE),
         pg_catalog.bool_and(
           t.basis IS DISTINCT FROM 'fixed_rule' OR (t.fund_id = t.source_fund) IS TRUE),
         pg_catalog.bool_or(t.outcome = 'needs_mapping'),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posting_intent_id', t.posting_intent_id,
             'posted_gift_line_id', t.posted_gift_line_id,
             'amount', t.amount,
             'currency', t.currency
           ) || CASE WHEN t.outcome = 'resolved'
                  THEN pg_catalog.jsonb_build_object('fund_id', t.fund_id, 'basis', t.basis)
                  ELSE pg_catalog.jsonb_build_object('needs_mapping', t.reason) END
           ORDER BY t.posting_intent_id, t.posted_gift_line_id),
         (SELECT pg_catalog.jsonb_agg(s.amounts ORDER BY s.currency COLLATE "C") FROM total AS s)
    INTO v_unit_count, v_line_count, v_answer_count, v_amounts_agree, v_funds_agree, v_waiting,
         v_units, v_totals
    FROM resolved AS t;

  IF v_line_count <> v_unit_count THEN
    problem := 'line_covered_twice';
    RETURN;
  ELSIF v_answer_count <> v_unit_count THEN
    problem := 'line_not_answered';
    RETURN;
  ELSIF v_amounts_agree IS NOT TRUE THEN
    problem := 'amounts_differ';
    RETURN;
  ELSIF v_funds_agree IS NOT TRUE THEN
    problem := 'fund_differs';
    RETURN;
  END IF;

  outcome := CASE WHEN v_waiting THEN 'needs_mapping' ELSE 'covered' END;
  content := pg_catalog.jsonb_build_object(
    'manifest_version', 1,
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'destination', p_destination,
    'source_family', p_source_family,
    'mapping', pg_catalog.jsonb_build_object('version', p_version, 'sha256', v_mapping_sha256),
    'outcome', outcome,
    'sources', v_sources,
    'units', v_units,
    'totals', v_totals
  )::TEXT;
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;

ALTER FUNCTION private.accounting_mapping_coverage(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_mapping_coverage(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_coverage(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  TO tenant_guard;

CREATE FUNCTION private.accounting_mapping_waiting(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE,
  p_missionary_ids UUID[]
)
RETURNS TABLE (
  missionary_id UUID,
  currency TEXT,
  gifts BIGINT,
  amount BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT l.missionary_id,
         g.currency,
         pg_catalog.count(DISTINCT l.posted_gift_id),
         pg_catalog.sum(l.amount + c.corrected)::BIGINT
    FROM private.posted_gift_line_targets AS l
    JOIN public.posted_gifts AS g
      ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
   CROSS JOIN LATERAL (
     SELECT COALESCE(pg_catalog.sum(e.amount_delta_cents), 0) AS corrected
       FROM public.posted_gift_entries AS e
      WHERE e.tenant_id = l.tenant_id
        AND e.posted_gift_id = l.posted_gift_id
        AND e.posted_gift_line_id = l.id
        AND e.entry_kind = 'correction_delta'
   ) AS c
    LEFT JOIN public.payment_account_bindings AS b
      ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
   WHERE l.tenant_id = p_tenant_id
     AND g.legal_entity_id = p_legal_entity_id
     AND l.missionary_id = ANY (p_missionary_ids)
     AND l.amount + c.corrected > 0
     AND g.gift_date >= p_from
     AND NOT g.recorded_outside_asym
     AND (b.livemode IS NOT FALSE
          OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
     AND NOT EXISTS (
       SELECT 1 FROM public.posted_gift_entries AS e
        WHERE e.tenant_id = g.tenant_id
          AND e.posted_gift_id = g.id
          AND e.entry_kind IN ('void', 'write_off'))
     AND NOT EXISTS (
       SELECT 1 FROM public.posted_gift_successors AS s
        WHERE s.tenant_id = g.tenant_id
          AND s.posted_gift_id = g.id
          AND s.action = 'imported_void')
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = g.tenant_id
          AND i.posted_gift_id = g.id)
   GROUP BY 1, 2;
END;
$$;

ALTER FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[]) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_fund_mapping(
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
  v_books RECORD;
  v_policy private.accounting_policy_versions;
  v_contract INTEGER;
  v_mapping private.accounting_mapping_versions;
  v_missionaries JSONB;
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

  SELECT b.needed, b.started, b.opening_date
    INTO v_books
    FROM private.accounting_mapping_books(v_ctx.tenant_id, v_entity) AS b;

  IF v_books.needed IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_needed');
  END IF;

  SELECT c.contract_version INTO v_contract
    FROM private.accounting_source_contracts() AS c
   WHERE c.source_family = 'posted_contributions';

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, 'posted_contributions');

  SELECT * INTO v_mapping
    FROM private.accounting_mapping_in_force(
      v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions');

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', y.id, 'name', y.name, 'fund_id', y.fund_id, 'needs', y.needs,
             'removed', y.removed)
           ORDER BY pg_catalog.lower(y.name), y.id), '[]'::JSONB)
    INTO v_missionaries
    FROM (
      SELECT m.id, a.fund_id, p.import_archived_at IS NOT NULL AS removed,
             CASE WHEN a.fund_id IS NULL THEN 'not_assigned'
                  WHEN f.is_active IS NOT TRUE THEN 'fund_closed'
             END AS needs,
             CASE WHEN p.security_level IN ('standard', 'sensitive')
                  THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
                  ELSE COALESCE(
                    private.worker_public_name_in_tenant(v_ctx.tenant_id, m.id), 'Name withheld')
             END AS name
        FROM public.missionaries AS m
        JOIN public.parties AS p
          ON p.tenant_id = m.tenant_id AND p.id = m.party_id
        LEFT JOIN private.accounting_mapping_assignments AS a
          ON a.tenant_id = m.tenant_id
         AND a.legal_entity_id = m.legal_entity_id
         AND a.destination = 'core_ledger'
         AND a.source_family = 'posted_contributions'
         AND a.version = v_mapping.version
         AND a.missionary_id = m.id
        LEFT JOIN public.funds AS f
          ON f.tenant_id = a.tenant_id AND f.id = a.fund_id
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.legal_entity_id = v_entity
    ) AS y;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           (y.missionary OPERATOR(pg_catalog.-) 'removed') OPERATOR(pg_catalog.||) pg_catalog.jsonb_build_object(
             'waiting', COALESCE(w.money, '[]'::JSONB))
           ORDER BY y.place), '[]'::JSONB)
    INTO v_missionaries
    FROM pg_catalog.jsonb_array_elements(v_missionaries)
           WITH ORDINALITY AS y(missionary, place)
    LEFT JOIN (
      SELECT g.missionary_id,
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'currency', g.currency, 'gifts', g.gifts, 'amount', g.amount)
               ORDER BY g.currency COLLATE "C") AS money
        FROM private.accounting_mapping_waiting(
          v_ctx.tenant_id, v_entity, v_books.opening_date,
          ARRAY(
            SELECT (x.missionary ->> 'id')::UUID
              FROM pg_catalog.jsonb_array_elements(v_missionaries) AS x(missionary)
             WHERE x.missionary ->> 'needs' IS NOT NULL)) AS g
       GROUP BY g.missionary_id
    ) AS w ON w.missionary_id = (y.missionary ->> 'id')::UUID
   WHERE w.money IS NOT NULL
      OR y.missionary ->> 'fund_id' IS NOT NULL
      OR (y.missionary ->> 'removed')::BOOLEAN IS NOT TRUE;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'books', CASE WHEN v_books.started THEN 'started' ELSE 'being_prepared' END,
    'opening_date', v_books.opening_date,
    'policy_confirmed', (v_policy.contract_version = v_contract) IS TRUE,
    'version', COALESCE(v_mapping.version, 0),
    'missionaries', v_missionaries,
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', f.id,
                 'name', f.name,
                 'restriction_class', f.restriction_class,
                 'is_active', f.is_active IS TRUE)
               ORDER BY pg_catalog.lower(f.name), f.id), '[]'::JSONB)
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.missionary_id IS NULL
         AND f.fund_kind NOT IN ('missionary', 'system')
         AND (f.is_active IS TRUE OR EXISTS (
           SELECT 1 FROM private.accounting_mapping_assignments AS a
            WHERE a.tenant_id = v_ctx.tenant_id
              AND a.legal_entity_id = v_entity
              AND a.destination = 'core_ledger'
              AND a.source_family = 'posted_contributions'
              AND a.version = v_mapping.version
              AND a.fund_id = f.id))
    ),
    'versions', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'version', v.version,
                 'content_sha256', v.content_sha256,
                 'reason', v.reason,
                 'effective_from', v.effective_from,
                 'activated_by_name', NULLIF(
                   private.profile_display_name(v.activated_by), v.activated_by::TEXT))
               ORDER BY v.version DESC), '[]'::JSONB)
        FROM private.accounting_mapping_versions AS v
       WHERE v.tenant_id = v_ctx.tenant_id
         AND v.legal_entity_id = v_entity
         AND v.destination = 'core_ledger'
         AND v.source_family = 'posted_contributions'
         AND v.version <= COALESCE(v_mapping.version, 0)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_fund_mapping(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_fund_mapping(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.activate_accounting_fund_mapping(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_version BIGINT,
  p_changes JSONB,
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
  v_contract INTEGER;
  v_policy private.accounting_policy_versions;
  v_mapping private.accounting_mapping_versions;
  v_replayed private.accounting_mapping_versions;
  v_replaced JSONB;
  v_well_formed BOOLEAN;
  v_version BIGINT;
  v_assignments JSONB;
  v_content TEXT;
  v_digest TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_version IS NULL
     OR p_expected_version < 0
     OR p_changes IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_mapping_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_mapping:' || v_ctx.tenant_id::TEXT, 0)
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

  v_well_formed := pg_catalog.jsonb_typeof(p_changes) = 'array';

  IF v_well_formed THEN
    SELECT COALESCE(pg_catalog.bool_and(
             CASE WHEN pg_catalog.jsonb_typeof(c.entry) = 'object'
               THEN pg_catalog.jsonb_exists(c.entry, 'fund_id')
                    AND c.entry - 'missionary_id' - 'fund_id' = '{}'::JSONB
                    AND pg_catalog.jsonb_typeof(c.entry -> 'missionary_id') = 'string'
                    AND pg_catalog.pg_input_is_valid(c.entry ->> 'missionary_id', 'uuid')
                    AND (c.entry -> 'fund_id' = 'null'::JSONB
                         OR (pg_catalog.jsonb_typeof(c.entry -> 'fund_id') = 'string'
                             AND pg_catalog.pg_input_is_valid(c.entry ->> 'fund_id', 'uuid')))
             END IS TRUE), true)
      INTO v_well_formed
      FROM pg_catalog.jsonb_array_elements(p_changes) AS c(entry);
  END IF;

  IF v_well_formed THEN
    SELECT pg_catalog.count(*) = pg_catalog.count(DISTINCT c.missionary_id)
      INTO v_well_formed
      FROM pg_catalog.jsonb_to_recordset(p_changes) AS c(missionary_id UUID, fund_id UUID);
  END IF;

  IF NOT v_well_formed THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'changes_malformed');
  END IF;

  SELECT * INTO v_replayed
    FROM private.accounting_mapping_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.command_id = p_command_id;

  IF v_replayed.command_id IS NULL THEN
    SELECT * INTO v_mapping
      FROM private.accounting_mapping_in_force(
        v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions');
    v_replaced := COALESCE(v_mapping.content::JSONB -> 'assignments', '[]'::JSONB);
  ELSE
    SELECT COALESCE((
      SELECT v.content::JSONB -> 'assignments'
        FROM private.accounting_mapping_versions AS v
       WHERE v.tenant_id = v_replayed.tenant_id
         AND v.legal_entity_id = v_replayed.legal_entity_id
         AND v.destination = v_replayed.destination
         AND v.source_family = v_replayed.source_family
         AND v.version = v_replayed.replaces_version
    ), '[]'::JSONB) INTO v_replaced;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('missionary_id', n.missionary_id, 'fund_id', n.fund_id)
           ORDER BY n.missionary_id), '[]'::JSONB)
    INTO v_assignments
    FROM (
      SELECT k.missionary_id, k.fund_id
        FROM pg_catalog.jsonb_to_recordset(v_replaced) AS k(missionary_id UUID, fund_id UUID)
       WHERE NOT EXISTS (
         SELECT 1
           FROM pg_catalog.jsonb_to_recordset(p_changes) AS c(missionary_id UUID, fund_id UUID)
          WHERE c.missionary_id = k.missionary_id)
      UNION ALL
      SELECT c.missionary_id, c.fund_id
        FROM pg_catalog.jsonb_to_recordset(p_changes) AS c(missionary_id UUID, fund_id UUID)
       WHERE c.fund_id IS NOT NULL
    ) AS n;

  IF v_replayed.command_id IS NOT NULL THEN
    IF (v_replayed.activated_by = v_ctx.actor_id
        AND v_replayed.legal_entity_id = v_entity
        AND v_replayed.replaces_version = p_expected_version
        AND v_replayed.reason IS NOT DISTINCT FROM v_reason
        AND v_replayed.content::JSONB -> 'assignments' = v_assignments) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'version', v_replayed.version,
      'content_sha256', v_replayed.content_sha256,
      'effective_from', v_replayed.effective_from
    );
  END IF;

  IF (SELECT b.needed FROM private.accounting_mapping_books(v_ctx.tenant_id, v_entity) AS b)
     IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_in_core');
  END IF;

  v_version := COALESCE(v_mapping.version, 0);

  IF p_expected_version <> v_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'version', v_version);
  END IF;

  SELECT c.contract_version INTO v_contract
    FROM private.accounting_source_contracts() AS c
   WHERE c.source_family = 'posted_contributions';

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, 'posted_contributions');

  IF (v_policy.contract_version = v_contract) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'policy_not_confirmed');
  END IF;

  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = v_ctx.tenant_id
      AND f.id IN (
        SELECT n.fund_id
          FROM pg_catalog.jsonb_to_recordset(v_assignments) AS n(missionary_id UUID, fund_id UUID))
    ORDER BY f.id
      FOR KEY SHARE;

  v_problem := CASE
    WHEN EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_to_recordset(p_changes) AS c(missionary_id UUID, fund_id UUID)
       WHERE NOT EXISTS (
         SELECT 1 FROM public.missionaries AS m
          WHERE m.tenant_id = v_ctx.tenant_id
            AND m.legal_entity_id = v_entity
            AND m.id = c.missionary_id)
    ) THEN 'missionary_unknown'
    WHEN EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_to_recordset(p_changes) AS c(missionary_id UUID, fund_id UUID)
       WHERE c.fund_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM public.funds AS f
            WHERE f.tenant_id = v_ctx.tenant_id
              AND f.legal_entity_id = v_entity
              AND f.id = c.fund_id
              AND f.missionary_id IS NULL
              AND f.fund_kind NOT IN ('missionary', 'system'))
    ) THEN 'fund_not_allowed'
    WHEN EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_to_recordset(p_changes) AS c(missionary_id UUID, fund_id UUID)
        JOIN public.funds AS f
          ON f.tenant_id = v_ctx.tenant_id AND f.id = c.fund_id
       WHERE f.is_active IS NOT TRUE
    ) THEN 'fund_closed'
    WHEN v_version > 0 AND v_assignments = v_replaced THEN 'nothing_changed'
    WHEN v_version > 0 AND v_reason IS NULL THEN 'reason_missing'
    WHEN v_version = 0 AND v_reason IS NOT NULL THEN 'reason_not_expected'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_content := private.accounting_mapping_content(
    'core_ledger', 'posted_contributions', v_contract, v_policy.version,
    v_policy.content_sha256, v_assignments);
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex');
  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_mapping.effective_from + INTERVAL '1 microsecond'
  );

  WITH written AS (
    INSERT INTO private.accounting_mapping_versions (
      tenant_id, legal_entity_id, destination, source_family, version, replaces_version,
      contract_version, policy_version, content, content_sha256, reason,
      effective_from, activated_at, activated_by, activated_by_assignment_id, command_id
    )
    VALUES (
      v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions', v_version + 1, v_version,
      v_contract, v_policy.version, v_content, v_digest, v_reason,
      v_now, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    )
  )
  INSERT INTO private.accounting_mapping_assignments (
    tenant_id, legal_entity_id, destination, source_family, version, missionary_id, fund_id
  )
  SELECT v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions', v_version + 1,
         n.missionary_id, n.fund_id
    FROM pg_catalog.jsonb_to_recordset(v_assignments) AS n(missionary_id UUID, fund_id UUID)
   ORDER BY n.missionary_id;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'accounting_fund_mapping_activated',
    'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'destination', 'core_ledger',
      'source_family', 'posted_contributions',
      'version', v_version + 1,
      'policy_version', v_policy.version,
      'content_sha256', v_digest,
      'changed', pg_catalog.jsonb_array_length(p_changes),
      'assigned', pg_catalog.jsonb_array_length(v_assignments),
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

REVOKE ALL ON FUNCTION tenant_guard.activate_accounting_fund_mapping(
  UUID, UUID, BIGINT, JSONB, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.activate_accounting_fund_mapping(
  UUID, UUID, BIGINT, JSONB, TEXT, UUID, UUID
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_fund_mapping(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_fund_mapping(p_tenant_id, p_legal_entity_id);
$$;

ALTER FUNCTION public.read_accounting_fund_mapping(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_fund_mapping(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_fund_mapping(UUID, UUID) TO authenticated;

CREATE FUNCTION public.activate_accounting_fund_mapping(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_version BIGINT,
  p_changes JSONB,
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
  SELECT tenant_guard.activate_accounting_fund_mapping(
    p_tenant_id, p_legal_entity_id, p_expected_version, p_changes, p_reason,
    p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.activate_accounting_fund_mapping(
  UUID, UUID, BIGINT, JSONB, TEXT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.activate_accounting_fund_mapping(
  UUID, UUID, BIGINT, JSONB, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.activate_accounting_fund_mapping(
  UUID, UUID, BIGINT, JSONB, TEXT, UUID, UUID
) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
