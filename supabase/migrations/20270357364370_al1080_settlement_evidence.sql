-- AL-1080 (Phase 20, P20-40, D9): keep what the payment provider says about payouts
-- and balance movements. It works for every Legal Entity with a payment account,
-- whoever keeps its books, and has no accounting effect.
--
-- 1. private.settlement_accounts: one row per provider account and mode, with the
--    checkpoints of its reading: the pass under way with its fixed bounds and cursor,
--    how far the balance is known without a gap (complete_until), the last complete
--    pass, the last failure and the lease. The only table here whose rows change.
-- 2. private.processor_payouts and private.settlement_components: what the provider
--    said, one row per revision, never changed. The highest revision counts. The same
--    facts again write nothing; a fact that differs writes the next revision. A
--    component's status is kept as first seen and makes no revision, because it
--    changes by itself for every charge; available_on says the same.
-- 3. private.settlement_component_class: the closed catalog of what a component is.
--    A pair it does not know answers NULL, which means unknown: kept, never guessed.
--    It is worked out when read and not stored.
-- 4. The worker's commands. settlement_due_work names the accounts to read,
--    start_settlement_read leases one and says what to read, record_settlement_page
--    keeps one page and says what comes next, record_settlement_failure keeps why a
--    read ended. Each derives the organization from the account and refuses a live
--    account. A payout event of public.stripe_connect_events only says "read this
--    account sooner" and "read this payout again"; no amount is taken from one.
--
-- One pass reads the balance to its end, then the list of payouts, then by its ID
-- every payout that is still open or was named by an event.
-- The bounds of a pass are fixed when it starts and end five minutes earlier, so new
-- activity cannot move its pages. The first pass has no lower bound. A later one
-- begins three days before complete_until, and for payouts 35 days before the end of
-- the last list, so a pause of any length leaves no gap.
--
-- When something can't be read. A payout that can't be read, on the list or by its ID,
-- is gone past: unread_payouts names it, and it is asked once in every pass. While one
-- is named, payouts_complete_until, hints_read_until and last_complete_pass_at stay
-- where they are. When a whole payout stage fails, the pass ends there, and the next
-- one reads the balance first. A balance movement is never gone past, because
-- complete_until promises that none is missing: its page is asked again.
-- A payout Core kept, or named as unread before, that the provider no longer knows is
-- named in unread_payouts as missing and asked again after one hour, two, four and so
-- on up to 30 days, or sooner when an event names it. It holds nothing back.
--
-- What is not kept: the provider's description, names, addresses, card or bank
-- digits, metadata, statement text and trace value. A page that carries any field but
-- the named ones is refused.
--
-- Locks. A command takes the row of private.settlement_accounts FOR UPDATE and reads
-- Giving's tables without a lock. The evidence tables refer to that row and not to
-- Giving's tables, because the comparisons of Giving hold their account FOR UPDATE and
-- a foreign key check on each row would make the two wait for each other. The row of
-- private.settlement_accounts refers to public.payment_provider_accounts. So the first
-- read of an account checks that key once, in a short transaction, and answers busy
-- instead of waiting when Giving holds the account. A command writes that row once:
-- PostgreSQL checks a key again, and locks its target, when one transaction updates the
-- same row a second time, even if the key did not change. Every tenant table refers to
-- public.tenants; that key waits only while an organization's status is being changed.
-- This file takes SHARE ROW EXCLUSIVE on public.tenants and
-- public.payment_provider_accounts while the empty tables are created. lock_timeout stops it rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- its first statement with SQLSTATE 42P07 (duplicate_table) and changes nothing.
-- Whether the file has committed:
-- SELECT to_regclass('private.settlement_components') IS NOT NULL;
-- Down: rollback_20270357364370_al1080_settlement_evidence.sql, which refuses while
-- any evidence is kept.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.settlement_accounts (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  provider_account_id TEXT NOT NULL,
  livemode BOOLEAN NOT NULL,
  pass_started_at TIMESTAMPTZ,
  pass_stage TEXT
    CONSTRAINT settlement_accounts_stage_check
      CHECK (pass_stage IN ('balance', 'payouts', 'payout_reads')),
  pass_until TIMESTAMPTZ,
  balance_from TIMESTAMPTZ,
  payouts_from TIMESTAMPTZ,
  pass_cursor TEXT,
  pass_cursor_created TIMESTAMPTZ,
  pass_payouts TEXT[],
  pass_pages INTEGER NOT NULL DEFAULT 0
    CONSTRAINT settlement_accounts_pages_check CHECK (pass_pages >= 0),
  complete_until TIMESTAMPTZ,
  payouts_complete_until TIMESTAMPTZ,
  hints_read_until TIMESTAMPTZ,
  last_complete_pass_at TIMESTAMPTZ,
  last_complete_pass_pages INTEGER,
  last_read_at TIMESTAMPTZ,
  last_page_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  last_failure_class TEXT
    CONSTRAINT settlement_accounts_failure_class_check CHECK (last_failure_class IN (
      'access_lost', 'access_refused', 'arithmetic', 'key_refused', 'malformed',
      'no_answer', 'page_refused', 'rate_limited', 'read_failed'
    )),
  last_failure_object_id TEXT,
  unread_payouts JSONB NOT NULL DEFAULT '{}'
    CONSTRAINT settlement_accounts_unread_check
      CHECK (pg_catalog.jsonb_typeof(unread_payouts) = 'object'),
  ticket UUID,
  lease_until TIMESTAMPTZ,
  PRIMARY KEY (id),
  CONSTRAINT settlement_accounts_scope_key UNIQUE (tenant_id, id),
  CONSTRAINT settlement_accounts_account_key
    UNIQUE (tenant_id, provider_account_id, livemode),
  CONSTRAINT settlement_accounts_provider_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, provider_account_id, livemode)
    REFERENCES public.payment_provider_accounts
      (tenant_id, legal_entity_id, provider_account_id, livemode)
    ON DELETE RESTRICT,
  CONSTRAINT settlement_accounts_pass_check CHECK (
    CASE WHEN pass_stage IS NULL THEN
      pg_catalog.num_nonnulls(pass_started_at, pass_until, balance_from, payouts_from,
        pass_cursor, pass_cursor_created, pass_payouts) = 0
    ELSE
      pg_catalog.num_nulls(pass_started_at, pass_until) = 0
      AND (pass_stage = 'payout_reads') = (pass_payouts IS NOT NULL)
    END
  ),
  CONSTRAINT settlement_accounts_lease_check
    CHECK ((ticket IS NULL) = (lease_until IS NULL)),
  CONSTRAINT settlement_accounts_failure_check
    CHECK ((last_failure_at IS NULL) = (last_failure_class IS NULL)
      AND (last_failure_class IS NOT NULL OR last_failure_object_id IS NULL))
);

COMMENT ON TABLE private.settlement_accounts IS
  'How far Core has read the balance and the payouts of one provider account and mode: the pass under way, what is complete, the last failure and the lease (AL-1080).';
COMMENT ON COLUMN private.settlement_accounts.complete_until IS
  'Every balance movement created before this moment is kept. It moves only when the last page of a pass over the balance is stored.';
COMMENT ON COLUMN private.settlement_accounts.payouts_complete_until IS
  'Every payout created before this moment is kept. It moves only when a pass ends and no payout is unread.';
COMMENT ON COLUMN private.settlement_accounts.unread_payouts IS
  'The payouts Core asked for and could not read, by payout ID. class missing: Core kept the payout, or named it as unread before, and the provider no longer knows it. Any other class says why the read failed. since: when Core first asked and got this class. asked_at: when it last asked. tries: how many in a row, without one an event brought forward. ask_after: when a missing one is asked again.';

CREATE TABLE private.processor_payouts (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  payout_id TEXT NOT NULL
    CONSTRAINT processor_payouts_id_check CHECK (payout_id ~ '^po_[A-Za-z0-9_]+$'),
  revision INTEGER NOT NULL
    CONSTRAINT processor_payouts_revision_check CHECK (revision >= 1),
  amount BIGINT NOT NULL,
  currency TEXT NOT NULL
    CONSTRAINT processor_payouts_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  status TEXT NOT NULL,
  automatic BOOLEAN NOT NULL,
  method TEXT NOT NULL,
  type TEXT NOT NULL,
  source_type TEXT NOT NULL,
  reconciliation_status TEXT NOT NULL,
  provider_created_at TIMESTAMPTZ NOT NULL,
  arrival_date TIMESTAMPTZ NOT NULL,
  balance_transaction_id TEXT,
  failure_balance_transaction_id TEXT,
  original_payout_id TEXT,
  reversed_by_payout_id TEXT,
  failure_code TEXT,
  destination_id TEXT,
  evidence_sha256 TEXT NOT NULL
    CONSTRAINT processor_payouts_sha256_check CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  provider_request_id TEXT,
  recorded_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (settlement_account_id, payout_id, revision),
  CONSTRAINT processor_payouts_account_fk
    FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX processor_payouts_open_idx
  ON private.processor_payouts (settlement_account_id, payout_id)
  WHERE status IN ('pending', 'in_transit')
     OR (automatic AND reconciliation_status = 'in_progress');

COMMENT ON TABLE private.processor_payouts IS
  'What the payment provider says about a payout, one row per revision. Rows never change; the highest revision counts. It never proves that the money reached the bank (AL-1080).';

CREATE TABLE private.settlement_components (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  component_id TEXT NOT NULL
    CONSTRAINT settlement_components_id_check CHECK (component_id ~ '^txn_[A-Za-z0-9_]+$'),
  revision INTEGER NOT NULL
    CONSTRAINT settlement_components_revision_check CHECK (revision >= 1),
  amount BIGINT NOT NULL,
  fee BIGINT NOT NULL,
  net BIGINT NOT NULL,
  currency TEXT NOT NULL
    CONSTRAINT settlement_components_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  balance_type TEXT NOT NULL,
  type TEXT NOT NULL,
  reporting_category TEXT NOT NULL,
  first_status TEXT NOT NULL,
  provider_created_at TIMESTAMPTZ NOT NULL,
  available_on TIMESTAMPTZ NOT NULL,
  exchange_rate TEXT,
  source_id TEXT,
  source_kind TEXT,
  payment_intent_id TEXT,
  fee_parts JSONB NOT NULL
    CONSTRAINT settlement_components_fee_parts_check
      CHECK (pg_catalog.jsonb_typeof(fee_parts) = 'array'),
  evidence_sha256 TEXT NOT NULL
    CONSTRAINT settlement_components_sha256_check
      CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  provider_request_id TEXT,
  recorded_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (settlement_account_id, component_id, revision),
  CONSTRAINT settlement_components_net_check CHECK (amount - fee = net),
  CONSTRAINT settlement_components_account_fk
    FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.settlement_components IS
  'What the payment provider says about one movement of a balance, one row per revision. Rows never change; the highest revision counts (AL-1080).';
COMMENT ON COLUMN private.settlement_components.first_status IS
  'pending or available when Core first read it. It changes by itself, so it makes no revision; available_on says when.';
COMMENT ON COLUMN private.settlement_components.evidence_sha256 IS
  'SHA-256 of the provider''s object as received, with the source reduced to its ID and without the status.';

ALTER TABLE private.settlement_accounts OWNER TO postgres;
ALTER TABLE private.settlement_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_accounts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE private.settlement_accounts TO tenant_guard;
GRANT SELECT (tenant_id, provider_account_id, livemode, last_read_at, lease_until, hints_read_until,
              last_failure_at, last_failure_class)
  ON TABLE private.settlement_accounts TO service_role;
CREATE POLICY tenant_guard_isolation ON private.settlement_accounts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.processor_payouts OWNER TO postgres;
ALTER TABLE private.processor_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.processor_payouts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.processor_payouts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.processor_payouts TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.processor_payouts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER processor_payouts_no_mutate
  BEFORE UPDATE OR DELETE ON private.processor_payouts
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.processor_payouts ENABLE ALWAYS TRIGGER processor_payouts_no_mutate;
CREATE TRIGGER processor_payouts_no_truncate
  BEFORE TRUNCATE ON private.processor_payouts
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.processor_payouts ENABLE ALWAYS TRIGGER processor_payouts_no_truncate;

ALTER TABLE private.settlement_components OWNER TO postgres;
ALTER TABLE private.settlement_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_components FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_components
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.settlement_components TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.settlement_components
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER settlement_components_no_mutate
  BEFORE UPDATE OR DELETE ON private.settlement_components
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_components ENABLE ALWAYS TRIGGER settlement_components_no_mutate;
CREATE TRIGGER settlement_components_no_truncate
  BEFORE TRUNCATE ON private.settlement_components
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_components ENABLE ALWAYS TRIGGER settlement_components_no_truncate;

CREATE FUNCTION private.settlement_catalog_version()
RETURNS INTEGER
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$ SELECT 1 $$;

COMMENT ON FUNCTION private.settlement_catalog_version() IS
  'The version of private.settlement_component_class. Raise it with every change of a pair.';

-- The pairs the provider prints in its reference of reporting categories, read on
-- 25 December 2026. Left out, so unknown: what belongs to a platform or to issued
-- cards, other_adjustment, and every pair the reference does not print.
CREATE FUNCTION private.settlement_component_class(p_type TEXT, p_reporting_category TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE p_reporting_category
    WHEN 'charge' THEN
      CASE WHEN p_type IN ('charge', 'payment', 'validation') THEN 'charge' END
    WHEN 'charge_failure' THEN
      CASE WHEN p_type = 'payment_failure_refund' THEN 'charge_failure' END
    WHEN 'refund' THEN
      CASE WHEN p_type IN ('refund', 'payment_refund') THEN 'refund' END
    WHEN 'refund_failure' THEN
      CASE WHEN p_type IN ('refund_failure', 'adjustment', 'payment_refund') THEN 'refund_failure' END
    WHEN 'dispute' THEN
      CASE WHEN p_type IN ('adjustment', 'adjusted_for_overdraft_transaction') THEN 'dispute' END
    WHEN 'dispute_reversal' THEN
      CASE WHEN p_type = 'adjustment' THEN 'dispute_reversal' END
    WHEN 'fee' THEN
      CASE WHEN p_type = 'stripe_fee' THEN 'provider_fee' END
    WHEN 'tax' THEN
      CASE WHEN p_type = 'tax_fee' THEN 'tax' END
    WHEN 'risk_reserved_funds' THEN
      CASE WHEN p_type = 'reserved_funds' THEN 'reserve' END
    WHEN 'payment_network_reserve_hold' THEN
      CASE WHEN p_type = 'payment_network_reserve_hold' THEN 'reserve' END
    WHEN 'payment_network_reserve_release' THEN
      CASE WHEN p_type = 'payment_network_reserve_release' THEN 'reserve' END
    WHEN 'payout_minimum_balance_hold' THEN
      CASE WHEN p_type = 'payout_minimum_balance_hold' THEN 'minimum_balance' END
    WHEN 'payout_minimum_balance_release' THEN
      CASE WHEN p_type = 'payout_minimum_balance_release' THEN 'minimum_balance' END
    WHEN 'advance' THEN
      CASE WHEN p_type = 'advance' THEN 'advance' END
    WHEN 'advance_funding' THEN
      CASE WHEN p_type = 'advance_funding' THEN 'advance' END
    WHEN 'currency_conversion' THEN
      CASE WHEN p_type = 'currency_conversion' THEN 'conversion' END
    WHEN 'payout' THEN
      CASE WHEN p_type = 'payout' THEN 'payout' END
    WHEN 'payout_reversal' THEN
      CASE WHEN p_type IN ('payout_cancel', 'payout_failure') THEN 'payout_reversal' END
    WHEN 'topup' THEN
      CASE WHEN p_type = 'topup' THEN 'topup' END
    WHEN 'topup_reversal' THEN
      CASE WHEN p_type = 'topup_reversal' THEN 'topup_reversal' END
  END
$$;

COMMENT ON FUNCTION private.settlement_component_class(TEXT, TEXT) IS
  'What a balance movement is, from the provider''s type and reporting category. NULL means unknown: keep and show it, never guess. reserve and minimum_balance hold the hold and the release; the sign of the amount says which.';

-- Whether an organization is active. tenant_guard may not read public.tenants, and
-- private.share_lock_tenant would lock the row. This one only looks.
CREATE FUNCTION private.settlement_organization_active(p_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenants AS t
     WHERE t.id = p_tenant_id AND t.status = 'active'
  )
$$;

-- Why an account may not be read now, or NULL. It takes no lock.
CREATE FUNCTION private.settlement_read_refusal(p_tenant_id UUID, p_account TEXT, p_livemode BOOLEAN)
RETURNS TEXT
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN NOT private.settlement_organization_active(p_tenant_id) THEN 'organization_inactive'
    WHEN NOT EXISTS (
      SELECT 1 FROM public.payment_account_bindings AS b
       WHERE b.tenant_id = p_tenant_id
         AND b.provider_account_ref = p_account
         AND b.livemode = p_livemode
         AND b.status IN ('pending', 'active', 'restricted')
    ) THEN 'no_binding'
  END
$$;

-- The next payouts to read by their ID: still open, named by an event since the last
-- complete pass, or not read before. One that was also on the list of this pass is
-- read once more, because only that shows one the list left out. Ten minutes of overlap
-- keep an event whose transaction committed late. An unread one is asked once in a
-- pass, and a missing one not before its time, unless an event names it.
CREATE FUNCTION private.settlement_payouts_to_read(
  p_account_id UUID, p_after TEXT, p_unread JSONB)
RETURNS TEXT[]
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.array_agg(n.payout_id ORDER BY n.payout_id COLLATE "C")
    FROM (
      SELECT c.payout_id
        FROM private.settlement_accounts AS s
        CROSS JOIN LATERAL (
          SELECT p.payout_id, NULL::TIMESTAMPTZ AS named_at
            FROM private.processor_payouts AS p
           WHERE p.settlement_account_id = s.id
             AND (p.status IN ('pending', 'in_transit')
                  OR (p.automatic AND p.reconciliation_status = 'in_progress'))
             AND NOT EXISTS (
               SELECT 1 FROM private.processor_payouts AS later
                WHERE later.settlement_account_id = p.settlement_account_id
                  AND later.payout_id = p.payout_id
                  AND later.revision > p.revision
             )
          UNION ALL
          SELECT e.raw_payload #>> '{data,object,id}', e.received_at
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = s.tenant_id
             AND e.provider_account_id = s.provider_account_id
             AND e.livemode = s.livemode
             AND e.event_type LIKE 'payout.%'
             AND e.received_at <= s.pass_started_at
             AND (s.hints_read_until IS NULL
                  OR e.received_at > s.hints_read_until - INTERVAL '10 minutes')
          UNION ALL
          SELECT k.payout_id, NULL FROM pg_catalog.jsonb_object_keys(p_unread) AS k(payout_id)
        ) AS c
        CROSS JOIN LATERAL (
          SELECT (p_unread #>> ARRAY[c.payout_id, 'asked_at'])::TIMESTAMPTZ AS asked_at,
                 (p_unread #>> ARRAY[c.payout_id, 'ask_after'])::TIMESTAMPTZ AS ask_after
        ) AS u
       WHERE s.id = p_account_id
         AND c.payout_id ~ '^po_[A-Za-z0-9_]{1,250}$'
         AND (p_after IS NULL OR c.payout_id COLLATE "C" > p_after COLLATE "C")
         AND (u.asked_at IS NULL OR u.asked_at < s.pass_started_at
              AND (u.ask_after IS NULL OR u.ask_after <= s.pass_started_at
                   OR c.named_at > u.asked_at))
       GROUP BY c.payout_id
       ORDER BY c.payout_id COLLATE "C"
       LIMIT 10
    ) AS n
$$;

-- The unread payouts after a page: what it answered goes, what it could not read is
-- named, and so is a payout the provider no longer knows, if Core kept it or named it
-- before. An ID that was never answered otherwise leaves no trace. p_asked is when the
-- page was handed out, so that an event since then counts as newer.
CREATE FUNCTION private.settlement_unread_payouts(
  p_account_id UUID, p_unread JSONB, p_items JSONB, p_missing JSONB, p_asked TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH answered AS (
    SELECT i.item ->> 'id' AS payout_id, i.item ->> 'unread' AS class
      FROM pg_catalog.jsonb_array_elements(p_items) AS i(item)
     UNION ALL
    SELECT m.payout_id, CASE WHEN p_unread ? m.payout_id OR EXISTS (
             SELECT 1 FROM private.processor_payouts AS p
              WHERE p.settlement_account_id = p_account_id AND p.payout_id = m.payout_id
           ) THEN 'missing' END
      FROM pg_catalog.jsonb_array_elements_text(p_missing) AS m(payout_id)
  )
  SELECT COALESCE(pg_catalog.jsonb_object_agg(e.payout_id, e.entry), '{}'::JSONB)
    FROM (
      SELECT o.payout_id, o.entry
        FROM pg_catalog.jsonb_each(p_unread) AS o(payout_id, entry)
       WHERE NOT EXISTS (SELECT 1 FROM answered AS a WHERE a.payout_id = o.payout_id)
       UNION ALL
      SELECT a.payout_id, pg_catalog.jsonb_build_object(
               'class', a.class, 'since', COALESCE(same.entry -> 'since', pg_catalog.to_jsonb(p_asked)),
               'asked_at', p_asked, 'tries', t.tries,
               'ask_after', CASE WHEN a.class = 'missing' THEN
                 p_asked + LEAST(INTERVAL '30 days',
                   INTERVAL '1 hour' * pg_catalog.power(2, LEAST(t.tries, 11) - 1)) END)
        FROM answered AS a
        LEFT JOIN LATERAL (
          SELECT p_unread -> a.payout_id AS entry
           WHERE p_unread #>> ARRAY[a.payout_id, 'class'] = a.class
        ) AS same ON TRUE
        CROSS JOIN LATERAL (
          SELECT COALESCE((same.entry ->> 'tries')::INTEGER, 0)
                 + CASE WHEN (same.entry ->> 'ask_after')::TIMESTAMPTZ > p_asked
                        THEN 0 ELSE 1 END AS tries
        ) AS t
       WHERE a.class IS NOT NULL
    ) AS e
$$;

-- What the worker reads next, or NULL when the pass is complete.
CREATE FUNCTION private.settlement_next_read(p_account_id UUID)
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

-- Whether every item is an object with exactly the named fields and nothing else, so
-- that no name, address or description can come in beside the facts.
CREATE FUNCTION private.settlement_component_ok(p_item JSONB)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_item) = 'object' THEN COALESCE(
    p_item ?& ARRAY['id', 'amount', 'fee', 'net', 'currency', 'balance_type', 'type',
      'reporting_category', 'status', 'created', 'available_on', 'exchange_rate',
      'source_id', 'source_kind', 'source_livemode', 'payment_intent', 'fee_parts', 'sha256']
    AND p_item - ARRAY['id', 'amount', 'fee', 'net', 'currency', 'balance_type', 'type',
      'reporting_category', 'status', 'created', 'available_on', 'exchange_rate',
      'source_id', 'source_kind', 'source_livemode', 'payment_intent', 'fee_parts', 'sha256']
      = '{}'::JSONB
    AND pg_catalog.jsonb_typeof(p_item -> 'id') = 'string'
    AND p_item ->> 'id' ~ '^txn_[A-Za-z0-9_]{1,250}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'amount') = 'number'
    AND p_item ->> 'amount' ~ '^(0|-?[1-9][0-9]{0,15})$'
    AND pg_catalog.jsonb_typeof(p_item -> 'fee') = 'number'
    AND p_item ->> 'fee' ~ '^(0|-?[1-9][0-9]{0,15})$'
    AND pg_catalog.jsonb_typeof(p_item -> 'net') = 'number'
    AND p_item ->> 'net' ~ '^(0|-?[1-9][0-9]{0,15})$'
    AND pg_catalog.jsonb_typeof(p_item -> 'currency') = 'string'
    AND p_item ->> 'currency' ~ '^[a-z]{3}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'balance_type') = 'string'
    AND p_item ->> 'balance_type' ~ '^[a-z][a-z0-9_]{0,99}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'type') = 'string'
    AND p_item ->> 'type' ~ '^[a-z][a-z0-9_]{0,99}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'reporting_category') = 'string'
    AND p_item ->> 'reporting_category' ~ '^[a-z][a-z0-9_]{0,99}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'status') = 'string'
    AND p_item ->> 'status' ~ '^[a-z][a-z0-9_]{0,99}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'created') = 'number'
    AND p_item ->> 'created' ~ '^(0|[1-9][0-9]{0,10})$'
    AND pg_catalog.jsonb_typeof(p_item -> 'available_on') = 'number'
    AND p_item ->> 'available_on' ~ '^(0|[1-9][0-9]{0,10})$'
    AND (pg_catalog.jsonb_typeof(p_item -> 'exchange_rate') = 'null'
      OR (pg_catalog.jsonb_typeof(p_item -> 'exchange_rate') = 'string'
        AND p_item ->> 'exchange_rate' ~ '^[0-9]{1,20}(\.[0-9]{1,30})?(e[+-]?[0-9]{1,3})?$'))
    AND (pg_catalog.jsonb_typeof(p_item -> 'source_id') = 'null'
      OR (pg_catalog.jsonb_typeof(p_item -> 'source_id') = 'string'
        AND p_item ->> 'source_id' ~ '^[A-Za-z0-9_]{1,255}$'))
    AND (pg_catalog.jsonb_typeof(p_item -> 'source_kind') = 'null'
      OR (pg_catalog.jsonb_typeof(p_item -> 'source_kind') = 'string'
        AND p_item ->> 'source_kind' ~ '^[a-z][a-z0-9_.]{0,99}$'))
    AND pg_catalog.jsonb_typeof(p_item -> 'source_livemode') IN ('null', 'boolean')
    AND (pg_catalog.jsonb_typeof(p_item -> 'payment_intent') = 'null'
      OR (pg_catalog.jsonb_typeof(p_item -> 'payment_intent') = 'string'
        AND p_item ->> 'payment_intent' ~ '^pi_[A-Za-z0-9_]{1,250}$'))
    AND pg_catalog.jsonb_typeof(p_item -> 'sha256') = 'string'
    AND p_item ->> 'sha256' ~ '^[0-9a-f]{64}$'
    AND CASE WHEN pg_catalog.jsonb_typeof(p_item -> 'fee_parts') = 'array' THEN NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(p_item -> 'fee_parts') AS part(fee)
       WHERE (CASE WHEN pg_catalog.jsonb_typeof(part.fee) = 'object' THEN
           part.fee - ARRAY['amount', 'currency', 'type'] = '{}'::JSONB
           AND pg_catalog.jsonb_typeof(part.fee -> 'amount') = 'number'
           AND part.fee ->> 'amount' ~ '^(0|-?[1-9][0-9]{0,15})$'
           AND part.fee ->> 'currency' ~ '^[a-z]{3}$'
           AND part.fee ->> 'type' ~ '^[a-z][a-z0-9_]{0,99}$'
         ELSE FALSE END) IS NOT TRUE
    ) ELSE FALSE END, FALSE)
  ELSE FALSE END
$$;

CREATE FUNCTION private.settlement_payout_ok(p_item JSONB)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_item) = 'object' THEN COALESCE(
    p_item ?& ARRAY['id', 'amount', 'currency', 'status', 'automatic', 'method', 'type',
      'source_type', 'reconciliation_status', 'created', 'arrival_date', 'livemode',
      'balance_transaction', 'failure_balance_transaction', 'original_payout',
      'reversed_by', 'failure_code', 'destination', 'sha256']
    AND p_item - ARRAY['id', 'amount', 'currency', 'status', 'automatic', 'method', 'type',
      'source_type', 'reconciliation_status', 'created', 'arrival_date', 'livemode',
      'balance_transaction', 'failure_balance_transaction', 'original_payout',
      'reversed_by', 'failure_code', 'destination', 'sha256'] = '{}'::JSONB
    AND pg_catalog.jsonb_typeof(p_item -> 'id') = 'string'
    AND p_item ->> 'id' ~ '^po_[A-Za-z0-9_]{1,250}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'amount') = 'number'
    AND p_item ->> 'amount' ~ '^(0|-?[1-9][0-9]{0,15})$'
    AND pg_catalog.jsonb_typeof(p_item -> 'currency') = 'string'
    AND p_item ->> 'currency' ~ '^[a-z]{3}$'
    AND pg_catalog.jsonb_typeof(p_item -> 'automatic') = 'boolean'
    AND pg_catalog.jsonb_typeof(p_item -> 'livemode') = 'boolean'
    AND pg_catalog.jsonb_typeof(p_item -> 'created') = 'number'
    AND p_item ->> 'created' ~ '^(0|[1-9][0-9]{0,10})$'
    AND pg_catalog.jsonb_typeof(p_item -> 'arrival_date') = 'number'
    AND p_item ->> 'arrival_date' ~ '^(0|[1-9][0-9]{0,10})$'
    AND pg_catalog.jsonb_typeof(p_item -> 'sha256') = 'string'
    AND p_item ->> 'sha256' ~ '^[0-9a-f]{64}$'
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.unnest(
        ARRAY['status', 'method', 'type', 'source_type', 'reconciliation_status']) AS f(name)
       WHERE (pg_catalog.jsonb_typeof(p_item -> f.name) = 'string'
         AND p_item ->> f.name ~ '^[a-z][a-z0-9_]{0,99}$') IS NOT TRUE)
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.unnest(
        ARRAY['balance_transaction', 'failure_balance_transaction', 'original_payout',
          'reversed_by', 'failure_code', 'destination']) AS f(name)
       WHERE (pg_catalog.jsonb_typeof(p_item -> f.name) = 'null'
         OR (pg_catalog.jsonb_typeof(p_item -> f.name) = 'string'
           AND p_item ->> f.name ~ '^[A-Za-z0-9_]{1,255}$')) IS NOT TRUE), FALSE)
  ELSE FALSE END
$$;

-- A payout the worker could not read: its ID, why, and on a list also when it was
-- created, so that the page keeps its order. Nothing else of it may come in.
CREATE FUNCTION private.settlement_unread_payout_ok(p_item JSONB, p_listed BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_item) = 'object' THEN COALESCE(
    p_item ?& ARRAY['id', 'created', 'unread']
    AND p_item - ARRAY['id', 'created', 'unread'] = '{}'::JSONB
    AND pg_catalog.jsonb_typeof(p_item -> 'id') = 'string'
    AND p_item ->> 'id' ~ '^po_[A-Za-z0-9_]{1,250}$'
    AND p_item ->> 'unread' IN ('malformed', 'no_answer', 'read_failed')
    AND CASE WHEN p_listed THEN pg_catalog.jsonb_typeof(p_item -> 'created') = 'number'
               AND p_item ->> 'created' ~ '^(0|[1-9][0-9]{0,10})$'
             ELSE pg_catalog.jsonb_typeof(p_item -> 'created') = 'null' END, FALSE)
  ELSE FALSE END
$$;

-- Both keep a page and answer how many revisions it added.
CREATE FUNCTION private.keep_settlement_components(
  p_tenant_id UUID, p_account_id UUID, p_items JSONB, p_request_id TEXT)
RETURNS INTEGER
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE v_kept INTEGER;
BEGIN
  INSERT INTO private.settlement_components (
    tenant_id, settlement_account_id, component_id, revision, amount, fee, net, currency,
    balance_type, type, reporting_category, first_status, provider_created_at, available_on,
    exchange_rate, source_id, source_kind, payment_intent_id, fee_parts, evidence_sha256,
    provider_request_id, recorded_at)
  SELECT p_tenant_id, p_account_id, i.id, COALESCE(newest.revision, 0) + 1, i.amount, i.fee,
         i.net, i.currency, i.balance_type, i.type, i.reporting_category,
         COALESCE(newest.first_status, i.status), i.created_at, i.available_at,
         i.exchange_rate, i.source_id, i.source_kind, i.payment_intent, i.parts, i.sha256,
         p_request_id, pg_catalog.clock_timestamp()
    FROM (
      SELECT x.*,
             pg_catalog.to_timestamp(x.created::DOUBLE PRECISION) AS created_at,
             pg_catalog.to_timestamp(x.available_on::DOUBLE PRECISION) AS available_at,
             COALESCE((
               SELECT pg_catalog.jsonb_agg(part.fee ORDER BY part.fee ->> 'type',
                        part.fee ->> 'currency', (part.fee ->> 'amount')::BIGINT)
                 FROM pg_catalog.jsonb_array_elements(x.fee_parts) AS part(fee)
             ), '[]'::JSONB) AS parts
        FROM pg_catalog.jsonb_to_recordset(p_items) AS x(
          id TEXT, amount BIGINT, fee BIGINT, net BIGINT, currency TEXT, balance_type TEXT,
          type TEXT, reporting_category TEXT, status TEXT, created BIGINT, available_on BIGINT,
          exchange_rate TEXT, source_id TEXT, source_kind TEXT, payment_intent TEXT,
          fee_parts JSONB, sha256 TEXT)
    ) AS i
    LEFT JOIN LATERAL (
      SELECT c.* FROM private.settlement_components AS c
       WHERE c.settlement_account_id = p_account_id AND c.component_id = i.id
       ORDER BY c.revision DESC LIMIT 1
    ) AS newest ON TRUE
   WHERE newest.revision IS NULL
      OR (newest.amount, newest.fee, newest.net, newest.currency, newest.balance_type,
          newest.type, newest.reporting_category, newest.provider_created_at,
          newest.available_on, newest.exchange_rate, newest.source_id, newest.source_kind,
          newest.payment_intent_id, newest.fee_parts)
         IS DISTINCT FROM
         (i.amount, i.fee, i.net, i.currency, i.balance_type, i.type, i.reporting_category,
          i.created_at, i.available_at, i.exchange_rate, i.source_id, i.source_kind,
          i.payment_intent, i.parts);
  GET DIAGNOSTICS v_kept = ROW_COUNT;
  RETURN v_kept;
END $$;

-- Each item names the request that answered for it: a page of a list has one for all,
-- payouts read by their IDs have one each.
CREATE FUNCTION private.keep_processor_payouts(
  p_tenant_id UUID, p_account_id UUID, p_items JSONB)
RETURNS INTEGER
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE v_kept INTEGER;
BEGIN
  INSERT INTO private.processor_payouts (
    tenant_id, settlement_account_id, payout_id, revision, amount, currency, status,
    automatic, method, type, source_type, reconciliation_status, provider_created_at,
    arrival_date, balance_transaction_id, failure_balance_transaction_id,
    original_payout_id, reversed_by_payout_id, failure_code, destination_id,
    evidence_sha256, provider_request_id, recorded_at)
  SELECT p_tenant_id, p_account_id, i.id, COALESCE(newest.revision, 0) + 1, i.amount,
         i.currency, i.status, i.automatic, i.method, i.type, i.source_type,
         i.reconciliation_status, i.created_at, i.arrival_at, i.balance_transaction,
         i.failure_balance_transaction, i.original_payout, i.reversed_by, i.failure_code,
         i.destination, i.sha256, i.request_id, pg_catalog.clock_timestamp()
    FROM (
      SELECT x.*,
             pg_catalog.to_timestamp(x.created::DOUBLE PRECISION) AS created_at,
             pg_catalog.to_timestamp(x.arrival_date::DOUBLE PRECISION) AS arrival_at
        FROM pg_catalog.jsonb_to_recordset(p_items) AS x(
          id TEXT, amount BIGINT, currency TEXT, status TEXT, automatic BOOLEAN, method TEXT,
          type TEXT, source_type TEXT, reconciliation_status TEXT, created BIGINT,
          arrival_date BIGINT, balance_transaction TEXT, failure_balance_transaction TEXT,
          original_payout TEXT, reversed_by TEXT, failure_code TEXT, destination TEXT,
          sha256 TEXT, request_id TEXT)
    ) AS i
    LEFT JOIN LATERAL (
      SELECT p.* FROM private.processor_payouts AS p
       WHERE p.settlement_account_id = p_account_id AND p.payout_id = i.id
       ORDER BY p.revision DESC LIMIT 1
    ) AS newest ON TRUE
   WHERE newest.revision IS NULL
      OR (newest.amount, newest.currency, newest.status, newest.automatic, newest.method,
          newest.type, newest.source_type, newest.reconciliation_status,
          newest.provider_created_at, newest.arrival_date, newest.balance_transaction_id,
          newest.failure_balance_transaction_id, newest.original_payout_id,
          newest.reversed_by_payout_id, newest.failure_code, newest.destination_id)
         IS DISTINCT FROM
         (i.amount, i.currency, i.status, i.automatic, i.method, i.type, i.source_type,
          i.reconciliation_status, i.created_at, i.arrival_at, i.balance_transaction,
          i.failure_balance_transaction, i.original_payout, i.reversed_by, i.failure_code,
          i.destination);
  GET DIAGNOSTICS v_kept = ROW_COUNT;
  RETURN v_kept;
END $$;

REVOKE ALL ON FUNCTION
  private.settlement_catalog_version(),
  private.settlement_component_class(TEXT, TEXT),
  private.settlement_organization_active(UUID),
  private.settlement_read_refusal(UUID, TEXT, BOOLEAN),
  private.settlement_payouts_to_read(UUID, TEXT, JSONB),
  private.settlement_unread_payouts(UUID, JSONB, JSONB, JSONB, TIMESTAMPTZ),
  private.settlement_next_read(UUID),
  private.settlement_component_ok(JSONB),
  private.settlement_payout_ok(JSONB),
  private.settlement_unread_payout_ok(JSONB, BOOLEAN),
  private.keep_settlement_components(UUID, UUID, JSONB, TEXT),
  private.keep_processor_payouts(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  private.settlement_organization_active(UUID),
  private.settlement_read_refusal(UUID, TEXT, BOOLEAN),
  private.settlement_payouts_to_read(UUID, TEXT, JSONB),
  private.settlement_unread_payouts(UUID, JSONB, JSONB, JSONB, TIMESTAMPTZ),
  private.settlement_next_read(UUID),
  private.settlement_component_ok(JSONB),
  private.settlement_payout_ok(JSONB),
  private.settlement_unread_payout_ok(JSONB, BOOLEAN),
  private.keep_settlement_components(UUID, UUID, JSONB, TEXT),
  private.keep_processor_payouts(UUID, UUID, JSONB)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_settlement_read(p_tenant_id UUID, p_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_account RECORD;
  v_state private.settlement_accounts%ROWTYPE;
  v_refusal TEXT;
  v_now TIMESTAMPTZ;
  v_ticket UUID;
  v_next JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001',
      DETAIL = 'Reading settlement evidence runs only at READ COMMITTED.';
  END IF;
  SELECT a.legal_entity_id, a.provider_account_id, a.livemode INTO v_account
    FROM public.payment_provider_accounts AS a WHERE a.id = p_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;
  IF v_account.livemode IS NOT FALSE THEN
    RAISE EXCEPTION 'live_mode_refused' USING ERRCODE = '22023',
      DETAIL = 'Only a test-mode account is read.';
  END IF;
  v_refusal := private.settlement_read_refusal(
    p_tenant_id, v_account.provider_account_id, v_account.livemode);
  IF v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_refusal);
  END IF;

  SELECT s.* INTO v_state FROM private.settlement_accounts AS s
   WHERE s.provider_account_id = v_account.provider_account_id
     AND s.livemode = v_account.livemode
     FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM 1 FROM public.payment_provider_accounts AS a
      WHERE a.id = p_account_id FOR KEY SHARE SKIP LOCKED;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'busy');
    END IF;
    INSERT INTO private.settlement_accounts
      (tenant_id, legal_entity_id, provider_account_id, livemode)
    VALUES (p_tenant_id, v_account.legal_entity_id, v_account.provider_account_id,
      v_account.livemode)
    ON CONFLICT ON CONSTRAINT settlement_accounts_account_key DO NOTHING;
    SELECT s.* INTO v_state FROM private.settlement_accounts AS s
     WHERE s.provider_account_id = v_account.provider_account_id
       AND s.livemode = v_account.livemode
       FOR UPDATE;
  END IF;

  v_now := pg_catalog.clock_timestamp();
  IF v_state.lease_until > v_now THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'busy');
  END IF;
  IF v_state.pass_stage IS NULL THEN
    v_state.pass_started_at := v_now;
    v_state.pass_stage := 'balance';
    v_state.pass_until := pg_catalog.date_trunc('second', v_now) - INTERVAL '5 minutes';
    v_state.balance_from := v_state.complete_until - INTERVAL '3 days';
    v_state.payouts_from := v_state.payouts_complete_until - INTERVAL '35 days';
    v_state.pass_pages := 0;
  END IF;
  v_ticket := pg_catalog.gen_random_uuid();
  UPDATE private.settlement_accounts AS s
     SET pass_started_at = v_state.pass_started_at, pass_stage = v_state.pass_stage,
         pass_until = v_state.pass_until, balance_from = v_state.balance_from,
         payouts_from = v_state.payouts_from, pass_pages = v_state.pass_pages,
         ticket = v_ticket, lease_until = v_now + INTERVAL '2 minutes', last_read_at = v_now
   WHERE s.id = v_state.id;
  v_next := private.settlement_next_read(v_state.id);
  RETURN pg_catalog.jsonb_build_object('outcome', 'read', 'ticket', v_ticket,
    'account', v_account.provider_account_id, 'next', v_next);
END $$;

CREATE FUNCTION tenant_guard.record_settlement_page(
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

CREATE FUNCTION tenant_guard.record_settlement_failure(
  p_tenant_id UUID, p_account_id UUID, p_ticket UUID, p_class TEXT, p_object_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_account RECORD;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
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
  IF p_class IS NULL OR p_class = 'arithmetic' THEN
    RAISE EXCEPTION 'settlement_failure_class' USING ERRCODE = '22023',
      DETAIL = 'A failure names its class. Only the database finds an arithmetic one.';
  END IF;
  IF p_object_id !~ '^(po|txn)_[A-Za-z0-9_]{1,250}$' THEN
    RAISE EXCEPTION 'settlement_failure_object' USING ERRCODE = '22023',
      DETAIL = 'A failure names a payout or a balance movement by its ID, or nothing.';
  END IF;
  UPDATE private.settlement_accounts AS s
     SET last_failure_at = pg_catalog.clock_timestamp(), last_failure_class = p_class,
         last_failure_object_id = p_object_id, ticket = NULL, lease_until = NULL,
         pass_started_at = CASE s.pass_stage WHEN 'balance' THEN s.pass_started_at END,
         pass_until = CASE s.pass_stage WHEN 'balance' THEN s.pass_until END,
         balance_from = CASE s.pass_stage WHEN 'balance' THEN s.balance_from END,
         payouts_from = CASE s.pass_stage WHEN 'balance' THEN s.payouts_from END,
         pass_cursor = CASE s.pass_stage WHEN 'balance' THEN s.pass_cursor END,
         pass_cursor_created = CASE s.pass_stage WHEN 'balance' THEN s.pass_cursor_created END,
         pass_payouts = NULL,
         pass_stage = CASE s.pass_stage WHEN 'balance' THEN s.pass_stage END
   WHERE s.provider_account_id = v_account.provider_account_id
     AND s.livemode = v_account.livemode
     AND s.ticket = p_ticket AND s.lease_until > pg_catalog.clock_timestamp();
  RETURN pg_catalog.jsonb_build_object('outcome',
    CASE WHEN FOUND THEN 'recorded' ELSE 'lease_lost' END);
END $$;

REVOKE ALL ON FUNCTION
  tenant_guard.start_settlement_read(UUID, UUID),
  tenant_guard.record_settlement_page(UUID, UUID, UUID, JSONB),
  tenant_guard.record_settlement_failure(UUID, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.start_settlement_read(UUID, UUID),
  tenant_guard.record_settlement_page(UUID, UUID, UUID, JSONB),
  tenant_guard.record_settlement_failure(UUID, UUID, UUID, TEXT, TEXT)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- The accounts that waited longest. An event about a payout counts as one hour of
-- waiting more, so it brings its account forward and never starves another. Before the
-- first complete pass every such event counts, because none has been used. None counts
-- when the last read of the account ended with a refusal by the provider.
CREATE FUNCTION public.settlement_due_work(p_limit INTEGER)
RETURNS TABLE (id UUID, tenant_id UUID)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
BEGIN ATOMIC
  SELECT due.id, due.tenant_id
    FROM (
      SELECT a.id, a.tenant_id, s.last_read_at,
             EXISTS (
               SELECT 1 FROM public.stripe_connect_events AS e
                WHERE e.tenant_id = a.tenant_id
                  AND e.provider_account_id = a.provider_account_id
                  AND e.livemode = a.livemode
                  AND e.event_type LIKE 'payout.%'
                  AND (s.hints_read_until IS NULL OR e.received_at > s.hints_read_until)
             ) AND (s.last_failure_at >= s.last_read_at
                    AND s.last_failure_class IN ('access_lost', 'access_refused', 'key_refused')
               ) IS NOT TRUE AS hinted
        FROM public.payment_provider_accounts AS a
        JOIN public.tenants AS t ON t.id = a.tenant_id AND t.status = 'active'
        LEFT JOIN private.settlement_accounts AS s
          ON s.tenant_id = a.tenant_id
         AND s.provider_account_id = a.provider_account_id
         AND s.livemode = a.livemode
       WHERE NOT a.livemode
         AND EXISTS (
           SELECT 1 FROM public.payment_account_bindings AS b
            WHERE b.tenant_id = a.tenant_id
              AND b.legal_entity_id = a.legal_entity_id
              AND b.provider_account_ref = a.provider_account_id
              AND b.livemode = a.livemode
              AND b.status IN ('pending', 'active', 'restricted')
         )
         AND (s.lease_until IS NULL OR s.lease_until <= pg_catalog.clock_timestamp())
         AND (s.last_read_at IS NULL
              OR s.last_read_at <= pg_catalog.clock_timestamp() - INTERVAL '10 minutes')
    ) AS due
   ORDER BY due.last_read_at - CASE WHEN due.hinted THEN INTERVAL '1 hour' ELSE INTERVAL '0' END
              NULLS FIRST,
            due.id
   LIMIT p_limit;
END;

CREATE FUNCTION public.start_settlement_read(p_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE v_tenant UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;
  RETURN tenant_guard.start_settlement_read(v_tenant, p_account_id);
END $$;

CREATE FUNCTION public.record_settlement_page(p_account_id UUID, p_ticket UUID, p_page JSONB)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE v_tenant UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;
  RETURN tenant_guard.record_settlement_page(v_tenant, p_account_id, p_ticket, p_page);
END $$;

CREATE FUNCTION public.record_settlement_failure(
  p_account_id UUID, p_ticket UUID, p_class TEXT, p_object_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE v_tenant UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;
  RETURN tenant_guard.record_settlement_failure(
    v_tenant, p_account_id, p_ticket, p_class, p_object_id);
END $$;

REVOKE ALL ON FUNCTION
  public.settlement_due_work(INTEGER),
  public.start_settlement_read(UUID),
  public.record_settlement_page(UUID, UUID, JSONB),
  public.record_settlement_failure(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.settlement_due_work(INTEGER),
  public.start_settlement_read(UUID),
  public.record_settlement_page(UUID, UUID, JSONB),
  public.record_settlement_failure(UUID, UUID, TEXT, TEXT)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
