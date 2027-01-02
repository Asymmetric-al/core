-- AL-1150 (Phase 21: D11 and D27; ADR-0100, with the founder amendment of 30 November
-- 2026). Finds what is wrong in the books of the Field Accounts, keeps one case for each
-- cause, counts a gift that is missing, and closes a case only on fresh proof. It never
-- holds a gift, a refund or a correction, and it never writes an entry to make sums agree.
--
-- 1. private.field_account_integrity_cases: one case for each cause and subject. The
--    subject is a gift, an occurrence, a close, an account or the whole scope, which is
--    one Tenant, Legal Entity and currency. private.field_account_integrity_events holds
--    all that was ever said of a case. The number of its last event is its version. A
--    fault that returns is a new case that follows the old one.
-- 2. private.check_field_account_integrity(...) checks one scope. It opens, changes and
--    clears cases, and changes no other record. It takes its evidence from
--    private.field_account_gift_gaps(...), private.field_account_cycle_review(...),
--    private.field_account_close_faults(...) and the occurrences. A light check only looks
--    for news. A complete one decides: after a close, while a case waits for proof, and at
--    least once a day. private.field_account_integrity_checkpoints says how far the last
--    check got. Without it the next check is a complete one.
-- 3. private.repair_field_account_integrity_case(...) is the one repair, for the worker
--    and for staff. It lets private.process_field_account_gift(...) look at the gift again,
--    so there is still one way to count a gift. It adds nothing while the opening balance
--    is in doubt, because the gift may be in it already. Every other cause waits for Asym.
-- 4. private.field_account_containment(...) says what stops a new discretionary use of an
--    account, and private.field_account_integrity_objections(...) why the books of a scope
--    can't be relied on now. private.field_account_further_faults(...) answers nothing
--    until adverse corrections (#1151) replace it.
-- 5. The worker lists the scopes that are due, checks each one and repairs what the check
--    named. Finance staff read the cases with the new capability
--    field_accounts.view_integrity and repair with field_accounts.repair_integrity.
--
-- Not here: corrections that take an account below zero (#1151), the Finance page (#1152),
-- the opening and its corrections (#1221, #1222). Nothing here starts an entity, and
-- without a start there is nothing to check.
--
-- Locks. The foreign keys take SHARE ROW EXCLUSIVE on public.tenants, public.legal_entities,
-- public.posted_gifts, authz.memberships, private.field_accounts,
-- private.field_account_occurrences and private.field_account_closes while the new tables
-- are empty.
--
-- Lookups. The statistics know nothing of a new organization. Every index that begins with
-- the Tenant then looks equally good to the planner, and it can read all rows of that
-- organization again for each gift. So a lookup for one item takes the Tenant from the
-- item (in a join: LATERAL with OFFSET 0), or the function has a generic plan.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes nothing. This
-- file has committed when this read-only check is true:
--   SELECT to_regclass('private.field_account_integrity_cases') IS NOT NULL;
-- Down: rollback_20270357366931_al1150_field_account_integrity.sql, which refuses once a
-- case exists.
-- Grants: docs/security/function-execute-grants/al-1150-field-account-integrity.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_integrity_cases (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  cause TEXT NOT NULL
    CONSTRAINT field_account_integrity_cases_cause_check CHECK (cause IN (
      'gift_not_counted', 'occurrence_differs', 'close_differs', 'opening_differs', 'balance_differs',
      'occurrence_kind_unknown', 'policy_missing', 'entries_changed', 'figures_differ')),
  posted_gift_id UUID,
  occurrence_id UUID,
  close_number BIGINT,
  field_account_id UUID,
  subject TEXT NOT NULL GENERATED ALWAYS AS (COALESCE(
    posted_gift_id::TEXT, occurrence_id::TEXT, close_number::TEXT, field_account_id::TEXT, '')) STORED,
  recurrence INTEGER NOT NULL
    CONSTRAINT field_account_integrity_cases_recurrence_check CHECK (recurrence >= 1),
  previous_recurrence INTEGER GENERATED ALWAYS AS (NULLIF(recurrence - 1, 0)) STORED,
  CONSTRAINT field_account_integrity_cases_pkey PRIMARY KEY (id),
  CONSTRAINT field_account_integrity_cases_tenant_key UNIQUE (tenant_id, id),
  CONSTRAINT field_account_integrity_cases_subject_key
    UNIQUE (tenant_id, legal_entity_id, currency, cause, subject, recurrence),
  CONSTRAINT field_account_integrity_cases_follows_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, cause, subject, previous_recurrence)
    REFERENCES private.field_account_integrity_cases
      (tenant_id, legal_entity_id, currency, cause, subject, recurrence) ON DELETE RESTRICT,
  -- Any other cause is one account's.
  CONSTRAINT field_account_integrity_cases_subject_check CHECK (
    (posted_gift_id IS NOT NULL) = (cause = 'gift_not_counted')
    AND (occurrence_id IS NOT NULL) = (cause = 'occurrence_differs')
    AND (close_number IS NOT NULL) = (cause = 'close_differs')
    AND (field_account_id IS NOT NULL) = (cause NOT IN (
      'gift_not_counted', 'occurrence_differs', 'close_differs', 'opening_differs', 'balance_differs',
      'occurrence_kind_unknown', 'policy_missing', 'entries_changed', 'figures_differ'))),
  CONSTRAINT field_account_integrity_cases_legal_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_integrity_cases_gift_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gifts (tenant_id, id, legal_entity_id, currency) ON DELETE RESTRICT,
  CONSTRAINT field_account_integrity_cases_occurrence_fk
    FOREIGN KEY (tenant_id, occurrence_id)
    REFERENCES private.field_account_occurrences (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_integrity_cases_close_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, close_number)
    REFERENCES private.field_account_closes (tenant_id, legal_entity_id, currency, number)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_integrity_cases_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, field_account_id)
    REFERENCES private.field_accounts (tenant_id, legal_entity_id, currency, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.field_account_integrity_cases IS
  'One row per fault in the books of one Tenant, Legal Entity and currency: its cause and what it is about, append-only. What a case says today is its last event (AL-1150).';

CREATE TABLE private.field_account_integrity_events (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  case_id UUID NOT NULL,
  number BIGINT NOT NULL
    CONSTRAINT field_account_integrity_events_number_check
      CHECK (number BETWEEN 1 AND 9007199254740991),
  kind TEXT NOT NULL
    CONSTRAINT field_account_integrity_events_kind_check
      CHECK (kind IN ('opened', 'changed', 'repaired', 'cleared')),
  previous_number BIGINT GENERATED ALWAYS AS (NULLIF(number - 1, 0)) STORED,
  previous_kind TEXT
    CONSTRAINT field_account_integrity_events_open_check CHECK (previous_kind <> 'cleared'),
  codes TEXT[] NOT NULL
    CONSTRAINT field_account_integrity_events_codes_check
      CHECK (pg_catalog.cardinality(codes) > 0 AND pg_catalog.array_position(codes, NULL) IS NULL),
  first_day DATE
    CONSTRAINT field_account_integrity_events_first_day_check CHECK (pg_catalog.isfinite(first_day)),
  error_code TEXT
    CONSTRAINT field_account_integrity_events_error_code_check CHECK (error_code ~ '^[0-9A-Z]{5}$'),
  -- NULL is every account of the scope.
  accounts UUID[]
    CONSTRAINT field_account_integrity_events_accounts_check
      CHECK (pg_catalog.cardinality(accounts) > 0 AND pg_catalog.array_position(accounts, NULL) IS NULL),
  check_version INTEGER NOT NULL
    CONSTRAINT field_account_integrity_events_check_version_check CHECK (check_version >= 1),
  -- What the deciding statement could see.
  fence PG_SNAPSHOT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL
    CONSTRAINT field_account_integrity_events_recorded_at_check CHECK (pg_catalog.isfinite(recorded_at)),
  recorded_by UUID,
  recorded_by_assignment_id UUID,
  command_id UUID,
  correlation_id UUID,
  CONSTRAINT field_account_integrity_events_pkey PRIMARY KEY (case_id, number),
  CONSTRAINT field_account_integrity_events_kind_key UNIQUE (tenant_id, case_id, number, kind),
  CONSTRAINT field_account_integrity_events_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_account_integrity_events_first_check CHECK (
    (number = 1) = (kind = 'opened') AND (number = 1) = (previous_kind IS NULL)),
  CONSTRAINT field_account_integrity_events_person_check CHECK (
    pg_catalog.num_nonnulls(recorded_by, recorded_by_assignment_id, command_id, correlation_id)
      IN (0, CASE WHEN kind = 'repaired' THEN 4 ELSE 0 END)),
  CONSTRAINT field_account_integrity_events_case_fk
    FOREIGN KEY (tenant_id, case_id)
    REFERENCES private.field_account_integrity_cases (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_integrity_events_follows_fk
    FOREIGN KEY (tenant_id, case_id, previous_number, previous_kind)
    REFERENCES private.field_account_integrity_events (tenant_id, case_id, number, kind) ON DELETE RESTRICT,
  CONSTRAINT field_account_integrity_events_assignment_fk
    FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.field_account_integrity_events IS
  'What was found, repaired and proved of an integrity case, numbered without a gap, append-only. The number of the last event is the version of its case. Nothing follows a clearing (AL-1150).';

CREATE TABLE private.field_account_integrity_checkpoints (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  check_version INTEGER NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL,
  error_code TEXT
    CONSTRAINT field_account_integrity_checkpoints_error_code_check CHECK (error_code ~ '^[0-9A-Z]{5}$'),
  checked_at TIMESTAMPTZ,
  proved_at TIMESTAMPTZ,
  close_number BIGINT,
  through XID8,
  sums JSONB
    CONSTRAINT field_account_integrity_checkpoints_sums_check
      CHECK (pg_catalog.jsonb_typeof(sums) = 'object'),
  more JSONB NOT NULL DEFAULT '{}'
    CONSTRAINT field_account_integrity_checkpoints_more_check
      CHECK (pg_catalog.jsonb_typeof(more) = 'object'),
  CONSTRAINT field_account_integrity_checkpoints_pkey
    PRIMARY KEY (tenant_id, legal_entity_id, currency),
  CONSTRAINT field_account_integrity_checkpoints_mark_check CHECK ((through IS NULL) = (sums IS NULL)),
  CONSTRAINT field_account_integrity_checkpoints_legal_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.field_account_integrity_checkpoints IS
  'How far the last check of a Tenant, Legal Entity and currency got. It says nothing that the books don''t, so it can be thrown away: the next check is a complete one and makes it again (AL-1150).';

DO $tables$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'field_account_integrity_cases', 'field_account_integrity_events',
    'field_account_integrity_checkpoints'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private.%I OWNER TO postgres', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON TABLE private.%I FROM PUBLIC, anon, authenticated, service_role, tenant_guard',
      v_table);
  END LOOP;
  FOREACH v_table IN ARRAY ARRAY[
    'field_account_integrity_cases', 'field_account_integrity_events'
  ] LOOP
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

-- automatic: Asym adds this gift by itself. It does so once for each case, then a person decides.
CREATE VIEW private.field_account_integrity_state WITH (security_invoker = true) AS
  SELECT c.id, c.tenant_id, c.legal_entity_id, c.currency, c.cause, c.posted_gift_id, c.occurrence_id,
         c.close_number, c.field_account_id, c.subject, c.recurrence, (
           SELECT o.recorded_at FROM private.field_account_integrity_events AS o
            WHERE o.case_id = c.id AND o.number = 1) AS opened_at,
         e.number AS version, e.kind AS standing, e.codes, e.first_day, e.error_code, e.accounts,
         e.recorded_at AS changed_at,
         c.cause = 'gift_not_counted' AND e.kind IN ('opened', 'changed')
           AND e.codes IN (ARRAY['gift_missing'], ARRAY['gift_before_start']) AND NOT EXISTS (
             SELECT 1 FROM private.field_account_integrity_events AS r
              WHERE r.case_id = c.id AND r.kind = 'repaired' AND r.recorded_by IS NULL) AS automatic
    FROM private.field_account_integrity_cases AS c
   CROSS JOIN LATERAL (
     SELECT l.* FROM private.field_account_integrity_events AS l
      WHERE l.case_id = c.id ORDER BY l.number DESC LIMIT 1
   ) AS e;

CREATE FUNCTION private.field_account_further_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS TABLE (cause TEXT, field_account_id UUID, codes TEXT[])
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT NULL::TEXT, NULL::UUID, NULL::TEXT[] WHERE FALSE;
$$;

CREATE FUNCTION private.field_account_occurrence_fault(
  p_tenant_id UUID, p_occurrence_id UUID, OUT code TEXT, OUT error_code TEXT
)
RETURNS RECORD LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  PERFORM private.check_field_account_occurrence(p_tenant_id, p_occurrence_id);
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM IN ('field_account_occurrence_unbalanced', 'field_account_occurrence_uncovered',
                 'field_account_line_uncounted', 'field_account_coverage_amount') THEN
    code := pg_catalog.substr(SQLERRM, 15);
  ELSE
    code := 'occurrence_error';
    error_code := SQLSTATE;
  END IF;
END;
$$;

-- The accounts that a missing change of a gift belongs to. When that can't be told,
-- or nothing is missing, every account that the gift is for or was ever counted in.
CREATE FUNCTION private.field_account_gift_scope(p_tenant_id UUID, p_gift_id UUID, p_missing BOOLEAN)
RETURNS UUID[] LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET plan_cache_mode = force_generic_plan
AS $$
DECLARE
  v_accounts UUID[];
BEGIN
  IF p_missing THEN
    BEGIN
      v_accounts := ARRAY(
        SELECT DISTINCT c.account_id
          FROM private.field_account_line_changes(p_tenant_id, p_gift_id) AS c ORDER BY 1);
    EXCEPTION WHEN OTHERS THEN
      v_accounts := NULL;
    END;
    IF pg_catalog.cardinality(v_accounts) > 0 THEN RETURN v_accounts; END IF;
  END IF;
  RETURN NULLIF(ARRAY(
    SELECT k.account FROM (
      SELECT pg_catalog.unnest(ARRAY[t.original_account, t.account_id]) AS account
        FROM private.field_account_gift_targets(p_tenant_id, p_gift_id) AS t
       UNION
      SELECT e.field_account_id
        FROM private.field_account_occurrences AS o
        JOIN private.field_account_entries AS e ON e.tenant_id = o.tenant_id AND e.occurrence_id = o.id
       WHERE o.tenant_id = p_tenant_id AND o.posted_gift_id = p_gift_id
    ) AS k WHERE k.account IS NOT NULL ORDER BY 1), '{}');
END;
$$;

-- Everything here is read in one snapshot. A light check only looks for news: gifts that
-- are not counted, new occurrences that don't add up, and earlier sums that moved.
-- Whatever it finds, only a complete check decides.
CREATE FUNCTION private.field_account_integrity_findings(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  p_complete BOOLEAN, p_through XID8, p_sums JSONB,
  OUT changes JSONB, OUT suspect BOOLEAN, OUT more JSONB, OUT through XID8, OUT sums JSONB,
  OUT fence PG_SNAPSHOT
)
RETURNS RECORD LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_control CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
  v_start RECORD;
  v_gaps JSONB;
  v_changed UUID[];
  v_damaged UUID[];
  v_moved UUID[] := '{}';
  v_compared UUID[] := '{}';
  v_recheck BOOLEAN;
  v_checked JSONB;
  v_pending JSONB;
  v_unreadable BOOLEAN;
  v_reviewed BOOLEAN;
  v_holds TEXT[] := '{}';
  v_opening TEXT[] := '{}';
  v_shut TEXT[] := '{}';
  v_judged TEXT[] := ARRAY['gift_not_counted'];
BEGIN
  fence := pg_catalog.pg_current_snapshot();
  through := pg_catalog.pg_snapshot_xmin(fence);
  changes := '[]';
  more := '{}';

  -- Each entry counts with a weight of its own. Two gifts that changed places between
  -- accounts leave every balance right, but not these sums.
  SELECT COALESCE(pg_catalog.jsonb_object_agg(k.account, k.now::TEXT) FILTER (WHERE k.now IS NOT NULL),
           '{}'::JSONB),
         COALESCE(pg_catalog.array_agg(k.account ORDER BY k.account) FILTER (
           WHERE p_through IS NOT NULL AND COALESCE(k.earlier, 0) <> COALESCE(k.proved, 0)), '{}')
    INTO sums, v_changed
    FROM (
      SELECT COALESCE(n.account, s.key::UUID) AS account, n.now, n.earlier, s.value::NUMERIC AS proved
        FROM (
          SELECT COALESCE(e.field_account_id, v_control) AS account,
                 pg_catalog.sum(e.weighed) FILTER (WHERE o.written_in < through) AS now,
                 pg_catalog.sum(e.weighed) FILTER (WHERE o.written_in < p_through) AS earlier
            FROM private.field_account_occurrences AS o
           CROSS JOIN LATERAL (
             SELECT e.field_account_id, e.amount_minor::NUMERIC * pg_catalog.uuid_hash_extended(
                      e.posted_gift_line_id, pg_catalog.uuid_hash_extended(o.id, 0)) AS weighed
               FROM private.field_account_entries AS e
              WHERE e.tenant_id = o.tenant_id AND e.occurrence_id = o.id OFFSET 0) AS e
           WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id
             AND o.currency = p_currency
           GROUP BY 1
        ) AS n
        FULL JOIN pg_catalog.jsonb_each_text(p_sums) AS s ON s.key = n.account::TEXT
    ) AS k;

  v_damaged := ARRAY(
    SELECT u.id FROM private.field_account_unbalanced(p_tenant_id, ARRAY(
      SELECT o.id FROM private.field_account_occurrences AS o
       WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
         AND (p_complete OR o.written_in >= p_through))) AS u(id));
  suspect := NOT p_complete AND (v_damaged <> '{}' OR v_changed <> '{}');
  IF suspect THEN RETURN; END IF;

  SELECT * INTO v_start
    FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency);
  IF p_complete THEN
    SELECT r.review IS NOT NULL,
           ARRAY(SELECT h.value ->> 'code' FROM pg_catalog.jsonb_array_elements(r.holds) AS h),
           r.compared, r.gaps_checked, COALESCE(r.misplaced, '{}')
      INTO v_reviewed, v_holds, v_compared, v_checked, v_moved
      FROM private.field_account_cycle_review(p_tenant_id, p_legal_entity_id, p_currency) AS r;
  END IF;
  -- A review can end before it reaches gifts. Light checks do not run it.
  IF v_checked IS NULL THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(g), '[]') INTO v_checked
      FROM private.field_account_gift_gaps(
        p_tenant_id, p_legal_entity_id, p_currency, v_start.started_at, v_start.cutover_zone) AS g
     WHERE g.reason <> 'gift_without_account';
  END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('gift', g.posted_gift_id,
           'reason', g.reason, 'first_day', g.first_day, 'error_code', w.last_error_code,
           'listed', w.posted_gift_id IS NOT NULL)), '[]'::JSONB),
         pg_catalog.jsonb_object_agg(g.posted_gift_id, g.pending) FILTER (WHERE g.pending IS DISTINCT FROM '[]'::JSONB),
         COALESCE(pg_catalog.bool_or(g.pending IS NULL), FALSE)
    INTO v_gaps, v_pending, v_unreadable
    FROM pg_catalog.jsonb_to_recordset(v_checked) AS g(posted_gift_id UUID, reason TEXT, first_day DATE, pending JSONB)
    LEFT JOIN private.field_account_gift_work AS w
      ON w.tenant_id = p_tenant_id AND w.posted_gift_id = g.posted_gift_id
   WHERE g.reason <> 'gift_without_account';
  -- A reason, or a hold below, that this function doesn't know must not pass for "nothing found".
  IF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(v_gaps) AS g
     WHERE g.value ->> 'reason' <> ALL (
       ARRAY['gift_missing', 'gift_error', 'gift_waiting', 'gift_before_start'])
  ) THEN
    RAISE EXCEPTION 'field_account_gift_reason_unknown' USING ERRCODE = '0A000';
  END IF;

  -- Without a trusted mark every placement needs proof. Otherwise
  -- compare new occurrences and accounts whose earlier sums changed.
  -- Every item of a gift is compared, whatever its day: a gift and its refund on the same
  -- wrong account leave every total right. The review of the open cycle has compared its
  -- gifts from its own first day on. That is all there is of a gift with one item only.
  -- Two mistakes can restore the same totals. An open case needs
  -- fresh evidence about the gifts themselves before it can clear.
  v_recheck := p_through IS NULL OR (p_complete AND EXISTS (
    SELECT 1 FROM private.field_account_integrity_state AS s
     WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
       AND s.cause = 'entries_changed' AND s.standing <> 'cleared'));
  v_moved := v_moved || ARRAY(
    SELECT g.id FROM private.field_account_misplaced_gifts(p_tenant_id, ARRAY(
      WITH placed AS MATERIALIZED (
        SELECT o.posted_gift_id AS gift, pg_catalog.count(*) AS items,
               pg_catalog.bool_or(v_recheck OR o.written_in >= p_through OR
                 (v_changed <> '{}' AND o.id IN (
                   SELECT e.occurrence_id FROM private.field_account_entries AS e
                    WHERE e.tenant_id = p_tenant_id AND e.field_account_id = ANY (v_changed)))) AS due
          FROM private.field_account_occurrences AS o
         WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
           AND o.posted_gift_id IS NOT NULL
         GROUP BY o.posted_gift_id
      )
      SELECT p.gift FROM placed AS p WHERE p.due AND p.items > 1
      UNION ALL
      (SELECT p.gift FROM placed AS p WHERE p.due AND p.items = 1
       EXCEPT SELECT pg_catalog.unnest(v_compared))
    ), v_pending, '-infinity') AS g(id)
    WHERE NOT EXISTS (
      SELECT 1 FROM private.field_account_occurrences AS o
       WHERE o.tenant_id = p_tenant_id AND o.id = ANY (v_damaged) AND o.posted_gift_id = g.id));

  IF p_complete THEN
    IF EXISTS (
      SELECT 1 FROM pg_catalog.unnest(v_holds) AS h(code)
       WHERE h.code !~ '^opening_' AND h.code <> ALL (ARRAY['gift_missing', 'gift_error',
         'gift_waiting', 'gift_before_start', 'gift_on_wrong_account', 'earlier_close_differs',
         'occurrence_unbalanced', 'occurrence_kind_unknown', 'balance_differs', 'policy_missing'])
    ) THEN
      RAISE EXCEPTION 'field_account_hold_unknown' USING ERRCODE = '0A000';
    END IF;
    v_opening := ARRAY(
      SELECT h.code FROM pg_catalog.unnest(v_holds) AS h(code)
       WHERE h.code ~ '^opening_' ORDER BY h.code COLLATE "C");

    -- The review proves the last closes only, so every one is proved here. The review also
    -- holds for an item that every close left out.
    IF v_opening = '{}' THEN
      v_shut := ARRAY(
        SELECT f.number || ':' || f.fault
          FROM private.field_account_close_faults(p_tenant_id, p_legal_entity_id, p_currency) AS f
         ORDER BY f.number, f.fault COLLATE "C");
      IF v_shut = '{}' AND 'earlier_close_differs' = ANY (v_holds) THEN
        SELECT ARRAY[pg_catalog.max(c.number) || ':items'] INTO v_shut
          FROM private.field_account_closes AS c
         WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
           AND c.currency = p_currency;
      END IF;
    END IF;

    -- A cause that this check could not judge keeps its cases as they are.
    v_judged := ARRAY(
      SELECT j.cause FROM (VALUES
        ('gift_not_counted', TRUE), ('occurrence_differs', TRUE), ('opening_differs', TRUE),
        ('close_differs', v_opening = '{}'),
        ('balance_differs', v_opening = '{}' AND v_shut = '{}' AND NOT v_holds && ARRAY[
          'occurrence_unbalanced', 'occurrence_kind_unknown']),
        ('occurrence_kind_unknown', v_reviewed), ('policy_missing', v_reviewed),
        ('entries_changed', NOT v_unreadable), ('figures_differ', p_through IS NOT NULL)
      ) AS j(cause, judged) WHERE j.judged);
  END IF;

  IF v_unreadable THEN through := NULL; sums := NULL; END IF;

  -- One fault, one case. An explained row keeps a case open but never opens one. A gift
  -- on the work list that only waits, or that is from before the start, has an owner of
  -- its own: it ends the case. One from before the start that isn't on the list has none.
  WITH gap AS MATERIALIZED (
    SELECT g.gift, g.reason, g.first_day, g.error_code, g.listed
      FROM pg_catalog.jsonb_to_recordset(v_gaps)
        AS g(gift UUID, reason TEXT, first_day DATE, error_code TEXT, listed BOOLEAN)
  ), damaged AS MATERIALIZED (
    SELECT o.id, o.posted_gift_id AS gift, o.occurred_on, f.code, f.error_code
      FROM pg_catalog.unnest(v_damaged) AS u(id)
      JOIN private.field_account_occurrences AS o ON o.tenant_id = p_tenant_id AND o.id = u.id
     CROSS JOIN LATERAL private.field_account_occurrence_fault(p_tenant_id, o.id) AS f
  ), held AS MATERIALIZED (
    SELECT o.id, n.number
      FROM private.field_account_occurrences AS o
     CROSS JOIN LATERAL (
       SELECT i.* FROM private.field_account_ingestion AS i
        WHERE i.tenant_id = o.tenant_id AND i.occurrence_id = o.id OFFSET 0) AS i
     CROSS JOIN LATERAL (
       SELECT n.number FROM private.field_account_close_items AS n
        WHERE n.tenant_id = i.tenant_id AND n.legal_entity_id = i.legal_entity_id
          AND n.currency = i.currency AND n.position = i.position OFFSET 0) AS n
     WHERE o.tenant_id = p_tenant_id AND (o.id = ANY (v_damaged) OR o.posted_gift_id = ANY (v_moved))
  ), shut AS MATERIALIZED (
    SELECT s.number, s.codes, s.sums AND EXISTS (SELECT 1 FROM held AS h WHERE h.number = s.number) AS owned
      FROM (
        SELECT pg_catalog.split_part(c.code, ':', 1)::BIGINT AS number,
               pg_catalog.array_agg(c.code ORDER BY c.turn) AS codes,
               pg_catalog.bool_and(
                 pg_catalog.split_part(c.code, ':', 2) IN ('lines', 'totals', 'assessment')) AS sums
          FROM pg_catalog.unnest(v_shut) WITH ORDINALITY AS c(code, turn) GROUP BY 1
      ) AS s
  ), fault AS MATERIALIZED (
    SELECT 'gift_not_counted' AS cause, g.gift, NULL::UUID AS occurrence, NULL::BIGINT AS close,
           NULL::UUID AS account, ARRAY[g.reason] AS codes, g.first_day, g.error_code,
           EXISTS (SELECT 1 FROM damaged AS d WHERE d.gift = g.gift) AS explained,
           g.listed AND g.reason NOT IN ('gift_missing', 'gift_error') AS handed_over
      FROM gap AS g
     UNION ALL
    SELECT 'occurrence_differs', NULL, d.id, NULL, NULL, (
             SELECT pg_catalog.array_agg(DISTINCT k.code COLLATE "C") FROM (
               SELECT d.code
                UNION ALL SELECT g.reason FROM gap AS g WHERE g.gift = d.gift
                UNION ALL SELECT pg_catalog.unnest(s.codes)
                  FROM held AS h JOIN shut AS s ON s.number = h.number AND s.owned WHERE h.id = d.id
             ) AS k(code)), d.occurred_on, d.error_code, FALSE, FALSE
      FROM damaged AS d
     UNION ALL
    SELECT 'close_differs', NULL, NULL, s.number, NULL, v_shut, c.cycle_start, NULL,
           s.owned OR s.number <> (SELECT pg_catalog.min(f.number) FROM shut AS f WHERE NOT f.owned), FALSE
      FROM shut AS s
      JOIN private.field_account_closes AS c
        ON c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
       AND c.currency = p_currency AND c.number = s.number
     UNION ALL
    SELECT k.cause, NULL, NULL, NULL, NULL, k.codes, NULL, NULL, k.explained, FALSE
      FROM (
        SELECT 'opening_differs' AS cause, v_opening AS codes, FALSE AS explained WHERE v_opening <> '{}'
         UNION ALL
        SELECT 'entries_changed', (
                 SELECT pg_catalog.array_agg(DISTINCT k.code COLLATE "C") FROM (
                   SELECT 'entries_changed'
                    UNION ALL
                   SELECT pg_catalog.unnest(s.codes) FROM shut AS s
                    WHERE s.owned AND EXISTS (
                      SELECT 1 FROM held AS h WHERE h.number = s.number AND h.id <> ALL (v_damaged))
                 ) AS k(code)), FALSE
         WHERE v_moved <> '{}' OR 'gift_on_wrong_account' = ANY (v_holds)
         UNION ALL
        SELECT h.code, ARRAY[h.code],
               h.code = 'balance_differs' AND (v_damaged <> '{}' OR v_moved <> '{}' OR v_shut <> '{}'
                 OR 'gift_on_wrong_account' = ANY (v_holds))
          FROM pg_catalog.unnest(v_holds) AS h(code)
         WHERE h.code IN ('balance_differs', 'occurrence_kind_unknown', 'policy_missing')
      ) AS k
     UNION ALL
    SELECT f.cause, NULL, NULL, NULL, f.field_account_id, f.codes, NULL, NULL, FALSE, FALSE
      FROM private.field_account_further_faults(p_tenant_id, p_legal_entity_id, p_currency) AS f
  ), found AS MATERIALIZED (
    SELECT f.* FROM fault AS f
     UNION ALL
    SELECT 'figures_differ', NULL, NULL, NULL, NULL, ARRAY['figures_differ'], NULL, NULL, EXISTS (
             SELECT 1 FROM fault AS f
              WHERE NOT f.explained AND NOT f.handed_over AND f.account IS NULL), FALSE
     WHERE v_changed <> '{}'
  ), standing AS MATERIALIZED (
    SELECT q.* FROM private.field_account_integrity_state AS q
     WHERE q.tenant_id = p_tenant_id AND q.legal_entity_id = p_legal_entity_id AND q.currency = p_currency
       AND q.standing <> 'cleared'
  ), compared AS MATERIALIZED (
    SELECT s.id AS case_id, s.version, COALESCE(f.cause, s.cause) AS cause, f.gift, f.occurrence,
           f.close, f.account,
           f.codes, f.first_day, f.error_code, s.standing, s.codes AS old_codes, s.first_day AS old_day,
           s.error_code AS old_error, s.accounts AS old_accounts,
           CASE WHEN s.id IS NULL THEN 'opened' WHEN f.cause IS NULL OR f.handed_over THEN 'cleared'
                ELSE 'changed' END AS kind,
           pg_catalog.row_number() OVER (
             PARTITION BY COALESCE(f.cause, s.cause), s.id IS NULL
             ORDER BY f.first_day, f.gift, f.occurrence, f.close, f.account) AS turn
      FROM found AS f
      FULL JOIN standing AS s
        ON s.cause = f.cause
       AND s.subject = COALESCE(f.gift::TEXT, f.occurrence::TEXT, f.close::TEXT, f.account::TEXT, '')
     WHERE CASE WHEN s.id IS NULL THEN NOT f.explained AND NOT f.handed_over
                WHEN f.cause IS NULL THEN s.cause = ANY (v_judged) OR s.field_account_id IS NOT NULL
                ELSE TRUE END
  ), room AS MATERIALIZED (
    -- A cause of single accounts has no limit. Its owner names each account, and a rest
    -- without cases would contain the whole scope.
    SELECT c.*, c.kind <> 'opened' OR c.account IS NOT NULL
             OR c.turn <= 100 - COALESCE(k.items, 0) AS fits
      FROM compared AS c
      -- How many cases of each cause stay open, counted once. Counted for each row, sixty
      -- thousand missing gifts took minutes.
      LEFT JOIN (
        SELECT n.cause, pg_catalog.sum(n.step) AS items
          FROM (
            SELECT s.cause, 1 AS step FROM standing AS s
             UNION ALL
            SELECT g.cause, -1 FROM compared AS g WHERE g.kind = 'cleared'
          ) AS n
         GROUP BY n.cause
      ) AS k ON k.cause = c.cause
  ), placed AS MATERIALIZED (
    SELECT r.*, CASE
             WHEN r.kind = 'cleared' THEN r.old_accounts
             WHEN r.cause = 'gift_not_counted'
               THEN private.field_account_gift_scope(p_tenant_id, r.gift, TRUE)
             WHEN r.cause = 'occurrence_differs' THEN private.field_account_gift_scope(
               p_tenant_id, (SELECT d.gift FROM damaged AS d WHERE d.id = r.occurrence), FALSE)
             WHEN r.cause = 'entries_changed'
               THEN NULLIF(pg_catalog.array_remove(v_changed, v_control), '{}')
             WHEN r.account IS NOT NULL THEN ARRAY[r.account] END AS accounts
      FROM room AS r WHERE r.fits
  )
  SELECT COALESCE((
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'case_id', p.case_id, 'version', p.version, 'kind', p.kind, 'cause', p.cause, 'gift', p.gift,
                    'occurrence', p.occurrence, 'close', p.close, 'account', p.account, 'codes', p.codes,
                    'first_day', p.first_day, 'error_code', p.error_code, 'accounts', p.accounts)
                    ORDER BY p.cause, p.turn)
             FROM placed AS p
            WHERE p.kind <> 'changed' OR p.standing = 'repaired'
               OR (p.codes, p.first_day, p.error_code, p.accounts)
                  IS DISTINCT FROM (p.old_codes, p.old_day, p.old_error, p.old_accounts)), '[]'::JSONB),
         COALESCE((
           SELECT pg_catalog.jsonb_object_agg(k.cause, k.items)
             FROM (SELECT r.cause, pg_catalog.count(*) AS items
                     FROM room AS r WHERE NOT r.fits GROUP BY r.cause) AS k), '{}'::JSONB)
    INTO changes, more;
END;
$$;

-- Without evidence of its own an event repeats the evidence of the one before. The lock
-- comes first, so that the last event is read after everybody else has written theirs. If
-- the case has moved on since p_seen, the evidence is too old: nothing is written.
CREATE FUNCTION private.add_field_account_integrity_event(
  p_tenant_id UUID, p_case_id UUID, p_kind TEXT, p_fence PG_SNAPSHOT, p_seen BIGINT,
  p_codes TEXT[] DEFAULT NULL, p_first_day DATE DEFAULT NULL, p_error_code TEXT DEFAULT NULL,
  p_accounts UUID[] DEFAULT NULL, p_actor UUID DEFAULT NULL, p_assignment_id UUID DEFAULT NULL,
  p_command_id UUID DEFAULT NULL, p_correlation_id UUID DEFAULT NULL
)
RETURNS BIGINT LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_number BIGINT;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('field_account_integrity_case:' || p_case_id, 0));
  INSERT INTO private.field_account_integrity_events
    (tenant_id, case_id, number, kind, previous_kind, codes, first_day, error_code, accounts,
     check_version, fence, recorded_at, recorded_by, recorded_by_assignment_id, command_id, correlation_id)
  SELECT p_tenant_id, p_case_id, COALESCE(l.number, 0) + 1, p_kind, l.kind,
         CASE WHEN p_codes IS NULL THEN l.codes ELSE p_codes END,
         CASE WHEN p_codes IS NULL THEN l.first_day ELSE p_first_day END,
         CASE WHEN p_codes IS NULL THEN l.error_code ELSE p_error_code END,
         CASE WHEN p_codes IS NULL THEN l.accounts ELSE p_accounts END,
         1, p_fence, pg_catalog.clock_timestamp(), p_actor, p_assignment_id, p_command_id, p_correlation_id
    FROM (VALUES (TRUE)) AS one
    LEFT JOIN LATERAL (
      SELECT e.* FROM private.field_account_integrity_events AS e
       WHERE e.case_id = p_case_id ORDER BY e.number DESC LIMIT 1
    ) AS l ON TRUE
   WHERE l.number IS NOT DISTINCT FROM p_seen
  RETURNING number INTO v_number;
  RETURN v_number;
END;
$$;

-- The one repair, for the worker and for staff: the posting's own function looks at the
-- gift again. It adds what is missing, and nothing twice. One gift in each transaction, so
-- its lock is short, and a gift that someone works on now is left for later. While the
-- opening is in doubt the gift may be in it already. A gift from before the start is not
-- added: that look only puts it on the work list, where the opening's owner finds it.
-- Only applied writes an event, and only a later check closes the case.
CREATE FUNCTION private.repair_field_account_integrity_case(
  p_tenant_id UUID, p_allowed UUID[], p_case_id UUID, p_worker_currency TEXT,
  p_expected_version BIGINT DEFAULT NULL,
  p_actor UUID DEFAULT NULL, p_assignment_id UUID DEFAULT NULL,
  p_command_id UUID DEFAULT NULL, p_correlation_id UUID DEFAULT NULL
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_case RECORD;
  v_done RECORD;
  v_reason TEXT;
  v_error TEXT;
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_account_tenant' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('field_account_integrity_case:' || p_case_id, 0));

  -- Staff name a case in one of their started scopes. A worker must also match
  -- the currency of the scope it was sent to check, even for the same entity.
  SELECT s.* INTO v_case FROM private.field_account_integrity_state AS s
    JOIN private.field_account_integrity_scopes AS a USING (tenant_id, legal_entity_id, currency)
   WHERE s.tenant_id = p_tenant_id AND s.id = p_case_id AND s.legal_entity_id = ANY (p_allowed)
     AND (p_command_id IS NOT NULL OR s.currency = p_worker_currency);
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_command_id IS NOT NULL THEN
    SELECT e.case_id, e.number, e.recorded_by, e.recorded_by_assignment_id, a.legal_entity_id INTO v_done
      FROM private.field_account_integrity_events AS e
      JOIN private.field_account_integrity_cases AS c ON c.tenant_id = e.tenant_id AND c.id = e.case_id
      LEFT JOIN private.field_account_integrity_scopes AS a
        ON a.tenant_id = c.tenant_id AND a.legal_entity_id = c.legal_entity_id AND a.currency = c.currency
     WHERE e.tenant_id = p_tenant_id AND e.command_id = p_command_id;
    IF FOUND THEN
      RETURN CASE
        WHEN v_done.legal_entity_id IS NULL OR v_done.legal_entity_id <> ALL (p_allowed)
          THEN pg_catalog.jsonb_build_object('outcome', 'not_found')
        WHEN (v_done.case_id, v_done.number - 1, v_done.recorded_by, v_done.recorded_by_assignment_id)
               = (p_case_id, p_expected_version, p_actor, p_assignment_id)
          THEN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'version', v_done.number)
        ELSE pg_catalog.jsonb_build_object('outcome', 'semantic_conflict') END;
    ELSIF v_case.version <> p_expected_version THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    END IF;
  END IF;

  v_reason := CASE
    WHEN v_case.cause <> 'gift_not_counted' THEN 'other_cause'
    WHEN v_case.standing IN ('repaired', 'cleared') THEN v_case.standing
    WHEN p_command_id IS NULL AND NOT v_case.automatic THEN 'needs_a_person'
    WHEN EXISTS (
      SELECT 1 FROM private.field_account_integrity_state AS s
       WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = v_case.legal_entity_id
         AND s.currency = v_case.currency AND s.cause = 'opening_differs' AND s.standing <> 'cleared'
    ) THEN 'opening_differs'
    WHEN NOT pg_catalog.pg_try_advisory_xact_lock(
      pg_catalog.hashtextextended(v_case.posted_gift_id::TEXT, 2681)) THEN 'gift_busy'
  END;
  IF v_reason IS NULL THEN
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM private.field_account_line_changes(p_tenant_id, v_case.posted_gift_id)
      ) AND NOT EXISTS (
        SELECT 1 FROM private.field_account_gift_work AS w
         WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = v_case.posted_gift_id
      ) THEN
        v_reason := 'gift_counted';
      ELSE
        v_reason := private.process_field_account_gift(p_tenant_id, v_case.posted_gift_id, TRUE);
        SET CONSTRAINTS ALL IMMEDIATE;
        SET CONSTRAINTS ALL DEFERRED;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_reason := 'error';
      v_error := SQLSTATE;
    END;
  END IF;
  IF v_reason <> 'settled' THEN
    RETURN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', v_reason, 'code', COALESCE(v_error, (
        SELECT w.last_error_code FROM private.field_account_gift_work AS w
         WHERE v_reason = 'error' AND w.tenant_id = p_tenant_id
           AND w.posted_gift_id = v_case.posted_gift_id))));
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'version',
    private.add_field_account_integrity_event(p_tenant_id, p_case_id, 'repaired',
      pg_catalog.pg_current_snapshot(), v_case.version, p_actor => p_actor,
      p_assignment_id => p_assignment_id, p_command_id => p_command_id,
      p_correlation_id => p_correlation_id));
END;
$$;

CREATE FUNCTION private.check_field_account_integrity(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_start RECORD;
  v_now TIMESTAMPTZ;
  v_point private.field_account_integrity_checkpoints;
  v_close BIGINT;
  v_complete BOOLEAN;
  v_view RECORD;
  v_item RECORD;
  v_case UUID;
  v_opened JSONB := '[]';
  v_cleared INTEGER := 0;
  v_repairable JSONB := '[]';
  v_rebuilt BOOLEAN := FALSE;
  v_settled BOOLEAN;
  v_error TEXT;
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_account_tenant' USING ERRCODE = '42501';
  END IF;
  -- One check at a time for each scope. This lock is nobody else's, so a gift never waits for it.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
       'field_account_integrity:' || p_tenant_id || ':' || p_legal_entity_id || ':' || p_currency, 0)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'busy');
  END IF;
  SELECT * INTO v_start
    FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency);
  IF v_start.started_at IS NULL OR v_start.cutover_zone IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_started');
  END IF;
  v_now := pg_catalog.clock_timestamp();

  BEGIN
    SELECT * INTO v_point FROM private.field_account_integrity_checkpoints AS k
     WHERE k.tenant_id = p_tenant_id AND k.legal_entity_id = p_legal_entity_id AND k.currency = p_currency;
    -- A mark from the future is another server's: these books were restored here.
    IF v_point.through > pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot()) THEN
      v_point.through := NULL;
      v_point.sums := NULL;
    END IF;
    SELECT pg_catalog.max(c.number) INTO v_close FROM private.field_account_closes AS c
     WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.currency = p_currency;
    v_complete := (v_point.check_version = 1 AND v_point.through IS NOT NULL
        AND v_point.proved_at > v_now - INTERVAL '1 day'
        AND v_point.close_number IS NOT DISTINCT FROM v_close) IS NOT TRUE
      OR EXISTS (
        SELECT 1 FROM private.field_account_integrity_state AS s
         WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id
           AND s.currency = p_currency AND s.standing <> 'cleared'
           AND CASE s.cause WHEN 'gift_not_counted' THEN s.automatic
                            ELSE s.field_account_id IS NULL END);

    LOOP
      SELECT * INTO v_view FROM private.field_account_integrity_findings(p_tenant_id, p_legal_entity_id,
        p_currency, v_complete, v_point.through, v_point.sums);
      EXIT WHEN v_complete OR NOT (v_view.suspect OR v_view.changes <> '[]');
      v_complete := TRUE;
    END LOOP;

    FOR v_item IN
      SELECT * FROM pg_catalog.jsonb_to_recordset(v_view.changes) AS c(
        case_id UUID, version BIGINT, kind TEXT, cause TEXT, gift UUID, occurrence UUID, close BIGINT,
        account UUID, codes TEXT[], first_day DATE, error_code TEXT, accounts UUID[])
    LOOP
      v_case := v_item.case_id;
      IF v_item.kind = 'opened' THEN
        INSERT INTO private.field_account_integrity_cases
          (tenant_id, legal_entity_id, currency, cause, posted_gift_id, occurrence_id, close_number,
           field_account_id, recurrence)
        VALUES (p_tenant_id, p_legal_entity_id, p_currency, v_item.cause, v_item.gift, v_item.occurrence,
          v_item.close, v_item.account, 1 + COALESCE((
            SELECT pg_catalog.max(c.recurrence) FROM private.field_account_integrity_cases AS c
             WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
               AND c.currency = p_currency AND c.cause = v_item.cause
               AND c.subject = COALESCE(v_item.gift::TEXT, v_item.occurrence::TEXT, v_item.close::TEXT,
                 v_item.account::TEXT, '')), 0))
        RETURNING id INTO v_case;
        v_opened := v_opened || pg_catalog.jsonb_build_object('id', v_case, 'cause', v_item.cause);
      END IF;
      IF private.add_field_account_integrity_event(p_tenant_id, v_case, v_item.kind, v_view.fence,
           v_item.version, v_item.codes, v_item.first_day, v_item.error_code, v_item.accounts) IS NOT NULL
         AND v_item.kind = 'cleared' THEN
        v_cleared := v_cleared + 1;
      END IF;
    END LOOP;

    -- What the worker adds by itself, right after a complete check.
    IF v_complete THEN
      SELECT COALESCE(pg_catalog.jsonb_agg(s.id ORDER BY s.first_day, s.id), '[]'::JSONB) INTO v_repairable
        FROM private.field_account_integrity_state AS s
       WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
         AND s.automatic AND NOT EXISTS (
           SELECT 1 FROM private.field_account_integrity_state AS o
            WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id
              AND o.currency = p_currency AND o.cause = 'opening_differs' AND o.standing <> 'cleared');
    END IF;

    -- While something in the books is wrong the earlier mark and its sums stay.
    v_settled := v_view.through IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM private.field_account_integrity_state AS s
       WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
         AND s.standing <> 'cleared' AND s.field_account_id IS NULL
         AND s.cause NOT IN ('gift_not_counted', 'figures_differ'));
    IF v_settled THEN
      FOR v_item IN
        SELECT s.id, s.version FROM private.field_account_integrity_state AS s
         WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id
           AND s.currency = p_currency AND s.cause = 'figures_differ' AND s.standing IN ('opened', 'changed')
      LOOP
        PERFORM private.add_field_account_integrity_event(
          p_tenant_id, v_item.id, 'repaired', v_view.fence, v_item.version);
        v_rebuilt := TRUE;
      END LOOP;
    END IF;

    INSERT INTO private.field_account_integrity_checkpoints AS k
      (tenant_id, legal_entity_id, currency, check_version, attempted_at, checked_at, proved_at,
       close_number, through, sums, more)
    VALUES (p_tenant_id, p_legal_entity_id, p_currency, 1, v_now, v_now,
      CASE WHEN v_complete AND v_settled THEN v_now END, v_close, CASE WHEN v_settled THEN v_view.through END,
      CASE WHEN v_settled THEN v_view.sums END, v_view.more)
    ON CONFLICT (tenant_id, legal_entity_id, currency) DO UPDATE
      SET check_version = 1, attempted_at = v_now, error_code = NULL, checked_at = v_now,
          proved_at = CASE WHEN v_settled THEN COALESCE(EXCLUDED.proved_at, k.proved_at) END, close_number = v_close,
          through = COALESCE(EXCLUDED.through, k.through), sums = COALESCE(EXCLUDED.sums, k.sums),
          more = EXCLUDED.more;
  EXCEPTION WHEN OTHERS OR query_canceled THEN
    v_error := SQLSTATE;
  END;

  IF v_error IS NOT NULL THEN
    INSERT INTO private.field_account_integrity_checkpoints AS k
      (tenant_id, legal_entity_id, currency, check_version, attempted_at, error_code)
    VALUES (p_tenant_id, p_legal_entity_id, p_currency, 1, v_now, v_error)
    ON CONFLICT (tenant_id, legal_entity_id, currency) DO UPDATE
      SET attempted_at = v_now, error_code = v_error;
    RETURN pg_catalog.jsonb_build_object('outcome', 'failed', 'code', v_error);
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'checked', 'complete', v_complete, 'opened', v_opened,
    'cleared', v_cleared, 'rebuilt', v_rebuilt, 'repairable', v_repairable);
END;
$$;

-- What stops a new discretionary use of this account: the causes of the open cases that
-- touch it. Empty says that no fault is known. It proves nothing and permits nothing. NULL
-- says that this organization has no such account. A gift, a refund, a correction or
-- anything else that must be recorded never asks.
CREATE FUNCTION private.field_account_containment(p_tenant_id UUID, p_field_account_id UUID)
RETURNS TEXT[] LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT ARRAY(
           SELECT s.cause FROM private.field_account_integrity_state AS s
            WHERE s.tenant_id = a.tenant_id AND s.legal_entity_id = a.legal_entity_id
              AND s.currency = a.currency AND s.standing <> 'cleared' AND s.cause <> 'figures_differ'
              AND (s.accounts IS NULL OR a.id = ANY (s.accounts))
            UNION
           -- Faults beyond the first hundred have no case yet, so nobody knows whose they are.
           SELECT m.cause FROM private.field_account_integrity_checkpoints AS k
            CROSS JOIN LATERAL pg_catalog.jsonb_object_keys(k.more) AS m(cause)
            WHERE k.tenant_id = a.tenant_id AND k.legal_entity_id = a.legal_entity_id
              AND k.currency = a.currency
            ORDER BY 1)
    FROM private.field_accounts AS a
   WHERE a.tenant_id = p_tenant_id AND a.id = p_field_account_id;
$$;

-- Why the books of a scope can't be relied on now. Empty says "no objection", never "go".
-- A cause that only one account has says nothing against the books: containment names it.
CREATE FUNCTION private.field_account_integrity_objections(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS TEXT[] LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT o.objection FROM (
      SELECT 'integrity_case_open' AS objection
       WHERE EXISTS (
         SELECT 1 FROM private.field_account_integrity_state AS s
          WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id
            AND s.currency = p_currency AND s.standing <> 'cleared' AND s.field_account_id IS NULL)
       UNION ALL
      SELECT 'integrity_not_proved'
       WHERE NOT EXISTS (
         SELECT 1 FROM private.field_account_integrity_checkpoints AS k
          WHERE k.tenant_id = p_tenant_id AND k.legal_entity_id = p_legal_entity_id
            AND k.currency = p_currency AND k.proved_at IS NOT NULL AND k.error_code IS NULL
            AND k.checked_at > pg_catalog.statement_timestamp() - INTERVAL '1 day')
    ) AS o
     WHERE EXISTS (
       SELECT 1 FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency) AS b
        WHERE b.started_at IS NOT NULL));
$$;

-- field_accounts_have_started is the posting's question and may take a lock on the start.
-- This one only reads, because the worker asks it for every scope.
CREATE FUNCTION private.field_account_scope_has_started(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency) AS s
     WHERE s.started_at IS NOT NULL);
$$;

CREATE VIEW private.field_account_integrity_scopes AS
  SELECT s.tenant_id, s.legal_entity_id, s.currency,
         COALESCE(k.attempted_at + INTERVAL '20 minutes', '-infinity'::TIMESTAMPTZ) AS due_at
    FROM (SELECT DISTINCT a.tenant_id, a.legal_entity_id, a.currency FROM private.field_accounts AS a) AS s
    LEFT JOIN private.field_account_integrity_checkpoints AS k
      ON k.tenant_id = s.tenant_id AND k.legal_entity_id = s.legal_entity_id AND k.currency = s.currency
   WHERE private.field_account_scope_has_started(s.tenant_id, s.legal_entity_id, s.currency);

ALTER VIEW private.field_account_integrity_state OWNER TO postgres;
ALTER VIEW private.field_account_integrity_scopes OWNER TO postgres;
REVOKE ALL ON private.field_account_integrity_state, private.field_account_integrity_scopes
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE VIEW tenant_guard.field_account_integrity_anchors AS
  SELECT s.tenant_id, s.legal_entity_id, s.currency, s.due_at
    FROM private.field_account_integrity_scopes AS s;
ALTER VIEW tenant_guard.field_account_integrity_anchors OWNER TO postgres;
REVOKE ALL ON tenant_guard.field_account_integrity_anchors
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON tenant_guard.field_account_integrity_anchors TO service_role;

-- What finance sees: the state of each started scope, and the cases by fifty, the newest
-- first. An open case stands by the time when it was found, a cleared one by its end.
CREATE FUNCTION private.staff_field_account_integrity(
  p_tenant_id UUID, p_allowed UUID[], p_list TEXT, p_before UUID
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_before TIMESTAMPTZ;
  v_scopes JSONB;
  v_cases JSONB;
  v_more BOOLEAN;
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_account_tenant' USING ERRCODE = '42501';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT CASE p_list WHEN 'open' THEN s.opened_at ELSE s.changed_at END INTO v_before
      FROM private.field_account_integrity_state AS s
      JOIN private.field_account_integrity_scopes AS a USING (tenant_id, legal_entity_id, currency)
     WHERE s.tenant_id = p_tenant_id AND s.id = p_before AND s.legal_entity_id = ANY (p_allowed);
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'legal_entity_id', n.legal_entity_id, 'legal_entity_name', n.name, 'currency', n.currency,
           'state', CASE WHEN k.error_code IS NOT NULL THEN 'failed' WHEN k.checked_at IS NULL THEN 'waiting'
                         WHEN k.checked_at <= pg_catalog.statement_timestamp() - INTERVAL '1 day' THEN 'late'
                         ELSE 'checked' END,
           'checked_at', k.checked_at,
           'open', (
             SELECT pg_catalog.count(*) FROM private.field_account_integrity_state AS s
              WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = n.legal_entity_id
                AND s.currency = n.currency AND s.standing <> 'cleared'),
           'more', COALESCE((
             SELECT pg_catalog.sum(m.value::BIGINT) FROM pg_catalog.jsonb_each_text(k.more) AS m), 0))
           ORDER BY pg_catalog.lower(n.name), n.legal_entity_id, n.currency COLLATE "C"), '[]'::JSONB)
    INTO v_scopes
    FROM (
      SELECT s.legal_entity_id, s.currency, COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name) AS name
        FROM private.field_account_integrity_scopes AS s
        JOIN public.legal_entities AS le ON le.tenant_id = s.tenant_id AND le.id = s.legal_entity_id
       WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = ANY (p_allowed)
    ) AS n
    LEFT JOIN private.field_account_integrity_checkpoints AS k
      ON k.tenant_id = p_tenant_id AND k.legal_entity_id = n.legal_entity_id AND k.currency = n.currency;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', n.id, 'version', n.version,
           'state', CASE WHEN n.standing IN ('repaired', 'cleared') THEN n.standing ELSE 'open' END,
           'cause', n.cause, 'codes', n.codes, 'first_day', n.first_day, 'recurrence', n.recurrence,
           'legal_entity_id', n.legal_entity_id, 'currency', n.currency,
           'opened_at', n.opened_at, 'changed_at', n.changed_at,
           'repairable', n.repairable, 'automatic', n.repairable AND n.automatic,
           'repaired_by', (
             SELECT CASE WHEN r.recorded_by IS NULL THEN 'asym' ELSE 'staff' END
               FROM private.field_account_integrity_events AS r
              WHERE r.case_id = n.id AND r.kind = 'repaired' ORDER BY r.number DESC LIMIT 1),
           'gift', (
             SELECT pg_catalog.jsonb_build_object(
                      'gift_id', g.id, 'contribution_id', g.donation_id, 'given_on', g.gift_date)
               FROM public.posted_gifts AS g
              WHERE g.tenant_id = n.tenant_id AND g.id = COALESCE(n.posted_gift_id, (
                SELECT o.posted_gift_id FROM private.field_account_occurrences AS o
                 WHERE o.tenant_id = n.tenant_id AND o.id = n.occurrence_id))),
           'cycle', (
             SELECT pg_catalog.jsonb_build_object(
                      'number', c.number, 'starts_on', c.cycle_start, 'through', c.cycle_end - 1)
               FROM private.field_account_closes AS c
              WHERE c.tenant_id = n.tenant_id AND c.legal_entity_id = n.legal_entity_id
                AND c.currency = n.currency AND c.number = n.close_number),
           'accounts', CASE WHEN n.accounts IS NOT NULL THEN pg_catalog.jsonb_build_object(
             'count', pg_catalog.cardinality(n.accounts), 'labels', ARRAY(
               SELECT s.label FROM private.field_accounts AS a
                 JOIN private.field_support_assignments AS s
                   ON s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id
                WHERE a.tenant_id = n.tenant_id AND a.legal_entity_id = n.legal_entity_id
                  AND a.currency = n.currency AND a.id = ANY (n.accounts)
                ORDER BY pg_catalog.lower(s.label), a.id LIMIT 5)) END)
           ORDER BY n.turn) FILTER (WHERE n.turn <= 50), '[]'::JSONB), pg_catalog.count(*) > 50
    INTO v_cases, v_more
    FROM (
      SELECT s.*, pg_catalog.row_number() OVER (ORDER BY t.stands_by DESC, s.id DESC) AS turn,
             s.cause = 'gift_not_counted' AND s.standing IN ('opened', 'changed')
               AND s.codes <> ARRAY['gift_before_start'] AND NOT EXISTS (
               SELECT 1 FROM private.field_account_integrity_state AS o
                WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = s.legal_entity_id
                  AND o.currency = s.currency AND o.cause = 'opening_differs'
                  AND o.standing <> 'cleared') AS repairable
        FROM private.field_account_integrity_state AS s
        JOIN private.field_account_integrity_scopes AS a USING (tenant_id, legal_entity_id, currency)
       CROSS JOIN LATERAL (
         SELECT CASE p_list WHEN 'open' THEN s.opened_at ELSE s.changed_at END AS stands_by) AS t
       WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = ANY (p_allowed)
         AND (s.standing = 'cleared') = (p_list = 'cleared')
         AND (p_before IS NULL OR (t.stands_by, s.id) < (v_before, p_before))
       ORDER BY t.stands_by DESC, s.id DESC LIMIT 51
    ) AS n;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'scopes', v_scopes, 'cases', v_cases, 'has_more', v_more);
END;
$$;

DO $functions$
DECLARE
  v_function REGPROCEDURE;
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    'private.field_account_further_faults(uuid, uuid, text)',
    'private.field_account_occurrence_fault(uuid, uuid)',
    'private.field_account_gift_scope(uuid, uuid, boolean)',
    'private.field_account_integrity_findings(uuid, uuid, text, boolean, xid8, jsonb)',
    'private.add_field_account_integrity_event(uuid, uuid, text, pg_snapshot, bigint, text[], date, text, uuid[], uuid, uuid, uuid, uuid)',
    'private.repair_field_account_integrity_case(uuid, uuid[], uuid, text, bigint, uuid, uuid, uuid, uuid)',
    'private.check_field_account_integrity(uuid, uuid, text)',
    'private.field_account_containment(uuid, uuid)',
    'private.field_account_integrity_objections(uuid, uuid, text)',
    'private.field_account_scope_has_started(uuid, uuid, text)',
    'private.staff_field_account_integrity(uuid, uuid[], text, uuid)'
  ]::REGPROCEDURE[] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_function);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_function);
  END LOOP;
END;
$functions$;

GRANT EXECUTE ON FUNCTION private.check_field_account_integrity(UUID, UUID, TEXT),
  private.repair_field_account_integrity_case(UUID, UUID[], UUID, TEXT, BIGINT, UUID, UUID, UUID, UUID),
  private.staff_field_account_integrity(UUID, UUID[], TEXT, UUID)
  TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_scope_has_started(UUID, UUID, TEXT) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.check_field_account_integrity(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM 1 FROM public.legal_entities AS e
   WHERE e.tenant_id = p_tenant_id AND e.id = p_legal_entity_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown_field_account_scope' USING ERRCODE = '42501';
  END IF;
  RETURN private.check_field_account_integrity(p_tenant_id, p_legal_entity_id, p_currency);
END;
$$;

CREATE FUNCTION tenant_guard.repair_due_field_account_integrity_case(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_case_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM 1 FROM public.legal_entities AS e
   WHERE e.tenant_id = p_tenant_id AND e.id = p_legal_entity_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown_field_account_scope' USING ERRCODE = '42501';
  END IF;
  RETURN private.repair_field_account_integrity_case(
    p_tenant_id, ARRAY[p_legal_entity_id], p_case_id, p_currency);
END;
$$;

CREATE FUNCTION tenant_guard.read_field_account_integrity(p_tenant_id UUID, p_list TEXT, p_before UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_integrity');
  IF (p_list IN ('open', 'cleared')) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid_field_account_integrity_list' USING ERRCODE = '22023';
  END IF;
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);
  IF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN private.staff_field_account_integrity(v_ctx.tenant_id, v_allowed, p_list, p_before);
END;
$$;

CREATE FUNCTION tenant_guard.repair_field_account_integrity_case(
  p_tenant_id UUID, p_case_id UUID, p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.repair_integrity');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF p_case_id IS NULL OR (p_expected_version BETWEEN 1 AND 9007199254740990) IS NOT TRUE
     OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_field_account_repair' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.repair_integrity');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);
  IF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_result := private.repair_field_account_integrity_case(v_ctx.tenant_id, v_allowed, p_case_id, NULL,
    p_expected_version, v_ctx.actor_id, v_ctx.assignment_id, p_command_id, p_correlation_id);

  IF v_result ->> 'outcome' = 'applied' THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_integrity_repaired',
            'field_account_integrity_case', p_case_id::TEXT, pg_catalog.jsonb_build_object(
              'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id,
              'correlation_id', p_correlation_id, 'version', v_result -> 'version'));
  END IF;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.check_field_account_integrity(UUID, UUID, TEXT),
  tenant_guard.repair_due_field_account_integrity_case(UUID, UUID, TEXT, UUID),
  tenant_guard.read_field_account_integrity(UUID, TEXT, UUID),
  tenant_guard.repair_field_account_integrity_case(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.check_field_account_integrity(UUID, UUID, TEXT),
  tenant_guard.repair_due_field_account_integrity_case(UUID, UUID, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_account_integrity(UUID, TEXT, UUID),
  tenant_guard.repair_field_account_integrity_case(UUID, UUID, BIGINT, UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- One scope of each organization in turn, so that a large one delays nobody.
CREATE FUNCTION public.due_field_account_integrity_checks(p_limit INTEGER)
RETURNS TABLE (legal_entity_id UUID, currency TEXT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET jit = off
AS $$
  SELECT due.legal_entity_id, due.currency
    FROM (
      SELECT a.legal_entity_id, a.currency, a.due_at, pg_catalog.row_number() OVER (
        PARTITION BY a.tenant_id ORDER BY a.due_at, a.legal_entity_id, a.currency
      ) AS turn
        FROM tenant_guard.field_account_integrity_anchors AS a
       WHERE a.due_at <= pg_catalog.statement_timestamp()
    ) AS due
   ORDER BY due.turn, due.due_at, due.legal_entity_id, due.currency
   LIMIT LEAST(100, GREATEST(0, p_limit));
$$;

CREATE FUNCTION public.check_field_account_integrity(p_legal_entity_id UUID, p_currency TEXT)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = '' SET statement_timeout = '50s'
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant_id
    FROM tenant_guard.field_account_integrity_anchors AS a
   WHERE a.legal_entity_id = p_legal_entity_id AND a.currency = p_currency;
  IF v_tenant_id IS NULL THEN RETURN NULL; END IF;
  RETURN tenant_guard.check_field_account_integrity(v_tenant_id, p_legal_entity_id, p_currency);
END;
$$;

CREATE FUNCTION public.repair_due_field_account_integrity_case(
  p_legal_entity_id UUID, p_currency TEXT, p_case_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant_id
    FROM tenant_guard.field_account_integrity_anchors AS a
   WHERE a.legal_entity_id = p_legal_entity_id AND a.currency = p_currency;
  IF v_tenant_id IS NULL THEN RETURN NULL; END IF;
  RETURN tenant_guard.repair_due_field_account_integrity_case(
    v_tenant_id, p_legal_entity_id, p_currency, p_case_id);
END;
$$;

ALTER FUNCTION public.due_field_account_integrity_checks(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.check_field_account_integrity(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION public.repair_due_field_account_integrity_case(UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.due_field_account_integrity_checks(INTEGER),
  public.check_field_account_integrity(UUID, TEXT),
  public.repair_due_field_account_integrity_case(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.due_field_account_integrity_checks(INTEGER),
  public.check_field_account_integrity(UUID, TEXT),
  public.repair_due_field_account_integrity_case(UUID, TEXT, UUID) TO service_role;

CREATE FUNCTION public.repair_field_account_integrity_case(
  p_tenant_id UUID, p_case_id UUID, p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.repair_field_account_integrity_case(
    p_tenant_id, p_case_id, p_expected_version, p_command_id, p_correlation_id);
$$;

CREATE FUNCTION public.read_field_account_integrity(p_tenant_id UUID, p_list TEXT, p_before UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_account_integrity(p_tenant_id, p_list, p_before);
$$;

ALTER FUNCTION public.read_field_account_integrity(UUID, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION public.repair_field_account_integrity_case(UUID, UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_integrity(UUID, TEXT, UUID),
  public.repair_field_account_integrity_case(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_integrity(UUID, TEXT, UUID),
  public.repair_field_account_integrity_case(UUID, UUID, BIGINT, UUID, UUID) TO authenticated;

-- Two lines more for finance staff, put into the text that is installed. Every other line
-- stays as this database has it, whatever landed before.
DO $capability$
DECLARE
  v_after CONSTANT TEXT := $old$      ('staff_finance', 'field_accounts.close_cycles'),
$old$;
  v_added CONSTANT TEXT := $new$      ('staff_finance', 'field_accounts.view_integrity'),
      ('staff_finance', 'field_accounts.repair_integrity'),
$new$;
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.strpos(v_text, '_integrity') > 0
     OR pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_after, ''))
        <> pg_catalog.length(v_after) THEN
    RAISE EXCEPTION 'Unexpected text of authz.assignment_capabilities';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_after, v_after || v_added);
END;
$capability$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
