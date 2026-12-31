-- EXPAND-EXCEPTION: One private function is dropped and created again in the same transaction, because it gains an argument with a default; only functions that this file and the ones before it hold call it, and their calls stay valid. The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- AL-3702 (native fund accounting): three things that must be right before any books start.
-- No answer about what Giving wrote before changes, and nothing new is stored.
--
-- 1. One order of locks. An entry holds each Fund of its lines FOR KEY SHARE by a foreign
--    key, until now in the order of the lines. Giving closes a Fund and its pinned Funds in
--    the order of their IDs. With lines on two Funds the two could meet in a circle, and
--    Postgres ended one of them with 40P01. Now private.post_native_entry, the only
--    function that writes lines of the books, takes all Funds of an entry in the order of
--    their IDs before it writes. tenant_guard.create_accounting_release writes one entry
--    for each gift, so it takes the Funds of all its gifts in that order first. One waits
--    for the other, and both are done.
-- 2. The page of an opening and its approval, with many gifts in Giving:
--    a. private.accounting_gifts_before adds up the gifts that nothing happened to by
--       itself, and asks private.accounting_gifts_left, which has the rule, only for the
--       others. private.accounting_gifts_left now needs the gifts it is asked for.
--    b. The small functions that give the day of a refund or a dispute keep their text and
--       become PL/pgSQL, which keeps a plan between calls. In SQL each call was planned
--       again, because a function with a search_path of its own is never inlined. For
--       private.gift_refund_answers that is the text it has when this file runs.
--    c. tenant_guard.read_opening_package works out the open disputes once and hands them
--       to private.native_package_findings, which worked them out a second time.
-- 3. The time of a refund, a dispute that was lost, and their return. Giving writes them under
--    the lock of the gift, but created_at was the start of the transaction. A refund that had
--    waited for a dispute to be won was written after the win and dated before it. The books
--    place a win, which changes no line and has no entry, by that time. So they took the
--    refund first, from money that the win had yet to give back to its Fund.
--    private.book_gift_effect_entries, which writes all of these, now reads the clock once
--    under the lock, for all lines of the change. effective_at, the day of a change without a
--    day of the payment provider, stays the start of the transaction, and so do the entries of
--    a staff correction. Entries written before keep their time.
--
-- Replaced, each with the newest text before this file and the change above:
-- private.book_gift_effect_entries (20270177010000);
-- private.post_native_entry, tenant_guard.create_accounting_release (20270357366140);
-- private.accounting_gifts_left, private.native_package_findings,
-- tenant_guard.read_opening_package, private.gift_refund_made_at (20270357366765);
-- private.gift_change_happened_at (20270357366765);
-- private.provider_time, private.provider_dispute_days, private.gift_dispute_days (20270357366130).
--
-- Locks. New are the two above: FOR KEY SHARE on Funds, which the foreign key took anyway
-- a moment later. They hold up nobody who only reads or renames a Fund.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind
-- and can run again as it is. After a run that committed, a second run stops at
-- private.gift_refund_answers, which is PL/pgSQL by then, with SQLSTATE P0001
-- (raise_exception) and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_gifts_before(uuid,uuid,date)') IS NOT NULL;
-- Down: rollback_20270357366766_al3702_books_locks_and_speed.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.post_native_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_origin TEXT,
  p_person tenant_guard.command_context,
  p_entry JSONB,
  p_basis_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request JSONB := private.native_entry_request_within(
    p_entry, CASE WHEN p_origin = 'opening' THEN 500 ELSE 200 END);
  v_check RECORD;
  v_held RECORD;
  v_entry private.accounting_entries;
BEGIN
  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_origin IN ('by_hand', 'opening', 'source_fact')) IS NOT TRUE
     OR (p_origin <> 'source_fact' AND (p_person).actor_id IS NULL)
     OR (p_origin = 'by_hand' AND p_basis_sha256 IS NULL)
     OR (p_origin = 'source_fact' AND p_basis_sha256 IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT e.id, e.legal_entity_id, e.origin, e.posted_by, e.request_sha256
    INTO v_held
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF v_held.legal_entity_id <> p_legal_entity_id
       OR v_held.origin <> p_origin
       OR v_held.posted_by IS DISTINCT FROM (p_person).actor_id
       OR v_held.request_sha256 <> pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'entry_id', v_held.id
    );
  END IF;

  SELECT e.id INTO v_held
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posting_intent_id = (v_request ->> 'posting_intent_id')::UUID;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_posted', 'entry_id', v_held.id);
  END IF;

  SELECT * INTO v_check
    FROM private.native_entry_check(
      p_tenant_id, p_legal_entity_id, p_origin, p_person, v_request);

  IF v_check.refusals <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'reason', v_check.refusals #>> '{0,reason}',
      'refusals', v_check.refusals
    );
  ELSIF v_check.basis_sha256 <> p_basis_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_entry := v_check.entry;
  v_entry.id := pg_catalog.gen_random_uuid();
  v_entry.content_seal := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  v_entry.content := private.native_entry_content(v_entry, v_check.lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  -- The lines hold their Funds by a foreign key, one after the other. Giving closes a Fund
  -- together with the pinned ones in the order of their IDs, so the books take that order.
  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = p_tenant_id
      AND f.id IN (
        SELECT l.fund_id FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(fund_id UUID))
    ORDER BY f.id
      FOR KEY SHARE;

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, missionary_id, donor_restriction, expense_function, activity_region
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.missionary_id, l.donor_restriction, l.expense_function,
         l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
      expense_function TEXT, activity_region TEXT);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    p_tenant_id, v_entry.posted_by, 'accounting_entry_posted', 'accounting_entry',
    v_entry.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_entry.posted_by_assignment_id,
      'legal_entity_id', p_legal_entity_id,
      'native_preparation', v_entry.native_preparation,
      'origin', v_entry.origin,
      'entry_kind', v_entry.entry_kind,
      'entry_date', v_entry.entry_date,
      'amount', v_entry.amount,
      'correction', v_entry.correction,
      'corrects_entry_id', v_entry.corrects_entry_id,
      'content_sha256', v_entry.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'entry_id', v_entry.id
  );
END;
$$;

ALTER FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.provider_time(p_seconds JSONB)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN CASE
    WHEN pg_catalog.jsonb_typeof(p_seconds) = 'number'
     AND p_seconds #>> '{}' ~ '^[1-9][0-9]{0,10}$'
    THEN pg_catalog.to_timestamp((p_seconds #>> '{}')::DOUBLE PRECISION)
  END;
END;
$$;

ALTER FUNCTION private.provider_time(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.provider_time(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.provider_dispute_days(
  p_tenant_id UUID,
  p_account TEXT,
  p_livemode BOOLEAN,
  p_dispute_id TEXT
)
RETURNS TABLE (
  opened_at TIMESTAMPTZ,
  lost_at TIMESTAMPTZ,
  won_at TIMESTAMPTZ,
  called_off_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
ROWS 1
SET search_path = ''
SET plan_cache_mode = auto
AS $$
BEGIN
  -- A dispute holds money from the day the provider took it out of the balance. Without
  -- that, it began on the day the provider gave it. An inquiry holds no money. When it
  -- becomes a dispute, it keeps its ID and that day, so it counts from the first message
  -- that called it a dispute. The first message that says how it ended gives that day.
  RETURN QUERY
    SELECT CASE
             WHEN t.taken_at IS NOT NULL THEN t.taken_at
             WHEN t.disputed_at IS NULL OR t.was_inquiry THEN t.disputed_at
             ELSE LEAST(t.made_at, t.disputed_at)
           END, t.lost_at, t.won_at, t.called_off_at
      FROM (
        SELECT COALESCE(pg_catalog.bool_or(m.status IN (
                 'warning_needs_response', 'warning_under_review', 'warning_closed')), FALSE) AS was_inquiry,
               pg_catalog.min(m.told_at) FILTER (
                 WHERE m.status IN ('needs_response', 'under_review', 'lost', 'won')) AS disputed_at,
               pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'lost') AS lost_at,
               pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'won') AS won_at,
               pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'prevented') AS called_off_at,
               pg_catalog.min(private.provider_time(m.told -> 'created')) AS made_at,
               pg_catalog.min((
                 SELECT pg_catalog.min(private.provider_time(b.change -> 'created'))
                   FROM pg_catalog.jsonb_array_elements(
                     CASE WHEN pg_catalog.jsonb_typeof(m.told -> 'balance_transactions') = 'array'
                       THEN m.told -> 'balance_transactions' ELSE '[]'::JSONB END) AS b(change)
                  WHERE pg_catalog.jsonb_typeof(b.change -> 'amount') = 'number'
                    AND b.change ->> 'amount' LIKE '-%')) AS taken_at
          FROM (
            SELECT e.raw_payload #> '{data,object}' AS told,
                   e.raw_payload #>> '{data,object,status}' AS status,
                   e.event_created_at AS told_at
              FROM public.stripe_connect_events AS e
             WHERE e.tenant_id = p_tenant_id
               AND e.provider_account_id = p_account
               AND e.livemode = p_livemode
               AND e.event_type LIKE 'charge.dispute.%'
               AND e.raw_payload #>> '{data,object,id}' = p_dispute_id
          ) AS m
      ) AS t;
END;
$$;

ALTER FUNCTION private.provider_dispute_days(UUID, TEXT, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.provider_dispute_days(UUID, TEXT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.gift_dispute_days(p_dispute public.gift_disputes)
RETURNS TABLE (opened_at TIMESTAMPTZ, lost_at TIMESTAMPTZ, changed_at TIMESTAMPTZ)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
ROWS 1
SET search_path = ''
SET plan_cache_mode = auto
AS $$
BEGIN
  -- Where no message says it, the day Giving noted counts.
  RETURN QUERY
    SELECT COALESCE(t.opened_at, CASE WHEN p_dispute.status NOT IN ('warning', 'closed')
             THEN p_dispute.observed_at END),
           COALESCE(t.lost_at, CASE WHEN p_dispute.status = 'lost' THEN p_dispute.observed_at END),
           COALESCE(CASE p_dispute.status
                      WHEN 'lost' THEN t.lost_at
                      WHEN 'won' THEN t.won_at
                      WHEN 'closed' THEN t.called_off_at
                    END, p_dispute.observed_at)
      FROM private.provider_dispute_days(p_dispute.tenant_id, p_dispute.provider_account_ref,
        p_dispute.livemode, p_dispute.dispute_id) AS t;
END;
$$;

ALTER FUNCTION private.gift_dispute_days(public.gift_disputes) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_dispute_days(public.gift_disputes)
  FROM PUBLIC, anon, authenticated, service_role;

-- The refund totals (AL-3702) add messages to the ones this function reads, in a file that
-- may run before this one or after it. So its text is not repeated here: whatever it is now
-- becomes PL/pgSQL. Owner, mode and grants stay.
DO $answers$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef(
    'private.gift_refund_answers(private.gift_refunds)'::REGPROCEDURE);
  v_change RECORD;
BEGIN
  FOR v_change IN SELECT c.old_text, c.new_text FROM (VALUES
    (E'\n LANGUAGE sql\n', E'\n LANGUAGE plpgsql\n'),
    (E'\nAS $function$\n', E'\n SET plan_cache_mode TO ''auto''\nAS $function$\nBEGIN\n  RETURN QUERY\n'),
    (E'\n$function$\n', E'\nEND;\n$function$\n')
  ) AS c(old_text, new_text) LOOP
    IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_change.old_text, ''))
         <> pg_catalog.length(v_change.old_text) THEN
      RAISE EXCEPTION 'private.gift_refund_answers must hold this text once: %', v_change.old_text;
    END IF;
    v_text := pg_catalog.replace(v_text, v_change.old_text, v_change.new_text);
  END LOOP;
  EXECUTE v_text;
END;
$answers$;

CREATE OR REPLACE FUNCTION private.gift_refund_made_at(p_refund private.gift_refunds)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = auto
AS $$
BEGIN
  -- Until its money has left, a refund can wait for weeks, as when the balance is too
  -- low. The day the provider itself names comes first. One that waited counts from the
  -- first message that says the money had left. Any other counts from the day the provider
  -- made it or, without that, from the first message that spoke of it.
  RETURN (
    SELECT CASE
             WHEN pg_catalog.count(a.left_at) > 0 THEN pg_catalog.min(a.left_at)
             -- An undated staff answer proves the debit. Neither a return nor
             -- a later report of success says when that money left.
             WHEN pg_catalog.bool_or(a.has_left AND a.had_waited AND a.told_at IS NULL)
               THEN pg_catalog.min(a.told_at) FILTER (
                 WHERE a.has_left AND a.status NOT IN ('failed', 'canceled')
                   AND (a.returned_at IS NULL OR a.told_at < a.returned_at))
             WHEN pg_catalog.bool_and(a.has_left AND NOT a.had_waited)
               THEN LEAST(pg_catalog.min(a.made_at), pg_catalog.min(a.told_at))
             ELSE pg_catalog.min(a.told_at) FILTER (WHERE a.has_left)
           END
      FROM (
        -- A failure without a transaction ID can still date the return.
        SELECT r.*, pg_catalog.min(r.told_at) FILTER (
                 WHERE p_refund.state = 'failed' AND r.status IN ('failed', 'canceled')
               ) OVER () AS returned_at
          FROM private.gift_refund_answers(p_refund) AS r
      ) AS a
     WHERE a.has_left OR a.status IN ('pending', 'requires_action')
  );
END;
$$;

ALTER FUNCTION private.gift_refund_made_at(private.gift_refunds) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_refund_made_at(private.gift_refunds)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.gift_change_happened_at(p_entry public.posted_gift_entries)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = auto
AS $$
BEGIN
  -- A compatible report can date a loss or win after Giving wrote its entry.
  -- Only a refund is bounded by its write time. Without a date, keep the entry's.
  RETURN (
    SELECT COALESCE(CASE
      WHEN p_entry.entry_kind IN ('refund_reversal', 'refund_reinstatement') THEN LEAST(p_entry.effective_at, (
        SELECT CASE p_entry.entry_kind
                 WHEN 'refund_reversal' THEN private.gift_refund_made_at(r)
                 ELSE private.gift_refund_failed_at(r)
               END
          FROM public.posted_gifts AS g
          JOIN private.gift_refunds AS r
            ON r.tenant_id = g.tenant_id AND r.donation_id = g.donation_id
         WHERE g.tenant_id = p_entry.tenant_id
           AND g.id = p_entry.posted_gift_id
           AND r.refund_id = pg_catalog.split_part(p_entry.source_key, '/', 1)
      ))
      WHEN p_entry.entry_kind IN ('dispute_reversal', 'dispute_reinstatement') THEN (
        SELECT CASE p_entry.entry_kind WHEN 'dispute_reversal' THEN t.lost_at ELSE t.changed_at END
          FROM public.posted_gifts AS g
          JOIN public.gift_disputes AS c
            ON c.tenant_id = g.tenant_id AND c.donation_id = g.donation_id
         CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
         WHERE g.tenant_id = p_entry.tenant_id
           AND g.id = p_entry.posted_gift_id
           AND c.dispute_id = pg_catalog.split_part(p_entry.source_key, '/', 1)
      )
    END, p_entry.effective_at)
  );
END;
$$;

ALTER FUNCTION private.gift_change_happened_at(public.posted_gift_entries) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_change_happened_at(public.posted_gift_entries)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.book_gift_effect_entries(
  p_tenant uuid,
  p_gift uuid,
  p_donation uuid,
  p_source text,
  p_amount bigint,
  p_named jsonb,
  p_effect text,
  p_reinstate boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  g public.posted_gifts%ROWTYPE;
  kind text;
  source_prefix text;
  changes jsonb;
  written_at timestamptz;
BEGIN
  IF p_effect NOT IN ('refund', 'dispute') OR p_effect IS NULL THEN
    RAISE EXCEPTION 'Unknown financial effect' USING ERRCODE = '22023';
  END IF;
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;
  IF p_source IS NULL OR pg_catalog.btrim(p_source) = '' THEN
    RAISE EXCEPTION 'Missing financial source' USING ERRCODE = '22023';
  END IF;
  IF p_reinstate IS NULL THEN
    RAISE EXCEPTION 'Missing reinstatement flag' USING ERRCODE = '22023';
  END IF;
  IF p_reinstate AND (p_amount IS NULL OR p_amount <= 0) THEN
    RAISE EXCEPTION 'Invalid financial effect amount' USING ERRCODE = '22023';
  END IF;

  SELECT pg.* INTO STRICT g
    FROM public.posted_gifts pg
   WHERE pg.id = p_gift
     AND pg.tenant_id = p_tenant
     AND pg.donation_id = p_donation;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(g.id::text, 2681));

  kind := p_effect || CASE WHEN p_reinstate THEN '_reinstatement' ELSE '_reversal' END;
  source_prefix := p_source || '/';

  IF p_reinstate THEN
    SELECT pg_catalog.jsonb_object_agg(e.posted_gift_line_id, -e.amount_delta_cents)
      INTO changes
      FROM public.posted_gift_entries e
     WHERE e.tenant_id = p_tenant
       AND e.posted_gift_id = p_gift
       AND e.entry_kind = p_effect || '_reversal'
       AND e.source_key = source_prefix || e.posted_gift_line_id::text;
  ELSE
    SELECT pg_catalog.jsonb_object_agg(a.line_id, -a.cents)
      INTO changes
      FROM private.refund_allocations(p_tenant, p_gift, p_amount, p_named) a;
  END IF;

  IF changes IS NULL THEN
    RAISE EXCEPTION 'Missing payment allocations' USING ERRCODE = '55000';
  END IF;

  IF (
    SELECT pg_catalog.sum(n.value::bigint)
      FROM pg_catalog.jsonb_each_text(changes) n
  ) IS DISTINCT FROM (CASE WHEN p_reinstate THEN p_amount ELSE -p_amount END) THEN
    RAISE EXCEPTION 'Unbalanced payment allocations' USING ERRCODE = '23514';
  END IF;

  -- now() is the start of the transaction, and this one may have waited for the gift since.
  -- What it waited for came first, so the time is read here, once for all lines.
  written_at := pg_catalog.clock_timestamp();

  INSERT INTO public.posted_gift_entries (
    tenant_id,
    posted_gift_id,
    posted_gift_line_id,
    legal_entity_id,
    currency,
    entry_kind,
    source_key,
    amount_delta_cents,
    created_at
  )
  SELECT p_tenant,
         p_gift,
         n.key::uuid,
         g.legal_entity_id,
         g.currency,
         kind,
         source_prefix || n.key,
         n.value::bigint,
         written_at
    FROM pg_catalog.jsonb_each_text(changes) n
   ORDER BY n.key::uuid;

  RETURN changes;
END $function$;

ALTER FUNCTION private.book_gift_effect_entries(UUID, UUID, UUID, TEXT, BIGINT, JSONB, TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.book_gift_effect_entries(UUID, UUID, UUID, TEXT, BIGINT, JSONB, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.book_gift_effect_entries(UUID, UUID, UUID, TEXT, BIGINT, JSONB, TEXT, BOOLEAN) TO tenant_guard;

-- One plan for a handful of gifts and for ten thousand is wrong for one of them, so each
-- call is planned for the gifts it names.
CREATE OR REPLACE FUNCTION private.accounting_gifts_left(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before DATE,
  p_gift_ids UUID[]
)
RETURNS TABLE (
  posted_gift_id UUID,
  line_number INTEGER,
  fund_id UUID,
  books_fund_id UUID,
  amount BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
DECLARE
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gifts_left: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  RETURN QUERY
    WITH gift AS (
      SELECT g.id
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND g.gift_date < p_before
         AND g.id = ANY (p_gift_ids)
    ), entry AS (
      SELECT e.id, e.posted_gift_id AS gift_id, e.posted_gift_line_id AS line_id,
             e.amount_delta_cents AS delta,
             CASE WHEN e.entry_kind NOT IN ('dispute_reversal', 'dispute_reinstatement')
                    AND (e.effective_at AT TIME ZONE v_zone)::DATE < p_before THEN TRUE
               ELSE (private.gift_change_happened_at(e) AT TIME ZONE v_zone)::DATE < p_before
             END AS earlier
        FROM gift
        JOIN public.posted_gift_entries AS e
          ON e.tenant_id = p_tenant_id AND e.posted_gift_id = gift.id
    ), change AS (
      SELECT e.line_id, pg_catalog.sum(e.delta) AS delta
        FROM entry AS e
       WHERE e.earlier AND e.line_id IS NOT NULL
       GROUP BY e.line_id
    ), replayed AS (
      -- An old change names no line. Giving's own rule says which lines it took from.
      SELECT h.line_id, h.cents
        FROM (
          SELECT e.gift_id,
                 COALESCE(pg_catalog.array_agg(e.id) FILTER (WHERE NOT e.earlier),
                          ARRAY[]::UUID[]) AS later
            FROM entry AS e
           GROUP BY e.gift_id
          HAVING pg_catalog.bool_or(e.earlier AND e.line_id IS NULL)
        ) AS o
       CROSS JOIN LATERAL private.historic_designated_balances(
         p_tenant_id, o.gift_id, o.later) AS h
    ), line AS MATERIALIZED (
      SELECT t.posted_gift_id, t.line_number, t.fund_id, t.missionary_id,
             GREATEST(0, COALESCE(h.cents, t.amount + COALESCE(c.delta, 0)))::BIGINT AS amount
        FROM gift
        JOIN private.posted_gift_line_targets AS t
          ON t.tenant_id = p_tenant_id AND t.posted_gift_id = gift.id
        LEFT JOIN change AS c ON c.line_id = t.id
        LEFT JOIN replayed AS h ON h.line_id = t.id
    )
    SELECT l.posted_gift_id, l.line_number, l.fund_id,
           CASE WHEN l.missionary_id IS NULL THEN l.fund_id ELSE b.fund_id END, l.amount
      FROM line AS l
      LEFT JOIN private.accounting_open_program_funds(
             p_tenant_id, p_legal_entity_id,
             ARRAY(SELECT DISTINCT w.missionary_id FROM line AS w
                    WHERE w.missionary_id IS NOT NULL)) AS b
        ON b.missionary_id = l.missionary_id;
END;
$$;

ALTER FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) IS
  'What each line of the gifts it is asked for, of a Legal Entity and dated before a day, still had when that day began, and its Fund today: its amount minus what went back or was corrected until then. fund_id is the Fund the line names, NULL when it was given directly to a missionary. books_fund_id is the Fund it stands in in the books: for a line toward a missionary, named directly or by a Fund of their own, the program Fund the mapping in force gives them while Giving has it open, and otherwise NULL. It never says which missionary. private.accounting_gifts_before adds up all gifts (AL-3702).';


CREATE FUNCTION private.accounting_gifts_before(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before DATE
)
RETURNS TABLE (fund_id UUID, gifts BIGINT, amount BIGINT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
DECLARE
  v_changed UUID[];
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gifts_before: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  -- These books are in US dollars. private.accounting_gifts_left has the rule for what is
  -- left of a gift, but it looks at each line by itself. A gift that nothing happened to
  -- has every line as it was given, and nearly all gifts are like that, so those are added
  -- up here and only the others are asked there.
  v_changed := ARRAY(
    SELECT g.id
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.gift_date < p_before
       AND g.currency = 'usd'
       AND g.id IN (
         SELECT e.posted_gift_id FROM public.posted_gift_entries AS e
          WHERE e.tenant_id = p_tenant_id
         UNION ALL
         SELECT s.posted_gift_id FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = p_tenant_id));

  -- The two halves of the lines each have an index that holds all that is read of them.
  RETURN QUERY
    SELECT p.fund_id, pg_catalog.sum(p.gifts)::BIGINT, pg_catalog.sum(p.amount)::BIGINT
      FROM (
        SELECT t.fund_id, pg_catalog.count(*) AS gifts, pg_catalog.sum(t.amount) AS amount
          FROM (
            SELECT l.fund_id, l.posted_gift_id, pg_catalog.sum(l.amount) AS amount
              FROM public.posted_gifts AS g
              JOIN (
                SELECT a.posted_gift_id, a.fund_id, a.amount
                  FROM public.posted_gift_lines AS a
                 WHERE a.tenant_id = p_tenant_id AND NOT a.is_fee_cover
                UNION ALL
                SELECT a.posted_gift_id, a.fund_id, a.amount
                  FROM public.posted_gift_lines AS a
                 WHERE a.tenant_id = p_tenant_id AND a.is_fee_cover
              ) AS l ON l.posted_gift_id = g.id
             WHERE g.tenant_id = p_tenant_id
               AND g.legal_entity_id = p_legal_entity_id
               AND g.gift_date < p_before
               AND g.currency = 'usd'
               AND g.id <> ALL (v_changed)
             GROUP BY l.fund_id, l.posted_gift_id
          ) AS t
         GROUP BY t.fund_id
        UNION ALL
        SELECT k.fund_id, pg_catalog.count(DISTINCT k.posted_gift_id), pg_catalog.sum(k.amount)
          FROM private.accounting_gifts_left(
            p_tenant_id, p_legal_entity_id, p_before, v_changed) AS k
         WHERE k.amount > 0
         GROUP BY k.fund_id
      ) AS p
     GROUP BY p.fund_id;
END;
$$;

ALTER FUNCTION private.accounting_gifts_before(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gifts_before(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gifts_before(UUID, UUID, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gifts_before(UUID, UUID, DATE) IS
  'How many gifts in US dollars of a Legal Entity dated before a day still had money in each Fund that Giving names when that day began, and how much. No Fund: given directly to a missionary. The same as adding up private.accounting_gifts_left over all of them, without looking at each line of a gift that never changed. Nothing is stored (AL-3702).';

DROP FUNCTION private.native_package_findings(UUID, UUID, JSONB);

CREATE FUNCTION private.native_package_findings(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_answers JSONB,
  p_disputes JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH line AS MATERIALIZED (
    SELECT l.*, p_answers ->> 'outside_books' = 'exist' AS old_books,
           l.account_role IN ('conditional_gift_liability', 'agent_gift_liability',
                              'processor_dispute_receivable') AS of_gift,
           l.account_role = 'net_assets_with_donor_restrictions' AS restricted,
           (p_answers ->> 'opening_date')::DATE AS opening_date
      FROM private.native_package_lines(p_answers) AS l
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
  ), rule AS (
    SELECT COALESCE(v.content::JSONB #>> '{choices,native_books,opening_restriction_evidence}',
                    'not_decided') AS evidence
      FROM (SELECT 1) AS asked
      LEFT JOIN private.accounting_policy_in_force(
        p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE
  ), named_gift AS MATERIALIZED (
    -- The line may name a posted gift or its donation. Look up each distinct name
    -- once by either key. If both keys name the same gift, it still counts once.
    SELECT n.reference, n.opening_date, g.id, g.donation_id, g.gift_date
      FROM (SELECT DISTINCT gift_id AS reference, opening_date FROM line WHERE gift_id IS NOT NULL) AS n
     CROSS JOIN LATERAL (
       SELECT p.id, p.donation_id, p.gift_date FROM public.posted_gifts AS p
        WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
          AND p.id = n.reference
       UNION
       SELECT p.id, p.donation_id, p.gift_date FROM public.posted_gifts AS p
        WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
          AND p.donation_id = n.reference
     ) AS g
  ), gift_part AS MATERIALIZED (
    SELECT k.posted_gift_id, k.books_fund_id AS fund_id,
           pg_catalog.sum(k.amount)::BIGINT AS amount
      FROM (
        SELECT pg_catalog.min(g.opening_date) AS opening_date, pg_catalog.array_agg(g.id) AS ids
          FROM named_gift AS g
      ) AS n
     CROSS JOIN private.accounting_gifts_left(
       p_tenant_id, p_legal_entity_id, n.opening_date, n.ids) AS k
     WHERE n.ids IS NOT NULL
     GROUP BY k.posted_gift_id, k.books_fund_id
  ), mentioned AS MATERIALIZED (
    -- Every ID in a line that is for a gift, also in a person's own words.
    SELECT l.gift_id AS id
      FROM line AS l
     WHERE l.of_gift AND l.balance <> 0 AND l.gift_id IS NOT NULL
    UNION
    SELECT w.word[1]::UUID
      FROM line AS l
     CROSS JOIN LATERAL pg_catalog.regexp_matches(pg_catalog.lower(l.gift_reference),
       '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', 'g') AS w(word)
     WHERE l.of_gift AND l.balance <> 0
  ), unfinished AS MATERIALIZED (
    SELECT DISTINCT u.donation_id::TEXT AS donation_id, u.posted_gift_id::TEXT AS posted_gift_id
      FROM (
        SELECT pg_catalog.array_agg(d.id) AS ids
          FROM (SELECT pg_catalog.array_agg(m.id) AS ids FROM mentioned AS m) AS w
         CROSS JOIN LATERAL (
           -- An array, so that each gift is found by its index and not among all of them.
           SELECT w.ids || ARRAY(
             SELECT g.donation_id FROM public.posted_gifts AS g
              WHERE g.tenant_id = p_tenant_id AND g.id = ANY (w.ids)) AS ids
         ) AS k
          JOIN public.donations AS d
            ON d.tenant_id = p_tenant_id AND d.id = ANY (k.ids)
        HAVING pg_catalog.count(*) > 0
      ) AS n
     CROSS JOIN private.accounting_gift_changes_unfinished(
       p_tenant_id, p_legal_entity_id, NULL, n.ids) AS u
  ), checked AS (
    SELECT l.*, f.shows, r.evidence, n.fund_kind,
           g.id AS known_gift, g.gift_date,
           k.amount AS gift_left,
           EXISTS (SELECT 1 FROM unfinished AS u
                    WHERE u.donation_id = g.donation_id::TEXT
                       OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), u.donation_id) > 0
                       OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), u.posted_gift_id) > 0
                  ) AS change_unfinished,
           pg_catalog.count(*) FILTER (WHERE l.of_gift AND l.balance <> 0) OVER (
             PARTITION BY l.account_role, l.fund_id,
                          COALESCE(g.id::TEXT, pg_catalog.lower(l.gift_reference))
           ) AS same_gift,
           pg_catalog.sum(-l.balance) FILTER (
             WHERE l.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
           ) OVER (PARTITION BY l.fund_id, g.id) AS owed_on_gift
      FROM line AS l
     CROSS JOIN rule AS r
      LEFT JOIN private.accounting_opening_files AS f
        ON f.tenant_id = p_tenant_id
       AND f.legal_entity_id = p_legal_entity_id
       AND f.file_id = l.file_id
      LEFT JOIN public.funds AS n
        ON n.tenant_id = p_tenant_id
       AND n.legal_entity_id = p_legal_entity_id
       AND n.id = l.fund_id
      LEFT JOIN named_gift AS g ON g.reference = l.gift_id
      LEFT JOIN gift_part AS k
        ON k.posted_gift_id = g.id AND k.fund_id = l.fund_id
  ), dispute AS MATERIALIZED (
    -- A page that already worked out the disputes of this package hands them over.
    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing
      FROM private.native_package_disputes(p_tenant_id, p_legal_entity_id, p_answers) AS d
     WHERE p_disputes IS NULL
    UNION ALL
    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing
      FROM pg_catalog.jsonb_to_recordset(p_disputes) AS d(
             reference UUID, unrecorded BOOLEAN, shared_lines INTEGER[], fund_id UUID,
             without_program_fund BOOLEAN, missing BIGINT)
  ), found AS (
    SELECT 1 AS part, c.line, x.place, x.reason, NULL::UUID AS fund_id, x.amount,
           NULL::UUID AS reference
      FROM checked AS c
     CROSS JOIN LATERAL (VALUES
       (1, CASE
             WHEN c.account IS NULL THEN 'account_missing'
             WHEN c.account_role IS NULL THEN 'account_unknown'
             ELSE private.native_entry_role_problem(c.account_role, 'opening')
           END, NULL::BIGINT),
       (2, CASE
             WHEN c.fund_id IS NULL THEN 'fund_missing'
             WHEN c.fund_kind IS NULL THEN 'fund_unknown'
             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
           END, NULL),
       (3, CASE
             WHEN c.balance IS NULL
               OR (c.balance = 0 AND COALESCE(c.closing_balance, 0) = 0) THEN 'balance_missing'
             WHEN (c.account_role = 'processor_dispute_receivable' AND c.balance < 0)
               OR (c.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
                   AND c.balance > 0)
               OR (c.restricted AND c.balance > 0 AND c.perpetual IS NOT TRUE)
               THEN 'balance_on_wrong_side'
           END, NULL),
       (4, CASE
             WHEN NOT c.old_books THEN CASE
               WHEN c.closing_balance IS NOT NULL THEN 'closing_not_expected'
               WHEN c.source IS NULL THEN 'source_missing'
             END
             WHEN c.closing_balance IS NULL THEN 'closing_missing'
             WHEN c.balance <> c.closing_balance AND c.reason IS NULL
               THEN 'difference_without_reason'
           END, CASE WHEN c.old_books THEN c.balance - c.closing_balance END),
       (5, CASE WHEN c.restricted AND c.balance <> 0 AND c.purpose IS NULL
             THEN 'purpose_missing' END, NULL),
       (6, CASE WHEN c.restricted AND c.balance <> 0 THEN CASE
             WHEN c.perpetual IS NULL THEN 'duration_missing'
             WHEN c.perpetual AND c.ends_on IS NOT NULL THEN 'perpetual_with_end'
             WHEN c.ends_on < c.opening_date THEN 'restriction_ended'
           END END, NULL),
       (7, CASE
             WHEN c.file_id IS NOT NULL AND c.shows IS NULL THEN 'evidence_unknown'
             WHEN c.balance = 0 THEN NULL
             WHEN c.restricted AND c.evidence = 'not_decided' THEN 'evidence_rule_not_decided'
             WHEN c.restricted AND c.shows IS NULL THEN 'evidence_missing'
             WHEN c.restricted AND c.shows <> c.evidence THEN 'evidence_of_other_kind'
             WHEN c.account_role = 'accrued_expense' AND c.shows IS NULL THEN 'bills_missing'
             WHEN c.account_role = 'accrued_expense'
               AND c.shows NOT IN ('unpaid_bills', 'other_record') THEN 'evidence_of_other_kind'
           END, NULL),
       (8, CASE WHEN c.of_gift AND c.balance <> 0 THEN CASE
             WHEN pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 0 THEN 'gift_missing'
             WHEN pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 2 THEN 'gift_named_twice'
             WHEN c.gift_id IS NOT NULL AND c.known_gift IS NULL THEN 'gift_unknown'
             WHEN c.gift_date >= c.opening_date THEN 'gift_after_opening'
             WHEN c.gift_id IS NOT NULL AND c.gift_left IS NULL THEN 'gift_of_other_fund'
             WHEN c.same_gift > 1 THEN 'gift_repeated'
             WHEN pg_catalog.abs(c.balance) > c.gift_left THEN 'gift_amount_too_large'
             -- What is held under a condition and what is held for someone else are parts
             -- of one gift. What the provider keeps back in a dispute is not.
             WHEN c.account_role <> 'processor_dispute_receivable'
               AND c.owed_on_gift > c.gift_left THEN 'gift_owed_too_much'
           END END, CASE WHEN c.same_gift = 1 AND c.gift_date < c.opening_date
             AND pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 1
             THEN NULLIF(GREATEST(0, CASE
               WHEN pg_catalog.abs(c.balance) > c.gift_left
                 OR c.account_role = 'processor_dispute_receivable'
               THEN pg_catalog.abs(c.balance) ELSE c.owed_on_gift END - c.gift_left), 0)::BIGINT
           END),
       -- What is left of this gift isn't known for sure, whatever the day of the change.
       (9, CASE WHEN c.of_gift AND c.balance <> 0 AND c.change_unfinished
             THEN 'gift_change_unfinished' END, NULL)
     ) AS x(place, reason, amount)
    UNION ALL
    SELECT 2, NULL, 1, 'lines_missing', NULL, NULL, NULL
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
       AND NOT EXISTS (SELECT 1 FROM line AS l WHERE l.balance <> 0)
    UNION ALL
    SELECT 2, NULL, 2, 'fund_unbalanced', l.fund_id, pg_catalog.sum(l.balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.fund_id IS NOT NULL
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(l.balance) <> 0
    UNION ALL
    SELECT 2, NULL, 3, 'closing_unbalanced', NULL, pg_catalog.sum(l.closing_balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.old_books
    HAVING pg_catalog.sum(l.closing_balance) <> 0
    UNION ALL
    SELECT 2, NULL, 4, 'fund_loans_unequal', NULL, pg_catalog.sum(l.balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.account_role IN ('due_from_other_funds', 'due_to_other_funds')
    HAVING pg_catalog.sum(l.balance) <> 0
    UNION ALL
    SELECT 2, NULL, 5, CASE p_answers #>> '{package,old_books_after_opening}'
             WHEN 'none' THEN NULL
             WHEN 'exist' THEN 'old_books_not_closed'
             ELSE 'old_books_not_answered'
           END, NULL, NULL, NULL
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
       AND p_answers ->> 'outside_books' = 'exist'
    UNION ALL
    SELECT 2, NULL, 6,
           CASE WHEN d.without_program_fund THEN 'dispute_without_program_fund'
                ELSE 'dispute_not_carried' END,
           d.fund_id, d.missing, d.reference
      FROM dispute AS d
     WHERE d.missing <> 0
    UNION ALL
    SELECT DISTINCT 2, NULL::INTEGER, 6, 'dispute_not_recorded', NULL::UUID, NULL::BIGINT,
           d.reference
      FROM dispute AS d
     WHERE d.unrecorded
    UNION ALL
    SELECT DISTINCT 1, s.line, 10, 'gifts_on_one_line', NULL::UUID, NULL::BIGINT, NULL::UUID
      FROM dispute AS d
     CROSS JOIN LATERAL pg_catalog.unnest(d.shared_lines) AS s(line)
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
             'reason', f.reason, 'line', f.line, 'fund_id', f.fund_id, 'amount', f.amount,
             'reference', f.reference))
           ORDER BY f.part, f.line, f.place, f.reference, f.fund_id), '[]'::JSONB)
    FROM found AS f
   WHERE f.reason IS NOT NULL;
$$;

ALTER FUNCTION private.native_package_findings(UUID, UUID, JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_findings(UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_findings(UUID, UUID, JSONB, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_findings(UUID, UUID, JSONB, JSONB) IS
  'What an opening package still lacks, by line, by Fund or by gift with an open dispute, or an empty list. Always empty for books that start from nothing. Codes, places, Funds, amounts and IDs only (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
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
  v_ids UUID[];
  v_release private.accounting_releases;
  v_release_id UUID;
  v_periods DATE[];
  v_candidate RECORD;
  v_gift RECORD;
  v_admitted JSONB;
  v_intents UUID[];
  v_mapped RECORD;
  v_evidence TEXT;
  v_posting RECORD;
  v_posted JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.release');

  v_release_id := pg_catalog.gen_random_uuid();
  v_intents := ARRAY[]::UUID[];

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT u.id ORDER BY u.id) INTO v_ids
    FROM pg_catalog.unnest(p_posted_gift_ids) AS u(id);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_review_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR v_ids IS NULL
     OR pg_catalog.array_position(v_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(v_ids) <> pg_catalog.cardinality(p_posted_gift_ids) THEN
    RAISE EXCEPTION 'accounting_release_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(
      p_reason, '[[:space:][:cntrl:]]+', ' ', 'g')) END;
  v_problem := CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN (SELECT p.stopped_by FROM private.accounting_release_part(v_ctx.tenant_id, v_ids) AS p)
         IS NOT NULL THEN 'too_many_gifts'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', v_problem);
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.release');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_intent:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_release
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.command_id = p_command_id;

  IF FOUND THEN
    IF (v_release.released_by = v_ctx.actor_id
        AND v_release.legal_entity_id = v_entity
        AND v_release.review_sha256 = p_review_sha256
        AND v_release.reason = v_reason
        AND v_ids = (
          SELECT pg_catalog.array_agg(g.posted_gift_id ORDER BY g.posted_gift_id)
            FROM private.accounting_release_gifts AS g
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.release_id = v_release.id)) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'release_id', v_release.id,
      'sequence', v_release.sequence
    );
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT
           pg_catalog.date_trunc('month', g.gift_date::TIMESTAMP)::DATE)
    INTO v_periods
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.legal_entity_id = v_entity
     AND g.id = ANY (v_ids);

  IF v_periods IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF pg_catalog.cardinality(v_periods) > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
  END IF;

  PERFORM private.accounting_source_admission(
    v_ctx.tenant_id, v_entity, 'posted_contributions', 1, 'posted_contribution');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_candidate
    FROM private.accounting_release_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, v_periods[1], v_ids);

  IF v_candidate.blocks <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', v_candidate.blocks -> 0 -> 'reason');
  ELSIF v_candidate.content_sha256 IS DISTINCT FROM p_review_sha256
        OR pg_catalog.jsonb_array_length(v_candidate.gifts) <> pg_catalog.cardinality(v_ids)
        OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_candidate.gifts) AS g(gift)
           WHERE g.gift ->> 'state' <> 'in') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  BEGIN
    FOR v_gift IN
      SELECT (g.gift ->> 'posted_gift_id')::UUID AS posted_gift_id,
             (g.gift ->> 'revision')::INTEGER AS revision,
             g.gift ->> 'intent_sha256' AS intent_sha256,
             g.gift ->> 'effect_sha256' AS effect_sha256
        FROM pg_catalog.jsonb_array_elements(v_candidate.content::JSONB -> 'gifts')
             WITH ORDINALITY AS g(gift, place)
       ORDER BY g.place
    LOOP
      v_admitted := tenant_guard.admit_posted_gift_to_accounting(
        v_ctx.tenant_id, v_entity, v_gift.posted_gift_id, v_gift.revision,
        pg_catalog.md5(p_command_id::TEXT || ':' || v_gift.posted_gift_id::TEXT)::UUID);

      IF (v_admitted ->> 'outcome' = 'applied'
          AND v_admitted ->> 'intent_sha256' = v_gift.intent_sha256
          AND v_admitted ->> 'effect_sha256' = v_gift.effect_sha256) IS NOT TRUE THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;

      v_intents := v_intents || (v_admitted ->> 'posting_intent_id')::UUID;
    END LOOP;

    SELECT * INTO v_mapped
      FROM private.accounting_mapping_coverage(
        v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions',
        v_candidate.mapping_version, v_intents);

    IF v_mapped.outcome IS DISTINCT FROM 'covered' THEN
      RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
    END IF;

    INSERT INTO private.accounting_releases (
      id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
      period_start, currency, gift_count, amount, policy_version, mapping_version,
      review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
      reason, released_by, released_by_assignment_id, command_id
    )
    SELECT v_release_id, v_ctx.tenant_id, v_entity,
           COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                      WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity), 0) + 1,
           'core_ledger', v_candidate.native_preparation, 'posted_contributions', v_periods[1],
           c.content ->> 'currency', (c.content #>> '{totals,gifts}')::INTEGER,
           (c.content #>> '{totals,amount}')::BIGINT,
           v_candidate.policy_version, v_candidate.mapping_version,
           v_candidate.content, v_candidate.content_sha256, v_mapped.content, v_mapped.content_sha256,
           v_reason, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      FROM (SELECT v_candidate.content::JSONB AS content) AS c
    RETURNING * INTO v_release;

    INSERT INTO private.accounting_release_gifts (
      tenant_id, release_id, legal_entity_id, currency, ordinal, posting_intent_id, posted_gift_id
    )
    SELECT v_ctx.tenant_id, v_release_id, v_entity, v_release.currency, u.place,
           i.id, i.posted_gift_id
      FROM pg_catalog.unnest(v_intents) WITH ORDINALITY AS u(id, place)
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = v_ctx.tenant_id AND i.id = u.id;

    -- Each gift is an entry of its own. All Funds of the release first, in one order, or two
    -- gifts could take theirs the other way round than Giving when it closes a Fund.
    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = v_ctx.tenant_id
        AND f.id IN (
          SELECT l.fund_id FROM private.accounting_effect_lines AS l
           WHERE l.tenant_id = v_ctx.tenant_id AND l.posting_intent_id = ANY (v_intents))
      ORDER BY f.id
        FOR KEY SHARE;

    FOR v_posting IN
      SELECT i.id, i.posted_gift_id, i.accounting_date, (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'account_role', l.account_role,
                          'debit_amount', l.debit_amount,
                          'credit_amount', l.credit_amount,
                          'fund_id', l.fund_id,
                          'missionary_id', l.missionary_id,
                          'donor_restriction', l.donor_restriction)
                        ORDER BY l.ordinal)
                 FROM private.accounting_effect_lines AS l
                WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id) AS lines
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = v_ctx.tenant_id AND g.release_id = v_release_id
       ORDER BY g.ordinal
    LOOP
      v_posted := private.post_native_entry(
        v_ctx.tenant_id, v_entity, 'source_fact', v_ctx,
        pg_catalog.jsonb_build_object(
          'entry_date', v_posting.accounting_date,
          'entry_kind', 'release',
          'reason', v_reason,
          'posting_intent_id', v_posting.id,
          'lines', v_posting.lines),
        NULL,
        pg_catalog.md5(
          p_command_id::TEXT || ':entry:' || v_posting.posted_gift_id::TEXT)::UUID,
        p_correlation_id);

      IF v_posted ->> 'outcome' <> 'applied' THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;
    END LOOP;

    v_evidence := private.accounting_release_evidence(v_ctx.tenant_id, v_release_id);

    INSERT INTO private.accounting_evidence_artifacts (
      tenant_id, release_id, content, content_sha256
    )
    VALUES (
      v_ctx.tenant_id, v_release_id, v_evidence,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_evidence, 'UTF8')), 'hex')
    );
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_release_created', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'release_id', v_release.id,
      'sequence', v_release.sequence,
      'period_start', v_release.period_start,
      'gift_count', v_release.gift_count,
      'review_sha256', v_release.review_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'release_id', v_release.id,
    'sequence', v_release.sequence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_opening_package(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET jit = off
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_shown private.accounting_native_preparations;
  v_outcome TEXT;
  v_answers JSONB;
  v_first BIGINT;
  v_disputes JSONB;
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

  SELECT p.* INTO v_shown
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package');

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'package_unknown');
  END IF;

  v_answers := v_shown.content::JSONB -> 'answers';

  SELECT d.outcome INTO v_outcome
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.preparation = v_shown.preparation;

  SELECT COALESCE(pg_catalog.max(d.preparation), 0) + 1 INTO v_first
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.preparation < v_shown.preparation
     AND d.outcome <> 'replaced';

  -- The findings and the list below speak of the same disputes.
  IF v_outcome IS NULL THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d)), '[]'::JSONB) INTO v_disputes
      FROM private.native_package_disputes(v_ctx.tenant_id, v_entity, v_answers) AS d;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', v_shown.preparation,
    'content_sha256', v_shown.content_sha256,
    'state', COALESCE(v_outcome, 'open'),
    'attested', v_shown.attested,
    'saved_at', v_shown.attested_at,
    'saved_by_name', NULLIF(
      private.profile_display_name(v_shown.attested_by), v_shown.attested_by::TEXT),
    'outside_books', v_answers ->> 'outside_books',
    'old_books_after_opening', v_answers #>> '{package,old_books_after_opening}',
    'entry_id', (
      SELECT e.id FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_shown.preparation
         AND e.origin = 'opening'
    ),
    'findings', CASE WHEN v_outcome IS NULL
      THEN private.native_package_findings(
        v_ctx.tenant_id, v_entity, v_answers, v_disputes)
      ELSE '[]'::JSONB END,
    'lines', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) ORDER BY l.line), '[]'::JSONB)
        FROM private.native_package_lines(v_answers) AS l
    ),
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', t.fund_id,
               'fund_name', (
                 SELECT f.name FROM public.funds AS f
                  WHERE f.tenant_id = v_ctx.tenant_id
                    AND f.legal_entity_id = v_entity
                    AND f.id = t.fund_id
                    AND f.fund_kind <> 'missionary'),
               'debit_amount', t.debits,
               'credit_amount', t.credits,
               'closing_balance', t.closing) ORDER BY t.place), '[]'::JSONB)
        FROM (
          SELECT l.fund_id, pg_catalog.min(l.line) AS place,
                 COALESCE(pg_catalog.sum(l.balance) FILTER (WHERE l.balance > 0), 0) AS debits,
                 COALESCE(-pg_catalog.sum(l.balance) FILTER (WHERE l.balance < 0), 0) AS credits,
                 pg_catalog.sum(l.closing_balance) AS closing
            FROM private.native_package_lines(v_answers) AS l
           WHERE l.fund_id IS NOT NULL
           GROUP BY l.fund_id
        ) AS t
    ),
    'fund_choices', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', f.id, 'fund_name', f.name) ORDER BY f.name, f.id), '[]'::JSONB)
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.fund_kind <> 'missionary'
    ),
    'files', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'file_id', f.file_id,
               'shows', f.shows,
               'label', f.label,
               'kept_at', f.kept_at,
               'kept_by_name', NULLIF(
                 private.profile_display_name(f.kept_by), f.kept_by::TEXT)
             ) ORDER BY f.kept_at, f.file_id), '[]'::JSONB)
        FROM private.accounting_opening_files AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
    ),
    'gifts_before', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', t.fund_id,
               'fund_name', f.name,
               'gifts', t.gifts,
               'amount', t.amount) ORDER BY f.name, t.fund_id), '[]'::JSONB)
        FROM (
          SELECT k.fund_id, k.gifts, k.amount
            FROM private.accounting_gifts_before(
              v_ctx.tenant_id, v_entity, v_shown.opening_date) AS k
        ) AS t
        LEFT JOIN public.funds AS f
          ON f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.id = t.fund_id
         AND f.fund_kind <> 'missionary'
    ),
    'open_disputes', CASE WHEN v_outcome IS NULL THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'gift_id', t.gift_id,
               'reference', t.reference,
               'gift_date', t.gift_date,
               'amount', t.disputed,
               'beyond', t.beyond,
               'unrecorded', t.unrecorded,
               'parts', t.parts) ORDER BY t.gift_date, t.reference), '[]'::JSONB)
        FROM (
          SELECT c.gift_id, c.reference, c.gift_date, c.disputed, c.beyond, c.unrecorded,
                 COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'fund_id', c.fund_id,
                   'fund_name', f.name,
                   'without_program_fund', c.without_program_fund,
                   'amount', c.share,
                   'carried', c.carried) ORDER BY c.without_program_fund, f.name, c.fund_id)
                   FILTER (WHERE c.share <> 0 OR c.carried <> 0), '[]'::JSONB) AS parts
            FROM pg_catalog.jsonb_to_recordset(v_disputes) AS c(
                   gift_id UUID, reference UUID, gift_date DATE, disputed BIGINT, beyond BIGINT,
                   unrecorded BOOLEAN, fund_id UUID, without_program_fund BOOLEAN,
                   share BIGINT, carried BIGINT, missing BIGINT)
            LEFT JOIN public.funds AS f
              ON f.tenant_id = v_ctx.tenant_id
             AND f.legal_entity_id = v_entity
             AND f.id = c.fund_id
           GROUP BY c.gift_id, c.reference, c.gift_date, c.disputed, c.beyond, c.unrecorded
          HAVING c.beyond > 0 OR c.unrecorded OR pg_catalog.bool_or(c.missing <> 0)
        ) AS t
    ) ELSE '[]'::JSONB END,
    'version', v_shown.preparation - v_first + 1,
    'versions', (
      SELECT pg_catalog.jsonb_agg(v.version ORDER BY v.preparation DESC)
        FROM (
          SELECT p.preparation, pg_catalog.jsonb_build_object(
                   'preparation', p.preparation,
                   'version', p.preparation - v_first + 1,
                   'saved_at', p.attested_at,
                   'saved_by_name', NULLIF(
                     private.profile_display_name(p.attested_by), p.attested_by::TEXT)
                 ) AS version
            FROM private.accounting_native_preparations AS p
           WHERE p.tenant_id = v_ctx.tenant_id
             AND p.legal_entity_id = v_entity
             AND p.preparation BETWEEN v_first AND v_shown.preparation
           ORDER BY p.preparation DESC
           LIMIT 20
        ) AS v
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_opening_package(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_opening_package(UUID, UUID, BIGINT)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
