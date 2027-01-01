-- Undo AL-1144's gifts at the start: put back the five texts of
-- 20270357366785_al1144_live_balance.sql and drop the new functions. Do this only
-- while no start is planned: with these texts a gift that is posted during a start
-- is lost again, and a change of a gift from before it shows nowhere. No gift, balance
-- or place on the work list is lost here. The column late_sources stays, because nothing
-- else tells which rows came too late for an opening. The older texts don't read it, and
-- the migration takes it up again. Take the writer lock first, so that no commit can
-- leave a reason that the old check refuses.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.field_account_gift_work IN ACCESS EXCLUSIVE MODE;

-- A start that rolled back can leave rows of a scope that has not started. The old
-- worker would try them for ever.
DELETE FROM private.field_account_gift_work AS w
 USING public.posted_gifts AS g
 WHERE g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
   AND (private.field_accounts_started_at(g.tenant_id, g.legal_entity_id, g.currency)).started_at IS NULL;

-- The old worker retries link_busy at once, as this one does start_busy.
UPDATE private.field_account_gift_work SET reason = 'link_busy' WHERE reason = 'start_busy';

ALTER TABLE private.field_account_gift_work
  DROP CONSTRAINT field_account_gift_work_reason_check,
  ADD CONSTRAINT field_account_gift_work_reason_check CHECK (reason IN (
    'no_link', 'no_account_in_currency', 'needs_opening', 'link_busy', 'error'
  ));

CREATE OR REPLACE FUNCTION private.process_field_account_gift(p_tenant_id UUID, p_gift_id UUID, p_retry BOOLEAN)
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

CREATE OR REPLACE FUNCTION private.field_accounts_have_started(p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, p_currency)).started_at IS NOT NULL;
$$;

COMMENT ON FUNCTION private.field_accounts_have_started(UUID, UUID, TEXT) IS
  'Asked once for each row of a posted gift, when it is written. The Operational Cutover must hold off postings until its start is committed, or a gift posted meanwhile is missed (AL-1144).';

CREATE OR REPLACE FUNCTION private.field_accounts_have_started_for(p_tenant_id UUID, p_gift_id UUID)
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

DROP FUNCTION private.queue_field_account_gifts_since_start(UUID, UUID, TEXT);
DROP FUNCTION private.hold_field_account_gifts(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_gifts_are_held(UUID, UUID, TEXT);
DROP FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN, UUID);
DROP FUNCTION private.hold_field_account_gift_links(UUID, UUID);
DROP FUNCTION private.field_account_waiting_changes(UUID, UUID);

-- The close reads the late rows too and came with a first version of the function, in
-- 20270357366916_al1148_support_cycle_close.sql. It gets that text back. It takes a gift
-- whole when it can't tell the row, so the close still holds.
DO $late$
BEGIN
  IF pg_catalog.to_regclass('private.field_account_closes') IS NULL THEN
    DROP FUNCTION private.field_account_late_sources(UUID, UUID);
    RETURN;
  END IF;
  EXECUTE $close$
CREATE OR REPLACE FUNCTION private.field_account_late_sources(p_tenant_id UUID, p_gift_id UUID)
RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET jit = off SET enable_nestloop = on
AS $$
  WITH gift AS MATERIALIZED (
    SELECT g.id, g.posted_at, s.started_at
      FROM public.posted_gifts AS g
     CROSS JOIN LATERAL private.field_accounts_started_at(g.tenant_id, g.legal_entity_id, g.currency) AS s
     WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id
  ), entry AS MATERIALIZED (
    SELECT e.id
      FROM gift AS g
      JOIN public.posted_gift_entries AS e ON e.tenant_id = p_tenant_id AND e.posted_gift_id = g.id
      LEFT JOIN public.posted_gift_lines AS l ON l.tenant_id = e.tenant_id AND l.id = e.posted_gift_line_id
      LEFT JOIN public.posted_gift_successors AS m
        ON m.tenant_id = e.tenant_id AND m.posted_gift_id = e.posted_gift_id
       AND m.id::TEXT = pg_catalog.split_part(e.source_key, ':', 1)
     WHERE GREATEST(e.created_at, m.created_at) >= g.started_at AND l.is_fee_cover IS NOT TRUE
  )
  SELECT e.id FROM entry AS e
   UNION ALL
  SELECT g.id FROM gift AS g
   WHERE g.posted_at >= g.started_at OR (NOT EXISTS (SELECT 1 FROM entry) AND EXISTS (
     SELECT 1 FROM private.field_account_gift_work AS w
      WHERE w.tenant_id = p_tenant_id AND w.posted_gift_id = g.id
        AND w.reason NOT IN ('no_link', 'no_account_in_currency')));
$$;
$close$;
  COMMENT ON FUNCTION private.field_account_late_sources(UUID, UUID) IS
    'Which rows of a gift its opening does not hold: the ID of the gift when all of it came since the start, and the ID of every entry that did. Whether an occurrence counts them already is another question (AL-1144, AL-1148).';
END;
$late$;

DROP FUNCTION private.field_account_test_payment(UUID, UUID);
DROP FUNCTION private.field_account_start_lock(UUID, UUID, TEXT);

COMMIT;
