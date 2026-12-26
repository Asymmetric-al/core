-- AL-1081 (Phase 20, P20-41, D9): what each payout is made of. AL-1080 keeps what the
-- payment provider says about payouts and balance movements. This file adds which
-- movements the provider lists for one payout, whether they add up, and by gift and
-- Fund what they are. It has no accounting effect and changes nothing of Giving.
--
-- 1. Which payouts. Only an automatic, standard payout whose reconciliation_status is
--    completed has a list of its own. Every other kind is never given one here, and
--    the read functions say so (private.settlement_payout_listed, AL-1082).
-- 2. private.settlement_snapshots and private.settlement_snapshot_members: what the
--    provider listed for a payout, frozen, one snapshot per revision, never changed.
--    The highest revision counts. The same evidence, in any order, writes nothing;
--    evidence that differs writes the next revision and leaves the earlier one.
--    A snapshot is kept also when it doesn't add up. problems names why, and an empty
--    problems is the only thing that says the sum is proved.
-- 3. private.settlement_member_lists: how far Core has read the list of a payout, and
--    why the last one ended without an answer. The only new table whose rows change.
-- 4. The worker's pass gets a fourth stage, payout_members, after payout_reads. The
--    checkpoints of the pass (payouts_complete_until, hints_read_until and
--    last_complete_pass_at) move before it, so a list that fails holds nothing back:
--    it ends only itself and is asked again after one hour, two, four and so on up to
--    one day. A pass reads at most 50 lists, the newest payout first.
-- 5. public.read_payouts and public.read_payout: what finance staff see.
--
-- What a payout adds up to. The provider says the net of the listed movements is the
-- amount of the payout, and the payout's own movement, read with the balance, takes
-- the same amount out. That movement can be in the list; it is no member. A fee inside
-- a movement is counted once, in that movement.
--
-- What belongs to a Fund. The link to Giving is worked out when it is read and never
-- stored: a charge by account, mode and PaymentIntent, a refund and a dispute by their
-- own IDs and the PaymentIntent of their gift. Giving says which Fund: the lines of the posted gift with what staff
-- corrected on them, and the entries it booked on those lines for a refund or a lost
-- dispute. A movement that Giving doesn't answer to the cent stays whole and
-- unattributed, with the reason. Nothing is split here, and no amount or date is used
-- to find a gift. Fees belong to the organization (D19), so no Fund gets a share of one.
--
-- Nothing is credited twice. A bank debit that fails and is tried again gives one
-- PaymentIntent two charges and a payment_failure_refund. The failed charge and what
-- took it back stay unattributed. When more than one charge of a payment still stands,
-- or the provider names one refund or dispute twice, none of them is attributed. This
-- looks at every movement of the account, also those of other payouts. A movement that
-- two payouts list proves neither of them.
--
-- Beside the payout stand the bank lines of AL-1086 near its day with their difference.
-- They are shown to compare. Nothing here says that one of them is this payout (D10).
--
-- Locks. This file takes ACCESS EXCLUSIVE on private.settlement_accounts, one row per
-- provider account, to replace two of its checks, and SHARE ROW EXCLUSIVE on
-- public.tenants, private.processor_payouts and private.settlement_components while
-- the empty tables are created. lock_timeout stops it rather than queue behind traffic.
-- The worker is off unless SETTLEMENT_EVIDENCE_ENABLED is true. An older release that
-- meets the new stage reports database_failed and changes nothing.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- the first CREATE TABLE with SQLSTATE 42P07 (duplicate_table) and changes nothing.
-- Whether the file has committed:
-- SELECT to_regclass('private.settlement_snapshots') IS NOT NULL;
-- Down: rollback_20270357366523_al1081_payout_composition.sql, which refuses while
-- any snapshot is kept.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.settlement_snapshots (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  payout_id TEXT NOT NULL,
  revision INTEGER NOT NULL
    CONSTRAINT settlement_snapshots_revision_check CHECK (revision >= 1),
  payout_revision INTEGER NOT NULL,
  debit_component_id TEXT,
  debit_revision INTEGER,
  member_count INTEGER NOT NULL
    CONSTRAINT settlement_snapshots_count_check CHECK (member_count >= 0),
  amount BIGINT NOT NULL,
  fee BIGINT NOT NULL,
  net BIGINT NOT NULL,
  problems TEXT[] NOT NULL
    CONSTRAINT settlement_snapshots_problems_check CHECK (
      problems <@ ARRAY['balance_type', 'currency', 'debit_differs', 'debit_missing',
        'in_another_payout', 'sum_differs']
      AND pg_catalog.array_position(problems, NULL) IS NULL
    ),
  pages INTEGER NOT NULL
    CONSTRAINT settlement_snapshots_pages_check CHECK (pages >= 1),
  evidence_sha256 TEXT NOT NULL
    CONSTRAINT settlement_snapshots_sha256_check CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  list_started_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (settlement_account_id, payout_id, revision, tenant_id),
  CONSTRAINT settlement_snapshots_net_check CHECK (amount - fee = net),
  CONSTRAINT settlement_snapshots_debit_check
    CHECK ((debit_component_id IS NULL) = (debit_revision IS NULL)
      AND (debit_component_id IS NULL) = ('debit_missing' = ANY (problems))),
  CONSTRAINT settlement_snapshots_account_fk
    FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT settlement_snapshots_payout_fk
    FOREIGN KEY (settlement_account_id, payout_id, payout_revision, tenant_id)
    REFERENCES private.processor_payouts (settlement_account_id, payout_id, revision, tenant_id)
    ON DELETE RESTRICT,
  CONSTRAINT settlement_snapshots_debit_fk
    FOREIGN KEY (settlement_account_id, debit_component_id, debit_revision, tenant_id)
    REFERENCES private.settlement_components
      (settlement_account_id, component_id, revision, tenant_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE private.settlement_snapshots IS
  'What the payment provider listed for one payout, one row per revision. Rows never change; the highest revision counts. Always payout-attributed evidence: a payout the provider lists nothing for has no row (AL-1081).';
COMMENT ON COLUMN private.settlement_snapshots.net IS
  'The sum of the members in the payout''s currency. amount and fee likewise. A member in another currency is in no sum and makes the problem currency.';
COMMENT ON COLUMN private.settlement_snapshots.problems IS
  'Why the payout is not proved. Empty: every member has the payout''s currency and one balance type, their net is the payout''s amount, the payout''s own movement takes out the same amount, and no other payout listed one of them. An unknown kind of movement is not here, because the catalog can learn it later.';

CREATE TABLE private.settlement_snapshot_members (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  payout_id TEXT NOT NULL,
  snapshot_revision INTEGER NOT NULL,
  component_id TEXT NOT NULL,
  component_revision INTEGER NOT NULL,
  PRIMARY KEY (settlement_account_id, payout_id, snapshot_revision, component_id, tenant_id),
  CONSTRAINT settlement_snapshot_members_account_fk
    FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT settlement_snapshot_members_snapshot_fk
    FOREIGN KEY (settlement_account_id, payout_id, snapshot_revision, tenant_id)
    REFERENCES private.settlement_snapshots
      (settlement_account_id, payout_id, revision, tenant_id)
    ON DELETE RESTRICT,
  CONSTRAINT settlement_snapshot_members_component_fk
    FOREIGN KEY (settlement_account_id, component_id, component_revision, tenant_id)
    REFERENCES private.settlement_components
      (settlement_account_id, component_id, revision, tenant_id)
    ON DELETE RESTRICT
);

CREATE INDEX settlement_snapshots_shared_idx
  ON private.settlement_snapshots (settlement_account_id)
  WHERE 'in_another_payout' = ANY (problems);
CREATE INDEX settlement_snapshot_members_component_idx
  ON private.settlement_snapshot_members (settlement_account_id, component_id);

COMMENT ON TABLE private.settlement_snapshot_members IS
  'The balance movements the payment provider listed for a payout, each with the revision that was newest then. Rows never change (AL-1081).';

CREATE TABLE private.settlement_member_lists (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  settlement_account_id UUID NOT NULL,
  payout_id TEXT NOT NULL
    CONSTRAINT settlement_member_lists_id_check CHECK (payout_id ~ '^po_[A-Za-z0-9_]+$'),
  started_at TIMESTAMPTZ NOT NULL,
  component_ids TEXT[] NOT NULL DEFAULT '{}',
  pages INTEGER NOT NULL DEFAULT 0
    CONSTRAINT settlement_member_lists_pages_check CHECK (pages >= 0),
  tries INTEGER NOT NULL DEFAULT 0
    CONSTRAINT settlement_member_lists_tries_check CHECK (tries >= 0),
  class TEXT
    CONSTRAINT settlement_member_lists_class_check
      CHECK (class IN ('arithmetic', 'changed', 'malformed', 'no_answer', 'read_failed')),
  since TIMESTAMPTZ,
  ask_after TIMESTAMPTZ,
  PRIMARY KEY (settlement_account_id, payout_id),
  CONSTRAINT settlement_member_lists_since_check CHECK ((class IS NULL) = (since IS NULL)),
  CONSTRAINT settlement_member_lists_account_fk
    FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.settlement_member_lists IS
  'How far Core has read the provider''s list of one payout: the movements named by the pages so far, and why the last list ended without an answer (AL-1081).';
COMMENT ON COLUMN private.settlement_member_lists.class IS
  'Why the last list ended without an answer, since when. changed: it named a movement twice, so it changed while it was read. NULL: the last list was read to its end.';
COMMENT ON COLUMN private.settlement_member_lists.tries IS
  'How many lists in a row did not prove the payout. ask_after says when the next one is asked.';

ALTER TABLE private.settlement_snapshots OWNER TO postgres;
ALTER TABLE private.settlement_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_snapshots FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_snapshots
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.settlement_snapshots TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.settlement_snapshots
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER settlement_snapshots_no_mutate
  BEFORE UPDATE OR DELETE ON private.settlement_snapshots
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_snapshots ENABLE ALWAYS TRIGGER settlement_snapshots_no_mutate;
CREATE TRIGGER settlement_snapshots_no_truncate
  BEFORE TRUNCATE ON private.settlement_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_snapshots ENABLE ALWAYS TRIGGER settlement_snapshots_no_truncate;

ALTER TABLE private.settlement_snapshot_members OWNER TO postgres;
ALTER TABLE private.settlement_snapshot_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_snapshot_members FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_snapshot_members
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.settlement_snapshot_members TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.settlement_snapshot_members
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER settlement_snapshot_members_no_mutate
  BEFORE UPDATE OR DELETE ON private.settlement_snapshot_members
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_snapshot_members ENABLE ALWAYS TRIGGER settlement_snapshot_members_no_mutate;
CREATE TRIGGER settlement_snapshot_members_no_truncate
  BEFORE TRUNCATE ON private.settlement_snapshot_members
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.settlement_snapshot_members ENABLE ALWAYS TRIGGER settlement_snapshot_members_no_truncate;

ALTER TABLE private.settlement_member_lists OWNER TO postgres;
ALTER TABLE private.settlement_member_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.settlement_member_lists FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.settlement_member_lists
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE private.settlement_member_lists TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.settlement_member_lists
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.settlement_accounts
  DROP CONSTRAINT settlement_accounts_stage_check,
  DROP CONSTRAINT settlement_accounts_pass_check,
  ADD CONSTRAINT settlement_accounts_stage_check
    CHECK (pass_stage IN ('balance', 'payouts', 'payout_reads', 'payout_members')),
  ADD CONSTRAINT settlement_accounts_pass_check CHECK (
    CASE WHEN pass_stage IS NULL THEN
      pg_catalog.num_nonnulls(pass_started_at, pass_until, balance_from, payouts_from,
        pass_cursor, pass_cursor_created, pass_payouts) = 0
    ELSE
      pg_catalog.num_nulls(pass_started_at, pass_until) = 0
      AND (pass_stage IN ('payout_reads', 'payout_members')) = (pass_payouts IS NOT NULL)
    END
  );

CREATE FUNCTION private.settlement_payout_listed(
  p_automatic BOOLEAN, p_method TEXT, p_reconciliation_status TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT p_automatic AND p_method = 'standard' AND p_reconciliation_status = 'completed'
$$;

COMMENT ON FUNCTION private.settlement_payout_listed(BOOLEAN, TEXT, TEXT) IS
  'Whether the payment provider lists the movements of a payout: only an automatic, standard one whose list it has completed. Nothing else may be explained by a list (D9, AL-1081, AL-1082).';

-- Whether a fact the newest snapshot of a payout stands on has a newer revision: the
-- payout's amount, currency or own movement, or a member. NULL without a snapshot.
-- Here and below, OFFSET 0 keeps the look-up of each member by its whole key. Without
-- it, a database that has no statistics yet, as after the first long history, compares
-- every member with every movement of the account.
CREATE FUNCTION private.settlement_snapshot_stale(p_account_id UUID, p_payout_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT (now.amount, now.currency, now.balance_transaction_id)
           IS DISTINCT FROM (used.amount, used.currency, used.balance_transaction_id)
      OR EXISTS (
        SELECT 1 FROM private.settlement_components AS c
         WHERE c.settlement_account_id = p_account_id
           AND c.component_id = now.balance_transaction_id
           AND c.revision > COALESCE(n.debit_revision, 0))
      OR EXISTS (
        SELECT 1
          FROM private.settlement_snapshot_members AS m
          CROSS JOIN LATERAL (
            SELECT 1 FROM private.settlement_components AS c
             WHERE c.settlement_account_id = m.settlement_account_id
               AND c.component_id = m.component_id
               AND c.revision > m.component_revision
            OFFSET 0
          ) AS later
         WHERE m.settlement_account_id = p_account_id
           AND m.payout_id = p_payout_id
           AND m.snapshot_revision = n.revision)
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

-- Why a payout isn't proved: what its newest snapshot says, and in_another_payout also
-- when the other payout was read later and only that snapshot says it.
CREATE FUNCTION private.settlement_payout_problems(
  p_account_id UUID, p_payout_id TEXT, p_revision INTEGER, p_problems TEXT[])
RETURNS TEXT[]
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN 'in_another_payout' = ANY (p_problems) OR NOT EXISTS (
    SELECT 1
      FROM private.settlement_snapshots AS s
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = s.settlement_account_id
       AND m.payout_id = s.payout_id AND m.snapshot_revision = s.revision
      JOIN private.settlement_snapshot_members AS mine
        ON mine.settlement_account_id = m.settlement_account_id
       AND mine.component_id = m.component_id
       AND mine.payout_id = p_payout_id AND mine.snapshot_revision = p_revision
     WHERE s.settlement_account_id = p_account_id
       AND 'in_another_payout' = ANY (s.problems)
       AND s.payout_id <> p_payout_id
       AND NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshots AS later
          WHERE later.settlement_account_id = s.settlement_account_id
            AND later.payout_id = s.payout_id AND later.revision > s.revision)
  ) THEN p_problems ELSE p_problems || 'in_another_payout'::TEXT END
$$;

-- The lists to read in this pass: a payout without a snapshot, one that isn't proved,
-- and one whose snapshot stands on an earlier revision. The last is looked for among
-- the payouts this pass listed and those whose own facts changed, because no older
-- movement is read again. A payout the provider could not answer for, or no longer
-- knows, waits until it is read.
CREATE FUNCTION private.settlement_payouts_to_list(p_account_id UUID, p_unread JSONB)
RETURNS TEXT[]
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.array_agg(d.payout_id
           ORDER BY d.provider_created_at DESC, d.payout_id COLLATE "C")
    FROM (
      SELECT p.payout_id, p.provider_created_at
        FROM private.settlement_accounts AS s
        JOIN private.processor_payouts AS p ON p.settlement_account_id = s.id
        LEFT JOIN private.settlement_member_lists AS l
          ON l.settlement_account_id = s.id AND l.payout_id = p.payout_id
        LEFT JOIN LATERAL (
          SELECT k.payout_revision,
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
               WHEN p.provider_created_at < s.payouts_from AND p.revision = n.payout_revision
                 THEN FALSE
               ELSE private.settlement_snapshot_stale(s.id, p.payout_id)
             END
       ORDER BY p.provider_created_at DESC, p.payout_id COLLATE "C"
       LIMIT 50
    ) AS d
$$;

-- What the worker reads next, or NULL when the pass is complete. Of the lists that
-- wait, it names the first.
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

-- Freezes a list that was read to its end and answers whether it proves the payout.
-- The payout's own movement is left out of the members. The digest names the payout's
-- facts, its own movement and each member with its revision, sorted by ID. The same
-- evidence writes the next revision only when another payout began or stopped listing
-- one of its members.
CREATE FUNCTION private.keep_settlement_snapshot(
  p_tenant_id UUID, p_account_id UUID, p_payout_id TEXT, p_component_ids TEXT[],
  p_pages INTEGER, p_started_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_payout private.processor_payouts%ROWTYPE;
  v_debit private.settlement_components%ROWTYPE;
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
   ORDER BY c.revision DESC LIMIT 1;

  SELECT pg_catalog.count(*)::INTEGER AS members,
         COALESCE(pg_catalog.sum(c.amount) FILTER (WHERE c.currency = v_payout.currency), 0)::BIGINT AS amount,
         COALESCE(pg_catalog.sum(c.fee) FILTER (WHERE c.currency = v_payout.currency), 0)::BIGINT AS fee,
         COALESCE(pg_catalog.sum(c.net) FILTER (WHERE c.currency = v_payout.currency), 0)::BIGINT AS net,
         pg_catalog.bool_or(c.currency <> v_payout.currency) AS other_currency,
         pg_catalog.bool_or(c.balance_type <> COALESCE(v_debit.balance_type, first.balance_type)) AS other_balance,
         pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(c.component_id, c.revision)
           ORDER BY c.component_id COLLATE "C") AS facts
    INTO v_listed
    FROM pg_catalog.unnest(p_component_ids) WITH ORDINALITY AS i(id, place)
    CROSS JOIN LATERAL (
      SELECT k.* FROM private.settlement_components AS k
       WHERE k.settlement_account_id = p_account_id AND k.component_id = i.id
       ORDER BY k.revision DESC LIMIT 1
    ) AS c
    LEFT JOIN LATERAL (
      SELECT k.balance_type FROM private.settlement_components AS k
       WHERE k.settlement_account_id = p_account_id AND k.component_id = p_component_ids[1]
       ORDER BY k.revision DESC LIMIT 1
    ) AS first ON TRUE
   WHERE i.id IS DISTINCT FROM v_payout.balance_transaction_id;
  v_shared := EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(p_component_ids) AS i(id)
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = p_account_id AND m.component_id = i.id
     WHERE i.id IS DISTINCT FROM v_payout.balance_transaction_id
       AND m.payout_id <> p_payout_id
       AND NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshots AS later
          WHERE later.settlement_account_id = m.settlement_account_id
            AND later.payout_id = m.payout_id AND later.revision > m.snapshot_revision));

  v_problems := pg_catalog.array_remove(ARRAY[
    CASE WHEN v_listed.other_balance THEN 'balance_type' END,
    CASE WHEN v_listed.other_currency THEN 'currency' END,
    CASE WHEN v_debit.net <> -v_payout.amount OR v_debit.currency <> v_payout.currency
      THEN 'debit_differs' END,
    CASE WHEN v_debit.component_id IS NULL THEN 'debit_missing' END,
    CASE WHEN v_shared THEN 'in_another_payout' END,
    CASE WHEN v_listed.net <> v_payout.amount THEN 'sum_differs' END], NULL);
  v_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'payout', v_payout.payout_id, 'amount', v_payout.amount, 'currency', v_payout.currency,
      'debit', pg_catalog.jsonb_build_array(v_debit.component_id, v_debit.revision),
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
      component_revision)
    SELECT p_tenant_id, p_account_id, p_payout_id, v_revision, f.fact ->> 0,
           (f.fact ->> 1)::INTEGER
      FROM pg_catalog.jsonb_array_elements(v_listed.facts) AS f(fact);
  END IF;
  RETURN pg_catalog.cardinality(v_problems) = 0;
END $$;

-- Keeps one page of a payout's list and answers whether the list goes on. A list ends
-- with its last page, or without an answer: the read failed, a movement's amount less
-- its fee is not its net, or a movement comes twice, which means that the list changed
-- while it was read. Then nothing of the page is kept.
CREATE FUNCTION private.keep_payout_members(
  p_tenant_id UUID, p_account_id UUID, p_payout_id TEXT, p_page JSONB, p_now TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_list private.settlement_member_lists%ROWTYPE;
  v_class TEXT;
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
    WHEN v_ids && v_list.component_ids THEN 'changed'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(p_page -> 'items') AS i(item)
       WHERE (i.item ->> 'amount')::BIGINT - (i.item ->> 'fee')::BIGINT <> (i.item ->> 'net')::BIGINT
    ) THEN 'arithmetic' END;

  IF v_class IS NULL THEN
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

-- The bank lines to look at beside a payout: counted lines of the same Legal Entity,
-- currency and direction, from three days before the day the provider names to seven
-- days after it, the closest amount first. A payout that failed, was cancelled or
-- moved nothing has none. Closeness orders them and proves nothing (D10, AL-1086).
CREATE FUNCTION private.settlement_payout_bank_lines(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_amount BIGINT,
  p_arrival DATE, p_status TEXT)
RETURNS TABLE (
  observation_id UUID, bank_account_id UUID, bank_date DATE, description TEXT,
  amount_minor BIGINT, difference_minor BIGINT)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT o.observation_id, o.bank_account_id, o.bank_date, o.description,
         pg_catalog.sign(p_amount)::BIGINT * o.amount_minor,
         pg_catalog.sign(p_amount)::BIGINT * o.amount_minor - p_amount
    FROM private.bank_evidence_observations AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.legal_entity_id = p_legal_entity_id
     AND o.currency = p_currency
     AND o.bank_date BETWEEN p_arrival - 3 AND p_arrival + 7
     AND o.direction = CASE WHEN p_amount < 0 THEN 'money_out' ELSE 'money_in' END
     AND o.standing = 'observed'
     AND o.booking_status = 'posted'
     AND p_status NOT IN ('failed', 'canceled')
     AND p_amount <> 0
     AND NOT EXISTS (
       SELECT 1 FROM private.bank_evidence_observations AS later
        WHERE later.tenant_id = p_tenant_id
          AND later.supersedes_observation_id = o.observation_id)
   ORDER BY pg_catalog.abs(o.amount_minor - pg_catalog.abs(p_amount)),
            pg_catalog.abs(o.bank_date - p_arrival), o.observation_id
   LIMIT 5
$$;

-- The payouts of a Legal Entity as finance staff see them, the newest first, or one of
-- them. state is one of:
--   exact             every movement is listed, known and adds up;
--   unknown_kind      it adds up, and a movement is of a kind the catalog doesn't know;
--   differs           it isn't proved, and problems says why;
--   waiting           the provider hasn't completed its list;
--   not_read          Core hasn't read the list, or read it before something changed;
--   not_attributable  the provider lists nothing for this kind of payout;
--   gone              the provider no longer knows this payout.
CREATE FUNCTION private.settlement_payout_entries(
  p_tenant_id UUID, p_legal_entity_id UUID, p_payout_id TEXT,
  p_before_created_at TIMESTAMPTZ, p_before_payout_id TEXT, p_limit INTEGER)
RETURNS TABLE (
  settlement_account_id UUID, payout_id TEXT, snapshot_revision INTEGER,
  provider_created_at TIMESTAMPTZ, state TEXT, entry JSONB)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH page AS MATERIALIZED (
    SELECT a.livemode, a.unread_payouts -> p.payout_id AS unread, p.*
      FROM private.settlement_accounts AS a
      JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND (p_payout_id IS NULL OR p.payout_id = p_payout_id)
       AND (p_before_created_at IS NULL
            OR (p.provider_created_at, p.payout_id COLLATE "C")
               < (p_before_created_at, p_before_payout_id COLLATE "C"))
       AND NOT EXISTS (
         SELECT 1 FROM private.processor_payouts AS later
          WHERE later.settlement_account_id = p.settlement_account_id
            AND later.payout_id = p.payout_id
            AND later.revision > p.revision)
     ORDER BY p.provider_created_at DESC, p.payout_id COLLATE "C" DESC
     LIMIT p_limit
  ), told AS MATERIALIZED (
    SELECT p.*, n.revision AS snapshot, n.found AS problems, n.member_count,
           n.net AS listed_net, n.recorded_at AS read_at, l.class AS list_class, l.since AS list_since,
           CASE
             WHEN p.unread ->> 'class' = 'missing' THEN 'gone'
             WHEN NOT (p.automatic AND p.method = 'standard') THEN 'not_attributable'
             WHEN p.unread IS NOT NULL THEN 'not_read'
             WHEN p.reconciliation_status = 'in_progress' THEN 'waiting'
             WHEN NOT private.settlement_payout_listed(p.automatic, p.method, p.reconciliation_status)
               THEN 'not_attributable'
             WHEN n.revision IS NULL
               OR private.settlement_snapshot_stale(p.settlement_account_id, p.payout_id) THEN 'not_read'
             WHEN pg_catalog.cardinality(n.found) > 0 THEN 'differs'
             WHEN EXISTS (
               SELECT 1 FROM (
                 SELECT DISTINCT c.type, c.reporting_category
                   FROM private.settlement_snapshot_members AS m
                   CROSS JOIN LATERAL (
                     SELECT k.type, k.reporting_category FROM private.settlement_components AS k
                      WHERE k.settlement_account_id = m.settlement_account_id
                        AND k.component_id = m.component_id
                        AND k.revision = m.component_revision
                     OFFSET 0
                   ) AS c
                  WHERE m.settlement_account_id = p.settlement_account_id
                    AND m.payout_id = p.payout_id
                    AND m.snapshot_revision = n.revision
               ) AS kind
                WHERE private.settlement_component_class(kind.type, kind.reporting_category) IS NULL
             ) THEN 'unknown_kind'
             ELSE 'exact'
           END AS state
      FROM page AS p
      LEFT JOIN LATERAL (
        SELECT s.*, private.settlement_payout_problems(
                 s.settlement_account_id, s.payout_id, s.revision, s.problems) AS found
          FROM private.settlement_snapshots AS s
         WHERE s.settlement_account_id = p.settlement_account_id AND s.payout_id = p.payout_id
         ORDER BY s.revision DESC LIMIT 1
      ) AS n ON TRUE
      LEFT JOIN private.settlement_member_lists AS l
        ON l.settlement_account_id = p.settlement_account_id AND l.payout_id = p.payout_id
  )
  SELECT t.settlement_account_id, t.payout_id, t.snapshot, t.provider_created_at, t.state,
         pg_catalog.jsonb_build_object(
           'payout_id', t.payout_id,
           'amount_minor', t.amount,
           'currency', t.currency,
           'status', t.status,
           'failure_code', t.failure_code,
           'automatic', t.automatic,
           'method', t.method,
           'is_reversal', t.original_payout_id IS NOT NULL,
           'was_reversed', t.reversed_by_payout_id IS NOT NULL,
           'livemode', t.livemode,
           'created_at', t.provider_created_at,
           'arrival_date', (t.arrival_date AT TIME ZONE 'UTC')::DATE,
           'state', t.state,
           'problems', CASE WHEN t.state = 'differs' THEN t.problems ELSE '{}'::TEXT[] END,
           'difference_minor', CASE WHEN t.state IN ('exact', 'unknown_kind', 'differs')
             THEN t.amount - t.listed_net END,
           'transaction_count', CASE WHEN t.state IN ('exact', 'unknown_kind', 'differs')
             THEN t.member_count END,
           'read_at', t.read_at,
           'unread_class', CASE WHEN t.state IN ('gone', 'not_read')
             THEN COALESCE(t.unread ->> 'class', t.list_class) END,
           'unread_since', CASE WHEN t.state IN ('gone', 'not_read')
             THEN COALESCE((t.unread ->> 'since')::TIMESTAMPTZ, t.list_since) END,
           'bank_difference_minor', (
             SELECT b.difference_minor
               FROM private.settlement_payout_bank_lines(p_tenant_id, p_legal_entity_id,
                      t.currency, t.amount, (t.arrival_date AT TIME ZONE 'UTC')::DATE, t.status)
                      WITH ORDINALITY AS b(observation_id, bank_account_id, bank_date,
                        description, amount_minor, difference_minor, place)
              ORDER BY b.place LIMIT 1))
    FROM told AS t
$$;

-- What the members of one snapshot are, by gift and Fund. It reads Giving, which
-- tenant_guard may not read in full, so it runs as its owner, only inside the
-- organization that was entered, and answers sums, IDs of contributions and the names
-- of Funds. Gifts toward a missionary are one group without a name, and no donor is
-- named. The parts, the fees and the rest together are always the listed net.
CREATE FUNCTION private.settlement_payout_composition(
  p_tenant_id UUID, p_account_id UUID, p_payout_id TEXT, p_revision INTEGER,
  p_after_component_id TEXT, p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', TRUE), '')::UUID)
     IS NOT TRUE THEN
    RAISE EXCEPTION 'settlement_tenant_not_entered' USING ERRCODE = '42501';
  END IF;
  RETURN (
    WITH listed AS MATERIALIZED (
      SELECT c.component_id, c.provider_created_at, c.type, c.reporting_category, c.currency,
             c.amount, c.fee, c.net, c.source_id, c.payment_intent_id,
             a.provider_account_id, a.livemode, c.currency = p.currency AS counted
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
       WHERE s.tenant_id = p_tenant_id
         AND s.settlement_account_id = p_account_id
         AND s.payout_id = p_payout_id
         AND s.revision = p_revision
    ), kind AS MATERIALIZED (
      SELECT d.type, d.reporting_category,
             private.settlement_component_class(d.type, d.reporting_category) AS class
        FROM (SELECT DISTINCT l.type, l.reporting_category FROM listed AS l) AS d
    ), member AS MATERIALIZED (
      SELECT l.*, k.class
        FROM listed AS l
        JOIN kind AS k ON k.type = l.type AND k.reporting_category = l.reporting_category
    ), linked AS MATERIALIZED (
      SELECT m.*, k.donation_id AS contribution_id, COALESCE(x.parts, '[]'::JSONB) AS parts,
             m.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
               'dispute_reversal') AS of_a_gift,
             CASE
               WHEN m.class = 'charge_failure' THEN 'payment_failed'
               WHEN (m.class IN ('charge', 'refund', 'refund_failure', 'dispute',
                 'dispute_reversal')) IS NOT TRUE THEN NULL
               WHEN same.doubt = 'payment_failed' THEN 'payment_failed'
               WHEN k.donation_id IS NULL THEN 'not_in_giving'
               WHEN same.doubt IS NOT NULL THEN same.doubt
               WHEN g.id IS NULL THEN 'gift_not_posted'
               WHEN g.currency <> m.currency THEN 'other_currency'
               WHEN x.total IS NULL AND k.standing IN ('open', 'warning') THEN 'dispute_open'
               WHEN x.total IS NULL AND k.standing = 'won' THEN 'dispute_won'
               WHEN x.total IS NULL THEN 'not_booked'
               WHEN x.total <> m.amount THEN 'amount_differs'
             END AS reason
        FROM member AS m
        CROSS JOIN LATERAL (
          SELECT CASE WHEN EXISTS (
            SELECT 1 FROM private.settlement_components AS c
             WHERE c.settlement_account_id = p_account_id
               AND c.payment_intent_id = m.payment_intent_id
               AND c.component_id <> m.component_id
          ) THEN (
            SELECT CASE
                     WHEN m.class = 'charge'
                       AND pg_catalog.bool_or(o.failures > o.charges
                         OR (o.is_its_own AND o.failures > 0)) THEN 'payment_failed'
                     WHEN CASE WHEN m.class = 'charge'
                         THEN pg_catalog.sum(o.charges) FILTER (WHERE o.failures = 0) > 1
                         ELSE pg_catalog.bool_or(o.is_its_own AND o.most_of_a_kind > 1) END
                       THEN 'repeated'
                   END
              FROM (
                SELECT k.source_id IS NOT DISTINCT FROM m.source_id AS is_its_own,
                       pg_catalog.count(*) FILTER (WHERE k.category = 'charge') AS charges,
                       pg_catalog.count(*) FILTER (WHERE k.category = 'charge_failure') AS failures,
                       GREATEST(
                         pg_catalog.count(*) FILTER (WHERE k.category = 'refund'),
                         pg_catalog.count(*) FILTER (WHERE k.category = 'refund_failure'),
                         pg_catalog.count(*) FILTER (WHERE k.category = 'dispute'),
                         pg_catalog.count(*) FILTER (WHERE k.category = 'dispute_reversal')
                       ) AS most_of_a_kind
                  FROM (
                    SELECT c.source_id, c.reporting_category AS category
                      FROM private.settlement_components AS c
                     WHERE c.settlement_account_id = p_account_id
                       AND c.payment_intent_id = m.payment_intent_id
                       AND NOT EXISTS (
                         SELECT 1 FROM private.settlement_components AS later
                          WHERE later.settlement_account_id = c.settlement_account_id
                            AND later.component_id = c.component_id
                            AND later.revision > c.revision)
                    OFFSET 0
                  ) AS k
                 GROUP BY k.source_id
              ) AS o
          ) END AS doubt
          OFFSET 0
        ) AS same
        LEFT JOIN LATERAL (
          SELECT d.id AS donation_id, NULL::TEXT AS standing
            FROM public.donations AS d
           WHERE m.class IN ('charge', 'charge_failure')
             AND d.tenant_id = p_tenant_id
             AND d.intake_format = 'line_based'
             AND d.provider_account_ref = m.provider_account_id
             AND d.livemode = m.livemode
             AND d.stripe_payment_intent_id = m.payment_intent_id
          UNION ALL
          SELECT r.donation_id, NULL
            FROM private.gift_refunds AS r
            JOIN public.donations AS d
              ON d.tenant_id = p_tenant_id AND d.id = r.donation_id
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
             AND d.stripe_payment_intent_id = m.payment_intent_id
           WHERE m.class IN ('dispute', 'dispute_reversal')
             AND q.tenant_id = p_tenant_id
             AND q.provider_account_ref = m.provider_account_id
             AND q.livemode = m.livemode
             AND q.dispute_id = m.source_id
        ) AS k ON TRUE
        LEFT JOIN public.posted_gifts AS g
          ON g.tenant_id = p_tenant_id AND g.donation_id = k.donation_id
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
    ), page AS (
      SELECT l.* FROM linked AS l
       WHERE p_after_component_id IS NULL
          OR (l.provider_created_at, l.component_id COLLATE "C") < (
            SELECT z.provider_created_at, z.component_id COLLATE "C" FROM member AS z
             WHERE z.component_id = p_after_component_id)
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
        (SELECT COALESCE(pg_catalog.sum(l.fee), 0) FROM linked AS l WHERE l.counted),
      'own_fees_minor',
        (SELECT COALESCE(-pg_catalog.sum(l.amount), 0) FROM linked AS l
          WHERE l.counted AND l.class IN ('provider_fee', 'tax')),
      'other', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'class', o.class, 'count', o.count, 'amount_minor', o.amount)
               ORDER BY o.class NULLS FIRST), '[]'::JSONB)
          FROM (
            SELECT l.class, pg_catalog.count(*) AS count, pg_catalog.sum(l.amount) AS amount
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
        SELECT p_revision || '/' || l.component_id FROM shown AS l
         WHERE (SELECT pg_catalog.count(*) FROM page) > p_limit
         ORDER BY l.provider_created_at, l.component_id COLLATE "C" LIMIT 1))
  );
END $$;

REVOKE ALL ON FUNCTION
  private.settlement_payout_listed(BOOLEAN, TEXT, TEXT),
  private.settlement_snapshot_stale(UUID, TEXT),
  private.settlement_payout_problems(UUID, TEXT, INTEGER, TEXT[]),
  private.settlement_payouts_to_list(UUID, JSONB),
  private.keep_settlement_snapshot(UUID, UUID, TEXT, TEXT[], INTEGER, TIMESTAMPTZ),
  private.keep_payout_members(UUID, UUID, TEXT, JSONB, TIMESTAMPTZ),
  private.settlement_payout_bank_lines(UUID, UUID, TEXT, BIGINT, DATE, TEXT),
  private.settlement_payout_entries(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, INTEGER),
  private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  private.settlement_component_class(TEXT, TEXT),
  private.settlement_payout_listed(BOOLEAN, TEXT, TEXT),
  private.settlement_snapshot_stale(UUID, TEXT),
  private.settlement_payout_problems(UUID, TEXT, INTEGER, TEXT[]),
  private.settlement_payouts_to_list(UUID, JSONB),
  private.keep_settlement_snapshot(UUID, UUID, TEXT, TEXT[], INTEGER, TIMESTAMPTZ),
  private.keep_payout_members(UUID, UUID, TEXT, JSONB, TIMESTAMPTZ),
  private.settlement_payout_bank_lines(UUID, UUID, TEXT, BIGINT, DATE, TEXT),
  private.settlement_payout_entries(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT, INTEGER),
  private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER)
  TO tenant_guard;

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

CREATE FUNCTION tenant_guard.read_payouts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_before_created_at TIMESTAMPTZ,
  p_before_payout_id TEXT, p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');
  IF (p_limit BETWEEN 1 AND 100
      AND (p_before_created_at IS NULL) = (p_before_payout_id IS NULL)) IS NOT TRUE THEN
    RAISE EXCEPTION 'payouts_request_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT e.legal_entity_id, e.problem INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;
  RETURN (
    WITH page AS MATERIALIZED (
      SELECT e.*, pg_catalog.row_number() OVER (
               ORDER BY e.provider_created_at DESC, e.payout_id COLLATE "C" DESC) AS place
        FROM private.settlement_payout_entries(v_ctx.tenant_id, v_entity, NULL,
               p_before_created_at, p_before_payout_id, p_limit + 1) AS e
    )
    SELECT pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'readings', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'livemode', a.livemode,
                 'last_read_at', a.last_read_at,
                 'last_complete_at', a.last_complete_pass_at,
                 'complete_until', a.payouts_complete_until,
                 'failure_class', CASE WHEN a.last_failure_at > a.last_complete_pass_at
                   OR a.last_complete_pass_at IS NULL THEN a.last_failure_class END
               ) ORDER BY a.id), '[]'::JSONB)
          FROM private.settlement_accounts AS a
         WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = v_entity),
      'payouts', (
        SELECT COALESCE(pg_catalog.jsonb_agg(p.entry ORDER BY p.place), '[]'::JSONB)
          FROM page AS p WHERE p.place <= p_limit),
      'has_more', (SELECT pg_catalog.count(*) > p_limit FROM page))
  );
END $$;

-- One payout and a page of its movements. A cursor names the snapshot it came from. When
-- another one counts now, or the cursor is none of ours, the answer is list_changed and
-- the reader begins again, so that no row is missed without a word.
CREATE FUNCTION tenant_guard.read_payout(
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
  SELECT e.* INTO v_payout
    FROM private.settlement_payout_entries(
      v_ctx.tenant_id, v_entity, p_payout_id, NULL, NULL, 1) AS e;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF p_after IS NOT NULL AND (v_payout.state NOT IN ('exact', 'unknown_kind', 'differs')
     OR NOT EXISTS (
       SELECT 1 FROM private.settlement_snapshot_members AS m
        WHERE m.tenant_id = v_ctx.tenant_id
          AND m.settlement_account_id = v_payout.settlement_account_id
          AND m.payout_id = v_payout.payout_id
          AND m.snapshot_revision = v_payout.snapshot_revision
          AND p_after = m.snapshot_revision || '/' || m.component_id
     )) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'list_changed');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'payout', v_payout.entry,
    'composition', CASE WHEN v_payout.state IN ('exact', 'unknown_kind', 'differs') THEN
      private.settlement_payout_composition(v_ctx.tenant_id, v_payout.settlement_account_id,
        v_payout.payout_id, v_payout.snapshot_revision,
        pg_catalog.split_part(p_after, '/', 2), p_limit) END,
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

REVOKE ALL ON FUNCTION
  tenant_guard.read_payouts(UUID, UUID, TIMESTAMPTZ, TEXT, INTEGER),
  tenant_guard.read_payout(UUID, UUID, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  tenant_guard.read_payouts(UUID, UUID, TIMESTAMPTZ, TEXT, INTEGER),
  tenant_guard.read_payout(UUID, UUID, TEXT, TEXT, INTEGER)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_payouts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_before_created_at TIMESTAMPTZ,
  p_before_payout_id TEXT, p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_payouts(
    p_tenant_id, p_legal_entity_id, p_before_created_at, p_before_payout_id, p_limit);
$$;

CREATE FUNCTION public.read_payout(
  p_tenant_id UUID, p_legal_entity_id UUID, p_payout_id TEXT, p_after TEXT,
  p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_payout(
    p_tenant_id, p_legal_entity_id, p_payout_id, p_after, p_limit);
$$;

REVOKE ALL ON FUNCTION
  public.read_payouts(UUID, UUID, TIMESTAMPTZ, TEXT, INTEGER),
  public.read_payout(UUID, UUID, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION
  public.read_payouts(UUID, UUID, TIMESTAMPTZ, TEXT, INTEGER),
  public.read_payout(UUID, UUID, TEXT, TEXT, INTEGER)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
