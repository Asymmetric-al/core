-- AL-1222. A successor describes only the new coverage. The start remains
-- the root of the chain and supplies every close with its original zeros.
-- Only #1140 writes money. The extra occurrence link distinguishes an opening
-- correction without changing the gift, reversal or move family at close.
-- Locks. Finance holds the entity, then Giving's gift, then its work row.
-- Giving never waits for an entity lock. Its existing retry owns contention.
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- SELECT to_regclass('private.field_account_opening_successors') IS NOT NULL;
-- Down: rollback_20270357366983_al1222_opening_corrections.sql before use only.
-- Grants: docs/security/function-execute-grants/al-1222-opening-corrections.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_opening_successors (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  manifest_id UUID NOT NULL,
  version BIGINT NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  previous_sha256 TEXT NOT NULL CHECK (previous_sha256 ~ '^[0-9a-f]{64}$'),
  successor_sha256 TEXT NOT NULL,
  content TEXT NOT NULL,
  posted_gift_id UUID NOT NULL,
  discovered_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID,
  recorded_by_assignment_id UUID,
  command_id UUID NOT NULL,
  reviewed_sha256 TEXT NOT NULL CHECK (reviewed_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (tenant_id, manifest_id, version),
  UNIQUE (tenant_id, manifest_id, previous_sha256),
  UNIQUE (tenant_id, command_id),
  UNIQUE (tenant_id, legal_entity_id, currency, posted_gift_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id, currency, manifest_id)
    REFERENCES private.field_account_starts(tenant_id, legal_entity_id, currency, manifest_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gifts(tenant_id, id, legal_entity_id, currency) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT,
  CHECK ((recorded_by IS NULL) = (recorded_by_assignment_id IS NULL)),
  CHECK (successor_sha256 = private.field_account_digest(content)),
  CHECK (content::JSONB @> pg_catalog.jsonb_build_object(
    'contract', 'opening_position_correction@1', 'manifestId', manifest_id, 'version', version,
    'previousSha256', previous_sha256, 'giftId', posted_gift_id, 'reviewedSha256', reviewed_sha256))
);

CREATE TABLE private.field_account_opening_corrections (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  posted_gift_id UUID NOT NULL,
  command_id UUID NOT NULL,
  occurrence_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, occurrence_id),
  FOREIGN KEY (tenant_id, legal_entity_id, currency, posted_gift_id, command_id)
    REFERENCES private.field_account_opening_successors
      (tenant_id, legal_entity_id, currency, posted_gift_id, command_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency, occurrence_id)
    REFERENCES private.field_account_occurrences
      (tenant_id, posted_gift_id, legal_entity_id, currency, id) ON DELETE RESTRICT
);
CREATE INDEX field_account_opening_corrections_gift_idx
  ON private.field_account_opening_corrections(tenant_id, posted_gift_id, command_id);

ALTER TABLE private.field_account_opening_successors OWNER TO postgres;
ALTER TABLE private.field_account_opening_successors ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_successors FORCE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_corrections OWNER TO postgres;
ALTER TABLE private.field_account_opening_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_corrections FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_opening_successors, private.field_account_opening_corrections
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER field_account_opening_successors_no_mutate BEFORE UPDATE OR DELETE
  ON private.field_account_opening_successors FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_opening_successors_no_truncate BEFORE TRUNCATE
  ON private.field_account_opening_successors FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_successors
  ENABLE ALWAYS TRIGGER field_account_opening_successors_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_opening_successors_no_truncate;
CREATE TRIGGER field_account_opening_corrections_no_mutate BEFORE UPDATE OR DELETE
  ON private.field_account_opening_corrections FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_opening_corrections_no_truncate BEFORE TRUNCATE
  ON private.field_account_opening_corrections FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_corrections
  ENABLE ALWAYS TRIGGER field_account_opening_corrections_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_opening_corrections_no_truncate;

INSERT INTO private.field_records_purposes
  (purpose, family, starts_from, read_capability, tables, refers_to)
VALUES ('opening_correction', 'support', 'replaced', 'field_accounts.correct_opening',
        ARRAY['private.field_account_opening_successors', 'private.field_account_opening_corrections'],
        ARRAY['activity_log', 'gifts', 'processor_records']);

CREATE FUNCTION private.field_records_of_opening_correction(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT s.command_id::TEXT, s.recorded_at, NULL::TIMESTAMPTZ, TRUE, NULL::TEXT,
         ARRAY(SELECT DISTINCT a.support_assignment_id
                 FROM private.field_account_opening_corrections AS c
                 JOIN private.field_account_entries AS e
                   ON e.tenant_id = c.tenant_id AND e.occurrence_id = c.occurrence_id
                 JOIN private.field_accounts AS a ON a.tenant_id = e.tenant_id AND a.id = e.field_account_id
                WHERE c.tenant_id = s.tenant_id AND c.posted_gift_id = s.posted_gift_id
                  AND c.command_id = s.command_id),
         '{}'::UUID[], s.version, s.currency, 'correction'::TEXT
    FROM private.field_account_opening_successors AS s
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id;
$$;
ALTER FUNCTION private.field_records_of_opening_correction(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_records_of_opening_correction(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Only a real synthetic start from a proved zero is admissible. The head
-- changes on every successor, never on a read of the readiness projection.
CREATE FUNCTION private.field_account_correction_root(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS TABLE (manifest_id UUID, first_day DATE, zone TEXT, version BIGINT, previous_sha256 TEXT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT m.id, m.through_date, m.time_zone, COALESCE(h.version, 0), COALESCE(h.successor_sha256, m.manifest_sha256)
    FROM private.field_account_starts AS s
    JOIN private.field_account_opening_manifests AS m
      ON m.tenant_id = s.tenant_id AND m.id = s.manifest_id
    JOIN private.field_account_readiness_manifests AS r
      ON r.tenant_id = s.tenant_id AND r.id = s.readiness_id AND r.manifest_id = m.id
     AND r.manifest_sha256 = m.manifest_sha256 AND r.proof_class = 'synthetic'
    LEFT JOIN LATERAL (
      SELECT c.version, c.successor_sha256 FROM private.field_account_opening_successors AS c
       WHERE c.tenant_id = s.tenant_id AND c.manifest_id = s.manifest_id ORDER BY c.version DESC LIMIT 1
    ) AS h ON TRUE
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
     AND m.state = 'prepared' AND m.basis = 'no_prior_position' AND s.captured_cursor = 0
     AND private.environment_kind() = 'disposable';
$$;
ALTER FUNCTION private.field_account_correction_root(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_correction_root(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- A zero opening excluded every original already known to it. The first
-- later designation starts that share's supported history, even if a new
-- link now points both ends of the move to the same account.
CREATE FUNCTION private.field_account_excluded_designation(
  p_tenant_id UUID, p_gift_id UUID, p_line_id UUID, p_move_id UUID
)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     CROSS JOIN LATERAL private.field_account_correction_root(g.tenant_id, g.legal_entity_id, g.currency) AS r
     WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id
       AND g.posted_at < r.first_day::TIMESTAMP AT TIME ZONE r.zone
       -- Counting a move clears its transient work row. Its recorded arrival
       -- still proves that the move entered support after the zero opening.
       AND NOT EXISTS (
         SELECT 1 FROM private.field_account_coverage AS k
           JOIN public.posted_gift_entries AS e
             ON e.tenant_id = k.tenant_id AND e.posted_gift_id = k.posted_gift_id AND e.id = k.source_id
          WHERE p_move_id IS NOT NULL AND k.tenant_id = g.tenant_id AND k.posted_gift_id = g.id
            AND k.posted_gift_line_id = p_line_id AND k.source_kind = 'entry'
            AND e.source_key = p_move_id::TEXT || ':to')
       AND NOT EXISTS (
         SELECT 1 FROM private.field_account_late_sources(g.tenant_id, g.id) AS late(id)
          WHERE late.id = p_line_id OR (p_move_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.posted_gift_entries AS e
             WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id AND e.id = late.id
               AND e.posted_gift_line_id = p_line_id AND e.source_key = p_move_id::TEXT || ':to'))));
$$;
ALTER FUNCTION private.field_account_excluded_designation(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_excluded_designation(UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $outside$
DECLARE
  v_text TEXT;
  v_edit RECORD;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    ('private.field_account_gift_targets(uuid,uuid)', ') AS s ON true',
     ' AND NOT private.field_account_excluded_designation(g.tenant_id, g.id, l.id, NULL)'),
    ('private.field_account_gift_targets(uuid,uuid)', ') AS t ON m.id IS NOT NULL',
     ' AND NOT private.field_account_excluded_designation(g.tenant_id, g.id, l.id, m.id)'),
    ('private.field_account_line_changes(uuid,uuid)', ') AS link ON e.action = ''fund_correction''',
     ' AND NOT private.field_account_excluded_designation(p_tenant_id, p_gift_id, h.line, e.successor)'),
    ('private.field_account_live_balance(uuid,uuid)', 'AND link.support_assignment_id = a.support_assignment_id',
     E'\n                  AND (l.id = ANY (w.late) OR NOT COALESCE(w.posted_at < (\n                    SELECT r.first_day::TIMESTAMP AT TIME ZONE r.zone\n                      FROM private.field_account_correction_root(a.tenant_id, a.legal_entity_id, a.currency) AS r\n                  ), FALSE))')
  ) AS edits(signature, anchor, predicate)
  LOOP
    v_text := pg_catalog.pg_get_functiondef(v_edit.signature::REGPROCEDURE);
    IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_edit.anchor, ''))
         <> pg_catalog.length(v_edit.anchor) THEN
      RAISE EXCEPTION 'Unexpected designation lookup in %', v_edit.signature USING ERRCODE = '55000';
    END IF;
    EXECUTE pg_catalog.replace(v_text, v_edit.anchor, v_edit.anchor || v_edit.predicate);
  END LOOP;
END;
$outside$;

-- Only Giving's uncovered changes can enter the books. Add them in event
-- order to the recorded positions and compare with Giving's current lines.
CREATE FUNCTION private.field_account_correction_proof(
  p_tenant_id UUID, p_gift_id UUID, p_manifest_id UUID, p_zone TEXT
)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET timezone = 'UTC' SET jit = off
AS $$
  WITH RECURSIVE gift AS MATERIALIZED (
    SELECT g.legal_entity_id, g.currency, g.id, g.posted_at, g.donation_id, g.payment_account_binding_id,
           w.reason, w.first_seen, m.boundary_at, m.through_date,
           COALESCE((s.paid_at AT TIME ZONE p_zone)::DATE, g.gift_date) AS day
      FROM public.posted_gifts AS g
      JOIN private.field_account_opening_manifests AS m
        ON m.tenant_id = g.tenant_id AND m.id = p_manifest_id AND m.time_zone = p_zone
       AND m.legal_entity_id = g.legal_entity_id AND m.currency = g.currency
      LEFT JOIN public.staged_gifts AS s ON s.tenant_id = g.tenant_id AND s.id = g.staged_gift_id
      LEFT JOIN private.field_account_gift_work AS w ON w.tenant_id = g.tenant_id AND w.posted_gift_id = g.id
     WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id
  ), policy AS MATERIALIZED (
    SELECT p.id, p.method FROM private.field_account_assessment_policies AS p JOIN gift AS g
      ON g.legal_entity_id = p.legal_entity_id
     WHERE p.tenant_id = p_tenant_id ORDER BY p.version DESC LIMIT 1
  ), waiting AS MATERIALIZED (
    SELECT * FROM private.field_account_waiting_changes(p_tenant_id, p_gift_id)
  ), excluded AS MATERIALIZED (
    -- Identify the unlinked Fund at the time of each waiting fact.
    -- A worker's share stays visible while the linked shares can count.
    SELECT w.*, link.id IS NOT NULL AS linked,
           link.id IS NOT NULL OR f.missionary_id IS NOT NULL OR l.missionary_id IS NOT NULL AS needs_link
      FROM waiting AS w CROSS JOIN gift AS g
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id
       AND l.id = w.posted_gift_line_id
      LEFT JOIN public.posted_gift_entries AS e ON e.tenant_id = l.tenant_id AND e.posted_gift_id = g.id
       AND e.id = (w.coverage -> 0 ->> 'source_id')::UUID
      LEFT JOIN LATERAL (
        SELECT m.fund_id, m.created_at
          FROM public.posted_gift_successors AS m
          JOIN public.posted_gift_entries AS a ON a.tenant_id = m.tenant_id AND a.posted_gift_id = m.posted_gift_id
           AND a.entry_kind = 'correction_delta' AND a.source_key = m.id::TEXT || ':to'
         WHERE m.tenant_id = l.tenant_id AND m.posted_gift_id = g.id
           AND m.posted_gift_line_id = l.id AND m.action = 'fund_correction'
           AND COALESCE(a.entry_number, 0) <= COALESCE(e.entry_number, 0) AND e.id IS NOT NULL
         ORDER BY m.revision DESC LIMIT 1
      ) AS moved ON true
      LEFT JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = COALESCE(moved.fund_id, l.fund_id)
      LEFT JOIN LATERAL private.field_support_target_link(
        l.tenant_id, 'fund', f.id, COALESCE(moved.created_at, g.posted_at)) AS link ON true
     WHERE w.field_account_id IS NULL
  ), placements AS MATERIALIZED (
    SELECT e.posted_gift_line_id AS line_id, e.field_account_id AS account_id,
           pg_catalog.sum(e.amount_minor) AS counted
      FROM private.field_account_opening_corrections AS c
      JOIN private.field_account_opening_successors AS s
        ON s.tenant_id = c.tenant_id AND s.command_id = c.command_id
      JOIN private.field_account_entries AS e
        ON e.tenant_id = c.tenant_id AND e.occurrence_id = c.occurrence_id
     WHERE c.tenant_id = p_tenant_id AND c.posted_gift_id = p_gift_id
       AND s.manifest_id = p_manifest_id AND e.side = 'account'
     GROUP BY e.posted_gift_line_id, e.field_account_id
  ), changes AS MATERIALIZED (
    SELECT c.*, w.recorded_at, a.label,
           COALESCE(prior.counted, 0) AS counted,
           pg_catalog.sum(c.minor) OVER (
             PARTITION BY c.line_id, c.account_id ORDER BY c.ordinal) + COALESCE(prior.counted, 0) AS balance,
           CASE WHEN c.provider_kind IS NULL THEN c.happened ELSE COALESCE((
             SELECT k.happened_at FROM private.field_account_provider_dates AS k
              WHERE k.tenant_id = p_tenant_id AND k.posted_gift_id = p_gift_id
                AND k.entry_kind = c.provider_kind AND k.provider_source = c.provider_source), (
             SELECT pg_catalog.min(private.gift_change_happened_at(e))
               FROM public.posted_gift_entries AS e
              WHERE e.tenant_id = p_tenant_id AND e.posted_gift_id = p_gift_id
                AND e.entry_kind = c.provider_kind
                AND private.gift_change_source(e.entry_kind, e.source_key) = c.provider_source
           )) END AS happened_at,
           CASE WHEN c.provider_kind IN ('refund_reversal', 'refund_reinstatement') THEN (
             SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) ORDER BY a.told_at, pg_catalog.to_jsonb(a))
               FROM private.gift_refunds AS r CROSS JOIN LATERAL private.gift_refund_answers(r) AS a
              WHERE r.tenant_id = p_tenant_id AND r.donation_id = g.donation_id
                AND r.refund_id = c.provider_source)
           WHEN c.provider_kind IS NOT NULL THEN (
             SELECT pg_catalog.to_jsonb(d) FROM public.gift_disputes AS x
               CROSS JOIN LATERAL private.gift_dispute_days(x) AS d
              WHERE x.tenant_id = p_tenant_id AND x.donation_id = g.donation_id
                AND x.dispute_id = pg_catalog.split_part(c.provider_source, '/', 1)) END AS evidence
      FROM private.field_account_line_changes(p_tenant_id, p_gift_id) AS c CROSS JOIN gift AS g
      JOIN waiting AS w
        ON w.field_account_id = c.account_id AND w.posted_gift_line_id = c.line_id
       AND w.coverage = c.coverage AND w.kind = c.kind AND w.amount_minor = c.minor
      JOIN private.field_accounts AS f ON f.tenant_id = p_tenant_id AND f.id = c.account_id
       AND f.legal_entity_id = g.legal_entity_id AND f.currency = g.currency
      JOIN private.field_support_assignments AS a ON a.tenant_id = f.tenant_id AND a.id = f.support_assignment_id
       AND a.legal_entity_id = f.legal_entity_id
      LEFT JOIN placements AS prior ON prior.line_id = c.line_id AND prior.account_id = c.account_id
  ), target AS MATERIALIZED (
    SELECT t.line_id, t.account_id, l.effective_amount_cents AS minor
      FROM private.field_account_gift_targets(p_tenant_id, p_gift_id) AS t
      LEFT JOIN private.posted_gift_current_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posted_gift_id = p_gift_id AND l.posted_gift_line_id = t.line_id
  ), differences AS (
    SELECT line_id, account_id, counted AS minor FROM placements
    UNION ALL SELECT line_id, account_id, minor FROM changes
    UNION ALL SELECT line_id, account_id, -minor FROM target WHERE account_id IS NOT NULL
  ), candidates AS (
    -- A move between accounts is atomic. A departure into an unlinked
    -- Fund and a reversal may spend only money already on that account.
    SELECT c.*, pg_catalog.bool_and(c.minor < 0 AND c.kind IN ('gift_reversal','gift_correction','gift_moved'))
             OVER (PARTITION BY c.ordinal) AS debit
      FROM changes AS c
  ), debit_shares AS MATERIALIZED (
    SELECT pg_catalog.dense_rank() OVER (ORDER BY c.ordinal) AS step, c.ordinal,
           c.line_id::TEXT || ':' || c.account_id::TEXT AS share,
           c.counted, pg_catalog.sum(c.minor) AS minor
      FROM candidates AS c
     WHERE c.debit
     GROUP BY c.ordinal, c.line_id, c.account_id, c.counted
  ), decisions(step, ordinal, adverse, debits) AS (
    -- Giving orders whole events. A held debit consumes nothing on any
    -- share, so a later independent refund can still append immediately.
    SELECT 0::BIGINT, NULL::BIGINT, FALSE, '{}'::JSONB
    UNION ALL
    SELECT prior.step + 1, e.ordinal, e.admit,
           CASE WHEN e.admit THEN prior.debits || e.updated ELSE prior.debits END
      FROM decisions AS prior
     CROSS JOIN LATERAL (
       SELECT d.ordinal, pg_catalog.bool_and(d.counted + s.total >= 0 AND NOT EXISTS (
                -- An earlier change that still waits must keep enough money on this account.
                SELECT 1 FROM changes AS h
                 WHERE h.line_id::TEXT || ':' || h.account_id::TEXT = d.share AND h.ordinal < d.ordinal
                   AND h.balance + (SELECT pg_catalog.sum(x.minor) FROM debit_shares AS x
                                     WHERE x.share = d.share AND x.ordinal > h.ordinal AND x.ordinal <= d.ordinal) < 0)) AS admit,
              pg_catalog.jsonb_object_agg(d.share, s.total) AS updated
         FROM debit_shares AS d
        CROSS JOIN LATERAL (
          SELECT COALESCE((prior.debits ->> d.share)::NUMERIC, 0) + d.minor AS total
        ) AS s
        WHERE d.step = prior.step + 1
        GROUP BY d.ordinal
     ) AS e
  ), events AS (
    SELECT c.ordinal, c.line_id, c.minor, c.account_id, d.adverse,
           c.balance < 0 AS overdrawn,
           pg_catalog.jsonb_build_object(
             'ordinal', c.ordinal, 'kind', c.kind, 'sourceRecordedAt', c.recorded_at,
             'day', CASE WHEN c.ordinal = 0 THEN g.day ELSE (c.happened_at AT TIME ZONE p_zone)::DATE END,
             'happenedAt', c.happened_at, 'accountId', c.account_id, 'label', c.label,
             'lineId', c.line_id, 'amountMinor', c.minor::TEXT, 'coverage', c.coverage,
             'providerKind', c.provider_kind, 'providerSource', c.provider_source, 'evidence', c.evidence) AS fact
      FROM changes AS c CROSS JOIN gift AS g
      LEFT JOIN decisions AS d ON d.ordinal = c.ordinal
  ), proof AS (
    SELECT pg_catalog.jsonb_agg(fact ORDER BY ordinal, line_id, minor, account_id) AS facts,
           pg_catalog.jsonb_agg(fact ORDER BY ordinal, line_id, minor, account_id)
             FILTER (WHERE adverse) AS adverse,
           pg_catalog.bool_or(overdrawn) AS overdrawn
      FROM events
  )
  SELECT pg_catalog.jsonb_build_object(
    'giftDay', g.day, 'postedAt', g.posted_at, 'discoveredAt', g.first_seen,
    'excluded', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'reason', CASE WHEN x.linked THEN 'no_account_in_currency' ELSE 'not_linked' END,
      'lineId', x.posted_gift_line_id, 'amountMinor', x.amount_minor::TEXT,
      'sourceId', x.coverage -> 0 -> 'source_id') ORDER BY x.posted_gift_line_id, x.coverage) FROM excluded AS x),
    'facts', p.facts, 'adverse', p.adverse, 'policyId', (SELECT id FROM policy),
    'cause', CASE
      WHEN EXISTS (SELECT 1 FROM private.field_account_occurrences AS o
                    WHERE o.tenant_id = p_tenant_id AND o.posted_gift_id = p_gift_id
                      AND NOT EXISTS (SELECT 1 FROM private.field_account_opening_corrections AS k
                        WHERE k.tenant_id = o.tenant_id AND k.occurrence_id = o.id)) THEN 'overlap'
      WHEN g.reason IS NOT NULL AND g.reason <> 'needs_opening' THEN 'giving_review'
      WHEN p.facts IS NULL AND EXISTS (SELECT 1 FROM excluded WHERE needs_link) THEN 'missing_link'
      WHEN p.facts IS NULL AND NOT EXISTS (SELECT 1 FROM waiting WHERE field_account_id IS NOT NULL)
        AND (g.posted_at < g.boundary_at OR EXISTS (SELECT 1 FROM excluded)) THEN 'not_linked'
      WHEN (SELECT method FROM policy) IS DISTINCT FROM 'no_assessment' THEN 'policy_changed'
      WHEN g.day >= g.through_date OR g.reason IS NULL OR p.overdrawn OR p.facts IS NULL
        OR (g.posted_at < g.boundary_at AND EXISTS (SELECT 1 FROM changes WHERE ordinal = 0))
        OR private.field_account_test_payment(p_tenant_id, g.payment_account_binding_id)
        OR EXISTS (SELECT 1 FROM differences GROUP BY line_id, account_id
                    HAVING pg_catalog.sum(minor) <> 0 OR pg_catalog.bool_or(minor IS NULL))
        OR EXISTS (
          SELECT 1 FROM public.posted_gift_successors AS s
           LEFT JOIN public.posted_gift_entries AS d
             ON d.tenant_id = s.tenant_id AND d.posted_gift_id = s.posted_gift_id
            AND d.posted_gift_line_id = s.posted_gift_line_id AND d.source_key = s.id::TEXT || ':from'
            AND d.entry_kind = 'correction_delta'
           LEFT JOIN public.posted_gift_entries AS a
             ON a.tenant_id = s.tenant_id AND a.posted_gift_id = s.posted_gift_id
            AND a.posted_gift_line_id = s.posted_gift_line_id AND a.source_key = s.id::TEXT || ':to'
            AND a.entry_kind = 'correction_delta'
          WHERE s.tenant_id = p_tenant_id AND s.posted_gift_id = p_gift_id AND s.action = 'fund_correction'
            AND (d.amount_delta_cents < 0 AND d.amount_delta_cents + a.amount_delta_cents = 0) IS NOT TRUE)
        THEN 'coverage_gap'
    END)
    FROM gift AS g CROSS JOIN proof AS p;
$$;
ALTER FUNCTION private.field_account_correction_proof(UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_correction_proof(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Bind the proposal to the current grant as well as the actor. A withdrawn
-- and reissued grant is a new review even for the same assignment.
CREATE FUNCTION private.field_account_correction_authority(
  p_tenant_id UUID, p_legal_entity_id UUID, p_actor_id UUID, p_assignment_id UUID
)
RETURNS TEXT LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET timezone = 'UTC'
AS $$
  SELECT private.field_account_digest(pg_catalog.jsonb_build_array(
           a.tenant_id, a.id, a.user_id, a.updated_at, p_legal_entity_id,
           ARRAY(SELECT g.id FROM authz.assignment_legal_entity_grants AS g
                  WHERE g.tenant_id = a.tenant_id AND g.assignment_id = a.id AND g.withdrawn_at IS NULL
                    AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
                  ORDER BY g.id))::TEXT)
    FROM authz.memberships AS a JOIN public.tenants AS t ON t.id = a.tenant_id
   WHERE a.tenant_id = p_tenant_id AND a.id = p_assignment_id AND a.user_id = p_actor_id
     AND t.status = 'active' AND a.role = 'staff' AND a.is_active AND a.revoked_at IS NULL
     AND 'field_accounts.correct_opening' = ANY (authz.assignment_capabilities(a.id))
     AND p_legal_entity_id = ANY (authz.assignment_legal_entities(a.id))
     AND p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE);
$$;
ALTER FUNCTION private.field_account_correction_authority(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_correction_authority(UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.field_account_correction_digest(
  p_manifest_id UUID, p_previous TEXT, p_gift_id UUID, p_proof JSONB, p_authority TEXT
)
RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.field_account_digest(pg_catalog.jsonb_build_array(
    'opening_position_correction@1', p_manifest_id, p_previous, p_gift_id, p_proof, p_authority)::TEXT);
$$;
ALTER FUNCTION private.field_account_correction_digest(UUID, TEXT, UUID, JSONB, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_correction_digest(UUID, TEXT, UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Rebuild the monitor from the same seven families the opening inspected.
-- At cutover there were no unresolved rows. Do not enumerate donors, funds,
-- payment identifiers or the supporting evidence in the staff projection.
CREATE FUNCTION private.staff_field_account_corrections(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_after_id UUID,
  p_actor_id UUID, p_assignment_id UUID
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' SET jit = off
AS $$
DECLARE
  v_root RECORD;
  v_epoch TEXT;
  v_answer JSONB;
BEGIN
  v_epoch := private.field_account_correction_authority(p_tenant_id, p_legal_entity_id, p_actor_id, p_assignment_id);
  IF v_epoch IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_root FROM private.field_account_correction_root(p_tenant_id, p_legal_entity_id, p_currency);
  IF NOT FOUND THEN RETURN NULL; END IF;

  WITH earlier AS MATERIALIZED (
    SELECT * FROM private.field_account_earlier_facts(
      p_tenant_id, p_legal_entity_id, p_currency, v_root.first_day, v_root.zone)
     WHERE disposition = 'unresolved'
  ), candidates AS (
    SELECT w.posted_gift_id AS id
      FROM private.field_account_gift_work AS w
      JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
     WHERE w.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
       AND (w.reason = 'needs_opening' OR EXISTS (
          SELECT 1 FROM private.field_account_opening_corrections AS c
           WHERE c.tenant_id = w.tenant_id AND c.posted_gift_id = w.posted_gift_id))
    UNION
    SELECT l.posted_gift_id
      FROM earlier AS e
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.id = e.fact_id
     WHERE e.family = 'gift_lines'
       AND (NOT EXISTS (
         SELECT 1 FROM private.field_account_opening_corrections AS c
           JOIN private.field_account_entries AS a ON a.tenant_id = c.tenant_id AND a.occurrence_id = c.occurrence_id
          WHERE c.tenant_id = p_tenant_id AND c.posted_gift_id = l.posted_gift_id
            AND a.posted_gift_line_id = l.id)
        OR EXISTS (
         SELECT 1 FROM private.field_account_occurrences AS o
          WHERE o.tenant_id = p_tenant_id AND o.posted_gift_id = l.posted_gift_id AND NOT EXISTS (
            SELECT 1 FROM private.field_account_opening_corrections AS c
             WHERE c.tenant_id = o.tenant_id AND c.occurrence_id = o.id)))
  ), page AS MATERIALIZED (
    SELECT c.id, p.proof FROM (
      SELECT q.id FROM candidates AS q
        JOIN public.posted_gifts AS gift ON gift.tenant_id = p_tenant_id AND gift.id = q.id
        LEFT JOIN private.field_account_gift_work AS work
          ON work.tenant_id = gift.tenant_id AND work.posted_gift_id = gift.id
       WHERE (p_after_id IS NULL OR q.id > p_after_id)
         AND (gift.posted_at >= v_root.first_day::TIMESTAMP AT TIME ZONE v_root.zone
           OR gift.id = ANY (work.late_sources)
           OR EXISTS (
             SELECT 1 FROM public.posted_gift_successors AS move
              WHERE move.tenant_id = p_tenant_id AND move.posted_gift_id = q.id
                AND move.action = 'fund_correction'
                AND NOT private.field_account_excluded_designation(p_tenant_id, q.id, move.posted_gift_line_id, move.id))
           OR EXISTS (SELECT 1 FROM private.field_account_occurrences AS o
                       WHERE o.tenant_id = p_tenant_id AND o.posted_gift_id = q.id))
         AND (EXISTS (
           SELECT 1 FROM public.posted_gift_lines AS l
             LEFT JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
            WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = q.id AND NOT l.is_fee_cover
              AND (l.missionary_id IS NOT NULL OR f.missionary_id IS NOT NULL OR EXISTS (
                SELECT 1 FROM private.field_support_sources AS k
                 WHERE k.tenant_id = l.tenant_id AND k.fund_id = l.fund_id)))
           OR EXISTS (SELECT 1 FROM public.posted_gift_successors AS m
                       WHERE m.tenant_id = p_tenant_id AND m.posted_gift_id = q.id AND m.action = 'fund_correction')
           OR EXISTS (SELECT 1 FROM private.field_account_occurrences AS o
                       WHERE o.tenant_id = p_tenant_id AND o.posted_gift_id = q.id))
       ORDER BY q.id OFFSET 0
    ) AS c
     CROSS JOIN LATERAL (
       SELECT private.field_account_correction_proof(p_tenant_id, c.id, v_root.manifest_id, v_root.zone) AS proof OFFSET 0
     ) AS p
     WHERE p.proof ->> 'cause' IS DISTINCT FROM 'not_linked'
     ORDER BY c.id LIMIT 11
  ), proofs AS MATERIALIZED (
    SELECT id, proof FROM page ORDER BY id LIMIT 10
  )
  SELECT pg_catalog.jsonb_build_object(
    'outcome', 'found', 'version', v_root.version, 'firstDay', v_root.first_day, 'timeZone', v_root.zone,
    'exponent', (SELECT exponent FROM public.currency_metadata WHERE code = p_currency),
    'checkedAt', pg_catalog.statement_timestamp(),
    'after', CASE WHEN (SELECT pg_catalog.count(*) FROM page) > 10 THEN (SELECT id FROM proofs ORDER BY id DESC LIMIT 1) END,
    'gaps', ARRAY(SELECT DISTINCT e.reason FROM earlier AS e WHERE e.family <> 'gift_lines' ORDER BY e.reason),
    'items', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'giftId', p.id, 'contributionId', (SELECT g.donation_id FROM public.posted_gifts AS g
        WHERE g.tenant_id = p_tenant_id AND g.id = p.id), 'giftDay', p.proof -> 'giftDay', 'cause', p.proof -> 'cause',
      'reviewedSha256', CASE WHEN p.proof ->> 'cause' IS NULL THEN private.field_account_correction_digest(
        v_root.manifest_id, v_root.previous_sha256, p.id, p.proof, v_epoch) END,
      'changes', CASE WHEN p.proof ->> 'cause' IS NULL THEN (
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'account', f.value -> 'label', 'kind', f.value -> 'kind',
          'amountMinor', f.value -> 'amountMinor', 'day', f.value -> 'day') ORDER BY f.ordinality)
          FROM pg_catalog.jsonb_array_elements(p.proof -> 'facts') WITH ORDINALITY AS f
      ) ELSE '[]'::JSONB END) ORDER BY p.id), '[]'::JSONB))
    INTO v_answer FROM proofs AS p;
  RETURN v_answer;
END;
$$;
ALTER FUNCTION private.staff_field_account_corrections(UUID, UUID, TEXT, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_field_account_corrections(UUID, UUID, TEXT, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.staff_field_account_corrections(UUID, UUID, TEXT, UUID, UUID, UUID) TO tenant_guard;

-- The gift remains a gift for settlement and for the close. A correction
-- exempts just its covered occurrence from the earlier-gift overlap check.
-- A different gift, a different root or any missing line still fails closed.
CREATE FUNCTION private.field_account_corrected_gift(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_manifest_id UUID,
  p_manifest_sha256 TEXT, p_gift_id UUID, p_occurrence_id UUID
)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.field_account_opening_corrections AS c
      JOIN private.field_account_opening_successors AS s
        ON s.tenant_id = c.tenant_id AND s.command_id = c.command_id
      JOIN private.field_account_opening_manifests AS m
        ON m.tenant_id = s.tenant_id AND m.id = s.manifest_id
      JOIN public.posted_gifts AS g
        ON g.tenant_id = c.tenant_id AND g.id = c.posted_gift_id
      JOIN private.field_account_occurrences AS o
        ON o.tenant_id = c.tenant_id AND o.id = c.occurrence_id
     WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.currency = p_currency
       AND c.posted_gift_id = p_gift_id AND c.occurrence_id = p_occurrence_id
       AND s.manifest_id = p_manifest_id AND m.manifest_sha256 = p_manifest_sha256
       AND s.recorded_by_assignment_id IS NOT NULL AND s.recorded_by IS NOT NULL
       AND s.content::JSONB ->> 'disposition' = 'exact_history'
       AND o.kind = 'gift' AND o.occurred_on = (s.content::JSONB ->> 'giftDay')::DATE
       AND g.posted_at >= m.through_date::TIMESTAMP AT TIME ZONE m.time_zone
       AND (s.version = 1 AND s.previous_sha256 = m.manifest_sha256 OR EXISTS (
         SELECT 1 FROM private.field_account_opening_successors AS prior
          WHERE prior.tenant_id = s.tenant_id AND prior.manifest_id = s.manifest_id
            AND prior.version = s.version - 1 AND prior.successor_sha256 = s.previous_sha256))
       AND EXISTS (
         SELECT 1 FROM private.field_account_entries AS e
          WHERE e.tenant_id = c.tenant_id AND e.occurrence_id = c.occurrence_id AND e.side = 'account')
       AND NOT EXISTS (
         SELECT 1
           FROM (
             SELECT k.source_id AS line_id, e.field_account_id AS account_id, e.amount_minor AS amount
               FROM private.field_account_entries AS e
               LEFT JOIN private.field_account_coverage AS k
                 ON k.tenant_id = e.tenant_id AND k.occurrence_id = e.occurrence_id
                AND k.source_kind = 'line' AND k.source_id = e.posted_gift_line_id
              WHERE e.tenant_id = c.tenant_id AND e.occurrence_id = c.occurrence_id AND e.side = 'account'
           ) AS counted
           FULL JOIN (
             SELECT f."lineId", f."accountId", f."amountMinor"
               FROM pg_catalog.jsonb_to_recordset(s.content::JSONB -> 'facts') AS f(
                 kind TEXT, "lineId" UUID, "accountId" UUID, "amountMinor" BIGINT)
              WHERE f.kind = 'gift'
           ) AS proved
             ON (counted.line_id, counted.account_id, counted.amount) =
                (proved."lineId", proved."accountId", proved."amountMinor")
          WHERE counted.line_id IS NULL OR proved."lineId" IS NULL));
$$;
ALTER FUNCTION private.field_account_corrected_gift(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_corrected_gift(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $overlap$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef('private.field_account_opening_faults(uuid,uuid,text,boolean)'::REGPROCEDURE);
  v_old CONSTANT TEXT := $before$       AND o.occurred_on < v_open.through_date AND o.kind = 'gift'
$before$;
  v_new CONSTANT TEXT := v_old || $after$       AND NOT private.field_account_corrected_gift(p_tenant_id, p_legal_entity_id, p_currency,
         v_open.manifest_id, v_open.manifest_sha256, o.posted_gift_id, o.id)
$after$;
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_old, ''))
       <> pg_catalog.length(v_old) OR pg_catalog.strpos(v_text, v_new) <> 0 THEN
    RAISE EXCEPTION 'Unexpected opening overlap check' USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_old, v_new);
END;
$overlap$;

-- One writer for human and mandatory corrections. Giving's fact order
-- groups each move or refund atomically, including all its designated shares.
CREATE FUNCTION private.append_field_account_correction(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_gift_id UUID,
  p_actor_id UUID, p_assignment_id UUID, p_command_id UUID, p_reviewed_sha256 TEXT
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' SET timezone = 'UTC'
AS $$
DECLARE
  v_root RECORD;
  v_proof JSONB;
  v_digest TEXT;
  v_content TEXT;
  v_now TIMESTAMPTZ;
  v_epoch TEXT;
  v_event RECORD;
  v_occurrence UUID;
BEGIN
  SELECT * INTO v_root FROM private.field_account_correction_root(p_tenant_id, p_legal_entity_id, p_currency);
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id
       AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
  ) THEN RETURN pg_catalog.jsonb_build_object('outcome','not_found'); END IF;

  v_proof := private.field_account_correction_proof(p_tenant_id, p_gift_id, v_root.manifest_id, v_root.zone);
  IF v_proof IS NULL OR v_proof ->> 'cause' IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome','stale');
  END IF;
  IF p_actor_id IS NULL THEN
    IF v_proof ->> 'adverse' IS NULL THEN RETURN NULL; END IF;
    v_proof := pg_catalog.jsonb_set(v_proof, '{facts}', v_proof -> 'adverse');
    v_epoch := 'mandatory_adverse';
  ELSE
    v_epoch := private.field_account_correction_authority(p_tenant_id, p_legal_entity_id, p_actor_id, p_assignment_id);
    IF v_epoch IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome','not_found'); END IF;
  END IF;
  v_digest := private.field_account_correction_digest(
    v_root.manifest_id, v_root.previous_sha256, p_gift_id, v_proof, v_epoch);
  IF p_actor_id IS NOT NULL AND v_digest IS DISTINCT FROM p_reviewed_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome','stale');
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_content := pg_catalog.jsonb_build_object(
    'contract', 'opening_position_correction@1', 'manifestId', v_root.manifest_id,
    'version', v_root.version + 1, 'previousSha256', v_root.previous_sha256, 'giftId', p_gift_id,
    'reviewedSha256', v_digest, 'giftDay', v_proof -> 'giftDay', 'recordedAt', v_now,
    'discoveredAt', v_proof -> 'discoveredAt', 'commandId', p_command_id,
    'excluded', v_proof -> 'excluded', 'authority', v_epoch, 'disposition', 'exact_history', 'policyId', v_proof -> 'policyId',
    'facts', (SELECT pg_catalog.jsonb_agg(f.value - 'label' - 'providerSource' - 'evidence' ORDER BY f.ordinality)
                FROM pg_catalog.jsonb_array_elements(v_proof -> 'facts') WITH ORDINALITY AS f))::TEXT;
  INSERT INTO private.field_account_opening_successors (
    tenant_id, legal_entity_id, currency, manifest_id, version, previous_sha256, successor_sha256,
    content, posted_gift_id, discovered_at, recorded_at, recorded_by, recorded_by_assignment_id,
    command_id, reviewed_sha256)
  VALUES (p_tenant_id, p_legal_entity_id, p_currency, v_root.manifest_id, v_root.version + 1,
    v_root.previous_sha256, private.field_account_digest(v_content), v_content, p_gift_id,
    (v_proof ->> 'discoveredAt')::TIMESTAMPTZ, v_now, p_actor_id, p_assignment_id, p_command_id, v_digest);

  FOR v_event IN
    WITH changes AS MATERIALIZED (
      SELECT * FROM pg_catalog.jsonb_to_recordset(v_proof -> 'facts') AS c(
        ordinal BIGINT, kind TEXT, day DATE, "happenedAt" TIMESTAMPTZ, "providerKind" TEXT,
        "providerSource" TEXT, evidence JSONB, "amountMinor" BIGINT, "accountId" UUID, "lineId" UUID, coverage JSONB)
    ), entries AS (
      SELECT c.ordinal, c.kind, c.day, c."happenedAt", c."providerKind", c."providerSource", c.evidence,
             pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'posted_gift_line_id', c."lineId", 'side', e.side,
               'field_account_id', e.account, 'amount_minor', e.minor)) AS legs
        FROM changes AS c
       CROSS JOIN LATERAL (VALUES ('account', c."accountId", c."amountMinor"),
                                  ('control', NULL, -c."amountMinor")) AS e(side, account, minor)
       GROUP BY c.ordinal, c.kind, c.day, c."happenedAt", c."providerKind", c."providerSource", c.evidence
    )
    SELECT e.*, (SELECT pg_catalog.jsonb_agg(f.value)
                   FROM changes AS c CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.coverage) AS f
                  WHERE c.ordinal = e.ordinal) AS coverage
      FROM entries AS e ORDER BY e.ordinal
  LOOP
    v_occurrence := private.append_field_account_occurrence(p_tenant_id, p_legal_entity_id,
      p_currency, v_event.kind,
      p_gift_id, v_event.day, v_event.legs, v_event.coverage);
    INSERT INTO private.field_account_opening_corrections
      (tenant_id, legal_entity_id, currency, posted_gift_id, command_id, occurrence_id)
    VALUES (p_tenant_id, p_legal_entity_id, p_currency, p_gift_id, p_command_id, v_occurrence);
    IF v_event."providerKind" IS NOT NULL THEN
      INSERT INTO private.field_account_provider_dates
        (tenant_id, posted_gift_id, legal_entity_id, currency, entry_kind, provider_source,
         occurrence_id, happened_at, cutover_tz, evidence)
      VALUES (p_tenant_id, p_gift_id, p_legal_entity_id, p_currency, v_event."providerKind",
        v_event."providerSource", v_occurrence, v_event."happenedAt", v_root.zone, COALESCE(v_event.evidence, '[]'::JSONB))
      ON CONFLICT (tenant_id, posted_gift_id, entry_kind, provider_source) DO NOTHING;
    END IF;
  END LOOP;
  IF NOT FOUND THEN RAISE EXCEPTION 'empty_opening_correction' USING ERRCODE = '23514'; END IF;
  RETURN pg_catalog.jsonb_build_object('outcome','applied','version', v_root.version + 1,
    'commandId', p_command_id, 'recordedAt', v_now);
END;
$$;
ALTER FUNCTION private.append_field_account_correction(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.append_field_account_correction(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Never wait on Finance while Giving has the gift lock. The existing
-- queue retries promptly if another gift is extending this manifest.
CREATE FUNCTION private.try_adverse_field_account_correction(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_gift_id UUID, p_checked TIMESTAMPTZ
)
RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.field_account_opening_corrections AS c
     WHERE c.tenant_id = p_tenant_id AND c.posted_gift_id = p_gift_id
  ) THEN RETURN TRUE; END IF;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_corrections:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT || ':' || p_currency, 0))
  THEN
    UPDATE private.field_account_gift_work AS w SET next_attempt = p_checked
     WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = p_gift_id;
    RETURN FALSE;
  END IF;
  PERFORM private.append_field_account_correction(p_tenant_id, p_legal_entity_id, p_currency,
    p_gift_id, NULL, NULL, pg_catalog.gen_random_uuid(), NULL);
  RETURN TRUE;
END;
$$;
ALTER FUNCTION private.try_adverse_field_account_correction(UUID, UUID, TEXT, UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.try_adverse_field_account_correction(UUID, UUID, TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $worker$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef('private.process_field_account_gift(uuid,uuid,boolean,uuid)'::REGPROCEDURE);
  v_anchor CONSTANT TEXT := $before$    BEGIN
      IF EXISTS (
        SELECT 1 FROM private.field_account_waiting_changes(p_tenant_id, p_gift_id)
$before$;
  v_insert CONSTANT TEXT := $after$    BEGIN
      IF NOT private.try_adverse_field_account_correction(p_tenant_id, gift.legal_entity_id, gift.currency,
        p_gift_id, checked) THEN RETURN problem; END IF;
      IF EXISTS (
        SELECT 1 FROM private.field_account_waiting_changes(p_tenant_id, p_gift_id)
$after$;
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_anchor, ''))
       <> pg_catalog.length(v_anchor) THEN
    RAISE EXCEPTION 'Unexpected Giving worker' USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_anchor, v_insert);
END;
$worker$;

CREATE FUNCTION private.correct_field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_gift_id UUID,
  p_actor_id UUID, p_assignment_id UUID, p_command_id UUID, p_reviewed_sha256 TEXT
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $$
DECLARE
  v_prior private.field_account_opening_successors;
  v_status TEXT;
  v_result JSONB;
BEGIN
  IF private.field_account_correction_authority(p_tenant_id, p_legal_entity_id, p_actor_id, p_assignment_id)
     IS NULL OR private.environment_kind() IS DISTINCT FROM 'disposable' THEN
    RETURN pg_catalog.jsonb_build_object('outcome','not_found');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_accounts:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_correction_command:' || p_tenant_id::TEXT || ':' || p_command_id::TEXT, 0));
  SELECT * INTO v_prior FROM private.field_account_opening_successors AS c
   WHERE c.tenant_id = p_tenant_id AND c.command_id = p_command_id;
  IF FOUND THEN
    IF (v_prior.legal_entity_id, v_prior.currency, v_prior.recorded_by, v_prior.recorded_by_assignment_id)
       IS DISTINCT FROM (p_legal_entity_id, p_currency, p_actor_id, p_assignment_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome','not_found');
    END IF;
    IF (v_prior.posted_gift_id, v_prior.reviewed_sha256) IS DISTINCT FROM (p_gift_id, p_reviewed_sha256) THEN
      RETURN pg_catalog.jsonb_build_object('outcome','semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome','exact_replay','version',v_prior.version,
      'commandId',p_command_id,'recordedAt',v_prior.recorded_at);
  END IF;
  -- Reject unrelated IDs before acquiring Giving's global gift lock.
  IF NOT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
       AND g.id = p_gift_id AND (EXISTS (
         SELECT 1 FROM private.field_account_gift_work AS w
          WHERE w.tenant_id = g.tenant_id AND w.posted_gift_id = g.id AND w.reason = 'needs_opening')
       OR EXISTS (
         SELECT 1 FROM private.field_account_opening_corrections AS c
          WHERE c.tenant_id = g.tenant_id AND c.posted_gift_id = g.id))
  ) THEN RETURN pg_catalog.jsonb_build_object('outcome','not_found'); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift_id::TEXT, 2681));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_corrections:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT || ':' || p_currency, 0));
  v_result := private.append_field_account_correction(p_tenant_id, p_legal_entity_id, p_currency, p_gift_id,
    p_actor_id, p_assignment_id, p_command_id, p_reviewed_sha256);
  IF v_result ->> 'outcome' = 'applied' THEN
    v_status := private.process_field_account_gift(p_tenant_id, p_gift_id, TRUE);
    -- Keep Giving's late marks for a future first link. Only proven
    -- exclusions may remain after the reviewed entries are counted.
    IF v_status IS DISTINCT FROM 'settled' AND NOT (v_status IS NOT DISTINCT FROM 'needs_opening' AND EXISTS (
      SELECT 1 FROM private.field_account_correction_root(p_tenant_id, p_legal_entity_id, p_currency) AS r
       WHERE private.field_account_correction_proof(p_tenant_id, p_gift_id, r.manifest_id, r.zone)
             ->> 'cause' IN ('not_linked','missing_link')
    )) THEN
      RAISE EXCEPTION 'field_account_correction_changed' USING ERRCODE = '40001';
    END IF;
  END IF;
  RETURN v_result;
END;
$$;
ALTER FUNCTION private.correct_field_account_opening(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.correct_field_account_opening(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.correct_field_account_opening(UUID, UUID, TEXT, UUID, UUID, UUID, UUID, TEXT)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_account_opening_corrections(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_after_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s'
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
  v_session UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.correct_opening');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.correct_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
   ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  v_result := private.staff_field_account_corrections(
    v_ctx.tenant_id, p_legal_entity_id, p_currency, p_after_id, v_ctx.actor_id, v_ctx.assignment_id);
  v_session := private.staff_request_session_id();
  IF private.staff_session_required(v_ctx.actor_id, v_session)
     AND NOT private.staff_session_is_current(v_ctx.actor_id, v_session) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;
  RETURN COALESCE(v_result, pg_catalog.jsonb_build_object('outcome','not_found'));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_field_account_opening_corrections(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_account_opening_corrections(UUID, UUID, TEXT, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.correct_field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_gift_id UUID,
  p_reviewed_sha256 TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s'
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
  v_session UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.correct_opening');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.correct_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
   ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_reviewed_sha256 ~ '^[0-9a-f]{64}$'
      AND pg_catalog.num_nonnulls(p_gift_id, p_command_id, p_correlation_id) = 3) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome','not_found');
  END IF;
  v_result := private.correct_field_account_opening(
    v_ctx.tenant_id, p_legal_entity_id, p_currency, p_gift_id, v_ctx.actor_id,
    v_ctx.assignment_id, p_command_id, p_reviewed_sha256);
  IF v_result ->> 'outcome' = 'applied' THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_opening_corrected', 'legal_entity',
            p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
              'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id,
              'correlation_id', p_correlation_id, 'currency', p_currency,
              'version', v_result -> 'version', 'proof_class', 'synthetic'));
  END IF;
  v_session := private.staff_request_session_id();
  IF private.staff_session_required(v_ctx.actor_id, v_session)
     AND NOT private.staff_session_is_current(v_ctx.actor_id, v_session) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;
  RETURN COALESCE(v_result, pg_catalog.jsonb_build_object('outcome','not_found'));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.correct_field_account_opening(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.correct_field_account_opening(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_account_opening_corrections(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_after_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.read_field_account_opening_corrections(p_tenant_id, p_legal_entity_id, p_currency, p_after_id);
$$;
ALTER FUNCTION public.read_field_account_opening_corrections(UUID, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_opening_corrections(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_opening_corrections(UUID, UUID, TEXT, UUID) TO authenticated;

CREATE FUNCTION public.correct_field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_gift_id UUID,
  p_reviewed_sha256 TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.correct_field_account_opening(p_tenant_id, p_legal_entity_id, p_currency, p_gift_id, p_reviewed_sha256, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.correct_field_account_opening(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.correct_field_account_opening(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.correct_field_account_opening(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID) TO authenticated;

DO $capability$
DECLARE
  v_anchor CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.prepare_opening''),\n';
  v_line CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.correct_opening''),\n';
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_anchor, ''))
       <> pg_catalog.length(v_anchor)
     OR pg_catalog.strpos(v_text, v_line) > 0 THEN
    RAISE EXCEPTION 'authz.assignment_capabilities has another text than expected'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_anchor, v_anchor || v_line);
END;
$capability$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
