-- EXPAND-EXCEPTION: private.field_account_late_sources exists already where 20270357366916 (AL-1148) is installed. That version lets only its owner run it, so the REVOKE here takes no right from anybody. issue=AL-1144
-- AL-1144, for the start (#1221), late facts (#1222) and the close (#1148).
--
-- 1. No posting is lost at the start of a Tenant, Legal Entity and currency. Until
--    now each posted row asked whether its entity had started in the snapshot of its
--    own statement. A gift, refund, dispute or correction that was being written
--    while the start committed got "no" and left nothing behind.
--    Now the first posted row takes a shared lock for its scope and keeps it until
--    its transaction ends. The start takes the same lock alone: it waits for the
--    postings that have written, and finds them. Whoever posts meanwhile does not
--    wait. It can't get the lock, so it queues its gift, and the existing worker
--    decides that gift when the start has committed or rolled back.
-- 2. The start sweeps what was recorded since its boundary: gifts, and changes of
--    older gifts. The sweep only queues. It counts nothing.
-- 3. What the opening of a gift lacks is a matter of single facts: its original lines
--    and its entries. private.field_account_late_sources(...) names them, and the list,
--    the pending number, the worker and the close (#1148) all ask it. A fact is late if
--    Giving recorded it since the boundary, or if its posting got "yes" and marked it on
--    the work list. The mark is needed because Giving dates an entry when its transaction
--    began. An entry that came too late for the opening can carry an older instant. For the
--    same reason each entry that Giving wrote after a late one is late too. So an opening
--    holds a gift as it stood before its first late entry.
-- 4. A gift from before the start stays needs_opening and counts for nothing, but its
--    late facts now show in the pending number of the accounts that they touch.
--    private.field_account_waiting_changes(...) lists them change by change, also one
--    that has no account yet. The published balance still shows one number and nothing else.
-- 5. An older gift leaves the work list once nothing of it waits: a changed name or
--    anonymity, a refund of the fee cover, a move inside one account, or a change of
--    money that counted for nobody by decision.
--
-- Order of a start, in one READ COMMITTED transaction:
--   private.hold_field_account_gifts(tenant, entity, currency)
--   the proof of the opening, then the row that private.field_accounts_started_at reads
--   private.queue_field_account_gifts_since_start(tenant, entity, currency)
--   the audit row and the commit
-- The hold forgets what a failed start left behind. So the opening must hold every row
-- that the proof can see, except a late one.
--
-- Lock order: field_accounts:<tenant>:<entity>, then the lock of the start. Giving
-- holds its gift lock (2681) and only ever tries the lock of the start, so it can't
-- close a circle. No table is locked and no other scope notices.
--
-- Locks of this file. The check and the new column on private.field_account_gift_work
-- take a short exclusive lock without a scan. 20270357366918 validates the check. The
-- table is empty wherever no entity has started. No replaced function changes its grants.
--
-- Recovery. One transaction. A second run stops at the first CREATE FUNCTION (42723)
-- and changes nothing. This check is true when the file has committed.
-- SELECT to_regprocedure('private.hold_field_account_gifts(uuid,uuid,text)') IS NOT NULL;
-- Down: rollback_20270357366917_al1144_gifts_at_the_start.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.field_account_start_lock(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS BIGINT
LANGUAGE sql IMMUTABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.hashtextextended('field_account_start:' || p_tenant_id::TEXT || ':'
    || p_legal_entity_id::TEXT || ':' || p_currency, 0);
$$;

-- A test payment counts only where the posting counts it.
CREATE FUNCTION private.field_account_test_payment(p_tenant_id UUID, p_binding_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant_id AND b.id = p_binding_id AND NOT b.livemode
  ) AND (private.environment_kind() IN ('disposable', 'shared')) IS NOT TRUE;
$$;

ALTER TABLE private.field_account_gift_work
  DROP CONSTRAINT field_account_gift_work_reason_check,
  ADD CONSTRAINT field_account_gift_work_reason_check CHECK (reason IN (
    'no_link', 'no_account_in_currency', 'needs_opening', 'link_busy', 'start_busy', 'error'
  )) NOT VALID,
  ADD COLUMN IF NOT EXISTS late_sources UUID[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN private.field_account_gift_work.late_sources IS
  'The gift or the entries whose posting found a start open or done. No opening holds them, whatever instant they carry (AL-1144).';

-- 20270357366916 (#1148) has a first version that knows no marks.
CREATE OR REPLACE FUNCTION private.field_account_late_sources(p_tenant_id UUID, p_gift_id UUID)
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

-- VOLATILE, so that the second question is asked in a snapshot taken after the
-- lock. The start releases its lock only once its commit can be seen. A posting
-- whose isolation level keeps an older snapshot can't see that commit and never
-- hears "no".
CREATE OR REPLACE FUNCTION private.field_accounts_have_started(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock_shared(
    private.field_account_start_lock(p_tenant_id, p_legal_entity_id, p_currency)
  ) THEN RETURN true; END IF;
  RETURN (private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency)).started_at IS NOT NULL
      OR pg_catalog.current_setting('transaction_isolation') <> 'read committed';
END;
$$;

COMMENT ON FUNCTION private.field_accounts_have_started(UUID, UUID, TEXT) IS
  'Asked for each row of a posted gift when it is written. No means: not started, and no start can commit before this posting ends. Yes means: started, or a start is open or can''t be ruled out, so the gift is queued (AL-1144).';

CREATE OR REPLACE FUNCTION private.field_accounts_have_started_for(p_tenant_id UUID, p_gift_id UUID)
RETURNS BOOLEAN
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id
       AND private.field_accounts_have_started(g.tenant_id, g.legal_entity_id, g.currency)
  );
$$;

-- The same locks that the replay takes. No means that a link is just being changed.
CREATE FUNCTION private.hold_field_account_gift_links(p_tenant_id UUID, p_gift_id UUID)
RETURNS BOOLEAN
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.bool_and(pg_catalog.pg_try_advisory_xact_lock_shared(
           pg_catalog.hashtextextended('field_support_source:' || t.id::TEXT, 0))), true)
    FROM (
      SELECT COALESCE(l.fund_id, l.missionary_id) AS id FROM public.posted_gift_lines AS l
       WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = p_gift_id AND NOT l.is_fee_cover
      UNION
      SELECT m.fund_id FROM public.posted_gift_successors AS m
       WHERE m.tenant_id = p_tenant_id AND m.posted_gift_id = p_gift_id AND m.action = 'fund_correction'
    ) AS t;
$$;

-- What decides runs in a savepoint, so a fault in it never stops Giving. Recording the
-- retry is outside. p_source_id is the gift or the entry that a posting has just written,
-- and NULL in a retry.
CREATE FUNCTION private.process_field_account_gift(
  p_tenant_id UUID, p_gift_id UUID, p_retry BOOLEAN, p_source_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  gift RECORD;
  problem TEXT;
  failure TEXT;
  checked TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  SELECT g.legal_entity_id, g.currency, g.payment_account_binding_id INTO gift
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id;

  IF private.field_account_test_payment(p_tenant_id, gift.payment_account_binding_id) THEN
    problem := 'test_payment';
  ELSIF NOT pg_catalog.pg_try_advisory_xact_lock_shared(
    private.field_account_start_lock(p_tenant_id, gift.legal_entity_id, gift.currency)
  ) THEN
    problem := 'start_busy';
  ELSE
    BEGIN
      problem := private.settle_field_account_gift(p_tenant_id, p_gift_id);
      -- An older snapshot can't tell whether a start has just committed or what a link says now.
      IF problem IN ('not_started', 'needs_opening')
         AND pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
        problem := 'start_busy';
      ELSIF problem = 'needs_opening'
         AND NOT private.hold_field_account_gift_links(p_tenant_id, p_gift_id) THEN
        problem := 'link_busy';
      END IF;
    EXCEPTION WHEN OTHERS THEN
      problem := 'error';
      failure := SQLSTATE;
    END;
  END IF;

  IF problem NOT IN ('not_started', 'test_payment') THEN
    INSERT INTO private.field_account_gift_work AS w
      (tenant_id, posted_gift_id, reason, last_error_code, attempted_at, next_attempt, late_sources)
    VALUES (p_tenant_id, p_gift_id, problem, failure, checked, checked,
      pg_catalog.array_remove(ARRAY[p_source_id], NULL))
    ON CONFLICT (posted_gift_id) DO UPDATE
      SET reason = EXCLUDED.reason, last_error_code = EXCLUDED.last_error_code,
          late_sources = w.late_sources || EXCLUDED.late_sources,
          attempts = w.attempts + p_retry::INTEGER, attempted_at = checked,
          -- A link can already have its timestamp but still be committing.
          -- Retry contention on the next scan, even if the link predates checked.
          -- Time alone never places a gift without a link or from before the
          -- start. A new link wakes it at once; the month is only a safety net.
          next_attempt = CASE WHEN NOT p_retry OR problem IN ('link_busy', 'start_busy') THEN checked
            WHEN problem IN ('no_link', 'needs_opening') THEN checked + INTERVAL '30 days'
            ELSE checked + LEAST(INTERVAL '1 day',
              INTERVAL '5 minutes' * pg_catalog.power(2, LEAST(w.attempts, 9))) END
    WHERE w.tenant_id = EXCLUDED.tenant_id;

    IF problem <> 'needs_opening' THEN RETURN problem; END IF;

    -- The list reads the row and its marks, so the row comes first. A change that is not
    -- on it can never count: each of its links is final and stands still here.
    BEGIN
      IF EXISTS (
        SELECT 1 FROM private.field_account_waiting_changes(p_tenant_id, p_gift_id)
      ) THEN RETURN problem; END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE private.field_account_gift_work AS w
         SET reason = 'error', last_error_code = SQLSTATE,
             next_attempt = LEAST(w.next_attempt, checked + INTERVAL '1 day')
       WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = p_gift_id;
      RETURN 'error';
    END;
    problem := NULL;
  END IF;

  DELETE FROM private.field_account_gift_work AS w
   WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = p_gift_id;
  RETURN COALESCE(problem, 'settled');
END;
$$;

CREATE OR REPLACE FUNCTION private.process_field_account_gift(p_tenant_id UUID, p_gift_id UUID, p_retry BOOLEAN)
RETURNS TEXT
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.process_field_account_gift(p_tenant_id, p_gift_id, p_retry, NULL);
$$;

-- Only a row that got "yes" comes here, so each marks itself and no other. A line has no
-- money of its own beside its gift, and a correction none beside its entries.
CREATE OR REPLACE FUNCTION private.field_account_after_giving()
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
  -- A late entry can need a mark of its own even after another trigger has
  -- seen the same counts. Skip it only when settlement already covered it.
  IF pg_catalog.strpos(v_seen, v_token) > 0 AND TG_TABLE_NAME <> 'posted_gifts'
     AND (TG_TABLE_NAME <> 'posted_gift_entries' OR EXISTS (
       SELECT 1 FROM private.field_account_coverage AS c
        WHERE c.tenant_id = NEW.tenant_id AND c.source_kind = 'entry' AND c.source_id = NEW.id
     )) THEN
    RETURN NULL;
  END IF;
  PERFORM private.process_field_account_gift(NEW.tenant_id, v_gift_id, false,
    CASE WHEN TG_TABLE_NAME IN ('posted_gifts', 'posted_gift_entries') THEN NEW.id END);
  IF pg_catalog.length(v_seen) > 32768 THEN
    v_seen := '';
  END IF;
  PERFORM pg_catalog.set_config('asym.field_account_settled', v_seen || v_token, true);
  RETURN NULL;
END;
$$;

-- What waits of a gift on the work list: its late facts that no occurrence counts, in the
-- order in which Giving wrote them. A refund can carry an older instant than the move
-- before it, and an occurrence for it is refused until the move is counted. One row for
-- each signed change of a line on an account, and one without an account for each fact
-- whose place is still open. Open means that nobody has linked its fund or worker, or that
-- the linked assignment has no account in the currency. Both can still change. What isn't
-- here never counts: the link at that instant says nobody, or both ends of a move have
-- one account. The coverage is what an occurrence for the change must cover.
CREATE FUNCTION private.field_account_waiting_changes(p_tenant_id UUID, p_gift_id UUID)
RETURNS TABLE (
  field_account_id UUID, posted_gift_line_id UUID, kind TEXT, amount_minor BIGINT,
  recorded_at TIMESTAMPTZ, coverage JSONB
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  WITH gift AS MATERIALIZED (
    SELECT g.tenant_id, g.id, g.legal_entity_id, g.currency, g.posted_at,
           ARRAY(SELECT private.field_account_late_sources(g.tenant_id, g.id)) AS late_ids
      FROM private.field_account_gift_work AS w
      JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
     WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = p_gift_id
  ), late AS MATERIALIZED (
    SELECT 'line' AS source_kind, l.id, l.id AS line_id, NULL::INTEGER AS entry_number, NULL::UUID AS successor_id,
           'gift' AS kind, l.amount AS minor, g.posted_at AS recorded_at
      FROM gift AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND l.id = ANY (g.late_ids)
    UNION ALL
    SELECT 'entry', e.id, e.posted_gift_line_id, COALESCE(e.entry_number, 0),
           CASE WHEN e.source_key <> m.id::TEXT || ':from' THEN m.id END,
           CASE WHEN m.action = 'fund_correction' THEN 'gift_moved'
                WHEN m.action = 'imported_void' OR e.entry_kind IN
                  ('refund_reversal', 'dispute_reversal', 'void', 'write_off') THEN 'gift_reversal'
                WHEN e.entry_kind IN ('refund_reinstatement', 'dispute_reinstatement') THEN 'gift_reinstated'
                WHEN e.entry_kind = 'correction_delta' THEN 'gift_correction' END,
           e.amount_delta_cents, GREATEST(g.posted_at, e.created_at, m.created_at)
      FROM gift AS g
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id AND e.id = ANY (g.late_ids)
      LEFT JOIN public.posted_gift_successors AS m
        ON m.tenant_id = e.tenant_id AND m.posted_gift_id = e.posted_gift_id
       AND m.id::TEXT = pg_catalog.split_part(e.source_key, ':', 1)
  ), waiting AS (
    SELECT c.account_id, c.line_id, c.kind, c.minor, s.recorded_at, c.coverage, s.entry_number
      FROM gift AS g
     CROSS JOIN LATERAL private.field_account_line_changes(g.tenant_id, g.id) AS c
      JOIN late AS s ON s.id = (c.coverage -> 0 ->> 'source_id')::UUID
    UNION ALL
    SELECT NULL, s.line_id, s.kind, s.minor, s.recorded_at, (
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'source_kind', f.source_kind, 'source_id', f.source_id, 'posted_gift_line_id', s.line_id))
               FROM (VALUES (s.source_kind, s.id), ('successor', s.successor_id)) AS f(source_kind, source_id)
              WHERE f.source_id IS NOT NULL
           ), s.entry_number
      FROM gift AS g
     CROSS JOIN late AS s
      JOIN public.posted_gift_lines AS l ON l.tenant_id = g.tenant_id AND l.id = s.line_id
      LEFT JOIN LATERAL (
        SELECT m.fund_id, m.created_at
          FROM public.posted_gift_successors AS m
          JOIN public.posted_gift_entries AS e
            ON e.tenant_id = m.tenant_id AND e.posted_gift_id = m.posted_gift_id
           AND e.entry_kind = 'correction_delta' AND e.source_key = m.id::TEXT || ':to'
         WHERE m.tenant_id = l.tenant_id AND m.posted_gift_id = l.posted_gift_id
           AND m.posted_gift_line_id = l.id AND m.action = 'fund_correction'
           AND COALESCE(e.entry_number, 0) <= s.entry_number
         ORDER BY m.revision DESC LIMIT 1
      ) AS moved ON true
      LEFT JOIN LATERAL private.field_support_target_link(
        g.tenant_id, CASE WHEN COALESCE(moved.fund_id, l.fund_id) IS NULL THEN 'missionary' ELSE 'fund' END,
        COALESCE(moved.fund_id, l.fund_id, l.missionary_id), COALESCE(moved.created_at, g.posted_at)
      ) AS link ON true
     WHERE (link.id IS NULL OR link.support_assignment_id IS NOT NULL)
       AND NOT EXISTS (
         SELECT 1 FROM private.field_accounts AS a
          WHERE a.tenant_id = g.tenant_id AND a.legal_entity_id = g.legal_entity_id
            AND a.support_assignment_id = link.support_assignment_id AND a.currency = g.currency
       ) AND NOT EXISTS (
         SELECT 1 FROM private.field_account_coverage AS c
          WHERE c.tenant_id = g.tenant_id AND c.source_kind = s.source_kind AND c.source_id = s.id
            AND c.posted_gift_line_id = s.line_id
       )
  )
  SELECT w.account_id, w.line_id, w.kind, w.minor, w.recorded_at, w.coverage
    FROM waiting AS w
   ORDER BY w.entry_number NULLS FIRST, w.line_id;
$$;

COMMENT ON FUNCTION private.field_account_waiting_changes(UUID, UUID) IS
  'Why a gift on the work list waits: each late change that no occurrence counts, in the order in which Giving wrote them, with its line, kind, signed amount, the instant Giving recorded it and the facts that an occurrence for it must cover. The account is empty while the fund or worker has no link yet or the assignment no account in the currency. A gift that this answers nothing for has nothing left to count (AL-1144, for #1222).';

-- Count a gift once wherever a signed effect is still missing, even when
-- the current holder is settled and the missing history nets to zero. A gift from
-- before the start counts too, on the accounts that its late facts touch.
-- Failed reconciliation can also leave a balance without a usable move.
-- Work through only the waiting gifts that this account or a target linked to
-- it ever touched: an organization can hold many thousands that nothing links.
-- Most of them never moved, and each line still counts where it was posted. This
-- statement looks up the late facts of those itself. It asks the list only about a gift
-- that moved or that has an old entry for the whole gift, because each call plans
-- several statements again (about 4 ms). The coverage of an entry is read as a value:
-- with old statistics the planner turned NOT EXISTS into a scan of every covered entry
-- for each gift.
-- Compiling this plan (jit) took longer than running it, so it stays off.
CREATE OR REPLACE FUNCTION private.field_account_live_balance(p_tenant_id UUID, p_field_account_id UUID)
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
            SELECT w.tenant_id, w.posted_gift_id, w.reason, g.posted_at,
                   ARRAY(SELECT private.field_account_late_sources(w.tenant_id, w.posted_gift_id)) AS late,
                   NOT EXISTS (
                     SELECT 1 FROM public.posted_gift_successors AS m
                      WHERE m.tenant_id = g.tenant_id AND m.posted_gift_id = g.id AND m.action = 'fund_correction'
                   ) AND NOT EXISTS (
                     SELECT 1 FROM public.posted_gift_entries AS e
                      WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id AND e.posted_gift_line_id IS NULL
                   ) AS in_place
              FROM private.field_account_gift_work AS w
              JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
             WHERE w.tenant_id = a.tenant_id AND g.legal_entity_id = a.legal_entity_id AND g.currency = a.currency
               AND w.posted_gift_id IN (SELECT t.posted_gift_id FROM touched AS t)
          )
          SELECT pg_catalog.count(*) FROM near AS w
           WHERE (CASE WHEN w.in_place THEN EXISTS (
               SELECT 1 FROM public.posted_gift_lines AS l
                CROSS JOIN LATERAL private.field_support_target_link(
                  l.tenant_id, CASE WHEN l.fund_id IS NULL THEN 'missionary' ELSE 'fund' END,
                  COALESCE(l.fund_id, l.missionary_id), w.posted_at
                ) AS link
                WHERE l.tenant_id = w.tenant_id AND l.posted_gift_id = w.posted_gift_id AND NOT l.is_fee_cover
                  AND link.support_assignment_id = a.support_assignment_id
                  AND ((l.id = ANY (w.late) AND NOT EXISTS (
                    SELECT 1 FROM private.field_account_coverage AS c
                     WHERE c.tenant_id = l.tenant_id AND c.source_kind = 'line' AND c.source_id = l.id
                       AND c.posted_gift_line_id = l.id
                  )) OR EXISTS (
                    SELECT 1 FROM public.posted_gift_entries AS e
                     WHERE e.tenant_id = l.tenant_id AND e.posted_gift_id = l.posted_gift_id
                       AND e.posted_gift_line_id = l.id AND e.id = ANY (w.late)
                       AND (
                         SELECT c.source_id FROM private.field_account_coverage AS c
                          WHERE c.tenant_id = e.tenant_id AND c.source_kind = 'entry' AND c.source_id = e.id
                            AND c.posted_gift_line_id = l.id
                       ) IS NULL))
             ) ELSE EXISTS (
               SELECT 1 FROM private.field_account_waiting_changes(w.tenant_id, w.posted_gift_id) AS c
                WHERE c.field_account_id = a.id
             ) END OR (w.reason IN ('error', 'link_busy') AND EXISTS (
               SELECT 1 FROM private.field_account_gift_targets(w.tenant_id, w.posted_gift_id) AS t
                 LEFT JOIN private.posted_gift_current_lines AS l
                   ON l.tenant_id = w.tenant_id AND l.posted_gift_id = w.posted_gift_id
                  AND l.posted_gift_line_id = t.line_id
                WHERE t.line_id = ANY (w.late)
                  AND (CASE WHEN t.account_id = a.id THEN l.effective_amount_cents ELSE 0 END)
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

-- Reads the lock itself, so a hold in a savepoint that was rolled back counts as none.
CREATE FUNCTION private.field_account_gifts_are_held(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS BOOLEAN
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_locks AS l
     WHERE l.locktype = 'advisory' AND l.pid = pg_catalog.pg_backend_pid()
       AND l.mode = 'ExclusiveLock' AND l.granted AND l.objsubid = 1
       AND ((l.classid::BIGINT << 32) | l.objid::BIGINT)
         = private.field_account_start_lock(p_tenant_id, p_legal_entity_id, p_currency)
  );
$$;

CREATE FUNCTION private.hold_field_account_gifts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS VOID
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id IS NOT NULL AND p_legal_entity_id IS NOT NULL AND p_currency ~ '^[a-z]{3}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_scope_invalid' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  -- A second hold must not forget what was marked during the first.
  IF private.field_account_gifts_are_held(p_tenant_id, p_legal_entity_id, p_currency) THEN RETURN; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_accounts:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(
    private.field_account_start_lock(p_tenant_id, p_legal_entity_id, p_currency));

  -- Before the first start this scope has only rows that a failed start left. Each posting
  -- behind them has ended, so the opening that is proved next holds it.
  DELETE FROM private.field_account_gift_work AS w
   USING public.posted_gifts AS g
   WHERE w.tenant_id = p_tenant_id AND g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
     AND g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
     AND (private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency)).started_at IS NULL;
END;
$$;

COMMENT ON FUNCTION private.hold_field_account_gifts(UUID, UUID, TEXT) IS
  'Step one of a start: links and postings of this Tenant, Legal Entity and currency stand still for the rest of the transaction. It waits for the postings that have written a row, then forgets what a failed start left on the work list. The caller sets lock_timeout; a timeout has changed nothing. Later postings commit without waiting and queue their gift. Only one that changes a gift whose row on the work list the start has just removed or written waits for its end (AL-1144).';

-- What was recorded since the boundary and committed before the hold ended has no other
-- trace. The instant of the gift, of its entry or of the correction decides, never the day.
CREATE FUNCTION private.queue_field_account_gifts_since_start(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS BIGINT
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  boundary TIMESTAMPTZ;
  checked TIMESTAMPTZ := pg_catalog.clock_timestamp();
  queued BIGINT;
BEGIN
  IF NOT private.field_account_gifts_are_held(p_tenant_id, p_legal_entity_id, p_currency) THEN
    RAISE EXCEPTION 'field_account_gifts_not_held' USING ERRCODE = '55000';
  END IF;
  SELECT s.started_at INTO boundary
    FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency) AS s;
  IF boundary IS NULL THEN
    RAISE EXCEPTION 'field_accounts_not_started' USING ERRCODE = '55000';
  END IF;

  INSERT INTO private.field_account_gift_work (tenant_id, posted_gift_id, reason, attempted_at, next_attempt)
  SELECT g.tenant_id, g.id, 'start_busy', checked, checked
    FROM (
      SELECT p.id FROM public.posted_gifts AS p
       WHERE p.tenant_id = p_tenant_id AND p.posted_at >= boundary
      UNION
      SELECT e.posted_gift_id FROM public.posted_gift_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.legal_entity_id = p_legal_entity_id
         AND e.currency = p_currency AND e.created_at >= boundary
      UNION
      SELECT m.posted_gift_id
        FROM public.posted_gift_successors AS m
        JOIN public.posted_gift_entries AS e
          ON e.tenant_id = m.tenant_id AND e.posted_gift_id = m.posted_gift_id
         AND pg_catalog.split_part(e.source_key, ':', 1) = m.id::TEXT
       WHERE m.tenant_id = p_tenant_id AND m.created_at >= boundary
    ) AS late
    JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = late.id
   WHERE g.legal_entity_id = p_legal_entity_id AND g.currency = p_currency
     AND NOT private.field_account_test_payment(g.tenant_id, g.payment_account_binding_id)
   ORDER BY g.id
  ON CONFLICT (posted_gift_id) DO NOTHING;
  GET DIAGNOSTICS queued = ROW_COUNT;
  RETURN queued;
END;
$$;

COMMENT ON FUNCTION private.queue_field_account_gifts_since_start(UUID, UUID, TEXT) IS
  'Last step of a start, after its row and before the audit: queue every gift that was posted or changed since the boundary, except test payments that don''t count here. It counts nothing and refuses without the hold. A gift that is queued already stays as it is. Returns how many it added (AL-1144).';

ALTER FUNCTION private.field_account_start_lock(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_start_lock(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_start_lock(UUID, UUID, TEXT) TO postgres;

ALTER FUNCTION private.field_account_test_payment(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_test_payment(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_test_payment(UUID, UUID) TO postgres;

ALTER FUNCTION private.field_account_late_sources(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_late_sources(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_late_sources(UUID, UUID) TO postgres;

ALTER FUNCTION private.hold_field_account_gift_links(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.hold_field_account_gift_links(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.hold_field_account_gift_links(UUID, UUID) TO postgres;

ALTER FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN, UUID) TO postgres;

ALTER FUNCTION private.field_account_waiting_changes(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_waiting_changes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_waiting_changes(UUID, UUID) TO postgres;

ALTER FUNCTION private.field_account_gifts_are_held(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_gifts_are_held(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_gifts_are_held(UUID, UUID, TEXT) TO postgres;

ALTER FUNCTION private.hold_field_account_gifts(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.hold_field_account_gifts(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.hold_field_account_gifts(UUID, UUID, TEXT) TO postgres;

ALTER FUNCTION private.queue_field_account_gifts_since_start(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.queue_field_account_gifts_since_start(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.queue_field_account_gifts_since_start(UUID, UUID, TEXT) TO postgres;

COMMIT;
