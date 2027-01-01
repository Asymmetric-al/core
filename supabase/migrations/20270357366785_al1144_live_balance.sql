-- AL-1144, AL-1146, AL-1147 and AL-1142. Only the Operational Cutover can
-- start an entity. Until then the four triggers queue nothing, so a gift and a
-- change to its tables still fit in one transaction. Each row asks whether its
-- entity has started when it is written, so the cutover must hold off postings
-- until its start is committed. A check at commit would only narrow that gap.
-- Giving has finished writing the complete gift, including both halves of a
-- correction, when they run. They neither enter nor wait for the books.
--
-- Lock order: Giving, gift (2681), then shared nonblocking target locks.
-- A link change never takes a gift lock or writes a retry row. The due query
-- observes a new link directly, so there is no inverse order through the queue.
-- Installing the foreign keys and triggers takes SHARE ROW EXCLUSIVE on
-- public.tenants, private.field_account_occurrences and the four posted tables
-- (posted_gifts, posted_gift_lines, posted_gift_successors, posted_gift_entries,
-- matching private.write_posted_correction's order of successors before entries).
-- No existing row is scanned or changed.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes nothing.
-- SELECT to_regclass('private.field_account_gift_work') IS NOT NULL;
-- Down: rollback_20270357366785_al1144_live_balance.sql, before use only.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_gift_work (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  posted_gift_id UUID PRIMARY KEY,
  reason TEXT NOT NULL CHECK (reason IN (
    'no_link', 'no_account_in_currency', 'needs_opening', 'link_busy', 'error'
  )),
  first_seen TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  attempted_at TIMESTAMPTZ NOT NULL,
  next_attempt TIMESTAMPTZ NOT NULL,
  attempts BIGINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code TEXT CHECK (last_error_code ~ '^[0-9A-Z]{5}$'),
  CHECK ((reason = 'error') = (last_error_code IS NOT NULL)),
  FOREIGN KEY (tenant_id, posted_gift_id)
    REFERENCES public.posted_gifts (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_account_gift_work OWNER TO postgres;
ALTER TABLE private.field_account_gift_work ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_gift_work FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.field_account_gift_work FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT (tenant_id, posted_gift_id), UPDATE (attempts)
  ON private.field_account_gift_work TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_account_gift_work
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE INDEX field_account_gift_work_due_idx
  ON private.field_account_gift_work (next_attempt, tenant_id, posted_gift_id);

-- The first admitted share fixes the provider evidence for the whole
-- event. Its occurrence owns the day. A loss and a win have separate keys.
CREATE TABLE private.field_account_provider_dates (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  posted_gift_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  entry_kind TEXT NOT NULL CHECK (entry_kind IN (
    'refund_reversal', 'refund_reinstatement', 'dispute_reversal', 'dispute_reinstatement'
  )),
  provider_source TEXT NOT NULL,
  occurrence_id UUID NOT NULL,
  happened_at TIMESTAMPTZ NOT NULL,
  cutover_tz TEXT NOT NULL,
  evidence JSONB NOT NULL,
  PRIMARY KEY (tenant_id, posted_gift_id, entry_kind, provider_source),
  FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency, occurrence_id)
    REFERENCES private.field_account_occurrences
      (tenant_id, posted_gift_id, legal_entity_id, currency, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_account_provider_dates OWNER TO postgres;
ALTER TABLE private.field_account_provider_dates ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_provider_dates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.field_account_provider_dates FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER field_account_provider_dates_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_provider_dates
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_provider_dates_no_truncate
  BEFORE TRUNCATE ON private.field_account_provider_dates
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_provider_dates
  ENABLE ALWAYS TRIGGER field_account_provider_dates_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_provider_dates_no_truncate;

-- A late message need not cause a Giving entry or leave a retry. Surface
-- changed days from source evidence even then. Only the correction owner
-- can decide what to append and which later close may include it.
CREATE VIEW private.field_account_provider_date_conflicts WITH (security_invoker = true) AS
  SELECT p.tenant_id, p.posted_gift_id, p.entry_kind, p.provider_source, p.occurrence_id,
         o.occurred_on AS recorded_day, d.observed_day
    FROM private.field_account_provider_dates AS p
    JOIN private.field_account_occurrences AS o ON o.tenant_id = p.tenant_id AND o.id = p.occurrence_id
    CROSS JOIN LATERAL (
      SELECT (pg_catalog.min(private.gift_change_happened_at(e)) AT TIME ZONE p.cutover_tz)::DATE AS observed_day
        FROM public.posted_gift_entries AS e
       WHERE e.tenant_id = p.tenant_id AND e.posted_gift_id = p.posted_gift_id
         AND e.entry_kind = p.entry_kind AND pg_catalog.split_part(e.source_key, '/', 1) = p.provider_source
    ) AS d
   WHERE d.observed_day IS DISTINCT FROM o.occurred_on;

ALTER VIEW private.field_account_provider_date_conflicts OWNER TO postgres;
REVOKE ALL ON private.field_account_provider_date_conflicts FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- CREATE OR REPLACE preserves AL-1140's postgres owner and owner-only EXECUTE.
CREATE OR REPLACE FUNCTION private.check_field_account_occurrence(
  p_tenant_id UUID,
  p_occurrence_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  missing RECORD;
BEGIN
  IF (SELECT pg_catalog.sum(e.amount_minor::NUMERIC) = 0
             AND pg_catalog.bool_or(e.side = 'account')
             AND pg_catalog.bool_or(e.side = 'control')
        FROM private.field_account_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.occurrence_id = p_occurrence_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_occurrence_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.field_account_coverage AS c
     WHERE c.tenant_id = p_tenant_id AND c.occurrence_id = p_occurrence_id
  ) THEN
    RAISE EXCEPTION 'field_account_occurrence_uncovered'
      USING ERRCODE = '23514';
  END IF;

  -- Usually the original line already covers the basis. Only pay for
  -- checking a later arrival when this line first entered support on a move.
  FOR missing IN
    SELECT DISTINCT e.posted_gift_id, e.posted_gift_line_id, e.field_account_id
      FROM private.field_account_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.occurrence_id = p_occurrence_id
       AND e.side = 'account'
       AND NOT EXISTS (
         SELECT 1 FROM private.field_account_coverage AS c
          WHERE c.tenant_id = e.tenant_id
            AND c.source_kind = 'line'
            AND c.source_id = e.posted_gift_line_id
            AND c.posted_gift_line_id = e.posted_gift_line_id
       )
  LOOP
    -- A real arrival is also a basis for that account. Prove the complete
    -- Giving pair, its placement and the credit with both arrival facts.
    -- A refund, a correction or a bare successor cannot establish a basis.
    IF NOT EXISTS (
      SELECT 1
        FROM public.posted_gift_successors AS m
        JOIN public.posted_gift_entries AS incoming
          ON incoming.tenant_id = m.tenant_id AND incoming.posted_gift_id = m.posted_gift_id
         AND incoming.posted_gift_line_id = m.posted_gift_line_id AND incoming.entry_kind = 'correction_delta'
         AND incoming.source_key = m.id::TEXT || ':to' AND incoming.amount_delta_cents > 0
        JOIN public.posted_gift_entries AS outgoing
          ON outgoing.tenant_id = m.tenant_id AND outgoing.posted_gift_id = m.posted_gift_id
         AND outgoing.posted_gift_line_id = m.posted_gift_line_id AND outgoing.entry_kind = 'correction_delta'
         AND outgoing.source_key = m.id::TEXT || ':from' AND outgoing.amount_delta_cents = -incoming.amount_delta_cents
        JOIN private.field_account_coverage AS c
          ON c.tenant_id = m.tenant_id AND c.posted_gift_line_id = m.posted_gift_line_id
         AND c.source_kind = 'entry' AND c.source_id = incoming.id
        JOIN private.field_account_coverage AS s
          ON s.tenant_id = c.tenant_id AND s.posted_gift_line_id = c.posted_gift_line_id
         AND s.occurrence_id = c.occurrence_id AND s.source_kind = 'successor' AND s.source_id = m.id
        JOIN private.field_account_occurrences AS o
          ON o.tenant_id = c.tenant_id AND o.id = c.occurrence_id AND o.kind = 'gift_moved'
        JOIN private.field_account_entries AS credit
          ON credit.tenant_id = c.tenant_id AND credit.occurrence_id = c.occurrence_id
         AND credit.posted_gift_line_id = c.posted_gift_line_id AND credit.field_account_id = missing.field_account_id
         AND credit.amount_minor = incoming.amount_delta_cents
        JOIN private.field_accounts AS a ON a.tenant_id = credit.tenant_id AND a.id = credit.field_account_id
        JOIN LATERAL private.field_support_target_link(m.tenant_id, 'fund', m.fund_id, m.created_at) AS link
          ON link.support_assignment_id = a.support_assignment_id
       WHERE m.tenant_id = p_tenant_id AND m.posted_gift_id = missing.posted_gift_id
         AND m.posted_gift_line_id = missing.posted_gift_line_id AND m.action = 'fund_correction'
    ) THEN
      RAISE EXCEPTION 'field_account_line_uncounted' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  -- A move can net to zero at any size. Match each line's credits and debits
  -- separately to Giving, with opposite signs on the control side.
  -- A successor identifies the change and adds no money.
  IF EXISTS (
    WITH facts AS MATERIALIZED (
      SELECT c.posted_gift_id, c.posted_gift_line_id AS line_id, c.source_id,
             CASE c.source_kind
               WHEN 'line' THEN (
                 SELECT l.amount FROM public.posted_gift_lines AS l
                  WHERE l.tenant_id = c.tenant_id AND l.id = c.source_id
               )
               WHEN 'entry' THEN (
                 SELECT p.amount_delta_cents FROM public.posted_gift_entries AS p
                  WHERE p.tenant_id = c.tenant_id AND p.posted_gift_id = c.posted_gift_id
                    AND p.id = c.source_id AND p.posted_gift_line_id = c.posted_gift_line_id
               )
               WHEN 'successor' THEN 0
             END AS direct_minor
        FROM private.field_account_coverage AS c
       WHERE c.tenant_id = p_tenant_id AND c.occurrence_id = p_occurrence_id
    ), ordered AS MATERIALIZED (
      -- Only a covered gift-wide entry needs replay. Unnumbered history comes first.
      SELECT e.id, e.posted_gift_id, e.posted_gift_line_id, pg_catalog.row_number() OVER (
               ORDER BY e.entry_number NULLS FIRST, e.created_at, e.effective_at,
                        e.posted_gift_line_id NULLS FIRST, e.id
             ) AS position
        FROM public.posted_gift_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.posted_gift_id = (SELECT DISTINCT posted_gift_id FROM facts WHERE direct_minor IS NULL)
    ), shares AS MATERIALIZED (
      -- Giving owns the split. The difference between adjacent prefixes is
      -- the entry's share, even when other lines will be counted later.
      SELECT e.id, b.line_id, b.cents - a.cents AS minor
        FROM ordered AS e
        CROSS JOIN LATERAL private.historic_designated_balances(p_tenant_id, e.posted_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position >= e.position)) AS a
        JOIN LATERAL private.historic_designated_balances(p_tenant_id, e.posted_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position > e.position)) AS b
          ON b.line_id = a.line_id
       WHERE e.posted_gift_line_id IS NULL AND b.cents <> a.cents
         AND e.id = ANY (ARRAY(SELECT source_id FROM facts WHERE direct_minor IS NULL))
    ), amounts AS (
      SELECT e.posted_gift_line_id AS line_id, e.amount_minor AS minor, e.side
        FROM private.field_account_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.occurrence_id = p_occurrence_id
      UNION ALL
      SELECT f.line_id, COALESCE(f.direct_minor, s.minor), 'source'
        FROM facts AS f
        LEFT JOIN shares AS s ON f.direct_minor IS NULL AND s.id = f.source_id AND s.line_id = f.line_id
    )
    SELECT 1 FROM amounts
     GROUP BY line_id
    HAVING pg_catalog.bool_or(minor IS NULL)
        OR pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'account')
           IS DISTINCT FROM pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'account')
           IS DISTINCT FROM pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'control')
           IS DISTINCT FROM -pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'control')
           IS DISTINCT FROM -pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'source')
  ) THEN
    RAISE EXCEPTION 'field_account_coverage_amount'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

COMMENT ON FUNCTION private.check_field_account_occurrence(UUID, UUID) IS
  'Refuses an occurrence without both sides, that does not add up to zero, that covers nothing, that changes a line without a counted original or a proved arrival on this account, or whose credits or debits differ from the covered facts on any line. Giving supplies each line''s share of a gift-wide entry. Every kind is held to all of this: a later kind that needs an exception, such as an opening figure (#1221), must be named here (AL-1140, AL-1144).';

-- Resolve each endpoint at the instant Giving put the line there. In particular
-- never follow the current owner of a fund, or a later prospective link.
CREATE FUNCTION private.field_account_gift_targets(p_tenant_id UUID, p_gift_id UUID)
RETURNS TABLE (
  line_id UUID, original_minor BIGINT, original_account UUID, move_id UUID,
  target_id UUID, assignment_id UUID, account_id UUID, original_reason TEXT
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT l.id, l.amount, a.id, m.id, COALESCE(m.fund_id, l.fund_id, l.missionary_id),
         CASE WHEN m.id IS NULL THEN s.support_assignment_id ELSE t.support_assignment_id END,
         CASE WHEN m.id IS NULL THEN a.id ELSE b.id END,
         CASE WHEN s.id IS NULL THEN 'no_link'
              WHEN s.support_assignment_id IS NOT NULL AND a.id IS NULL THEN 'no_account_in_currency' END
    FROM public.posted_gifts AS g
    JOIN public.posted_gift_lines AS l
      ON l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND NOT l.is_fee_cover
    LEFT JOIN LATERAL private.field_support_target_link(
      l.tenant_id, CASE WHEN l.fund_id IS NULL THEN 'missionary' ELSE 'fund' END,
      COALESCE(l.fund_id, l.missionary_id), g.posted_at
    ) AS s ON true
    LEFT JOIN private.field_accounts AS a
      ON a.tenant_id = g.tenant_id AND a.legal_entity_id = g.legal_entity_id
     AND a.support_assignment_id = s.support_assignment_id AND a.currency = g.currency
    LEFT JOIN LATERAL (
      SELECT v.id, v.fund_id, v.created_at FROM public.posted_gift_successors AS v
       WHERE v.tenant_id = l.tenant_id AND v.posted_gift_id = l.posted_gift_id
         AND v.posted_gift_line_id = l.id AND v.action = 'fund_correction'
       ORDER BY v.revision DESC LIMIT 1
    ) AS m ON true
    LEFT JOIN LATERAL private.field_support_target_link(
      l.tenant_id, 'fund', m.fund_id, m.created_at
    ) AS t ON m.id IS NOT NULL
    LEFT JOIN private.field_accounts AS b
      ON b.tenant_id = g.tenant_id AND b.legal_entity_id = g.legal_entity_id
     AND b.support_assignment_id = t.support_assignment_id AND b.currency = g.currency
   WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id;
$$;

-- Reconstruct the placement of each line at each Giving event. The ordinal
-- groups the two legs of a move and all of a payment's shares, but never a
-- reversal with its reinstatement. Unnumbered history precedes numbered rows.
CREATE FUNCTION private.field_account_line_changes(p_tenant_id UUID, p_gift_id UUID)
RETURNS TABLE (
  ordinal BIGINT, kind TEXT, happened TIMESTAMPTZ, line_id UUID,
  account_id UUID, minor BIGINT, coverage JSONB, provider_kind TEXT, provider_source TEXT
)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  item RECORD;
  holder UUID;
  fact JSONB;
BEGIN
  FOR item IN
    WITH targets AS MATERIALIZED (
      SELECT * FROM private.field_account_gift_targets(p_tenant_id, p_gift_id)
    ), ordered AS MATERIALIZED (
      SELECT e.id, e.posted_gift_line_id, e.entry_kind, e.source_key, e.amount_delta_cents,
             e.effective_at AS happened_at,
             s.id AS successor, s.action, s.fund_id, s.created_at AS moved_at,
             pg_catalog.row_number() OVER (
               ORDER BY e.entry_number NULLS FIRST, e.created_at, e.effective_at,
                        e.posted_gift_line_id NULLS FIRST, e.id
             ) AS position,
             CASE WHEN s.id IS NOT NULL THEN s.id::TEXT
                  WHEN e.entry_kind IN ('refund_reversal','refund_reinstatement',
                                        'dispute_reversal','dispute_reinstatement')
                    THEN pg_catalog.split_part(e.source_key, '/', 1)
                  ELSE e.id::TEXT END AS source
        FROM public.posted_gift_entries AS e
        LEFT JOIN public.posted_gift_successors AS s
          ON s.tenant_id = e.tenant_id AND s.posted_gift_id = e.posted_gift_id
         AND s.id::TEXT = pg_catalog.split_part(e.source_key, ':', 1)
         AND s.action IN ('amount_correction','fund_correction','imported_void')
       WHERE e.tenant_id = p_tenant_id AND e.posted_gift_id = p_gift_id
    ), events AS (
      SELECT e.*, pg_catalog.min(e.position) OVER (PARTITION BY e.entry_kind, e.source) AS event,
             pg_catalog.min(e.happened_at) OVER (PARTITION BY e.entry_kind, e.source) AS event_time
        FROM ordered AS e
    ), shares AS (
      SELECT e.id, e.posted_gift_line_id AS line, e.amount_delta_cents AS delta
        FROM ordered AS e WHERE e.posted_gift_line_id IS NOT NULL
      UNION ALL
      -- Only old, gift-wide entries need a split. Ask Giving for the two
      -- adjacent prefixes. Named entries already contain its exact allocation.
      SELECT e.id, b.line_id, b.cents - a.cents
        FROM ordered AS e
        CROSS JOIN LATERAL private.historic_designated_balances(p_tenant_id, p_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position >= e.position)) AS a
        JOIN LATERAL private.historic_designated_balances(p_tenant_id, p_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position > e.position)) AS b
          ON b.line_id = a.line_id
       WHERE e.posted_gift_line_id IS NULL AND b.cents <> a.cents
    ), timeline AS (
      SELECT t.line_id AS line, 0::BIGINT AS event, 'gift' AS effect, NULL::TIMESTAMPTZ AS event_time,
             t.original_account AS destination, t.original_minor AS delta,
             t.line_id AS id, NULL::UUID AS successor, NULL::UUID AS arrival,
             NULL::TEXT AS entry_kind, NULL::TEXT AS source
        FROM targets AS t
      UNION ALL
      SELECT h.line, e.event,
             CASE WHEN e.action = 'fund_correction' THEN 'gift_moved'
                  WHEN e.action = 'imported_void' OR e.entry_kind IN
                    ('refund_reversal','dispute_reversal','void','write_off') THEN 'gift_reversal'
                  WHEN e.entry_kind IN ('refund_reinstatement','dispute_reinstatement') THEN 'gift_reinstated'
                  WHEN e.entry_kind = 'correction_delta' THEN 'gift_correction' END,
             e.event_time, a.id, h.delta, e.id, e.successor, arrival.id, e.entry_kind, e.source
        FROM shares AS h
        JOIN targets AS t ON t.line_id = h.line
        JOIN events AS e ON e.id = h.id
        LEFT JOIN ordered AS arrival ON e.action = 'fund_correction'
         AND arrival.source_key = e.successor::TEXT || ':to' AND arrival.entry_kind = 'correction_delta'
        LEFT JOIN LATERAL private.field_support_target_link(
          p_tenant_id, 'fund', e.fund_id, e.moved_at
        ) AS link ON e.action = 'fund_correction'
        JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = p_gift_id
        LEFT JOIN private.field_accounts AS a
          ON a.tenant_id = g.tenant_id AND a.legal_entity_id = g.legal_entity_id
         AND a.currency = g.currency AND a.support_assignment_id = link.support_assignment_id
       WHERE e.action IS DISTINCT FROM 'fund_correction' OR e.source_key = e.successor::TEXT || ':from'
    )
    SELECT f.*, c.source_id IS NOT NULL AS applied, r.source_id IS NOT NULL AS arrived
      FROM timeline AS f
      LEFT JOIN private.field_account_coverage AS c
        ON c.tenant_id = p_tenant_id AND c.posted_gift_line_id = f.line
       AND c.source_id = f.id AND c.source_kind = CASE WHEN f.event = 0 THEN 'line' ELSE 'entry' END
      LEFT JOIN private.field_account_coverage AS r
        ON r.tenant_id = p_tenant_id AND r.posted_gift_line_id = f.line
       AND r.source_id = f.arrival AND r.source_kind = 'entry'
     ORDER BY f.line, f.event
  LOOP
    ordinal := item.event;
    kind := item.effect;
    happened := item.event_time;
    provider_kind := CASE WHEN item.entry_kind IN ('refund_reversal', 'refund_reinstatement',
      'dispute_reversal', 'dispute_reinstatement') THEN item.entry_kind END;
    provider_source := CASE WHEN provider_kind IS NOT NULL THEN item.source END;
    line_id := item.line;
    minor := item.delta;
    fact := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'source_kind', CASE WHEN ordinal = 0 THEN 'line' ELSE 'entry' END,
      'source_id', item.id, 'posted_gift_line_id', line_id));

    IF ordinal = 0 THEN
      holder := item.destination;
    END IF;

    IF kind = 'gift_moved' THEN
      -- A first link may resolve both endpoints to one account after one
      -- leg has posted. Only an untouched pair may be skipped.
      IF holder = item.destination AND NOT item.applied AND NOT item.arrived THEN CONTINUE; END IF;
      IF holder IS NOT NULL AND NOT item.applied THEN
        account_id := holder;
        coverage := fact;
        RETURN NEXT;
      END IF;
      holder := item.destination;
      IF item.arrived THEN CONTINUE; END IF;
      minor := -item.delta;
      fact := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'source_kind', 'entry', 'source_id', item.arrival, 'posted_gift_line_id', line_id));
    ELSIF item.applied OR (ordinal = 0 AND holder IS NULL) THEN
      CONTINUE;
    END IF;

    IF item.successor IS NOT NULL THEN
      fact := fact || pg_catalog.jsonb_build_object('source_kind', 'successor',
        'source_id', item.successor, 'posted_gift_line_id', line_id);
    END IF;
    IF holder IS NULL THEN CONTINUE; END IF;
    account_id := holder;
    coverage := fact;
    RETURN NEXT;
  END LOOP;
END;
$$;

CREATE FUNCTION private.settle_field_account_gift(p_tenant_id UUID, p_gift_id UUID)
RETURNS TEXT
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  gift RECORD;
  boundary RECORD;
  gift_day DATE;
  event_day DATE;
  event_time TIMESTAMPTZ;
  event_evidence JSONB;
  occurrence UUID;
  target UUID;
  item RECORD;
  applied RECORD;
  reason TEXT;
  desired BIGINT;
BEGIN
  SELECT g.legal_entity_id, g.currency, g.posted_at, g.gift_date, g.staged_gift_id, g.payment_account_binding_id, g.donation_id
    INTO STRICT gift FROM public.posted_gifts AS g
   WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id;

  SELECT * INTO boundary
    FROM private.field_accounts_started_at(p_tenant_id, gift.legal_entity_id, gift.currency);
  IF boundary.started_at IS NULL OR boundary.cutover_zone IS NULL THEN RETURN 'not_started'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant_id AND b.id = gift.payment_account_binding_id AND NOT b.livemode
  ) AND (private.environment_kind() IN ('disposable', 'shared')) IS NOT TRUE THEN
    RETURN 'test_payment';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift_id::TEXT, 2681));
  -- The issuer's receipt date stays with Giving. Use the same business
  -- calendar for payment and changes. Date-only imports have no instant.
  gift_day := COALESCE((
    SELECT (s.paid_at AT TIME ZONE boundary.cutover_zone)::DATE
      FROM public.staged_gifts AS s
     WHERE s.tenant_id = p_tenant_id AND s.id = gift.staged_gift_id
  ), gift.gift_date);
  IF gift.posted_at < boundary.started_at OR
     gift_day < (boundary.started_at AT TIME ZONE boundary.cutover_zone)::DATE THEN
    RETURN 'needs_opening';
  END IF;

  FOR target IN
    SELECT COALESCE(l.fund_id, l.missionary_id) FROM public.posted_gift_lines AS l
     WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = p_gift_id AND NOT l.is_fee_cover
    UNION
    SELECT s.fund_id FROM public.posted_gift_successors AS s
     WHERE s.tenant_id = p_tenant_id AND s.posted_gift_id = p_gift_id AND s.action = 'fund_correction'
    ORDER BY 1
  LOOP
    IF NOT pg_catalog.pg_try_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('field_support_source:' || target::TEXT, 0)
    ) THEN RETURN 'link_busy'; END IF;
  END LOOP;

  IF EXISTS (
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
       AND (d.amount_delta_cents < 0 AND d.amount_delta_cents + a.amount_delta_cents = 0) IS NOT TRUE
  ) THEN RAISE EXCEPTION 'incomplete_fund_correction' USING ERRCODE = '23514'; END IF;

  FOR item IN
    WITH changes AS MATERIALIZED (
      SELECT * FROM private.field_account_line_changes(p_tenant_id, p_gift_id)
    ), entries AS (
      SELECT c.ordinal, c.kind, c.happened, c.provider_kind, c.provider_source,
             pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'posted_gift_line_id', c.line_id, 'side', e.side,
               'field_account_id', e.account, 'amount_minor', e.minor)) AS legs
        FROM changes AS c
        CROSS JOIN LATERAL (VALUES ('account', c.account_id, c.minor), ('control', NULL, -c.minor))
          AS e(side, account, minor)
       GROUP BY c.ordinal, c.kind, c.happened, c.provider_kind, c.provider_source
    ), facts AS (
      SELECT c.ordinal, pg_catalog.jsonb_agg(f.value) AS coverage
        FROM changes AS c CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.coverage) AS f
       GROUP BY c.ordinal
    )
    SELECT e.*, f.coverage FROM entries AS e JOIN facts AS f USING (ordinal) ORDER BY e.ordinal
  LOOP
    event_time := NULL;
    IF item.provider_kind IS NOT NULL THEN
      SELECT o.occurred_on INTO event_day
        FROM private.field_account_provider_dates AS p
        JOIN private.field_account_occurrences AS o ON o.tenant_id = p.tenant_id AND o.id = p.occurrence_id
       WHERE p.tenant_id = p_tenant_id AND p.posted_gift_id = p_gift_id
         AND p.entry_kind = item.provider_kind AND p.provider_source = item.provider_source;
      IF NOT FOUND THEN
        -- Take the resolved instant and its normalized inputs in one snapshot.
        -- Keep no raw payload. Old entries can have only their effective time.
        SELECT pg_catalog.min(private.gift_change_happened_at(e)),
               CASE WHEN item.provider_kind IN ('refund_reversal', 'refund_reinstatement') THEN (
                 SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) ORDER BY a.told_at, pg_catalog.to_jsonb(a))
                   FROM private.gift_refunds AS r
                   CROSS JOIN LATERAL private.gift_refund_answers(r) AS a
                  WHERE r.tenant_id = p_tenant_id AND r.donation_id = gift.donation_id
                    AND r.refund_id = item.provider_source
               ) ELSE (
                 SELECT pg_catalog.to_jsonb(d) FROM public.gift_disputes AS c
                   CROSS JOIN LATERAL private.gift_dispute_days(c) AS d
                  WHERE c.tenant_id = p_tenant_id AND c.donation_id = gift.donation_id
                    AND c.dispute_id = item.provider_source
               ) END
          INTO event_time, event_evidence
          FROM public.posted_gift_entries AS e
         WHERE e.tenant_id = p_tenant_id AND e.posted_gift_id = p_gift_id
           AND e.entry_kind = item.provider_kind AND pg_catalog.split_part(e.source_key, '/', 1) = item.provider_source;
        event_day := (event_time AT TIME ZONE boundary.cutover_zone)::DATE;
      END IF;
    ELSE
      event_day := CASE WHEN item.kind = 'gift' THEN gift_day
        ELSE (item.happened AT TIME ZONE boundary.cutover_zone)::DATE END;
    END IF;

    occurrence := private.append_field_account_occurrence(p_tenant_id, gift.legal_entity_id,
      gift.currency, item.kind, p_gift_id, event_day, item.legs, item.coverage);
    IF event_time IS NOT NULL THEN
      INSERT INTO private.field_account_provider_dates
        (tenant_id, posted_gift_id, legal_entity_id, currency, entry_kind, provider_source,
         occurrence_id, happened_at, cutover_tz, evidence)
      VALUES (p_tenant_id, p_gift_id, gift.legal_entity_id, gift.currency, item.provider_kind,
        item.provider_source, occurrence, event_time, boundary.cutover_zone, COALESCE(event_evidence, '[]'::JSONB));
    END IF;
  END LOOP;

  -- Reconcile every line against Giving, including an empty position after
  -- a full reversal. A mismatch rolls the complete replay back to the savepoint.
  FOR item IN
    SELECT t.*, l.effective_amount_cents
      FROM private.field_account_gift_targets(p_tenant_id, p_gift_id) AS t
      LEFT JOIN private.posted_gift_current_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posted_gift_id = p_gift_id AND l.posted_gift_line_id = t.line_id
  LOOP
    IF item.effective_amount_cents IS NULL THEN
      RAISE EXCEPTION 'missing_giving_line' USING ERRCODE = '23514';
    END IF;
    IF item.account_id IS NULL THEN
      IF item.assignment_id IS NOT NULL THEN
        reason := 'no_account_in_currency';
      ELSE
        reason := COALESCE(reason, 'no_link');
      END IF;
    END IF;

    -- A later arrival does not spend the unlinked origin. A placement
    -- during an explicit stop has no recoverable original_reason.
    IF item.move_id IS NOT NULL AND item.original_reason IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM private.field_account_coverage AS c
       WHERE c.tenant_id = p_tenant_id AND c.source_kind = 'line'
         AND c.source_id = item.line_id AND c.posted_gift_line_id = item.line_id
    ) THEN
      reason := COALESCE(reason, item.original_reason);
    END IF;

    desired := CASE WHEN item.account_id IS NULL THEN 0 ELSE item.effective_amount_cents END;
    SELECT COALESCE(pg_catalog.sum(h.minor) FILTER (WHERE h.id = item.account_id), 0) AS credit,
           COALESCE(pg_catalog.sum(h.minor) FILTER (WHERE h.id IS NULL), 0) AS control,
           pg_catalog.count(*) FILTER (WHERE h.id IS NOT NULL AND h.id IS DISTINCT FROM item.account_id
                                       AND h.minor <> 0) AS other_holders
      INTO applied
      FROM (
        SELECT e.field_account_id AS id, pg_catalog.sum(e.amount_minor) AS minor
          FROM private.field_account_occurrences AS o
          JOIN private.field_account_entries AS e ON e.tenant_id = o.tenant_id AND e.occurrence_id = o.id
         WHERE o.tenant_id = p_tenant_id AND o.posted_gift_id = p_gift_id
           AND e.posted_gift_line_id = item.line_id
         GROUP BY e.field_account_id
      ) AS h;
    IF applied.credit <> desired OR applied.control <> -desired OR applied.other_holders <> 0 THEN
      RAISE EXCEPTION 'inconsistent_field_account_line' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF NOT FOUND THEN RAISE EXCEPTION 'no_designated_lines' USING ERRCODE = '23514'; END IF;

  -- A later move can settle the current position while an earlier arrival
  -- still has no account. A missing first link can reach back. An explicit
  -- stop at the time of the move cannot be undone by a later link.
  IF reason IS NOT NULL THEN RETURN reason; END IF;
  SELECT CASE WHEN link.id IS NULL THEN 'no_link' ELSE 'no_account_in_currency' END
    INTO reason
    FROM public.posted_gift_successors AS m
    JOIN public.posted_gift_entries AS e
      ON e.tenant_id = m.tenant_id AND e.posted_gift_id = m.posted_gift_id
     AND e.posted_gift_line_id = m.posted_gift_line_id AND e.entry_kind = 'correction_delta'
     AND e.source_key = m.id::TEXT || ':to'
    LEFT JOIN private.field_account_coverage AS c
      ON c.tenant_id = e.tenant_id AND c.posted_gift_line_id = e.posted_gift_line_id
     AND c.source_kind = 'entry' AND c.source_id = e.id
    LEFT JOIN LATERAL private.field_support_target_link(
      m.tenant_id, 'fund', m.fund_id, m.created_at
    ) AS link ON true
    LEFT JOIN private.field_accounts AS a
      ON a.tenant_id = m.tenant_id AND a.legal_entity_id = gift.legal_entity_id
     AND a.currency = gift.currency AND a.support_assignment_id = link.support_assignment_id
   WHERE m.tenant_id = p_tenant_id AND m.posted_gift_id = p_gift_id AND m.action = 'fund_correction'
     AND c.source_id IS NULL AND a.id IS NULL
     AND (link.id IS NULL OR link.support_assignment_id IS NOT NULL)
   ORDER BY link.support_assignment_id NULLS LAST LIMIT 1;
  RETURN reason;
END;
$$;

-- One savepoint for the entire replay. Recording the retry is outside it.
CREATE FUNCTION private.process_field_account_gift(p_tenant_id UUID, p_gift_id UUID, p_retry BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  problem TEXT;
  failure TEXT;
  checked TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  BEGIN
    problem := private.settle_field_account_gift(p_tenant_id, p_gift_id);
  EXCEPTION WHEN OTHERS THEN
    problem := 'error';
    failure := SQLSTATE;
  END;

  IF problem IN ('not_started', 'test_payment') THEN RETURN problem; END IF;
  IF problem IS NULL THEN
    DELETE FROM private.field_account_gift_work AS w
     WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = p_gift_id;
    RETURN 'settled';
  END IF;

  INSERT INTO private.field_account_gift_work AS w
    (tenant_id, posted_gift_id, reason, last_error_code, attempted_at, next_attempt)
  VALUES (p_tenant_id, p_gift_id, problem, failure, checked, checked)
  ON CONFLICT (posted_gift_id) DO UPDATE
    SET reason = EXCLUDED.reason, last_error_code = EXCLUDED.last_error_code,
        attempts = w.attempts + p_retry::INTEGER, attempted_at = checked,
        -- A link can already have its timestamp but still be committing.
        -- Retry contention on the next scan, even if the link predates checked.
        -- Time alone never places a gift without a link or from before the
        -- start. A new link wakes it at once; the month is only a safety net.
        next_attempt = CASE WHEN NOT p_retry OR problem = 'link_busy' THEN checked
          WHEN problem IN ('no_link', 'needs_opening') THEN checked + INTERVAL '30 days'
          ELSE checked + LEAST(INTERVAL '1 day',
            INTERVAL '5 minutes' * pg_catalog.power(2, LEAST(w.attempts, 9))) END
  WHERE w.tenant_id = EXCLUDED.tenant_id;
  RETURN problem;
END;
$$;

CREATE FUNCTION private.field_account_after_giving()
RETURNS TRIGGER
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_gift_id UUID;
  v_stamp TEXT;
  v_token TEXT;
  v_seen TEXT;
BEGIN
  IF TG_TABLE_NAME = 'posted_gifts' THEN
    v_gift_id := NEW.id;
  ELSE
    v_gift_id := NEW.posted_gift_id;
  END IF;
  -- Settle once per gift and transaction state. All posted tables are append-only,
  -- so the row-count triple advances whenever a later statement adds a line,
  -- entry or successor, and set_config(..., true) reverts with any savepoint.
  SELECT (SELECT pg_catalog.count(*) FROM public.posted_gift_lines AS l
           WHERE l.tenant_id = NEW.tenant_id AND l.posted_gift_id = v_gift_id)::TEXT
         || ':' ||
         (SELECT pg_catalog.count(*) FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = NEW.tenant_id AND e.posted_gift_id = v_gift_id)::TEXT
         || ':' ||
         (SELECT pg_catalog.count(*) FROM public.posted_gift_successors AS s
           WHERE s.tenant_id = NEW.tenant_id AND s.posted_gift_id = v_gift_id)::TEXT
    INTO v_stamp;
  v_token := '|' || v_gift_id::TEXT || ':' || v_stamp || '|';
  v_seen := COALESCE(pg_catalog.current_setting('asym.field_account_settled', true), '');
  IF pg_catalog.strpos(v_seen, v_token) > 0 THEN
    RETURN NULL;
  END IF;
  PERFORM private.process_field_account_gift(NEW.tenant_id, v_gift_id, false);
  IF pg_catalog.length(v_seen) > 32768 THEN
    v_seen := '';
  END IF;
  PERFORM pg_catalog.set_config('asym.field_account_settled', v_seen || v_token, true);
  RETURN NULL;
END;
$$;

-- The triggers ask these with the rights of the role that posts, tenant_guard
-- or the owner. The answer is one yes or no about an entity's start.
CREATE FUNCTION private.field_accounts_have_started(p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency)).started_at IS NOT NULL;
$$;

CREATE FUNCTION private.field_accounts_have_started_for(p_tenant_id UUID, p_gift_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id
       AND private.field_accounts_have_started(g.tenant_id, g.legal_entity_id, g.currency)
  );
$$;

-- Count a gift once wherever a signed effect is still missing, even when
-- the current holder is settled and the missing history nets to zero.
-- Failed reconciliation can also leave a balance without a usable move.
-- Work through only the waiting gifts that this account or a target linked to
-- it ever touched: an organization can hold many thousands that nothing links.
-- Compiling this plan (jit) took longer than running it, so it stays off.
CREATE FUNCTION private.field_account_live_balance(p_tenant_id UUID, p_field_account_id UUID)
RETURNS TABLE (amount_minor NUMERIC, pending_count BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  SELECT COALESCE((
           SELECT pg_catalog.sum(e.amount_minor) FROM private.field_account_entries AS e
            WHERE e.tenant_id = a.tenant_id AND e.field_account_id = a.id
         ), 0),
         (WITH touched AS (
            SELECT l.posted_gift_id
              FROM private.field_support_sources AS s
              JOIN public.posted_gift_lines AS l ON l.tenant_id = s.tenant_id AND l.fund_id = s.fund_id
             WHERE s.tenant_id = a.tenant_id AND s.support_assignment_id = a.support_assignment_id
            UNION ALL
            SELECT l.posted_gift_id
              FROM private.field_support_sources AS s
              JOIN public.posted_gift_lines AS l ON l.tenant_id = s.tenant_id AND l.missionary_id = s.missionary_id
             WHERE s.tenant_id = a.tenant_id AND s.support_assignment_id = a.support_assignment_id
            UNION ALL
            SELECT m.posted_gift_id
              FROM private.field_support_sources AS s
              JOIN public.posted_gift_successors AS m ON m.tenant_id = s.tenant_id AND m.fund_id = s.fund_id
             WHERE s.tenant_id = a.tenant_id AND s.support_assignment_id = a.support_assignment_id
               AND m.action = 'fund_correction'
            UNION ALL
            SELECT o.posted_gift_id
              FROM private.field_account_entries AS e
              JOIN private.field_account_occurrences AS o ON o.tenant_id = e.tenant_id AND o.id = e.occurrence_id
             WHERE e.tenant_id = a.tenant_id AND e.field_account_id = a.id
          ), near AS MATERIALIZED (
            SELECT w.tenant_id, w.posted_gift_id, w.reason
              FROM private.field_account_gift_work AS w
              JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
             WHERE w.tenant_id = a.tenant_id AND g.legal_entity_id = a.legal_entity_id AND g.currency = a.currency
               AND w.reason <> 'needs_opening'
               AND w.posted_gift_id IN (SELECT t.posted_gift_id FROM touched AS t)
          )
          SELECT pg_catalog.count(*) FROM near AS w
           WHERE (EXISTS (
               SELECT 1 FROM private.field_account_line_changes(w.tenant_id, w.posted_gift_id) AS c
                WHERE c.account_id = a.id
             ) OR (w.reason IN ('error', 'link_busy') AND EXISTS (
               SELECT 1 FROM private.field_account_gift_targets(w.tenant_id, w.posted_gift_id) AS t
                 LEFT JOIN private.posted_gift_current_lines AS l
                   ON l.tenant_id = w.tenant_id AND l.posted_gift_id = w.posted_gift_id
                  AND l.posted_gift_line_id = t.line_id
                WHERE (CASE WHEN t.account_id = a.id THEN l.effective_amount_cents ELSE 0 END)
                  IS DISTINCT FROM COALESCE((
                    SELECT pg_catalog.sum(e.amount_minor)
                      FROM private.field_account_occurrences AS o
                      JOIN private.field_account_entries AS e ON e.tenant_id = o.tenant_id AND e.occurrence_id = o.id
                     WHERE o.tenant_id = w.tenant_id AND o.posted_gift_id = w.posted_gift_id
                       AND e.posted_gift_line_id = t.line_id AND e.field_account_id = a.id
                  ), 0)
             ))))
    FROM private.field_accounts AS a
   WHERE a.tenant_id = p_tenant_id AND a.id = p_field_account_id
     AND private.field_accounts_started_at(a.tenant_id, a.legal_entity_id, a.currency) IS NOT NULL;
$$;

CREATE FUNCTION private.unlinked_field_account_gifts(p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT)
RETURNS TABLE (gift_count BIGINT, amount_minor NUMERIC)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.count(DISTINCT g.id), COALESCE(pg_catalog.sum(l.effective_amount_cents), 0)
    FROM private.field_account_gift_work AS w
    JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
    CROSS JOIN LATERAL private.field_account_gift_targets(g.tenant_id, g.id) AS t
    JOIN private.posted_gift_current_lines AS l
      ON l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND l.posted_gift_line_id = t.line_id
   WHERE w.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
     AND w.reason IN ('no_link','no_account_in_currency') AND t.assignment_id IS NULL
  HAVING private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency) IS NOT NULL;
$$;

-- A changed link wakes this target's delayed work without writing a work row
-- while finance holds the exclusive target lock. Never expose a name or amount.
-- Work that nothing woke and that time cannot place goes last, so that any
-- number of gifts without a link never delays one that can be placed.
CREATE VIEW private.field_account_work_anchors AS
  SELECT w.tenant_id, w.posted_gift_id,
         CASE WHEN link.woke THEN w.attempted_at ELSE w.next_attempt END AS due_at,
         w.reason IN ('no_link', 'needs_opening') AND NOT link.woke AS can_wait
    FROM private.field_account_gift_work AS w
    CROSS JOIN LATERAL (
      SELECT EXISTS (
           SELECT 1 FROM (
             SELECT l.fund_id, CASE WHEN l.fund_id IS NULL THEN l.missionary_id END AS missionary_id,
                    g.posted_at AS placed_at
               FROM public.posted_gift_lines AS l
               JOIN public.posted_gifts AS g ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
              WHERE l.tenant_id = w.tenant_id AND l.posted_gift_id = w.posted_gift_id AND NOT l.is_fee_cover
             UNION ALL
             SELECT m.fund_id, NULL::uuid AS missionary_id, m.created_at FROM public.posted_gift_successors AS m
              WHERE m.tenant_id = w.tenant_id AND m.posted_gift_id = w.posted_gift_id AND m.action = 'fund_correction'
           ) AS placement
           JOIN private.field_support_sources AS s ON s.tenant_id = w.tenant_id
            AND (s.fund_id = placement.fund_id OR s.missionary_id = placement.missionary_id)
          WHERE s.recorded_at >= w.attempted_at AND s.effective_from <= placement.placed_at
      ) AS woke
    ) AS link;

ALTER VIEW private.field_account_work_anchors OWNER TO postgres;
REVOKE ALL ON private.field_account_work_anchors FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Index-driven due list: scheduled work uses field_account_gift_work_due_idx
-- on next_attempt; delayed rows woken by a link saved since their last attempt
-- come from recent links (<= 31 days, bounding the 30-day retry interval). Each
-- part joins the work table itself, so a plan can start from the waiting gifts
-- or from the links, whichever is fewer, and never reads settled history first.
CREATE VIEW private.field_account_due_work AS
  SELECT w.tenant_id, w.posted_gift_id,
         CASE WHEN link.woke THEN w.attempted_at ELSE w.next_attempt END AS due_at,
         w.reason IN ('no_link', 'needs_opening') AND NOT link.woke AS can_wait
    FROM private.field_account_gift_work AS w
    CROSS JOIN LATERAL (
      SELECT EXISTS (
           SELECT 1 FROM (
             SELECT l.fund_id, CASE WHEN l.fund_id IS NULL THEN l.missionary_id END AS missionary_id,
                    g.posted_at AS placed_at
               FROM public.posted_gift_lines AS l
               JOIN public.posted_gifts AS g ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
              WHERE l.tenant_id = w.tenant_id AND l.posted_gift_id = w.posted_gift_id AND NOT l.is_fee_cover
             UNION ALL
             SELECT m.fund_id, NULL::uuid AS missionary_id, m.created_at FROM public.posted_gift_successors AS m
              WHERE m.tenant_id = w.tenant_id AND m.posted_gift_id = w.posted_gift_id AND m.action = 'fund_correction'
           ) AS placement
           JOIN private.field_support_sources AS s ON s.tenant_id = w.tenant_id
            AND (s.fund_id = placement.fund_id OR s.missionary_id = placement.missionary_id)
          WHERE s.recorded_at >= w.attempted_at AND s.effective_from <= placement.placed_at
      ) AS woke
    ) AS link
   WHERE w.next_attempt <= pg_catalog.statement_timestamp()
  UNION ALL
  SELECT DISTINCT h.tenant_id, h.posted_gift_id, h.attempted_at AS due_at, false AS can_wait
    FROM (
      SELECT w.tenant_id, w.posted_gift_id, w.attempted_at
        FROM private.field_account_gift_work AS w
        JOIN public.posted_gift_lines AS l ON l.tenant_id = w.tenant_id AND l.posted_gift_id = w.posted_gift_id AND NOT l.is_fee_cover
        JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
        JOIN private.field_support_sources AS s ON s.tenant_id = l.tenant_id AND s.fund_id = l.fund_id
       WHERE s.fund_id IS NOT NULL
         AND w.next_attempt > pg_catalog.statement_timestamp()
         AND w.attempted_at <= pg_catalog.statement_timestamp()
         AND s.recorded_at >= pg_catalog.statement_timestamp() - INTERVAL '31 days'
         AND s.recorded_at >= w.attempted_at AND s.effective_from <= g.posted_at
      UNION ALL
      SELECT w.tenant_id, w.posted_gift_id, w.attempted_at
        FROM private.field_account_gift_work AS w
        JOIN public.posted_gift_lines AS l ON l.tenant_id = w.tenant_id AND l.posted_gift_id = w.posted_gift_id AND NOT l.is_fee_cover
        JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
        JOIN private.field_support_sources AS s ON s.tenant_id = l.tenant_id AND s.missionary_id = l.missionary_id
       WHERE l.fund_id IS NULL
         AND w.next_attempt > pg_catalog.statement_timestamp()
         AND w.attempted_at <= pg_catalog.statement_timestamp()
         AND s.recorded_at >= pg_catalog.statement_timestamp() - INTERVAL '31 days'
         AND s.recorded_at >= w.attempted_at AND s.effective_from <= g.posted_at
      UNION ALL
      SELECT w.tenant_id, w.posted_gift_id, w.attempted_at
        FROM private.field_account_gift_work AS w
        JOIN public.posted_gift_successors AS m ON m.tenant_id = w.tenant_id AND m.posted_gift_id = w.posted_gift_id AND m.action = 'fund_correction'
        JOIN private.field_support_sources AS s ON s.tenant_id = m.tenant_id AND s.fund_id = m.fund_id
       WHERE s.fund_id IS NOT NULL
         AND w.next_attempt > pg_catalog.statement_timestamp()
         AND w.attempted_at <= pg_catalog.statement_timestamp()
         AND s.recorded_at >= pg_catalog.statement_timestamp() - INTERVAL '31 days'
         AND s.recorded_at >= w.attempted_at AND s.effective_from <= m.created_at
    ) AS h;

ALTER VIEW private.field_account_due_work OWNER TO postgres;
REVOKE ALL ON private.field_account_due_work FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The server can read the same due decisions as the owner without access
-- to the private schema or the work table.
CREATE VIEW tenant_guard.field_account_gift_anchors AS
  SELECT a.tenant_id, a.posted_gift_id, a.due_at, a.can_wait
    FROM private.field_account_work_anchors AS a;
ALTER VIEW tenant_guard.field_account_gift_anchors OWNER TO postgres;
REVOKE ALL ON tenant_guard.field_account_gift_anchors FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.field_account_gift_anchors TO service_role;

CREATE VIEW tenant_guard.field_account_due_gifts AS
  SELECT a.tenant_id, a.posted_gift_id, a.due_at, a.can_wait
    FROM private.field_account_due_work AS a;
ALTER VIEW tenant_guard.field_account_due_gifts OWNER TO postgres;
REVOKE ALL ON tenant_guard.field_account_due_gifts FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.field_account_due_gifts TO service_role;

CREATE FUNCTION public.due_field_account_gifts(p_limit INTEGER)
RETURNS TABLE (gift_id UUID)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  SELECT due.posted_gift_id
    FROM (
      SELECT a.posted_gift_id, a.due_at, a.can_wait, pg_catalog.row_number() OVER (
        PARTITION BY a.tenant_id ORDER BY a.can_wait, a.due_at, a.posted_gift_id
      ) AS turn
        FROM tenant_guard.field_account_due_gifts AS a
    ) AS due
   ORDER BY due.can_wait, due.turn, due.due_at, due.posted_gift_id
   LIMIT LEAST(100, GREATEST(0, p_limit));
$$;

-- Only the guard can enter this helper. It cannot otherwise read the private
-- money tables or call the append. Recheck the anchor under the gift lock.
CREATE FUNCTION private.retry_field_account_gift(p_tenant_id UUID, p_gift_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_account_tenant' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM private.field_account_work_anchors AS a
     WHERE a.tenant_id = p_tenant_id AND a.posted_gift_id = p_gift_id
       AND a.due_at <= pg_catalog.clock_timestamp()
  ) THEN RETURN NULL; END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', private.process_field_account_gift(p_tenant_id, p_gift_id, true));
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.settle_due_field_account_gift(p_tenant_id UUID, p_gift_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(p_gift_id::TEXT, 2681)) THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM private.field_account_gift_work AS w
   WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = p_gift_id
     FOR NO KEY UPDATE OF w;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN private.retry_field_account_gift(p_tenant_id, p_gift_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.settle_due_field_account_gift(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.settle_due_field_account_gift(UUID, UUID) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.settle_due_field_account_gift(p_gift_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant_id
    FROM tenant_guard.field_account_gift_anchors AS a
   WHERE a.posted_gift_id = p_gift_id;
  IF v_tenant_id IS NULL THEN RETURN NULL; END IF;
  RETURN tenant_guard.settle_due_field_account_gift(v_tenant_id, p_gift_id);
END;
$$;

ALTER FUNCTION private.field_account_gift_targets(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_gift_targets(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_gift_targets(UUID, UUID) TO postgres;

ALTER FUNCTION private.field_account_line_changes(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_line_changes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_line_changes(UUID, UUID) TO postgres;

ALTER FUNCTION private.settle_field_account_gift(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.settle_field_account_gift(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.settle_field_account_gift(UUID, UUID) TO postgres;

ALTER FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN) TO postgres;

ALTER FUNCTION private.field_account_after_giving() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_after_giving()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_after_giving() TO postgres;

ALTER FUNCTION private.field_accounts_have_started(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_accounts_have_started(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_accounts_have_started(UUID, UUID, TEXT) TO postgres, tenant_guard;
COMMENT ON FUNCTION private.field_accounts_have_started(UUID, UUID, TEXT) IS
  'Asked once for each row of a posted gift, when it is written. The Operational Cutover must hold off postings until its start is committed, or a gift posted meanwhile is missed (AL-1144).';

ALTER FUNCTION private.field_accounts_have_started_for(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_accounts_have_started_for(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_accounts_have_started_for(UUID, UUID) TO postgres;

ALTER FUNCTION private.field_account_live_balance(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_live_balance(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_live_balance(UUID, UUID) TO postgres;

ALTER FUNCTION private.unlinked_field_account_gifts(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.unlinked_field_account_gifts(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.unlinked_field_account_gifts(UUID, UUID, TEXT) TO postgres;

ALTER FUNCTION public.due_field_account_gifts(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.due_field_account_gifts(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.due_field_account_gifts(INTEGER) TO service_role;

ALTER FUNCTION private.retry_field_account_gift(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retry_field_account_gift(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.retry_field_account_gift(UUID, UUID) TO tenant_guard;

ALTER FUNCTION public.settle_due_field_account_gift(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_due_field_account_gift(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.settle_due_field_account_gift(UUID) TO service_role;

CREATE CONSTRAINT TRIGGER posted_gifts_field_account
  AFTER INSERT ON public.posted_gifts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (private.field_accounts_have_started(NEW.tenant_id, NEW.legal_entity_id, NEW.currency))
  EXECUTE FUNCTION private.field_account_after_giving();

CREATE CONSTRAINT TRIGGER posted_gift_lines_field_account
  AFTER INSERT ON public.posted_gift_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (private.field_accounts_have_started(NEW.tenant_id, NEW.legal_entity_id, NEW.currency))
  EXECUTE FUNCTION private.field_account_after_giving();

CREATE CONSTRAINT TRIGGER posted_gift_successors_field_account
  AFTER INSERT ON public.posted_gift_successors
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (private.field_accounts_have_started_for(NEW.tenant_id, NEW.posted_gift_id))
  EXECUTE FUNCTION private.field_account_after_giving();

CREATE CONSTRAINT TRIGGER posted_gift_entries_field_account
  AFTER INSERT ON public.posted_gift_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (private.field_accounts_have_started(NEW.tenant_id, NEW.legal_entity_id, NEW.currency))
  EXECUTE FUNCTION private.field_account_after_giving();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
