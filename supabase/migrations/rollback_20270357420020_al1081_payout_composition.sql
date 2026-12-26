-- Rollback of 20270357420020_al1081_payout_composition.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that calls these functions is rolled back. It
-- refuses while any snapshot is kept, because a snapshot is evidence. It puts the
-- worker's pass back to three stages. A pass that is reading a list ends here: what it
-- kept stays, and the next pass begins with the balance.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.settlement_accounts, private.settlement_snapshots IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.settlement_snapshots) THEN
    RAISE EXCEPTION 'settlement snapshots are kept; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_payout(UUID, UUID, TEXT, TEXT, INTEGER);
DROP FUNCTION public.read_payouts(UUID, UUID, TIMESTAMPTZ, TEXT, INTEGER);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.read_payout(UUID, UUID, TEXT, TEXT, INTEGER);
DROP FUNCTION tenant_guard.read_payouts(UUID, UUID, TIMESTAMPTZ, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION tenant_guard.record_settlement_page(
  p_tenant_id UUID, p_account_id UUID, p_ticket UUID, p_page JSONB)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_account RECORD;
  v_state private.settlement_accounts%ROWTYPE;
  v_refusal TEXT;
  v_now TIMESTAMPTZ;
  v_stage TEXT;
  v_items JSONB;
  v_from TIMESTAMPTZ;
  v_last JSONB;
  v_bad TEXT;
  v_class TEXT;
  v_kept INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001',
      DETAIL = 'Keeping settlement evidence runs only at READ COMMITTED.';
  END IF;
  SELECT a.provider_account_id, a.livemode INTO v_account
    FROM public.payment_provider_accounts AS a WHERE a.id = p_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;
  IF v_account.livemode IS NOT FALSE THEN
    RAISE EXCEPTION 'live_mode_refused' USING ERRCODE = '22023',
      DETAIL = 'Only a test-mode account is read.';
  END IF;
  SELECT s.* INTO v_state FROM private.settlement_accounts AS s
   WHERE s.provider_account_id = v_account.provider_account_id
     AND s.livemode = v_account.livemode
     FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_state.ticket IS DISTINCT FROM p_ticket OR v_state.ticket IS NULL
     OR v_state.lease_until <= v_now THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'lease_lost');
  END IF;
  v_refusal := private.settlement_read_refusal(
    p_tenant_id, v_account.provider_account_id, v_account.livemode);
  IF v_refusal IS NOT NULL THEN
    UPDATE private.settlement_accounts AS s SET ticket = NULL, lease_until = NULL
     WHERE s.id = v_state.id;
    RETURN pg_catalog.jsonb_build_object('outcome', v_refusal);
  END IF;

  v_stage := v_state.pass_stage;
  v_items := p_page -> 'items';
  IF (pg_catalog.jsonb_typeof(p_page) = 'object'
      AND pg_catalog.jsonb_typeof(p_page -> 'account') = 'string'
      AND pg_catalog.jsonb_typeof(p_page -> 'stage') = 'string'
      AND pg_catalog.jsonb_typeof(v_items) = 'array'
      AND CASE WHEN p_page ->> 'stage' = 'payout_reads' THEN NOT p_page ? 'request_id'
        ELSE pg_catalog.jsonb_typeof(p_page -> 'request_id') = 'null'
          OR p_page ->> 'request_id' ~ '^req_[A-Za-z0-9_]{1,250}$' END) IS NOT TRUE THEN
    RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023',
      DETAIL = 'A page names its account, its stage, its items and its request or null.';
  END IF;
  IF p_page ->> 'account' <> v_account.provider_account_id THEN
    RAISE EXCEPTION 'settlement_account_mismatch' USING ERRCODE = '22023',
      DETAIL = 'A page is kept only for the account it was read from.';
  END IF;
  IF p_page ->> 'stage' <> v_stage THEN
    RAISE EXCEPTION 'settlement_page_unasked' USING ERRCODE = '22023',
      DETAIL = 'A page answers the read this pass asked for.';
  END IF;
  IF pg_catalog.jsonb_array_length(v_items) > 100 OR EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
     WHERE NOT CASE WHEN v_stage = 'balance' THEN private.settlement_component_ok(i.item)
                    ELSE private.settlement_payout_ok(i.item)
                      OR private.settlement_unread_payout_ok(i.item, v_stage = 'payouts') END
  ) THEN
    RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023',
      DETAIL = 'A page holds at most 100 items, each with exactly the named facts.';
  END IF;
  IF (SELECT pg_catalog.count(*) <> pg_catalog.count(DISTINCT i.item ->> 'id')
        FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)) THEN
    RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023',
      DETAIL = 'A page names each item once.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
     WHERE i.item -> 'livemode' = 'true'::JSONB OR i.item -> 'source_livemode' = 'true'::JSONB
  ) THEN
    RAISE EXCEPTION 'live_mode_refused' USING ERRCODE = '22023',
      DETAIL = 'Live-mode evidence is never kept.';
  END IF;

  IF v_stage = 'payout_reads' THEN
    IF (pg_catalog.jsonb_typeof(p_page -> 'missing') = 'array') IS NOT TRUE
       OR (SELECT pg_catalog.array_agg(asked.id ORDER BY asked.id COLLATE "C") FROM (
             SELECT i.item ->> 'id' AS id
               FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
              UNION ALL
             SELECT m.id FROM pg_catalog.jsonb_array_elements_text(p_page -> 'missing') AS m(id)
           ) AS asked) IS DISTINCT FROM v_state.pass_payouts THEN
      RAISE EXCEPTION 'settlement_page_unasked' USING ERRCODE = '22023',
        DETAIL = 'The answer names exactly the payouts that were asked for.';
    END IF;
    IF (CASE WHEN pg_catalog.jsonb_typeof(p_page -> 'request_ids') = 'object' THEN (
         SELECT pg_catalog.array_agg(r.id ORDER BY r.id COLLATE "C")
           FROM pg_catalog.jsonb_each(p_page -> 'request_ids') AS r(id, request)
          WHERE pg_catalog.jsonb_typeof(r.request) = 'null'
             OR (pg_catalog.jsonb_typeof(r.request) = 'string'
               AND r.request #>> '{}' ~ '^req_[A-Za-z0-9_]{1,250}$')
       ) IS DISTINCT FROM (
         SELECT pg_catalog.array_agg(i.item ->> 'id' ORDER BY i.item ->> 'id' COLLATE "C")
           FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
       ) OR (
         SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(p_page -> 'request_ids')
       ) <> pg_catalog.jsonb_array_length(v_items) ELSE TRUE END) THEN
      RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023',
        DETAIL = 'Each payout read by its ID names its own request or null.';
    END IF;
  ELSE
    v_from := CASE v_stage WHEN 'balance' THEN v_state.balance_from ELSE v_state.payouts_from END;
    IF (pg_catalog.jsonb_typeof(p_page -> 'has_more') = 'boolean') IS NOT TRUE
       OR (p_page -> 'has_more' = 'true'::JSONB AND pg_catalog.jsonb_array_length(v_items) = 0) THEN
      RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023',
        DETAIL = 'A page says whether more follow, and one that more follow is not empty.';
    END IF;
    IF p_page ->> 'starting_after' IS DISTINCT FROM v_state.pass_cursor THEN
      RAISE EXCEPTION 'settlement_cursor_changed' USING ERRCODE = '22023',
        DETAIL = 'A page continues a pass only from the cursor this database holds.';
    END IF;
    IF p_page -> 'created_lt' IS DISTINCT FROM
         pg_catalog.to_jsonb(EXTRACT(EPOCH FROM v_state.pass_until)::BIGINT)
       OR NULLIF(p_page -> 'created_gte', 'null'::JSONB) IS DISTINCT FROM
         pg_catalog.to_jsonb(EXTRACT(EPOCH FROM v_from)::BIGINT) THEN
      RAISE EXCEPTION 'settlement_window_changed' USING ERRCODE = '22023',
        DETAIL = 'A page is listed with the bounds the pass began with.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
       WHERE i.item ->> 'id' = v_state.pass_cursor
    ) THEN
      RAISE EXCEPTION 'settlement_cursor_repeated' USING ERRCODE = '22023',
        DETAIL = 'A page does not hold the item it continues from.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM (
        SELECT o.at, pg_catalog.lag(o.at, 1, v_state.pass_cursor_created)
                 OVER (ORDER BY o.place) AS before
          FROM (
            SELECT pg_catalog.to_timestamp((i.item ->> 'created')::DOUBLE PRECISION) AS at, i.place
              FROM pg_catalog.jsonb_array_elements(v_items) WITH ORDINALITY AS i(item, place)
          ) AS o
      ) AS listed
      WHERE listed.at > listed.before OR listed.at >= v_state.pass_until OR listed.at < v_from
    ) THEN
      RAISE EXCEPTION 'settlement_page_order' USING ERRCODE = '22023',
        DETAIL = 'A page lists the newest first, after the page before it and inside the bounds.';
    END IF;
  END IF;

  IF v_stage = 'balance' THEN
    SELECT i.item ->> 'id' INTO v_bad
      FROM pg_catalog.jsonb_array_elements(v_items) WITH ORDINALITY AS i(item, place)
     WHERE (i.item ->> 'amount')::BIGINT - (i.item ->> 'fee')::BIGINT <> (i.item ->> 'net')::BIGINT
     ORDER BY i.place LIMIT 1;
    IF FOUND THEN
      UPDATE private.settlement_accounts AS s
         SET last_failure_at = v_now, last_failure_class = 'arithmetic',
             last_failure_object_id = v_bad, ticket = NULL, lease_until = NULL
       WHERE s.id = v_state.id;
      RETURN pg_catalog.jsonb_build_object('outcome', 'arithmetic', 'object_id', v_bad);
    END IF;
    v_kept := private.keep_settlement_components(
      p_tenant_id, v_state.id, v_items, p_page ->> 'request_id');
  ELSE
    SELECT private.keep_processor_payouts(p_tenant_id, v_state.id,
             COALESCE(pg_catalog.jsonb_agg(i.item || pg_catalog.jsonb_build_object('request_id',
               CASE v_stage WHEN 'payout_reads' THEN p_page -> 'request_ids' -> (i.item ->> 'id')
                            ELSE p_page -> 'request_id' END)), '[]'::JSONB))
      INTO v_kept
      FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
     WHERE NOT i.item ? 'unread';
    v_state.unread_payouts := private.settlement_unread_payouts(v_state.id,
      v_state.unread_payouts, v_items,
      CASE v_stage WHEN 'payout_reads' THEN p_page -> 'missing' ELSE '[]'::JSONB END,
      GREATEST(v_state.last_read_at, v_state.last_page_at));
    SELECT i.item ->> 'id', i.item ->> 'unread' INTO v_bad, v_class
      FROM pg_catalog.jsonb_array_elements(v_items) WITH ORDINALITY AS i(item, place)
     WHERE i.item ? 'unread' ORDER BY i.place LIMIT 1;
    IF FOUND THEN
      v_state.last_failure_at := v_now;
      v_state.last_failure_class := v_class;
      v_state.last_failure_object_id := v_bad;
    END IF;
  END IF;
  v_class := (
    SELECT u.entry ->> 'class'
      FROM pg_catalog.jsonb_each(v_state.unread_payouts) AS u(payout_id, entry)
     WHERE u.entry ->> 'class' <> 'missing'
       AND (u.entry ->> 'asked_at')::TIMESTAMPTZ >= v_state.pass_started_at
     ORDER BY u.payout_id COLLATE "C" LIMIT 1);

  v_state.pass_pages := v_state.pass_pages + 1;
  v_state.lease_until := v_now + INTERVAL '2 minutes';
  IF v_stage <> 'payout_reads' AND p_page -> 'has_more' = 'true'::JSONB THEN
    v_last := v_items -> -1;
    v_state.pass_cursor := v_last ->> 'id';
    v_state.pass_cursor_created :=
      pg_catalog.to_timestamp((v_last ->> 'created')::DOUBLE PRECISION);
  ELSE
    v_state.pass_cursor := NULL;
    v_state.pass_cursor_created := NULL;
    IF v_stage = 'balance' THEN
      v_state.complete_until := v_state.pass_until;
      v_state.pass_stage := 'payouts';
    ELSE
      v_state.pass_payouts := private.settlement_payouts_to_read(v_state.id,
        v_state.pass_payouts[pg_catalog.cardinality(v_state.pass_payouts)],
        v_state.unread_payouts);
      v_state.pass_stage := 'payout_reads';
      IF v_state.pass_payouts IS NULL THEN
        IF v_class IS NULL THEN
          v_state.payouts_complete_until := v_state.pass_until;
          v_state.hints_read_until := v_state.pass_started_at;
          v_state.last_complete_pass_at := pg_catalog.clock_timestamp();
          v_state.last_complete_pass_pages := v_state.pass_pages;
        END IF;
        v_state.pass_stage := NULL;
        v_state.pass_started_at := NULL;
        v_state.pass_until := NULL;
        v_state.balance_from := NULL;
        v_state.payouts_from := NULL;
        v_state.ticket := NULL;
        v_state.lease_until := NULL;
      END IF;
    END IF;
  END IF;
  UPDATE private.settlement_accounts AS s
     SET pass_started_at = v_state.pass_started_at, pass_stage = v_state.pass_stage,
         pass_until = v_state.pass_until, balance_from = v_state.balance_from,
         payouts_from = v_state.payouts_from, pass_cursor = v_state.pass_cursor,
         pass_cursor_created = v_state.pass_cursor_created,
         pass_payouts = v_state.pass_payouts, pass_pages = v_state.pass_pages,
         complete_until = v_state.complete_until,
         payouts_complete_until = v_state.payouts_complete_until,
         hints_read_until = v_state.hints_read_until,
         last_complete_pass_at = v_state.last_complete_pass_at,
         last_complete_pass_pages = v_state.last_complete_pass_pages,
         last_failure_at = v_state.last_failure_at,
         last_failure_class = v_state.last_failure_class,
         last_failure_object_id = v_state.last_failure_object_id,
         unread_payouts = v_state.unread_payouts,
         last_page_at = v_now, ticket = v_state.ticket, lease_until = v_state.lease_until
   WHERE s.id = v_state.id;
  RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'kept', v_kept,
    'unread', v_class, 'next', private.settlement_next_read(v_state.id));
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.settlement_next_read(p_account_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN s.pass_stage = 'payout_reads' THEN
           pg_catalog.jsonb_build_object('stage', s.pass_stage, 'payouts', s.pass_payouts)
         ELSE
           pg_catalog.jsonb_build_object(
             'stage', s.pass_stage,
             'created_gte', EXTRACT(EPOCH FROM CASE s.pass_stage
               WHEN 'balance' THEN s.balance_from ELSE s.payouts_from END)::BIGINT,
             'created_lt', EXTRACT(EPOCH FROM s.pass_until)::BIGINT,
             'starting_after', s.pass_cursor)
         END
    FROM private.settlement_accounts AS s
   WHERE s.id = p_account_id AND s.pass_stage IS NOT NULL
$$;

DROP FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER);
DROP FUNCTION private.settlement_payout_entries(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, INTEGER);
DROP FUNCTION private.settlement_payout_bank_lines(UUID, UUID, TEXT, BIGINT, DATE, TEXT);
DROP FUNCTION private.keep_payout_members(UUID, UUID, TEXT, JSONB, TIMESTAMPTZ);
DROP FUNCTION private.keep_settlement_snapshot(UUID, UUID, TEXT, TEXT[], INTEGER, TIMESTAMPTZ);
DROP FUNCTION private.settlement_payouts_to_list(UUID, JSONB);
DROP FUNCTION private.settlement_payout_problems(UUID, TEXT, INTEGER, TEXT[]);
DROP FUNCTION private.settlement_snapshot_stale(UUID, TEXT);
DROP FUNCTION private.settlement_payout_listed(BOOLEAN, TEXT, TEXT);
REVOKE EXECUTE ON FUNCTION private.settlement_component_class(TEXT, TEXT) FROM tenant_guard;

DROP TABLE private.settlement_member_lists;
DROP TABLE private.settlement_snapshot_members;
DROP TABLE private.settlement_snapshots;

UPDATE private.settlement_accounts
   SET pass_stage = NULL, pass_started_at = NULL, pass_until = NULL, balance_from = NULL,
       payouts_from = NULL, pass_cursor = NULL, pass_cursor_created = NULL,
       pass_payouts = NULL, ticket = NULL, lease_until = NULL
 WHERE pass_stage = 'payout_members';

ALTER TABLE private.settlement_accounts
  DROP CONSTRAINT settlement_accounts_stage_check,
  DROP CONSTRAINT settlement_accounts_pass_check,
  ADD CONSTRAINT settlement_accounts_stage_check
    CHECK (pass_stage IN ('balance', 'payouts', 'payout_reads')),
  ADD CONSTRAINT settlement_accounts_pass_check CHECK (
    CASE WHEN pass_stage IS NULL THEN
      pg_catalog.num_nonnulls(pass_started_at, pass_until, balance_from, payouts_from,
        pass_cursor, pass_cursor_created, pass_payouts) = 0
    ELSE
      pg_catalog.num_nulls(pass_started_at, pass_until) = 0
      AND (pass_stage = 'payout_reads') = (pass_payouts IS NOT NULL)
    END
  );

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
