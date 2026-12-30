-- AL-1082. A transfer with no breakdown is not evidence of its contents.
-- Freeze the facts of each balance page under the worker's existing account
-- lock. Only a complete run of pages can prove an interval. Each interval
-- ends just after the second of a transfer, within one balance and currency.
-- All transfers in that second share the interval. No movement is assigned to
-- a payout. No bank match, opening or closing balance, or sweep is inferred.
-- An overlap replaces only the part it actually reads. As the lower bound
-- advances, keep the pins that just left the overlap once, by balance.
-- A gap starts a new chain. A partial or duplicate reading cannot extend one.
--
-- The two new tables start empty. A pass already in progress at upgrade
-- cannot supply the missing pages. A fresh, complete read can.
-- Recovery. One transaction. A second run after commit stops at CREATE TABLE
-- (42P07) and changes nothing. Retry after failure. Down refuses to erase evidence.
-- Check begins
-- SELECT pg_catalog.to_regclass('private.settlement_balance_windows') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366753.
-- Grants: docs/security/function-execute-grants/al-1082-balance-windows.md.
-- Down: rollback_20270357366753_al1082_balance_windows.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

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
  chain_started_at TIMESTAMPTZ,
  interval_starts JSONB CHECK (pg_catalog.jsonb_typeof(interval_starts) = 'object'),
  earlier_pins JSONB CHECK (pg_catalog.jsonb_typeof(earlier_pins) = 'object'),
  PRIMARY KEY (settlement_account_id, read_started_at, page, tenant_id),
  FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.settlement_balance_pages IS
  'Accepted balance pages, independent of any payout list. Each pin names a movement and immutable revision. Its digest is that revision’s evidence_sha256 unless the page observed a different digest.';
COMMENT ON COLUMN private.settlement_balance_pages.chain_started_at IS
  'Only on verified final pages. Identifies consecutive readings with no uncovered time between them.';
COMMENT ON COLUMN private.settlement_balance_pages.interval_starts IS
  'At read_from, the second after the preceding transfer or the first movement, per currency and balance type.';
COMMENT ON COLUMN private.settlement_balance_pages.earlier_pins IS
  'Pins leaving the overlap since the previous verified reading, after the last transfer in each balance. Older slices stay on their original pages.';

CREATE INDEX settlement_balance_pages_completed_idx
  ON private.settlement_balance_pages (settlement_account_id, read_started_at DESC)
  WHERE NOT has_more;

CREATE INDEX settlement_balance_pages_earlier_idx
  ON private.settlement_balance_pages (settlement_account_id, chain_started_at, read_from)
  WHERE earlier_pins IS NOT NULL;

CREATE TABLE private.settlement_balance_windows (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  read_started_at TIMESTAMPTZ NOT NULL,
  pages INTEGER NOT NULL CHECK (pages > 0),
  mode TEXT NOT NULL DEFAULT 'balance_window' CHECK (mode = 'balance_window'),
  currency TEXT NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
  balance_type TEXT NOT NULL,
  from_at TIMESTAMPTZ NOT NULL,
  until_at TIMESTAMPTZ NOT NULL CHECK (from_at < until_at),
  movement_count INTEGER NOT NULL CHECK (movement_count > 0),
  amount NUMERIC(30, 0) NOT NULL,
  fee NUMERIC(30, 0) NOT NULL,
  net NUMERIC(30, 0) NOT NULL CHECK (amount - fee = net),
  catalog_version INTEGER NOT NULL,
  unclassified INTEGER NOT NULL CHECK (unclassified BETWEEN 0 AND movement_count),
  classifications JSONB NOT NULL CHECK (pg_catalog.jsonb_typeof(classifications) = 'array'),
  transfers JSONB NOT NULL CHECK (pg_catalog.jsonb_typeof(transfers) = 'object' AND transfers <> '{}'::JSONB),
  evidence_sha256 TEXT NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (settlement_account_id, read_started_at, currency, balance_type, until_at),
  FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (settlement_account_id, read_started_at, pages, tenant_id)
    REFERENCES private.settlement_balance_pages (settlement_account_id, read_started_at, page, tenant_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE private.settlement_balance_windows IS
  'One half-open interval of consecutive verified readings. Pages counts the final reading. Transfers identifies only the debits at the ending boundary. No row proves the membership of a payout.';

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

ALTER TABLE private.settlement_balance_windows OWNER TO postgres;
ALTER TABLE private.settlement_balance_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_balance_windows FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_balance_windows
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.settlement_balance_windows TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.settlement_balance_windows
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER settlement_balance_windows_no_mutate
  BEFORE UPDATE OR DELETE ON private.settlement_balance_windows
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_balance_windows ENABLE ALWAYS TRIGGER settlement_balance_windows_no_mutate;
CREATE TRIGGER settlement_balance_windows_no_truncate
  BEFORE TRUNCATE ON private.settlement_balance_windows
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_balance_windows ENABLE ALWAYS TRIGGER settlement_balance_windows_no_truncate;

GRANT EXECUTE ON FUNCTION private.settlement_catalog_version() TO tenant_guard;

CREATE FUNCTION private.keep_settlement_balance_page(
  p_account private.settlement_accounts, p_page JSONB, p_seen TIMESTAMPTZ)
RETURNS VOID
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_page INTEGER := p_account.pass_pages + 1;
  v_more BOOLEAN := (p_page ->> 'has_more')::BOOLEAN;
  v_pins JSONB;
  v_complete BOOLEAN;
  v_prior RECORD;
  v_chain TIMESTAMPTZ;
  v_starts JSONB;
  v_earlier JSONB;
BEGIN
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

  IF NOT v_more THEN
    WITH pages AS MATERIALIZED (
      SELECT p.pins FROM private.settlement_balance_pages AS p
       WHERE p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
         AND p.read_started_at = p_account.pass_started_at AND p.page < v_page AND p.has_more
         AND p.read_from IS NOT DISTINCT FROM p_account.balance_from AND p.read_until = p_account.pass_until
      UNION ALL SELECT v_pins
    )
    SELECT (SELECT pg_catalog.count(*) FROM pages) = v_page
       AND pg_catalog.count(*) = pg_catalog.count(DISTINCT i.id)
      INTO v_complete
      FROM pages AS p CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(p.pins) AS i(id TEXT);
  END IF;

  IF v_complete THEN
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
     has_more, observed_at, pins, chain_started_at, interval_starts, earlier_pins)
  VALUES (p_account.tenant_id, p_account.id, p_account.pass_started_at, v_page,
          p_account.balance_from, p_account.pass_until, v_more, p_seen, v_pins,
          v_chain, v_starts, v_earlier);
  IF v_chain IS NULL THEN
    RETURN;
  END IF;

  -- Only balances with a transfer in this reading need older pins. Their
  -- first interval can reach back to its start, never past a transfer or gap.
  WITH latest AS MATERIALIZED (
    SELECT i.id, i.revision, i.sha256 FROM private.settlement_balance_pages AS p
    CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(p.pins) AS i(id TEXT, revision INTEGER, sha256 TEXT)
     WHERE p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
       AND p.read_started_at = p_account.pass_started_at
  ), needed AS (
    SELECT DISTINCT pg_catalog.jsonb_build_array(c.currency, c.balance_type)::TEXT AS lane
      FROM latest AS i JOIN private.settlement_components AS c
        ON c.tenant_id = p_account.tenant_id AND c.settlement_account_id = p_account.id
       AND c.component_id = i.id AND c.revision = i.revision AND c.from_balance
     WHERE v_starts <> '{}'::JSONB AND private.settlement_component_class(c.type, c.reporting_category) = 'payout'
  ), pins AS MATERIALIZED (
    SELECT * FROM latest
    UNION ALL
    SELECT i.id, i.revision, i.sha256 FROM needed AS n
      JOIN private.settlement_balance_pages AS p
        ON p.tenant_id = p_account.tenant_id AND p.settlement_account_id = p_account.id
       AND p.chain_started_at = v_chain AND p.earlier_pins IS NOT NULL
       AND p.read_from > (v_starts ->> n.lane)::TIMESTAMPTZ
       AND p.read_from <= p_account.balance_from
      CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(p.earlier_pins -> n.lane)
        AS i(id TEXT, revision INTEGER, sha256 TEXT)
  ), movements AS MATERIALIZED (
    SELECT c.component_id, c.revision, c.amount, c.fee, c.net, c.currency, c.balance_type,
           c.provider_created_at AS at, COALESCE(i.sha256, c.evidence_sha256) AS sha256,
           c.type, c.reporting_category,
           private.settlement_component_class(c.type, c.reporting_category) AS class
      FROM pins AS i JOIN private.settlement_components AS c
        ON c.tenant_id = p_account.tenant_id AND c.settlement_account_id = p_account.id AND c.component_id = i.id
       AND c.revision = i.revision AND c.from_balance
     WHERE (SELECT pg_catalog.count(*) = pg_catalog.count(DISTINCT id) FROM pins)
  -- Rank whole seconds in both directions. A moving tail frame or a join
  -- back to every second makes a long first pass rescan the same movements.
  ), seconds AS (
    SELECT m.*, pg_catalog.bool_or(m.class = 'payout')
      OVER (PARTITION BY m.currency, m.balance_type, m.at) AS transfer
      FROM movements AS m
  ), bounds AS (
    SELECT s.*,
           COALESCE(pg_catalog.max(s.at) FILTER (WHERE s.transfer)
             OVER (lane GROUPS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) + INTERVAL '1 second',
             (v_starts ->> pg_catalog.jsonb_build_array(s.currency, s.balance_type)::TEXT)::TIMESTAMPTZ,
             pg_catalog.min(s.at) OVER lane) AS since,
           pg_catalog.min(s.at) FILTER (WHERE s.transfer)
             OVER (PARTITION BY s.currency, s.balance_type ORDER BY s.at DESC)
             + INTERVAL '1 second' AS until_at
      FROM seconds AS s
    WINDOW lane AS (PARTITION BY s.currency, s.balance_type ORDER BY s.at)
  ), observed AS MATERIALIZED (
    SELECT b.* FROM bounds AS b WHERE b.until_at <= p_account.pass_until
  ), grouped AS (
    SELECT o.currency, o.balance_type, o.until_at, o.class, pg_catalog.count(*) AS n,
           pg_catalog.min(pg_catalog.jsonb_build_object('type', o.type,
             'reporting_category', o.reporting_category)::TEXT COLLATE "C")
             FILTER (WHERE o.class IS NULL) AS example,
           pg_catalog.sum(o.amount) AS amount, pg_catalog.sum(o.fee) AS fee, pg_catalog.sum(o.net) AS net
      FROM observed AS o GROUP BY o.currency, o.balance_type, o.until_at, o.class
  ), breakdown AS (
    SELECT g.currency, g.balance_type, g.until_at,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'class', g.class, 'count', g.n, 'amount_minor', g.amount,
             'fee_minor', g.fee, 'net_minor', g.net)
             || CASE WHEN g.class IS NULL THEN pg_catalog.jsonb_build_object('example', g.example::JSONB)
                     ELSE '{}'::JSONB END ORDER BY g.class COLLATE "C") AS classes
      FROM grouped AS g GROUP BY g.currency, g.balance_type, g.until_at
  ), windows AS (
    SELECT o.currency, o.balance_type, o.since, o.until_at,
           pg_catalog.count(*) AS n, pg_catalog.count(*) FILTER (WHERE o.class IS NULL) AS unknown,
           pg_catalog.sum(o.amount) AS amount, pg_catalog.sum(o.fee) AS fee, pg_catalog.sum(o.net) AS net,
           pg_catalog.jsonb_object_agg(o.component_id, o.revision) FILTER (WHERE o.class = 'payout') AS transfers,
           pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
             p_account.id, o.currency, o.balance_type, EXTRACT(EPOCH FROM o.since), EXTRACT(EPOCH FROM o.until_at),
             private.settlement_catalog_version(),
             pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(o.component_id, o.revision, o.sha256)
               ORDER BY o.component_id COLLATE "C"))::TEXT, 'UTF8')), 'hex') AS evidence
      FROM observed AS o
     GROUP BY o.currency, o.balance_type, o.since, o.until_at
  )
  INSERT INTO private.settlement_balance_windows
    (tenant_id, settlement_account_id, read_started_at, pages, currency, balance_type,
     from_at, until_at, movement_count, amount, fee, net, catalog_version,
     unclassified, classifications, transfers, evidence_sha256)
    SELECT p_account.tenant_id, p_account.id, p_account.pass_started_at, v_page, w.currency,
           w.balance_type, w.since, w.until_at, w.n, w.amount, w.fee, w.net,
           private.settlement_catalog_version(), w.unknown, b.classes, w.transfers, w.evidence
      FROM windows AS w JOIN breakdown AS b USING (currency, balance_type, until_at);
END;
$$;

REVOKE ALL ON FUNCTION private.keep_settlement_balance_page(private.settlement_accounts, JSONB, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.keep_settlement_balance_page(private.settlement_accounts, JSONB, TIMESTAMPTZ)
  TO tenant_guard;

CREATE FUNCTION private.settlement_balance_window(p_account_id UUID, p_payout_id TEXT)
RETURNS JSONB
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH payout AS (
    SELECT p.balance_transaction_id, p.currency FROM private.processor_payouts AS p
     WHERE p.tenant_id = tenant_guard.current_tenant_id() AND p.settlement_account_id = p_account_id
       AND p.payout_id = p_payout_id
     ORDER BY p.revision DESC LIMIT 1
  ), debit AS (
    SELECT b.* FROM payout AS p
    CROSS JOIN LATERAL (
      SELECT c.* FROM private.settlement_components AS c
       WHERE c.settlement_account_id = p_account_id AND c.component_id = p.balance_transaction_id
         AND c.from_balance
       ORDER BY c.revision DESC LIMIT 1
    ) AS b
    WHERE b.currency = p.currency AND b.source_id = p_payout_id
      AND (b.source_kind IS NULL OR b.source_kind = 'payout')
      AND private.settlement_component_class(b.type, b.reporting_category) = 'payout'
  )
  SELECT pg_catalog.jsonb_build_object(
           'mode', w.mode, 'currency', w.currency, 'balance_type', w.balance_type,
           'from_at', w.from_at, 'until_at', w.until_at, 'read_at', last_page.observed_at,
           'pages', w.pages, 'movement_count', w.movement_count,
           'amount_minor', w.amount, 'fee_minor', w.fee, 'net_minor', w.net,
           'unclassified', w.unclassified, 'classifications', w.classifications)
    FROM debit AS b
    CROSS JOIN LATERAL (
      SELECT p.read_started_at, p.observed_at FROM private.settlement_balance_pages AS p
       WHERE p.settlement_account_id = p_account_id AND NOT p.has_more
         AND (p.read_from IS NULL OR p.read_from <= b.provider_created_at)
         AND p.read_until > b.provider_created_at
       ORDER BY p.read_started_at DESC LIMIT 1
    ) AS last_page
    JOIN private.settlement_balance_windows AS w
      ON w.settlement_account_id = p_account_id
     AND w.read_started_at = last_page.read_started_at AND w.currency = b.currency
     AND w.balance_type = b.balance_type AND w.until_at = b.provider_created_at + INTERVAL '1 second'
     AND w.transfers ->> b.component_id = b.revision::TEXT
   WHERE GREATEST(pg_catalog.abs(w.amount), pg_catalog.abs(w.fee), pg_catalog.abs(w.net)) <= 9007199254740991
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_to_recordset(w.classifications)
         AS k(amount_minor NUMERIC, fee_minor NUMERIC, net_minor NUMERIC)
        WHERE GREATEST(pg_catalog.abs(k.amount_minor), pg_catalog.abs(k.fee_minor),
                       pg_catalog.abs(k.net_minor)) > 9007199254740991
     )
$$;

REVOKE ALL ON FUNCTION private.settlement_balance_window(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_balance_window(UUID, TEXT) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $change$
DECLARE
  part RECORD;
  definition TEXT;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('tenant_guard.record_settlement_page(uuid,uuid,uuid,jsonb)',
$before$    v_kept := private.keep_settlement_components(
      p_tenant_id, v_state.id, v_items, p_page ->> 'request_id');$before$,
$after$    v_kept := private.keep_settlement_components(
      p_tenant_id, v_state.id, v_items, p_page ->> 'request_id');
    PERFORM private.keep_settlement_balance_page(v_state, p_page, v_now);$after$),
    ('tenant_guard.read_payout(uuid,uuid,text,text,integer)',
$before$             e.settlement_account_id, e.payout_id, e.snapshot_revision) END AS cost_evidence$before$,
$after$             e.settlement_account_id, e.payout_id, e.snapshot_revision) END AS cost_evidence,
         CASE WHEN e.state IN ('not_attributable', 'waiting', 'not_read') THEN
           private.settlement_balance_window(e.settlement_account_id, e.payout_id) END AS balance_window$after$),
    ('tenant_guard.read_payout(uuid,uuid,text,text,integer)',
$before$    'cost_evidence', v_payout.cost_evidence,$before$,
$after$    'cost_evidence', v_payout.cost_evidence,
    'balance_window', v_payout.balance_window,$after$)
  ) AS edits(routine, earlier, later) LOOP
    definition := pg_catalog.pg_get_functiondef(part.routine::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(definition, part.earlier), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', part.routine;
    END IF;
    EXECUTE pg_catalog.replace(definition, part.earlier, part.later);
  END LOOP;
END;
$change$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
