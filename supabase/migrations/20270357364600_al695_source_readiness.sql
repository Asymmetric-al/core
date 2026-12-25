-- AL-695 (for AL-1042, AL-1053 and AL-3702): Giving checks its own posted
-- gifts for each Legal Entity and tells accounting that they are ready.
--
-- 20270271010000 (AL-1042) made the record and its one writer and left every
-- family dark until its producer declares. This file is Giving's declaration
-- for 'posted_contributions'. The other three families stay closed.
--
-- 1. tenant_guard.check_posted_gifts_contract(tenant, entity): the command.
--    It proves two things each time. The rules stand: every named constraint
--    and trigger of the four giving tables exists, is validated and is
--    switched on, a foreign key with its own system triggers. The rows agree:
--    for every posted gift of the entity the lines add up, each line has one
--    Fund or one worker of the same entity, fee cover is only in the reserved
--    Fund, an entry's line is a line of the same gift, and the revisions of a
--    gift's date have no gap. A gift without a saved purpose, without a date
--    basis, with undecided terms, in another currency or from an import keeps
--    the contract; accounting holds that one gift back with its own reason.
--    The proof takes no lock. The record is written after it by
--    private.record_accounting_source_readiness, which waits at most two
--    seconds for a release that holds the same lock. enable_nestloop is off
--    for this function: just after a large import the planner has no counts
--    yet, and a nested loop over 100,000 gifts does not end.
--    It holds for 35 days and is renewed after seven. A fault is one row with
--    is_enabled = false, not one for each run, and the next check that passes
--    certifies the contract again. It changes no giving row.
--    The answer has counts and the names of broken rules, never a gift, a
--    name or an amount. Only the SHA-256 of the evidence is stored.
-- 2. public.check_posted_gifts_contract(entity): the entry for the schedule.
--    The tenant comes from the entity's row.
-- 3. public.posted_gifts_contract_due(limit): the entities whose check is due,
--    at most 50. It reads across organizations, so postgres owns it and it
--    answers with identifiers only. Suspended and closed organizations are
--    left out. A renewal goes first where the entity's own clock says 01:00 to
--    05:00; any other waits until the ninth day, because a renewal makes an
--    open review of a release out of date. Entities with a fault come last, in
--    an order that changes each hour, so that they keep no other one waiting.
-- 4. tenant_guard may execute the writer and insert into the trail, by a
--    policy for its own tenant and this family only.
--
-- The contract version is Giving's own: 1, written in both functions and
-- never read from private.accounting_source_contracts(). If accounting moves
-- to version 2, every entity shows 'contract_unsupported' until a migration of
-- Giving replaces both functions with version 2. Then every entity is due at
-- once. A new occurrence type of this family is added the same way.
--
-- To take the contract back, a later migration of Giving writes this for each
-- entity. The schedule leaves such an entity alone until a migration declares
-- it again:
--   SELECT private.record_accounting_source_readiness(
--            r.tenant_id, r.legal_entity_id, r.source_family, r.revision, false,
--            r.owner_domain, r.contract_version, r.attributes_legal_entity,
--            r.occurrence_types, r.evidence_sha256, r.proved_at, r.valid_until,
--            'contract_withdrawn', 'giving:<migration number>')
--     FROM (SELECT DISTINCT ON (h.tenant_id, h.legal_entity_id) h.*
--             FROM private.accounting_source_readiness_changes AS h
--            WHERE h.source_family = 'posted_contributions'
--            ORDER BY h.tenant_id, h.legal_entity_id, h.revision DESC) AS r;
--
-- No row is written by this file, and no release becomes possible by it: books
-- cannot be started (private.native_books_can_start).
--
-- Locks: CREATE POLICY and GRANT take ACCESS EXCLUSIVE and SHARE UPDATE
-- EXCLUSIVE on private.accounting_source_readiness_changes for a moment.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at CREATE POLICY (42710) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.posted_gifts_contract_due(integer)') IS NOT NULL;
-- Down: rollback_20270357364600_al695_source_readiness.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE POLICY tenant_guard_giving_declares
  ON private.accounting_source_readiness_changes
  FOR INSERT TO tenant_guard
  WITH CHECK (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND source_family = 'posted_contributions'
  );

GRANT INSERT ON private.accounting_source_readiness_changes TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.record_accounting_source_readiness(
  UUID, UUID, TEXT, BIGINT, BOOLEAN, TEXT, INTEGER, BOOLEAN, TEXT[], TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT
) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.check_posted_gifts_contract(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
SET enable_nestloop = off
SET jit = off
AS $$
DECLARE
  v_version INTEGER;
  v_types TEXT[];
  v_environment TEXT;
  v_newest private.accounting_source_readiness_changes%ROWTYPE;
  v_proved_at TIMESTAMPTZ;
  v_valid_until TIMESTAMPTZ;
  v_rules JSONB;
  v_rows JSONB;
  v_counts JSONB;
  v_last_posted_at TIMESTAMPTZ;
  v_faults TEXT[];
  v_attributed BOOLEAN;
  v_is_sound BOOLEAN;
  v_evidence TEXT;
  v_answer JSONB;
  v_written JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF NOT EXISTS (
    SELECT 1
      FROM public.legal_entities AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.id = p_legal_entity_id
  ) THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = '42501';
  END IF;

  v_version := 1;
  v_types := ARRAY['posted_contribution'];
  v_environment := private.accounting_environment();

  IF v_environment IS NULL THEN
    RAISE EXCEPTION 'environment_not_marked'
      USING ERRCODE = '55000';
  END IF;

  SELECT h.*
    INTO v_newest
    FROM private.accounting_source_readiness_changes AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.legal_entity_id = p_legal_entity_id
     AND h.source_family = 'posted_contributions'
   ORDER BY h.revision DESC
   LIMIT 1;

  v_proved_at := pg_catalog.clock_timestamp();
  v_valid_until := v_proved_at + INTERVAL '35 days';

  SELECT pg_catalog.jsonb_object_agg(
           r.table_name || '.' || r.rule_name,
           CASE r.kind
             WHEN 'column' THEN EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_attribute AS a
                WHERE a.attrelid = t.oid
                  AND a.attname = r.rule_name
                  AND a.attnotnull
                  AND NOT a.attisdropped
             )
             WHEN 'constraint' THEN EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_constraint AS c
                WHERE c.conrelid = t.oid
                  AND c.conname = r.rule_name
                  AND c.convalidated
                  AND (
                    c.contype <> 'f'
                    OR (
                      SELECT pg_catalog.count(*) FILTER (WHERE g.tgenabled IN ('O', 'A')) = 4
                        FROM pg_catalog.pg_trigger AS g
                       WHERE g.tgconstraint = c.oid
                    )
                  )
             )
             ELSE EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_trigger AS g
                WHERE g.tgrelid = t.oid
                  AND g.tgname = r.rule_name
                  AND NOT g.tgisinternal
                  AND (g.tgenabled = 'A' OR (r.kind = 'trigger' AND g.tgenabled = 'O'))
             )
           END
         )
    INTO v_rules
    FROM (VALUES
      ('posted_gifts', 'tenant_id', 'column'),
      ('posted_gifts', 'legal_entity_id', 'column'),
      ('posted_gifts', 'currency', 'column'),
      ('posted_gifts', 'posted_gifts_legal_entity_currency_fk', 'constraint'),
      ('posted_gifts', 'posted_gifts_amount_check', 'constraint'),
      ('posted_gifts', 'posted_gifts_fee_cover_check', 'constraint'),
      ('posted_gifts', 'posted_gifts_lines_balance', 'trigger'),
      ('posted_gifts', 'posted_gifts_no_mutate', 'always'),
      ('posted_gifts', 'posted_gifts_no_truncate', 'always'),
      ('posted_gift_lines', 'tenant_id', 'column'),
      ('posted_gift_lines', 'posted_gift_id', 'column'),
      ('posted_gift_lines', 'legal_entity_id', 'column'),
      ('posted_gift_lines', 'currency', 'column'),
      ('posted_gift_lines', 'posted_gift_lines_gift_fk', 'constraint'),
      ('posted_gift_lines', 'posted_gift_lines_fund_fk', 'constraint'),
      ('posted_gift_lines', 'posted_gift_lines_missionary_fk', 'constraint'),
      ('posted_gift_lines', 'posted_gift_lines_target_check', 'constraint'),
      ('posted_gift_lines', 'posted_gift_lines_fee_cover_target_check', 'constraint'),
      ('posted_gift_lines', 'posted_gift_lines_amount_check', 'constraint'),
      ('posted_gift_lines', 'posted_gift_lines_balance', 'trigger'),
      ('posted_gift_lines', 'posted_gift_lines_no_mutate', 'always'),
      ('posted_gift_lines', 'posted_gift_lines_no_truncate', 'always'),
      ('posted_gift_entries', 'tenant_id', 'column'),
      ('posted_gift_entries', 'posted_gift_id', 'column'),
      ('posted_gift_entries', 'legal_entity_id', 'column'),
      ('posted_gift_entries', 'currency', 'column'),
      ('posted_gift_entries', 'posted_gift_entries_gift_fk', 'constraint'),
      ('posted_gift_entries', 'posted_gift_entries_line_fk', 'constraint'),
      ('posted_gift_entries', 'posted_gift_entries_no_mutate', 'always'),
      ('posted_gift_entries', 'posted_gift_entries_no_truncate', 'always'),
      ('contribution_dating_facts', 'tenant_id', 'column'),
      ('contribution_dating_facts', 'posted_gift_id', 'column'),
      ('contribution_dating_facts', 'legal_entity_id', 'column'),
      ('contribution_dating_facts', 'currency', 'column'),
      ('contribution_dating_facts', 'contribution_dating_facts_gift_fk', 'constraint'),
      ('contribution_dating_facts', 'contribution_dating_facts_supersedes_fk', 'constraint'),
      ('contribution_dating_facts', 'contribution_dating_facts_correction_check', 'constraint'),
      ('contribution_dating_facts', 'contribution_dating_facts_revision_key', 'constraint'),
      ('contribution_dating_facts', 'contribution_dating_facts_successor_key', 'constraint'),
      ('contribution_dating_facts', 'contribution_dating_facts_insert_guard', 'trigger'),
      ('contribution_dating_facts', 'contribution_dating_facts_no_mutate', 'always'),
      ('contribution_dating_facts', 'contribution_dating_facts_no_truncate', 'always')
    ) AS r (table_name, rule_name, kind)
    LEFT JOIN pg_catalog.pg_class AS t
      ON t.relnamespace = 'public'::pg_catalog.regnamespace
     AND t.relname = r.table_name;

  WITH gifts AS MATERIALIZED (
    SELECT g.id, g.legal_entity_id, g.currency, g.amount, g.fee_cover_amount_cents, g.posted_at
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
  ),
  line_facts AS (
    SELECT g.id AS gift_id,
           l.amount,
           l.is_fee_cover,
           (l.legal_entity_id, l.currency) IS DISTINCT FROM (g.legal_entity_id, g.currency)
             AS is_elsewhere,
           pg_catalog.num_nonnulls(l.fund_id, l.missionary_id) <> 1 AS has_no_single_target,
           (l.fund_id IS NOT NULL AND f.legal_entity_id IS DISTINCT FROM l.legal_entity_id)
             OR (l.missionary_id IS NOT NULL AND m.legal_entity_id IS DISTINCT FROM l.legal_entity_id)
             AS has_foreign_target,
           (l.is_fee_cover AND f.is_reserved_fee_cover IS NOT TRUE)
             OR (NOT l.is_fee_cover AND f.is_reserved_fee_cover IS TRUE)
             AS has_wrong_fee_fund
      FROM gifts AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posted_gift_id = g.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = l.fund_id
      LEFT JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id = l.missionary_id
  ),
  line_sums AS (
    SELECT l.gift_id,
           pg_catalog.count(*) AS line_count,
           pg_catalog.sum(l.amount) AS total,
           COALESCE(pg_catalog.sum(l.amount) FILTER (WHERE l.is_fee_cover), 0) AS fee_total,
           pg_catalog.count(*) FILTER (WHERE l.is_fee_cover) AS fee_count,
           pg_catalog.count(*) FILTER (WHERE l.is_elsewhere) AS elsewhere,
           pg_catalog.count(*) FILTER (WHERE l.has_no_single_target) AS no_single_target,
           pg_catalog.count(*) FILTER (WHERE l.has_foreign_target) AS foreign_target,
           pg_catalog.count(*) FILTER (WHERE l.has_wrong_fee_fund) AS wrong_fee_fund
      FROM line_facts AS l
     GROUP BY l.gift_id
  ),
  gift_facts AS (
    SELECT pg_catalog.count(*) AS gifts,
           COALESCE(pg_catalog.sum(s.line_count), 0) AS lines,
           pg_catalog.max(g.posted_at) AS last_posted_at,
           pg_catalog.count(*) FILTER (
             WHERE (s.total = g.amount
                    AND s.fee_total = g.fee_cover_amount_cents
                    AND s.fee_count <= 1) IS NOT TRUE
           ) AS unbalanced,
           COALESCE(pg_catalog.sum(s.elsewhere), 0) AS elsewhere,
           COALESCE(pg_catalog.sum(s.no_single_target), 0) AS no_single_target,
           COALESCE(pg_catalog.sum(s.foreign_target), 0) AS foreign_target,
           COALESCE(pg_catalog.sum(s.wrong_fee_fund), 0) AS wrong_fee_fund
      FROM gifts AS g
      LEFT JOIN line_sums AS s
        ON s.gift_id = g.id
  ),
  entry_facts AS (
    SELECT pg_catalog.count(*) AS entries,
           pg_catalog.count(*) FILTER (
             WHERE (e.legal_entity_id, e.currency) IS DISTINCT FROM (g.legal_entity_id, g.currency)
                OR (e.posted_gift_line_id IS NOT NULL
                    AND l.posted_gift_id IS DISTINCT FROM e.posted_gift_id)
           ) AS misplaced
      FROM gifts AS g
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = p_tenant_id
       AND e.posted_gift_id = g.id
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.id = e.posted_gift_line_id
  ),
  dating_facts AS (
    SELECT pg_catalog.count(*) AS dating_facts,
           pg_catalog.count(*) FILTER (
             WHERE c.revision <> 1
               AND (b.posted_gift_id = c.posted_gift_id AND b.revision = c.revision - 1) IS NOT TRUE
           ) AS gaps
      FROM gifts AS g
      JOIN public.contribution_dating_facts AS c
        ON c.tenant_id = p_tenant_id
       AND c.posted_gift_id = g.id
      LEFT JOIN public.contribution_dating_facts AS b
        ON b.tenant_id = p_tenant_id
       AND b.id = c.supersedes_dating_fact_id
  )
  SELECT pg_catalog.jsonb_build_object(
           'lines_do_not_add_up', g.unbalanced,
           'line_of_another_entity', g.elsewhere,
           'line_without_one_target', g.no_single_target,
           'target_of_another_entity', g.foreign_target,
           'fee_cover_outside_its_fund', g.wrong_fee_fund,
           'entry_of_another_gift', e.misplaced,
           'dating_revision_gap', d.gaps
         ),
         pg_catalog.jsonb_build_object(
           'gifts', g.gifts,
           'lines', g.lines,
           'entries', e.entries,
           'dating_facts', d.dating_facts
         ),
         g.last_posted_at
    INTO v_rows, v_counts, v_last_posted_at
    FROM gift_facts AS g, entry_facts AS e, dating_facts AS d;

  SELECT COALESCE(pg_catalog.array_agg(f.fault ORDER BY f.fault COLLATE "C"), ARRAY[]::TEXT[])
    INTO v_faults
    FROM (
      SELECT 'rule:' || r.key AS fault
        FROM pg_catalog.jsonb_each(v_rules) AS r
       WHERE r.value <> 'true'::JSONB
      UNION ALL
      SELECT 'rows:' || b.key
        FROM pg_catalog.jsonb_each(v_rows) AS b
       WHERE b.value <> '0'::JSONB
    ) AS f;

  v_attributed := (v_rules ->> 'posted_gifts.tenant_id')::BOOLEAN
    AND (v_rules ->> 'posted_gifts.legal_entity_id')::BOOLEAN
    AND (v_rules ->> 'posted_gifts.currency')::BOOLEAN
    AND (v_rules ->> 'posted_gifts.posted_gifts_legal_entity_currency_fk')::BOOLEAN;
  v_is_sound := pg_catalog.cardinality(v_faults) = 0;

  v_evidence := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'source_family', 'posted_contributions',
      'contract_version', v_version,
      'environment', v_environment,
      'legal_entity_id', p_legal_entity_id,
      'rules', v_rules,
      'rows', v_rows,
      'counts', v_counts,
      'last_posted_at', EXTRACT(EPOCH FROM v_last_posted_at),
      'proved_at', EXTRACT(EPOCH FROM v_proved_at)
    )::TEXT, 'UTF8'
  )), 'hex');

  v_answer := v_counts || pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_is_sound THEN 'ready' ELSE 'fault_found' END,
    'recorded', false,
    'faults', v_faults
  );

  LOOP
    IF v_newest.change_reason = 'contract_withdrawn' THEN
      RETURN v_answer || '{"outcome": "withdrawn"}'::JSONB;
    END IF;

    IF v_newest.environment = v_environment
       AND v_newest.is_enabled = v_is_sound
       AND (
         NOT v_is_sound
         OR (
           v_newest.contract_version = v_version
           AND v_newest.occurrence_types = v_types
           AND v_newest.proved_at > v_proved_at - INTERVAL '7 days'
         )
       ) THEN
      RETURN v_answer;
    END IF;

    v_written := private.record_accounting_source_readiness(
      p_tenant_id, p_legal_entity_id, 'posted_contributions',
      COALESCE(v_newest.revision, 0), v_is_sound, 'contributions', v_version,
      v_attributed, v_types, v_evidence, v_proved_at, v_valid_until,
      CASE
        WHEN NOT v_is_sound THEN 'fault_found'
        WHEN v_newest.is_enabled IS NOT TRUE
          OR v_newest.environment <> v_environment THEN 'contract_certified'
        WHEN v_newest.contract_version <> v_version
          OR v_newest.occurrence_types <> v_types THEN 'contract_changed'
        ELSE 'evidence_renewed'
      END,
      'giving:posted-gifts-contract'
    );

    IF v_written ->> 'outcome' = 'applied' THEN
      RETURN v_answer || '{"recorded": true}'::JSONB;
    END IF;

    IF v_is_sound THEN
      RETURN v_answer;
    END IF;

    SELECT h.*
      INTO v_newest
      FROM private.accounting_source_readiness_changes AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.legal_entity_id = p_legal_entity_id
       AND h.source_family = 'posted_contributions'
     ORDER BY h.revision DESC
     LIMIT 1;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.check_posted_gifts_contract(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.check_posted_gifts_contract(UUID, UUID) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.check_posted_gifts_contract(p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT e.tenant_id
    INTO v_tenant_id
    FROM public.legal_entities AS e
   WHERE e.id = p_legal_entity_id;

  IF v_tenant_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.check_posted_gifts_contract(v_tenant_id, p_legal_entity_id);
END;
$$;

ALTER FUNCTION public.check_posted_gifts_contract(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_posted_gifts_contract(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.check_posted_gifts_contract(UUID) TO service_role;

CREATE FUNCTION public.posted_gifts_contract_due(p_limit INTEGER)
RETURNS TABLE (legal_entity_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET jit = off
AS $$
  SELECT d.id
    FROM (
      SELECT e.id,
             CASE
               WHEN r.revision IS NULL
                 OR r.environment IS DISTINCT FROM (SELECT private.accounting_environment())
                 THEN 2
               WHEN NOT r.is_enabled THEN 3
               WHEN r.contract_version <> 1
                 OR r.occurrence_types <> ARRAY['posted_contribution'] THEN 2
               WHEN r.proved_at > pg_catalog.statement_timestamp() - INTERVAL '7 days' THEN NULL
               WHEN EXTRACT(HOUR FROM pg_catalog.timezone(
                      e.tax_time_zone, pg_catalog.statement_timestamp()
                    )) BETWEEN 1 AND 4 THEN 1
               WHEN r.proved_at <= pg_catalog.statement_timestamp() - INTERVAL '9 days' THEN 2
             END AS place,
             CASE
               WHEN r.is_enabled
                 AND r.environment = (SELECT private.accounting_environment())
                 AND r.contract_version = 1 THEN r.proved_at + INTERVAL '7 days'
               ELSE COALESCE(r.recorded_at, e.created_at)
             END AS waiting_since
        FROM public.legal_entities AS e
        JOIN public.tenants AS t
          ON t.id = e.tenant_id
         AND t.status = 'active'
        LEFT JOIN LATERAL (
          SELECT h.*
            FROM private.accounting_source_readiness_changes AS h
           WHERE h.tenant_id = e.tenant_id
             AND h.legal_entity_id = e.id
             AND h.source_family = 'posted_contributions'
           ORDER BY h.revision DESC
           LIMIT 1
        ) AS r ON TRUE
       WHERE r.change_reason IS DISTINCT FROM 'contract_withdrawn'
    ) AS d
   WHERE d.place IS NOT NULL
   ORDER BY d.place,
            CASE WHEN d.place = 3 THEN pg_catalog.hashtextextended(
              d.id::TEXT,
              pg_catalog.floor(EXTRACT(EPOCH FROM pg_catalog.statement_timestamp()) / 3600)::BIGINT
            ) END,
            d.waiting_since,
            d.id
   LIMIT LEAST(p_limit, 50);
$$;

ALTER FUNCTION public.posted_gifts_contract_due(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gifts_contract_due(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.posted_gifts_contract_due(INTEGER) TO service_role;

COMMIT;
