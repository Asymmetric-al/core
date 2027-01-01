-- LOCK-REVIEWED: issue=AL-3702 The constraint trigger on private.accounting_period_changes takes SHARE ROW EXCLUSIVE on it for a moment. No entity can have books in Asym yet, so it is empty and nobody waits.
-- AL-3702 for books in Asym (native fund accounting, tasks 3.1 to 3.3): a month closes for good.
-- Finance sees one list of what is unfinished, confirms what Asym can't see, and closes the
-- month. Afterwards nothing goes into it until a person reopens it.
--
-- 1. private.accounting_close_reasons() is the one list of what can keep a month from closing:
--    21 reasons in the order a person works through them. private.accounting_close_findings(...)
--    asks the function of each by its name. The page and the close both use it, and nothing else
--    decides.
-- 2. Every reason has a function of its own with the same arguments and the same answer: clear,
--    open or not_built, with a count, an amount in cents and at most 20 references that name no
--    person. not_built keeps the month open. A later slice replaces its own function and nothing
--    here. private.close_payouts(...) comes from 20270357366861. Bank accounts follow in 20270357366865.
-- 3. A gift counts from the moment Giving posted it, by its date, until a release booked it. So a
--    gift that commits after the close is found by the next month, which asks for the month or
--    earlier. Left out on evidence are only gifts that the opening holds, that another system
--    keeps, that are the provider's test money, and voids of gifts that were never released. A
--    gift that staff still hold in intake is a notice and no reason.
-- 4. private.close_releases_due(...) asks what a person could still release for the month on its
--    last day. private.native_releases_due(...) answers for today and the whole future, so it
--    can't be asked about a month that is over. A review of a person takes an item out. A
--    purchase that may not be in service yet is no reason: it is counted in the sentence the
--    person confirms.
-- 5. private.accounting_close_view(...) is everything the person sees, in one statement and so
--    of one moment. The close builds it again under its locks and answers stale when its digest
--    differs from the one that was confirmed. The functions in it are STABLE; the helpers that
--    are VOLATILE read only what the locks of the close hold still.
-- 6. The person confirms six things, each by its own box. For organization cards they choose the
--    liability accounts that are cards, because Asym can't tell. The sentence with the balance
--    is compared word for word.
-- 7. private.accounting_closes keeps a record of each close: what was seen and confirmed, the
--    accounts and Funds as they were called (a Fund of one missionary without its name), and a
--    digest of the entries of the month, chained to the month before and to the approved opening
--    in the first month. Two deferred triggers let no hard close commit without its record and
--    no record without its close, for every role. private.native_book_faults(...) reports a
--    record that no longer agrees as period_change_differs.
-- 8. Where the organization asks for two people, or the debits of the month are above its
--    amount, the person who closes isn't the one who last soft closed or reopened the month.
-- 9. A year needs no act of its own: it is closed when its twelve months are.
-- 10. Both report commands also answer with the number of the last change of a month, so an
--    open page notices a reopening.
--
-- Not here: bank accounts, accepted exceptions and the year end (20270357366865), the record
-- outside the database (16.5), late facts booked openly (3.5).
--
-- Locks. The order is the agreed one: the tenant, the assignment, accounting_books exclusive, the
-- approval policy (2896) shared, accounting_policy shared, accounting_mapping shared. Reading the
-- list takes accounting_books shared. The rows of Giving are read without a lock, and Giving never
-- waits for a close.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and can
-- run again as it is. After a run that committed, a second run stops at CREATE TABLE
-- private.accounting_closes with SQLSTATE 42P07 (duplicate_table) and changes nothing. Whether
-- the file has committed:
-- SELECT to_regclass('private.accounting_closes') IS NOT NULL;
-- Down: rollback_20270357366864_al3702_hard_close.sql, which refuses while a hard close exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_period_changes IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_period_changes WHERE to_state = 'hard_closed') THEN
    RAISE EXCEPTION 'a month is hard closed without the record that this migration adds; repair it first'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE TABLE private.accounting_closes (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  sequence BIGINT NOT NULL,
  period_start DATE NOT NULL,
  entry_count BIGINT NOT NULL
    CONSTRAINT accounting_closes_count_check CHECK (entry_count >= 0),
  entries_sha256 TEXT NOT NULL,
  chain_sha256 TEXT NOT NULL,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, native_preparation, sequence),
  CONSTRAINT accounting_closes_digest_check CHECK (
    entries_sha256 ~ '^[0-9a-f]{64}$'
    AND chain_sha256 ~ '^[0-9a-f]{64}$'
    AND content_sha256 = pg_catalog.encode(pg_catalog.sha256(
      pg_catalog.convert_to(content, 'UTF8')), 'hex')),
  CONSTRAINT accounting_closes_change_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation, sequence)
    REFERENCES private.accounting_period_changes
      (tenant_id, legal_entity_id, native_preparation, sequence) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_closes OWNER TO postgres;
ALTER TABLE private.accounting_closes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_closes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_closes
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_closes TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_closes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_closes IS
  'What a person confirmed when they closed a month of Native books for good, one appended row for each hard close, and the digest that ties the entries of the month to those of the month before (AL-3702).';

CREATE TRIGGER accounting_closes_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_closes
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_closes_no_truncate
  BEFORE TRUNCATE ON private.accounting_closes
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_closes ENABLE ALWAYS TRIGGER accounting_closes_no_mutate;
ALTER TABLE private.accounting_closes ENABLE ALWAYS TRIGGER accounting_closes_no_truncate;

CREATE FUNCTION private.accounting_close_reasons()
RETURNS TABLE (place INTEGER, code TEXT, area TEXT, applies TEXT)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES
    (1, 'period', 'close_period', 'every_month'),
    (2, 'earlier_periods', 'close_earlier_periods', 'every_month'),
    (3, 'books_check', 'close_books_check', 'every_month'),
    (4, 'gifts', 'close_gifts', 'every_month'),
    (5, 'gift_changes', 'close_gift_changes', 'every_month'),
    (6, 'provider_messages', 'close_provider_messages', 'every_month'),
    (7, 'payouts', 'close_payouts', 'every_month'),
    (8, 'due_releases', 'close_due_releases', 'every_month'),
    (9, 'restrictions_short', 'close_restrictions_short', 'every_month'),
    (10, 'released_too_much', 'close_released_too_much', 'every_month'),
    (11, 'expenses', 'close_expenses', 'every_month'),
    (12, 'shared_costs', 'close_shared_costs', 'every_month'),
    (13, 'subledgers', 'close_subledgers', 'every_month'),
    (14, 'ended_disputes', 'close_ended_disputes', 'every_month'),
    (15, 'bank_accounts', 'close_bank_accounts', 'months_within_the_year'),
    (16, 'bank_accounts_at_year_end', 'close_bank_accounts', 'last_month_of_the_year'),
    (17, 'card_debt', NULL, 'every_month'),
    (18, 'designations', 'close_designations', 'every_month'),
    (19, 'attestation', NULL, 'every_month'),
    (20, 'outside_record', 'close_outside_record', 'every_month'),
    (21, 'errors', 'close_errors', 'every_month');
$$;

ALTER FUNCTION private.accounting_close_reasons() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_reasons()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_reasons() TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_reasons() IS
  'The reasons that can keep a month from closing for good, in the order a person works through them. area is the function of schema private that answers; a reason without one is answered by the person who closes (AL-3702).';

CREATE FUNCTION private.close_period(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN w.why IS NULL THEN 'clear' ELSE 'open' END,
         CASE WHEN w.why IS NULL THEN 0 ELSE 1 END::BIGINT,
         NULL::BIGINT,
         CASE WHEN w.why IS NULL THEN '[]'::JSONB
           ELSE pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
             'kind', 'period', 'id', p_month, 'why', w.why)) END
    FROM public.legal_entities AS le
   CROSS JOIN LATERAL (
     SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE AS today
   ) AS d
    LEFT JOIN LATERAL private.native_periods(
      p_tenant_id, p_legal_entity_id, p_native_preparation, d.today) AS p
      ON p.period_start = p_month
   CROSS JOIN LATERAL (
     SELECT CASE
              WHEN p.period_start IS NULL THEN 'period_unknown'
              WHEN p.period_end >= d.today THEN 'period_not_over'
              WHEN p.state = 'open' THEN 'period_is_open'
              WHEN p.state = 'hard_closed' AND NOT p.out_of_date THEN 'period_is_hard_closed'
            END AS why
   ) AS w
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
$$;

ALTER FUNCTION private.close_period(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_period(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_period(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_period(UUID, UUID, BIGINT, DATE) IS
  'Whether a month is over and soft closed, or hard closed and out of date (AL-3702).';

CREATE FUNCTION private.close_earlier_periods(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         NULL::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'period', 'id', p.period_start, 'state', p.state,
             'out_of_date', p.out_of_date)
           ORDER BY p.period_start) FILTER (WHERE p.place <= 20), '[]'::JSONB)
    FROM (
      SELECT n.period_start, n.state, n.out_of_date,
             pg_catalog.row_number() OVER (ORDER BY n.period_start) AS place
        FROM public.legal_entities AS le
       CROSS JOIN LATERAL private.native_periods(
         p_tenant_id, p_legal_entity_id, p_native_preparation,
         (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE) AS n
       WHERE le.tenant_id = p_tenant_id
         AND le.id = p_legal_entity_id
         AND n.period_start < p_month
         AND (n.state <> 'hard_closed' OR n.out_of_date)
    ) AS p;
$$;

ALTER FUNCTION private.close_earlier_periods(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_earlier_periods(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_earlier_periods(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_earlier_periods(UUID, UUID, BIGINT, DATE) IS
  'The earlier months of these books that are not hard closed or whose close is out of date (AL-3702).';

CREATE FUNCTION private.close_books_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN h.hold IS NULL THEN 'clear' ELSE 'open' END,
         CASE WHEN h.hold IS NULL THEN 0 ELSE 1 END::BIGINT,
         NULL::BIGINT,
         CASE WHEN h.hold IS NULL THEN '[]'::JSONB
           ELSE pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
             'kind', 'book_check', 'id', h.hold)) END
    FROM private.native_books_hold(
      p_tenant_id, p_legal_entity_id, p_native_preparation) AS h(hold);
$$;

ALTER FUNCTION private.close_books_check(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_books_check(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_books_check(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_books_check(UUID, UUID, BIGINT, DATE) IS
  'Whether these books wait for the check after a restore (AL-3702).';

CREATE FUNCTION private.close_gifts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count ALIAS FOR $6;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  WITH opening AS (
    SELECT p.opening_date, d.decided_at
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
       AND d.outcome = 'approved'
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  ), gift AS MATERIALIZED (
    SELECT g.id, g.gift_date, g.amount, g.currency,
           pg_catalog.row_number() OVER (ORDER BY g.gift_date, g.id) AS place
      FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.gift_date < (p_month + INTERVAL '1 month')::DATE
       AND NOT EXISTS (
         SELECT 1 FROM opening AS o
          WHERE g.gift_date < o.opening_date AND g.created_at < o.decided_at)
       AND NOT g.recorded_outside_asym
       AND (b.livemode IS NOT FALSE
            OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS i
          WHERE i.tenant_id = g.tenant_id
            AND i.posted_gift_id = g.id)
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
  )
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         CASE WHEN pg_catalog.bool_and(g.currency = 'usd') THEN pg_catalog.sum(g.amount) END,
         COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'kind', 'gift', 'id', f.id, 'date', f.gift_date, 'amount', f.amount,
                      'currency', f.currency, 'state', k.kind)
                    ORDER BY f.place)
             FROM gift AS f
            CROSS JOIN LATERAL private.accounting_gift_kind(p_tenant_id, f.id) AS k
            WHERE f.place <= 20), '[]'::JSONB)
    INTO state, v_count, amount, items
    FROM gift AS g;
END;
$$;

ALTER FUNCTION private.close_gifts(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_gifts(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_gifts(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_gifts(UUID, UUID, BIGINT, DATE) IS
  'The gifts Giving has posted, dated in a month or earlier, that no release has brought into the books. What the opening holds, what was recorded outside Asym, test payments and voided gifts are left out (AL-3702).';

CREATE FUNCTION private.accounting_dispute_steps_not_booked(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT
)
RETURNS TABLE (
  gift_dispute_id UUID, step INTEGER, kind TEXT, happened_on DATE, amount BIGINT, donation_id UUID,
  posted_gift_id UUID
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH books AS MATERIALIZED (
    SELECT p.opening_date, d.decided_at, COALESCE(d.tax_time_zone, 'UTC') AS zone
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  )
      SELECT s.gift_dispute_id, s.step, s.kind,
             (s.happened_at AT TIME ZONE o.zone)::DATE,
             CASE WHEN s.kind IN ('lost', 'lost_more', 'won_after_loss') THEN COALESCE(w.amount, 0)
                  ELSE s.gift_cents END,
             d.donation_id, g.id
        FROM books AS o
        JOIN private.effective_gift_dispute_steps AS s ON s.tenant_id = p_tenant_id
        JOIN public.gift_disputes AS d
          ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
        JOIN public.posted_gifts AS g
          ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
        LEFT JOIN private.gift_dispute_steps AS b
          ON b.tenant_id = s.tenant_id
         AND b.gift_dispute_id = s.gift_dispute_id
         AND b.step = s.step - 1
        LEFT JOIN LATERAL (
          SELECT pg_catalog.min(l.created_at) AS written_at,
                 pg_catalog.abs(pg_catalog.sum(l.amount_delta_cents))::BIGINT AS amount
            FROM public.posted_gift_entries AS l
           WHERE l.tenant_id = s.tenant_id
             AND l.posted_gift_id = g.id
             AND l.entry_kind = CASE s.kind WHEN 'lost' THEN 'dispute_reversal'
                                  WHEN 'lost_more' THEN 'dispute_reversal'
                                  WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
             AND pg_catalog.split_part(l.source_key, '/', 1) = d.dispute_id
             -- A later take names its step between the dispute and the line.
             AND CASE s.kind
                   WHEN 'lost' THEN pg_catalog.split_part(l.source_key, '/', 3) = ''
                   WHEN 'lost_more' THEN pg_catalog.split_part(l.source_key, '/', 3) <> ''
                     AND pg_catalog.split_part(l.source_key, '/', 2) = s.step::TEXT
                   ELSE TRUE END
        ) AS w ON true
       WHERE g.legal_entity_id = p_legal_entity_id
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = s.tenant_id
              AND i.gift_dispute_id = s.gift_dispute_id
              AND i.source_revision = s.step)
         AND CASE WHEN w.written_at IS NOT NULL THEN
                 s.kind IN ('lost', 'lost_more') OR b.kind IN ('lost', 'lost_more')
               WHEN s.kind = 'lost' THEN
                 b.kind = 'opened' AND b.gift_cents > 0 AND b.line_shares IS NOT NULL
               ELSE s.kind NOT IN ('won_after_loss', 'lost_more') AND s.gift_cents > 0 AND s.line_shares IS NOT NULL
             END
         AND NOT (GREATEST(w.written_at, s.recorded_at) < o.decided_at
                  AND (s.happened_at AT TIME ZONE o.zone)::DATE < o.opening_date);
$function$;

REVOKE ALL ON FUNCTION private.accounting_dispute_steps_not_booked(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_dispute_steps_not_booked(UUID, UUID, BIGINT) IS
  'Dispute steps still to be booked under the rules of accounting_posted_gifts_changed. A later loss takes only its own part (AL-3702).';

CREATE FUNCTION private.close_gift_changes(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count ALIAS FOR $6;
  v_opening DATE;
  v_approved TIMESTAMPTZ;
  v_zone TEXT;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.opening_date, d.decided_at, d.tax_time_zone
    INTO v_opening, v_approved, v_zone
    FROM private.accounting_native_preparations AS p
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved'
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation;

  SELECT CASE WHEN c.found = 0 THEN 'clear' ELSE 'open' END, c.found, NULL::BIGINT,
         CASE WHEN c.found = 0 THEN '[]'::JSONB ELSE COALESCE((
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'kind', 'gift_change', 'id', w.id, 'date', w.gift_date, 'what', w.what)
                    ORDER BY w.gift_date, w.id)
             FROM (
               SELECT DISTINCT ON (g.gift_date, g.id) g.id, g.gift_date, h.what
                 FROM (
                   SELECT l.posted_gift_id AS id, 'refund' AS what
                     FROM public.posted_gift_entries AS l
                    WHERE l.tenant_id = p_tenant_id
                      AND l.legal_entity_id = p_legal_entity_id
                      AND l.entry_kind IN ('refund_reversal', 'refund_reinstatement')
                      AND NOT EXISTS (
                        SELECT 1 FROM private.accounting_posting_intents AS b
                         WHERE b.tenant_id = l.tenant_id
                           AND b.posted_gift_id = l.posted_gift_id
                           AND b.source_fact_id = private.accounting_refund_fact_id(
                             l.posted_gift_id, l.source_key, l.entry_kind))
                      AND NOT (l.created_at < v_approved
                               AND (private.gift_change_happened_at(l) AT TIME ZONE v_zone)::DATE < v_opening)
                    GROUP BY l.posted_gift_id
                   HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
                    UNION ALL
                   SELECT s.posted_gift_id, 'dispute'
                     FROM private.accounting_dispute_steps_not_booked(
                            p_tenant_id, p_legal_entity_id, p_native_preparation) AS s
                    UNION ALL
                   -- A loss that has no kept step. The list can't show it, but it lowered its gift.
                   SELECT l.posted_gift_id, 'dispute'
                     FROM public.posted_gift_entries AS l
                     JOIN public.posted_gifts AS g
                       ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
                    WHERE l.tenant_id = p_tenant_id
                      AND l.legal_entity_id = p_legal_entity_id
                      AND l.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')
                      AND NOT EXISTS (
                        SELECT 1
                          FROM public.gift_disputes AS d
                          JOIN private.gift_dispute_steps AS s
                            ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id AND s.kind = 'lost'
                         WHERE d.tenant_id = l.tenant_id
                           AND d.donation_id = g.donation_id
                           AND d.dispute_id = pg_catalog.split_part(l.source_key, '/', 1))
                      AND NOT (l.created_at < v_approved
                               AND (private.gift_change_happened_at(l) AT TIME ZONE v_zone)::DATE < v_opening)
                    GROUP BY l.posted_gift_id
                   HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
                    UNION ALL
                   SELECT l.posted_gift_id,
                          CASE WHEN pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off'))
                                 THEN 'void'
                               ELSE 'correction' END
                     FROM public.posted_gift_entries AS l
                    WHERE l.tenant_id = p_tenant_id
                      AND l.legal_entity_id = p_legal_entity_id
                    GROUP BY l.posted_gift_id
                   HAVING pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
                    UNION ALL
                   SELECT s.posted_gift_id, 'correction'
                     FROM public.posted_gift_successors AS s
                    WHERE s.tenant_id = p_tenant_id AND s.action <> 'anonymity_correction'
                    UNION ALL
                   SELECT f.posted_gift_id, 'correction'
                     FROM public.contribution_dating_facts AS f
                    WHERE f.tenant_id = p_tenant_id AND f.revision > 1
                 ) AS h
                 JOIN public.posted_gifts AS g
                   ON g.tenant_id = p_tenant_id AND g.id = h.id
                 LEFT JOIN public.payment_account_bindings AS b
                   ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
                WHERE g.legal_entity_id = p_legal_entity_id
                  AND NOT g.recorded_outside_asym
                  AND (b.livemode IS NOT FALSE
                       OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
                  AND ((h.what IN ('refund', 'dispute') AND g.gift_date < v_opening) OR EXISTS (
                    SELECT 1
                      FROM private.accounting_posting_intents AS i
                      JOIN private.accounting_entries AS e
                        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
                     WHERE i.tenant_id = p_tenant_id
                       AND i.posted_gift_id = g.id
                       AND i.source_event = 'gift_posted'
                       AND e.legal_entity_id = p_legal_entity_id
                       AND e.native_preparation = p_native_preparation
                       AND e.entry_date < (p_month + INTERVAL '1 month')::DATE))
                GROUP BY g.id, g.gift_date, h.what
                ORDER BY g.gift_date, g.id, h.what
                LIMIT 20
             ) AS w), '[]'::JSONB) END
    INTO state, v_count, amount, items
    FROM private.accounting_posted_gifts_changed(
      p_tenant_id, p_legal_entity_id, p_native_preparation,
      (p_month + INTERVAL '1 month')::DATE) AS c(found);
END;
$$;

ALTER FUNCTION private.close_gift_changes(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_gift_changes(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_gift_changes(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_gift_changes(UUID, UUID, BIGINT, DATE) IS
  'The gifts of the books whose refund, dispute, correction or void the books do not hold. private.accounting_posted_gifts_changed counts them, so what a later change books leaves the count there; the list names at most 20 (AL-3702).';

CREATE FUNCTION private.close_provider_messages(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         NULL::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'provider_message', 'id', u.donation_id, 'date', u.told_on, 'what', u.kind)
           ORDER BY u.place) FILTER (WHERE u.place <= 20), '[]'::JSONB)
    FROM (
      SELECT c.donation_id, c.told_on, c.kind,
             pg_catalog.row_number() OVER (
               ORDER BY c.told_on NULLS FIRST, c.donation_id, c.kind) AS place
        FROM private.accounting_gift_changes_unfinished(
          p_tenant_id, p_legal_entity_id, NULL, NULL) AS c
       WHERE (c.told_on IS NULL OR c.told_on < (p_month + INTERVAL '1 month')::DATE)
         AND NOT (c.gave_up AND COALESCE(
           c.ended_on < (p_month + INTERVAL '1 month')::DATE, FALSE))
    ) AS u;
$$;

ALTER FUNCTION private.close_provider_messages(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_provider_messages(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_provider_messages(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_provider_messages(UUID, UUID, BIGINT, DATE) IS
  'What the payment provider said of a refund or a dispute, by the end of a month or on a day nobody knows, that Giving could not record (AL-3702).';

CREATE FUNCTION private.close_ended_disputes(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_month DATE,
  OUT state TEXT, OUT found BIGINT, OUT amount BIGINT, OUT items JSONB
)
RETURNS RECORD
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count ALIAS FOR $6;
  v_end DATE := (p_month + INTERVAL '1 month')::DATE;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  WITH waiting AS (
    SELECT s.gift_dispute_id AS id, pg_catalog.min(s.happened_on) AS since,
           (pg_catalog.array_agg(s.amount ORDER BY s.step))[1] AS cents
      FROM private.accounting_dispute_steps_not_booked(
             p_tenant_id, p_legal_entity_id, p_native_preparation) AS s
     WHERE s.happened_on < v_end
     GROUP BY s.gift_dispute_id
  ), booked AS MATERIALIZED (
    SELECT i.gift_dispute_id AS id, i.source_revision AS step, i.source_event AS event,
           e.entry_date,
           COALESCE((
             SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
               FROM private.accounting_entry_lines AS l
              WHERE l.tenant_id = e.tenant_id
                AND l.entry_id = e.id
                AND l.account_role = 'processor_dispute_receivable'), 0) AS cents
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     WHERE i.tenant_id = p_tenant_id
       AND i.gift_dispute_id IS NOT NULL
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < v_end
  ), owed AS (
    SELECT o.id, pg_catalog.sum(o.cents)::BIGINT AS cents
      FROM booked AS o
     GROUP BY o.id
    HAVING pg_catalog.sum(o.cents) <> 0
  ), ended AS (
    -- An end that is booked in a later month doesn't hold this one up: the provider still
    -- owed the money in these books.
    SELECT o.id, l.entry_date AS since, o.cents
      FROM owed AS o
     CROSS JOIN LATERAL (
       SELECT b.event, b.entry_date FROM booked AS b
        WHERE b.id = o.id
        ORDER BY b.step DESC
        LIMIT 1
     ) AS l
     WHERE l.event <> 'dispute_opened'
  ), problem AS (
    SELECT w.id, w.since, w.cents, 'step_not_booked' AS what FROM waiting AS w
     UNION ALL
    SELECT e.id, e.since, e.cents, 'still_owed' FROM ended AS e
     WHERE NOT EXISTS (SELECT 1 FROM waiting AS w WHERE w.id = e.id)
  ), counted AS MATERIALIZED (
    SELECT p.*, d.donation_id,
           pg_catalog.row_number() OVER (ORDER BY p.since, p.id) AS place
      FROM problem AS p
      JOIN public.gift_disputes AS d
        ON d.tenant_id = p_tenant_id AND d.id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
     WHERE g.recorded_outside_asym IS NOT TRUE
       AND (d.livemode
            OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
  )
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*), pg_catalog.sum(c.cents)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'dispute', 'id', c.donation_id, 'date', c.since, 'amount', c.cents,
             'what', c.what)
           ORDER BY c.place) FILTER (WHERE c.place <= 20), '[]'::JSONB)
    INTO state, v_count, amount, items
    FROM counted AS c;
END;
$function$;

ALTER FUNCTION private.close_ended_disputes(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_ended_disputes(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_ended_disputes(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_ended_disputes(UUID, UUID, BIGINT, DATE) IS
  'Hard close, disputes: a step until the end of the month that isn''t booked, and a dispute whose end is booked while processor_dispute_receivable still holds money for it. One item for each dispute; its id is the page of the gift (AL-3702).';

CREATE FUNCTION private.close_bank_accounts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 'not_built'::TEXT, 0::BIGINT, NULL::BIGINT, '[]'::JSONB;
$$;

ALTER FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE) IS
  'Keeps every month from closing for good until its own change answers for bank accounts (AL-3702).';

CREATE FUNCTION private.close_release_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_on DATE
)
RETURNS TABLE (
  entry_id UUID,
  ordinal INTEGER,
  kind TEXT,
  entry_date DATE,
  first_entry_id UUID,
  fund_id UUID,
  account_id UUID,
  released BIGINT,
  remaining BIGINT,
  of_account BIGINT,
  of_kind BIGINT,
  of_entry BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH RECURSIVE chain AS (
    SELECT DISTINCT f.id AS first_id, f.id
      FROM private.accounting_entries AS n
      JOIN private.accounting_entries AS f
        ON f.tenant_id = n.tenant_id AND f.id = n.corrects_entry_id
     WHERE n.tenant_id = p_tenant_id
       AND n.legal_entity_id = p_legal_entity_id
       AND n.native_preparation = p_native_preparation
       AND n.corrects_entry_id IS NOT NULL
       AND f.corrects_entry_id IS NULL
    UNION ALL
    SELECT c.first_id, n.id
      FROM chain AS c
      JOIN private.accounting_entries AS n
        ON n.tenant_id = p_tenant_id AND n.corrects_entry_id = c.id
  ), line AS MATERIALIZED (
    SELECT COALESCE(c.first_id, e.id) AS first_id, e.id AS entry_id, l.ordinal, e.entry_date,
           l.fund_id, l.account_id, l.account_role,
           CASE WHEN l.account_role = 'property_and_equipment' THEN 'asset' ELSE 'expense' END AS kind,
           COALESCE(l.debit_amount, -l.credit_amount) AS cost
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      LEFT JOIN chain AS c ON c.id = e.id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND l.account_role IN (
         SELECT r.account_role FROM private.accounting_account_roles() AS r
          WHERE r.account_class = 'expense'
             OR r.account_role IN ('property_and_equipment', 'accumulated_depreciation'))
  ), used AS MATERIALIZED (
    SELECT l.evidence_entry_id AS entry_id, l.evidence_ordinal AS ordinal,
           pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS amount
      FROM private.accounting_entry_lines AS l
      JOIN private.accounting_entries AS e
        ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
     WHERE l.tenant_id = p_tenant_id
       AND l.evidence_entry_id IS NOT NULL
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date <= p_on
     GROUP BY l.evidence_entry_id, l.evidence_ordinal
  ), marked AS MATERIALIZED (
    SELECT l.*, COALESCE(u.amount, 0) AS released,
           pg_catalog.bool_or(l.cost < 0) OVER (PARTITION BY l.first_id, l.fund_id) AS shared
      FROM line AS l
      LEFT JOIN used AS u ON u.entry_id = l.entry_id AND u.ordinal = l.ordinal
  ), level AS (
    SELECT m.first_id, m.fund_id, k.level, k.key,
           GREATEST(m.entry_date, p_on) AS day,
           pg_catalog.sum(m.cost) AS cost,
           pg_catalog.sum(m.cost) FILTER (WHERE m.entry_date <= p_on) AS cost_by_then,
           pg_catalog.sum(m.released) AS released
      FROM marked AS m
     CROSS JOIN LATERAL (VALUES
       (1, m.kind || m.account_id::TEXT), (2, m.kind), (3, '')) AS k(level, key)
     WHERE m.shared
     GROUP BY m.first_id, m.fund_id, k.level, k.key, GREATEST(m.entry_date, p_on)
  ), running AS (
    SELECT v.*, pg_catalog.sum(v.cost) OVER (
             PARTITION BY v.first_id, v.fund_id, v.level, v.key ORDER BY v.day) AS so_far
      FROM level AS v
  ), limited AS MATERIALIZED (
    SELECT r.first_id, r.fund_id, r.level, r.key,
           pg_catalog.min(r.so_far) - pg_catalog.sum(r.released) AS lowest,
           COALESCE(pg_catalog.sum(r.cost_by_then), 0) - pg_catalog.sum(r.released) AS by_then
      FROM running AS r
     GROUP BY r.first_id, r.fund_id, r.level, r.key
  )
  SELECT m.entry_id, m.ordinal, m.kind, m.entry_date, m.first_id, m.fund_id, m.account_id,
         m.released::BIGINT,
         LEAST(m.cost - m.released, a.lowest, k.lowest, w.lowest)::BIGINT,
         COALESCE(a.by_then, m.cost - m.released)::BIGINT,
         COALESCE(k.by_then, m.cost - m.released)::BIGINT,
         COALESCE(w.by_then, m.cost - m.released)::BIGINT
    FROM marked AS m
    LEFT JOIN limited AS a
      ON a.first_id = m.first_id AND a.fund_id = m.fund_id
     AND a.level = 1 AND a.key = m.kind || m.account_id::TEXT
    LEFT JOIN limited AS k
      ON k.first_id = m.first_id AND k.fund_id = m.fund_id AND k.level = 2 AND k.key = m.kind
    LEFT JOIN limited AS w
      ON w.first_id = m.first_id AND w.fund_id = m.fund_id AND w.level = 3
   WHERE m.cost > 0
     AND m.entry_date <= p_on
     AND m.account_role <> 'accumulated_depreciation';
$$;

ALTER FUNCTION private.close_release_evidence(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_release_evidence(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_release_evidence(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_release_evidence(UUID, UUID, BIGINT, DATE) IS
  'What each expense and asset line dated up to a day still allows to be released, as the books stood that day: releases dated later do not count, later corrections of the expense do. of_account, of_kind and of_entry are below zero when more was released by that day than the corrected amount (AL-3702).';

CREATE FUNCTION private.close_releases_due(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_on DATE
)
RETURNS TABLE (
  kind TEXT,
  fund_id UUID,
  restriction_key TEXT,
  entry_id UUID,
  ordinal INTEGER,
  amount BIGINT,
  fund_holds BIGINT,
  waits_for TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH change AS MATERIALIZED (
    SELECT l.fund_id, l.restriction_key, e.entry_date AS booked_on,
           COALESCE(s.entry_date, e.entry_date) AS spent_on,
           COALESCE(l.credit_amount, -l.debit_amount) AS amount
      FROM private.accounting_entry_lines AS l
      JOIN private.accounting_entries AS e
        ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
      LEFT JOIN private.accounting_entries AS s
        ON s.tenant_id = l.tenant_id AND s.id = l.evidence_entry_id
     WHERE l.tenant_id = p_tenant_id
       AND l.restriction_key IS NOT NULL
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND NOT (e.origin = 'restriction_release' AND e.entry_date > p_on)
  ), booked AS (
    SELECT c.fund_id, c.restriction_key, GREATEST(c.booked_on, p_on) AS day,
           pg_catalog.sum(c.amount) AS amount
      FROM change AS c
     GROUP BY c.fund_id, c.restriction_key, GREATEST(c.booked_on, p_on)
  ), standing AS (
    SELECT b.fund_id, b.restriction_key, b.day,
           pg_catalog.sum(b.amount) OVER (
             PARTITION BY b.fund_id, b.restriction_key ORDER BY b.day) AS balance
      FROM booked AS b
  ), held AS MATERIALIZED (
    SELECT h.fund_id, h.restriction_key, h.amount, n.ends_by, n.ends_on
      FROM (
        SELECT s.fund_id, s.restriction_key,
               CASE WHEN pg_catalog.min(s.day) = p_on THEN pg_catalog.min(s.balance)
                 ELSE 0 END::BIGINT AS amount
          FROM standing AS s
         GROUP BY s.fund_id, s.restriction_key
      ) AS h
      JOIN private.native_restriction_ends(
        p_tenant_id, p_legal_entity_id, p_native_preparation) AS n
        ON n.restriction_key = h.restriction_key
       AND COALESCE(n.fund_id, h.fund_id) = h.fund_id
     WHERE h.amount > 0
       AND n.restricted
       AND n.ends_by IS DISTINCT FROM 'never'
       AND (n.ends_on IS NULL OR n.ends_on < p_on)
  ), spent AS (
    SELECT c.fund_id, c.restriction_key, c.spent_on AS day, pg_catalog.sum(c.amount) AS amount
      FROM change AS c
      JOIN held AS h ON h.fund_id = c.fund_id AND h.restriction_key = c.restriction_key
     GROUP BY c.fund_id, c.restriction_key, c.spent_on
  ), counted AS (
    SELECT s.fund_id, s.restriction_key, s.day,
           pg_catalog.sum(s.amount) OVER (
             PARTITION BY s.fund_id, s.restriction_key ORDER BY s.day) AS balance
      FROM spent AS s
  ), there AS MATERIALIZED (
    SELECT c.fund_id, c.restriction_key, c.day,
           pg_catalog.lead(c.day, 1, 'infinity'::DATE) OVER (
             PARTITION BY c.fund_id, c.restriction_key ORDER BY c.day) AS until,
           pg_catalog.min(c.balance) OVER (
             PARTITION BY c.fund_id, c.restriction_key
             ORDER BY c.day DESC ROWS UNBOUNDED PRECEDING) AS lowest
      FROM counted AS c
  ), apart AS MATERIALIZED (
    SELECT r.* FROM private.native_release_reviews(
      p_tenant_id, p_legal_entity_id, p_native_preparation) AS r
  ), evidence AS MATERIALIZED (
    SELECT x.entry_id, x.ordinal, x.kind, x.entry_date, x.fund_id, x.remaining
      FROM private.close_release_evidence(
        p_tenant_id, p_legal_entity_id, p_native_preparation, p_on) AS x
     WHERE x.remaining > 0
       AND x.fund_id IN (SELECT h.fund_id FROM held AS h)
       AND NOT EXISTS (
         SELECT 1 FROM apart AS r
          WHERE r.fund_id IS NULL
            AND r.evidence_entry_id = x.entry_id AND r.evidence_ordinal = x.ordinal)
  ), pair AS MATERIALIZED (
    SELECT x.kind, x.fund_id, h.restriction_key, h.amount AS held, x.entry_id, x.ordinal,
           x.remaining,
           CASE
             WHEN x.kind = 'asset' THEN NULL
             WHEN h.ends_by IS NULL THEN 'terms'
             WHEN e.earlier = 'can_release' OR t.lowest > 0 THEN NULL
             ELSE 'earlier_expense'
           END AS waits_for
      FROM evidence AS x
      JOIN held AS h ON h.fund_id = x.fund_id
     CROSS JOIN LATERAL (
       SELECT private.native_earlier_expense(p_tenant_id, p_legal_entity_id) AS earlier
       OFFSET 0
     ) AS e
      LEFT JOIN there AS t
        ON t.fund_id = h.fund_id
       AND t.restriction_key = h.restriction_key
       AND x.entry_date >= t.day
       AND x.entry_date < t.until
     WHERE CASE x.kind
             WHEN 'asset' THEN h.ends_by IS DISTINCT FROM 'date'
             ELSE COALESCE(h.ends_by, '') NOT IN ('date', 'placed_in_service')
                  AND (e.earlier <> 'cannot_release' OR t.lowest > 0)
           END
       AND NOT EXISTS (
         SELECT 1 FROM apart AS r
          WHERE r.fund_id = h.fund_id
            AND r.restriction_key = h.restriction_key
            AND r.evidence_entry_id = x.entry_id AND r.evidence_ordinal = x.ordinal)
  )
  SELECT p.kind, p.fund_id, pg_catalog.min(p.restriction_key COLLATE "C"), p.entry_id, p.ordinal,
         LEAST(p.remaining, pg_catalog.sum(p.held))::BIGINT,
         (SELECT pg_catalog.sum(h.amount) FROM held AS h
           WHERE h.fund_id = p.fund_id
             AND h.restriction_key IN (
               SELECT o.restriction_key FROM pair AS o
                WHERE o.fund_id = p.fund_id AND o.kind = p.kind))::BIGINT,
         CASE WHEN pg_catalog.bool_or(p.waits_for IS NULL) THEN NULL
           ELSE pg_catalog.max(p.waits_for) END
    FROM pair AS p
   GROUP BY p.kind, p.fund_id, p.entry_id, p.ordinal, p.remaining
  UNION ALL
  SELECT 'date', h.fund_id, h.restriction_key, NULL, NULL, h.amount, h.amount, NULL
    FROM held AS h
   WHERE h.ends_by = 'date'
     AND NOT EXISTS (
       SELECT 1 FROM apart AS r
        WHERE r.fund_id = h.fund_id
          AND r.restriction_key = h.restriction_key
          AND r.evidence_entry_id IS NULL
          AND NOT EXISTS (
            SELECT 1
              FROM private.accounting_entry_lines AS l
              JOIN private.accounting_entries AS e
                ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
             WHERE l.tenant_id = p_tenant_id
               AND l.fund_id = h.fund_id
               AND l.restriction_key = h.restriction_key
               AND e.legal_entity_id = p_legal_entity_id
               AND e.native_preparation = p_native_preparation
               AND e.posted_at > r.reviewed_at
             GROUP BY e.id
            HAVING pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) > 0));
$$;

ALTER FUNCTION private.close_releases_due(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_releases_due(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_releases_due(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_releases_due(UUID, UUID, BIGINT, DATE) IS
  'The releases that were due by a day and are not posted by that day, one row for each expense, each date that passed and each asset that a restriction could have paid for. An asset is listed because these books do not know when it was placed in service. A release dated later does not count; a recorded reason why not does (AL-3702).';

CREATE FUNCTION private.close_due_releases(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH due AS MATERIALIZED (
    SELECT d.*, pg_catalog.row_number() OVER (
             ORDER BY d.waits_for NULLS FIRST, d.fund_id, d.entry_id, d.ordinal,
                      d.restriction_key COLLATE "C") AS place
      FROM private.close_releases_due(
        p_tenant_id, p_legal_entity_id, p_native_preparation,
        (p_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE) AS d
     WHERE d.kind <> 'asset'
  )
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         (SELECT pg_catalog.sum(LEAST(f.amount, f.holds))
            FROM (
              SELECT pg_catalog.sum(o.amount) AS amount,
                     CASE o.kind WHEN 'date' THEN pg_catalog.sum(o.amount)
                       ELSE pg_catalog.max(o.fund_holds) END AS holds
                FROM due AS o
               GROUP BY o.fund_id, o.kind
            ) AS f)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', CASE d.kind WHEN 'date' THEN 'restriction' ELSE 'entry' END,
             'id', COALESCE(d.entry_id::TEXT, d.restriction_key),
             'ordinal', d.ordinal, 'fund_id', d.fund_id, 'amount', d.amount,
             'waits_for', d.waits_for)
           ORDER BY d.place) FILTER (WHERE d.place <= 20), '[]'::JSONB)
    FROM due AS d;
$$;

ALTER FUNCTION private.close_due_releases(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_due_releases(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_due_releases(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_due_releases(UUID, UUID, BIGINT, DATE) IS
  'The releases from restriction that were due by the end of a month, are not posted by then, and have no recorded reason why not. The amount is the most that can still be released (AL-3702).';

CREATE FUNCTION private.close_restrictions_short(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         pg_catalog.sum(s.short)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'restriction', 'id', s.restriction_key, 'fund_id', s.fund_id,
             'amount', s.short)
           ORDER BY s.place) FILTER (WHERE s.place <= 20), '[]'::JSONB)
    FROM (
      SELECT l.fund_id, l.restriction_key,
             pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS short,
             pg_catalog.row_number() OVER (
               ORDER BY l.fund_id, l.restriction_key COLLATE "C") AS place
        FROM private.accounting_entry_lines AS l
        JOIN private.accounting_entries AS e
          ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       WHERE l.tenant_id = p_tenant_id
         AND l.restriction_key IS NOT NULL
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
       GROUP BY l.fund_id, l.restriction_key
      HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) > 0
    ) AS s;
$$;

ALTER FUNCTION private.close_restrictions_short(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_restrictions_short(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_restrictions_short(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_restrictions_short(UUID, UUID, BIGINT, DATE) IS
  'The donor restrictions that hold less than nothing at the end of a month (AL-3702).';

CREATE FUNCTION private.close_released_too_much(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH evidence AS MATERIALIZED (
    SELECT x.*
      FROM private.close_release_evidence(
        p_tenant_id, p_legal_entity_id, p_native_preparation,
        (p_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE) AS x
     WHERE x.released > 0
  ), of_account AS (
    SELECT x.first_entry_id, x.fund_id, x.kind, x.account_id,
           pg_catalog.sum(x.released) AS released,
           pg_catalog.min(x.of_kind) AS of_kind, pg_catalog.min(x.of_entry) AS of_entry,
           LEAST(pg_catalog.sum(x.released),
                 GREATEST(-pg_catalog.min(x.of_account), 0)) AS excess
      FROM evidence AS x
     GROUP BY x.first_entry_id, x.fund_id, x.kind, x.account_id
  ), of_kind AS (
    SELECT a.first_entry_id, a.fund_id, pg_catalog.sum(a.released) AS released,
           pg_catalog.min(a.of_entry) AS of_entry,
           LEAST(pg_catalog.sum(a.released),
                 GREATEST(pg_catalog.sum(a.excess), -pg_catalog.min(a.of_kind))) AS excess
      FROM of_account AS a
     GROUP BY a.first_entry_id, a.fund_id, a.kind
  ), larger AS (
    SELECT o.*, pg_catalog.row_number() OVER (ORDER BY o.first_entry_id, o.fund_id) AS place
      FROM (
        SELECT k.first_entry_id, k.fund_id,
               LEAST(pg_catalog.sum(k.released),
                     GREATEST(pg_catalog.sum(k.excess), -pg_catalog.min(k.of_entry))) AS excess
          FROM of_kind AS k
         GROUP BY k.first_entry_id, k.fund_id
      ) AS o
     WHERE o.excess > 0
  )
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         pg_catalog.sum(l.excess)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'entry', 'id', l.first_entry_id, 'fund_id', l.fund_id, 'amount', l.excess)
           ORDER BY l.place) FILTER (WHERE l.place <= 20), '[]'::JSONB)
    FROM larger AS l;
$$;

ALTER FUNCTION private.close_released_too_much(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_released_too_much(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_released_too_much(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_released_too_much(UUID, UUID, BIGINT, DATE) IS
  'The expenses and assets that had more released against them by the end of a month than they cost after their corrections (AL-3702).';

CREATE FUNCTION private.close_expenses(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         pg_catalog.sum(x.amount)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'entry', 'id', x.id, 'ordinal', x.ordinal, 'amount', x.amount)
           ORDER BY x.place) FILTER (WHERE x.place <= 20), '[]'::JSONB)
    FROM (
      SELECT e.id, l.ordinal, COALESCE(l.debit_amount, -l.credit_amount) AS amount,
             pg_catalog.row_number() OVER (ORDER BY e.entry_date, e.id, l.ordinal) AS place
        FROM private.accounting_entries AS e
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND e.entry_date >= p_month
         AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
         AND l.expense_function IS NULL
         AND l.account_role IN (
           SELECT r.account_role FROM private.accounting_account_roles() AS r
            WHERE r.account_class = 'expense')
    ) AS x;
$$;

ALTER FUNCTION private.close_expenses(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_expenses(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_expenses(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_expenses(UUID, UUID, BIGINT, DATE) IS
  'The expense lines of a month that do not say what the expense was for. The table refuses such a line; the question stays as a proof (AL-3702).';

CREATE FUNCTION private.close_shared_costs(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         pg_catalog.sum(pg_catalog.abs(s.amount))::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'account', 'id', s.account_id, 'fund_id', s.fund_id,
             'region', s.activity_region, 'amount', s.amount)
           ORDER BY s.place) FILTER (WHERE s.place <= 20), '[]'::JSONB)
    FROM (
      SELECT h.*, pg_catalog.row_number() OVER (
               ORDER BY h.account_number COLLATE "C", h.fund_id, h.activity_region COLLATE "C") AS place
        FROM private.native_shared_cost_left(
          p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS h
    ) AS s;
$$;

ALTER FUNCTION private.close_shared_costs(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_shared_costs(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_shared_costs(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_shared_costs(UUID, UUID, BIGINT, DATE) IS
  'The shared costs of a month that nobody has divided (AL-3702).';

CREATE FUNCTION private.close_subledgers(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*),
         pg_catalog.sum(pg_catalog.abs(s.balance))::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'account', 'id', s.account_id, 'role', s.account_role,
             'lines', s.lines, 'amount', s.balance)
           ORDER BY s.account_role, s.account_id), '[]'::JSONB)
    FROM (
      SELECT a.account_id, a.account_role, pg_catalog.count(*) AS lines,
             pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS balance
        FROM private.accounting_accounts AS a
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = a.tenant_id AND l.account_id = a.account_id
        JOIN private.accounting_entries AS e
          ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       WHERE a.tenant_id = p_tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.native_preparation = p_native_preparation
         AND l.account_role IN ('payable', 'organization_card')
         AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
       GROUP BY a.account_id, a.account_role
    ) AS s;
$$;

ALTER FUNCTION private.close_subledgers(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_subledgers(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_subledgers(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_subledgers(UUID, UUID, BIGINT, DATE) IS
  'The control accounts of subledgers that Asym does not keep yet, bills and organization cards. Nothing can prove a line there, so any line keeps the month from closing for good (AL-3702).';

CREATE FUNCTION private.close_designations(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH free AS MATERIALIZED (
    SELECT COALESCE(pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)), 0) AS amount
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
       AND l.donor_restriction = 'without_donor_restrictions'
  ), designation AS (
    SELECT d.designation_id, d.revision, d.amount_cents,
           pg_catalog.sum(d.amount_cents) OVER () AS total,
           pg_catalog.row_number() OVER (ORDER BY d.amount_cents DESC, d.designation_id) AS place
      FROM private.accounting_designations_on(
        p_tenant_id, p_legal_entity_id, p_native_preparation,
        (p_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE) AS d
  )
  SELECT 'clear',
         pg_catalog.count(d.designation_id),
         GREATEST(COALESCE(pg_catalog.max(d.total), 0) - GREATEST(pg_catalog.max(f.amount), 0), 0)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'designation', 'id', d.designation_id, 'revision', d.revision,
             'amount', d.amount_cents, 'net_assets', f.amount,
             'short', GREATEST(d.amount_cents - GREATEST(f.amount, 0), 0))
           ORDER BY d.place) FILTER (WHERE d.place <= 20), '[]'::JSONB)
    FROM free AS f
    LEFT JOIN designation AS d ON TRUE;
$$;

ALTER FUNCTION private.close_designations(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_designations(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_designations(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_designations(UUID, UUID, BIGINT, DATE) IS
  'Every board designation in force at the end of a month against the net assets without donor restrictions of that day. found counts the designations and amount is what all of them together lack. A shortfall is shown and never refuses (AL-3702).';

CREATE FUNCTION private.close_outside_record(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 'clear'::TEXT, 0::BIGINT, NULL::BIGINT, '[]'::JSONB;
$$;

ALTER FUNCTION private.close_outside_record(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_outside_record(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_outside_record(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_outside_record(UUID, UUID, BIGINT, DATE) IS
  'Clear while the platform keeps no record of the books outside the database. The change that adds that record replaces this answer (AL-3702).';

CREATE FUNCTION private.close_errors(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  OUT state TEXT,
  OUT found BIGINT,
  OUT amount BIGINT,
  OUT items JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 'clear'::TEXT, 0::BIGINT, NULL::BIGINT, '[]'::JSONB;
$$;

ALTER FUNCTION private.close_errors(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_errors(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_errors(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_errors(UUID, UUID, BIGINT, DATE) IS
  'Clear while no person can place a material error in a month. The change that adds those decisions replaces this answer (AL-3702).';

CREATE FUNCTION private.accounting_close_findings(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE
)
RETURNS TABLE (place INTEGER, code TEXT, state TEXT, found BIGINT, amount BIGINT, items JSONB)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH answer(area, state, found, amount, items) AS (
    SELECT 'close_period', c.* FROM private.close_period(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_earlier_periods', c.* FROM private.close_earlier_periods(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_books_check', c.* FROM private.close_books_check(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_gifts', c.* FROM private.close_gifts(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_gift_changes', c.* FROM private.close_gift_changes(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_provider_messages', c.* FROM private.close_provider_messages(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_payouts', c.* FROM private.close_payouts(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_due_releases', c.* FROM private.close_due_releases(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_restrictions_short', c.* FROM private.close_restrictions_short(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_released_too_much', c.* FROM private.close_released_too_much(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_expenses', c.* FROM private.close_expenses(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_shared_costs', c.* FROM private.close_shared_costs(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_subledgers', c.* FROM private.close_subledgers(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_ended_disputes', c.* FROM private.close_ended_disputes(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_bank_accounts', c.* FROM private.close_bank_accounts(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_designations', c.* FROM private.close_designations(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_outside_record', c.* FROM private.close_outside_record(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
    UNION ALL
    SELECT 'close_errors', c.* FROM private.close_errors(
      p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS c
  )
  SELECT r.place, r.code, a.state, a.found, a.amount, a.items
    FROM answer AS a
    JOIN private.accounting_close_reasons() AS r ON r.area = a.area
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation
   WHERE r.applies = 'every_month'
      OR r.applies = CASE
           WHEN EXTRACT(MONTH FROM p_month + INTERVAL '1 month') = p.fiscal_year_first_month
             THEN 'last_month_of_the_year'
           ELSE 'months_within_the_year' END
   ORDER BY r.place;
$$;

ALTER FUNCTION private.accounting_close_findings(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_findings(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_findings(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_findings(UUID, UUID, BIGINT, DATE) IS
  'What every reason of private.accounting_close_reasons() says about a month, read in one statement so that the counts, the lists and the entries belong together. The page and the close both ask here and nowhere else (AL-3702).';

CREATE FUNCTION private.accounting_close_chain(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  p_before_sequence BIGINT,
  OUT entry_count BIGINT,
  OUT debits BIGINT,
  OUT entries_sha256 TEXT,
  OUT previous_sha256 TEXT,
  OUT chain_sha256 TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT m.entry_count, m.debits, m.entries_sha256, b.sha256,
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           COALESCE(b.sha256, '') || ' ' || m.entries_sha256, 'UTF8')), 'hex')
    FROM (
      SELECT pg_catalog.count(*) AS entry_count,
             COALESCE(pg_catalog.sum(e.amount), 0)::BIGINT AS debits,
             pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(COALESCE(
               pg_catalog.string_agg(
                 e.id::TEXT || ' ' || e.content_sha256,
                 E'\n' ORDER BY e.id), ''), 'UTF8')), 'hex') AS entries_sha256
        FROM (
          -- By date: a month reads its own entries and no other month's.
          SELECT o.id, o.content_sha256, o.amount
            FROM private.accounting_entries AS o
           WHERE o.tenant_id = p_tenant_id
             AND o.legal_entity_id = p_legal_entity_id
             AND o.native_preparation = p_native_preparation
             AND o.entry_date >= p_month
             AND o.entry_date < (p_month + INTERVAL '1 month')::DATE
           ORDER BY o.entry_date DESC, o.posted_at DESC, o.id DESC
          OFFSET 0
        ) AS e
    ) AS m
    LEFT JOIN LATERAL (
      SELECT CASE WHEN p.opening_date = p_month THEN p.content_sha256 ELSE (
               SELECT c.chain_sha256
                 FROM private.accounting_closes AS c
                WHERE c.tenant_id = p_tenant_id
                  AND c.legal_entity_id = p_legal_entity_id
                  AND c.native_preparation = p_native_preparation
                  AND c.period_start = (p_month - INTERVAL '1 month')::DATE
                  AND (p_before_sequence IS NULL OR c.sequence < p_before_sequence)
                ORDER BY c.sequence DESC
                LIMIT 1) END AS sha256
        FROM private.accounting_native_preparations AS p
       WHERE p.tenant_id = p_tenant_id
         AND p.legal_entity_id = p_legal_entity_id
         AND p.preparation = p_native_preparation
    ) AS b ON TRUE;
$$;

ALTER FUNCTION private.accounting_close_chain(UUID, UUID, BIGINT, DATE, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_chain(UUID, UUID, BIGINT, DATE, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_chain(UUID, UUID, BIGINT, DATE, BIGINT) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_chain(UUID, UUID, BIGINT, DATE, BIGINT) IS
  'The entries of a month as one digest over their IDs and the digests of their texts, tied to the digest of the month before, or to the approved opening in the first month (AL-3702).';

CREATE FUNCTION private.accounting_close_money(p_cents NUMERIC)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN p_cents < 0 THEN '-' ELSE '' END || '$'
         || pg_catalog.to_char(pg_catalog.abs(p_cents) / 100, 'FM999,999,999,999,990.00');
$$;

ALTER FUNCTION private.accounting_close_money(NUMERIC) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_money(NUMERIC)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_money(NUMERIC) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_money(NUMERIC) IS
  'An amount in cents as the sentences of a close write it (AL-3702).';

CREATE FUNCTION private.accounting_close_view(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH month AS (
    SELECT (p_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE AS ends,
           pg_catalog.to_char(p_month + INTERVAL '1 month' - INTERVAL '1 day', 'FMMonth FMDD, YYYY') AS ends_text,
           EXTRACT(MONTH FROM p_month + INTERVAL '1 month') = p.fiscal_year_first_month AS closes_year
      FROM private.accounting_native_preparations AS p
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  ), balance AS MATERIALIZED (
    SELECT l.account_id, pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS amount
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
     GROUP BY l.account_id
  ), asset AS (
    SELECT pg_catalog.count(*) AS found,
           pg_catalog.sum(d.amount) AS amount,
           COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'kind', 'entry', 'id', d.entry_id, 'ordinal', d.ordinal,
               'fund_id', d.fund_id, 'amount', d.amount)
             ORDER BY d.place) FILTER (WHERE d.place <= 20), '[]'::JSONB) AS items
      FROM (
        SELECT o.*, pg_catalog.row_number() OVER (ORDER BY o.entry_id, o.ordinal) AS place
          FROM private.close_releases_due(
            p_tenant_id, p_legal_entity_id, p_native_preparation,
            (p_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE) AS o
         WHERE o.kind = 'asset'
      ) AS d
  )
  SELECT pg_catalog.jsonb_build_object(
    'version', 'accounting_close.v1',
    'month', p_month,
    'month_end', m.ends,
    'closes_year', m.closes_year,
    'revision', (
      SELECT COALESCE(pg_catalog.max(c.sequence), 0)
        FROM private.accounting_period_changes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation = p_native_preparation),
    'findings', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'code', f.code, 'state', f.state, 'found', f.found, 'amount', f.amount,
                 'items', f.items)
               ORDER BY f.place)
        FROM private.accounting_close_findings(
          p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS f),
    'assets', pg_catalog.jsonb_build_object(
      'found', a.found, 'amount', a.amount, 'items', a.items),
    'accounts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_id', c.account_id, 'number', c.number, 'name', c.name,
                 'role', c.account_role, 'balance', COALESCE(b.amount, 0))
               ORDER BY c.number COLLATE "C"), '[]'::JSONB)
        FROM private.accounting_accounts AS c
        LEFT JOIN balance AS b ON b.account_id = c.account_id
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation = p_native_preparation),
    'statements', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('code', 'pay_runs', 'text',
        'Every pay run for work up to ' || m.ends_text || ' is in these books.'),
      pg_catalog.jsonb_build_object('code', 'statements', 'text',
        'Every statement for time up to ' || m.ends_text || ' has arrived and is in these books.'),
      pg_catalog.jsonb_build_object('code', 'assets_in_service', 'text',
        'Every asset placed in service by ' || m.ends_text || ' is in these books.'
        || CASE WHEN a.found = 0 THEN ''
             WHEN a.found = 1 THEN ' One purchase in a Fund that still holds restricted money, '
               || private.accounting_close_money(a.amount) || ', was not yet in service.'
             ELSE ' ' || a.found || ' purchases in Funds that still hold restricted money, '
               || private.accounting_close_money(a.amount) || ' in all, were not yet in service.' END),
      pg_catalog.jsonb_build_object('code', 'outside_systems', 'text',
        'Everything that another system keeps for us up to ' || m.ends_text || ' is in these books.'),
      pg_catalog.jsonb_build_object('code', 'promise_payments', 'text',
        'Every payment on a promise that arrived by ' || m.ends_text || ' is recorded.')),
    'debits', n.debits,
    'entry_count', n.entry_count,
    'entries_sha256', n.entries_sha256,
    'previous_sha256', n.previous_sha256,
    'chain_sha256', n.chain_sha256)
    FROM month AS m
   CROSS JOIN asset AS a
   CROSS JOIN private.accounting_close_chain(
     p_tenant_id, p_legal_entity_id, p_native_preparation, p_month, NULL) AS n;
$$;

ALTER FUNCTION private.accounting_close_view(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_view(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_view(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_view(UUID, UUID, BIGINT, DATE) IS
  'Everything a person sees before they close a month for good, read in one statement: the findings, the balances, what they confirm and the digest of the entries. The digest of this text is what the close compares (AL-3702).';

CREATE FUNCTION private.accounting_close_card_statement(p_view JSONB, p_chosen UUID[])
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN pg_catalog.cardinality(p_chosen) = 0 THEN 'We have no organization cards.'
           WHEN pg_catalog.count(*) = pg_catalog.cardinality(p_chosen) THEN
             'What we owe on organization cards is '
             || private.accounting_close_money(-pg_catalog.sum((a.item ->> 'balance')::NUMERIC))
             || ' in these books ('
             || pg_catalog.string_agg(
                  (a.item ->> 'number') || ' ' || (a.item ->> 'name'), ', '
                  ORDER BY (a.item ->> 'number') COLLATE "C")
             || '). It agrees with the card statement, with later charges added.'
         END
    FROM pg_catalog.jsonb_array_elements(p_view -> 'accounts') AS a(item)
   WHERE a.item ->> 'role' IN ('other_liability', 'accrued_expense')
     AND (a.item ->> 'account_id')::UUID = ANY (p_chosen);
$$;

ALTER FUNCTION private.accounting_close_card_statement(JSONB, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_card_statement(JSONB, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_card_statement(JSONB, UUID[]) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_card_statement(JSONB, UUID[]) IS
  'The sentence about organization cards, for the liability accounts that the person who closes says are cards. NULL when one of them is not a liability of these books (AL-3702).';

CREATE FUNCTION private.accounting_close_content(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_view JSONB,
  p_chosen UUID[]
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (p_view || pg_catalog.jsonb_build_object(
    'cards', pg_catalog.jsonb_build_object(
      'accounts', pg_catalog.to_jsonb(p_chosen),
      'text', private.accounting_close_card_statement(p_view, p_chosen)),
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', f.id, 'one_worker', w.one,
                 'name', CASE WHEN NOT w.one THEN f.name END)
               ORDER BY f.id), '[]'::JSONB)
        FROM public.funds AS f
        LEFT JOIN private.accounting_mapping_in_force(
          p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions') AS v ON TRUE
       CROSS JOIN LATERAL (
         SELECT f.fund_kind = 'missionary' OR f.missionary_id IS NOT NULL OR (
                  SELECT pg_catalog.count(*)
                    FROM private.accounting_mapping_assignments AS s
                   WHERE s.tenant_id = p_tenant_id
                     AND s.legal_entity_id = p_legal_entity_id
                     AND s.destination = v.destination
                     AND s.source_family = v.source_family
                     AND s.version = v.version
                     AND s.fund_id = f.id) = 1 AS one
       ) AS w
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = p_legal_entity_id)))::TEXT;
$$;

ALTER FUNCTION private.accounting_close_content(UUID, UUID, BIGINT, JSONB, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_content(UUID, UUID, BIGINT, JSONB, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_content(UUID, UUID, BIGINT, JSONB, UUID[]) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_content(UUID, UUID, BIGINT, JSONB, UUID[]) IS
  'The text of the record of a close: what the person saw and confirmed, the sentence about cards, and the Funds as they are called at that moment, without the name of a Fund that serves one missionary (AL-3702).';

CREATE FUNCTION private.accounting_closes_unproven(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT
)
RETURNS TABLE (sequence BIGINT, period_start DATE)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.sequence, c.period_start
    FROM (
      SELECT DISTINCT ON (o.period_start) o.period_start, o.sequence, o.to_state
        FROM private.accounting_period_changes AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.legal_entity_id = p_legal_entity_id
         AND o.native_preparation = p_native_preparation
       ORDER BY o.period_start, o.sequence DESC
    ) AS c
    LEFT JOIN private.accounting_closes AS r
      ON r.tenant_id = p_tenant_id
     AND r.legal_entity_id = p_legal_entity_id
     AND r.native_preparation = p_native_preparation
     AND r.sequence = c.sequence
   CROSS JOIN LATERAL private.accounting_close_chain(
     p_tenant_id, p_legal_entity_id, p_native_preparation, c.period_start, c.sequence) AS n
   WHERE c.to_state = 'hard_closed'
     AND (r.period_start = c.period_start
          AND r.content_sha256 = pg_catalog.encode(pg_catalog.sha256(
                pg_catalog.convert_to(r.content, 'UTF8')), 'hex')
          AND CASE WHEN r.content IS JSON OBJECT THEN
                r.content::JSONB @> pg_catalog.jsonb_build_object(
                  'month', c.period_start,
                  'revision', c.sequence - 1,
                  'entry_count', n.entry_count,
                  'entries_sha256', n.entries_sha256,
                  'chain_sha256', n.chain_sha256) END
          AND (r.entry_count, r.entries_sha256, r.chain_sha256)
              = (n.entry_count, n.entries_sha256, n.chain_sha256)) IS NOT TRUE
   ORDER BY c.sequence;
$$;

ALTER FUNCTION private.accounting_closes_unproven(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_closes_unproven(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_closes_unproven(UUID, UUID, BIGINT) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_closes_unproven(UUID, UUID, BIGINT) IS
  'The months that are hard closed now but whose record is missing or no longer agrees with the entries of the month and the record of the month before (AL-3702).';

CREATE FUNCTION private.accounting_close_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = NEW.tenant_id
       AND c.legal_entity_id = NEW.legal_entity_id
       AND c.native_preparation = NEW.native_preparation
       AND c.sequence = NEW.sequence
       AND c.period_start = NEW.period_start
       AND c.to_state = 'hard_closed')
     OR EXISTS (
       SELECT 1 FROM private.accounting_closes_unproven(
         NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation) AS u
        WHERE u.sequence = NEW.sequence) THEN
    RAISE EXCEPTION 'accounting_close_not_proven'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_close_complete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_complete()
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_close_complete() IS
  'Refuses at commit, for every role, a record of a close that has no hard close or does not agree with the entries of its month (AL-3702).';

CREATE FUNCTION private.accounting_close_recorded()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_closes AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.legal_entity_id = NEW.legal_entity_id
       AND r.native_preparation = NEW.native_preparation
       AND r.sequence = NEW.sequence) THEN
    RAISE EXCEPTION 'accounting_close_not_recorded'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_close_recorded() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_recorded()
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_close_recorded() IS
  'Refuses at commit, for every role, a hard close without its record (AL-3702).';

CREATE CONSTRAINT TRIGGER accounting_closes_complete
  AFTER INSERT ON private.accounting_closes
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.accounting_close_complete();
ALTER TABLE private.accounting_closes ENABLE ALWAYS TRIGGER accounting_closes_complete;
CREATE CONSTRAINT TRIGGER accounting_period_changes_close_recorded
  AFTER INSERT ON private.accounting_period_changes
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.to_state = 'hard_closed')
  EXECUTE FUNCTION private.accounting_close_recorded();
ALTER TABLE private.accounting_period_changes
  ENABLE ALWAYS TRIGGER accounting_period_changes_close_recorded;

CREATE FUNCTION private.accounting_close_second_person(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE,
  p_debits BIGINT,
  p_person UUID,
  OUT asked BOOLEAN,
  OUT prepared BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE((
           SELECT a.ownership_mode = 'separation_of_duties'
                  OR COALESCE(p_debits > a.second_approver_amount_cents, FALSE)
             FROM public.contribution_approval_policies AS a
            WHERE a.tenant_id = p_tenant_id), FALSE),
         COALESCE((
           SELECT c.changed_by = p_person
             FROM private.accounting_period_changes AS c
            WHERE c.tenant_id = p_tenant_id
              AND c.legal_entity_id = p_legal_entity_id
              AND c.native_preparation = p_native_preparation
              AND c.period_start = p_month
              AND c.to_state <> 'hard_closed'
            ORDER BY c.sequence DESC
            LIMIT 1), FALSE);
$$;

ALTER FUNCTION private.accounting_close_second_person(UUID, UUID, BIGINT, DATE, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_close_second_person(UUID, UUID, BIGINT, DATE, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_close_second_person(UUID, UUID, BIGINT, DATE, BIGINT, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_close_second_person(UUID, UUID, BIGINT, DATE, BIGINT, UUID) IS
  'Whether the organization asks for a second person for a close of this size, and whether this person prepared it: they last soft closed or reopened the month (AL-3702).';

CREATE FUNCTION private.accounting_gifts_in_intake(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before DATE
)
RETURNS BIGINT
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

  RETURN (
    SELECT pg_catalog.count(*)
      FROM public.staged_gifts AS s
      JOIN public.legal_entities AS le
        ON le.tenant_id = s.tenant_id AND le.id = p_legal_entity_id
     WHERE s.tenant_id = p_tenant_id
       AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
       AND s.status IN ('received', 'needs_review', 'ready_to_post')
       AND COALESCE(s.gift_date, (COALESCE(s.paid_at, s.created_at)
             AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE) < p_before
  );
END;
$$;

ALTER FUNCTION private.accounting_gifts_in_intake(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gifts_in_intake(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gifts_in_intake(UUID, UUID, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_gifts_in_intake(UUID, UUID, DATE) IS
  'How many gifts dated before a day staff still hold in intake. They are no revenue yet, so they are a notice beside a close and never a reason (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_close(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE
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
  v_view JSONB;
  v_second RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (pg_catalog.date_trunc('month', p_period_start)::DATE = p_period_start) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_period_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0));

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

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  END IF;

  v_view := private.accounting_close_view(
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_period_start);

  IF v_view @> '{"findings": [{"code": "period", "items": [{"why": "period_unknown"}]}]}' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'period_unknown');
  END IF;

  SELECT * INTO v_second
    FROM private.accounting_close_second_person(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, p_period_start,
      (v_view ->> 'debits')::BIGINT, v_ctx.actor_id);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'view', v_view,
    'view_sha256', pg_catalog.encode(pg_catalog.sha256(
      pg_catalog.convert_to(v_view::TEXT, 'UTF8')), 'hex'),
    'gifts_in_intake', private.accounting_gifts_in_intake(
      v_ctx.tenant_id, v_entity, (p_period_start + INTERVAL '1 month')::DATE),
    'second_person_asked', v_second.asked,
    'prepared_by_you', v_second.prepared,
    'cards_last_month', (
      SELECT c.content::JSONB #> '{cards,accounts}'
        FROM private.accounting_closes AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.legal_entity_id = v_entity
         AND c.native_preparation = v_books.native_preparation
         AND c.period_start <= p_period_start
       ORDER BY c.period_start DESC, c.sequence DESC
       LIMIT 1));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_accounting_close(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_close(UUID, UUID, DATE) TO authenticated;
COMMENT ON FUNCTION tenant_guard.read_accounting_close(UUID, UUID, DATE) IS
  'What stands between a month and its final close, what the person who closes confirms, and the digest of exactly that (AL-3702).';

CREATE FUNCTION tenant_guard.hard_close_accounting_period(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_expected_revision BIGINT,
  p_view_sha256 TEXT,
  p_attestation JSONB,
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
  v_view JSONB;
  v_second RECORD;
  v_cards UUID[];
  v_content TEXT;
  v_codes TEXT[];
  v_change private.accounting_period_changes;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF (p_command_id IS NOT NULL
      AND p_correlation_id IS NOT NULL
      AND pg_catalog.date_trunc('month', p_period_start)::DATE = p_period_start
      AND p_expected_revision >= 0
      AND p_view_sha256 ~ '^[0-9a-f]{64}$'
      AND pg_catalog.jsonb_typeof(p_attestation -> 'confirmed') = 'array'
      AND pg_catalog.jsonb_typeof(p_attestation -> 'cards') = 'array'
      AND pg_catalog.jsonb_typeof(p_attestation -> 'cards_text') = 'string'
      AND pg_catalog.jsonb_array_length(p_attestation -> 'cards') <= 200) IS NOT TRUE
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_array_elements_text(p_attestation -> 'cards') AS c(id)
        WHERE pg_catalog.pg_input_is_valid(c.id, 'uuid') IS NOT TRUE) THEN
    RAISE EXCEPTION 'accounting_close_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;
  v_cards := ARRAY(
    SELECT DISTINCT c.id::UUID
      FROM pg_catalog.jsonb_array_elements_text(p_attestation -> 'cards') AS c(id)
     ORDER BY 1);

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_ctx.tenant_id::TEXT, 2896));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || v_ctx.tenant_id::TEXT, 0));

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
        AND v_change.to_state = 'hard_closed'
        AND EXISTS (
          SELECT 1 FROM private.accounting_closes AS r
           WHERE r.tenant_id = v_change.tenant_id
             AND r.legal_entity_id = v_change.legal_entity_id
             AND r.native_preparation = v_change.native_preparation
             AND r.sequence = v_change.sequence
             AND r.content::JSONB #> '{cards,accounts}' = pg_catalog.to_jsonb(v_cards)
             AND r.content::JSONB ->> 'view_sha256' = p_view_sha256)) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'period_start', v_change.period_start,
      'revision', v_change.sequence);
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  END IF;

  v_view := private.accounting_close_view(
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_period_start);

  IF v_view @> '{"findings": [{"code": "period", "items": [{"why": "period_unknown"}]}]}' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'period_unknown');
  ELSIF (v_view ->> 'revision')::BIGINT <> p_expected_revision
     OR p_view_sha256 <> pg_catalog.encode(pg_catalog.sha256(
          pg_catalog.convert_to(v_view::TEXT, 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_codes := ARRAY(
    SELECT f.finding ->> 'code'
      FROM pg_catalog.jsonb_array_elements(v_view -> 'findings') WITH ORDINALITY AS f(finding, place)
     WHERE (f.finding ->> 'state' = 'clear') IS NOT TRUE
     ORDER BY f.place);

  IF pg_catalog.cardinality(v_codes) > 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', 'close_unfinished', 'codes', pg_catalog.to_jsonb(v_codes));
  END IF;

  SELECT * INTO v_second
    FROM private.accounting_close_second_person(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, p_period_start,
      (v_view ->> 'debits')::BIGINT, v_ctx.actor_id);

  v_problem := CASE
    WHEN v_second.asked AND v_second.prepared THEN 'close_needs_second_person'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_view -> 'statements') AS s(statement)
       WHERE NOT (p_attestation -> 'confirmed') @> (s.statement -> 'code'))
      OR NOT (p_attestation -> 'confirmed') @> '"cards"' THEN 'attestation_missing'
    WHEN private.accounting_close_card_statement(v_view, v_cards) IS NULL
      THEN 'card_account_unknown'
    WHEN private.accounting_close_card_statement(v_view, v_cards)
         <> p_attestation ->> 'cards_text' THEN 'attestation_differs'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  INSERT INTO private.accounting_period_changes (
    tenant_id, legal_entity_id, native_preparation, sequence, period_start, from_state,
    to_state, reason, changed_at, changed_by, changed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_expected_revision + 1,
    p_period_start,
    private.native_period_state(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, p_period_start),
    'hard_closed', v_reason, pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id,
    p_command_id
  )
  RETURNING * INTO v_change;

  v_content := private.accounting_close_content(
    v_ctx.tenant_id, v_entity, v_books.native_preparation,
    v_view || pg_catalog.jsonb_build_object('view_sha256', p_view_sha256), v_cards);

  INSERT INTO private.accounting_closes (
    tenant_id, legal_entity_id, native_preparation, sequence, period_start, entry_count,
    entries_sha256, chain_sha256, content, content_sha256
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation, v_change.sequence, p_period_start,
    (v_view ->> 'entry_count')::BIGINT, v_view ->> 'entries_sha256', v_view ->> 'chain_sha256',
    v_content,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex')
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_period_hard_closed', 'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'native_preparation', v_change.native_preparation,
      'period_start', v_change.period_start,
      'from_state', v_change.from_state,
      'to_state', v_change.to_state,
      'revision', v_change.sequence,
      'reason', v_change.reason,
      'changed_at', pg_catalog.to_char(
        v_change.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'period_start', v_change.period_start,
    'revision', v_change.sequence);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION tenant_guard.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID) IS
  'Closes a month for good when nothing in private.accounting_close_findings is open, the person confirmed what they saw and, where the organization asks for it, someone else prepared the close (AL-3702).';

RESET ROLE;
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT v.*
      FROM (VALUES
      ('private.native_book_guards()',
       $old$    ('accounting_period_changes', 'trigger', 'accounting_period_changes_wait_for_check', 'accounting_books_wait_for_check'),
$old$,
       $new$    ('accounting_closes', 'trigger', 'accounting_closes_complete', 'accounting_close_complete'),
    ('accounting_closes', 'trigger', 'accounting_closes_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_closes', 'trigger', 'accounting_closes_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_closes', 'foreign_key', 'accounting_closes_change_fk', NULL),
    ('accounting_closes', 'foreign_key', 'accounting_closes_tenant_id_fkey', NULL),
    ('accounting_closes', 'unique_key', 'accounting_closes_pkey', NULL),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_close_recorded', 'accounting_close_recorded'),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_wait_for_check', 'accounting_books_wait_for_check'),
$new$),
      ('private.native_book_faults(uuid,uuid,bigint)',
       $old$          AND o.posted_at < c.until
       OFFSET 0
$old$,
       $new$          AND o.posted_at < c.until
        ORDER BY o.entry_date DESC, o.posted_at DESC, o.id DESC
       OFFSET 0
$new$),
      ('private.native_book_faults(uuid,uuid,bigint)',
       $old$  WITH named AS (
    SELECT g.id, g.created_at, g.details -> 'command_id' AS command_id,
$old$,
       $new$  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'period_change_differs', 'period_start', u.period_start,
             'revision', u.sequence)
           ORDER BY u.sequence), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_closes_unproven(
      p_tenant_id, p_legal_entity_id, p_native_preparation) AS u
   WHERE NOT faults @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
           'fault', 'period_change_differs', 'revision', u.sequence));
  faults := faults || v_found;

  WITH named AS (
    SELECT g.id, g.created_at, g.details -> 'command_id' AS command_id,
$new$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)',
       $old$v_report OPERATOR(pg_catalog.-) 'period_revision';$old$,
       $new$v_report;$new$),
      ('tenant_guard.read_accounting_report_lines(uuid,uuid,date,uuid,bigint,date,date,text[],uuid,uuid,text,text,uuid,integer)',
       $old$  RETURN private.accounting_report_figure_lines(
$old$,
       $new$  RETURN pg_catalog.jsonb_build_object('period_revision', (
    SELECT COALESCE(pg_catalog.max(c.sequence), 0)
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.legal_entity_id = v_entity
       AND c.native_preparation = v_books.native_preparation
  )) OPERATOR(pg_catalog.||) private.accounting_report_figure_lines(
$new$)
      ) AS v(target, old_text, new_text)
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.length(v_definition)
         - pg_catalog.length(pg_catalog.replace(v_definition, change.old_text, ''))
       <> pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of %', change.target;
    END IF;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE pg_catalog.replace(v_definition, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_close(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_close(p_tenant_id, p_legal_entity_id, p_period_start);
$$;
REVOKE ALL ON FUNCTION public.read_accounting_close(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_close(UUID, UUID, DATE) TO authenticated;
COMMENT ON FUNCTION public.read_accounting_close(UUID, UUID, DATE) IS
  'What stands between a month and its final close, and what the person who closes confirms (AL-3702).';

CREATE FUNCTION public.hard_close_accounting_period(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_expected_revision BIGINT,
  p_view_sha256 TEXT,
  p_attestation JSONB,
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
  SELECT tenant_guard.hard_close_accounting_period(
    p_tenant_id, p_legal_entity_id, p_period_start, p_expected_revision, p_view_sha256,
    p_attestation, p_reason, p_command_id, p_correlation_id);
$$;
REVOKE ALL ON FUNCTION public.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION public.hard_close_accounting_period(UUID, UUID, DATE, BIGINT, TEXT, JSONB, TEXT, UUID, UUID) IS
  'Closes a month of the books in Asym for good (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
