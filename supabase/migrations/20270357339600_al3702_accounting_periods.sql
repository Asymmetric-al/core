-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- AL-3702 (native fund accounting, task 3.1 and the reopening half of 3.5): the
-- monthly periods of Native books, the soft close and the reopening.
--
-- 1. The calendar is worked out, not stored: one period for each month from the
--    opening date that was approved, in fiscal years that begin with the first
--    month that was approved with it. Neither can change after the approval, so
--    every period exists from the start and nothing has to add the next year.
--    An entity whose books are elsewhere, or nowhere in Core, has none.
-- 2. private.accounting_period_changes: every close and every reopening, one
--    appended row that says who, when and why. A period nobody closed is open.
--    One line of numbers for each set of books puts all changes in order. A
--    trigger refuses, for every role, a row that skips a number, starts from a
--    state the period is not in, or names a day on which no period begins.
-- 3. private.native_period_state(...): what a period is now. The one place that
--    reads it.
-- 4. private.native_periods(...): the calendar through the end of this fiscal
--    year, with the state of each period, whether its close is out of date, and
--    why it can't be soft closed. The page and the command both read this.
--    A close is out of date when that period or an earlier one was reopened after
--    it. It stays so until the period is closed again in the same way. No further
--    period closes while an earlier one can be soft closed again; one that waits
--    for a new hard close holds nobody up.
-- 5. private.native_period_admission(...): the one question a posting asks about
--    its date: may this date take this kind of entry? It is asked once for each
--    entry. private.native_posting_admission (20270357275000) is asked once for
--    each line, about an account and a policy choice, so the two stay apart.
--    Nothing posts yet. Group 4 calls it.
-- 6. The state hard_closed exists, so that an entry can refuse it from the first
--    day. No command writes it. The slice that adds the hard close adds its own.
-- 7. Two human commands with their public wrappers. read_accounting_periods needs
--    accounting.view. change_accounting_period soft closes and reopens. It needs
--    accounting.manage_setup, which is the finance authority of the books
--    commands. Reopening a hard-closed period also needs a fresh identity proof,
--    as approving an opening does: both are among the four acts that need finance
--    authority. It returns to soft closed, unless the person also holds
--    accounting.open_closed_periods.
-- 8. authz.assignment_capabilities(uuid) gives accounting.adjust_closed_periods
--    to finance staff and tenant administrators (entries in a soft-closed period,
--    and letting a release in) and accounting.open_closed_periods to tenant
--    administrators. The body is that of 20270357270000 with these added.
--
-- Where an organization asks for two people, different people prepare and accept a
-- close. Soft closing prepares it and issues nothing final, so one person may do
-- it. The row keeps who did, and the hard close will compare that person.
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks. A change takes the locks of #3702's books commands in their order: tenant
-- row FOR SHARE, assignment FOR SHARE, then accounting_books:<tenant>. The question
-- of a posting takes accounting_books:<tenant> shared and holds it until the
-- posting commits, so a close waits for a posting that has asked, and a posting
-- that asks after a close sees it. Nothing in giving takes that lock. This file
-- takes SHARE ROW EXCLUSIVE on public.tenants and private.accounting_destinations
-- while the empty table is created. lock_timeout = '5s' stops rather than queue
-- behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run
-- stops at its first statement, CREATE TABLE private.accounting_period_changes,
-- with SQLSTATE 42P07 (duplicate_table) and changes nothing. Whether the file has
-- committed:
-- SELECT to_regclass('private.accounting_period_changes') IS NOT NULL;
-- Down: rollback_20270357339600_al3702_accounting_periods.sql, which refuses while
-- any row exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_period_changes (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  sequence BIGINT NOT NULL
    CONSTRAINT accounting_period_changes_sequence_check CHECK (sequence >= 1),
  period_start DATE NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  reason TEXT NOT NULL
    CONSTRAINT accounting_period_changes_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  changed_at TIMESTAMPTZ NOT NULL,
  changed_by UUID NOT NULL,
  changed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, native_preparation, sequence),
  CONSTRAINT accounting_period_changes_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_period_changes_state_check CHECK (
    (from_state, to_state) IN (
      ('open', 'soft_closed'),
      ('soft_closed', 'soft_closed'),
      ('soft_closed', 'hard_closed'),
      ('hard_closed', 'hard_closed'),
      ('hard_closed', 'soft_closed'),
      ('hard_closed', 'open'),
      ('soft_closed', 'open')
    )
  ),
  CONSTRAINT accounting_period_changes_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_period_changes OWNER TO postgres;
ALTER TABLE private.accounting_period_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_period_changes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_period_changes
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_period_changes TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_period_changes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_period_changes IS
  'Every close and reopening of a period of Native books, one appended row each. A period without a row is open (AL-3702).';

CREATE FUNCTION private.native_period_state(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_period_start DATE
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT c.to_state
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.legal_entity_id = p_legal_entity_id
       AND c.native_preparation = p_native_preparation
       AND c.period_start = p_period_start
     ORDER BY c.sequence DESC
     LIMIT 1
  ), 'open');
$$;

ALTER FUNCTION private.native_period_state(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_period_state(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_period_state(UUID, UUID, BIGINT, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.native_period_state(UUID, UUID, BIGINT, DATE) IS
  'What the period that begins on a day is now: open, soft_closed or hard_closed. It does not say whether the books have that period (AL-3702).';

CREATE FUNCTION private.guard_accounting_period_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.date_trunc('month', NEW.period_start)::DATE <> NEW.period_start
     OR NOT EXISTS (
       SELECT 1 FROM private.accounting_native_preparations AS p
        WHERE p.tenant_id = NEW.tenant_id
          AND p.legal_entity_id = NEW.legal_entity_id
          AND p.preparation = NEW.native_preparation
          AND p.opening_date <= NEW.period_start
     ) THEN
    RAISE EXCEPTION 'accounting_period_unknown'
      USING ERRCODE = '23514';
  ELSIF NEW.sequence <> 1 + (
    SELECT COALESCE(pg_catalog.max(c.sequence), 0)
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = NEW.tenant_id
       AND c.legal_entity_id = NEW.legal_entity_id
       AND c.native_preparation = NEW.native_preparation
  ) THEN
    RAISE EXCEPTION 'accounting_period_change_out_of_order'
      USING ERRCODE = '23514';
  ELSIF NEW.from_state <> private.native_period_state(
    NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation, NEW.period_start) THEN
    RAISE EXCEPTION 'accounting_period_state_differs'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.guard_accounting_period_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_accounting_period_change()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER accounting_period_changes_guard
  BEFORE INSERT ON private.accounting_period_changes
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_accounting_period_change();
ALTER TABLE private.accounting_period_changes
  ENABLE ALWAYS TRIGGER accounting_period_changes_guard;

CREATE TRIGGER accounting_period_changes_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_period_changes
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_period_changes
  ENABLE ALWAYS TRIGGER accounting_period_changes_no_mutate;

CREATE TRIGGER accounting_period_changes_no_truncate
  BEFORE TRUNCATE ON private.accounting_period_changes
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_period_changes
  ENABLE ALWAYS TRIGGER accounting_period_changes_no_truncate;

CREATE FUNCTION private.native_periods(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_today DATE
)
RETURNS TABLE (
  period_start DATE,
  period_end DATE,
  fiscal_year_start DATE,
  number_in_year INTEGER,
  state TEXT,
  out_of_date BOOLEAN,
  soft_close_refusal TEXT
)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH book AS (
    SELECT p.opening_date, p.fiscal_year_first_month
      FROM private.accounting_destinations AS d
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = d.tenant_id
       AND p.legal_entity_id = d.legal_entity_id
       AND p.preparation = d.native_preparation
     WHERE d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
       AND d.native_preparation = p_native_preparation
  ),
  month AS (
    SELECT m.starts,
           (EXTRACT(MONTH FROM m.starts)::INTEGER - b.fiscal_year_first_month + 12) % 12 AS place,
           (EXTRACT(MONTH FROM m.last_day)::INTEGER - b.fiscal_year_first_month + 12) % 12 AS last_place,
           m.last_day
      FROM book AS b
     CROSS JOIN LATERAL (
       SELECT s.starts::DATE AS starts, GREATEST(p_today, b.opening_date) AS last_day
         FROM pg_catalog.generate_series(
           b.opening_date::TIMESTAMP,
           GREATEST(p_today, b.opening_date) + INTERVAL '1 year',
           INTERVAL '1 month') AS s(starts)
     ) AS m
  ),
  change AS (
    SELECT c.sequence, c.period_start, c.to_state,
           c.to_state = 'open'
             OR (c.from_state = 'hard_closed' AND c.to_state = 'soft_closed') AS reopens
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.legal_entity_id = p_legal_entity_id
       AND c.native_preparation = p_native_preparation
  ),
  standing AS (
    SELECT m.starts, m.place,
           private.native_period_state(
             p_tenant_id, p_legal_entity_id, p_native_preparation, m.starts) AS state,
           closed.to_state AS closed_as,
           COALESCE(closed.sequence < (
             SELECT pg_catalog.max(r.sequence) FROM change AS r
              WHERE r.reopens AND r.period_start <= m.starts
           ), FALSE) AS out_of_date
      FROM month AS m
      LEFT JOIN LATERAL (
        SELECT c.sequence, c.to_state FROM change AS c
         WHERE c.period_start = m.starts AND NOT c.reopens
         ORDER BY c.sequence DESC
         LIMIT 1
      ) AS closed ON TRUE
     WHERE m.starts < pg_catalog.date_trunc('month', m.last_day::TIMESTAMP)
             + pg_catalog.make_interval(months => 12 - m.last_place)
  ),
  ordered AS (
    SELECT s.*,
           (s.starts::TIMESTAMP + INTERVAL '1 month' - INTERVAL '1 day')::DATE AS ends,
           pg_catalog.bool_or(s.state = 'open') OVER earlier AS earlier_open,
           pg_catalog.bool_or(s.out_of_date) OVER earlier AS earlier_out_of_date
      FROM standing AS s
    WINDOW earlier AS (
      ORDER BY s.starts ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
  ),
  ruled AS (
    SELECT r.*,
           pg_catalog.bool_or(
             r.state = 'soft_closed' AND r.closed_as = 'soft_closed'
               AND r.out_of_date AND r.earlier_out_of_date IS NOT TRUE
           ) OVER (
             ORDER BY r.starts ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
           ) AS earlier_closes_again
      FROM ordered AS r
  )
  SELECT o.starts, o.ends,
         (o.starts::TIMESTAMP - pg_catalog.make_interval(months => o.place))::DATE,
         o.place + 1, o.state, o.out_of_date,
         CASE
           WHEN o.state = 'hard_closed' THEN 'period_is_hard_closed'
           WHEN o.state = 'soft_closed'
                AND NOT (o.out_of_date AND o.closed_as = 'soft_closed')
             THEN 'period_is_soft_closed'
           WHEN o.ends >= p_today THEN 'period_not_over'
           WHEN o.earlier_open THEN 'earlier_period_open'
           WHEN CASE o.state WHEN 'open' THEN o.earlier_closes_again
                             ELSE o.earlier_out_of_date END
             THEN 'earlier_period_out_of_date'
         END
    FROM ruled AS o
   ORDER BY o.starts;
$$;

ALTER FUNCTION private.native_periods(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_periods(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_periods(UUID, UUID, BIGINT, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.native_periods(UUID, UUID, BIGINT, DATE) IS
  'The monthly periods of started Native books, from the opening through the end of the fiscal year of a day, with the state of each, whether its close is out of date, and why it can''t be soft closed (AL-3702).';

CREATE FUNCTION private.native_period_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry_date DATE,
  p_entry_kind TEXT,
  p_person tenant_guard.command_context,
  p_reason TEXT,
  OUT status TEXT,
  OUT native_preparation BIGINT,
  OUT period_start DATE,
  OUT period_state TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_books RECORD;
  v_opening DATE;
  v_permitted BOOLEAN;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_entry_date IS NULL
     OR NOT pg_catalog.isfinite(p_entry_date)
     OR (p_entry_kind IN ('ordinary', 'adjusting', 'reconciling', 'release')) IS NOT TRUE
     OR (p_person).tenant_id <> p_tenant_id THEN
    RAISE EXCEPTION 'native_period_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_books
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id);

  IF v_books.state <> 'native' THEN
    status := 'books_not_native';
    RETURN;
  END IF;

  native_preparation := v_books.native_preparation;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = v_books.native_preparation;

  IF p_entry_date < v_opening THEN
    status := 'before_opening';
    RETURN;
  END IF;

  period_start := pg_catalog.date_trunc('month', p_entry_date::TIMESTAMP)::DATE;
  period_state := private.native_period_state(
    p_tenant_id, p_legal_entity_id, v_books.native_preparation, period_start);
  v_permitted := COALESCE(
    'accounting.adjust_closed_periods'
      = ANY (authz.assignment_capabilities((p_person).assignment_id)), FALSE);

  status := CASE
    WHEN period_state = 'open' THEN 'admitted'
    WHEN period_state = 'hard_closed' THEN 'period_hard_closed'
    WHEN p_entry_kind = 'ordinary' THEN 'period_soft_closed'
    WHEN p_entry_kind = 'release' THEN
      CASE WHEN v_permitted THEN 'admitted' ELSE 'release_waits' END
    WHEN NOT v_permitted THEN 'permission_needed'
    WHEN (p_reason ~ '[^[:space:]]') IS NOT TRUE THEN 'reason_missing'
    ELSE 'admitted'
  END;
END;
$$;

ALTER FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT)
  TO tenant_guard;

COMMENT ON FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT) IS
  'What every posting to Native books asks once about its date: may this date take this kind of entry (ordinary, adjusting, reconciling or release)? p_person is the context of the person who posts it or lets a release in, and NULL when Core posts by itself. Held until the transaction ends, so no close overtakes the posting. It sets no limit on how far ahead the date lies. It checks that the person belongs to the organization, not that their assignment covers the legal entity: the caller resolves the entity first (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_periods(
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
  v_today DATE;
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

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'state', v_books.state,
      'today', v_today,
      'revision', (
        SELECT COALESCE(pg_catalog.max(c.sequence), 0)
          FROM private.accounting_period_changes AS c
         WHERE c.tenant_id = v_ctx.tenant_id
           AND c.legal_entity_id = v_entity
           AND c.native_preparation = v_books.native_preparation
      ),
      'two_people', EXISTS (
        SELECT 1 FROM public.contribution_approval_policies AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.ownership_mode = 'separation_of_duties'
      ),
      'may_open_fully', COALESCE(
        'accounting.open_closed_periods'
          = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
      'periods', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'period_start', p.period_start,
                   'period_end', p.period_end,
                   'fiscal_year_start', p.fiscal_year_start,
                   'number_in_year', p.number_in_year,
                   'state', p.state,
                   'out_of_date', p.out_of_date,
                   'soft_close_refusal', p.soft_close_refusal,
                   'changes', (
                     SELECT COALESCE(pg_catalog.jsonb_agg(
                              pg_catalog.jsonb_build_object(
                                'sequence', c.sequence,
                                'from_state', c.from_state,
                                'to_state', c.to_state,
                                'reason', c.reason,
                                'changed_at', c.changed_at,
                                'changed_by_name', NULLIF(
                                  private.profile_display_name(c.changed_by),
                                  c.changed_by::TEXT),
                                'command_id', c.command_id
                              ) ORDER BY c.sequence DESC), '[]'::JSONB)
                       FROM private.accounting_period_changes AS c
                      WHERE c.tenant_id = v_ctx.tenant_id
                        AND c.legal_entity_id = v_entity
                        AND c.native_preparation = v_books.native_preparation
                        AND c.period_start = p.period_start
                   )
                 ) ORDER BY p.period_start), '[]'::JSONB)
          FROM private.native_periods(
            v_ctx.tenant_id, v_entity, v_books.native_preparation, v_today) AS p
      )
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_periods(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_periods(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.change_accounting_period(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_action TEXT,
  p_period_start DATE,
  p_expected_revision BIGINT,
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
  v_books RECORD;
  v_period RECORD;
  v_from_hard_close BOOLEAN;
  v_change private.accounting_period_changes;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_period_start IS NULL
     OR (p_expected_revision >= 0) IS NOT TRUE
     OR (p_action IN ('soft_close', 'reopen_to_soft_closed', 'reopen_to_open')) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_period_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_change
    FROM private.accounting_period_changes AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.command_id = p_command_id;

  IF FOUND THEN
    IF (v_change.changed_by = v_ctx.actor_id
        AND v_change.legal_entity_id = v_entity
        AND v_change.period_start = p_period_start
        AND v_change.sequence = p_expected_revision + 1
        AND v_change.reason = v_reason
        AND CASE
              WHEN v_change.to_state = 'open' THEN 'reopen_to_open'
              WHEN v_change.to_state = 'soft_closed' AND v_change.from_state = 'hard_closed'
                THEN 'reopen_to_soft_closed'
              WHEN v_change.to_state = 'soft_closed' THEN 'soft_close'
            END = p_action) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'period_start', v_change.period_start,
      'revision', v_change.sequence
    );
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  ELSIF p_expected_revision <> (
    SELECT COALESCE(pg_catalog.max(c.sequence), 0)
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.legal_entity_id = v_entity
       AND c.native_preparation = v_books.native_preparation
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT p.* INTO v_period
    FROM private.native_periods(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, (
        SELECT (pg_catalog.clock_timestamp()
                AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
          FROM public.legal_entities AS le
         WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
      )) AS p
   WHERE p.period_start = p_period_start;

  v_from_hard_close := v_period.state = 'hard_closed'
    OR (v_period.state = 'soft_closed' AND (
      SELECT c.from_state
        FROM private.accounting_period_changes AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.legal_entity_id = v_entity
         AND c.native_preparation = v_books.native_preparation
         AND c.period_start = p_period_start
       ORDER BY c.sequence DESC
       LIMIT 1
    ) = 'hard_closed');

  v_problem := CASE
    WHEN v_period.period_start IS NULL THEN 'period_unknown'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN p_action = 'soft_close' THEN v_period.soft_close_refusal
    WHEN v_period.state = 'open' THEN 'period_is_open'
    WHEN p_action = 'reopen_to_soft_closed' AND v_period.state = 'soft_closed'
      THEN 'period_is_soft_closed'
    WHEN p_action = 'reopen_to_open' AND v_from_hard_close
         AND ('accounting.open_closed_periods'
                = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
      THEN 'full_opening_not_allowed'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  IF v_from_hard_close THEN
    PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  END IF;

  INSERT INTO private.accounting_period_changes (
    tenant_id, legal_entity_id, native_preparation, sequence, period_start, from_state,
    to_state, reason, changed_at, changed_by, changed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_expected_revision + 1,
    p_period_start, v_period.state,
    CASE p_action WHEN 'reopen_to_open' THEN 'open' ELSE 'soft_closed' END,
    v_reason, pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  RETURNING * INTO v_change;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE p_action WHEN 'soft_close' THEN 'accounting_period_soft_closed'
      ELSE 'accounting_period_reopened' END,
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'native_preparation', v_change.native_preparation,
      'period_start', v_change.period_start,
      'from_state', v_change.from_state,
      'to_state', v_change.to_state,
      'revision', v_change.sequence,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'period_start', v_change.period_start,
    'revision', v_change.sequence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_periods(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_periods(
    p_tenant_id, p_legal_entity_id
  );
$$;

ALTER FUNCTION public.read_accounting_periods(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_periods(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_periods(UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.change_accounting_period(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_action TEXT,
  p_period_start DATE,
  p_expected_revision BIGINT,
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
  SELECT tenant_guard.change_accounting_period(
    p_tenant_id, p_legal_entity_id, p_action, p_period_start, p_expected_revision, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'accounting.adjust_closed_periods'),
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'accounting.view'),
      ('tenant_administration', 'accounting.manage_setup'),
      ('tenant_administration', 'accounting.confirm_policy'),
      ('tenant_administration', 'accounting.adjust_closed_periods'),
      ('tenant_administration', 'accounting.open_closed_periods'),
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'workspace_resources.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

      ('missionary_partners', 'partners.add')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2910 leaves eve.manage with no holder; AL-2681 retires '
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, AL-1136 adds '
  'field_accounts.view_assignments and field_accounts.manage_assignments to the '
  'same two, AL-2145 adds workspace_resources.manage to tenant administrators, '
  'and AL-3702 adds accounting.adjust_closed_periods to finance staff and '
  'tenant administrators and accounting.open_closed_periods to tenant '
  'administrators).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
