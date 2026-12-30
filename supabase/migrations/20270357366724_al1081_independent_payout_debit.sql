-- AL-1081, D9. A list can repeat a transfer. Only the balance or a separate
-- retrieval of the named balance transaction can prove a debit. The locked
-- account determines which reads may supply evidence. Old rows have no reliable
-- origin and remain untouched. A list alone cannot prove their debits.
--
-- The nullable columns take ACCESS EXCLUSIVE without rewriting rows. The
-- composite key is checked on new rows here and validated separately in
-- 20270357366725. Existing functions retain their owners, signatures and grants.
-- No public signature changes.
--
-- Recovery. One transaction. A second run after commit stops at ADD COLUMN
-- (42701) and changes nothing. After a failure the whole file can run again.
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
--   WHERE attrelid = 'private.settlement_components'::regclass
--     AND attname = 'from_balance' AND NOT attisdropped) AS committed;
-- Check ends
-- Version: 20270357366724.
-- Grants: docs/security/function-execute-grants/al-1081-independent-payout-debit.md.
-- Down: rollback_20270357366724_al1081_independent_payout_debit.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.settlement_components
  ADD COLUMN from_balance BOOLEAN,
  ADD COLUMN listed_for TEXT;
COMMENT ON COLUMN private.settlement_components.from_balance IS
  'True for an independent balance read, false for a payout list, null for an earlier revision of unknown origin. Only true can prove a debit (AL-1081).';
COMMENT ON COLUMN private.settlement_components.listed_for IS
  'The payout whose list supplied this revision. Two lists can disagree about the same transaction. Neither replaces the other.';

ALTER TABLE private.settlement_snapshot_members
  ADD COLUMN balance_revision INTEGER,
  ADD COLUMN declared_debit BOOLEAN,
  ADD COLUMN declared_return BOOLEAN,
  ADD CONSTRAINT settlement_snapshot_members_balance_fk
    FOREIGN KEY (settlement_account_id, component_id, balance_revision, tenant_id)
    REFERENCES private.settlement_components
      (settlement_account_id, component_id, revision, tenant_id)
    ON DELETE RESTRICT NOT VALID;
COMMENT ON COLUMN private.settlement_snapshot_members.balance_revision IS
  'When an independent balance observation differs from the listed member, its revision at the time of this snapshot. Agreement adds no new member fact.';
COMMENT ON COLUMN private.settlement_snapshot_members.declared_debit IS
  'Another payout named this transaction as its debit. The ID excludes it from member totals without proving the transfer.';
COMMENT ON COLUMN private.settlement_snapshot_members.declared_return IS
  'A payout names this return or an independent correction is still unverified. Count the net movement without attributing a gift or fee.';

CREATE TABLE private.settlement_balance_pages (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  read_started_at TIMESTAMPTZ NOT NULL,
  page INTEGER NOT NULL CHECK (page > 0),
  read_from TIMESTAMPTZ,
  read_until TIMESTAMPTZ NOT NULL,
  has_more BOOLEAN NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  pins JSONB NOT NULL CHECK (pg_catalog.jsonb_typeof(pins) = 'array'
    AND pg_catalog.jsonb_array_length(pins) <= 100),
  pending_returns JSONB CHECK (pg_catalog.jsonb_typeof(pending_returns) = 'object'),
  requested_return TEXT CHECK (requested_return IS NULL OR page = 1),
  checked_return JSONB CHECK (requested_return IS NOT NULL AND pg_catalog.jsonb_typeof(checked_return) = 'object'
    OR checked_return IS NULL),
  chain_started_at TIMESTAMPTZ,
  interval_starts JSONB CHECK (pg_catalog.jsonb_typeof(interval_starts) = 'object'),
  earlier_pins JSONB CHECK (pg_catalog.jsonb_typeof(earlier_pins) = 'object'),
  PRIMARY KEY (settlement_account_id, read_started_at, page, tenant_id),
  FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.settlement_balance_pages IS
  'Accepted balance pages, independent of any payout list. Each pin names a movement and immutable revision. Its digest is that revision’s evidence_sha256 unless the page observed a different digest.';
COMMENT ON COLUMN private.settlement_balance_pages.pending_returns IS
  'Conflicting returns awaiting a distinct balance reading or a separate check outside the overlap. Omission keeps the hold.';
COMMENT ON COLUMN private.settlement_balance_pages.requested_return IS
  'One pending ID older than this window. Record the attempt even without an answer, so other returns can take their turn.';
COMMENT ON COLUMN private.settlement_balance_pages.checked_return IS
  'Separate balance lookup for requested_return. Pins the component revision, response digest and its own request ID outside the list.';
COMMENT ON COLUMN private.settlement_balance_pages.chain_started_at IS
  'Only on verified final pages. Identifies consecutive readings with no uncovered time between them.';
COMMENT ON COLUMN private.settlement_balance_pages.interval_starts IS
  'At read_from, the second after the preceding transfer or the first movement, per currency and balance type.';
COMMENT ON COLUMN private.settlement_balance_pages.earlier_pins IS
  'Pins leaving the overlap since the previous verified reading, after the last transfer in each balance. Older slices stay on their original pages.';

CREATE INDEX settlement_balance_pages_completed_idx
  ON private.settlement_balance_pages (settlement_account_id, read_started_at DESC)
  WHERE NOT has_more;

CREATE INDEX settlement_balance_pages_return_idx
  ON private.settlement_balance_pages (settlement_account_id, read_started_at DESC)
  WHERE requested_return IS NOT NULL;

CREATE INDEX settlement_balance_pages_earlier_idx
  ON private.settlement_balance_pages (settlement_account_id, chain_started_at, read_from)
  WHERE earlier_pins IS NOT NULL;

ALTER TABLE private.settlement_balance_pages OWNER TO postgres;
ALTER TABLE private.settlement_balance_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_balance_pages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_balance_pages
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.settlement_balance_pages TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.settlement_balance_pages
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER settlement_balance_pages_no_mutate
  BEFORE UPDATE OR DELETE ON private.settlement_balance_pages
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_balance_pages ENABLE ALWAYS TRIGGER settlement_balance_pages_no_mutate;
CREATE TRIGGER settlement_balance_pages_no_truncate
  BEFORE TRUNCATE ON private.settlement_balance_pages
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_balance_pages ENABLE ALWAYS TRIGGER settlement_balance_pages_no_truncate;

-- Keep an independent retrieval even when its monetary facts already have
-- a revision. The request and response digest belong to this list attempt.
CREATE TABLE private.settlement_debit_reads (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  payout_id TEXT NOT NULL,
  payout_revision INTEGER NOT NULL,
  list_started_at TIMESTAMPTZ NOT NULL,
  component_id TEXT NOT NULL,
  component_revision INTEGER NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  provider_request_id TEXT CHECK (provider_request_id ~ '^req_[A-Za-z0-9_]{1,250}$'),
  evidence_sha256 TEXT NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (settlement_account_id, payout_id, list_started_at, tenant_id),
  FOREIGN KEY (settlement_account_id, payout_id, payout_revision, tenant_id)
    REFERENCES private.processor_payouts (settlement_account_id, payout_id, revision, tenant_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (settlement_account_id, component_id, component_revision, tenant_id)
    REFERENCES private.settlement_components (settlement_account_id, component_id, revision, tenant_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE private.settlement_debit_reads IS
  'One separate balance transaction response to a payout list attempt. The response alone proves neither list completion nor settlement.';

ALTER TABLE private.settlement_debit_reads OWNER TO postgres;
ALTER TABLE private.settlement_debit_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_debit_reads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_debit_reads
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.settlement_debit_reads TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.settlement_debit_reads
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER settlement_debit_reads_no_mutate
  BEFORE UPDATE OR DELETE ON private.settlement_debit_reads
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_debit_reads ENABLE ALWAYS TRIGGER settlement_debit_reads_no_mutate;
CREATE TRIGGER settlement_debit_reads_no_truncate
  BEFORE TRUNCATE ON private.settlement_debit_reads
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_debit_reads ENABLE ALWAYS TRIGGER settlement_debit_reads_no_truncate;

CREATE FUNCTION private.keep_settlement_balance_page(
  p_account private.settlement_accounts, p_page JSONB, p_seen TIMESTAMPTZ)
RETURNS INTEGER
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_page INTEGER := p_account.pass_pages + 1;
  v_more BOOLEAN := (p_page ->> 'has_more')::BOOLEAN;
  v_pins JSONB;
  v_prior_returns JSONB;
  v_kept INTEGER;
  v_pending JSONB;
  v_requested TEXT;
  v_checked JSONB;
  v_checked_id TEXT;
  v_checked_revision INTEGER;
  v_return JSONB := p_page -> 'return_check';
  v_confirmed TEXT[];
  v_complete BOOLEAN;
  v_prior RECORD;
  v_chain TIMESTAMPTZ;
  v_starts JSONB;
  v_earlier JSONB;
BEGIN
  SELECT p.pending_returns INTO v_pending FROM private.settlement_balance_pages AS p
   WHERE p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
   ORDER BY p.read_started_at DESC, p.page DESC LIMIT 1;

  IF v_page = 1 AND v_pending IS NOT NULL THEN
    v_requested := private.settlement_next_read(p_account.id) ->> 'return_id';
  END IF;

  -- Keep the preceding revisions until this page has its own pins. The
  -- observation writer already compares the normalized fees and identity.
  -- A lookup can invalidate even a one-page pass. In that case none
  -- of the other revised returns on the page has been confirmed.
  IF v_more OR v_page > 1 OR v_return IS NOT NULL THEN
    SELECT pg_catalog.jsonb_object_agg(i.id, prior.revision) INTO v_prior_returns
      FROM pg_catalog.jsonb_to_recordset(p_page -> 'items') AS i(id TEXT, type TEXT, reporting_category TEXT)
      CROSS JOIN LATERAL (
        SELECT c.revision, c.type, c.reporting_category FROM private.settlement_components AS c
         WHERE c.tenant_id = p_account.tenant_id AND c.settlement_account_id = p_account.id
           AND c.component_id = i.id AND c.from_balance IS NOT FALSE
         ORDER BY c.revision DESC LIMIT 1
      ) AS prior
     WHERE private.settlement_component_class(prior.type, prior.reporting_category) = 'payout_reversal'
        OR private.settlement_component_class(i.type, i.reporting_category) = 'payout_reversal';
  END IF;

  v_kept := private.keep_settlement_components(
    p_account.tenant_id, p_account.id, p_page -> 'items', p_page ->> 'request_id');
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
             'id', i.id, 'revision', b.revision, 'sha256', NULLIF(i.sha256, b.evidence_sha256)))
           ORDER BY i.id COLLATE "C"), '[]'::JSONB)
    INTO v_pins
    FROM pg_catalog.jsonb_to_recordset(p_page -> 'items') AS i(id TEXT, sha256 TEXT)
    CROSS JOIN LATERAL (
      SELECT c.revision, c.evidence_sha256 FROM private.settlement_components AS c
       WHERE c.tenant_id = p_account.tenant_id AND c.settlement_account_id = p_account.id
         AND c.component_id = i.id AND c.from_balance
       ORDER BY c.revision DESC LIMIT 1
    ) AS b;
  IF pg_catalog.jsonb_array_length(v_pins) <> pg_catalog.jsonb_array_length(p_page -> 'items') THEN
    RAISE EXCEPTION 'settlement_balance_observation_missing' USING ERRCODE = '22023';
  END IF;

  IF v_prior_returns IS NOT NULL THEN
    SELECT COALESCE(v_pending, '{}'::JSONB) ||
           COALESCE(pg_catalog.jsonb_object_agg(i.id, 'pending'::TEXT), '{}'::JSONB)
      INTO v_pending
      FROM pg_catalog.jsonb_to_recordset(v_pins) AS i(id TEXT, revision INTEGER)
     WHERE (v_prior_returns ->> i.id)::INTEGER <> i.revision;
  END IF;

  -- An ID lookup is independent evidence. It cannot fill a gap in the
  -- window or count towards the page size. In-window IDs still need the list.
  IF v_return IS NOT NULL THEN
    v_kept := v_kept + private.keep_settlement_components(
      p_account.tenant_id, p_account.id, pg_catalog.jsonb_build_array(v_return -> 'item'), v_return ->> 'request_id');
    SELECT pg_catalog.jsonb_build_object('revision', c.revision, 'request_id', v_return -> 'request_id',
             'sha256', v_return -> 'item' ->> 'sha256',
             'requires_list', c.provider_created_at >= p_account.balance_from)
      INTO STRICT v_checked FROM private.settlement_components AS c
     WHERE c.tenant_id = p_account.tenant_id AND c.settlement_account_id = p_account.id
       AND c.component_id = v_requested AND c.from_balance
     ORDER BY c.revision DESC LIMIT 1;
  END IF;

  IF NOT v_more THEN
    -- An older answer must be absent from this window. If the provider
    -- instead dates it inside the window, the list must pin the same facts.
    IF v_checked IS NOT NULL THEN
      v_checked_id := v_requested;
      IF (v_checked ->> 'requires_list')::BOOLEAN THEN
        v_checked_revision := (v_checked ->> 'revision')::INTEGER;
      END IF;
    ELSIF v_page > 1 THEN
      SELECT p.requested_return, CASE WHEN (p.checked_return ->> 'requires_list')::BOOLEAN
               THEN (p.checked_return ->> 'revision')::INTEGER END
        INTO v_checked_id, v_checked_revision
        FROM private.settlement_balance_pages AS p
       WHERE p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
         AND p.read_started_at = p_account.pass_started_at AND p.page = 1
         AND p.checked_return IS NOT NULL;
    END IF;
    WITH pages AS MATERIALIZED (
      SELECT p.pins FROM private.settlement_balance_pages AS p
       WHERE p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
         AND p.read_started_at = p_account.pass_started_at AND p.page < v_page AND p.has_more
         AND p.read_from IS NOT DISTINCT FROM p_account.balance_from AND p.read_until = p_account.pass_until
      UNION ALL SELECT v_pins
    )
    SELECT (SELECT pg_catalog.count(*) FROM pages) = v_page
       AND pg_catalog.count(*) = pg_catalog.count(DISTINCT i.id)
       AND (pg_catalog.max(i.revision) FILTER (WHERE i.id = v_checked_id))
             IS NOT DISTINCT FROM v_checked_revision,
           pg_catalog.array_agg(i.id) FILTER (WHERE v_pending ? i.id)
      INTO v_complete, v_confirmed
      FROM pages AS p CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(p.pins) AS i(id TEXT, revision INTEGER);
  END IF;

  IF v_complete THEN
    IF v_checked_id IS NOT NULL THEN
      v_pending := v_pending - v_checked_id;
    END IF;
    IF v_confirmed IS NOT NULL THEN
      v_pending := v_pending - v_confirmed;
    END IF;
    SELECT p.read_started_at, p.read_from, p.read_until, p.chain_started_at, p.interval_starts
      INTO v_prior FROM private.settlement_balance_pages AS p
     WHERE p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
       AND NOT p.has_more AND p.chain_started_at IS NOT NULL
     ORDER BY p.read_started_at DESC LIMIT 1;

    IF FOUND AND p_account.balance_from <= v_prior.read_until
       AND (v_prior.read_from IS NULL OR v_prior.read_from <= p_account.balance_from) THEN
      v_chain := v_prior.chain_started_at;
      -- Only the preceding verified pass supplies [its read_from, this read_from).
      -- A correction or omission in its overlap supersedes older observations.
      WITH leaving AS (
        SELECT pg_catalog.jsonb_build_array(c.currency, c.balance_type)::TEXT AS lane,
               c.provider_created_at AS at, i.pin,
               pg_catalog.max(c.provider_created_at) FILTER (
                 WHERE private.settlement_component_class(c.type, c.reporting_category) = 'payout')
                 OVER (PARTITION BY c.currency, c.balance_type) AS last_transfer
          FROM private.settlement_balance_pages AS p
          CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(p.pins) AS i(pin)
          JOIN private.settlement_components AS c
            ON c.tenant_id = p.tenant_id AND c.settlement_account_id = p.settlement_account_id
           AND c.component_id = i.pin ->> 'id' AND c.revision = (i.pin ->> 'revision')::INTEGER AND c.from_balance
         WHERE p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
           AND p.read_started_at = v_prior.read_started_at AND c.provider_created_at < p_account.balance_from
           AND v_prior.read_from IS DISTINCT FROM p_account.balance_from
      ), balances AS (
        SELECT lane, COALESCE(last_transfer + INTERVAL '1 second',
                 (v_prior.interval_starts ->> lane)::TIMESTAMPTZ, pg_catalog.min(at)) AS since,
               pg_catalog.jsonb_agg(pin) FILTER (WHERE last_transfer IS NULL OR at > last_transfer) AS pins
          FROM leaving GROUP BY lane, last_transfer
      )
      SELECT v_prior.interval_starts || COALESCE(pg_catalog.jsonb_object_agg(lane, since), '{}'::JSONB),
             pg_catalog.jsonb_object_agg(lane, pins) FILTER (WHERE pins IS NOT NULL)
        INTO v_starts, v_earlier FROM balances;
    ELSE
      v_chain := p_account.pass_started_at;
      v_starts := '{}'::JSONB;
    END IF;
  END IF;

  INSERT INTO private.settlement_balance_pages
    (tenant_id, settlement_account_id, read_started_at, page, read_from, read_until,
     has_more, observed_at, pins, pending_returns, requested_return, checked_return,
     chain_started_at, interval_starts, earlier_pins)
  VALUES (p_account.tenant_id, p_account.id, p_account.pass_started_at, v_page,
          p_account.balance_from, p_account.pass_until, v_more, p_seen, v_pins,
          NULLIF(v_pending, '{}'::JSONB), v_requested, v_checked, v_chain, v_starts, v_earlier);
  RETURN v_kept;
END;
$$;

REVOKE ALL ON FUNCTION private.keep_settlement_balance_page(private.settlement_accounts, JSONB, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.keep_settlement_balance_page(private.settlement_accounts, JSONB, TIMESTAMPTZ)
  TO tenant_guard;

-- Each source compares with its own last observation. For a first list the
-- matching balance row already describes the member. The converse still needs
-- a labelled independent observation, even for identical facts.
CREATE FUNCTION private.keep_settlement_observations(
  p_tenant_id UUID, p_account_id UUID, p_items JSONB, p_request_id TEXT, p_from_balance BOOLEAN)
RETURNS INTEGER
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_kept INTEGER;
  v_listed_for TEXT;
BEGIN
  IF NOT p_from_balance THEN
    SELECT a.pass_payouts[1] INTO STRICT v_listed_for
      FROM private.settlement_accounts AS a
     WHERE a.tenant_id = p_tenant_id AND a.id = p_account_id AND a.pass_stage = 'payout_members'
       AND a.pass_payouts[1] IS NOT NULL;
  END IF;

  INSERT INTO private.settlement_components (
    tenant_id, settlement_account_id, component_id, revision, amount, fee, net, currency,
    balance_type, type, reporting_category, first_status, provider_created_at, available_on,
    exchange_rate, source_id, source_kind, payment_intent_id, fee_parts, evidence_sha256,
    provider_request_id, recorded_at, from_balance, listed_for)
  SELECT p_tenant_id, p_account_id, i.id, COALESCE(newest.revision, 0) + 1, i.amount, i.fee,
         i.net, i.currency, i.balance_type, i.type, i.reporting_category,
         COALESCE(newest.first_status, i.status), i.created_at, i.available_at,
         i.exchange_rate, i.source_id, i.source_kind, i.payment_intent, i.parts, i.sha256,
         p_request_id, pg_catalog.clock_timestamp(), p_from_balance, v_listed_for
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
      SELECT c.revision, c.first_status FROM private.settlement_components AS c
       WHERE c.settlement_account_id = p_account_id AND c.component_id = i.id
       ORDER BY c.revision DESC LIMIT 1
    ) AS newest ON TRUE
    LEFT JOIN LATERAL (
      SELECT c.* FROM private.settlement_components AS c
       WHERE c.settlement_account_id = p_account_id AND c.component_id = i.id
         AND (NOT p_from_balance OR c.from_balance)
         AND (c.from_balance IS NOT FALSE OR c.listed_for = v_listed_for)
       ORDER BY (c.from_balance IS TRUE), c.revision DESC LIMIT 1
    ) AS prior ON TRUE
   WHERE prior.revision IS NULL
      OR (prior.amount, prior.fee, prior.net, prior.currency, prior.balance_type,
          prior.type, prior.reporting_category, prior.provider_created_at,
          prior.available_on, prior.exchange_rate, prior.source_id, prior.source_kind,
          prior.payment_intent_id, prior.fee_parts)
         IS DISTINCT FROM
         (i.amount, i.fee, i.net, i.currency, i.balance_type, i.type, i.reporting_category,
          i.created_at, i.available_at, i.exchange_rate, i.source_id, i.source_kind,
          i.payment_intent, i.parts);
  GET DIAGNOSTICS v_kept = ROW_COUNT;
  RETURN v_kept;
END $$;

REVOKE ALL ON FUNCTION private.keep_settlement_observations(UUID, UUID, JSONB, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.keep_settlement_observations(UUID, UUID, JSONB, TEXT, BOOLEAN)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.keep_settlement_components(
  p_tenant_id UUID, p_account_id UUID, p_items JSONB, p_request_id TEXT)
RETURNS INTEGER
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_balance BOOLEAN;
BEGIN
  SELECT a.pass_stage = 'balance' INTO STRICT v_balance
    FROM private.settlement_accounts AS a
   WHERE a.tenant_id = p_tenant_id AND a.id = p_account_id
     AND a.pass_stage IN ('balance', 'payout_members');

  RETURN private.keep_settlement_observations(
    p_tenant_id, p_account_id, p_items, p_request_id, v_balance);
END $$;

-- A list that disagrees with the balance has its own revision. Keep both
-- references stable across retries. A first identical confirmation adds proof
-- for the balance without invalidating the member or changing its digest.
CREATE FUNCTION private.settlement_listed_component(p_account_id UUID, p_component_id TEXT, p_payout_id TEXT)
RETURNS TABLE (
  revision INTEGER, balance_revision INTEGER, amount BIGINT, fee BIGINT, net BIGINT,
  currency TEXT, balance_type TEXT, transfer BOOLEAN)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER ROWS 1 SET search_path = ''
AS $$
  SELECT COALESCE(l.revision, b.revision),
         CASE WHEN b.is_transfer
           THEN b.revision
           WHEN l.revision IS NOT NULL AND b.revision IS NOT NULL AND
           (l.amount, l.fee, l.net, l.currency, l.balance_type, l.type, l.reporting_category,
            l.provider_created_at, l.available_on, l.exchange_rate, l.source_id, l.source_kind,
            l.payment_intent_id, l.fee_parts)
           IS DISTINCT FROM
           (b.amount, b.fee, b.net, b.currency, b.balance_type, b.type, b.reporting_category,
            b.provider_created_at, b.available_on, b.exchange_rate, b.source_id, b.source_kind,
            b.payment_intent_id, b.fee_parts)
           THEN b.revision END,
         COALESCE(l.amount, b.amount), COALESCE(l.fee, b.fee), COALESCE(l.net, b.net),
         COALESCE(l.currency, b.currency), COALESCE(l.balance_type, b.balance_type),
         b.is_transfer IS TRUE
    FROM (
      SELECT c.* FROM private.settlement_components AS c
       WHERE c.settlement_account_id = p_account_id AND c.component_id = p_component_id
         AND (c.from_balance IS NULL OR c.listed_for = p_payout_id)
       ORDER BY c.revision DESC LIMIT 1
    ) AS l
    FULL JOIN (
      SELECT c.*, CASE WHEN c.reporting_category = 'payout'
                       THEN private.settlement_component_class(c.type, c.reporting_category) = 'payout'
                       ELSE FALSE END AS is_transfer
        FROM private.settlement_components AS c
       WHERE c.settlement_account_id = p_account_id AND c.component_id = p_component_id
         AND c.from_balance
       ORDER BY c.revision DESC LIMIT 1
    ) AS b ON TRUE
$$;

REVOKE ALL ON FUNCTION private.settlement_listed_component(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_listed_component(UUID, TEXT, TEXT) TO tenant_guard;

-- Use the latest revision of each payout before discarding cleared IDs.
-- A declared return does not clear conflicting evidence. A current debit
-- still takes precedence because it is excluded from membership altogether.
CREATE FUNCTION private.settlement_debit_ids(p_account_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_object_agg(p.failure_balance_transaction_id, 'return'::TEXT)
           FILTER (WHERE p.failure_balance_transaction_id IS NOT NULL), '{}'::JSONB)
      || COALESCE((
           SELECT b.pending_returns FROM private.settlement_balance_pages AS b
            WHERE b.settlement_account_id = p_account_id
            ORDER BY b.read_started_at DESC, b.page DESC LIMIT 1
         ), '{}'::JSONB)
      || COALESCE(pg_catalog.jsonb_object_agg(p.balance_transaction_id, 'debit'::TEXT)
           FILTER (WHERE p.balance_transaction_id IS NOT NULL), '{}'::JSONB)
    FROM private.processor_payouts AS p
   WHERE p.settlement_account_id = p_account_id
     AND NOT EXISTS (
       SELECT FROM private.processor_payouts AS later
        WHERE later.settlement_account_id = p.settlement_account_id
          AND later.payout_id = p.payout_id AND later.revision > p.revision)
$$;

REVOKE ALL ON FUNCTION private.settlement_debit_ids(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_debit_ids(UUID) TO tenant_guard;

-- The named transfer is excluded even from the fallback balance type when its
-- independent observation is missing. Keep its declared ID in the digest.
CREATE OR REPLACE FUNCTION private.keep_settlement_snapshot(
  p_tenant_id UUID, p_account_id UUID, p_payout_id TEXT, p_component_ids TEXT[],
  p_pages INTEGER, p_started_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_payout private.processor_payouts%ROWTYPE;
  v_debit private.settlement_components%ROWTYPE;
  v_debit_ids JSONB;
  v_members TEXT[];
  v_listed RECORD;
  v_last RECORD;
  v_shared BOOLEAN;
  v_problems TEXT[];
  v_sha256 TEXT;
  v_revision INTEGER;
BEGIN
  SELECT p.* INTO STRICT v_payout FROM private.processor_payouts AS p
   WHERE p.settlement_account_id = p_account_id AND p.payout_id = p_payout_id
   ORDER BY p.revision DESC LIMIT 1;
  SELECT c.* INTO v_debit FROM private.settlement_components AS c
   WHERE c.settlement_account_id = p_account_id
     AND c.component_id = v_payout.balance_transaction_id
     AND c.from_balance
   ORDER BY c.revision DESC LIMIT 1;

  v_members := pg_catalog.array_remove(p_component_ids, v_payout.balance_transaction_id);
  v_debit_ids := private.settlement_debit_ids(p_account_id);

  -- Preserve a transfer reported by a second payout in the evidence, but
  -- never let that list count the movement again, even under a new type.
  SELECT pg_catalog.count(*) FILTER (WHERE NOT c.transfer)::INTEGER AS members,
         pg_catalog.bool_or(c.transfer) AS another_debit,
         COALESCE(pg_catalog.sum(c.amount) FILTER (WHERE NOT c.transfer AND c.currency = v_payout.currency), 0)::BIGINT AS amount,
         COALESCE(pg_catalog.sum(c.fee) FILTER (WHERE NOT c.transfer AND c.currency = v_payout.currency), 0)::BIGINT AS fee,
         COALESCE(pg_catalog.sum(c.net) FILTER (WHERE NOT c.transfer AND c.currency = v_payout.currency), 0)::BIGINT AS net,
         pg_catalog.bool_or(c.currency <> v_payout.currency) FILTER (WHERE NOT c.transfer) AS other_currency,
         CASE WHEN v_debit.balance_type IS NULL
              THEN pg_catalog.min(c.balance_type) FILTER (WHERE NOT c.transfer)
                <> pg_catalog.max(c.balance_type) FILTER (WHERE NOT c.transfer)
              ELSE pg_catalog.bool_or(c.balance_type <> v_debit.balance_type) FILTER (WHERE NOT c.transfer) END AS other_balance,
         pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(i.id, c.revision, c.balance_revision, c.declared_debit, c.declared_return)
           ORDER BY i.id COLLATE "C") AS facts
    INTO v_listed
    FROM pg_catalog.unnest(v_members) AS i(id)
    CROSS JOIN LATERAL private.settlement_listed_component(p_account_id, i.id, p_payout_id) AS listed
    CROSS JOIN LATERAL (
      SELECT listed.revision, listed.balance_revision, listed.amount, listed.fee, listed.net,
             listed.currency, listed.balance_type,
             (v_debit_ids ->> i.id = 'debit') IS TRUE AS declared_debit,
             (v_debit_ids ->> i.id IN ('return', 'pending')) IS TRUE AS declared_return,
             listed.transfer OR (v_debit_ids ->> i.id = 'debit') IS TRUE AS transfer
    ) AS c;
  v_shared := v_listed.another_debit OR EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(v_members) AS i(id)
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = p_account_id AND m.component_id = i.id
     WHERE m.payout_id <> p_payout_id
       AND NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshots AS later
          WHERE later.settlement_account_id = m.settlement_account_id
            AND later.payout_id = m.payout_id AND later.revision > m.snapshot_revision));

  v_problems := pg_catalog.array_remove(ARRAY[
    CASE WHEN v_listed.other_balance THEN 'balance_type' END,
    CASE WHEN v_listed.other_currency THEN 'currency' END,
    CASE WHEN v_debit.component_id IS NOT NULL AND (
         v_debit.net <> -v_payout.amount OR v_debit.currency <> v_payout.currency
         OR private.settlement_component_class(v_debit.type, v_debit.reporting_category)
            IS DISTINCT FROM 'payout'
         OR v_debit.source_id IS DISTINCT FROM v_payout.payout_id
         OR (v_debit.source_kind IS NOT NULL AND v_debit.source_kind <> 'payout'))
      THEN 'debit_differs' END,
    CASE WHEN v_debit.component_id IS NULL THEN 'debit_missing' END,
    CASE WHEN v_shared THEN 'in_another_payout' END,
    CASE WHEN v_listed.net <> v_payout.amount THEN 'sum_differs' END], NULL);
  v_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'payout', v_payout.payout_id, 'amount', v_payout.amount, 'currency', v_payout.currency,
      'debit', pg_catalog.jsonb_build_array(v_payout.balance_transaction_id, v_debit.revision),
      'members', v_listed.facts)::TEXT, 'UTF8')), 'hex');

  SELECT s.revision, s.evidence_sha256, s.problems INTO v_last FROM private.settlement_snapshots AS s
   WHERE s.settlement_account_id = p_account_id AND s.payout_id = p_payout_id
   ORDER BY s.revision DESC LIMIT 1;
  IF (v_last.evidence_sha256, v_last.problems) IS DISTINCT FROM (v_sha256, v_problems) THEN
    v_revision := COALESCE(v_last.revision, 0) + 1;
    INSERT INTO private.settlement_snapshots (
      tenant_id, settlement_account_id, payout_id, revision, payout_revision,
      debit_component_id, debit_revision, member_count, amount, fee, net, problems, pages,
      evidence_sha256, list_started_at, recorded_at)
    VALUES (p_tenant_id, p_account_id, p_payout_id, v_revision, v_payout.revision,
      v_debit.component_id, v_debit.revision, v_listed.members, v_listed.amount,
      v_listed.fee, v_listed.net, v_problems, p_pages, v_sha256, p_started_at,
      pg_catalog.clock_timestamp());
    INSERT INTO private.settlement_snapshot_members (
      tenant_id, settlement_account_id, payout_id, snapshot_revision, component_id,
      component_revision, balance_revision, declared_debit, declared_return)
    SELECT p_tenant_id, p_account_id, p_payout_id, v_revision, f.fact ->> 0,
           (f.fact ->> 1)::INTEGER, (f.fact ->> 2)::INTEGER, (f.fact ->> 3)::BOOLEAN, (f.fact ->> 4)::BOOLEAN
      FROM pg_catalog.jsonb_array_elements(v_listed.facts) AS f(fact);
  END IF;
  RETURN pg_catalog.cardinality(v_problems) = 0;
END $$;

-- Unlabelled debits need fresh proof. A later list cannot invalidate a proved
-- debit. For members, only compare facts when a newer observation exists.
-- A partial or failed list leaves the previous snapshot unproved until a full list succeeds.
CREATE FUNCTION private.settlement_snapshot_stale(p_account_id UUID, p_payout_id TEXT, p_debit_ids JSONB)
RETURNS BOOLEAN
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT (now.amount, now.currency, now.balance_transaction_id)
           IS DISTINCT FROM (used.amount, used.currency, used.balance_transaction_id)
      OR EXISTS (
        SELECT 1 FROM private.settlement_member_lists AS l
         WHERE l.settlement_account_id = p_account_id AND l.payout_id = p_payout_id
           AND (l.class IS NOT NULL OR l.pages > 0))
      OR n.debit_revision IS DISTINCT FROM (
        SELECT c.revision FROM private.settlement_components AS c
         WHERE c.settlement_account_id = p_account_id
           AND c.component_id = now.balance_transaction_id AND c.from_balance
         ORDER BY c.revision DESC LIMIT 1)
      OR EXISTS (
        SELECT 1
          FROM private.settlement_snapshot_members AS m
         WHERE m.settlement_account_id = p_account_id
           AND m.payout_id = p_payout_id
           AND m.snapshot_revision = n.revision
           AND ((m.declared_debit IS TRUE) <> ((p_debit_ids ->> m.component_id = 'debit') IS TRUE)
           OR (m.declared_return IS TRUE) <> ((p_debit_ids ->> m.component_id IN ('return', 'pending')) IS TRUE)
           OR CASE WHEN EXISTS (
             SELECT 1 FROM private.settlement_components AS c
              WHERE c.settlement_account_id = m.settlement_account_id
                AND c.component_id = m.component_id
                AND c.revision > GREATEST(m.component_revision, m.balance_revision))
           THEN EXISTS (
             SELECT 1 FROM private.settlement_listed_component(p_account_id, m.component_id, p_payout_id) AS k
              WHERE (k.revision, k.balance_revision)
                    IS DISTINCT FROM (m.component_revision, m.balance_revision))
           ELSE FALSE END))
    FROM (
      SELECT s.* FROM private.settlement_snapshots AS s
       WHERE s.settlement_account_id = p_account_id AND s.payout_id = p_payout_id
       ORDER BY s.revision DESC LIMIT 1
    ) AS n
    JOIN private.processor_payouts AS used
      ON used.settlement_account_id = p_account_id
     AND used.payout_id = p_payout_id
     AND used.revision = n.payout_revision
    CROSS JOIN LATERAL (
      SELECT p.* FROM private.processor_payouts AS p
       WHERE p.settlement_account_id = p_account_id AND p.payout_id = p_payout_id
       ORDER BY p.revision DESC LIMIT 1
    ) AS now
$$;

REVOKE ALL ON FUNCTION private.settlement_snapshot_stale(UUID, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_snapshot_stale(UUID, TEXT, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.settlement_snapshot_stale(p_account_id UUID, p_payout_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.settlement_snapshot_stale(p_account_id, p_payout_id, private.settlement_debit_ids(p_account_id))
$$;

-- Differences in expansion alone warrant a recheck during the balance overlap.
-- Differences in the cost evidence survive that window. Oldest attempts go first
-- so persistent disagreements cannot occupy all fifty places on every pass.
CREATE OR REPLACE FUNCTION private.settlement_payouts_to_list(p_account_id UUID, p_unread JSONB)
RETURNS TEXT[]
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.array_agg(d.payout_id
           ORDER BY d.started_at ASC NULLS FIRST, d.provider_created_at DESC, d.payout_id COLLATE "C")
    FROM (
      SELECT p.payout_id, p.provider_created_at, l.started_at
        FROM private.settlement_accounts AS s
        JOIN private.processor_payouts AS p ON p.settlement_account_id = s.id
        LEFT JOIN private.settlement_member_lists AS l
          ON l.settlement_account_id = s.id AND l.payout_id = p.payout_id
        LEFT JOIN LATERAL (
          SELECT k.revision,
                 private.settlement_payout_problems(s.id, p.payout_id, k.revision, k.problems)
                   AS problems
            FROM private.settlement_snapshots AS k
           WHERE k.settlement_account_id = s.id AND k.payout_id = p.payout_id
           ORDER BY k.revision DESC LIMIT 1
        ) AS n ON TRUE
       WHERE s.id = p_account_id
         AND private.settlement_payout_listed(p.automatic, p.method, p.reconciliation_status)
         AND NOT EXISTS (
           SELECT 1 FROM private.processor_payouts AS later
            WHERE later.settlement_account_id = p.settlement_account_id
              AND later.payout_id = p.payout_id
              AND later.revision > p.revision)
         AND NOT p_unread ? p.payout_id
         AND (l.ask_after IS NULL OR l.ask_after <= s.pass_started_at)
         AND CASE
               WHEN n.problems IS NULL OR pg_catalog.cardinality(n.problems) > 0 THEN TRUE
               WHEN private.settlement_snapshot_stale(s.id, p.payout_id,
                      (SELECT private.settlement_debit_ids(p_account_id))) THEN TRUE
               ELSE EXISTS (
                 SELECT 1 FROM private.settlement_snapshot_members AS m
                   JOIN private.settlement_components AS b
                     ON b.settlement_account_id = m.settlement_account_id
                    AND b.component_id = m.component_id AND b.revision = m.balance_revision
                   JOIN private.settlement_components AS c
                     ON c.settlement_account_id = m.settlement_account_id
                    AND c.component_id = m.component_id AND c.revision = m.component_revision
                  WHERE m.settlement_account_id = s.id AND m.payout_id = p.payout_id
                    AND m.snapshot_revision = n.revision AND m.balance_revision IS NOT NULL
                    AND (b.provider_created_at >= s.balance_from
                      OR (b.amount, b.fee, b.net, b.currency, b.balance_type, b.type, b.reporting_category,
                          b.fee_parts, b.source_id, b.provider_created_at, b.available_on, b.exchange_rate)
                        IS DISTINCT FROM
                         (c.amount, c.fee, c.net, c.currency, c.balance_type, c.type, c.reporting_category,
                          c.fee_parts, c.source_id, c.provider_created_at, c.available_on, c.exchange_rate)
                      OR b.source_kind <> c.source_kind
                      OR b.payment_intent_id <> c.payment_intent_id))
             END
       ORDER BY l.started_at ASC NULLS FIRST, p.provider_created_at DESC, p.payout_id COLLATE "C"
       LIMIT 50
    ) AS d
$$;

-- Only a complete balance read with distinct transaction IDs can confirm
-- a debit in this pass. A failed list can leave a newer debit than the last
-- snapshot. Do not reuse it on a retry unless this pass confirms that revision.
CREATE FUNCTION private.settlement_debit_request(p_account_id UUID)
RETURNS TABLE (component_id TEXT, must_confirm BOOLEAN)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER ROWS 1 SET search_path = ''
AS $$
  SELECT p.balance_transaction_id,
         c.from_balance IS TRUE AND (
           (n.debit_component_id, n.debit_revision) IS DISTINCT FROM (c.component_id, c.revision)
           OR (p.amount, p.currency) IS DISTINCT FROM (n.amount, n.currency))
    FROM private.settlement_accounts AS s
    CROSS JOIN LATERAL (
      SELECT k.balance_transaction_id, k.provider_created_at, k.amount, k.currency
        FROM private.processor_payouts AS k
       WHERE k.settlement_account_id = s.id AND k.payout_id = s.pass_payouts[1]
       ORDER BY k.revision DESC LIMIT 1
    ) AS p
    LEFT JOIN LATERAL (
      SELECT k.component_id, k.revision, k.provider_created_at, k.from_balance
        FROM private.settlement_components AS k
       WHERE k.settlement_account_id = s.id AND k.component_id = p.balance_transaction_id
       ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC LIMIT 1
    ) AS c ON TRUE
    LEFT JOIN LATERAL (
      SELECT k.debit_component_id, k.debit_revision, k.problems, used.amount, used.currency
        FROM private.settlement_snapshots AS k
        JOIN private.processor_payouts AS used
          ON used.settlement_account_id = k.settlement_account_id
         AND used.payout_id = k.payout_id AND used.revision = k.payout_revision
       WHERE k.settlement_account_id = s.id AND k.payout_id = s.pass_payouts[1]
       ORDER BY k.revision DESC LIMIT 1
    ) AS n ON TRUE
   WHERE s.id = p_account_id AND s.pass_stage = 'payout_members' AND s.pass_cursor IS NULL
     AND p.balance_transaction_id ~ '^txn_[A-Za-z0-9_]{1,250}$'
     AND CASE WHEN c.from_balance IS NOT TRUE THEN
                COALESCE(c.provider_created_at, p.provider_created_at) < s.balance_from
              WHEN (n.debit_component_id, n.debit_revision) IS DISTINCT FROM (c.component_id, c.revision)
                OR 'debit_differs' = ANY(n.problems) THEN
                NOT EXISTS (
                  SELECT FROM private.settlement_balance_pages AS last_page
                   WHERE last_page.settlement_account_id = s.id
                     AND last_page.read_started_at = s.pass_started_at
                     AND last_page.chain_started_at IS NOT NULL AND NOT last_page.has_more
                     AND EXISTS (
                       SELECT FROM private.settlement_balance_pages AS page
                        WHERE page.settlement_account_id = s.id
                          AND page.read_started_at = s.pass_started_at
                          AND page.pins @> pg_catalog.jsonb_build_array(
                            pg_catalog.jsonb_build_object('id', c.component_id, 'revision', c.revision))))
              ELSE FALSE END
$$;

REVOKE ALL ON FUNCTION private.settlement_debit_request(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_debit_request(UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.settlement_next_read(p_account_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE s.pass_stage
         WHEN 'payout_reads' THEN
           pg_catalog.jsonb_build_object('stage', s.pass_stage, 'payouts', s.pass_payouts)
         WHEN 'payout_members' THEN
           pg_catalog.jsonb_build_object('stage', s.pass_stage, 'payout', s.pass_payouts[1],
             'starting_after', s.pass_cursor)
           || COALESCE((
             SELECT pg_catalog.jsonb_build_object('debit_id', d.component_id)
               FROM private.settlement_debit_request(s.id) AS d
           ), '{}'::JSONB)
         ELSE
           pg_catalog.jsonb_build_object(
             'stage', s.pass_stage,
             'created_gte', EXTRACT(EPOCH FROM CASE s.pass_stage
               WHEN 'balance' THEN s.balance_from ELSE s.payouts_from END)::BIGINT,
             'created_lt', EXTRACT(EPOCH FROM s.pass_until)::BIGINT,
             'starting_after', s.pass_cursor)
           || CASE WHEN s.pass_stage = 'balance' AND s.pass_pages = 0 AND s.balance_from IS NOT NULL
              THEN COALESCE((
                SELECT pg_catalog.jsonb_build_object('return_id', i.id)
                  FROM (
                    SELECT p.pending_returns FROM private.settlement_balance_pages AS p
                     WHERE p.tenant_id = s.tenant_id AND p.settlement_account_id = s.id
                     ORDER BY p.read_started_at DESC, p.page DESC LIMIT 1
                  ) AS latest
                  CROSS JOIN LATERAL pg_catalog.jsonb_object_keys(latest.pending_returns) AS i(id)
                  CROSS JOIN LATERAL (
                    SELECT c.provider_created_at FROM private.settlement_components AS c
                     WHERE c.tenant_id = s.tenant_id AND c.settlement_account_id = s.id
                       AND c.component_id = i.id AND c.from_balance
                     ORDER BY c.revision DESC LIMIT 1
                  ) AS known
                 WHERE known.provider_created_at < s.balance_from
                 ORDER BY i.id COLLATE "C" <= (
                   SELECT p.requested_return FROM private.settlement_balance_pages AS p
                    WHERE p.tenant_id = s.tenant_id AND p.settlement_account_id = s.id
                      AND p.requested_return IS NOT NULL
                    ORDER BY p.read_started_at DESC LIMIT 1
                 ), i.id COLLATE "C" LIMIT 1
              ), '{}'::JSONB) ELSE '{}'::JSONB END
         END
    FROM private.settlement_accounts AS s
   WHERE s.id = p_account_id AND s.pass_stage IS NOT NULL
$$;

-- A separate read has its own request and can never advance the list cursor,
-- count as a member or make an invalid page partially succeed.
CREATE OR REPLACE FUNCTION private.keep_payout_members(
  p_tenant_id UUID, p_account_id UUID, p_payout_id TEXT, p_page JSONB, p_now TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_list private.settlement_member_lists%ROWTYPE;
  v_class TEXT;
  v_debit JSONB := p_page -> 'debit' -> 'item';
  v_ids TEXT[];
  v_proved BOOLEAN := FALSE;
BEGIN
  IF p_page ->> 'starting_after' IS NULL THEN
    INSERT INTO private.settlement_member_lists AS l
      (tenant_id, settlement_account_id, payout_id, started_at)
    VALUES (p_tenant_id, p_account_id, p_payout_id, p_now)
    ON CONFLICT (settlement_account_id, payout_id) DO UPDATE
      SET started_at = EXCLUDED.started_at, component_ids = '{}', pages = 0;
  END IF;
  SELECT l.* INTO STRICT v_list FROM private.settlement_member_lists AS l
   WHERE l.settlement_account_id = p_account_id AND l.payout_id = p_payout_id;

  v_ids := ARRAY(
    SELECT i.item ->> 'id' FROM pg_catalog.jsonb_array_elements(p_page -> 'items')
             WITH ORDINALITY AS i(item, place) ORDER BY i.place);
  v_class := CASE
    WHEN p_page ? 'unread' THEN p_page ->> 'unread'
    -- An unchanged mismatch can stay visible after a missing response.
    WHEN v_debit IS NULL AND p_page ->> 'starting_after' IS NULL AND EXISTS (
      SELECT FROM private.settlement_debit_request(p_account_id) AS d WHERE d.must_confirm)
      THEN 'read_failed'
    WHEN v_ids && v_list.component_ids THEN 'changed'
    WHEN (v_debit ->> 'amount')::BIGINT - (v_debit ->> 'fee')::BIGINT
           <> (v_debit ->> 'net')::BIGINT THEN 'arithmetic'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(p_page -> 'items') AS i(item)
       WHERE (i.item ->> 'amount')::BIGINT - (i.item ->> 'fee')::BIGINT <> (i.item ->> 'net')::BIGINT
    ) THEN 'arithmetic' END;

  IF v_class IS NULL THEN
    IF v_debit IS NOT NULL THEN
      PERFORM private.keep_settlement_observations(p_tenant_id, p_account_id,
        pg_catalog.jsonb_build_array(v_debit), p_page -> 'debit' ->> 'request_id', TRUE);
      INSERT INTO private.settlement_debit_reads
        (tenant_id, settlement_account_id, payout_id, payout_revision, list_started_at,
         component_id, component_revision, observed_at, provider_request_id, evidence_sha256)
        SELECT p_tenant_id, p_account_id, p_payout_id, p.revision, v_list.started_at,
               c.component_id, c.revision, p_now, p_page -> 'debit' ->> 'request_id', v_debit ->> 'sha256'
          FROM private.processor_payouts AS p
          JOIN private.settlement_components AS c
            ON c.tenant_id = p.tenant_id AND c.settlement_account_id = p.settlement_account_id
           AND c.component_id = p.balance_transaction_id AND c.from_balance
         WHERE p.tenant_id = p_tenant_id AND p.settlement_account_id = p_account_id
           AND p.payout_id = p_payout_id AND c.component_id = v_debit ->> 'id'
         ORDER BY p.revision DESC, c.revision DESC LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'settlement_debit_observation_missing' USING ERRCODE = '22023';
      END IF;
    END IF;
    PERFORM private.keep_settlement_components(
      p_tenant_id, p_account_id, p_page -> 'items', p_page ->> 'request_id');
    v_list.component_ids := v_list.component_ids || v_ids;
    v_list.pages := v_list.pages + 1;
    IF p_page -> 'has_more' = 'true'::JSONB THEN
      UPDATE private.settlement_member_lists AS l
         SET component_ids = v_list.component_ids, pages = v_list.pages
       WHERE l.settlement_account_id = p_account_id AND l.payout_id = p_payout_id;
      RETURN TRUE;
    END IF;
    v_proved := private.keep_settlement_snapshot(p_tenant_id, p_account_id, p_payout_id,
      v_list.component_ids, v_list.pages, v_list.started_at);
  END IF;

  v_list.tries := CASE WHEN v_proved THEN 0 ELSE v_list.tries + 1 END;
  UPDATE private.settlement_member_lists AS l
     SET component_ids = '{}', pages = 0, tries = v_list.tries, class = v_class,
         since = CASE WHEN v_class IS NOT NULL THEN COALESCE(l.since, p_now) END,
         ask_after = CASE WHEN NOT v_proved THEN p_now + LEAST(INTERVAL '1 day',
           INTERVAL '1 hour' * pg_catalog.power(2, LEAST(v_list.tries, 6) - 1)) END
   WHERE l.settlement_account_id = p_account_id AND l.payout_id = p_payout_id;
  RETURN FALSE;
END $$;

-- Prefer the latest independent observation for failed and repeated payments.
-- An unexpanded source from either read cannot erase a known PaymentIntent for
-- the same movement. An explicit correction or a changed source supersedes it.
CREATE OR REPLACE FUNCTION private.settlement_payout_composition(
  p_tenant_id UUID, p_account_id UUID, p_payout_id TEXT, p_revision INTEGER,
  p_after_component_id TEXT, p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_debit_ids JSONB;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', TRUE), '')::UUID)
     IS NOT TRUE THEN
    RAISE EXCEPTION 'settlement_tenant_not_entered' USING ERRCODE = '42501';
  END IF;
  -- A transfer named anywhere on this account cannot establish or reverse a
  -- payment, even if a different payout's list describes it as a Charge.
  v_debit_ids := private.settlement_debit_ids(p_account_id);
  RETURN (
    WITH listed AS MATERIALIZED (
      SELECT c.component_id, c.provider_created_at, c.type, c.reporting_category, c.currency,
             c.amount, c.fee, c.net, c.source_id, c.source_kind,
             -- A corrected payout can withdraw its claim, but cannot turn
             -- an independently observed return into a listed fee or gift.
             (m.declared_return IS TRUE OR
               private.settlement_component_class(b.type, b.reporting_category)
                 IS NOT DISTINCT FROM 'payout_reversal') AS declared_return,
             (b.revision IS NOT NULL AND
               (c.amount, c.fee, c.net, c.currency, c.balance_type, c.fee_parts)
               IS DISTINCT FROM
               (b.amount, b.fee, b.net, b.currency, b.balance_type, b.fee_parts)) AS money_differs,
             -- Only the independent revision pinned by this snapshot may
             -- expand the same Charge. Never replace a listed PaymentIntent.
             COALESCE(c.payment_intent_id, CASE
               WHEN c.reporting_category = 'charge' AND c.source_id = b.source_id
                 AND (c.source_kind IS NULL OR c.source_kind = 'charge')
                 AND (b.source_kind IS NULL OR b.source_kind = 'charge')
                 AND (c.amount, c.fee, c.net, c.currency, c.balance_type, c.type, c.reporting_category,
                      c.provider_created_at, c.available_on, c.exchange_rate, c.fee_parts)
                     IS NOT DISTINCT FROM
                     (b.amount, b.fee, b.net, b.currency, b.balance_type, b.type, b.reporting_category,
                      b.provider_created_at, b.available_on, b.exchange_rate, b.fee_parts)
               THEN b.payment_intent_id END) AS payment_intent_id,
             a.legal_entity_id, a.provider_account_id, a.livemode, c.currency = p.currency AS counted
        FROM private.settlement_snapshots AS s
        JOIN private.settlement_accounts AS a
          ON a.tenant_id = s.tenant_id AND a.id = s.settlement_account_id
        JOIN private.processor_payouts AS p
          ON p.settlement_account_id = s.settlement_account_id
         AND p.payout_id = s.payout_id AND p.revision = s.payout_revision
        JOIN private.settlement_snapshot_members AS m
          ON m.settlement_account_id = s.settlement_account_id
         AND m.payout_id = s.payout_id AND m.snapshot_revision = s.revision
        CROSS JOIN LATERAL (
          SELECT k.* FROM private.settlement_components AS k
           WHERE k.settlement_account_id = m.settlement_account_id
             AND k.component_id = m.component_id AND k.revision = m.component_revision
          OFFSET 0
        ) AS c
        LEFT JOIN LATERAL (
          SELECT k.* FROM private.settlement_components AS k
           WHERE k.settlement_account_id = m.settlement_account_id
             AND k.component_id = m.component_id AND k.revision = m.balance_revision
             AND k.from_balance
          OFFSET 0
        ) AS b ON TRUE
       WHERE s.tenant_id = p_tenant_id
         AND s.settlement_account_id = p_account_id
         AND s.payout_id = p_payout_id
         AND s.revision = p_revision
         AND m.declared_debit IS NOT TRUE
         AND (b.revision IS NULL OR
              private.settlement_component_class(b.type, b.reporting_category) IS DISTINCT FROM 'payout')
    ), kind AS MATERIALIZED (
      SELECT d.type, d.reporting_category,
             private.settlement_component_class(d.type, d.reporting_category) AS class
        FROM (SELECT DISTINCT l.type, l.reporting_category FROM listed AS l) AS d
    ), member AS MATERIALIZED (
      SELECT l.*, x.conflict AS evidence_conflict,
             CASE WHEN NOT x.conflict THEN k.class END AS class
        FROM listed AS l
        JOIN kind AS k ON k.type = l.type AND k.reporting_category = l.reporting_category
        CROSS JOIN LATERAL (
          SELECT CASE WHEN v_debit_ids ->> l.component_id = 'pending' THEN TRUE
                      WHEN k.class = 'payout_reversal' THEN l.fee <> 0
                      WHEN k.class = 'charge' AND l.money_differs THEN TRUE
                      ELSE l.declared_return END AS conflict
        ) AS x
    ), charge_sources AS (
      SELECT k.source_id
        FROM (SELECT DISTINCT payment_intent_id FROM member
               WHERE class = 'charge' AND payment_intent_id IS NOT NULL) AS p
        CROSS JOIN LATERAL (
          SELECT c.source_id FROM private.settlement_components AS c
           WHERE c.settlement_account_id = p_account_id
             AND c.payment_intent_id = p.payment_intent_id AND c.reporting_category = 'charge'
          OFFSET 0
        ) AS k
    ), unexpanded AS MATERIALIZED (
      -- The payment index omits these failures. Check the account once and
      -- retain only candidates for this payout's charges, including retries.
      SELECT pg_catalog.jsonb_object_agg(f.source_id, f.ids) AS by_charge
        FROM (
          SELECT c.source_id, pg_catalog.jsonb_agg(DISTINCT c.component_id) AS ids
            FROM private.settlement_components AS c
           WHERE c.settlement_account_id = p_account_id
             AND c.payment_intent_id IS NULL AND c.reporting_category = 'charge_failure'
             AND (c.source_id IN (SELECT source_id FROM charge_sources)) IS TRUE
           GROUP BY c.source_id
        ) AS f
    ), linked AS MATERIALIZED (
      SELECT m.*, k.donation_id AS contribution_id, COALESCE(x.parts, '[]'::JSONB) AS parts,
             m.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
               'dispute_reversal') AS of_a_gift,
             CASE
               WHEN m.evidence_conflict THEN 'identity_differs'
               WHEN m.class = 'charge_failure' THEN 'payment_failed'
               WHEN (m.class IN ('charge', 'refund', 'refund_failure', 'dispute',
                 'dispute_reversal')) IS NOT TRUE THEN NULL
               WHEN same.doubt IN ('payment_failed', 'identity_differs') THEN same.doubt
               WHEN k.donation_id IS NULL THEN 'not_in_giving'
               WHEN same.doubt IS NOT NULL THEN same.doubt
               WHEN EXISTS (
                 SELECT 1 FROM private.settlement_snapshot_members AS other
                  WHERE other.settlement_account_id = p_account_id
                    AND other.component_id = m.component_id AND other.payout_id <> p_payout_id
                    AND NOT EXISTS (
                      SELECT 1 FROM private.settlement_snapshots AS newer
                       WHERE newer.settlement_account_id = other.settlement_account_id
                         AND newer.payout_id = other.payout_id
                         AND newer.revision > other.snapshot_revision))
                 THEN 'repeated'
               WHEN g.id IS NULL THEN 'gift_not_posted'
               WHEN g.currency <> m.currency THEN 'other_currency'
               WHEN x.total IS NULL AND k.standing IN ('open', 'warning') THEN 'dispute_open'
               WHEN x.total IS NULL AND k.standing = 'won' THEN 'dispute_won'
               WHEN x.total IS NULL THEN 'not_booked'
               WHEN x.total <> m.amount THEN 'amount_differs'
             END AS reason
        FROM member AS m
        CROSS JOIN LATERAL (
          SELECT CASE WHEN m.payment_intent_id IS NOT NULL THEN (
            WITH payment AS MATERIALIZED (
              SELECT c.component_id, c.source_id, c.reporting_category
                FROM private.settlement_components AS c
               WHERE c.settlement_account_id = p_account_id
                 AND c.payment_intent_id = m.payment_intent_id
            ), related AS (
              SELECT component_id FROM payment
              UNION
              SELECT f.id FROM payment AS c
                CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(
                  (SELECT by_charge FROM unexpanded) -> c.source_id) AS f(id)
               WHERE c.reporting_category = 'charge'
            ), evidence AS MATERIALIZED (
              SELECT r.component_id, k.payment_intent_id, k.source_id, k.source_kind, k.type, k.category,
                     k.confirmed AND NOT (v_debit_ids ? r.component_id) AND
                       pg_catalog.count(*) OVER (PARTITION BY r.component_id) = 1 AS single_claim
                FROM related AS r
                CROSS JOIN LATERAL (
                  -- Compare each reader's surviving observations. An obsolete balance
                  -- identity must not veto a list that expands the corrected source.
                  WITH observations AS MATERIALIZED (
                    SELECT c.from_balance IS TRUE AS independent, c.listed_for, c.revision, c.payment_intent_id,
                           c.source_id, c.source_kind, c.type, c.reporting_category AS category
                      FROM private.settlement_components AS c
                     WHERE c.settlement_account_id = p_account_id AND c.component_id = r.component_id
                       AND (c.listed_for IS NULL OR EXISTS (
                         SELECT 1 FROM private.settlement_snapshot_members AS seen
                          WHERE seen.settlement_account_id = c.settlement_account_id
                            AND seen.component_id = c.component_id AND seen.payout_id = c.listed_for
                            AND seen.declared_debit IS NOT TRUE
                            AND EXISTS (
                              SELECT 1 FROM private.settlement_snapshot_members AS saved
                               WHERE saved.settlement_account_id = seen.settlement_account_id
                                 AND saved.payout_id = seen.payout_id AND saved.component_id = seen.component_id
                                 AND saved.component_revision = c.revision
                                 AND saved.declared_debit IS NOT TRUE
                                 AND saved.snapshot_revision <= seen.snapshot_revision)
                            AND seen.snapshot_revision = (
                              SELECT n.revision FROM private.settlement_snapshots AS n
                               WHERE n.settlement_account_id = seen.settlement_account_id
                                 AND n.payout_id = seen.payout_id
                               ORDER BY n.revision DESC LIMIT 1)))
                  ), readings AS MATERIALIZED (
                    -- A partial balance pass can reveal a possible failure, but
                    -- only a completed pass can replace its identity or release
                    -- a retry. Ordinary movements need no page history lookup.
                    SELECT c.*, CASE
                      WHEN NOT c.independent OR NOT EXISTS (
                        SELECT FROM observations WHERE category = 'charge_failure'
                      ) THEN TRUE
                      ELSE EXISTS (
                        SELECT FROM private.settlement_balance_pages AS page
                         WHERE page.settlement_account_id = p_account_id
                           AND page.tenant_id = p_tenant_id
                           AND (page.pins @> pg_catalog.jsonb_build_array(
                                  pg_catalog.jsonb_build_object('id', r.component_id, 'revision', c.revision))
                             OR (page.requested_return = r.component_id
                               AND (page.checked_return ->> 'revision')::INTEGER = c.revision))
                           AND EXISTS (
                             SELECT FROM private.settlement_balance_pages AS last_page
                              WHERE last_page.settlement_account_id = page.settlement_account_id
                                AND last_page.tenant_id = page.tenant_id
                                AND last_page.read_started_at = page.read_started_at
                                AND NOT last_page.has_more AND last_page.chain_started_at IS NOT NULL))
                      END AS confirmed
                      FROM observations AS c
                  ), current_read AS MATERIALIZED (
                    SELECT c.* FROM readings AS c
                     WHERE NOT EXISTS (
                         SELECT 1 FROM readings AS n
                          WHERE n.confirmed AND n.revision > c.revision AND n.independent = c.independent
                            AND n.listed_for IS NOT DISTINCT FROM c.listed_for
                            AND (n.payment_intent_id IS NOT NULL OR n.source_id <> c.source_id
                              OR n.source_kind <> c.source_kind OR n.type <> c.type
                              OR n.category <> c.category
                              OR (NOT c.confirmed AND c.category = 'charge_failure'
                                AND n.source_id IS NOT NULL)))
                  ), candidates AS MATERIALIZED (
                    SELECT v.* FROM current_read AS v
                     WHERE NOT (v_debit_ids ? r.component_id)
                       AND (v.payment_intent_id IS NOT NULL OR v.source_id IS NOT NULL)
                       AND (v.category NOT IN ('charge', 'charge_failure')
                            OR v.source_kind IS NULL OR v.source_kind = 'charge')
                       AND (v.independent OR NOT EXISTS (
                         SELECT 1 FROM current_read AS b
                          WHERE b.independent AND b.confirmed AND (b.payment_intent_id IS NOT NULL
                            OR b.source_id <> v.source_id OR b.source_kind <> v.source_kind
                            OR b.type <> v.type OR b.category <> v.category)))
                    UNION ALL
                    -- A completed list may be the only reading that names
                    -- the failed Charge. Withhold it during a dispute, but
                    -- never use that reading to clear a paid retry.
                    SELECT f.* FROM readings AS f
                     WHERE v_debit_ids ->> r.component_id = 'pending'
                       AND f.category = 'charge_failure'
                       AND (f.source_kind IS NULL OR f.source_kind = 'charge')
                  )
                  -- Keep competing identities until a balance read resolves them.
                  -- A disputed return cannot turn a Charge-only failure into
                  -- proof that a different payment failed instead.
                  SELECT DISTINCT ON (v.category, v.source_id, v.payment_intent_id) v.*
                    FROM candidates AS v
                   WHERE v_debit_ids ->> r.component_id = 'pending' OR NOT EXISTS (
                     SELECT 1 FROM candidates AS b
                      WHERE b.confirmed AND b.category = v.category
                        AND b.payment_intent_id IS NOT NULL AND b.source_id IS NOT NULL
                        AND ((v.payment_intent_id IS NULL AND v.source_id = b.source_id)
                          OR (v.source_id IS NULL AND v.payment_intent_id = b.payment_intent_id)))
                   ORDER BY v.category, v.source_id, v.payment_intent_id,
                            v.confirmed DESC, (v.source_kind IS NOT NULL) DESC, v.independent DESC, v.revision DESC
                ) AS k
            )
            SELECT CASE
                     WHEN pg_catalog.bool_or(o.includes_member) IS NOT TRUE THEN 'identity_differs'
                     WHEN m.class = 'charge'
                       AND pg_catalog.bool_or(o.failures > o.charges
                         OR (o.is_its_own AND o.failures > 0)) THEN 'payment_failed'
                     WHEN CASE WHEN m.class = 'charge'
                         THEN pg_catalog.sum(o.charges - o.confirmed_failures) > 1
                         ELSE pg_catalog.bool_or(o.is_its_own AND o.most_of_a_kind > 1) END
                       THEN 'repeated'
                   END
              FROM (
                SELECT k.source_id IS NOT DISTINCT FROM m.source_id AS is_its_own,
                       pg_catalog.bool_or(k.component_id = m.component_id AND k.single_claim
                         AND k.payment_intent_id = m.payment_intent_id
                         AND k.type = m.type AND k.category = m.reporting_category
                         AND (k.source_id <> m.source_id OR k.source_kind <> m.source_kind)
                           IS NOT TRUE) AS includes_member,
                       pg_catalog.count(*) FILTER (WHERE k.category = 'charge') AS charges,
                       pg_catalog.count(DISTINCT k.component_id) FILTER (WHERE k.category = 'charge_failure') AS failures,
                       -- A disputed reversal withholds every candidate Charge,
                       -- but cannot clear any of them to justify a paid retry.
                       pg_catalog.count(*) FILTER (WHERE k.category = 'charge_failure'
                         AND k.single_claim AND k.source_id IS NOT NULL
                         AND (k.source_kind IS NULL OR k.source_kind = 'charge')
                         AND private.settlement_component_class(k.type, k.category) = 'charge_failure')
                         AS confirmed_failures,
                       GREATEST(
                         pg_catalog.count(*) FILTER (WHERE k.category = 'refund'),
                         pg_catalog.count(*) FILTER (WHERE k.category = 'refund_failure'),
                         pg_catalog.count(*) FILTER (WHERE k.category = 'dispute'),
                         pg_catalog.count(*) FILTER (WHERE k.category = 'dispute_reversal')
                       ) AS most_of_a_kind
                  FROM evidence AS k
                 WHERE k.payment_intent_id = m.payment_intent_id
                    OR (k.payment_intent_id IS NULL AND k.category = 'charge_failure'
                      AND k.source_id IN (
                        SELECT a.source_id FROM evidence AS a
                         WHERE a.payment_intent_id = m.payment_intent_id AND a.category = 'charge'))
                 GROUP BY k.source_id
              ) AS o
          ) END AS doubt
          OFFSET 0
        ) AS same
        LEFT JOIN LATERAL (
          SELECT d.id AS donation_id, NULL::TEXT AS standing
            FROM public.donations AS d
           WHERE m.class IN ('charge', 'charge_failure')
             AND (m.source_kind IS NULL OR m.source_kind = 'charge')
             AND d.tenant_id = p_tenant_id
             AND d.intake_format = 'line_based'
             AND d.legal_entity_id = m.legal_entity_id
             AND d.provider_account_ref = m.provider_account_id
             AND d.livemode = m.livemode
             AND d.stripe_payment_intent_id = m.payment_intent_id
          UNION ALL
          -- The refund's donation reference guarantees only the tenant.
          -- Re-establish which account took the payment before naming it.
          SELECT r.donation_id, NULL
            FROM private.gift_refunds AS r
            JOIN public.donations AS d
              ON d.tenant_id = p_tenant_id AND d.id = r.donation_id
             AND d.intake_format = 'line_based'
             AND d.legal_entity_id = m.legal_entity_id
             AND d.provider_account_ref = m.provider_account_id
             AND d.livemode = m.livemode
             AND d.currency = r.currency
             AND d.stripe_payment_intent_id = m.payment_intent_id
           WHERE m.class IN ('refund', 'refund_failure')
             AND r.tenant_id = p_tenant_id
             AND r.account = m.provider_account_id
             AND r.livemode = m.livemode
             AND r.refund_id = m.source_id
          UNION ALL
          SELECT q.donation_id, q.status
            FROM public.gift_disputes AS q
            JOIN public.donations AS d
              ON d.tenant_id = p_tenant_id AND d.id = q.donation_id
             AND d.intake_format = 'line_based'
             AND d.legal_entity_id = m.legal_entity_id
             AND d.provider_account_ref = m.provider_account_id
             AND d.livemode = m.livemode
             AND d.currency = q.currency
             AND d.stripe_payment_intent_id = m.payment_intent_id
           WHERE m.class IN ('dispute', 'dispute_reversal')
             AND q.tenant_id = p_tenant_id
             AND q.provider_account_ref = m.provider_account_id
             AND q.livemode = m.livemode
             AND q.dispute_id = m.source_id
        ) AS k ON same.doubt IS DISTINCT FROM 'identity_differs'
        LEFT JOIN public.posted_gifts AS g
          ON g.tenant_id = p_tenant_id AND g.donation_id = k.donation_id
         AND g.legal_entity_id = m.legal_entity_id
        LEFT JOIN LATERAL (
          SELECT pg_catalog.sum(b.amount) AS total,
                 pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'fund_id', CASE WHEN w.named THEN f.id END,
                   'name', CASE WHEN w.named THEN f.name END,
                   'amount_minor', b.amount) ORDER BY t.line_number) AS parts
            FROM private.posted_gift_line_targets AS t
            CROSS JOIN LATERAL (
              SELECT CASE WHEN m.class = 'charge' THEN t.amount ELSE 0 END
                       + COALESCE(pg_catalog.sum(e.amount_delta_cents), 0) AS amount
                FROM public.posted_gift_entries AS e
               WHERE e.tenant_id = p_tenant_id AND e.posted_gift_id = g.id
                 AND e.posted_gift_line_id = t.id
                 AND CASE WHEN m.class = 'charge'
                       THEN e.entry_kind IN ('correction_delta', 'void', 'write_off')
                       ELSE e.source_key = m.source_id || '/' || t.id::TEXT
                         AND e.entry_kind = CASE m.class
                           WHEN 'refund' THEN 'refund_reversal'
                           WHEN 'refund_failure' THEN 'refund_reinstatement'
                           WHEN 'dispute' THEN 'dispute_reversal'
                           WHEN 'dispute_reversal' THEN 'dispute_reinstatement' END END
            ) AS b
            LEFT JOIN public.funds AS f ON f.tenant_id = p_tenant_id AND f.id = t.fund_id
            CROSS JOIN LATERAL (
              SELECT (t.missionary_id IS NULL AND f.fund_kind <> 'missionary') IS TRUE AS named
            ) AS w
           WHERE t.tenant_id = p_tenant_id AND t.posted_gift_id = g.id AND b.amount <> 0
        ) AS x ON TRUE
    ), shared AS (
      SELECT part.fund_id, part.name, l.class, part.amount_minor
        FROM linked AS l
        CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(l.parts)
          AS part(fund_id UUID, name TEXT, amount_minor BIGINT)
       WHERE l.of_a_gift AND l.reason IS NULL AND l.counted
    ), attribution AS MATERIALIZED (
      -- The snapshot pins the movements, but a later reversal or gift correction
      -- can change their shares. Hash each displayed allocation with its movement
      -- so equal amounts exchanged between Funds cannot cancel out. Only fixed-size
      -- digests enter the ordered aggregate, and only paged reads need it.
      SELECT pg_catalog.sha256(
               pg_catalog.convert_to(pg_catalog.jsonb_build_array(
                 p_tenant_id, p_account_id, p_payout_id, p_revision)::TEXT, 'UTF8')
               || pg_catalog.string_agg(pg_catalog.sha256(pg_catalog.convert_to(
                    pg_catalog.jsonb_build_array(l.component_id, l.class, l.contribution_id,
                      l.reason, CASE WHEN l.reason IS NULL THEN l.parts END)::TEXT, 'UTF8')),
                    ''::BYTEA ORDER BY l.component_id COLLATE "C")) AS digest
        FROM linked AS l
    ), cursors AS NOT MATERIALIZED (
      -- The prefix versions the opaque cursor in the deployed request format.
      -- Keep the full snapshot revision inside the digest, even for long IDs.
      SELECT m.provider_created_at, m.component_id,
             '1/txn_' || pg_catalog.encode(pg_catalog.sha256(
               (SELECT digest FROM attribution) || pg_catalog.convert_to(m.component_id, 'UTF8')),
               'hex') AS token
        FROM member AS m
    ), page AS (
      SELECT l.* FROM linked AS l
       WHERE p_after_component_id IS NULL
          OR (l.provider_created_at, l.component_id COLLATE "C") < (
            SELECT z.provider_created_at, z.component_id COLLATE "C" FROM cursors AS z
             WHERE z.token = p_after_component_id)
       ORDER BY l.provider_created_at DESC, l.component_id COLLATE "C" DESC
       LIMIT p_limit + 1
    ), shown AS (
      SELECT * FROM page ORDER BY provider_created_at DESC, component_id COLLATE "C" DESC
       LIMIT p_limit
    )
    SELECT pg_catalog.jsonb_build_object(
      'funds', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'fund_id', s.fund_id, 'name', s.name, 'gifts_minor', s.gifts,
                 'refunds_minor', s.refunds, 'disputes_minor', s.disputes,
                 'total_minor', s.total)
               ORDER BY pg_catalog.lower(s.name) NULLS LAST, s.fund_id), '[]'::JSONB)
          FROM (
            SELECT h.fund_id, h.name, pg_catalog.sum(h.amount_minor) AS total,
                   COALESCE(pg_catalog.sum(h.amount_minor)
                     FILTER (WHERE h.class = 'charge'), 0) AS gifts,
                   COALESCE(pg_catalog.sum(h.amount_minor)
                     FILTER (WHERE h.class IN ('refund', 'refund_failure')), 0) AS refunds,
                   COALESCE(pg_catalog.sum(h.amount_minor)
                     FILTER (WHERE h.class IN ('dispute', 'dispute_reversal')), 0) AS disputes
              FROM shared AS h GROUP BY h.fund_id, h.name
          ) AS s),
      'unattributed', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'reason', u.reason, 'count', u.count, 'amount_minor', u.amount)
               ORDER BY u.reason), '[]'::JSONB)
          FROM (
            SELECT l.reason, pg_catalog.count(*) AS count, pg_catalog.sum(l.amount) AS amount
              FROM linked AS l WHERE l.of_a_gift AND l.reason IS NOT NULL AND l.counted
             GROUP BY l.reason
          ) AS u),
      'transaction_fees_minor',
        (SELECT COALESCE(pg_catalog.sum(l.fee), 0) FROM linked AS l WHERE l.counted AND NOT l.evidence_conflict),
      'own_fees_minor',
        (SELECT COALESCE(-pg_catalog.sum(l.amount), 0) FROM linked AS l
          WHERE l.counted AND l.class IN ('provider_fee', 'tax')),
      'other', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'class', o.class, 'count', o.count, 'amount_minor', o.amount)
               ORDER BY o.class NULLS FIRST), '[]'::JSONB)
          FROM (
            -- A contradictory return has no proved fee. Show its net once
            -- here and keep the provider's gross, fee and net on the raw row.
            SELECT l.class, pg_catalog.count(*) AS count,
                   pg_catalog.sum(CASE WHEN l.evidence_conflict THEN l.net ELSE l.amount END) AS amount
              FROM linked AS l
             WHERE l.counted AND l.of_a_gift IS NOT TRUE
               AND (l.class IN ('provider_fee', 'tax')) IS NOT TRUE
             GROUP BY l.class
          ) AS o),
      'other_currency_count', (SELECT pg_catalog.count(*) FROM linked AS l WHERE NOT l.counted),
      'transactions', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'transaction_id', l.component_id, 'created_at', l.provider_created_at,
                 'class', l.class, 'type', l.type, 'reporting_category', l.reporting_category,
                 'currency', l.currency, 'amount_minor', l.amount, 'fee_minor', l.fee,
                 'net_minor', l.net, 'contribution_id', l.contribution_id, 'reason', l.reason,
                 'parts', CASE WHEN l.reason IS NULL THEN l.parts ELSE '[]'::JSONB END)
               ORDER BY l.provider_created_at DESC, l.component_id COLLATE "C" DESC), '[]'::JSONB)
          FROM shown AS l),
      'next_after', (
        SELECT z.token FROM cursors AS z
         WHERE (SELECT pg_catalog.count(*) FROM page) > p_limit
           AND z.component_id = (
             SELECT l.component_id FROM shown AS l
              ORDER BY l.provider_created_at, l.component_id COLLATE "C" LIMIT 1)))
    -- A cursor is issued only when another row exists. No match means restart.
    WHERE p_after_component_id IS NULL OR EXISTS (SELECT 1 FROM page)
  );
END $$;

-- Validate independent retrieval against the same request under the account
-- lock. Older workers can omit it. Missing evidence stays unproved.

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
  v_lookup JSONB;
  v_requested TEXT;
  v_from TIMESTAMPTZ;
  v_last JSONB;
  v_bad TEXT;
  v_class TEXT;
  v_kept INTEGER;
  v_more BOOLEAN;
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
  IF p_page ?| ARRAY['debit_id', 'return_id']
     OR (p_page ? 'debit' AND v_stage <> 'payout_members')
     OR (p_page ? 'return_check' AND v_stage <> 'balance') THEN
    RAISE EXCEPTION 'settlement_page_unasked' USING ERRCODE = '22023',
      DETAIL = 'A separate lookup must answer the requested read at its own stage.';
  END IF;
  IF p_page ?| ARRAY['debit', 'return_check'] THEN
    v_lookup := COALESCE(p_page -> 'debit', p_page -> 'return_check');
    IF pg_catalog.jsonb_typeof(v_lookup) <> 'object' THEN
      RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023';
    END IF;
    IF (v_lookup - ARRAY['item', 'request_id'] = '{}'::JSONB
        AND private.settlement_component_ok(v_lookup -> 'item')
        AND (pg_catalog.jsonb_typeof(v_lookup -> 'request_id') = 'null'
          OR (pg_catalog.jsonb_typeof(v_lookup -> 'request_id') = 'string'
            AND v_lookup ->> 'request_id' ~ '^req_[A-Za-z0-9_]{1,250}$'))) IS NOT TRUE THEN
      RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023',
        DETAIL = 'A lookup holds one balance transaction and its own request ID or null.';
    END IF;
    v_requested := private.settlement_next_read(v_state.id) ->>
      CASE v_stage WHEN 'balance' THEN 'return_id' ELSE 'debit_id' END;
    IF p_page ? 'unread' OR v_state.pass_cursor IS NOT NULL OR v_requested IS NULL
       OR v_lookup -> 'item' ->> 'id' IS DISTINCT FROM v_requested THEN
      RAISE EXCEPTION 'settlement_page_unasked' USING ERRCODE = '22023',
        DETAIL = 'The lookup must identify the requested transaction on the first page.';
    END IF;
    IF v_lookup -> 'item' -> 'source_livemode' = 'true'::JSONB THEN
      RAISE EXCEPTION 'live_mode_refused' USING ERRCODE = '22023',
        DETAIL = 'Live-mode evidence is never kept.';
    END IF;
  END IF;
  IF pg_catalog.jsonb_array_length(v_items) > 100 OR EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
     WHERE NOT CASE WHEN v_stage IN ('balance', 'payout_members')
                      THEN private.settlement_component_ok(i.item)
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
  ELSIF v_stage = 'payout_members' THEN
    IF (pg_catalog.jsonb_typeof(p_page -> 'has_more') = 'boolean'
        AND (p_page -> 'has_more' = 'false'::JSONB OR pg_catalog.jsonb_array_length(v_items) > 0)
        AND (NOT p_page ? 'unread'
          OR (p_page ->> 'unread' IN ('malformed', 'no_answer', 'read_failed')
            AND p_page -> 'has_more' = 'false'::JSONB
            AND pg_catalog.jsonb_array_length(v_items) = 0))) IS NOT TRUE THEN
      RAISE EXCEPTION 'settlement_page_malformed' USING ERRCODE = '22023',
        DETAIL = 'A page of a payout says whether more follow, or only why it could not be read.';
    END IF;
    IF p_page ->> 'payout' IS DISTINCT FROM v_state.pass_payouts[1] THEN
      RAISE EXCEPTION 'settlement_page_unasked' USING ERRCODE = '22023',
        DETAIL = 'A page of members answers for the payout this pass asked for.';
    END IF;
    IF p_page ->> 'starting_after' IS DISTINCT FROM v_state.pass_cursor THEN
      RAISE EXCEPTION 'settlement_cursor_changed' USING ERRCODE = '22023',
        DETAIL = 'A page continues a pass only from the cursor this database holds.';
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
      FROM pg_catalog.jsonb_array_elements(
        CASE WHEN v_lookup IS NULL THEN v_items ELSE v_items || (v_lookup -> 'item') END
      ) WITH ORDINALITY AS i(item, place)
     WHERE (i.item ->> 'amount')::BIGINT - (i.item ->> 'fee')::BIGINT <> (i.item ->> 'net')::BIGINT
     ORDER BY i.place LIMIT 1;
    IF FOUND THEN
      UPDATE private.settlement_accounts AS s
         SET last_failure_at = v_now, last_failure_class = 'arithmetic',
             last_failure_object_id = v_bad, ticket = NULL, lease_until = NULL
       WHERE s.id = v_state.id;
      RETURN pg_catalog.jsonb_build_object('outcome', 'arithmetic', 'object_id', v_bad);
    END IF;
    v_kept := private.keep_settlement_balance_page(v_state, p_page, v_now);
  ELSIF v_stage = 'payout_members' THEN
    v_more := private.keep_payout_members(
      p_tenant_id, v_state.id, v_state.pass_payouts[1], p_page, v_now);
    SELECT l.class INTO v_class FROM private.settlement_member_lists AS l
     WHERE l.settlement_account_id = v_state.id AND l.payout_id = v_state.pass_payouts[1]
       AND NOT v_more AND l.class <> 'changed';
    IF FOUND THEN
      v_state.last_failure_at := v_now;
      v_state.last_failure_class := v_class;
      v_state.last_failure_object_id := v_state.pass_payouts[1];
    END IF;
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
  IF v_class IS NULL AND v_stage = 'payout_members' THEN
    v_class := (
      SELECT l.class FROM private.settlement_member_lists AS l
       WHERE l.settlement_account_id = v_state.id
         AND l.started_at >= v_state.pass_started_at
         AND l.pages = 0
         AND l.class <> 'changed'
       ORDER BY l.payout_id COLLATE "C" LIMIT 1);
  END IF;

  v_state.pass_pages := v_state.pass_pages + 1;
  v_state.lease_until := v_now + INTERVAL '2 minutes';
  IF v_stage = 'payout_members' THEN
    v_state.pass_cursor := CASE WHEN v_more THEN v_items -> -1 ->> 'id' END;
    IF NOT v_more THEN
      v_state.pass_payouts := v_state.pass_payouts[2:];
    END IF;
  ELSIF v_stage <> 'payout_reads' AND p_page -> 'has_more' = 'true'::JSONB THEN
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
        v_state.pass_stage := 'payout_members';
        v_state.pass_payouts := private.settlement_payouts_to_list(
          v_state.id, v_state.unread_payouts);
      END IF;
    END IF;
  END IF;
  IF v_state.pass_stage = 'payout_members'
     AND COALESCE(pg_catalog.cardinality(v_state.pass_payouts), 0) = 0 THEN
    v_state.pass_payouts := NULL;
    v_state.pass_stage := NULL;
    v_state.pass_started_at := NULL;
    v_state.pass_until := NULL;
    v_state.balance_from := NULL;
    v_state.payouts_from := NULL;
    v_state.ticket := NULL;
    v_state.lease_until := NULL;
  ELSIF v_state.pass_stage = 'payout_members' AND v_state.pass_cursor IS NULL THEN
    -- Record the attempt when issuing the request. An account-wide rate
    -- limit can end the pass before even the first page reaches Core.
    INSERT INTO private.settlement_member_lists AS l
      (tenant_id, settlement_account_id, payout_id, started_at)
    VALUES (p_tenant_id, v_state.id, v_state.pass_payouts[1], v_now)
    ON CONFLICT (settlement_account_id, payout_id) DO UPDATE
       SET started_at = EXCLUDED.started_at;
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

CREATE OR REPLACE FUNCTION tenant_guard.read_payout(
  p_tenant_id UUID, p_legal_entity_id UUID, p_payout_id TEXT, p_after TEXT,
  p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_payout RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');
  IF (p_limit BETWEEN 1 AND 200 AND p_payout_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'payouts_request_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT e.legal_entity_id, e.problem INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;
  -- Resolve membership and attribution in one statement, including the check
  -- of a continuation against the same rows used for its page and totals.
  SELECT e.entry,
         CASE WHEN e.state IN ('exact', 'unknown_kind', 'differs')
                   AND (p_after IS NULL OR p_after ~ '^1/txn_[0-9a-f]{64}$') THEN
           private.settlement_payout_composition(v_ctx.tenant_id, e.settlement_account_id,
             e.payout_id, e.snapshot_revision, p_after, p_limit) END AS composition
    INTO v_payout
    FROM private.settlement_payout_entries(
      v_ctx.tenant_id, v_entity, p_payout_id, NULL, NULL, 1) AS e;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF p_after IS NOT NULL AND v_payout.composition IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'list_changed');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'payout', v_payout.entry,
    'composition', v_payout.composition,
    'bank_account_count', (
      SELECT pg_catalog.count(*) FROM private.tenant_bank_accounts AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = v_entity
         AND a.currency = v_payout.entry ->> 'currency'),
    'bank_lines', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'observation_id', b.observation_id,
               'bank_account', a.label,
               'bank_date', b.bank_date,
               'description', b.description,
               'amount_minor', b.amount_minor,
               'difference_minor', b.difference_minor) ORDER BY b.place), '[]'::JSONB)
        FROM private.settlement_payout_bank_lines(v_ctx.tenant_id, v_entity,
               v_payout.entry ->> 'currency', (v_payout.entry ->> 'amount_minor')::BIGINT,
               (v_payout.entry ->> 'arrival_date')::DATE, v_payout.entry ->> 'status')
               WITH ORDINALITY AS b(observation_id, bank_account_id, bank_date,
                 description, amount_minor, difference_minor, place)
        JOIN private.tenant_bank_accounts AS a
          ON a.tenant_id = v_ctx.tenant_id AND a.id = b.bank_account_id));
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
