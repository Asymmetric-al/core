-- LOCK-REVIEWED: issue=AL-1148 private.field_account_occurrences has no row anywhere until #1221 starts an entity, so its new unique key reads nothing.
-- AL-1148, AL-1149 and the part of AL-1145 that a close needs (Phase 21: D1, D3, D11
-- and D17; ADR-0090, ADR-0100 and ADR-0106, with the founder amendment of 30 November
-- 2026). A Support Cycle closes. A close locks what the statements of one period say. It
-- never holds a gift back and never changes a balance.
--
-- 1. private.field_account_ingestion: the order in which the occurrences of one Tenant,
--    Legal Entity and currency were seen, 1, 2, 3 and so on. The cursor of a close is the
--    last place it saw, never a time. Posting a gift does not wait for a place and does
--    not get one: private.capture_field_account_ingestion(...) and the close give places
--    to all that is committed and has none, one at a time for each scope. A row names the
--    place before it, so there is no gap, and the cursor its batch went on from, so the
--    order can be worked out again: by recorded_at and id within a batch.
-- 2. private.field_account_opening(...) and private.field_account_opening_positions(...):
--    where the first close starts. They answer nothing until the Operational Cutover
--    (D17, #1221) replaces them, and a missing answer blocks. It never counts as zero.
--    The cutover takes the lock of 1, appends the opening occurrences, captures, and
--    keeps the cursor it got. An opening correction (#1222) is a new occurrence in the
--    open cycle; the opening itself must not change.
-- 3. private.field_account_cadences: monthly or every two weeks, one choice per Tenant.
--    A cycle keeps the choice that stood when it began, so its end never moves and the
--    next one starts where it ended.
-- 4. private.field_account_closes is the Support Cycle Integrity Manifest, one row per
--    close. private.field_account_close_lines is what the statement of each Field Account
--    says, private.field_account_close_items is what the close covers, and
--    private.field_account_assessment_determinations is the one initial determination of
--    a Field Account for a month. An occurrence belongs to the first close whose cursor
--    reaches its place and whose end is after its day. So one that is dated ahead waits
--    for its own cycle, and one that comes late goes into the next close.
-- 5. private.field_account_cycle_review(...) prepares the review and says what holds it.
--    private.field_account_close_faults(...) works the same figures out from the places
--    and the entries, not from what the close wrote. A close that does not match is
--    refused. Every later review checks the chain of all closes before it and works the
--    last ones out again. A gift that no close covers is found however old it is.
-- 6. private.field_account_settlement(...) says what the payment provider's records show
--    of an item. That informs Finance and never holds a close or a gift.
-- 7. Four commands for staff with the new capability field_accounts.close_cycles. The
--    review and the close carry SET statement_timeout = '60s', which PostgREST applies to
--    the request in place of the 8 s of the authenticated role. Both prove a whole cycle
--    and look for gifts that nothing counts among all there are.
--
-- Lookups. A review and a close read whole sets once, and for each item the rows that its
-- key names. Such a lookup is a LATERAL with OFFSET 0, and in it the Tenant is a column of
-- the item, never the argument. The statistics do not know a new organization, so the
-- planner expects one row of it in every table. With the argument it went by the Tenant
-- alone and read every row of the organization again for each item. For the same reason no
-- two sets are joined row by row.
--
-- Not here: opening positions and their corrections (#1221, #1222), any assessment but
-- none, the effects of expenses (#1198), statements as documents (#1162), and durable
-- integrity cases. Nothing here starts an entity.
--
-- Locks. ACCESS EXCLUSIVE on private.field_account_occurrences while its key is built.
-- The foreign keys take SHARE ROW EXCLUSIVE on public.tenants, public.legal_entities,
-- authz.memberships, private.field_accounts, private.settlement_components and
-- private.field_account_assessment_policies while the new tables are empty.
--
-- Recovery. A second run stops at ADD CONSTRAINT (42P07) and changes nothing. This file
-- has committed when this read-only check is true:
--   SELECT to_regclass('private.field_account_closes') IS NOT NULL;
-- Down: rollback_20270357366928_al1148_support_cycle_close.sql, which refuses once a
-- place, a cadence or a close exists.
-- Grants: docs/security/function-execute-grants/al-1148-support-cycle-close.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.field_account_occurrences
  ADD CONSTRAINT field_account_occurrences_tenant_key UNIQUE (tenant_id, id);

CREATE TABLE private.field_account_ingestion (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  position BIGINT NOT NULL
    CONSTRAINT field_account_ingestion_position_check CHECK (position >= 1),
  occurrence_id UUID NOT NULL,
  captured_after BIGINT NOT NULL
    CONSTRAINT field_account_ingestion_captured_after_check
      CHECK (captured_after >= 0 AND captured_after < position),
  after_position BIGINT GENERATED ALWAYS AS (NULLIF(position - 1, 0)) STORED,
  CONSTRAINT field_account_ingestion_pkey
    PRIMARY KEY (tenant_id, legal_entity_id, currency, position),
  -- The occurrence alone. With the Tenant in this key too, the check of a place could go
  -- by the Tenant, and read the whole order, while the planner took the table for empty.
  CONSTRAINT field_account_ingestion_occurrence_key UNIQUE (occurrence_id),
  -- A key over the whole scope was as slow: without statistics each check could read every
  -- occurrence of the Legal Entity. field_account_close_faults compares the scope.
  CONSTRAINT field_account_ingestion_occurrence_fk
    FOREIGN KEY (tenant_id, occurrence_id)
    REFERENCES private.field_account_occurrences (tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_ingestion_no_gap_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, after_position)
    REFERENCES private.field_account_ingestion (tenant_id, legal_entity_id, currency, position)
    ON DELETE RESTRICT
);

COMMENT ON TABLE private.field_account_ingestion IS
  'The order in which the occurrences of one Tenant, Legal Entity and currency were captured, without a gap, append-only. A place is given at a capture and never by the posting. The cursor of a close is a place in it (AL-1148).';

CREATE TABLE private.field_account_cadences (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  version BIGINT NOT NULL
    CONSTRAINT field_account_cadences_version_check CHECK (version BETWEEN 1 AND 9007199254740991),
  cadence TEXT NOT NULL
    CONSTRAINT field_account_cadences_cadence_check CHECK (cadence IN ('monthly', 'biweekly')),
  recorded_at TIMESTAMPTZ NOT NULL
    CONSTRAINT field_account_cadences_recorded_at_check CHECK (pg_catalog.isfinite(recorded_at)),
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT field_account_cadences_pkey PRIMARY KEY (tenant_id, version),
  CONSTRAINT field_account_cadences_recorded_key UNIQUE (tenant_id, recorded_at),
  CONSTRAINT field_account_cadences_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_account_cadences_assignment_fk
    FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.field_account_cadences IS
  'How often the support cycles of a Tenant close, one appended row per choice. No row means monthly. A choice holds for every cycle that begins after it was recorded (AL-1148).';

CREATE TABLE private.field_account_closes (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  number BIGINT NOT NULL
    CONSTRAINT field_account_closes_number_check CHECK (number BETWEEN 1 AND 9007199254740991),
  previous_number BIGINT GENERATED ALWAYS AS (NULLIF(number - 1, 0)) STORED,
  cycle_start DATE NOT NULL,
  cycle_end DATE NOT NULL,
  cadence TEXT NOT NULL
    CONSTRAINT field_account_closes_cadence_check CHECK (cadence IN ('monthly', 'biweekly')),
  previous_cursor BIGINT NOT NULL,
  captured_cursor BIGINT NOT NULL,
  account_opening NUMERIC(38, 0) NOT NULL,
  account_increase NUMERIC(38, 0) NOT NULL,
  account_decrease NUMERIC(38, 0) NOT NULL,
  account_closing NUMERIC(38, 0) NOT NULL,
  control_opening NUMERIC(38, 0) NOT NULL,
  control_increase NUMERIC(38, 0) NOT NULL,
  control_decrease NUMERIC(38, 0) NOT NULL,
  control_closing NUMERIC(38, 0) NOT NULL,
  opening_sha256 TEXT NOT NULL,
  reviewed_sha256 TEXT NOT NULL,
  previous_sha256 TEXT,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL,
  closed_by UUID NOT NULL,
  closed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  correlation_id UUID NOT NULL,
  CONSTRAINT field_account_closes_pkey
    PRIMARY KEY (tenant_id, legal_entity_id, currency, number),
  CONSTRAINT field_account_closes_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_account_closes_ended_key UNIQUE (
    tenant_id, legal_entity_id, currency, number, cycle_end, captured_cursor,
    account_closing, control_closing, opening_sha256, content_sha256),
  CONSTRAINT field_account_closes_continues_fk FOREIGN KEY (
    tenant_id, legal_entity_id, currency, previous_number, cycle_start, previous_cursor,
    account_opening, control_opening, opening_sha256, previous_sha256
  ) REFERENCES private.field_account_closes (
    tenant_id, legal_entity_id, currency, number, cycle_end, captured_cursor,
    account_closing, control_closing, opening_sha256, content_sha256
  ) ON DELETE RESTRICT,
  CONSTRAINT field_account_closes_legal_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_closes_assignment_fk
    FOREIGN KEY (tenant_id, closed_by_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_closes_first_check
    CHECK ((number = 1) = (previous_sha256 IS NULL)),
  CONSTRAINT field_account_closes_dates_check CHECK (
    pg_catalog.isfinite(cycle_start) AND pg_catalog.isfinite(cycle_end) AND cycle_end > cycle_start),
  CONSTRAINT field_account_closes_cursor_check
    CHECK (previous_cursor >= 0 AND captured_cursor >= previous_cursor),
  CONSTRAINT field_account_closes_account_side_check CHECK (
    account_increase >= 0 AND account_decrease <= 0
    AND account_opening + account_increase + account_decrease = account_closing),
  CONSTRAINT field_account_closes_control_side_check CHECK (
    control_increase >= 0 AND control_decrease <= 0
    AND control_opening + control_increase + control_decrease = control_closing),
  CONSTRAINT field_account_closes_balance_check CHECK (
    account_opening + control_opening = 0 AND account_increase + control_decrease = 0
    AND account_decrease + control_increase = 0),
  CONSTRAINT field_account_closes_sha256_check CHECK (
    opening_sha256 ~ '^[0-9a-f]{64}$' AND reviewed_sha256 ~ '^[0-9a-f]{64}$'
    AND content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex'))
);

COMMENT ON TABLE private.field_account_closes IS
  'One Support Cycle Close and its Support Cycle Integrity Manifest for a Tenant, Legal Entity and currency, append-only. It covers the days from cycle_start up to cycle_end and the places after previous_cursor up to captured_cursor. The key to the close before it carries the end, the cursor, both sides and the digest, so there is no gap and no second version. It changes no balance (AL-1148).';

CREATE TABLE private.field_account_close_lines (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  number BIGINT NOT NULL,
  field_account_id UUID NOT NULL,
  opening_minor NUMERIC(38, 0) NOT NULL,
  increase_minor NUMERIC(38, 0) NOT NULL,
  decrease_minor NUMERIC(38, 0) NOT NULL,
  closing_minor NUMERIC(38, 0) NOT NULL,
  item_count BIGINT NOT NULL,
  late_count BIGINT NOT NULL,
  late_minor NUMERIC(38, 0) NOT NULL,
  CONSTRAINT field_account_close_lines_pkey
    PRIMARY KEY (tenant_id, legal_entity_id, currency, number, field_account_id),
  CONSTRAINT field_account_close_lines_close_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, number)
    REFERENCES private.field_account_closes (tenant_id, legal_entity_id, currency, number)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT field_account_close_lines_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, field_account_id)
    REFERENCES private.field_accounts (tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_close_lines_amounts_check CHECK (
    increase_minor >= 0 AND decrease_minor <= 0
    AND opening_minor + increase_minor + decrease_minor = closing_minor),
  CONSTRAINT field_account_close_lines_counts_check
    CHECK (late_count >= 0 AND item_count >= late_count AND (late_count > 0 OR late_minor = 0))
);

COMMENT ON TABLE private.field_account_close_lines IS
  'What the statement of one Field Account says for one closed cycle, append-only. The late amounts are part of the increase and the decrease: they are dated in an earlier cycle and came after it closed (AL-1148).';

CREATE TABLE private.field_account_close_items (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  position BIGINT NOT NULL,
  number BIGINT NOT NULL,
  timing TEXT NOT NULL
    CONSTRAINT field_account_close_items_timing_check CHECK (timing IN ('in_cycle', 'late')),
  settlement TEXT NOT NULL
    CONSTRAINT field_account_close_items_settlement_check CHECK (
      settlement IN ('available', 'pending', 'not_seen', 'not_read', 'no_source', 'not_money')),
  settlement_account_id UUID,
  component_id TEXT,
  component_revision INTEGER,
  CONSTRAINT field_account_close_items_pkey
    PRIMARY KEY (tenant_id, legal_entity_id, currency, position),
  CONSTRAINT field_account_close_items_place_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, position)
    REFERENCES private.field_account_ingestion (tenant_id, legal_entity_id, currency, position)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_close_items_close_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, number)
    REFERENCES private.field_account_closes (tenant_id, legal_entity_id, currency, number)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT field_account_close_items_component_fk
    FOREIGN KEY (settlement_account_id, component_id, component_revision, tenant_id)
    REFERENCES private.settlement_components
      (settlement_account_id, component_id, revision, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT field_account_close_items_component_check CHECK (
    pg_catalog.num_nonnulls(settlement_account_id, component_id, component_revision)
      = CASE WHEN settlement IN ('available', 'pending') THEN 3 ELSE 0 END)
);

CREATE INDEX field_account_close_items_number_idx
  ON private.field_account_close_items (number, tenant_id, legal_entity_id, currency);

COMMENT ON TABLE private.field_account_close_items IS
  'The occurrences that a close covers, each in one close for good, append-only. The settlement says what the provider''s records showed of its money when it closed, and which record. It held nothing back (AL-1145, AL-1148).';

CREATE TABLE private.field_account_assessment_determinations (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  field_account_id UUID NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  covers_from DATE NOT NULL,
  number BIGINT NOT NULL,
  assessment_policy_id UUID NOT NULL,
  method TEXT NOT NULL
    CONSTRAINT field_account_assessment_determinations_method_check CHECK (method = 'no_assessment'),
  assessed_minor BIGINT NOT NULL
    CONSTRAINT field_account_assessment_determinations_assessed_check CHECK (assessed_minor = 0),
  CONSTRAINT field_account_assessment_determinations_pkey
    PRIMARY KEY (tenant_id, legal_entity_id, currency, field_account_id, period_start),
  CONSTRAINT field_account_assessment_determinations_line_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, number, field_account_id)
    REFERENCES private.field_account_close_lines
      (tenant_id, legal_entity_id, currency, number, field_account_id) ON DELETE RESTRICT,
  CONSTRAINT field_account_assessment_determinations_policy_fk
    FOREIGN KEY (tenant_id, legal_entity_id, assessment_policy_id)
    REFERENCES private.field_account_assessment_policies (tenant_id, legal_entity_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_assessment_determinations_month_check CHECK (
    period_start = pg_catalog.date_trunc('month', period_start::TIMESTAMP)::DATE
    AND period_end = (period_start::TIMESTAMP + INTERVAL '1 month')::DATE
    AND covers_from >= period_start AND covers_from < period_end)
);

CREATE INDEX field_account_assessment_determinations_number_idx
  ON private.field_account_assessment_determinations (tenant_id, legal_entity_id, currency, number);

COMMENT ON TABLE private.field_account_assessment_determinations IS
  'The one initial assessment of a Field Account for a calendar month, by the first close that reaches the end of the month, append-only. An account has one when the opening or the close before states it, when it was added before the month ended, or when an item of the close is dated before that. covers_from is later than the month''s first day only in the month the entity started. Every policy so far says that there is none, so the amount is zero (D3, AL-1148).';

DO $tables$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'field_account_ingestion', 'field_account_cadences', 'field_account_closes',
    'field_account_close_lines', 'field_account_close_items',
    'field_account_assessment_determinations'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private.%I OWNER TO postgres', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON TABLE private.%I FROM PUBLIC, anon, authenticated, service_role, tenant_guard',
      v_table);
    EXECUTE pg_catalog.format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON private.%I
         FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation()',
      v_table || '_no_mutate', v_table);
    EXECUTE pg_catalog.format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON private.%I
         FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation()',
      v_table || '_no_truncate', v_table);
    EXECUTE pg_catalog.format(
      'ALTER TABLE private.%I ENABLE ALWAYS TRIGGER %I, ENABLE ALWAYS TRIGGER %I',
      v_table, v_table || '_no_mutate', v_table || '_no_truncate');
  END LOOP;
END;
$tables$;

GRANT SELECT, INSERT ON TABLE private.field_account_cadences TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_cadences
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  OUT basis TEXT, OUT through_date DATE, OUT captured_cursor BIGINT,
  OUT manifest_id UUID, OUT manifest_sha256 TEXT
)
RETURNS RECORD LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT NULL::TEXT, NULL::DATE, NULL::BIGINT, NULL::UUID, NULL::TEXT WHERE FALSE;
$$;

COMMENT ON FUNCTION private.field_account_opening(UUID, UUID, TEXT) IS
  'The active Opening Coverage Manifest of a Legal Entity and currency: basis (no_prior_position or reconciled_position), the first day of the first cycle in the cutover zone, the cursor that the capture gave, and the manifest and its digest. No answer blocks the first close. Only Operational Cutover (#1221) replaces it, and its answer never changes (AL-1148).';

CREATE FUNCTION private.field_account_opening_positions(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS TABLE (field_account_id UUID, amount_minor BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT NULL::UUID, NULL::BIGINT WHERE FALSE;
$$;

COMMENT ON FUNCTION private.field_account_opening_positions(UUID, UUID, TEXT) IS
  'The verified opening position of each Field Account in the manifest, one row for each, also when it is zero. An account that existed at the start and has no row blocks the first close. Only Operational Cutover (#1221) replaces it, and its answer never changes: a correction (#1222) is an occurrence (AL-1148).';

-- The source family that counts for a kind. A later family adds its kinds here together
-- with the check that all of it is there. A kind without a family blocks a close.
CREATE FUNCTION private.field_account_cycle_family(p_kind TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN p_kind IN (
    'gift', 'gift_reversal', 'gift_reinstated', 'gift_correction', 'gift_moved') THEN 'gift' END;
$$;

CREATE FUNCTION private.field_account_cycle_end(p_cycle_start DATE, p_cadence TEXT)
RETURNS DATE LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE p_cadence
    WHEN 'monthly' THEN
      (pg_catalog.date_trunc('month', p_cycle_start::TIMESTAMP) + INTERVAL '1 month')::DATE
    WHEN 'biweekly' THEN p_cycle_start + 14 END;
$$;

CREATE FUNCTION private.field_account_cycle_cadence(p_tenant_id UUID, p_starts_at TIMESTAMPTZ)
RETURNS TEXT LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT c.cadence FROM private.field_account_cadences AS c
     WHERE c.tenant_id = p_tenant_id AND c.recorded_at < p_starts_at
     ORDER BY c.version DESC LIMIT 1), 'monthly');
$$;

CREATE FUNCTION private.field_account_digest(p_text TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_text, 'UTF8')), 'hex');
$$;

CREATE FUNCTION private.capture_field_account_ingestion(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS BIGINT LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = '' SET jit = off SET enable_nestloop = off SET enable_seqscan = off
AS $$
DECLARE
  v_last BIGINT;
  v_added BIGINT;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_accounts:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));

  SELECT COALESCE(pg_catalog.max(i.position), 0) INTO v_last
    FROM private.field_account_ingestion AS i
   WHERE i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id AND i.currency = p_currency;

  INSERT INTO private.field_account_ingestion
    (tenant_id, legal_entity_id, currency, position, occurrence_id, captured_after)
  SELECT p_tenant_id, p_legal_entity_id, p_currency,
         v_last + pg_catalog.row_number() OVER (ORDER BY o.recorded_at, o.id), o.id, v_last
    FROM private.field_account_occurrences AS o
   WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
     AND NOT EXISTS (
       SELECT 1 FROM private.field_account_ingestion AS i
        WHERE i.tenant_id = o.tenant_id AND i.occurrence_id = o.id);
  GET DIAGNOSTICS v_added = ROW_COUNT;

  RETURN v_last + v_added;
END;
$$;

COMMENT ON FUNCTION private.capture_field_account_ingestion(UUID, UUID, TEXT) IS
  'Gives the next places to every occurrence of the scope that is committed and has none, in the order of recorded_at and id, and returns the last place, 0 when there is none. One at a time for each Legal Entity. No posting waits for it (AL-1148).';

CREATE FUNCTION private.field_account_opening_sha256(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS TEXT LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.field_account_digest(pg_catalog.concat_ws('|', 'field_account_opening@1',
           pg_catalog.to_char(s.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
           s.cutover_zone, o.basis, pg_catalog.to_char(o.through_date, 'YYYY-MM-DD'),
           o.captured_cursor::TEXT, o.manifest_id::TEXT, o.manifest_sha256,
           (SELECT pg_catalog.string_agg(p.field_account_id::TEXT || ':' || p.amount_minor::TEXT, ','
                     ORDER BY p.field_account_id, p.amount_minor)
              FROM private.field_account_opening_positions(
                p_tenant_id, p_legal_entity_id, p_currency) AS p)))
    FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency) AS s
   CROSS JOIN private.field_account_opening(p_tenant_id, p_legal_entity_id, p_currency) AS o;
$$;

-- Whether Core holds a gift from before the start that was linked to an account then. It
-- begins with those gifts and reads each set once. A search from each linked fund read
-- every gift again for each of them while the tables had no statistics.
CREATE FUNCTION private.field_account_opening_history(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_started_at TIMESTAMPTZ
)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET enable_nestloop = off
AS $$
  WITH earlier AS MATERIALIZED (
    SELECT g.id, g.posted_at FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
       AND g.posted_at < p_started_at
       -- A test payment counts only where the posting counts it.
       AND ((SELECT private.environment_kind()) IN ('disposable', 'shared') IS TRUE OR NOT EXISTS (
         SELECT 1 FROM public.payment_account_bindings AS b
          WHERE b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id AND NOT b.livemode))
  ), placed AS (
    SELECT 'fund' AS kind, l.fund_id AS target, e.posted_at AS placed_at
      FROM earlier AS e
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = e.id
     WHERE l.fund_id IS NOT NULL AND NOT l.is_fee_cover
    UNION ALL
    SELECT 'missionary', l.missionary_id, e.posted_at
      FROM earlier AS e
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = e.id
     WHERE l.missionary_id IS NOT NULL
    UNION ALL
    SELECT 'fund', m.fund_id, m.created_at
      FROM earlier AS e
      JOIN public.posted_gift_successors AS m ON m.tenant_id = p_tenant_id AND m.posted_gift_id = e.id
     WHERE m.fund_id IS NOT NULL AND m.action = 'fund_correction' AND m.created_at < p_started_at
  )
  SELECT EXISTS (
    SELECT 1 FROM placed AS p
      JOIN private.field_support_sources AS s
        ON s.target_kind = p.kind AND COALESCE(s.fund_id, s.missionary_id) = p.target
       AND s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id
       AND s.version = 1 AND s.recorded_at < p_started_at
      JOIN LATERAL private.field_support_target_link(p_tenant_id, p.kind, p.target, p.placed_at) AS link
        ON link.support_assignment_id IS NOT NULL);
$$;

-- Nothing here is ever taken for zero. An organization starts from nothing only when its
-- manifest says so and Core holds no earlier gift for one of its accounts.
CREATE FUNCTION private.field_account_opening_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_first BOOLEAN
)
RETURNS TEXT[] LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET enable_nestloop = off
AS $$
DECLARE
  v_start RECORD;
  v_open RECORD;
  v_faults TEXT[] := '{}';
BEGIN
  SELECT * INTO v_start
    FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency);
  SELECT * INTO v_open
    FROM private.field_account_opening(p_tenant_id, p_legal_entity_id, p_currency);

  IF pg_catalog.num_nulls(v_start.started_at, v_start.cutover_zone, v_open.basis, v_open.through_date,
       v_open.captured_cursor, v_open.manifest_id, v_open.manifest_sha256) > 0 THEN
    RETURN ARRAY['opening_missing'];
  END IF;

  IF (v_open.basis IN ('no_prior_position', 'reconciled_position')
      AND v_start.started_at = v_open.through_date::TIMESTAMP AT TIME ZONE v_start.cutover_zone
      AND v_open.manifest_sha256 ~ '^[0-9a-f]{64}$'
      AND v_open.captured_cursor BETWEEN 0 AND (
        SELECT COALESCE(pg_catalog.max(i.position), 0) FROM private.field_account_ingestion AS i
         WHERE i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id
           AND i.currency = p_currency)) IS NOT TRUE THEN
    v_faults := v_faults || 'opening_boundary'::TEXT;
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.field_accounts AS a
      JOIN private.field_support_assignments AS s
        ON s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id
     WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id AND a.currency = p_currency
       AND s.created_at < v_start.started_at
       AND NOT EXISTS (
         SELECT 1 FROM private.field_account_opening_positions(
           p_tenant_id, p_legal_entity_id, p_currency) AS p
          WHERE p.field_account_id = a.id)
  ) OR EXISTS (
    SELECT 1 FROM private.field_account_opening_positions(p_tenant_id, p_legal_entity_id, p_currency) AS p
      LEFT JOIN private.field_accounts AS a
        ON a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
       AND a.currency = p_currency AND a.id = p.field_account_id
     GROUP BY p.field_account_id
    HAVING pg_catalog.count(*) > 1 OR pg_catalog.count(a.id) = 0 OR pg_catalog.count(p.amount_minor) = 0
  ) THEN
    v_faults := v_faults || 'opening_incomplete'::TEXT;
  END IF;

  -- An old deficit is not carried over, set to zero or evened out. It has to be settled
  -- before the start. After the start a reversal may take an account below zero.
  IF EXISTS (
    SELECT 1 FROM private.field_account_opening_positions(p_tenant_id, p_legal_entity_id, p_currency) AS p
     WHERE p.amount_minor < 0
  ) THEN
    v_faults := v_faults || 'opening_negative'::TEXT;
  END IF;

  IF EXISTS (
    WITH stated AS MATERIALIZED (
      SELECT p.field_account_id AS account, p.amount_minor AS minor
        FROM private.field_account_opening_positions(p_tenant_id, p_legal_entity_id, p_currency) AS p
    ), written AS MATERIALIZED (
      SELECT e.field_account_id AS account, pg_catalog.sum(e.amount_minor) AS minor
        FROM private.field_account_ingestion AS i
       CROSS JOIN LATERAL (
         SELECT e.field_account_id, e.amount_minor FROM private.field_account_entries AS e
          WHERE e.tenant_id = i.tenant_id AND e.occurrence_id = i.occurrence_id OFFSET 0) AS e
       WHERE i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id AND i.currency = p_currency
         AND i.position <= v_open.captured_cursor
       GROUP BY e.field_account_id
    )
    SELECT 1 FROM (SELECT * FROM stated) AS s
      FULL JOIN (SELECT * FROM written AS w WHERE w.account IS NOT NULL) AS w ON w.account = s.account
     WHERE COALESCE(s.minor, 0) <> COALESCE(w.minor, 0)
    UNION ALL
    SELECT 1
     WHERE (SELECT COALESCE(pg_catalog.sum(s.minor), 0) FROM stated AS s)
           + (SELECT COALESCE(pg_catalog.sum(w.minor), 0) FROM written AS w WHERE w.account IS NULL) <> 0
        OR (v_open.basis = 'no_prior_position' AND (
              v_open.captured_cursor <> 0 OR EXISTS (SELECT 1 FROM stated AS s WHERE s.minor <> 0)))
  ) THEN
    v_faults := v_faults || 'opening_differs'::TEXT;
  END IF;

  -- What the opening holds has an earlier day, and a gift with an earlier day is in it.
  IF EXISTS (
    SELECT 1 FROM private.field_account_ingestion AS i
     CROSS JOIN LATERAL (
       SELECT o.occurred_on FROM private.field_account_occurrences AS o
        WHERE o.tenant_id = i.tenant_id AND o.id = i.occurrence_id OFFSET 0) AS o
     WHERE i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id AND i.currency = p_currency
       AND i.position <= v_open.captured_cursor AND o.occurred_on >= v_open.through_date
  ) OR EXISTS (
    SELECT 1 FROM private.field_account_occurrences AS o
     WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
       AND o.occurred_on < v_open.through_date AND o.kind = 'gift'
       AND NOT EXISTS (
         SELECT 1 FROM private.field_account_ingestion AS i
          WHERE i.occurrence_id = o.id AND i.tenant_id = o.tenant_id
            AND i.position <= v_open.captured_cursor)
  ) THEN
    v_faults := v_faults || 'opening_overlaps'::TEXT;
  END IF;

  IF p_first AND v_open.basis = 'no_prior_position'
     AND private.field_account_opening_history(
       p_tenant_id, p_legal_entity_id, p_currency, v_start.started_at) THEN
    v_faults := v_faults || 'opening_history'::TEXT;
  END IF;

  RETURN v_faults;
END;
$$;

COMMENT ON FUNCTION private.field_account_opening_faults(UUID, UUID, TEXT, BOOLEAN) IS
  'What is wrong with the opening of a Legal Entity and currency: no answer, a boundary that is not the start, an account without a position, a position below zero, positions that differ from the entries on either side, an occurrence on both sides of the boundary, and for the first close from nothing an earlier gift that was already linked when it started (AL-1148).';

ALTER TABLE private.field_account_gift_work
  ADD COLUMN IF NOT EXISTS late_sources UUID[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN private.field_account_gift_work.late_sources IS
  'The gift or the entries whose posting found a start open or done. No opening holds them, whatever instant they carry (AL-1144).';

CREATE FUNCTION private.field_account_late_sources(p_tenant_id UUID, p_gift_id UUID)
RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  WITH gift AS MATERIALIZED (
    SELECT g.id, s.started_at, w.late_sources AS marked,
           g.posted_at >= s.started_at OR COALESCE(g.id = ANY (w.late_sources), false) AS whole
      FROM public.posted_gifts AS g
     CROSS JOIN LATERAL private.field_accounts_started_at(g.tenant_id, g.legal_entity_id, g.currency) AS s
      LEFT JOIN private.field_account_gift_work AS w ON w.tenant_id = g.tenant_id AND w.posted_gift_id = g.id
     WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id AND s.started_at IS NOT NULL
  )
  SELECT l.id
    FROM gift AS g
    JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id
   WHERE g.whole AND NOT l.is_fee_cover
  UNION ALL
  SELECT e.id
    FROM (
      -- A correction dates its entry when its transaction began and itself when it was made.
      -- The number of an entry is Giving's own order, taken under the lock of the gift.
      SELECT e.id, e.posted_gift_line_id, pg_catalog.bool_or(
               g.whole OR e.id = ANY (g.marked) OR GREATEST(e.created_at, m.created_at) >= g.started_at
             ) OVER (ORDER BY e.entry_number NULLS FIRST) AS late
        FROM gift AS g
        JOIN public.posted_gift_entries AS e ON e.tenant_id = p_tenant_id AND e.posted_gift_id = g.id
        LEFT JOIN public.posted_gift_successors AS m
          ON m.tenant_id = e.tenant_id AND m.posted_gift_id = e.posted_gift_id
         AND m.id::TEXT = pg_catalog.split_part(e.source_key, ':', 1)
    ) AS e
    LEFT JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.id = e.posted_gift_line_id
   WHERE e.late AND l.is_fee_cover IS NOT TRUE;
$$;

COMMENT ON FUNCTION private.field_account_late_sources(UUID, UUID) IS
  'Which facts of a gift its opening does not hold: each original line when the gift came since the start, and each entry that did, except on the fee cover. These are the IDs that an occurrence covers. Late is what Giving recorded since the boundary, what its posting marked on the work list, and each entry that Giving wrote after such a one. Whether an occurrence counts it already is another question (AL-1144, AL-1148).';

-- The gifts that a linked fund or missionary held and that have an effect since the start
-- which no occurrence counts. whole: a line of it has its account and nothing counts it.
-- Then the gift is missing from its day on and nothing is left to work out. After a start
-- that can be thousands. part: a change of it came later, or its posting is on the work
-- list. This reads each set once. Without statistics the planner takes a table for empty,
-- and a loop would read all of it again for every gift.
CREATE FUNCTION private.field_account_uncounted_gifts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_started_at TIMESTAMPTZ, p_zone TEXT
)
RETURNS TABLE (gift_id UUID, posted_at TIMESTAMPTZ, given_on DATE, queued TEXT, whole BOOLEAN, part BOOLEAN,
               direct JSONB, changed_on DATE)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET enable_nestloop = off
AS $$
  WITH target AS MATERIALIZED (
    SELECT DISTINCT s.fund_id, s.missionary_id
      FROM private.field_support_sources AS s
     WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id
       AND s.support_assignment_id IS NOT NULL
  ), held AS MATERIALIZED (
    SELECT l.posted_gift_id AS gift, l.id AS line, 'fund' AS kind, l.fund_id AS target
      FROM target AS t
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.fund_id = t.fund_id
     WHERE l.legal_entity_id = p_legal_entity_id AND l.currency = p_currency AND NOT l.is_fee_cover
    UNION ALL
    SELECT l.posted_gift_id, l.id, 'missionary', l.missionary_id
      FROM target AS t
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.missionary_id = t.missionary_id
     WHERE l.legal_entity_id = p_legal_entity_id AND l.currency = p_currency
    UNION ALL
    SELECT m.posted_gift_id, NULL, NULL, NULL
      FROM target AS t
      JOIN public.posted_gift_successors AS m
        ON m.tenant_id = p_tenant_id AND m.fund_id = t.fund_id AND m.action = 'fund_correction'
  ), uncounted AS (
    SELECT h.gift, EXISTS (
             SELECT 1 FROM private.field_accounts AS a
              WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
                AND a.support_assignment_id = link.support_assignment_id AND a.currency = p_currency
           ) AS whole, FALSE AS part, NULL::JSONB AS leg, NULL::DATE AS day
      FROM held AS h
      JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = h.gift
       AND g.posted_at >= p_started_at
      JOIN LATERAL private.field_support_target_link(
        p_tenant_id, h.kind, h.target, g.posted_at) AS link ON link.support_assignment_id IS NOT NULL
     WHERE h.line IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM private.field_account_coverage AS c
        WHERE c.tenant_id = p_tenant_id AND c.source_kind = 'line'
          AND c.source_id = h.line AND c.posted_gift_line_id = h.line)
    UNION ALL
    -- An ordinary correction names its line and supplies the signed amount.
    -- Resolve its original link here, in the same pass that finds the gap.
    -- Moves, provider events and old gift-wide entries need the full timeline.
    SELECT e.posted_gift_id, FALSE, TRUE,
           CASE WHEN e.entry_kind = 'correction_delta' AND l.id IS NOT NULL THEN (
             SELECT pg_catalog.jsonb_build_object('line_id', l.id, 'account_id', a.id, 'minor', e.amount_delta_cents)
               FROM public.posted_gifts AS g
              CROSS JOIN LATERAL private.field_support_target_link(
                g.tenant_id, CASE WHEN l.fund_id IS NULL THEN 'missionary' ELSE 'fund' END,
                COALESCE(l.fund_id, l.missionary_id), g.posted_at) AS link
               JOIN private.field_accounts AS a ON a.tenant_id = g.tenant_id AND a.legal_entity_id = g.legal_entity_id
                AND a.currency = g.currency AND a.support_assignment_id = link.support_assignment_id
              WHERE g.tenant_id = e.tenant_id AND g.id = e.posted_gift_id AND g.posted_at >= p_started_at
           ) END, (e.effective_at AT TIME ZONE p_zone)::DATE
      FROM public.posted_gift_entries AS e
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = e.tenant_id AND l.id = e.posted_gift_line_id
     WHERE e.tenant_id = p_tenant_id AND e.legal_entity_id = p_legal_entity_id
       AND e.currency = p_currency AND e.created_at >= p_started_at AND l.is_fee_cover IS NOT TRUE
       AND e.posted_gift_id IN (SELECT h.gift FROM held AS h)
       AND (e.posted_gift_line_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM private.field_account_coverage AS c
          WHERE c.tenant_id = p_tenant_id AND c.source_kind = 'entry'
            AND c.source_id = e.id AND c.posted_gift_line_id = e.posted_gift_line_id))
    UNION ALL
    SELECT m.posted_gift_id, FALSE, TRUE, NULL, NULL
      FROM public.posted_gift_successors AS m
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = m.tenant_id AND e.posted_gift_id = m.posted_gift_id
       AND pg_catalog.split_part(e.source_key, ':', 1) = m.id::TEXT AND e.created_at < p_started_at
     WHERE m.tenant_id = p_tenant_id AND m.created_at >= p_started_at
       AND m.posted_gift_id IN (SELECT h.gift FROM held AS h)
    UNION ALL
    -- A posting that began before the start and ended after it carries the older instant.
    -- No search above finds it, and the opening did not see it. Its row does, whatever it
    -- waits for: a start, a link, the opening or a repair. Only two reasons say that there
    -- is no account to count it for.
    SELECT w.posted_gift_id, FALSE, TRUE, NULL, NULL FROM private.field_account_gift_work AS w
     WHERE w.tenant_id = p_tenant_id AND w.reason NOT IN ('no_link', 'no_account_in_currency')
       AND w.posted_gift_id IN (SELECT h.gift FROM held AS h)
  ), asked AS MATERIALIZED (
    SELECT u.gift, pg_catalog.bool_or(u.whole) AS whole, pg_catalog.bool_or(u.part) AS part,
           CASE WHEN pg_catalog.bool_and(u.leg IS NOT NULL) THEN pg_catalog.jsonb_agg(u.leg) END AS legs,
           pg_catalog.min(u.day) AS day
      FROM uncounted AS u GROUP BY u.gift
  )
  SELECT g.id, g.posted_at, COALESCE((
           SELECT (s.paid_at AT TIME ZONE p_zone)::DATE FROM public.staged_gifts AS s
            WHERE s.tenant_id = g.tenant_id AND s.id = g.staged_gift_id), g.gift_date),
         w.reason, q.whole, q.part,
         CASE WHEN q.legs IS NOT NULL AND w.posted_gift_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM public.posted_gift_successors AS m
                             WHERE m.tenant_id = g.tenant_id AND m.posted_gift_id = g.id)
            AND NOT EXISTS (SELECT 1 FROM public.posted_gift_entries AS e
                             WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id AND e.created_at < p_started_at)
           THEN q.legs END, q.day
    FROM asked AS q
   CROSS JOIN LATERAL (
      SELECT p.* FROM public.posted_gifts AS p
       WHERE p.tenant_id = p_tenant_id AND p.id = q.gift OFFSET 0
    ) AS g
    LEFT JOIN private.field_account_gift_work AS w
      ON w.tenant_id = g.tenant_id AND w.posted_gift_id = g.id
   WHERE g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
     -- A test payment counts only where the posting counts it.
     AND ((SELECT private.environment_kind()) IN ('disposable', 'shared') IS TRUE OR NOT EXISTS (
       SELECT 1 FROM public.payment_account_bindings AS b
        WHERE b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id AND NOT b.livemode));
$$;

-- The gifts that break the rule that the posting applies to its own work: each line stands
-- whole on the account it is for now, and nowhere else. Asked for all of them at once: one
-- by one, a changed account with twenty thousand gifts took longer than a check may.
CREATE FUNCTION private.field_account_misplaced_gifts(
  p_tenant_id UUID, p_gift_ids UUID[], p_pending JSONB, p_before DATE DEFAULT NULL
)
RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
SET enable_seqscan = off SET enable_nestloop = on SET enable_sort = off SET jit = off
AS $$
  -- The gaps search supplies signed changes by gift. JSON null marks a
  -- failed reconstruction. Its gift_error already holds the review.
  SELECT g.id
    FROM (SELECT p_tenant_id AS tenant_id, u.id FROM pg_catalog.unnest(p_gift_ids) AS u(id) OFFSET 0) AS g
   WHERE p_pending -> g.id::TEXT IS DISTINCT FROM 'null'::JSONB AND (
     SELECT pg_catalog.bool_and(
              (COALESCE(h.here, 0) = w.minor AND COALESCE(h.control, 0) = -w.minor
               AND h.elsewhere = 0) IS TRUE)
       FROM (
         -- Use Giving's full history for successors and historic apportionment.
         -- Otherwise a line stands at its signed sum, even when a correction
         -- took a carried balance below zero.
         WITH ledger AS MATERIALIZED (
           SELECT e.posted_gift_line_id AS line, e.amount_delta_cents AS delta
             FROM public.posted_gift_entries AS e
            WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id
         ), changed AS MATERIALIZED (
           SELECT EXISTS (SELECT 1 FROM ledger WHERE line IS NULL)
               OR EXISTS (SELECT 1 FROM public.posted_gift_successors AS s
                           WHERE s.tenant_id = g.tenant_id AND s.posted_gift_id = g.id) AS yes
         )
         SELECT l.id AS line_id, a.id AS account_id,
                l.amount + COALESCE((SELECT pg_catalog.sum(delta) FROM ledger WHERE line = l.id), 0) AS amount
           FROM public.posted_gifts AS p
           JOIN public.posted_gift_lines AS l
             ON l.tenant_id = p.tenant_id AND l.posted_gift_id = p.id AND NOT l.is_fee_cover
           LEFT JOIN LATERAL (
             SELECT s.support_assignment_id FROM private.field_support_sources AS s
              WHERE s.tenant_id = g.tenant_id AND s.fund_id = l.fund_id AND s.effective_from <= p.posted_at
              ORDER BY s.version DESC LIMIT 1) AS f ON TRUE
           LEFT JOIN LATERAL (
             SELECT s.support_assignment_id FROM private.field_support_sources AS s
              WHERE s.tenant_id = g.tenant_id AND s.missionary_id = l.missionary_id
                AND s.effective_from <= p.posted_at
              ORDER BY s.version DESC LIMIT 1) AS m ON l.fund_id IS NULL
           LEFT JOIN LATERAL (
             SELECT a.id, a.currency FROM private.field_accounts AS a WHERE a.tenant_id = p.tenant_id
               AND a.legal_entity_id = p.legal_entity_id
               AND a.support_assignment_id = ANY (ARRAY[CASE WHEN l.fund_id IS NULL
                 THEN m.support_assignment_id ELSE f.support_assignment_id END])
             ORDER BY a.support_assignment_id, a.currency OFFSET 0) AS a ON a.currency = p.currency
          WHERE p.tenant_id = g.tenant_id AND p.id = g.id AND NOT (SELECT yes FROM changed)
         UNION ALL
         SELECT f.line_id, f.account_id, l.effective_amount_cents
           FROM private.field_account_gift_targets(g.tenant_id, g.id) AS f
           LEFT JOIN private.posted_gift_current_lines AS l
             ON l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND l.posted_gift_line_id = f.line_id
          WHERE (SELECT yes FROM changed)
       ) AS t
      CROSS JOIN LATERAL (
        SELECT CASE WHEN t.account_id IS NULL THEN 0 ELSE t.amount END AS minor) AS w
      CROSS JOIN LATERAL (
        SELECT pg_catalog.sum(k.minor) FILTER (WHERE k.account = t.account_id) AS here,
               pg_catalog.sum(k.minor) FILTER (WHERE k.account IS NULL) AS control,
               pg_catalog.count(*) FILTER (WHERE k.account IS NOT NULL
                 AND k.account IS DISTINCT FROM t.account_id AND k.minor <> 0) AS elsewhere
          FROM (
            SELECT placed.field_account_id AS account, pg_catalog.sum(placed.amount_minor) AS minor
              FROM (
                SELECT e.field_account_id, e.amount_minor
                  FROM (
                    SELECT o.id, o.tenant_id FROM private.field_account_occurrences AS o
                     WHERE o.tenant_id = g.tenant_id AND o.posted_gift_id = g.id
                     ORDER BY o.legal_entity_id, o.currency, o.id OFFSET 0) AS o
                 CROSS JOIN LATERAL (
                   SELECT e.field_account_id, e.amount_minor FROM private.field_account_entries AS e
                    WHERE e.tenant_id = o.tenant_id AND e.occurrence_id = o.id
                      AND e.posted_gift_line_id = t.line_id OFFSET 0) AS e
                UNION ALL
                SELECT side.account, side.minor
                  FROM pg_catalog.jsonb_to_recordset(p_pending -> g.id::TEXT)
                    AS c(line_id UUID, account_id UUID, minor BIGINT)
                 CROSS JOIN LATERAL (VALUES (c.account_id, c.minor), (NULL, -c.minor)) AS side(account, minor)
                 WHERE c.line_id = t.line_id
              ) AS placed
             GROUP BY placed.field_account_id
          ) AS k
      ) AS h
   ) IS NOT TRUE

  UNION

  -- The current total proves an earlier total only if every later leg
  -- stands where Giving put it. Resolve each leg in Giving's entry order,
  -- including the departure and arrival of a move on the same day.
  SELECT o.posted_gift_id
    FROM pg_catalog.unnest(p_gift_ids) AS gift(id)
   CROSS JOIN LATERAL (
     SELECT x.*, pg_catalog.count(*) OVER () AS items FROM private.field_account_occurrences AS x
      WHERE x.tenant_id = p_tenant_id AND x.posted_gift_id = gift.id
      ORDER BY x.legal_entity_id, x.currency, x.id OFFSET 0
   ) AS o
   CROSS JOIN LATERAL (
     SELECT a.field_account_id, a.posted_gift_line_id, a.amount_minor
       FROM private.field_account_entries AS a
      WHERE a.tenant_id = o.tenant_id AND a.occurrence_id = o.id AND a.side = 'account' OFFSET 0
   ) AS actual
   CROSS JOIN LATERAL (
     SELECT c.source_id FROM private.field_account_coverage AS c
      WHERE c.tenant_id = o.tenant_id AND c.occurrence_id = o.id
        AND c.posted_gift_line_id = actual.posted_gift_line_id AND c.source_kind IN ('line','entry') OFFSET 0
   ) AS fact
   CROSS JOIN LATERAL (
     SELECT l.fund_id, l.missionary_id, p.posted_at
       FROM public.posted_gift_lines AS l
       JOIN public.posted_gifts AS p ON p.tenant_id = l.tenant_id AND p.id = l.posted_gift_id
      WHERE l.tenant_id = o.tenant_id AND l.id = actual.posted_gift_line_id
        AND l.posted_gift_id = o.posted_gift_id AND NOT l.is_fee_cover OFFSET 0
   ) AS given
   CROSS JOIN LATERAL (
     SELECT EXISTS (SELECT 1 FROM public.posted_gift_successors AS s
                     WHERE s.tenant_id = o.tenant_id AND s.posted_gift_id = o.posted_gift_id) AS yes OFFSET 0
   ) AS moved
    -- Only a gift that Giving moved needs the place of this leg among its changes.
    LEFT JOIN LATERAL (
      SELECT x.entry_number, x.amount_delta_cents FROM public.posted_gift_entries AS x
       WHERE moved.yes AND x.tenant_id = o.tenant_id AND x.id = fact.source_id OFFSET 0
    ) AS e ON TRUE
    LEFT JOIN LATERAL (
      SELECT m.fund_id, m.created_at FROM public.posted_gift_successors AS m
        JOIN public.posted_gift_entries AS a ON a.tenant_id = m.tenant_id AND a.posted_gift_id = m.posted_gift_id
         AND a.entry_kind = 'correction_delta' AND a.source_key = m.id::TEXT || ':to'
       WHERE m.tenant_id = o.tenant_id AND m.posted_gift_id = o.posted_gift_id
         AND m.posted_gift_line_id = actual.posted_gift_line_id AND m.action = 'fund_correction'
         AND a.entry_number <= e.entry_number ORDER BY m.revision DESC LIMIT 1
    ) AS move ON TRUE
   CROSS JOIN LATERAL (
     SELECT COALESCE(move.fund_id, given.fund_id) AS fund_id,
            CASE WHEN move.fund_id IS NULL THEN given.posted_at ELSE move.created_at END AS linked_at
   ) AS due
    LEFT JOIN LATERAL (
      SELECT s.support_assignment_id FROM private.field_support_sources AS s
       WHERE s.tenant_id = o.tenant_id AND s.fund_id = due.fund_id AND s.effective_from <= due.linked_at
       ORDER BY s.version DESC LIMIT 1) AS f ON TRUE
    LEFT JOIN LATERAL (
      SELECT s.support_assignment_id FROM private.field_support_sources AS s
       WHERE s.tenant_id = o.tenant_id AND s.missionary_id = given.missionary_id
         AND s.effective_from <= due.linked_at
       ORDER BY s.version DESC LIMIT 1) AS m ON due.fund_id IS NULL
    -- Found by its key. A plain join read every account of the organization for each leg.
    LEFT JOIN LATERAL (
      SELECT a.id, a.currency FROM private.field_accounts AS a WHERE a.tenant_id = o.tenant_id
        AND a.legal_entity_id = o.legal_entity_id
        AND a.support_assignment_id = ANY (ARRAY[CASE WHEN due.fund_id IS NULL
          THEN m.support_assignment_id ELSE f.support_assignment_id END])
      ORDER BY a.support_assignment_id, a.currency OFFSET 0) AS a ON a.currency = o.currency
   -- The total above already proves the only item of a gift.
   WHERE p_before IS NOT NULL AND o.items > 1 AND o.occurred_on >= p_before
     AND p_pending -> gift.id::TEXT IS DISTINCT FROM 'null'::JSONB
     AND (o.kind <> 'gift_moved' OR (e.amount_delta_cents > 0) = (actual.amount_minor > 0))
     AND actual.field_account_id IS DISTINCT FROM a.id;
$$;

-- Why each of those gifts is missing. The opening holds an earlier gift as it stood then.
-- So of such a gift only what came later can be missing, and only if it moves support: a
-- move inside one account or a refund that no account holds is no gap. The rows of the
-- work list say why. They never say that all is there: a gift that the list does not know
-- either is gift_missing. What can't be worked out holds as well.
CREATE FUNCTION private.field_account_gift_gaps(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_started_at TIMESTAMPTZ, p_zone TEXT
)
RETURNS TABLE (posted_gift_id UUID, reason TEXT, first_day DATE, pending JSONB)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET plan_cache_mode = force_generic_plan SET enable_nestloop = on
AS $$
DECLARE
  v_gift RECORD;
  v_late UUID[];
  v_missing BIGINT;
  v_failed BOOLEAN;
BEGIN
  FOR v_gift IN
    SELECT * FROM private.field_account_uncounted_gifts(
      p_tenant_id, p_legal_entity_id, p_currency, p_started_at, p_zone)
  LOOP
    posted_gift_id := v_gift.gift_id;
    first_day := v_gift.given_on;
    v_missing := v_gift.whole::INTEGER;
    v_failed := FALSE;
    pending := '[]';
    IF v_gift.direct IS NOT NULL THEN
      pending := v_gift.direct;
      first_day := v_gift.changed_on;
      v_missing := pg_catalog.jsonb_array_length(pending);
    ELSIF (v_gift.part AND NOT v_gift.whole) OR (v_gift.whole AND EXISTS (
      SELECT 1 FROM private.field_account_occurrences AS o
       WHERE o.tenant_id = p_tenant_id AND o.posted_gift_id = v_gift.gift_id)) THEN
      BEGIN
        -- Every designated change of a gift posted since the start is late.
        IF v_gift.posted_at < p_started_at THEN
          v_late := ARRAY(SELECT private.field_account_late_sources(p_tenant_id, v_gift.gift_id));
        END IF;
        SELECT pg_catalog.count(*), pg_catalog.min(CASE
                 WHEN c.ordinal = 0 THEN v_gift.given_on
                 WHEN c.provider_kind IS NULL THEN (c.happened AT TIME ZONE p_zone)::DATE
                 ELSE COALESCE((
                   SELECT o.occurred_on FROM private.field_account_provider_dates AS d
                    CROSS JOIN LATERAL (
                      SELECT o.occurred_on FROM private.field_account_occurrences AS o
                       WHERE o.tenant_id = d.tenant_id AND o.id = d.occurrence_id OFFSET 0) AS o
                    WHERE d.tenant_id = p_tenant_id AND d.posted_gift_id = v_gift.gift_id
                      AND d.entry_kind = c.provider_kind AND d.provider_source = c.provider_source), (
                   SELECT (pg_catalog.min(private.gift_change_happened_at(e)) AT TIME ZONE p_zone)::DATE
                     FROM public.posted_gift_entries AS e
                    WHERE e.tenant_id = p_tenant_id AND e.posted_gift_id = v_gift.gift_id
                      AND e.entry_kind = c.provider_kind
                      AND private.gift_change_source(e.entry_kind, e.source_key) = c.provider_source)) END),
               COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'line_id', c.line_id, 'account_id', c.account_id, 'minor', c.minor)), '[]')
          INTO v_missing, first_day, pending
          FROM private.field_account_line_changes(p_tenant_id, v_gift.gift_id) AS c
         WHERE v_gift.posted_at >= p_started_at OR EXISTS (
           SELECT 1 FROM pg_catalog.jsonb_to_recordset(c.coverage) AS f(source_id UUID)
            WHERE f.source_id = ANY (v_late));
      EXCEPTION WHEN OTHERS THEN
        v_failed := TRUE;
        pending := 'null';
        first_day := NULL;
      END;
    END IF;

    reason := CASE
      WHEN v_failed THEN 'gift_error'
      WHEN v_missing = 0 THEN CASE v_gift.queued
        WHEN 'error' THEN 'gift_error' WHEN 'no_account_in_currency' THEN 'gift_without_account' END
      WHEN v_gift.posted_at < p_started_at
        OR v_gift.given_on < (p_started_at AT TIME ZONE p_zone)::DATE THEN 'gift_before_start'
      WHEN v_gift.queued = 'error' THEN 'gift_error'
      WHEN v_gift.queued IS NOT NULL THEN 'gift_waiting'
      ELSE 'gift_missing' END;
    IF reason IS NULL THEN CONTINUE; END IF;
    first_day := COALESCE(first_day, v_gift.given_on);
    RETURN NEXT;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION private.field_account_gift_gaps(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT) IS
  'The gifts that hold support of an account and are not counted in full since the start, why, and the first day that is missing: gift_before_start, gift_error, gift_waiting, gift_missing (no list knows it), and gift_without_account, which belongs to no account of the currency. Of a gift from before the start only what was recorded since then is missing, also when that posting began before the start and ended after it (AL-1144, AL-1145, AL-1148).';

-- What the provider's records show of the money of an item: available before p_until,
-- pending when it comes available later, not_seen when Core has read the records up to
-- p_until and they do not show it, not_read when Core has not read them that far,
-- no_source when the money came through no provider, and not_money for a correction or a
-- move. It informs and never holds. The entry that an item covers names its refund or
-- dispute. private.field_account_provider_dates names only the first item of one, and a
-- part of the gift that was linked later has an item of its own. day_differs says that
-- the provider names another day now than the one that the accounts took then.
CREATE FUNCTION private.field_account_settlement(
  p_tenant_id UUID, p_occurrence_ids UUID[], p_until TIMESTAMPTZ
)
RETURNS TABLE (
  occurrence_id UUID, state TEXT, settlement_account_id UUID, component_id TEXT, revision INTEGER,
  posted_gift_id UUID, provider_kind TEXT, provider_source TEXT, occurred_on DATE, day_differs BOOLEAN
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET plan_cache_mode = force_custom_plan SET enable_nestloop = on SET enable_seqscan = off
AS $$
  WITH asked AS MATERIALIZED (
    SELECT o.tenant_id, o.id, o.occurred_on, o.posted_gift_id AS gift,
           o.kind IN ('gift_correction', 'gift_moved') AS no_money, a.id AS account, a.complete_until,
           CASE WHEN o.kind = 'gift' THEN d.stripe_payment_intent_id END AS payment,
           p.entry_kind, p.source, p.change_source,
           CASE WHEN o.kind = 'gift' THEN 'charge' ELSE CASE p.entry_kind
             WHEN 'refund_reversal' THEN 'refund' WHEN 'refund_reinstatement' THEN 'refund_failure'
             WHEN 'dispute_reversal' THEN 'dispute' WHEN 'dispute_reinstatement' THEN 'dispute_reversal'
           END END AS class
      FROM (SELECT p_tenant_id AS tenant_id, k.id FROM pg_catalog.unnest(p_occurrence_ids) AS k(id) OFFSET 0) AS u
     CROSS JOIN LATERAL (
       SELECT o.tenant_id, o.id, o.kind, o.occurred_on, o.posted_gift_id
         FROM private.field_account_occurrences AS o
        WHERE o.tenant_id = u.tenant_id AND o.id = u.id OFFSET 0) AS o
     CROSS JOIN LATERAL (
       SELECT g.tenant_id, g.legal_entity_id, g.donation_id FROM public.posted_gifts AS g
        WHERE g.tenant_id = o.tenant_id AND g.id = o.posted_gift_id OFFSET 0) AS g
      LEFT JOIN LATERAL (
       SELECT d.stripe_payment_intent_id, d.provider_account_ref, d.livemode FROM public.donations AS d
        WHERE d.tenant_id = g.tenant_id AND d.id = g.donation_id OFFSET 0) AS d ON TRUE
      LEFT JOIN LATERAL (
       SELECT a.id, a.complete_until FROM private.settlement_accounts AS a
        WHERE a.tenant_id = g.tenant_id AND a.legal_entity_id = g.legal_entity_id
          AND a.provider_account_id = d.provider_account_ref AND a.livemode = d.livemode OFFSET 0) AS a ON TRUE
      LEFT JOIN LATERAL (
       SELECT e.entry_kind, pg_catalog.split_part(e.source_key, '/', 1) AS source,
              private.gift_change_source(e.entry_kind, e.source_key) AS change_source
         FROM (
           -- The kind of a source is checked outside: with it the planner could take the
           -- index by kind, and read the changes of all gifts again for every item.
           SELECT v.source_kind, v.source_id FROM private.field_account_coverage AS v
            WHERE v.tenant_id = o.tenant_id AND v.occurrence_id = o.id OFFSET 0
         ) AS c
        CROSS JOIN LATERAL (
          SELECT e.entry_kind, e.source_key FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = o.tenant_id AND e.id = c.source_id OFFSET 0) AS e
        WHERE o.kind IN ('gift_reversal', 'gift_reinstated') AND c.source_kind = 'entry'
          AND e.entry_kind IN (
            'refund_reversal', 'refund_reinstatement', 'dispute_reversal', 'dispute_reinstatement')
        LIMIT 1
      ) AS p ON TRUE
  )
  SELECT q.id,
         CASE WHEN q.no_money THEN 'not_money'
              WHEN f.component_id IS NOT NULL THEN
                CASE WHEN f.available_on < p_until THEN 'available' ELSE 'pending' END
              WHEN COALESCE(q.payment, q.source) IS NULL THEN 'no_source'
              WHEN q.complete_until >= p_until THEN 'not_seen'
              ELSE 'not_read' END,
         CASE WHEN f.component_id IS NOT NULL THEN q.account END, f.component_id, f.revision,
         q.gift, q.entry_kind, q.change_source, q.occurred_on,
         q.source IS NOT NULL AND EXISTS (
           SELECT 1 FROM private.field_account_provider_date_conflicts AS d
            WHERE d.tenant_id = q.tenant_id AND d.posted_gift_id = q.gift
              AND d.entry_kind = q.entry_kind AND d.provider_source = q.change_source OFFSET 0)
    FROM asked AS q
    -- Each item looks up its own record. The planner always takes the list of items for
    -- ten rows, so a join of all items with all records found compared each with each.
    LEFT JOIN LATERAL (
      SELECT n.component_id, n.revision, n.available_on
        FROM (
          SELECT c.component_id FROM private.settlement_components AS c
           WHERE c.settlement_account_id = q.account AND c.payment_intent_id = q.payment
          UNION
          SELECT c.component_id FROM private.settlement_components AS c
           WHERE c.settlement_account_id = q.account AND c.source_id = q.source
        ) AS named
       CROSS JOIN LATERAL (
         SELECT c.component_id, c.revision, c.available_on, c.source_id, c.provider_created_at,
                private.settlement_component_class(c.type, c.reporting_category) AS class
           FROM private.settlement_components AS c
          WHERE c.settlement_account_id = q.account AND c.component_id = named.component_id
          ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC LIMIT 1
       ) AS n
       WHERE NOT q.no_money AND n.class = q.class AND NOT (q.class = 'charge' AND EXISTS (
         SELECT 1 FROM private.settlement_components AS f
          WHERE f.settlement_account_id = q.account AND f.source_id = n.source_id
            AND f.reporting_category = 'charge_failure'))
       ORDER BY n.provider_created_at, n.component_id COLLATE "C" LIMIT 1
    ) AS f ON TRUE;
$$;

-- Gifts of a cycle for a fund or a missionary that nobody ever linked, as they stand now:
-- where a correction has moved them and what a refund has left. What the figures of the
-- cycle hold is not here, also when it moved away after the cycle. An explicit stop is a
-- decision, so its gifts are not here, and neither is a test payment. The day is the one
-- that the accounts would give the gift. private.unlinked_field_account_gifts (AL-1144)
-- answers another question: what is on the work list for want of a link since the start.
CREATE FUNCTION private.field_account_cycle_unlinked(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_from DATE, p_to DATE, p_zone TEXT
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET plan_cache_mode = force_custom_plan SET enable_nestloop = on SET enable_seqscan = off
AS $$
BEGIN
  RETURN (
    WITH linked AS MATERIALIZED (
      SELECT DISTINCT COALESCE(s.fund_id, s.missionary_id) AS target
        FROM private.field_support_sources AS s WHERE s.tenant_id = p_tenant_id
    ), given AS MATERIALIZED (
      -- Every gift of the cycle that was given or moved to such a target. The day of a gift
      -- for its receipt is at most two days from its day in the accounts: both are the day
      -- of the same instant, each in its own time zone.
      SELECT g.tenant_id, g.id, EXISTS (
               SELECT 1 FROM public.posted_gift_entries AS e
                WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id OFFSET 0) AS changed
        FROM public.posted_gifts AS g
        LEFT JOIN LATERAL (
          SELECT s.paid_at FROM public.staged_gifts AS s
           WHERE s.tenant_id = g.tenant_id AND s.id = g.staged_gift_id OFFSET 0) AS s ON TRUE
       WHERE g.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
         AND g.gift_date >= p_from - 2 AND g.gift_date < p_to + 2
         AND COALESCE((s.paid_at AT TIME ZONE p_zone)::DATE, g.gift_date) >= p_from
         AND COALESCE((s.paid_at AT TIME ZONE p_zone)::DATE, g.gift_date) < p_to
         AND ((SELECT private.environment_kind()) IN ('disposable', 'shared') IS TRUE OR NOT EXISTS (
           SELECT 1 FROM public.payment_account_bindings AS b
            WHERE b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id AND NOT b.livemode))
         AND (EXISTS (
           SELECT 1 FROM public.posted_gift_lines AS l
            WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND NOT l.is_fee_cover
              AND COALESCE(l.fund_id, l.missionary_id) NOT IN (SELECT k.target FROM linked AS k) OFFSET 0)
          OR EXISTS (
           SELECT 1 FROM public.posted_gift_successors AS m
            WHERE m.tenant_id = g.tenant_id AND m.posted_gift_id = g.id AND m.action = 'fund_correction'
              AND m.fund_id NOT IN (SELECT k.target FROM linked AS k) OFFSET 0))
    )
    SELECT pg_catalog.jsonb_build_object(
             'fund_gifts', pg_catalog.count(DISTINCT g.id) FILTER (WHERE x.fund_id IS NOT NULL),
             'fund_minor', COALESCE(pg_catalog.sum(x.minor) FILTER (WHERE x.fund_id IS NOT NULL), 0)::TEXT,
             'missionary_gifts', pg_catalog.count(DISTINCT g.id) FILTER (WHERE x.fund_id IS NULL),
             'missionary_minor', COALESCE(pg_catalog.sum(x.minor) FILTER (WHERE x.fund_id IS NULL), 0)::TEXT)
      FROM given AS g
     CROSS JOIN LATERAL (
       SELECT l.fund_id, l.missionary_id, l.amount AS minor
         FROM public.posted_gift_lines AS l
        WHERE NOT g.changed AND l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND NOT l.is_fee_cover
       UNION ALL
       SELECT c.fund_id, c.missionary_id, c.effective_amount_cents
         FROM private.posted_gift_current_lines AS c
        WHERE g.changed AND c.tenant_id = g.tenant_id AND c.posted_gift_id = g.id
          AND c.effective_amount_cents > 0
          AND COALESCE((
            SELECT pg_catalog.sum(e.amount_minor)
              FROM (
                SELECT o.tenant_id, o.id, o.occurred_on FROM private.field_account_occurrences AS o
                 WHERE o.tenant_id = g.tenant_id AND o.posted_gift_id = g.id OFFSET 0) AS o
             CROSS JOIN LATERAL (
               SELECT e.amount_minor FROM private.field_account_entries AS e
                WHERE e.tenant_id = o.tenant_id AND e.occurrence_id = o.id AND e.side = 'account'
                  AND e.posted_gift_line_id = c.posted_gift_line_id OFFSET 0) AS e
             WHERE o.occurred_on < p_to), 0) = 0
     ) AS x
     WHERE COALESCE(x.fund_id, x.missionary_id) NOT IN (SELECT k.target FROM linked AS k));
END;
$$;

-- One rule for what an occurrence must add up to, the one that let it in. It keeps its
-- plans: the callers plan each statement again, and that took five times as long.
CREATE FUNCTION private.field_account_occurrence_holds(p_tenant_id UUID, p_occurrence_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET plan_cache_mode = auto SET enable_nestloop = on
AS $$
BEGIN
  PERFORM private.check_field_account_occurrence(p_tenant_id, p_occurrence_id);
  RETURN TRUE;
EXCEPTION WHEN OTHERS THEN
  RETURN FALSE;
END;
$$;

-- What no close of the scope covers yet, however old it is. Without a place it has not
-- been seen by any. It looks at all there is after the opening and never at a time or at
-- a cursor of a close, so nothing can be left behind. It reads each set once, for the
-- same reason as the search for uncounted gifts above.
CREATE FUNCTION private.field_account_open_occurrences(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_opening_cursor BIGINT
)
RETURNS TABLE (occurrence_id UUID, place BIGINT, kind TEXT, occurred_on DATE, recorded_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET enable_nestloop = off
AS $$
  SELECT o.id, i.position, o.kind, o.occurred_on, o.recorded_at
    FROM private.field_account_occurrences AS o
    LEFT JOIN private.field_account_ingestion AS i
      ON i.tenant_id = p_tenant_id AND i.occurrence_id = o.id
   WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
     AND (i.position IS NULL OR i.position > p_opening_cursor)
     AND NOT EXISTS (
       SELECT 1 FROM private.field_account_close_items AS n
        WHERE n.tenant_id = p_tenant_id AND n.legal_entity_id = p_legal_entity_id
          AND n.currency = p_currency AND n.position = i.position);
$$;

-- Those of the items that do not add up. This is the same rule for all of them at once:
-- on each line the accounts took what Giving holds, the control side took the opposite,
-- and the line itself has its place in the accounts. Each item and each source looks up
-- its own rows by key, with statistics or not. Two kinds of items can't be proved like
-- this, and the rule above judges them one by one: a change of a whole gift from before
-- Giving split its changes by line, and a line that only a move brought into support.
-- What is wrong goes there as well, so that rule alone says so. MATERIALIZED keeps it
-- from judging all of them.
CREATE FUNCTION private.field_account_unbalanced(p_tenant_id UUID, p_occurrence_ids UUID[])
RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET enable_nestloop = on
AS $$
  WITH item AS MATERIALIZED (
    SELECT u.id, (
             SELECT pg_catalog.bool_and(k.proved) FROM (
               SELECT (pg_catalog.bool_and(f.minor IS NOT NULL)
                       AND pg_catalog.sum(GREATEST(f.minor, 0)) FILTER (WHERE f.side = 'account')
                         = pg_catalog.sum(GREATEST(f.minor, 0)) FILTER (WHERE f.side = 'source')
                       AND pg_catalog.sum(LEAST(f.minor, 0)) FILTER (WHERE f.side = 'account')
                         = pg_catalog.sum(LEAST(f.minor, 0)) FILTER (WHERE f.side = 'source')
                       AND pg_catalog.sum(GREATEST(f.minor, 0)) FILTER (WHERE f.side = 'control')
                         = -pg_catalog.sum(LEAST(f.minor, 0)) FILTER (WHERE f.side = 'source')
                       AND pg_catalog.sum(LEAST(f.minor, 0)) FILTER (WHERE f.side = 'control')
                         = -pg_catalog.sum(GREATEST(f.minor, 0)) FILTER (WHERE f.side = 'source')
                       AND (SELECT l.source_id FROM private.field_account_coverage AS l
                             WHERE l.tenant_id = u.tenant_id AND l.source_kind = 'line'
                               AND l.source_id = f.line AND l.posted_gift_line_id = f.line) IS NOT NULL
                      ) IS TRUE AS proved
                 FROM (
                   SELECT e.posted_gift_line_id AS line, e.side, e.amount_minor AS minor
                     FROM private.field_account_entries AS e
                    WHERE e.tenant_id = u.tenant_id AND e.occurrence_id = u.id
                    UNION ALL
                   SELECT c.posted_gift_line_id, 'source', CASE c.source_kind
                            WHEN 'line' THEN (
                              SELECT l.amount FROM public.posted_gift_lines AS l
                               WHERE l.tenant_id = c.tenant_id AND l.posted_gift_id = c.posted_gift_id
                                 AND l.id = c.source_id)
                            WHEN 'entry' THEN (
                              SELECT p.amount_delta_cents FROM public.posted_gift_entries AS p
                               WHERE p.tenant_id = c.tenant_id AND p.posted_gift_id = c.posted_gift_id
                                 AND p.id = c.source_id AND p.posted_gift_line_id = c.posted_gift_line_id)
                            WHEN 'successor' THEN 0 END
                     FROM private.field_account_coverage AS c
                    WHERE c.tenant_id = u.tenant_id AND c.occurrence_id = u.id
                 ) AS f GROUP BY f.line
             ) AS k) AS proved
      FROM (SELECT p_tenant_id AS tenant_id, k.id FROM pg_catalog.unnest(p_occurrence_ids) AS k(id) OFFSET 0) AS u
  )
  SELECT i.id FROM item AS i
   WHERE i.proved IS NOT TRUE AND NOT private.field_account_occurrence_holds(p_tenant_id, i.id);
$$;

-- Works closes of the scope out again from the places, the days and the entries. It does
-- not read what a close wrote except to compare it. The first close whose cursor reaches
-- the place of an occurrence and whose end is after its day covers it. So the number is
-- the later one of the two, and both sides are searched for a difference: an omission
-- does not hide behind a duplicate, and an item in the wrong close is a fault of both.
-- place 0 is the opening.
--
-- Without the last two arguments it is the complete proof of every close. With them it
-- works only those closes out again, all of each. So a close does not prove every gift
-- since the start once more, and a check that runs on a schedule (#1150) can go through a
-- long history in parts. The chain of boundaries and manifests is always checked from the
-- first close on: it is one row for each.
--
-- It runs right after a close has written its rows, before the tables have statistics. The
-- planner then expects one row of each and compared every item with every place, so nested
-- loops are off. Each close, each place and each item looks up its own rows by one key,
-- and does not read a whole table for the few items of one close.
CREATE FUNCTION private.field_account_close_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  p_from BIGINT DEFAULT 1, p_through BIGINT DEFAULT NULL
)
RETURNS TABLE (number BIGINT, fault TEXT)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET plan_cache_mode = force_custom_plan SET enable_nestloop = off
AS $$
DECLARE
  v_last BIGINT;
  v_ends DATE[];
  v_cursors BIGINT[];
  v_start BIGINT;
  v_after BIGINT;
  v_since DATE;
BEGIN
  SELECT pg_catalog.array_agg(c.cycle_end ORDER BY c.number),
         pg_catalog.array_agg(c.captured_cursor ORDER BY c.number), pg_catalog.max(c.number)
    INTO v_ends, v_cursors, v_last
    FROM private.field_account_closes AS c
   WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.currency = p_currency
     AND (p_through IS NULL OR c.number <= p_through);
  -- Where the close before the first of them stopped. Nothing is before the first close.
  v_after := COALESCE(v_cursors[p_from - 1], 0);
  v_since := v_ends[p_from - 1];
  v_start := COALESCE((
    SELECT o.captured_cursor
      FROM private.field_account_opening(p_tenant_id, p_legal_entity_id, p_currency) AS o), 0);

  RETURN QUERY
  WITH closes AS MATERIALIZED (
    SELECT c.* FROM private.field_account_closes AS c
     WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.currency = p_currency
       AND c.number <= v_last
  ), origin AS MATERIALIZED (
    SELECT o.through_date, v_start AS cursor, s.cutover_zone AS zone,
           private.field_account_opening_sha256(p_tenant_id, p_legal_entity_id, p_currency) AS sha256
      FROM private.field_account_opening(p_tenant_id, p_legal_entity_id, p_currency) AS o
     CROSS JOIN private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency) AS s
  ), placed AS MATERIALIZED (
    SELECT q.tenant_id, q.position, q.id, q.day, q.in_order,
           pg_catalog.width_bucket(q.position - 1, v_start || v_cursors)::BIGINT AS seen_in,
           pg_catalog.width_bucket(q.day, v_ends) + 1 AS due_in
      FROM (
        -- What these closes saw. A place whose occurrence belongs to another scope is no
        -- place, so the order has a gap. A cursor stands at the end of a batch. If it does
        -- not, the rest of the batch is judged from there.
        SELECT i.tenant_id, i.position, i.occurrence_id AS id, o.occurred_on AS day,
               i.position = GREATEST(i.captured_after, v_after) + pg_catalog.row_number() OVER (
                 PARTITION BY i.captured_after ORDER BY o.recorded_at, i.occurrence_id, i.position) AS in_order
          FROM private.field_account_ingestion AS i
         CROSS JOIN LATERAL (
           SELECT o.legal_entity_id, o.currency, o.occurred_on, o.recorded_at
             FROM private.field_account_occurrences AS o
            WHERE o.tenant_id = i.tenant_id AND o.id = i.occurrence_id OFFSET 0) AS o
         WHERE i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id AND i.currency = p_currency
           AND i.position > v_after AND i.position <= v_cursors[v_last]
           AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
        UNION ALL
        -- What a close before them saw and left for its own day.
        SELECT o.tenant_id, i.position, o.id, o.occurred_on, NULL
          FROM private.field_account_occurrences AS o
         CROSS JOIN LATERAL (
           SELECT i.legal_entity_id, i.currency, i.position
             FROM private.field_account_ingestion AS i
            WHERE i.occurrence_id = o.id AND i.tenant_id = o.tenant_id OFFSET 0) AS i
         WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
           AND o.occurred_on >= v_since AND o.occurred_on < v_ends[v_last]
           AND i.legal_entity_id = p_legal_entity_id AND i.currency = p_currency AND i.position <= v_after
      ) AS q
  ), covered AS MATERIALIZED (
    SELECT p.tenant_id, p.position, p.id, p.day, c.number, p.day < c.cycle_start AS late
      FROM placed AS p
      JOIN closes AS c ON c.number = GREATEST(p.seen_in, p.due_in)
     WHERE p.seen_in > 0
  ), sums AS MATERIALIZED (
    SELECT v.number, t.account, pg_catalog.sum(t.plus) AS increase, pg_catalog.sum(t.minus) AS decrease,
           pg_catalog.count(*) AS items, pg_catalog.count(*) FILTER (WHERE v.late) AS late,
           COALESCE(pg_catalog.sum(t.plus + t.minus) FILTER (WHERE v.late), 0) AS late_minor,
           pg_catalog.min(v.day) AS first_day
      FROM covered AS v
     CROSS JOIN LATERAL (
       SELECT e.field_account_id AS account, pg_catalog.sum(GREATEST(e.amount_minor, 0)) AS plus,
              pg_catalog.sum(LEAST(e.amount_minor, 0)) AS minus
         FROM private.field_account_entries AS e
        WHERE e.tenant_id = v.tenant_id AND e.occurrence_id = v.id
        GROUP BY e.field_account_id) AS t
     GROUP BY v.number, t.account
  ), lines AS MATERIALIZED (
    SELECT l.* FROM private.field_account_close_lines AS l
     WHERE l.tenant_id = p_tenant_id AND l.legal_entity_id = p_legal_entity_id AND l.currency = p_currency
       AND l.number >= p_from AND (p_through IS NULL OR l.number <= p_through)
  ), stated AS MATERIALIZED (
    -- What a close begins with: the lines of the one before it, and for the first the opening.
    SELECT b.number + 1 AS number, b.field_account_id AS account, b.closing_minor AS minor
      FROM private.field_account_close_lines AS b
     WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id AND b.currency = p_currency
       AND b.number >= p_from - 1 AND b.number < v_last
    UNION ALL
    SELECT 1, q.field_account_id, q.amount_minor
      FROM private.field_account_opening_positions(p_tenant_id, p_legal_entity_id, p_currency) AS q
     WHERE p_from = 1 AND v_last >= 1
  ), items AS MATERIALIZED (
    SELECT n.* FROM closes AS c
     CROSS JOIN LATERAL (
       SELECT n.* FROM private.field_account_close_items AS n
        WHERE n.number = c.number AND n.tenant_id = c.tenant_id
          AND n.legal_entity_id = c.legal_entity_id AND n.currency = c.currency OFFSET 0) AS n
     WHERE c.number >= p_from
  ), written AS MATERIALIZED (
    SELECT l.number, pg_catalog.sum(l.opening_minor) AS opening, pg_catalog.sum(l.increase_minor) AS increase,
           pg_catalog.sum(l.decrease_minor) AS decrease, pg_catalog.sum(l.closing_minor) AS closing,
           private.field_account_digest(pg_catalog.string_agg(pg_catalog.concat_ws(':',
             l.field_account_id, l.opening_minor, l.increase_minor, l.decrease_minor, l.closing_minor,
             l.item_count, l.late_count, l.late_minor), ',' ORDER BY l.field_account_id)) AS sha256
      FROM lines AS l GROUP BY l.number
  ), listed AS MATERIALIZED (
    SELECT n.number, private.field_account_digest(pg_catalog.string_agg(pg_catalog.concat_ws(':',
             p.id, n.timing, n.settlement, n.settlement_account_id, n.component_id, n.component_revision),
             ',' ORDER BY p.id)) AS sha256
      FROM items AS n LEFT JOIN placed AS p ON p.position = n.position GROUP BY n.number
  ), months AS (
    SELECT c.number, m.ends_on, (m.ends_on::TIMESTAMP - INTERVAL '1 month')::DATE AS starts_on
      FROM closes AS c
     CROSS JOIN LATERAL (
       SELECT pg_catalog.date_trunc('month', c.cycle_end::TIMESTAMP)::DATE AS ends_on) AS m
     WHERE m.ends_on > c.cycle_start AND c.number >= p_from
  )
  SELECT c.number, 'boundary'
    FROM closes AS c
    LEFT JOIN origin AS o ON TRUE
    LEFT JOIN closes AS b ON b.number = c.number - 1
   WHERE (c.cycle_start = CASE WHEN c.number = 1 THEN o.through_date ELSE b.cycle_end END
          AND c.previous_cursor = CASE WHEN c.number = 1 THEN o.cursor ELSE b.captured_cursor END
          AND c.cadence = private.field_account_cycle_cadence(
            p_tenant_id, c.cycle_start::TIMESTAMP AT TIME ZONE o.zone)
          AND c.cycle_end = private.field_account_cycle_end(c.cycle_start, c.cadence)
          AND c.opening_sha256 = o.sha256
          AND c.previous_sha256 IS NOT DISTINCT FROM b.content_sha256) IS NOT TRUE
   UNION ALL
  SELECT c.number, 'order'
    FROM closes AS c
    LEFT JOIN (
      SELECT p.seen_in, pg_catalog.count(*) AS places, pg_catalog.min(p.position) AS first,
             pg_catalog.max(p.position) AS last, pg_catalog.bool_and(p.in_order) AS in_order
        FROM placed AS p GROUP BY p.seen_in
    ) AS s ON s.seen_in = c.number
   WHERE c.number >= p_from
     AND (COALESCE(s.places, 0) = c.captured_cursor - c.previous_cursor
          AND COALESCE(s.first = c.previous_cursor + 1 AND s.last = c.captured_cursor AND s.in_order, TRUE)
          AND (c.number > 1 OR c.previous_cursor = (
            SELECT pg_catalog.count(*) FROM placed AS p WHERE p.seen_in = 0))) IS NOT TRUE
   UNION ALL
  SELECT x.number, 'items'
    FROM covered AS v
    FULL JOIN items AS n ON n.position = v.position
   CROSS JOIN LATERAL pg_catalog.unnest(ARRAY[v.number, n.number]) AS x(number)
   WHERE (n.number = v.number AND n.timing = CASE WHEN v.late THEN 'late' ELSE 'in_cycle' END) IS NOT TRUE
     AND x.number IS NOT NULL
   GROUP BY 1
   UNION ALL
  SELECT COALESCE(s.number, l.number), 'lines'
    FROM (SELECT * FROM sums AS s WHERE s.account IS NOT NULL) AS s
    FULL JOIN lines AS l ON l.number = s.number AND l.field_account_id = s.account
   WHERE (l.increase_minor = COALESCE(s.increase, 0) AND l.decrease_minor = COALESCE(s.decrease, 0)
          AND l.closing_minor = l.opening_minor + l.increase_minor + l.decrease_minor
          AND l.item_count = COALESCE(s.items, 0) AND l.late_count = COALESCE(s.late, 0)
          AND l.late_minor = COALESCE(s.late_minor, 0)) IS NOT TRUE
   GROUP BY 1
   UNION ALL
  SELECT COALESCE(l.number, b.number), 'continuity'
    FROM lines AS l
    FULL JOIN stated AS b ON b.number = l.number AND b.account = l.field_account_id
   WHERE (l.opening_minor = COALESCE(b.minor, 0)) IS NOT TRUE
   GROUP BY 1
   UNION ALL
  SELECT c.number, 'totals'
    FROM closes AS c
    LEFT JOIN written AS w ON w.number = c.number
    LEFT JOIN sums AS s ON s.number = c.number AND s.account IS NULL
   WHERE c.number >= p_from
     AND (c.account_opening = COALESCE(w.opening, 0) AND c.account_increase = COALESCE(w.increase, 0)
          AND c.account_decrease = COALESCE(w.decrease, 0) AND c.account_closing = COALESCE(w.closing, 0)
          AND c.control_increase = COALESCE(s.increase, 0) AND c.control_decrease = COALESCE(s.decrease, 0)
          AND c.control_opening = -c.account_opening
          AND c.control_closing = c.control_opening + c.control_increase + c.control_decrease) IS NOT TRUE
   UNION ALL
  SELECT c.number, 'manifest'
    FROM closes AS c
    LEFT JOIN written AS w ON w.number = c.number
    LEFT JOIN listed AS i ON i.number = c.number
   WHERE CASE WHEN c.content IS JSON OBJECT THEN (
     SELECT c.content_sha256 = private.field_account_digest(c.content)
        AND m.content ->> 'schema' = 'support_cycle_integrity_manifest@1'
        AND c.reviewed_sha256 = private.field_account_digest((m.content -> 'review')::TEXT)
        AND m.content -> 'review' @> pg_catalog.jsonb_build_object(
          'tenant_id', c.tenant_id, 'legal_entity_id', c.legal_entity_id, 'currency', c.currency,
          'number', c.number, 'cadence', c.cadence, 'starts_on', c.cycle_start, 'ends_on', c.cycle_end,
          'previous_cursor', c.previous_cursor,
          'account_side', pg_catalog.jsonb_build_object(
            'opening', c.account_opening::TEXT, 'increase', c.account_increase::TEXT,
            'decrease', c.account_decrease::TEXT, 'closing', c.account_closing::TEXT),
          'control_side', pg_catalog.jsonb_build_object(
            'opening', c.control_opening::TEXT, 'increase', c.control_increase::TEXT,
            'decrease', c.control_decrease::TEXT, 'closing', c.control_closing::TEXT))
        AND (c.number < p_from OR m.content -> 'review' @> pg_catalog.jsonb_build_object(
          'lines_sha256', w.sha256, 'items_sha256', i.sha256))
        AND m.content @> pg_catalog.jsonb_build_object(
          'captured_cursor', c.captured_cursor, 'closed_by', c.closed_by,
          'closed_by_assignment_id', c.closed_by_assignment_id, 'command_id', c.command_id,
          'correlation_id', c.correlation_id)
       FROM (SELECT c.content::JSONB AS content) AS m) END IS NOT TRUE
   UNION ALL
  SELECT n.number, 'assessment'
    FROM (
      SELECT m.number, l.field_account_id AS account, m.starts_on, m.ends_on,
             GREATEST(m.starts_on, o.through_date) AS covers_from
        FROM months AS m
       CROSS JOIN origin AS o
        JOIN lines AS l ON l.number = m.number
        JOIN private.field_accounts AS a ON a.tenant_id = p_tenant_id AND a.id = l.field_account_id
        JOIN private.field_support_assignments AS g
          ON g.tenant_id = a.tenant_id AND g.id = a.support_assignment_id
        LEFT JOIN sums AS s ON s.number = l.number AND s.account = l.field_account_id
        LEFT JOIN stated AS b ON b.number = l.number AND b.account = l.field_account_id
       WHERE g.created_at < m.ends_on::TIMESTAMP AT TIME ZONE o.zone OR s.first_day < m.ends_on
          OR b.number IS NOT NULL
    ) AS x
    FULL JOIN (
      SELECT d.* FROM private.field_account_assessment_determinations AS d
       WHERE d.tenant_id = p_tenant_id AND d.legal_entity_id = p_legal_entity_id AND d.currency = p_currency
         AND d.number >= p_from AND (p_through IS NULL OR d.number <= p_through)
    ) AS d ON d.field_account_id = x.account AND d.period_start = x.starts_on
   CROSS JOIN LATERAL pg_catalog.unnest(ARRAY[x.number, d.number]) AS n(number)
   WHERE (d.number = x.number AND d.period_end = x.ends_on AND d.covers_from = x.covers_from) IS NOT TRUE
     AND n.number IS NOT NULL
   GROUP BY 1;
END;
$$;

COMMENT ON FUNCTION private.field_account_close_faults(UUID, UUID, TEXT, BIGINT, BIGINT) IS
  'The closes of a Legal Entity and currency that no longer match the places, the days, the entries, the opening or their own manifest, and in what: boundary, order, items, lines, continuity, totals, manifest or assessment. No row means that all of them hold. p_from and p_through name the closes that it works out again, and without them it does that for every one. The chain of boundaries and manifests is always checked from the first close. A close asks it about itself before it stands, and the next review asks again (AL-1148).';

-- One statement reads all of it, so the review is one moment. What a person sees is in the
-- review, and the digest of the review is what they agree to. The state, the holds and
-- what waits for a later cycle are beside it: a gift for a later cycle does not make a
-- review stale.
CREATE FUNCTION private.field_account_cycle_review(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  OUT state TEXT, OUT holds JSONB, OUT review JSONB, OUT review_sha256 TEXT,
  OUT lines JSONB, OUT items JSONB, OUT arrivals UUID[], OUT later_count BIGINT,
  OUT ends_at TIMESTAMPTZ, OUT checked_at TIMESTAMPTZ,
  OUT compared UUID[], OUT gaps_checked JSONB, OUT misplaced UUID[]
)
RETURNS RECORD LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET plan_cache_mode = force_custom_plan SET enable_seqscan = on
AS $$
DECLARE
  v_control CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
  v_start RECORD;
  v_open RECORD;
  v_prior private.field_account_closes;
  v_again BIGINT;
  v_faults TEXT[];
  v_from DATE;
  v_to DATE;
  v_cadence TEXT;
  v_cursor BIGINT;
  v_control_opening NUMERIC;
  v_ids UUID[];
  v_days DATE[];
  v_kinds TEXT[];
  v_due UUID[];
  v_late BIGINT;
  v_facts RECORD;
  v_policy RECORD;
  v_month DATE;
  v_accounts JSONB;
  v_positions JSONB;
  v_settlement JSONB;
  v_days_differ BIGINT;
  v_unlinked JSONB;
  v_advisories JSONB;
  v_items_sha256 TEXT;
  v_gaps JSONB;
  v_unbalanced UUID[];
  v_moved UUID[];
  v_labels TEXT[];
BEGIN
  checked_at := pg_catalog.statement_timestamp();
  holds := '[]';
  SELECT * INTO v_start
    FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency);
  IF v_start.started_at IS NULL OR v_start.cutover_zone IS NULL THEN
    state := 'not_started';
    RETURN;
  END IF;

  SELECT * INTO v_prior FROM private.field_account_closes AS c
   WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.currency = p_currency
   ORDER BY c.number DESC LIMIT 1;
  SELECT * INTO v_open FROM private.field_account_opening(p_tenant_id, p_legal_entity_id, p_currency);
  v_faults := private.field_account_opening_faults(
    p_tenant_id, p_legal_entity_id, p_currency, v_prior.number IS NULL);
  IF 'opening_missing' = ANY (v_faults) THEN
    state := 'blocked_by_integrity';
    holds := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'code', 'opening_missing', 'state', state, 'count', 1, 'gifts', '[]'::JSONB));
    RETURN;
  END IF;
  IF v_prior.number IS NOT NULL THEN
    -- The close that this cycle goes on from is worked out again, and so are those before
    -- it as long as all of them together saw no more than 50,000 occurrences. For most
    -- organizations that is every close. Older ones are held by the chain, which is
    -- checked in full, by the balances below and by a check of its own (#1150). Nothing of
    -- the open cycle is capped.
    SELECT pg_catalog.min(c.number) INTO v_again FROM private.field_account_closes AS c
     WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.currency = p_currency
       AND c.previous_cursor >= LEAST(v_prior.previous_cursor, v_prior.captured_cursor - 50000);
    IF v_prior.opening_sha256 <> private.field_account_opening_sha256(
         p_tenant_id, p_legal_entity_id, p_currency) THEN
      v_faults := v_faults || 'opening_changed'::TEXT;
    ELSIF EXISTS (
      SELECT 1 FROM private.field_account_close_faults(
        p_tenant_id, p_legal_entity_id, p_currency, v_again)) THEN
      v_faults := v_faults || 'earlier_close_differs'::TEXT;
    END IF;
  END IF;

  v_from := COALESCE(v_prior.cycle_end, v_open.through_date);
  v_cursor := COALESCE(v_prior.captured_cursor, v_open.captured_cursor);
  v_cadence := private.field_account_cycle_cadence(
    p_tenant_id, v_from::TIMESTAMP AT TIME ZONE v_start.cutover_zone);
  v_to := private.field_account_cycle_end(v_from, v_cadence);
  ends_at := v_to::TIMESTAMP AT TIME ZONE v_start.cutover_zone;
  v_control_opening := COALESCE(v_prior.control_closing, -(
    SELECT COALESCE(pg_catalog.sum(p.amount_minor), 0)
      FROM private.field_account_opening_positions(p_tenant_id, p_legal_entity_id, p_currency) AS p));

  SELECT pg_catalog.array_agg(o.occurrence_id ORDER BY o.recorded_at, o.occurrence_id)
           FILTER (WHERE o.place IS NULL),
         pg_catalog.array_agg(o.occurrence_id ORDER BY o.occurrence_id),
         pg_catalog.array_agg(o.occurred_on ORDER BY o.occurrence_id),
         pg_catalog.array_agg(o.kind ORDER BY o.occurrence_id),
         pg_catalog.array_agg(o.occurrence_id ORDER BY o.occurrence_id) FILTER (WHERE o.occurred_on < v_to),
         pg_catalog.count(*) FILTER (WHERE o.occurred_on < v_from),
         pg_catalog.count(*) FILTER (WHERE o.occurred_on >= v_to),
         v_faults
           || CASE WHEN pg_catalog.bool_or(o.place <= v_cursor AND o.occurred_on < v_from)
                AND NOT 'earlier_close_differs' = ANY (v_faults)
                THEN ARRAY['earlier_close_differs'] ELSE '{}' END
           || CASE WHEN pg_catalog.bool_or(
                  private.field_account_cycle_family(o.kind) IS NULL AND o.occurred_on < v_to)
                THEN ARRAY['occurrence_kind_unknown'] ELSE '{}' END
    INTO arrivals, v_ids, v_days, v_kinds, v_due, v_late, later_count, v_faults
    FROM private.field_account_open_occurrences(
      p_tenant_id, p_legal_entity_id, p_currency, v_open.captured_cursor) AS o;
  arrivals := COALESCE(arrivals, '{}');
  v_ids := COALESCE(v_ids, '{}');
  v_days := COALESCE(v_days, '{}');
  v_kinds := COALESCE(v_kinds, '{}');
  v_due := COALESCE(v_due, '{}');

  v_unbalanced := ARRAY(SELECT private.field_account_unbalanced(p_tenant_id, v_due));
  IF v_unbalanced <> '{}' THEN
    v_faults := v_faults || 'occurrence_unbalanced'::TEXT;
  END IF;

  -- The lines, both sides, and the proof that locked history and open items together are
  -- the live balance of every account and of the control side.
  WITH leg AS MATERIALIZED (
    SELECT u.id, u.day, u.kind, COALESCE(e.field_account_id, v_control) AS account,
           pg_catalog.sum(GREATEST(e.amount_minor, 0)) AS plus, pg_catalog.sum(LEAST(e.amount_minor, 0)) AS minus
      FROM (
        SELECT p_tenant_id AS tenant_id, q.id, q.day, q.kind
          FROM ROWS FROM (
            pg_catalog.unnest(v_ids), pg_catalog.unnest(v_days), pg_catalog.unnest(v_kinds)) AS q(id, day, kind)
        OFFSET 0) AS u
     CROSS JOIN LATERAL (
       SELECT e.field_account_id, e.amount_minor FROM private.field_account_entries AS e
        WHERE e.tenant_id = u.tenant_id AND e.occurrence_id = u.id OFFSET 0) AS e
     GROUP BY u.id, u.day, u.kind, COALESCE(e.field_account_id, v_control)
  ), moved AS MATERIALIZED (
    SELECT g.account, pg_catalog.sum(g.plus + g.minus) AS net,
           COALESCE(pg_catalog.sum(g.plus) FILTER (WHERE g.day < v_to), 0) AS increase,
           COALESCE(pg_catalog.sum(g.minus) FILTER (WHERE g.day < v_to), 0) AS decrease,
           pg_catalog.count(*) FILTER (WHERE g.day < v_to) AS items,
           pg_catalog.count(*) FILTER (WHERE g.day < v_from) AS late,
           COALESCE(pg_catalog.sum(g.plus + g.minus) FILTER (WHERE g.day < v_from), 0) AS late_minor,
           pg_catalog.min(g.day) AS first_day
      FROM leg AS g GROUP BY g.account
  ), prior AS MATERIALIZED (
    SELECT l.field_account_id AS account, l.closing_minor AS minor
      FROM private.field_account_close_lines AS l
     WHERE l.tenant_id = p_tenant_id AND l.legal_entity_id = p_legal_entity_id AND l.currency = p_currency
       AND l.number = v_prior.number
     UNION ALL
    SELECT p.field_account_id, p.amount_minor
      FROM private.field_account_opening_positions(p_tenant_id, p_legal_entity_id, p_currency) AS p
     WHERE v_prior.number IS NULL
     UNION ALL
    SELECT v_control, v_control_opening
  ), live AS MATERIALIZED (
    SELECT COALESCE(e.field_account_id, v_control) AS account, pg_catalog.sum(e.amount_minor) AS minor
      FROM private.field_account_entries AS e
     WHERE e.tenant_id = p_tenant_id AND e.legal_entity_id = p_legal_entity_id AND e.currency = p_currency
     GROUP BY COALESCE(e.field_account_id, v_control)
  ), line AS MATERIALIZED (
    -- What is known of each account is stacked and added up, not joined. The planner expects
    -- one row in each of these sets, so a join compared every account with all the others.
    SELECT q.account, pg_catalog.sum(q.opening) AS opening, pg_catalog.sum(q.increase) AS increase,
           pg_catalog.sum(q.decrease) AS decrease,
           pg_catalog.sum(q.opening + q.increase + q.decrease) AS closing,
           pg_catalog.sum(q.items)::BIGINT AS items, pg_catalog.sum(q.late)::BIGINT AS late,
           pg_catalog.sum(q.late_minor) AS late_minor, pg_catalog.max(q.created_at) AS created_at,
           pg_catalog.bool_or(q.stated) AS stated, pg_catalog.min(q.first_day) AS first_day
      FROM (
        SELECT a.id AS account, s.created_at, FALSE AS stated, 0::NUMERIC AS opening, 0::NUMERIC AS increase,
               0::NUMERIC AS decrease, 0::BIGINT AS items, 0::BIGINT AS late, 0::NUMERIC AS late_minor,
               NULL::DATE AS first_day
          FROM private.field_accounts AS a
         CROSS JOIN LATERAL (
           SELECT s.created_at FROM private.field_support_assignments AS s
            WHERE s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id OFFSET 0) AS s
         WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id AND a.currency = p_currency
        UNION ALL
        SELECT p.account, NULL, TRUE, p.minor, 0, 0, 0, 0, 0, NULL FROM prior AS p
        UNION ALL
        SELECT m.account, NULL, FALSE, 0, m.increase, m.decrease, m.items, m.late, m.late_minor, m.first_day
          FROM moved AS m
      ) AS q
     GROUP BY q.account
    -- Only an account of this scope has the instant of its assignment.
    HAVING pg_catalog.max(q.created_at) < ends_at
        OR (pg_catalog.max(q.created_at) IS NOT NULL
            AND (pg_catalog.bool_or(q.stated) OR pg_catalog.sum(q.items) > 0))
  )
  SELECT pg_catalog.count(*) AS accounts,
         COALESCE(pg_catalog.sum(n.opening), 0) AS opening, COALESCE(pg_catalog.sum(n.increase), 0) AS increase,
         COALESCE(pg_catalog.sum(n.decrease), 0) AS decrease, COALESCE(pg_catalog.sum(n.closing), 0) AS closing,
         COALESCE((SELECT m.increase FROM moved AS m WHERE m.account = v_control), 0) AS control_increase,
         COALESCE((SELECT m.decrease FROM moved AS m WHERE m.account = v_control), 0) AS control_decrease,
         private.field_account_digest(pg_catalog.string_agg(pg_catalog.concat_ws(':', n.account, n.opening,
           n.increase, n.decrease, n.closing, n.items, n.late, n.late_minor), ',' ORDER BY n.account)) AS sha256,
         COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'account', n.account, 'opening', n.opening::TEXT, 'increase', n.increase::TEXT,
           'decrease', n.decrease::TEXT, 'closing', n.closing::TEXT, 'items', n.items, 'late', n.late,
           'late_minor', n.late_minor::TEXT, 'created_at', n.created_at, 'stated', n.stated,
           'first_day', n.first_day) ORDER BY n.account), '[]'::JSONB) AS lines,
         COALESCE((
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'family', private.field_account_cycle_family(k.kind), 'kind', k.kind, 'items', k.items,
                    'increase', k.increase::TEXT, 'decrease', k.decrease::TEXT) ORDER BY k.kind COLLATE "C")
             FROM (
               SELECT g.kind, pg_catalog.count(DISTINCT g.id) AS items,
                      pg_catalog.sum(g.plus) AS increase, pg_catalog.sum(g.minus) AS decrease
                 FROM leg AS g WHERE g.day < v_to AND g.account <> v_control GROUP BY g.kind
             ) AS k), '[]'::JSONB) AS families,
         EXISTS (
           SELECT 1 FROM live AS b
             FULL JOIN (
               SELECT COALESCE(p.account, m.account) AS account,
                      COALESCE(p.minor, 0) + COALESCE(m.net, 0) AS minor
                 FROM prior AS p FULL JOIN moved AS m ON m.account = p.account
             ) AS k ON k.account = b.account
            WHERE COALESCE(b.minor, 0) <> COALESCE(k.minor, 0)) AS differs
    INTO v_facts FROM line AS n;

  -- Only when nothing above explains it, so that a hold names its cause.
  IF pg_catalog.cardinality(v_faults) = 0 AND (
       v_facts.differs OR v_facts.opening + v_control_opening <> 0
       OR v_facts.increase + v_facts.control_decrease <> 0
       OR v_facts.decrease + v_facts.control_increase <> 0) THEN
    v_faults := v_faults || 'balance_differs'::TEXT;
  END IF;
  lines := v_facts.lines;

  WITH shown AS MATERIALIZED (
    SELECT t.*, CASE WHEN t.occurred_on < v_from THEN 'late' ELSE 'in_cycle' END AS timing
      FROM private.field_account_settlement(p_tenant_id, v_due, ends_at) AS t
  )
  SELECT COALESCE((
           SELECT pg_catalog.jsonb_object_agg(k.state, k.items) FROM (
             SELECT t.state, pg_catalog.count(*) AS items FROM shown AS t GROUP BY t.state) AS k), '{}'::JSONB),
         COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', t.occurrence_id, 'timing', t.timing, 'settlement', t.state,
           'settlement_account_id', t.settlement_account_id, 'component_id', t.component_id,
           'component_revision', t.revision) ORDER BY t.occurrence_id), '[]'::JSONB),
         private.field_account_digest(pg_catalog.string_agg(pg_catalog.concat_ws(':', t.occurrence_id,
           t.timing, t.state, t.settlement_account_id, t.component_id, t.revision),
           ',' ORDER BY t.occurrence_id)),
         -- Each refund or dispute once, however many of its items are in the cycle.
         pg_catalog.count(DISTINCT (t.posted_gift_id, t.provider_kind, t.provider_source))
           FILTER (WHERE t.day_differs),
         ARRAY(SELECT DISTINCT s.posted_gift_id FROM shown AS s WHERE s.posted_gift_id IS NOT NULL
                EXCEPT SELECT s.posted_gift_id FROM shown AS s
                        WHERE s.occurrence_id IN (SELECT pg_catalog.unnest(v_unbalanced)))
    INTO v_settlement, items, v_items_sha256, v_days_differ, compared
    FROM shown AS t;

  -- Money that the organization still owes back to a claimant changes no Field Account. The
  -- planner writes this function out into the statement, so it takes the Tenant as a column
  -- as well.
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'kind', 'reimbursement_obligation', 'id', r.obligation_id, 'field_account_id', a.id,
           'currency', r.currency, 'amount_minor', CASE WHEN r.stage = 'overpaid'
             THEN -r.overpaid_minor ELSE r.owed_minor - r.covered_minor END::TEXT,
           'state', r.stage, 'relationship', 'disclosed_only') ORDER BY r.obligation_id), '[]'::JSONB)
    INTO v_positions
    FROM (SELECT p_tenant_id AS tenant_id OFFSET 0) AS u
   CROSS JOIN LATERAL private.reimbursement_standing(u.tenant_id) AS r
    LEFT JOIN LATERAL (
      SELECT i.support_assignment_id FROM private.expense_claim_items AS i
       WHERE i.tenant_id = r.tenant_id AND i.claim_id = r.claim_id AND i.version = r.version OFFSET 0
    ) AS i ON TRUE
    LEFT JOIN LATERAL (
      SELECT a.id FROM private.field_accounts AS a
       WHERE a.tenant_id = r.tenant_id AND a.legal_entity_id = r.legal_entity_id
         AND a.currency = r.currency AND a.support_assignment_id = i.support_assignment_id OFFSET 0
    ) AS a ON TRUE
   WHERE r.legal_entity_id = p_legal_entity_id AND r.currency = p_currency
     AND r.recorded_at < ends_at AND r.stage <> 'recorded';

  v_unlinked := private.field_account_cycle_unlinked(
    p_tenant_id, p_legal_entity_id, p_currency, v_from, v_to, v_start.cutover_zone);

  -- Project only the missing legs onto the recorded placement for comparison.
  -- A future gap must neither hide an earlier mistake nor hold an earlier cycle.
  -- Every leg of a gift in this cycle is compared, whatever its day. A gift and its refund
  -- on the same wrong account leave the closing balances right, but not the lines of the
  -- statement. Both may be late, and then lie before the first day of the cycle.
  WITH gaps AS MATERIALIZED (
    SELECT * FROM private.field_account_gift_gaps(
      p_tenant_id, p_legal_entity_id, p_currency, v_start.started_at, v_start.cutover_zone)
  ), moved AS MATERIALIZED (
    SELECT m.id FROM private.field_account_misplaced_gifts(
      p_tenant_id, compared, (SELECT pg_catalog.jsonb_object_agg(posted_gift_id, pending)
        FROM gaps WHERE pending <> '[]'::JSONB), '-infinity') AS m(id)
  )
  SELECT COALESCE(pg_catalog.jsonb_object_agg(k.reason, pg_catalog.jsonb_build_object(
           'count', k.gifts, 'gifts', k.named)), '{}'::JSONB),
         ARRAY(SELECT id FROM moved ORDER BY id LIMIT 5),
         COALESCE((SELECT pg_catalog.jsonb_agg(g) FROM gaps AS g WHERE g.reason <> 'gift_without_account'), '[]'),
         ARRAY(SELECT id FROM moved)
    INTO v_gaps, v_moved, gaps_checked, misplaced
    FROM (
      SELECT n.reason, pg_catalog.count(*) AS gifts,
             pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'gift_id', g.id, 'contribution_id', g.donation_id, 'given_on', g.gift_date)
               ORDER BY n.turn) FILTER (WHERE n.turn <= 5) AS named
        FROM (
          SELECT p_tenant_id AS tenant_id, q.reason, q.posted_gift_id, pg_catalog.row_number() OVER (
                   PARTITION BY q.reason ORDER BY q.first_day, q.posted_gift_id) AS turn
            FROM (
              SELECT reason, posted_gift_id, first_day FROM gaps WHERE first_day < v_to
              UNION ALL SELECT 'gift_on_wrong_account', id, NULL FROM moved
            ) AS q
        ) AS n
        LEFT JOIN LATERAL (
          SELECT g.id, g.donation_id, g.gift_date FROM public.posted_gifts AS g
           WHERE n.turn <= 5 AND g.tenant_id = n.tenant_id AND g.id = n.posted_gift_id OFFSET 0) AS g ON TRUE
       GROUP BY n.reason
    ) AS k;

  IF v_moved <> '{}' THEN
    v_labels := ARRAY(
      SELECT s.label
        FROM (
          SELECT e.field_account_id AS account FROM private.field_account_entries AS e
           WHERE e.tenant_id = p_tenant_id AND e.posted_gift_id = ANY (v_moved)
           GROUP BY e.field_account_id, e.posted_gift_line_id HAVING pg_catalog.sum(e.amount_minor) <> 0
           UNION
          SELECT t.account_id FROM pg_catalog.unnest(v_moved) AS g(id)
           CROSS JOIN LATERAL private.field_account_gift_targets(p_tenant_id, g.id) AS t
        ) AS k
        JOIN private.field_accounts AS a ON a.tenant_id = p_tenant_id AND a.id = k.account
        JOIN private.field_support_assignments AS s ON s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id
       WHERE a.legal_entity_id = p_legal_entity_id AND a.currency = p_currency ORDER BY s.label, a.id);
  END IF;

  -- The policy that stood when the month ended. Version 1 is there from the start.
  v_month := pg_catalog.date_trunc('month', v_to::TIMESTAMP)::DATE;
  IF v_month <= v_from THEN v_month := NULL; END IF;
  SELECT p.id, p.version, p.method INTO v_policy
    FROM private.field_account_assessment_policies AS p
   WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
     AND (p.version = 1 OR p.effective_from < COALESCE(v_month, v_to)::TIMESTAMP AT TIME ZONE v_start.cutover_zone)
   ORDER BY p.version DESC LIMIT 1;
  IF (v_policy.method = 'no_assessment') IS NOT TRUE THEN
    v_faults := v_faults || 'policy_missing'::TEXT;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('code', k.code, 'count', k.items)
           ORDER BY k.turn), '[]'::JSONB)
    INTO v_advisories
    FROM (VALUES
      (1, 'gift_without_account', (v_gaps #>> '{gift_without_account,count}')::BIGINT),
      (2, 'missionary_without_account', (v_unlinked ->> 'missionary_gifts')::BIGINT),
      (3, 'settlement_not_seen', (v_settlement ->> 'not_seen')::BIGINT),
      (4, 'provider_day_differs', v_days_differ)
    ) AS k(turn, code, items)
   WHERE k.items > 0;

  review := pg_catalog.jsonb_build_object(
    'schema', 'support_cycle_review@1', 'tenant_id', p_tenant_id, 'legal_entity_id', p_legal_entity_id,
    'currency', p_currency, 'number', COALESCE(v_prior.number, 0) + 1, 'cadence', v_cadence,
    'zone', v_start.cutover_zone, 'starts_on', v_from, 'ends_on', v_to,
    'opening', pg_catalog.jsonb_build_object(
      'basis', v_open.basis, 'through_date', v_open.through_date, 'captured_cursor', v_open.captured_cursor,
      'manifest_id', v_open.manifest_id, 'manifest_sha256', v_open.manifest_sha256,
      'sha256', private.field_account_opening_sha256(p_tenant_id, p_legal_entity_id, p_currency)),
    'previous_sha256', v_prior.content_sha256, 'previous_cursor', v_cursor, 'earlier_closes_from', v_again,
    'accounts', v_facts.accounts, 'items', pg_catalog.cardinality(v_due), 'late_items', v_late,
    'account_side', pg_catalog.jsonb_build_object(
      'opening', v_facts.opening::TEXT, 'increase', v_facts.increase::TEXT,
      'decrease', v_facts.decrease::TEXT, 'closing', v_facts.closing::TEXT),
    'control_side', pg_catalog.jsonb_build_object(
      'opening', v_control_opening::TEXT, 'increase', v_facts.control_increase::TEXT,
      'decrease', v_facts.control_decrease::TEXT,
      'closing', (v_control_opening + v_facts.control_increase + v_facts.control_decrease)::TEXT),
    'families', v_facts.families, 'lines_sha256', v_facts.sha256, 'items_sha256', v_items_sha256,
    'settlement', v_settlement, 'open_positions', v_positions, 'unlinked', v_unlinked,
    'assessment', CASE WHEN v_month IS NOT NULL AND v_policy.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'period_start', (v_month::TIMESTAMP - INTERVAL '1 month')::DATE, 'period_end', v_month,
      'covers_from', GREATEST((v_month::TIMESTAMP - INTERVAL '1 month')::DATE, v_open.through_date),
      'policy_id', v_policy.id, 'policy_version', v_policy.version, 'method', v_policy.method,
      'accounts', (
        SELECT pg_catalog.count(*)
          FROM pg_catalog.jsonb_to_recordset(lines) AS l(created_at TIMESTAMPTZ, stated BOOLEAN, first_day DATE)
         WHERE l.stated OR l.first_day < v_month
            OR l.created_at < v_month::TIMESTAMP AT TIME ZONE v_start.cutover_zone)) END,
    'advisories', v_advisories);
  review_sha256 := private.field_account_digest(review::TEXT);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'code', h.code, 'state', h.state, 'count', h.items, 'gifts', h.gifts)
           || CASE WHEN h.code = 'gift_on_wrong_account' THEN pg_catalog.jsonb_build_object('accounts', v_labels)
                   ELSE '{}'::JSONB END ORDER BY h.turn), '[]'::JSONB),
         CASE WHEN checked_at < ends_at THEN 'collecting'
              ELSE COALESCE((pg_catalog.array_agg(h.state ORDER BY h.turn))[1], 'ready_for_close') END
    INTO holds, state
    FROM (
      SELECT f.turn, f.code, 'blocked_by_integrity' AS state, 1::BIGINT AS items, '[]'::JSONB AS gifts
        FROM pg_catalog.unnest(v_faults) WITH ORDINALITY AS f(code, turn)
       UNION ALL
      SELECT 100 + k.turn, k.code, k.state, (v_gaps #>> ARRAY[k.code, 'count'])::BIGINT, v_gaps #> ARRAY[k.code, 'gifts']
        FROM (VALUES
          (1, 'gift_missing', 'blocked_by_integrity'), (2, 'gift_error', 'needs_finance_review'),
          (3, 'gift_before_start', 'needs_finance_review'), (4, 'gift_waiting', 'waiting_for_evidence'),
          (5, 'gift_on_wrong_account', 'blocked_by_integrity')
        ) AS k(turn, code, state)
       WHERE v_gaps ? k.code
    ) AS h;
END;
$$;

COMMENT ON FUNCTION private.field_account_cycle_review(UUID, UUID, TEXT) IS
  'The open cycle of a Legal Entity and currency at one moment. review is all that a person confirms, and review_sha256 its digest. state is not_started, collecting, ready_for_close, waiting_for_evidence, needs_finance_review or blocked_by_integrity, and holds say why. arrivals are the occurrences without a place, in the order in which a close gives it. It holds a close and never a gift (AL-1145, AL-1148).';

-- A close is written in one go, its own row last. After that nobody adds to it.
CREATE FUNCTION private.field_account_close_sealed()
RETURNS TRIGGER LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM inserted_rows AS r
      JOIN private.field_account_closes AS c
        ON c.tenant_id = r.tenant_id AND c.legal_entity_id = r.legal_entity_id
       AND c.currency = r.currency AND c.number = r.number
  ) THEN
    RAISE EXCEPTION 'field_account_close_sealed' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

-- The proof that a close stands on: it is worked out again without the review, all of it,
-- with the chain of every close before it, and there is a line for each account that was
-- there before the cycle ended.
CREATE FUNCTION private.field_account_close_proved()
RETURNS TRIGGER LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = '' SET jit = off SET enable_nestloop = off SET enable_seqscan = on
AS $$
DECLARE
  v_faults TEXT;
BEGIN
  SELECT pg_catalog.string_agg(f.number::TEXT || ':' || f.fault, ',' ORDER BY f.number, f.fault) INTO v_faults
    FROM (
      SELECT q.number, q.fault
        FROM private.field_account_close_faults(
          NEW.tenant_id, NEW.legal_entity_id, NEW.currency, NEW.number) AS q
       UNION ALL
      SELECT NEW.number, 'census'
       WHERE EXISTS (
         SELECT 1 FROM private.field_accounts AS a
           JOIN private.field_support_assignments AS s
             ON s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id
          CROSS JOIN private.field_accounts_started_at(NEW.tenant_id, NEW.legal_entity_id, NEW.currency) AS b
          WHERE a.tenant_id = NEW.tenant_id AND a.legal_entity_id = NEW.legal_entity_id
            AND a.currency = NEW.currency
            AND (s.created_at < NEW.cycle_end::TIMESTAMP AT TIME ZONE b.cutover_zone) IS NOT FALSE
            AND NOT EXISTS (
              SELECT 1 FROM private.field_account_close_lines AS l
               WHERE l.tenant_id = a.tenant_id AND l.legal_entity_id = a.legal_entity_id
                 AND l.currency = a.currency AND l.number = NEW.number AND l.field_account_id = a.id))
    ) AS f;
  IF v_faults IS NOT NULL THEN
    RAISE EXCEPTION 'field_account_close_unproved' USING ERRCODE = '23514', DETAIL = v_faults;
  END IF;
  RETURN NULL;
END;
$$;

DO $sealed$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'field_account_close_lines', 'field_account_close_items', 'field_account_assessment_determinations'
  ] LOOP
    EXECUTE pg_catalog.format(
      'CREATE TRIGGER %I AFTER INSERT ON private.%I REFERENCING NEW TABLE AS inserted_rows
         FOR EACH STATEMENT EXECUTE FUNCTION private.field_account_close_sealed()',
      v_table || '_sealed', v_table);
    EXECUTE pg_catalog.format(
      'ALTER TABLE private.%I ENABLE ALWAYS TRIGGER %I', v_table, v_table || '_sealed');
  END LOOP;
END;
$sealed$;

CREATE TRIGGER field_account_closes_proved
  AFTER INSERT ON private.field_account_closes
  FOR EACH ROW EXECUTE FUNCTION private.field_account_close_proved();
ALTER TABLE private.field_account_closes ENABLE ALWAYS TRIGGER field_account_closes_proved;

-- The one way to write a close. The caller has checked the person, their capability and
-- their Legal Entities, and holds those rows. Every answer but applied writes nothing.
-- The check of a foreign key keeps its plan for the whole session. One that was made when
-- the table of places was tiny read all of it for each place of a later close, so there
-- is no full scan here. The review and the proof choose for themselves.
CREATE FUNCTION private.record_field_account_close(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_number BIGINT, p_reviewed_sha256 TEXT,
  p_closed_by UUID, p_closed_by_assignment_id UUID, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET enable_seqscan = off
AS $$
DECLARE
  v_done private.field_account_closes;
  v_view RECORD;
  v_last BIGINT;
  v_content TEXT;
  v_now TIMESTAMPTZ;
  v_added BIGINT;
  v_problem TEXT;
  v_constraint TEXT;
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_account_tenant' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_accounts:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));

  SELECT * INTO v_done FROM private.field_account_closes AS c
   WHERE c.tenant_id = p_tenant_id AND c.command_id = p_command_id;
  IF FOUND THEN
    IF v_done.closed_by <> p_closed_by OR v_done.closed_by_assignment_id <> p_closed_by_assignment_id
       OR v_done.legal_entity_id <> p_legal_entity_id OR v_done.currency <> p_currency THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF v_done.number <> p_number OR v_done.reviewed_sha256 <> p_reviewed_sha256 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'number', v_done.number,
      'through', v_done.cycle_end - 1);
  END IF;

  SELECT * INTO v_done FROM private.field_account_closes AS c
   WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
     AND c.currency = p_currency AND c.number = p_number;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_closed', 'number', v_done.number,
      'through', v_done.cycle_end - 1);
  END IF;

  SELECT * INTO v_view FROM private.field_account_cycle_review(p_tenant_id, p_legal_entity_id, p_currency);
  IF v_view.review IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'state', v_view.state);
  ELSIF (v_view.review ->> 'number')::BIGINT <> p_number OR v_view.review_sha256 <> p_reviewed_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_view.state <> 'ready_for_close' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'state', v_view.state);
  END IF;

  BEGIN
    SET CONSTRAINTS private.field_account_close_lines_close_fk,
      private.field_account_close_items_close_fk DEFERRED;

    SELECT COALESCE(pg_catalog.max(i.position), 0) INTO v_last FROM private.field_account_ingestion AS i
     WHERE i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id AND i.currency = p_currency;
    INSERT INTO private.field_account_ingestion
      (tenant_id, legal_entity_id, currency, position, occurrence_id, captured_after)
    SELECT p_tenant_id, p_legal_entity_id, p_currency, v_last + u.place, u.id, v_last
      FROM pg_catalog.unnest(v_view.arrivals) WITH ORDINALITY AS u(id, place);

    INSERT INTO private.field_account_close_items
      (tenant_id, legal_entity_id, currency, position, number, timing, settlement,
       settlement_account_id, component_id, component_revision)
    SELECT p_tenant_id, p_legal_entity_id, p_currency, i.position, p_number, n.timing, n.settlement,
           n.settlement_account_id, n.component_id, n.component_revision
      FROM pg_catalog.jsonb_to_recordset(v_view.items) AS n(
             id UUID, timing TEXT, settlement TEXT, settlement_account_id UUID,
             component_id TEXT, component_revision INTEGER)
     CROSS JOIN LATERAL (
       SELECT p.tenant_id, p.position FROM private.field_account_ingestion AS p
        WHERE p.occurrence_id = n.id OFFSET 0) AS i
     WHERE i.tenant_id = p_tenant_id;
    GET DIAGNOSTICS v_added = ROW_COUNT;
    IF v_added <> (v_view.review ->> 'items')::BIGINT THEN
      RAISE EXCEPTION 'field_account_close_unproved' USING ERRCODE = '23514', DETAIL = 'items';
    END IF;

    INSERT INTO private.field_account_close_lines
      (tenant_id, legal_entity_id, currency, number, field_account_id, opening_minor, increase_minor,
       decrease_minor, closing_minor, item_count, late_count, late_minor)
    SELECT p_tenant_id, p_legal_entity_id, p_currency, p_number, l.account, l.opening, l.increase,
           l.decrease, l.closing, l.items, l.late, l.late_minor
      FROM pg_catalog.jsonb_to_recordset(v_view.lines) AS l(
             account UUID, opening NUMERIC, increase NUMERIC, decrease NUMERIC, closing NUMERIC,
             items BIGINT, late BIGINT, late_minor NUMERIC);

    -- Only a cycle that reaches the end of a month determines one.
    IF pg_catalog.jsonb_typeof(v_view.review -> 'assessment') = 'object' THEN
      INSERT INTO private.field_account_assessment_determinations
        (tenant_id, legal_entity_id, currency, field_account_id, period_start, period_end, covers_from,
         number, assessment_policy_id, method, assessed_minor)
      SELECT p_tenant_id, p_legal_entity_id, p_currency, l.account, m.period_start, m.period_end,
             m.covers_from, p_number, m.policy_id, m.method, 0
        FROM pg_catalog.jsonb_to_record(v_view.review -> 'assessment') AS m(
               period_start DATE, period_end DATE, covers_from DATE, policy_id UUID, method TEXT)
       CROSS JOIN pg_catalog.jsonb_to_recordset(v_view.lines) AS l(
               account UUID, created_at TIMESTAMPTZ, stated BOOLEAN, first_day DATE)
       WHERE l.stated OR l.first_day < m.period_end
          OR l.created_at < m.period_end::TIMESTAMP AT TIME ZONE (v_view.review ->> 'zone');
    END IF;

    v_now := pg_catalog.clock_timestamp();
    -- The audit row names the digest of this text. No function answers the salt, so nobody can
    -- try sums against that digest, also not for a cycle without an occurrence.
    v_content := pg_catalog.jsonb_build_object(
      'schema', 'support_cycle_integrity_manifest@1', 'salt', pg_catalog.gen_random_uuid(),
      'review', v_view.review,
      'captured_cursor', v_last + pg_catalog.cardinality(v_view.arrivals), 'later_items', v_view.later_count,
      'checks', pg_catalog.jsonb_build_object(
        'version', 1, 'result', 'pass', 'names', pg_catalog.jsonb_build_array(
          'opening', 'earlier_closes', 'boundary', 'order', 'items', 'lines', 'continuity', 'totals',
          'occurrence_balance', 'occurrence_coverage', 'live_balance', 'gift_coverage', 'assessment', 'census')),
      'holds', v_view.holds, 'closed_by', p_closed_by, 'closed_by_assignment_id', p_closed_by_assignment_id,
      'command_id', p_command_id, 'correlation_id', p_correlation_id,
      'checked_at', pg_catalog.to_char(v_view.checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'closed_at', pg_catalog.to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::TEXT;

    INSERT INTO private.field_account_closes
      (tenant_id, legal_entity_id, currency, number, cycle_start, cycle_end, cadence,
       previous_cursor, captured_cursor, account_opening, account_increase, account_decrease, account_closing,
       control_opening, control_increase, control_decrease, control_closing, opening_sha256, reviewed_sha256,
       previous_sha256, content, content_sha256, closed_at, closed_by, closed_by_assignment_id,
       command_id, correlation_id)
    SELECT p_tenant_id, p_legal_entity_id, p_currency, p_number, r.starts_on, r.ends_on, r.cadence,
           r.previous_cursor, v_last + pg_catalog.cardinality(v_view.arrivals),
           a.opening, a.increase, a.decrease, a.closing, c.opening, c.increase, c.decrease, c.closing,
           v_view.review #>> '{opening,sha256}', p_reviewed_sha256, r.previous_sha256, v_content,
           private.field_account_digest(v_content), v_now, p_closed_by, p_closed_by_assignment_id,
           p_command_id, p_correlation_id
      FROM pg_catalog.jsonb_to_record(v_view.review) AS r(
             starts_on DATE, ends_on DATE, cadence TEXT, previous_cursor BIGINT, previous_sha256 TEXT)
     CROSS JOIN pg_catalog.jsonb_to_record(v_view.review -> 'account_side') AS a(
             opening NUMERIC, increase NUMERIC, decrease NUMERIC, closing NUMERIC)
     CROSS JOIN pg_catalog.jsonb_to_record(v_view.review -> 'control_side') AS c(
             opening NUMERIC, increase NUMERIC, decrease NUMERIC, closing NUMERIC)
    RETURNING * INTO v_done;
  EXCEPTION WHEN integrity_constraint_violation THEN
    -- Nothing of it stays. The review found all well and the independent check did not,
    -- so the answer says in what, for the server's log.
    GET STACKED DIAGNOSTICS v_problem = PG_EXCEPTION_DETAIL, v_constraint = CONSTRAINT_NAME;
    -- The same command for another Legal Entity at the same moment. It says nothing about
    -- this close, and when it is repeated it gets its answer above.
    IF v_constraint = 'field_account_closes_command_key' THEN
      RAISE;
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'state', 'blocked_by_integrity',
      'unproved', COALESCE(NULLIF(v_constraint, ''), v_problem));
  END;

  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'number', v_done.number,
    'through', v_done.cycle_end - 1, 'captured_cursor', v_done.captured_cursor,
    'content_sha256', v_done.content_sha256);
END;
$$;

COMMENT ON FUNCTION private.record_field_account_close(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID, UUID, UUID) IS
  'Closes the open cycle when it still is what was reviewed and nothing holds it. The same command answers with the close it made, and another command for a closed number with that close. A changed review is stale. It writes the places, the items, the lines and the determinations and then the close itself, or nothing. It writes no occurrence and no entry, so no balance changes (AL-1148, AL-1149).';

-- What staff read. The guard has checked the person and names the Legal Entities that
-- they may see. No occurrence, gift amount or giver leaves here, only sums, a line for
-- each account and the day and IDs of gifts that hold a close.
CREATE FUNCTION private.field_account_review_summary(p_review JSONB)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT (p_review - ARRAY['schema', 'tenant_id', 'legal_entity_id', 'currency', 'ends_on', 'open_positions'])
    || pg_catalog.jsonb_build_object(
         'through', (p_review ->> 'ends_on')::DATE - 1,
         'assessment', CASE WHEN pg_catalog.jsonb_typeof(p_review -> 'assessment') = 'object' THEN
           (p_review -> 'assessment') || pg_catalog.jsonb_build_object(
             'through', (p_review #>> '{assessment,period_end}')::DATE - 1) END,
         'open_reimbursements', s.open, 'overpaid_reimbursements', s.overpaid)
    -- What one person was paid too much takes nothing off what another is still owed.
    FROM (
      SELECT pg_catalog.jsonb_build_object('count', pg_catalog.count(*) FILTER (WHERE o.amount_minor > 0),
               'amount_minor', COALESCE(pg_catalog.sum(o.amount_minor) FILTER (WHERE o.amount_minor > 0), 0)::TEXT
             ) AS open,
             pg_catalog.jsonb_build_object('count', pg_catalog.count(*) FILTER (WHERE o.amount_minor < 0),
               'amount_minor', COALESCE(-pg_catalog.sum(o.amount_minor) FILTER (WHERE o.amount_minor < 0), 0)::TEXT
             ) AS overpaid
        FROM pg_catalog.jsonb_to_recordset(p_review -> 'open_positions') AS o(amount_minor NUMERIC)
    ) AS s;
$$;

-- A member of staff who is also a protected worker shows by their public name.
CREATE FUNCTION private.field_account_close_summary(p_close private.field_account_closes)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'review', private.field_account_review_summary(m.content -> 'review'),
           'later_items', m.content -> 'later_items', 'checks', m.content #> '{checks,names}',
           'captured_cursor', p_close.captured_cursor, 'reviewed_sha256', p_close.reviewed_sha256,
           'content_sha256', p_close.content_sha256, 'closed_at', p_close.closed_at,
           'closed_by', CASE
             WHEN y.security_level NOT IN ('standard', 'sensitive')
               THEN COALESCE(NULLIF(pg_catalog.btrim(y.public_alias), ''), 'Name withheld')
             ELSE NULLIF(private.profile_display_name(p_close.closed_by), p_close.closed_by::TEXT) END)
    FROM (SELECT p_close.content::JSONB AS content) AS m
    LEFT JOIN LATERAL (
      SELECT party.security_level, party.public_alias
        FROM pg_catalog.unnest(private.person_logins(p_close.closed_by)) AS login(user_id)
        JOIN public.account_links AS link ON link.tenant_id = p_close.tenant_id AND link.user_id = login.user_id
        JOIN public.parties AS party ON party.tenant_id = link.tenant_id AND party.id = link.party_id
       ORDER BY (party.security_level IN ('standard', 'sensitive')) IS TRUE, party.public_alias
       LIMIT 1
    ) AS y ON TRUE;
$$;

CREATE FUNCTION private.staff_field_account_cycles(
  p_tenant_id UUID, p_allowed UUID[], p_legal_entity_id UUID, p_currency TEXT, p_before BIGINT
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_scopes JSONB;
  v_entity UUID := p_legal_entity_id;
  v_currency TEXT := p_currency;
  v_view RECORD;
  v_cycle JSONB;
  v_closed JSONB := '[]';
  v_more BOOLEAN := FALSE;
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_account_tenant' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'legal_entity_id', s.legal_entity_id, 'legal_entity_name', s.name, 'currency', s.currency)
           ORDER BY pg_catalog.lower(s.name), s.legal_entity_id, s.currency COLLATE "C"), '[]'::JSONB)
    INTO v_scopes
    FROM (
      SELECT DISTINCT a.legal_entity_id, a.currency,
             COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name) AS name
        FROM private.field_accounts AS a
        JOIN public.legal_entities AS le ON le.tenant_id = a.tenant_id AND le.id = a.legal_entity_id
       WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = ANY (p_allowed)
    ) AS s;

  IF v_entity IS NULL THEN
    v_entity := (v_scopes #>> '{0,legal_entity_id}')::UUID;
    v_currency := v_scopes #>> '{0,currency}';
  ELSIF NOT v_scopes @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'legal_entity_id', v_entity, 'currency', v_currency)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- The open cycle comes with the first page of the closed ones, not again with each other.
  IF v_entity IS NOT NULL AND p_before IS NULL THEN
    SELECT * INTO v_view FROM private.field_account_cycle_review(p_tenant_id, v_entity, v_currency);
    -- The digest of the lines covers account IDs and sums and nothing random. Whoever reads it
    -- after each gift could try the amount on every account and learn whose gift it was. So the
    -- open cycle shows neither that one nor the digest of the items, without which
    -- reviewed_sha256, which covers the same sums, cannot be tried either. A closed cycle shows
    -- both, because its statement has the sums.
    v_cycle := pg_catalog.jsonb_build_object(
      'state', v_view.state, 'holds', v_view.holds, 'ends_at', v_view.ends_at,
      'checked_at', v_view.checked_at, 'later_items', COALESCE(v_view.later_count, 0),
      'review', private.field_account_review_summary(v_view.review)
        || '{"lines_sha256": null, "items_sha256": null}'::JSONB,
      'reviewed_sha256', CASE WHEN v_view.state = 'ready_for_close' THEN v_view.review_sha256 END);
  END IF;

  IF v_entity IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(private.field_account_close_summary(k.close) ORDER BY k.turn)
             FILTER (WHERE k.turn <= 12), '[]'::JSONB), pg_catalog.count(*) > 12
      INTO v_closed, v_more
      FROM (
        SELECT c AS close, pg_catalog.row_number() OVER (ORDER BY c.number DESC) AS turn
          FROM private.field_account_closes AS c
         WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = v_entity AND c.currency = v_currency
           AND (p_before IS NULL OR c.number < p_before)
         ORDER BY c.number DESC LIMIT 13
      ) AS k;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'scopes', v_scopes, 'legal_entity_id', v_entity, 'currency', v_currency,
    'cadence', (
      SELECT pg_catalog.jsonb_build_object(
               'version', COALESCE(pg_catalog.max(c.version), 0),
               'cadence', COALESCE((pg_catalog.array_agg(c.cadence ORDER BY c.version DESC))[1], 'monthly'),
               'can_choose', NOT EXISTS (
                 SELECT 1 FROM private.field_accounts AS a
                  WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id <> ALL (p_allowed)))
        FROM private.field_account_cadences AS c WHERE c.tenant_id = p_tenant_id),
    'cycle', v_cycle, 'closed', v_closed, 'has_more', v_more);
END;
$$;

COMMENT ON FUNCTION private.staff_field_account_cycles(UUID, UUID[], UUID, TEXT, BIGINT) IS
  'For the guard: the Legal Entities and currencies with Field Accounts among p_allowed, the open cycle of one of them, its closed cycles by twelve and the cadence. An older page of closed cycles leaves the open one out. A scope that is not among them is not_found (AL-1149).';

CREATE FUNCTION private.staff_field_account_statements(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_number BIGINT, p_after UUID
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_close private.field_account_closes;
  v_after TEXT;
  v_lines JSONB;
  v_show_live BOOLEAN;
  v_more BOOLEAN;
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_account_tenant' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_close FROM private.field_account_closes AS c
   WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
     AND c.currency = p_currency AND c.number = p_number;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_after IS NOT NULL THEN
    SELECT pg_catalog.lower(s.label) INTO v_after
      FROM private.field_account_close_lines AS l
      JOIN private.field_accounts AS a ON a.tenant_id = l.tenant_id AND a.id = l.field_account_id
      JOIN private.field_support_assignments AS s
        ON s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id
     WHERE l.tenant_id = p_tenant_id AND l.legal_entity_id = p_legal_entity_id
       AND l.currency = p_currency AND l.number = p_number AND l.field_account_id = p_after;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT NOT EXISTS (
    SELECT 1 FROM private.field_account_gift_work AS w
      JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
     WHERE w.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
       AND w.reason NOT IN ('no_link', 'no_account_in_currency')
     OFFSET 50) INTO v_show_live;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'field_account_id', n.account, 'label', n.label, 'opening', n.opening_minor::TEXT,
           'increase', n.increase_minor::TEXT, 'decrease', n.decrease_minor::TEXT,
           'closing', n.closing_minor::TEXT, 'items', n.item_count, 'late_items', n.late_count,
           'late', n.late_minor::TEXT, 'live', b.amount_minor::TEXT, 'live_pending', b.pending_count)
           ORDER BY n.turn) FILTER (WHERE n.turn <= 50), '[]'::JSONB), pg_catalog.count(*) > 50
    INTO v_lines, v_more
    FROM (
      SELECT a.id AS account, s.label, l.opening_minor, l.increase_minor, l.decrease_minor, l.closing_minor,
             l.item_count, l.late_count, l.late_minor,
             pg_catalog.row_number() OVER (ORDER BY pg_catalog.lower(s.label), a.id) AS turn
        FROM private.field_account_close_lines AS l
       CROSS JOIN LATERAL (
         SELECT a.tenant_id, a.id, a.support_assignment_id FROM private.field_accounts AS a
          WHERE a.tenant_id = l.tenant_id AND a.id = l.field_account_id OFFSET 0) AS a
       CROSS JOIN LATERAL (
         SELECT s.label FROM private.field_support_assignments AS s
          WHERE s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id OFFSET 0) AS s
       WHERE l.tenant_id = p_tenant_id AND l.legal_entity_id = p_legal_entity_id
         AND l.currency = p_currency AND l.number = p_number
         AND (p_after IS NULL OR (pg_catalog.lower(s.label), a.id) > (v_after, p_after))
       ORDER BY pg_catalog.lower(s.label), a.id LIMIT 51
    ) AS n
    LEFT JOIN LATERAL (
      SELECT * FROM private.field_account_live_balance(p_tenant_id, n.account)
       WHERE v_show_live AND n.turn <= 50 OFFSET 0) AS b ON TRUE;

  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'lines', v_lines, 'has_more', v_more,
    'close', private.field_account_close_summary(v_close));
END;
$$;

COMMENT ON FUNCTION private.staff_field_account_statements(UUID, UUID, TEXT, BIGINT, UUID) IS
  'For the guard, which has checked the Legal Entity: one closed cycle and what the statement of each Field Account says, by fifty in the order of their names, with the balance that each account has now beside it (AL-1149).';

DO $functions$
DECLARE
  v_function REGPROCEDURE;
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    'private.field_account_opening(uuid, uuid, text)',
    'private.field_account_opening_positions(uuid, uuid, text)',
    'private.field_account_cycle_family(text)',
    'private.field_account_cycle_end(date, text)',
    'private.field_account_cycle_cadence(uuid, timestamptz)',
    'private.field_account_digest(text)',
    'private.capture_field_account_ingestion(uuid, uuid, text)',
    'private.field_account_opening_sha256(uuid, uuid, text)',
    'private.field_account_opening_history(uuid, uuid, text, timestamptz)',
    'private.field_account_opening_faults(uuid, uuid, text, boolean)',
    'private.field_account_misplaced_gifts(uuid, uuid[], jsonb, date)',
    'private.field_account_late_sources(uuid, uuid)',
    'private.field_account_uncounted_gifts(uuid, uuid, text, timestamptz, text)',
    'private.field_account_gift_gaps(uuid, uuid, text, timestamptz, text)',
    'private.field_account_settlement(uuid, uuid[], timestamptz)',
    'private.field_account_cycle_unlinked(uuid, uuid, text, date, date, text)',
    'private.field_account_occurrence_holds(uuid, uuid)',
    'private.field_account_open_occurrences(uuid, uuid, text, bigint)',
    'private.field_account_unbalanced(uuid, uuid[])',
    'private.field_account_close_faults(uuid, uuid, text, bigint, bigint)',
    'private.field_account_cycle_review(uuid, uuid, text)',
    'private.field_account_close_sealed()',
    'private.field_account_close_proved()',
    'private.field_account_review_summary(jsonb)',
    'private.field_account_close_summary(private.field_account_closes)',
    'private.record_field_account_close(uuid, uuid, text, bigint, text, uuid, uuid, uuid, uuid)',
    'private.staff_field_account_cycles(uuid, uuid[], uuid, text, bigint)',
    'private.staff_field_account_statements(uuid, uuid, text, bigint, uuid)'
  ]::REGPROCEDURE[] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_function);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_function);
  END LOOP;
END;
$functions$;

GRANT EXECUTE ON FUNCTION
  private.record_field_account_close(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID, UUID, UUID),
  private.staff_field_account_cycles(UUID, UUID[], UUID, TEXT, BIGINT),
  private.staff_field_account_statements(UUID, UUID, TEXT, BIGINT, UUID)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_account_cycles(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_before BIGINT
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.close_cycles');
  IF (p_legal_entity_id IS NULL) <> (p_currency IS NULL) THEN
    RAISE EXCEPTION 'invalid_support_cycle' USING ERRCODE = '22023';
  END IF;
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);
  IF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN private.staff_field_account_cycles(
    v_ctx.tenant_id, v_allowed, p_legal_entity_id, p_currency, p_before);
END;
$$;

CREATE FUNCTION tenant_guard.read_field_account_close(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_number BIGINT, p_after UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.close_cycles');
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN private.staff_field_account_statements(
    v_ctx.tenant_id, p_legal_entity_id, p_currency, p_number, p_after);
END;
$$;

CREATE FUNCTION tenant_guard.close_field_account_cycle(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_number BIGINT, p_reviewed_sha256 TEXT,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.close_cycles');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_number BETWEEN 1 AND 9007199254740991) IS NOT TRUE OR p_currency IS NULL
     OR (p_reviewed_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_support_cycle' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.close_cycles');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
   ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE
     OR NOT EXISTS (
       SELECT 1 FROM private.field_accounts AS a
        WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = p_legal_entity_id
          AND a.currency = p_currency) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_result := private.record_field_account_close(v_ctx.tenant_id, p_legal_entity_id, p_currency, p_number,
    p_reviewed_sha256, v_ctx.actor_id, v_ctx.assignment_id, p_command_id, p_correlation_id);

  IF v_result ->> 'outcome' = 'applied' THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_cycle_closed', 'legal_entity',
            p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
              'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id,
              'correlation_id', p_correlation_id, 'currency', p_currency) || (v_result - 'outcome'));
  END IF;
  RETURN v_result - ARRAY['captured_cursor', 'content_sha256'];
END;
$$;

-- The choice belongs to the whole organization. Somebody who does not see every Legal
-- Entity with a Field Account can't make it, and gets the answer of an unknown scope.
CREATE FUNCTION tenant_guard.choose_field_account_cadence(
  p_tenant_id UUID, p_cadence TEXT, p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior private.field_account_cadences;
  v_latest private.field_account_cadences;
  v_allowed UUID[];
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.close_cycles');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_expected_version BETWEEN 0 AND 9007199254740990) IS NOT TRUE
     OR (p_cadence IN ('monthly', 'biweekly')) IS NOT TRUE
     OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_support_cadence' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.close_cycles');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);
  IF NOT EXISTS (
       SELECT 1 FROM private.field_accounts AS a WHERE a.tenant_id = v_ctx.tenant_id)
     OR EXISTS (
       SELECT 1 FROM private.field_accounts AS a
        WHERE a.tenant_id = v_ctx.tenant_id AND (a.legal_entity_id = ANY (v_allowed)) IS NOT TRUE) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_cadence:' || v_ctx.tenant_id::TEXT, 0));

  SELECT * INTO v_latest FROM private.field_account_cadences AS c
   WHERE c.tenant_id = v_ctx.tenant_id ORDER BY c.version DESC LIMIT 1;
  SELECT * INTO v_prior FROM private.field_account_cadences AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.command_id = p_command_id;
  IF FOUND THEN
    IF v_prior.recorded_by <> v_ctx.actor_id OR v_prior.recorded_by_assignment_id <> v_ctx.assignment_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF v_prior.version <> p_expected_version + 1 OR v_prior.cadence <> p_cadence THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'version', v_prior.version);
  END IF;
  IF COALESCE(v_latest.version, 0) <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_now <= v_latest.recorded_at THEN
    RAISE EXCEPTION 'support_cadence_clock_unavailable' USING ERRCODE = '40001';
  END IF;
  INSERT INTO private.field_account_cadences
    (tenant_id, version, cadence, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
  VALUES (v_ctx.tenant_id, p_expected_version + 1, p_cadence, v_now, v_ctx.actor_id,
          v_ctx.assignment_id, p_command_id);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_cadence_chosen', 'tenant', v_ctx.tenant_id::TEXT,
          pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id,
            'correlation_id', p_correlation_id, 'version', p_expected_version + 1, 'cadence', p_cadence));
  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'version', p_expected_version + 1);
END;
$$;

DO $guard$
DECLARE
  v_function REGPROCEDURE;
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    'tenant_guard.read_field_account_cycles(uuid, uuid, text, bigint)',
    'tenant_guard.read_field_account_close(uuid, uuid, text, bigint, uuid)',
    'tenant_guard.close_field_account_cycle(uuid, uuid, text, bigint, text, uuid, uuid)',
    'tenant_guard.choose_field_account_cadence(uuid, text, bigint, uuid, uuid)'
  ]::REGPROCEDURE[] LOOP
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_function);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_function);
  END LOOP;
END;
$guard$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_account_cycles(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_before BIGINT
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.read_field_account_cycles(p_tenant_id, p_legal_entity_id, p_currency, p_before);
$$;

CREATE FUNCTION public.read_field_account_close(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_number BIGINT, p_after UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
SET statement_timeout = '2s'
AS $$
  SELECT tenant_guard.read_field_account_close(p_tenant_id, p_legal_entity_id, p_currency, p_number, p_after);
$$;

CREATE FUNCTION public.close_field_account_cycle(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_number BIGINT, p_reviewed_sha256 TEXT,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.close_field_account_cycle(
    p_tenant_id, p_legal_entity_id, p_currency, p_number, p_reviewed_sha256, p_command_id, p_correlation_id);
$$;

CREATE FUNCTION public.choose_field_account_cadence(
  p_tenant_id UUID, p_cadence TEXT, p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.choose_field_account_cadence(
    p_tenant_id, p_cadence, p_expected_version, p_command_id, p_correlation_id);
$$;

ALTER FUNCTION public.read_field_account_cycles(UUID, UUID, TEXT, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_cycles(UUID, UUID, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_cycles(UUID, UUID, TEXT, BIGINT) TO authenticated;
ALTER FUNCTION public.read_field_account_close(UUID, UUID, TEXT, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_close(UUID, UUID, TEXT, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_close(UUID, UUID, TEXT, BIGINT, UUID) TO authenticated;
ALTER FUNCTION public.close_field_account_cycle(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.close_field_account_cycle(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_field_account_cycle(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID)
  TO authenticated;
ALTER FUNCTION public.choose_field_account_cadence(UUID, TEXT, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.choose_field_account_cadence(UUID, TEXT, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.choose_field_account_cadence(UUID, TEXT, BIGINT, UUID, UUID) TO authenticated;

-- One line more for finance staff, put into the text that is installed. Every other line
-- stays as this database has it, whatever landed before.
DO $capability$
DECLARE
  v_after CONSTANT TEXT := $old$      ('staff_finance', 'field_accounts.manage_publication'),
$old$;
  v_added CONSTANT TEXT := $new$      ('staff_finance', 'field_accounts.close_cycles'),
$new$;
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.strpos(v_text, 'field_accounts.close_cycles') > 0
     OR pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_after, ''))
        <> pg_catalog.length(v_after) THEN
    RAISE EXCEPTION 'Unexpected text of authz.assignment_capabilities';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_after, v_after || v_added);
END;
$capability$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
