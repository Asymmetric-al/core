-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. Two private readers get one more argument that has a default, so they are created again and their older form is dropped in the same transaction: the callers that know it get the same answer. The check on the facts of an intent is replaced in the same transaction by a wider one: every row that was allowed still is. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The check goes on private.accounting_posting_intents while it is empty: the same transaction refuses to go on when it finds an intent, so nothing is scanned. The foreign keys of the two new tables take SHARE ROW EXCLUSIVE on that table, on private.settlement_accounts and on public.tenants for a moment. No entity can have books in Asym yet, so nobody waits for the other locks.
-- AL-3702 for books in Asym (native fund accounting): a payout of the payment processor that
-- names no gifts. The processor tells which movements an automatic payout holds. It can't tell
-- that of a payout that a person asked for, nor of an instant one (#1081 calls them
-- not_attributable). Such a payout is shared by what each Fund has at the processor.
--
-- 1. What a Fund has there is counted, never typed. private.accounting_payout_balance(...) takes
--    what each Fund had for the payout of this kind before it, and adds what the books put on
--    processor_clearing for every movement since: that payout itself, gifts, costs, refunds,
--    steps of disputes, other payouts and their returns, and what the opening balances held.
--    Every such movement must be booked, or need no entry, by the same rule as for a payout
--    with a list (private.accounting_payout_members). Until then the payout waits and says what
--    is missing (movements_waiting). So an earlier payout always comes first.
-- 2. Only what was available when the payout left counts: available_on isn't after it. A payout
--    is gone at once, whatever day the processor names for it. An instant payout can be more
--    than that. Then everything the processor had counted by then takes part. When it is still
--    more, it waits (balance_differs). A change to a cost already counted goes with the first
--    payout recorded after the change. A change first read later goes with this payout only
--    when it explains exactly why a payout of everything took a different amount. If one entry
--    books changes on both sides of the payout, it counts once and the later part stays behind.
--    Four kinds of late change still leave this payout and every later one waiting, and Finance
--    can't clear them: the cost of a movement that no earlier payout counted; a change that was
--    already in the balance when only a part of it was paid out; several late changes of which
--    the payout had only some; and a cost without an entry that rose and is 0 again. No amount
--    is booked wrongly. Books in Asym can't start before this is repaired.
--    The processor lends itself that money: one movement gives it and another takes it back
--    later (advance, advance_funding). Such a pair changes nothing for a Fund, nor does money
--    that was kept back and let go. In every payout, also one with a list, such movements pass
--    when they add up to 0.00 for their kind.
-- 3. A payout that is all there was moves the exact rest of every Fund, a negative one too. Any
--    other is divided in proportion over the Funds that have more than nothing there
--    (private.split_by_weight), so no Fund gives more than it has.
--    The processor's own automatic payout always takes everything. When the books hold another
--    amount, something is missing or wrong, and the payout waits with that amount
--    (balance_differs). Nothing is evened out.
--    That also ends an automatic payout with a list that names what an instant payout took
--    before it: its debit, or the money lent for it. Such a list can't say which gifts are
--    left, but the exact rest of every Fund can (private.accounting_payout_goes_by_balance).
-- 4. The cost of an instant payout is a movement of its own, and goes out with the payout that
--    follows it. A fee on a payout's own movement is not a cost that Core can explain
--    (transfer_conflict, #1099), so the payout waits for it (cost_not_ready).
-- 5. private.accounting_payout_balances names these payouts, each with the one before it. The
--    chain can't fork: a payout has one follower. private.accounting_payout_counted remembers
--    which booked facts each of them counted, every fact once. What a payout with a list took
--    whole in an earlier release goes with that payout and isn't named again, so years of such
--    payouts cost nothing here. What a Fund has is therefore always what was counted, less what
--    was paid out. A cost that changes, or a dispute that is
--    lost, after its movement was counted is counted by the next one. read_at marks when the
--    processor account was last read for this payout. A movement first recorded later still
--    belongs to the next payout, even when the processor dates it before this one.
--    private.accounting_payout_sources stays what it was: what a payout with a list took whole.
-- 6. The shares are frozen in the entry. A payout that fails, is cancelled or is reversed moves
--    the same shares back (20270357366890).
-- 7. The amount that comes out of the opening balances is divided by the rule that payouts with
--    a list have (private.accounting_opening_part). What such a payout took of them before goes
--    with it (private.accounting_payout_from_the_opening), so nothing is taken twice.
-- 8. The text of the intent gets one more part, payout.balance: the payout before it, how many
--    movements and facts were counted with a digest of them, what each Fund had, what of it came
--    from the opening, whether everything counted or only what was available, and the rule. The
--    text of every other step stays as it was.
--
-- Not here: a payout that a person has to end, and money that nobody can explain.
-- private.native_books_can_start still answers no, so no organization reaches this.
--
-- Locks. As for every payout (20270357366890). The shared lock on the processor account lasts
-- until the release has kept both the shares and the time of the reading.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- CREATE TABLE private.accounting_payout_balances with SQLSTATE 42P07 (duplicate_table), or
-- earlier with 23514 when an admitted gift exists, and changes nothing. Whether the file has
-- committed:
-- SELECT to_regclass('private.accounting_payout_balances') IS NOT NULL;
-- Down: rollback_20270357366892_al3702_payouts_by_balance.sql, which refuses while an admitted
-- gift exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents) THEN
    RAISE EXCEPTION 'the books hold gifts already; widen their table in steps instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE TABLE private.accounting_payout_balances (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  payout_intent_id UUID NOT NULL,
  settlement_account_id UUID NOT NULL,
  after_intent_id UUID,
  read_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, payout_intent_id),
  CONSTRAINT accounting_payout_balances_account_key
    UNIQUE (tenant_id, settlement_account_id, payout_intent_id),
  CONSTRAINT accounting_payout_balances_after_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, settlement_account_id, after_intent_id),
  CONSTRAINT accounting_payout_balances_after_check CHECK (after_intent_id <> payout_intent_id),
  CONSTRAINT accounting_payout_balances_account_fk
    FOREIGN KEY (tenant_id, settlement_account_id)
    REFERENCES private.settlement_accounts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_payout_balances_payout_fk
    FOREIGN KEY (tenant_id, payout_intent_id)
    REFERENCES private.accounting_posting_intents (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_payout_balances_after_fk
    FOREIGN KEY (tenant_id, settlement_account_id, after_intent_id)
    REFERENCES private.accounting_payout_balances (
      tenant_id, settlement_account_id, payout_intent_id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.accounting_payout_balances IS
  'The payouts that name no gifts and were shared by what each Fund had at the processor. after_intent_id is the one before it from the same account, NULL for the first: each has one follower at most (AL-3702).';

COMMENT ON COLUMN private.accounting_payout_balances.read_at IS
  'Up to when this payout had read the processor''s records. What is recorded from then on was told later, whatever day it is of, so the next payout counts it (AL-3702).';

CREATE TABLE private.accounting_payout_counted (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  payout_intent_id UUID NOT NULL,
  posting_intent_id UUID NOT NULL,
  component_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, posting_intent_id),
  CONSTRAINT accounting_payout_counted_payout_fk
    FOREIGN KEY (tenant_id, payout_intent_id)
    REFERENCES private.accounting_payout_balances (tenant_id, payout_intent_id)
    ON DELETE RESTRICT,
  CONSTRAINT accounting_payout_counted_intent_fk
    FOREIGN KEY (tenant_id, posting_intent_id)
    REFERENCES private.accounting_posting_intents (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX accounting_payout_counted_payout_idx
  ON private.accounting_payout_counted (tenant_id, payout_intent_id);

COMMENT ON TABLE private.accounting_payout_counted IS
  'Which booked facts were counted for the first time into the balance that a payout without a list was shared from, and for which movement. Each is counted once (AL-3702).';

ALTER TABLE private.accounting_payout_balances OWNER TO postgres;
ALTER TABLE private.accounting_payout_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_payout_balances FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_payout_balances
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_payout_balances TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_payout_balances
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.accounting_payout_counted OWNER TO postgres;
ALTER TABLE private.accounting_payout_counted ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_payout_counted FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_payout_counted
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_payout_counted TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_payout_counted
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- Each function below changes in the named places only, so whatever else its text says stays.
-- The two readers get one more argument: the movements to judge, in place of a kept list. The
-- one that the other asks changes first. Neither compiles its query any more: for thousands of
-- movements that took four times as long as the query itself.
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 1,
       $old$p_limit integer)
$old$,
       $new$p_limit integer, p_component_ids text[] DEFAULT NULL::text[])
$new$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 2,
       $old$              private.settlement_component_class(b.type, b.reporting_category) IS DISTINCT FROM 'payout')
    ), kind$old$,
       $new$              private.settlement_component_class(b.type, b.reporting_category) IS DISTINCT FROM 'payout')
      UNION ALL
      -- The movements that the caller names, as the account's own balance has them now.
      SELECT c.component_id, c.provider_created_at, c.type, c.reporting_category, c.currency,
             c.amount, c.fee, c.net, c.source_id, c.source_kind,
             -- The balance has no second amount to compare. Keep transfer claims and
             -- list-only rows out of gift attribution even if they look like charges.
             (v_debit_ids ? c.component_id OR c.from_balance IS NOT TRUE
               OR c.source_kind IS NOT DISTINCT FROM 'payout') AS declared_return,
             FALSE AS money_differs, c.payment_intent_id,
             a.legal_entity_id, a.provider_account_id, a.livemode, TRUE
        FROM private.settlement_accounts AS a
        CROSS JOIN pg_catalog.unnest(p_component_ids) AS i(id)
        CROSS JOIN LATERAL (
          SELECT k.* FROM private.settlement_components AS k
           WHERE k.settlement_account_id = a.id AND k.component_id = i.id
           ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
           LIMIT 1
        ) AS c
       WHERE a.tenant_id = p_tenant_id AND a.id = p_account_id
    ), kind$new$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 3,
       $old$               WHEN EXISTS (
                 SELECT 1 FROM private.settlement_snapshot_members AS other$old$,
       $new$               WHEN p_component_ids IS NULL AND EXISTS (
                 SELECT 1 FROM private.settlement_snapshot_members AS other$new$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 4,
       $old$ SET search_path TO ''
$old$,
       $new$ SET search_path TO ''
 SET jit TO 'off'
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 1,
       $old$p_own_intent_id uuid)
$old$,
       $new$p_own_intent_id uuid, p_component_ids text[] DEFAULT NULL::text[])
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 2,
       $old$p_snapshot_revision, NULL, 1000000)$old$,
       $new$p_snapshot_revision, NULL, 1000000,
             p_component_ids)$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 3,
       $old$      JOIN private.settlement_snapshot_members AS m
$old$,
       $new$      LEFT JOIN private.settlement_snapshot_members AS m
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 4,
       $old$          AND k.component_id = m.component_id
          AND k.revision = m.component_revision
       OFFSET 0
$old$,
       $new$          AND k.component_id = t.transaction_id
          AND (p_component_ids IS NOT NULL OR k.revision = m.component_revision)
        ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
        LIMIT 1
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 5,
       $old$           pg_catalog.bool_or(EXISTS (
             SELECT 1 FROM private.accounting_payout_sources AS s$old$,
       $new$           pg_catalog.bool_or(p_component_ids IS NULL AND EXISTS (
             SELECT 1 FROM private.accounting_payout_sources AS s$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 6,
       $old$  ), member AS MATERIALIZED (
$old$,
       $new$  ), evened AS MATERIALIZED (
    -- What the processor lent for a payout, or kept back, and has settled again.
    SELECT t.class
      FROM told AS t
     WHERE t.class IN ('advance', 'minimum_balance', 'reserve') AND NOT t.before
     GROUP BY t.class
    HAVING pg_catalog.sum(t.net) = 0
  ), member AS MATERIALIZED (
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 7,
       $old$              OR NOT n.crosses)) IS TRUE AS passes,
$old$,
       $new$              OR NOT n.crosses)) IS TRUE
             OR (NOT t.before AND t.class IN (SELECT e.class FROM evened AS e)) AS passes,
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid)', 8,
       $old$ SET search_path TO ''
$old$,
       $new$ SET search_path TO ''
 SET jit TO 'off'
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target DESC
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

DROP FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER);
DROP FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID);
REVOKE ALL ON FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT[]) IS
  'What a kept list of a payout''s movements is made of, or the movements that p_component_ids names instead, as the account''s own balance has them now: each with its gift, or why it has none (AL-1081, AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID, TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID, TEXT[]) IS
  'Each movement of a payout''s kept list, or each one that the caller names, with the booked gift, refund, steps of a dispute, cost or returned payout that it is, or the reason why the books can''t let it go yet. from_the_opening: no entry holds it, because the opening balances do. p_own_intent_id is the payout''s own intent once it is stored (AL-3702).';

CREATE FUNCTION private.accounting_payout_balance_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = NEW.tenant_id
       AND i.id = NEW.payout_intent_id
       AND i.source_event = 'payout_left'
       AND pg_catalog.num_nonnulls(i.snapshot_revision, i.payout_intent_id) = 0
       AND i.admitted_at = pg_catalog.transaction_timestamp()
  ) THEN
    RAISE EXCEPTION 'accounting_posting_intent_closed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_balance_closed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_balance_closed() IS
  'Lets a payout without a list name the one before it only in the transaction that books it (AL-3702).';

CREATE TRIGGER accounting_payout_balances_closed
  BEFORE INSERT ON private.accounting_payout_balances
  FOR EACH ROW
  EXECUTE FUNCTION private.accounting_payout_balance_closed();
ALTER TABLE private.accounting_payout_balances ENABLE ALWAYS TRIGGER accounting_payout_balances_closed;

CREATE TRIGGER accounting_payout_balances_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_payout_balances
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_payout_balances ENABLE ALWAYS TRIGGER accounting_payout_balances_no_mutate;

CREATE TRIGGER accounting_payout_balances_no_truncate
  BEFORE TRUNCATE ON private.accounting_payout_balances
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_payout_balances ENABLE ALWAYS TRIGGER accounting_payout_balances_no_truncate;

CREATE FUNCTION private.accounting_payout_counted_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT a.tenant_id, a.payout_intent_id FROM added AS a) AS w
     WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = w.tenant_id
          AND i.id = w.payout_intent_id
          AND i.admitted_at = pg_catalog.transaction_timestamp())
  ) THEN
    RAISE EXCEPTION 'accounting_posting_intent_closed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_counted_closed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_counted_closed() IS
  'Lets a payout without a list name what it counted only in the transaction that books it: once for each statement, because a payout can count tens of thousands (AL-3702).';

CREATE TRIGGER accounting_payout_counted_closed
  AFTER INSERT ON private.accounting_payout_counted
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.accounting_payout_counted_closed();
ALTER TABLE private.accounting_payout_counted ENABLE ALWAYS TRIGGER accounting_payout_counted_closed;

CREATE TRIGGER accounting_payout_counted_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_payout_counted
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_payout_counted ENABLE ALWAYS TRIGGER accounting_payout_counted_no_mutate;

CREATE TRIGGER accounting_payout_counted_no_truncate
  BEFORE TRUNCATE ON private.accounting_payout_counted
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_payout_counted ENABLE ALWAYS TRIGGER accounting_payout_counted_no_truncate;

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check CHECK (
    (gift_dispute_id IS NOT NULL) = (source_event IN (
      'dispute_opened', 'dispute_won', 'dispute_called_off', 'dispute_lost', 'dispute_lost_more',
      'dispute_won_after_loss'))
    AND CASE WHEN source_event IN ('payout_left', 'payout_arrived', 'payout_returned') THEN
      pg_catalog.num_nulls(source_fact_id, settlement_account_id, payout_id) = 0
      AND pg_catalog.num_nonnulls(
            posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0
      AND CASE source_event
        WHEN 'payout_left' THEN
          pg_catalog.num_nonnulls(snapshot_revision, payout_intent_id) <= 1
          AND (opening_amount IS NULL OR payout_intent_id IS NULL)
        ELSE snapshot_revision IS NULL
          AND pg_catalog.num_nonnulls(payout_intent_id, opening_amount) = 1
      END
    ELSE
      pg_catalog.num_nonnulls(
        payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0
      AND CASE WHEN source_event IN ('processor_cost', 'processor_cost_returned') THEN
        pg_catalog.num_nulls(source_fact_id, settlement_account_id, component_id) = 0
        AND pg_catalog.num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0
      ELSE
        posted_gift_id IS NOT NULL
        AND pg_catalog.num_nonnulls(settlement_account_id, component_id) = 0
        AND CASE WHEN source_event = 'gift_posted' THEN
          pg_catalog.num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0
        WHEN source_event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more') THEN
          source_fact_id IS NOT NULL AND returns_intent_id IS NULL
        ELSE pg_catalog.num_nulls(source_fact_id, returns_intent_id) = 0
        END
      END
    END);

COMMENT ON COLUMN private.accounting_posting_intents.snapshot_revision IS
  'The list of the payout''s movements that the shares by Fund were worked out from. NULL for a payout that reverses another and for one that names no movements, which private.accounting_payout_balances has (AL-3702).';

CREATE FUNCTION private.accounting_payout_goes_by_balance(
  p_account_id UUID, p_payout_id TEXT, p_state TEXT, p_snapshot_revision INTEGER)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE p_state
    WHEN 'not_attributable' THEN TRUE
    WHEN 'differs' THEN EXISTS (
      SELECT 1
        FROM private.settlement_snapshot_members AS m
        JOIN private.processor_payouts AS p
          ON p.settlement_account_id = m.settlement_account_id
         AND p.balance_transaction_id = m.component_id
         AND p.payout_id <> m.payout_id
       WHERE m.settlement_account_id = p_account_id
         AND m.payout_id = p_payout_id
         AND m.snapshot_revision = p_snapshot_revision
         AND NOT private.settlement_payout_listed(p.automatic, p.method, p.reconciliation_status))
    WHEN 'exact' THEN (
      SELECT pg_catalog.sum(c.net) <> 0
        FROM private.settlement_snapshot_members AS m
        JOIN private.settlement_components AS c
          ON c.settlement_account_id = m.settlement_account_id
         AND c.component_id = m.component_id
         AND c.revision = m.component_revision
       WHERE m.settlement_account_id = p_account_id
         AND m.payout_id = p_payout_id
         AND m.snapshot_revision = p_snapshot_revision
         AND c.reporting_category IN ('advance', 'advance_funding')) IS TRUE
    ELSE FALSE END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_goes_by_balance(UUID, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_goes_by_balance(UUID, TEXT, TEXT, INTEGER)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_goes_by_balance(UUID, TEXT, TEXT, INTEGER) IS
  'Whether a payout is shared by what each Fund has at the processor: it names no movements, or its list names what a payout of that kind took before it (AL-3702).';

CREATE FUNCTION private.accounting_balance_shares(
  p_held JSONB, p_amount BIGINT, p_everything BOOLEAN, OUT shares JSONB, OUT rule TEXT)
RETURNS RECORD
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH fund AS (
    SELECT pg_catalog.array_agg(s.share ->> 'fund_id' ORDER BY s.share ->> 'fund_id') AS ids,
           private.split_by_weight(p_amount, pg_catalog.array_agg(
             (s.share ->> 'amount')::BIGINT ORDER BY s.share ->> 'fund_id')) AS parts
      FROM pg_catalog.jsonb_array_elements(p_held) AS s(share)
     WHERE (s.share ->> 'amount')::BIGINT > 0
  ), told AS (
    SELECT CASE
             WHEN p_amount = private.accounting_shares_total(p_held) THEN 'swept'
             WHEN NOT p_everything AND p_amount > 0
               AND p_amount < private.accounting_shares_total(p_held) THEN 'shared'
           END AS rule
  )
  SELECT CASE t.rule WHEN 'swept' THEN p_held WHEN 'shared' THEN (
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object('fund_id', p.id, 'amount', p.part) ORDER BY p.id)
             FROM fund AS f
            CROSS JOIN LATERAL ROWS FROM (
              pg_catalog.unnest(f.ids), pg_catalog.unnest(f.parts)) AS p(id, part)
            WHERE p.part <> 0) END,
         t.rule
    FROM told AS t;
$$;
REVOKE ALL ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN) IS
  'What each Fund has in a payout that names no gifts. All there is goes out as it is, a negative rest too (swept). Less than that is divided in proportion over the Funds that have more than nothing (shared). NULL when the payout is more than there is, or when it must be everything and isn''t (AL-3702).';

CREATE FUNCTION private.accounting_payout_counted_sha256(p_counted JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           COALESCE(pg_catalog.string_agg(
             (c.fact ->> 'component_id') || '/' || (c.fact ->> 'fact_id'), E'\n'
             ORDER BY c.fact ->> 'fact_id' COLLATE "C"), ''), 'UTF8')), 'hex')
    FROM pg_catalog.jsonb_array_elements(p_counted) AS c(fact);
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_counted_sha256(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_counted_sha256(JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_counted_sha256(JSONB) IS
  'The digest of the booked facts that a payout without a list counted, for the text of its intent (AL-3702).';

CREATE FUNCTION private.accounting_payout_balance_text(
  p_intent private.accounting_posting_intents)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN (p_intent).source_event = 'payout_left'
                AND (p_intent).intent_content IS JSON OBJECT
           THEN (p_intent).intent_content::JSONB #> '{payout,balance}' END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_balance_text(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_balance_text(private.accounting_posting_intents)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_balance_text(private.accounting_posting_intents) IS
  'What the text of a payout''s intent says of the balance that it was shared from, or NULL when it wasn''t (AL-3702).';

CREATE FUNCTION private.accounting_payout_from_the_opening(
  p_intent private.accounting_posting_intents)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN (p_intent).opening_amount IS NULL THEN '[]'::JSONB
    WHEN private.accounting_payout_balance_text(p_intent) IS NOT NULL
      THEN COALESCE(private.accounting_payout_balance_text(p_intent) -> 'opening', '[]'::JSONB)
    -- What the step moved on, less what of it other entries had brought.
    ELSE private.accounting_shares_joined(
      private.accounting_payout_shares((p_intent).tenant_id, (p_intent).id),
      COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'fund_id', l.fund_id, 'amount', COALESCE(l.debit_amount, -l.credit_amount)))
          FROM private.accounting_payout_sources AS s
          JOIN private.accounting_effect_lines AS l
            ON l.tenant_id = s.tenant_id
           AND l.posting_intent_id = s.posting_intent_id
           AND l.account_role = 'processor_clearing'
         WHERE s.tenant_id = (p_intent).tenant_id AND s.payout_intent_id = (p_intent).id),
        '[]'::JSONB),
      -1) END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_from_the_opening(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_from_the_opening(private.accounting_posting_intents)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_from_the_opening(private.accounting_posting_intents) IS
  'What a booked step of a payout took of the money that the opening balances hold, by Fund (AL-3702).';

CREATE FUNCTION private.accounting_payout_window(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_date DATE,
  p_debit private.settlement_components, p_everything BOOLEAN,
  p_before private.settlement_components, p_before_everything BOOLEAN,
  p_release_intents UUID[], p_later_intents UUID[], p_booked JSONB, p_counted JSONB,
  OUT waits JSONB, OUT held JSONB, OUT counted JSONB, OUT opening BIGINT,
  OUT movement_count BIGINT, OUT deferred JSONB, OUT later_change BIGINT)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET jit = off
AS $$
  WITH zone AS MATERIALIZED (
    SELECT private.accounting_opening_zone(
             p_tenant_id, p_legal_entity_id, p_opening_date) AS name
  ), newest AS MATERIALIZED (
    SELECT DISTINCT ON (c.component_id)
           c.component_id AS id, c.revision, c.type, c.reporting_category, c.currency, c.balance_type,
           c.amount, c.fee, c.net, c.provider_created_at AS created_at, c.available_on,
           c.recorded_at, c.revision > 1 AS revised
      FROM private.settlement_components AS c
     WHERE c.settlement_account_id = (p_debit).settlement_account_id
     ORDER BY c.component_id, (c.from_balance IS TRUE) DESC, c.revision DESC
  ), kind AS MATERIALIZED (
    SELECT k.type, k.reporting_category,
           private.settlement_component_class(k.type, k.reporting_category) AS class
      FROM (SELECT DISTINCT n.type, n.reporting_category FROM newest AS n) AS k
  ), read AS MATERIALIZED (
    -- Up to when the payout before it had read the processor's records. No row while both are
    -- booked at once: then they have read the same.
    SELECT b.read_at
      FROM private.processor_payouts AS q
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = q.settlement_account_id
       AND i.payout_id = q.payout_id
       AND i.source_event = 'payout_left'
      JOIN private.accounting_payout_balances AS b
        ON b.tenant_id = i.tenant_id AND b.payout_intent_id = i.id
     WHERE q.settlement_account_id = (p_debit).settlement_account_id
       AND q.balance_transaction_id = (p_before).component_id
     LIMIT 1
  ), told AS MATERIALIZED (
    -- A payout is gone at once, and what the processor lent for one is there at once.
    SELECT n.id, k.class, n.amount, n.fee, n.net, n.created_at, n.recorded_at, n.revised,
           (n.created_at AT TIME ZONE (SELECT z.name FROM zone AS z))::DATE < p_opening_date
             AS early,
           p_everything OR k.class IN ('payout', 'advance')
             OR n.available_on <= (p_debit).provider_created_at AS available,
           ((n.recorded_at >= (SELECT r.read_at FROM read AS r)) IS NOT TRUE
            AND (n.created_at, n.id COLLATE "C")
              < ((p_before).provider_created_at, (p_before).component_id COLLATE "C")
            AND (p_before_everything OR k.class IN ('payout', 'advance')
              OR n.available_on <= (p_before).provider_created_at)) IS TRUE AS seen
      FROM newest AS n
      JOIN kind AS k ON k.type = n.type AND k.reporting_category = n.reporting_category
     WHERE n.currency = (p_debit).currency
       AND n.balance_type = (p_debit).balance_type
       AND (n.created_at, n.id COLLATE "C")
             < ((p_debit).provider_created_at, (p_debit).component_id COLLATE "C")
  ), missed AS MATERIALIZED (
    -- What the newest record doesn't show as counted by the payout before it, though it or an
    -- earlier one can have counted it, and since when the processor's records have it.
    SELECT t.id, t.revised, CASE WHEN t.revised THEN (
             SELECT c.recorded_at FROM private.settlement_components AS c
              WHERE c.settlement_account_id = (p_debit).settlement_account_id
                AND c.component_id = t.id
              ORDER BY c.revision LIMIT 1) ELSE t.recorded_at END AS known_at
      FROM told AS t
     WHERE NOT t.seen
       AND (p_before).component_id IS NOT NULL
       AND (t.revised OR (t.created_at, t.id COLLATE "C")
             < ((p_before).provider_created_at, (p_before).component_id COLLATE "C"))
  ), earlier AS MATERIALIZED (
    -- The payouts before it that went by the balance, too, the last one first. One that the same
    -- release books has read what this one reads.
    SELECT o.read_at, o.everything, c.created_at, c.id
      FROM (
        SELECT i.payout_id, b.read_at,
               (private.accounting_payout_balance_text(i) ->> 'everything')::BOOLEAN AS everything
          FROM private.accounting_payout_balances AS b
          JOIN private.accounting_posting_intents AS i
            ON i.tenant_id = b.tenant_id AND i.id = b.payout_intent_id
         WHERE b.tenant_id = p_tenant_id
           AND b.settlement_account_id = (p_debit).settlement_account_id
           AND b.read_at > (SELECT pg_catalog.min(m.known_at) FROM missed AS m)
        UNION ALL
        SELECT a.payout_id, 'infinity', TRUE
          FROM pg_catalog.jsonb_array_elements_text(p_booked -> 'took_all') AS a(payout_id)
      ) AS o
     CROSS JOIN LATERAL (
       SELECT c.provider_created_at AS created_at, c.component_id AS id
         FROM private.processor_payouts AS q
         JOIN private.settlement_components AS c
           ON c.settlement_account_id = q.settlement_account_id
          AND c.component_id = q.balance_transaction_id
        WHERE q.settlement_account_id = (p_debit).settlement_account_id
          AND q.payout_id = o.payout_id
          AND c.recorded_at < o.read_at
        ORDER BY q.revision DESC, (c.from_balance IS TRUE) DESC, c.revision DESC
        LIMIT 1
     ) AS c
     WHERE (c.created_at, c.id COLLATE "C")
             <= ((p_before).provider_created_at, (p_before).component_id COLLATE "C")
     ORDER BY o.read_at DESC
  ), past AS MATERIALIZED (
    -- What a payout has counted stays counted, whatever the processor says of it afterwards. Each
    -- one went by the records of its time, and one that took more than was there took what was
    -- to come.
    SELECT m.id
      FROM missed AS m
     WHERE EXISTS (
       SELECT 1
         FROM earlier AS e
        CROSS JOIN LATERAL (
          SELECT c.provider_created_at AS created_at, c.available_on,
                 private.settlement_component_class(c.type, c.reporting_category) AS class
            FROM private.settlement_components AS c
           WHERE c.settlement_account_id = (p_debit).settlement_account_id
             AND c.component_id = m.id
             AND c.recorded_at < e.read_at
           ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC
           LIMIT 1
        ) AS c
        WHERE (m.revised OR e.everything)
          AND (c.created_at, m.id COLLATE "C") < (e.created_at, e.id COLLATE "C")
          AND (e.everything OR c.class IN ('payout', 'advance') OR c.available_on <= e.created_at))
  ), known AS MATERIALIZED (
    SELECT t.id, t.class, t.amount, t.fee, t.net, t.revised, t.early, t.available,
           t.seen OR (t.id IN (SELECT p.id FROM past AS p)) IS TRUE AS seen
      FROM told AS t
  ), there AS MATERIALIZED (
    -- What the processor had counted, and let go of, when the payout left, with all that the
    -- payout before it took, available or not.
    SELECT n.id, n.class, n.amount, n.fee, n.net, n.early, n.seen
      FROM known AS n
     WHERE n.seen OR n.available
  ), later AS MATERIALIZED (
    SELECT d.component_id AS id
      FROM (
        SELECT pg_catalog.array_agg(t.id) AS ids FROM known AS t
         WHERE t.early AND t.class = 'charge' AND (t.revised OR t.available AND NOT t.seen)
      ) AS e
     CROSS JOIN LATERAL private.accounting_payments_decided_later(
       p_tenant_id, p_legal_entity_id, p_opening_date, (SELECT z.name FROM zone AS z), e.ids) AS d
     WHERE e.ids IS NOT NULL
       AND d.settlement_account_id = (p_debit).settlement_account_id
  ), fresh AS MATERIALIZED (
    -- IN with IS NOT TRUE, here and below: nobody knows how many rows there are, and this reads
    -- the other side once, whatever the planner thinks.
    SELECT t.*, t.early AND (t.id IN (SELECT l.id FROM later AS l)) IS NOT TRUE AS before
      FROM there AS t
     WHERE NOT t.seen
  ), sent AS MATERIALIZED (
    -- Payouts and their returns, booked before or by the same release.
    SELECT o.*, i.id AS intent_id, p_booked -> o.fact_id::TEXT AS shares
      FROM (
        SELECT t.id, t.amount, t.seen, k.event, p.payout_id,
               private.accounting_payout_fact_id(
                 (p_debit).settlement_account_id, p.payout_id, k.event) AS fact_id
          FROM there AS t
          JOIN (VALUES ('payout', 'payout_left'), ('payout_reversal', 'payout_returned'))
                 AS k(class, event) ON k.class = t.class
          LEFT JOIN LATERAL (
            SELECT q.payout_id FROM private.processor_payouts AS q
             WHERE q.settlement_account_id = (p_debit).settlement_account_id
               AND t.id = CASE t.class WHEN 'payout' THEN q.balance_transaction_id
                     ELSE q.failure_balance_transaction_id END
             ORDER BY q.revision DESC LIMIT 1
          ) AS p ON TRUE
         WHERE NOT t.early
      ) AS o
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = (p_debit).settlement_account_id
       AND i.payout_id = o.payout_id
       AND i.source_event = o.event
  ), moved AS MATERIALIZED (
    SELECT o.* FROM sent AS o WHERE NOT o.seen
  ), taken AS MATERIALIZED (
    -- What payouts with a list took whole before this release. It was judged then.
    SELECT s.component_id AS id, s.posting_intent_id AS intent_id, o.seen
      FROM sent AS o
      JOIN private.accounting_payout_sources AS s
        ON s.tenant_id = p_tenant_id AND s.payout_intent_id = o.intent_id
     WHERE o.event = 'payout_left' AND o.intent_id <> ALL (p_release_intents)
  ), used AS MATERIALIZED (
    -- What payouts with a list took of the opening balances since. It goes with them, too.
    SELECT (o.share ->> 'fund_id')::UUID AS fund_id, (o.share ->> 'amount')::BIGINT AS amount
      FROM moved AS m
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = m.intent_id
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(CASE
       WHEN m.intent_id IS NULL THEN p_booked #> ARRAY['from_the_opening', m.fact_id::TEXT]
       WHEN private.accounting_payout_balance_text(i) IS NULL
         THEN private.accounting_payout_from_the_opening(i) END) AS o(share)
     WHERE m.event = 'payout_left'
  ), judged AS MATERIALIZED (
    SELECT m.*
      FROM (
        SELECT pg_catalog.array_agg(f.id) AS ids FROM fresh AS f
         WHERE NOT f.before AND (f.class IN ('payout', 'payout_reversal')) IS NOT TRUE
           AND (f.id IN (SELECT t.id FROM taken AS t)) IS NOT TRUE
      ) AS e
     CROSS JOIN LATERAL private.accounting_payout_members(
       p_tenant_id, p_legal_entity_id, (p_debit).settlement_account_id, NULL, NULL,
       p_opening_date, NULL, e.ids) AS m
     WHERE e.ids IS NOT NULL
  ), revised AS MATERIALIZED (
    -- The cost of an earlier movement as we knew it when we first read the debit. A later
    -- record can carry an older date at the processor. A repeat read of the debit changes
    -- neither which costs belong here nor what the payout took.
    SELECT n.id, c.revision,
           CASE WHEN n.class IN ('provider_fee', 'tax') THEN -c.net ELSE c.fee END AS fee,
           CASE WHEN n.class IN ('provider_fee', 'tax') THEN -n.net ELSE n.fee END AS latest
      FROM known AS n
     CROSS JOIN LATERAL (
       SELECT c.revision, c.fee, c.net FROM private.settlement_components AS c
        WHERE c.settlement_account_id = (p_debit).settlement_account_id
          AND c.component_id = n.id
        ORDER BY (c.from_balance IS TRUE) DESC,
                 (c.recorded_at <= (
                   SELECT d.recorded_at FROM private.settlement_components AS d
                    WHERE d.settlement_account_id = (p_debit).settlement_account_id
                      AND d.component_id = (p_debit).component_id
                    ORDER BY d.revision LIMIT 1)) DESC,
                 c.revision DESC
        LIMIT 1
     ) AS c
     WHERE n.revised AND (n.seen OR n.id IN (SELECT t.id FROM taken AS t))
       AND (NOT n.early OR n.id IN (SELECT l.id FROM later AS l))
  ), together AS MATERIALIZED (
    -- Finance can book two changes in one entry. Count that whole entry once and leave the
    -- later part for the next payout in the Fund that paid the cost. All its corrections use
    -- that same Fund. If the earlier part is still missing, the payout waits for it as usual.
    SELECT r.id, b.fund_id, r.latest - r.fee AS amount
      FROM revised AS r
     CROSS JOIN LATERAL (
       SELECT l.fund_id, pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS total,
              pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount))
                FILTER (WHERE i.source_revision <= r.revision) AS earlier
         FROM private.accounting_posting_intents AS i
         JOIN private.accounting_effect_lines AS l
           ON l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id
          AND l.account_role = 'processor_clearing'
        WHERE i.tenant_id = p_tenant_id
          AND i.settlement_account_id = (p_debit).settlement_account_id
          AND i.component_id = r.id
        GROUP BY l.fund_id
     ) AS b
     WHERE r.fee <> r.latest AND (p_booked ->> 'latest') IS NULL
       AND COALESCE(b.earlier, 0) <> r.fee AND b.total = r.latest
  ), costed AS MATERIALIZED (
    SELECT c.id, c.fee, pg_catalog.array_agg(i.id) FILTER (WHERE i.id IS NOT NULL) AS intent_ids
      FROM (
        SELECT f.id, f.fee, NULL::INTEGER AS revision FROM fresh AS f
         WHERE NOT f.before AND f.class IN ('payout', 'payout_reversal')
        UNION ALL
        SELECT (p_debit).component_id, (p_debit).fee, NULL
        UNION ALL
        SELECT r.id, CASE WHEN x.use_latest THEN r.latest ELSE r.fee END,
               CASE WHEN NOT x.use_latest THEN r.revision END
          FROM revised AS r
         CROSS JOIN LATERAL (
           SELECT (p_booked ->> 'latest') IS NOT NULL OR r.fee = r.latest
             OR r.id IN (SELECT b.id FROM together AS b) AS use_latest
         ) AS x
      ) AS c
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = (p_debit).settlement_account_id
       AND i.component_id = c.id
       AND (c.revision IS NULL OR i.source_revision <= c.revision)
     GROUP BY c.id, c.fee
  ), settled AS MATERIALIZED (
    SELECT t.id FROM there AS t WHERE t.seen
    UNION
    SELECT t.id FROM taken AS t
  ), changed AS MATERIALIZED (
    -- What was booked for a movement after an earlier payout had counted or taken it: a cost
    -- that changed, and the loss of a dispute.
    SELECT i.component_id AS id, i.id AS intent_id
      FROM private.accounting_posting_intents AS i
      JOIN settled AS t ON t.id = i.component_id
     WHERE i.tenant_id = p_tenant_id
       AND i.settlement_account_id = (p_debit).settlement_account_id
       AND (i.component_id IN (SELECT r.id FROM revised AS r)) IS NOT TRUE
    UNION ALL
    SELECT v.component_id, i.id
      FROM private.accounting_dispute_moves(
             p_tenant_id, ARRAY[(p_debit).settlement_account_id], NULL) AS v
      JOIN settled AS t ON t.id = v.component_id
     CROSS JOIN LATERAL pg_catalog.unnest(v.posting_intent_ids) AS i(id)
  ), fact AS MATERIALIZED (
    -- implied: it goes with the payout that took it, and isn't named by itself.
    SELECT b.id, b.intent_id, b.implied,
           COALESCE(i.source_fact_id, i.posted_gift_id) AS fact_id
      FROM (
        SELECT t.id, t.intent_id, TRUE AS implied FROM taken AS t WHERE NOT t.seen
        UNION ALL
        SELECT n.id, n.intent_id, FALSE
          FROM (
            SELECT j.component_id AS id, i.id AS intent_id
              FROM judged AS j
             CROSS JOIN LATERAL pg_catalog.unnest(j.posting_intent_ids) AS i(id)
            UNION ALL
            SELECT m.id, m.intent_id FROM moved AS m WHERE m.intent_id IS NOT NULL
            UNION ALL
            SELECT c.id, i.id FROM costed AS c
             CROSS JOIN LATERAL pg_catalog.unnest(c.intent_ids) AS i(id)
            -- A fee on a returned payout can appear in both costed and changed.
            UNION
            SELECT c.id, c.intent_id FROM changed AS c
          ) AS n
         WHERE (n.intent_id IN (SELECT t.intent_id FROM taken AS t)) IS NOT TRUE
      ) AS b
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = b.intent_id
     WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_payout_counted AS k
        WHERE k.tenant_id = p_tenant_id
          AND k.posting_intent_id = b.intent_id
          AND k.payout_intent_id <> ALL (p_later_intents))
  ), new AS MATERIALIZED (
    SELECT f.id, f.intent_id, f.fact_id, f.implied FROM fact AS f
     WHERE NOT EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_array_elements_text(p_counted) AS k(fact_id)
        WHERE k.fact_id = f.fact_id::TEXT)
    UNION ALL
    SELECT m.id, NULL, m.fact_id, FALSE FROM moved AS m
     WHERE m.intent_id IS NULL AND m.shares IS NOT NULL
  ), line AS (
    SELECT l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM new AS n
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posting_intent_id = n.intent_id
       AND l.account_role = 'processor_clearing'
    UNION ALL
    SELECT (s.share ->> 'fund_id')::UUID,
           CASE m.event WHEN 'payout_left' THEN -1 ELSE 1 END * (s.share ->> 'amount')::BIGINT
      FROM moved AS m
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.shares) AS s(share)
     WHERE m.intent_id IS NULL
    UNION ALL
    SELECT u.fund_id, u.amount FROM used AS u
  ), owed AS MATERIALIZED (
    SELECT c.id, -c.fee - b.booked AS amount
      FROM costed AS c
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)), 0) AS booked
         FROM private.accounting_effect_lines AS l
        WHERE l.tenant_id = p_tenant_id
          AND l.posting_intent_id = ANY (c.intent_ids)
          AND l.account_role = 'processor_clearing'
     ) AS b
     WHERE -c.fee <> b.booked
  ), unready AS MATERIALIZED (
    SELECT r.component_id AS id
      FROM (
        SELECT pg_catalog.array_agg(n.id ORDER BY n.id) AS ids,
               pg_catalog.array_agg(n.revision ORDER BY n.id) AS revisions
          FROM newest AS n
          JOIN owed AS o ON o.id = n.id
      ) AS e
     CROSS JOIN LATERAL private.settlement_costs_at(
       p_tenant_id, (p_debit).settlement_account_id, e.ids, e.revisions) AS r
     WHERE e.ids IS NOT NULL AND r.state NOT IN ('cost', 'no_cost', 'transfer', 'not_read')
  ), missing AS (
    SELECT j.reason, j.net AS amount FROM judged AS j WHERE j.reason IS NOT NULL
    UNION ALL
    SELECT CASE WHEN m.payout_id IS NULL THEN 'movement_not_ready'
                WHEN m.intent_id IS NULL AND m.shares IS NULL THEN 'payout_not_released'
                ELSE 'amount_differs' END, m.amount
      FROM moved AS m
     WHERE m.amount IS DISTINCT FROM COALESCE((
       SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
         FROM private.accounting_effect_lines AS l
        WHERE l.tenant_id = p_tenant_id
          AND l.posting_intent_id = m.intent_id
          AND l.account_role = 'processor_clearing'),
       CASE m.event WHEN 'payout_left' THEN -1 ELSE 1 END
         * private.accounting_shares_total(m.shares))
    UNION ALL
    SELECT CASE WHEN o.id IN (SELECT u.id FROM unready AS u) THEN 'cost_not_ready'
                ELSE 'cost_not_released' END, o.amount
      FROM owed AS o
  )
  SELECT (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'reason', w.reason, 'count', w.count, 'amount', w.amount)
                   ORDER BY w.reason COLLATE "C"), '[]'::JSONB)
            FROM (
              SELECT m.reason, pg_catalog.count(*) AS count, pg_catalog.sum(m.amount) AS amount
                FROM missing AS m GROUP BY m.reason
            ) AS w),
         (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object('fund_id', s.fund_id, 'amount', s.amount)
                   ORDER BY s.fund_id), '[]'::JSONB)
            FROM (
              SELECT l.fund_id, pg_catalog.sum(l.amount)::BIGINT AS amount
                FROM line AS l GROUP BY l.fund_id
            ) AS s WHERE s.amount <> 0),
         (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'component_id', n.id, 'fact_id', n.fact_id, 'posting_intent_id', n.intent_id)
                   ORDER BY n.fact_id), '[]'::JSONB)
            FROM new AS n WHERE NOT n.implied),
         (SELECT pg_catalog.sum(o.net)::BIGINT
            FROM (
              SELECT f.net FROM fresh AS f WHERE f.before
              UNION ALL
              SELECT -u.amount FROM used AS u
            ) AS o),
         (SELECT pg_catalog.count(*) FROM fresh),
         (SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object('fund_id', a.fund_id, 'amount', a.amount)
                   ORDER BY a.fund_id), '[]'::JSONB)
            FROM (
              SELECT b.fund_id, pg_catalog.sum(b.amount) AS amount FROM together AS b GROUP BY b.fund_id
            ) AS a WHERE a.amount <> 0),
         (SELECT CASE WHEN pg_catalog.sum(r.fee - r.latest) <> 0
                   THEN pg_catalog.sum(r.fee - r.latest + COALESCE(o.amount, 0))::BIGINT END
            FROM revised AS r LEFT JOIN owed AS o ON o.id = r.id);
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_window(UUID, UUID, DATE, private.settlement_components, BOOLEAN, private.settlement_components, BOOLEAN, UUID[], UUID[], JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_window(UUID, UUID, DATE, private.settlement_components, BOOLEAN, private.settlement_components, BOOLEAN, UUID[], UUID[], JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_window(UUID, UUID, DATE, private.settlement_components, BOOLEAN, private.settlement_components, BOOLEAN, UUID[], UUID[], JSONB, JSONB) IS
  'What the processor''s balance gained and lost between two payouts that name no gifts, by Fund, from the entries of its movements: p_debit is the later payout''s own movement, p_before the earlier one''s. p_everything takes what wasn''t available yet as well. p_booked and p_counted are what the same release has booked and counted and not stored; p_booked also says what the payouts among them took of the opening balances (from_the_opening); p_release_intents is all that the release stored, and p_later_intents what it stored after this payout, with the payout itself. What a payout with a list took whole in an earlier release isn''t judged or named again: it goes with that payout. opening is what no entry holds because the opening balances still do (AL-3702).';

CREATE FUNCTION private.accounting_payout_balance(
  p_tenant_id UUID, p_legal_entity_id UUID, p_account_id UUID, p_payout_id TEXT,
  p_opening_date DATE, p_own_intent_id UUID, p_booked JSONB, p_last JSONB,
  OUT reason TEXT, OUT waits JSONB, OUT after_payout_id TEXT, OUT everything BOOLEAN,
  OUT held JSONB, OUT counted JSONB, OUT opening BIGINT, OUT movement_count BIGINT, OUT deferred JSONB)
RETURNS RECORD
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_amount BIGINT;
  v_debit_id TEXT;
  v_debit private.settlement_components;
  v_before private.settlement_components;
  v_last private.accounting_posting_intents;
  v_before_everything BOOLEAN;
  v_before_held JSONB := '[]';
  v_release UUID[] := '{}';
  v_later UUID[] := '{}';
  v_window RECORD;
BEGIN
  waits := '[]';
  held := '[]';
  counted := '[]';

  SELECT p.amount, p.balance_transaction_id INTO v_amount, v_debit_id
    FROM private.processor_payouts AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.settlement_account_id = p_account_id
     AND p.payout_id = p_payout_id
   ORDER BY p.revision DESC LIMIT 1;

  SELECT c.* INTO v_debit
    FROM private.settlement_components AS c
    JOIN private.settlement_accounts AS a ON a.id = c.settlement_account_id
   WHERE c.settlement_account_id = p_account_id
     AND c.component_id = v_debit_id
     AND a.complete_until > c.provider_created_at
   ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC
   LIMIT 1;

  IF NOT FOUND THEN
    reason := 'balance_not_read';
    RETURN;
  ELSIF (v_debit).amount <> -v_amount THEN
    reason := 'amount_differs';
    RETURN;
  END IF;

  IF p_last IS NOT NULL THEN
    after_payout_id := p_last ->> 'payout_id';
    v_before_everything := (p_last ->> 'everything')::BOOLEAN;
    v_before_held := private.accounting_shares_joined(p_last -> 'held', p_last -> 'deferred', -1);
  ELSE
    SELECT i.* INTO v_last
      FROM private.accounting_payout_balances AS b
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = b.tenant_id AND i.id = b.payout_intent_id
     WHERE b.tenant_id = p_tenant_id
       AND b.settlement_account_id = p_account_id
       AND CASE WHEN p_own_intent_id IS NULL THEN NOT EXISTS (
             SELECT 1 FROM private.accounting_payout_balances AS n
              WHERE n.tenant_id = b.tenant_id
                AND n.settlement_account_id = b.settlement_account_id
                AND n.after_intent_id = b.payout_intent_id)
           ELSE b.payout_intent_id = (
             SELECT o.after_intent_id FROM private.accounting_payout_balances AS o
              WHERE o.tenant_id = p_tenant_id AND o.payout_intent_id = p_own_intent_id) END;

    IF FOUND THEN
      after_payout_id := v_last.payout_id;
      v_before_everything := (private.accounting_payout_balance_text(v_last)
        ->> 'everything')::BOOLEAN;
      v_before_held := private.accounting_shares_joined(
        private.accounting_payout_balance_text(v_last) -> 'held',
        private.accounting_payout_balance_text(v_last) -> 'deferred', -1);
    END IF;
  END IF;

  IF after_payout_id IS NOT NULL THEN
    SELECT c.* INTO STRICT v_before
      FROM private.processor_payouts AS p
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = p.settlement_account_id
       AND c.component_id = p.balance_transaction_id
     WHERE p.settlement_account_id = p_account_id
       AND p.payout_id = after_payout_id
       AND (c.recorded_at >= (
         SELECT b.read_at FROM private.accounting_payout_balances AS b
          WHERE b.tenant_id = p_tenant_id AND b.payout_intent_id = (v_last).id)) IS NOT TRUE
     ORDER BY p.revision DESC, (c.from_balance IS TRUE) DESC, c.revision DESC
     LIMIT 1;
  END IF;

  IF p_own_intent_id IS NOT NULL THEN
    SELECT pg_catalog.array_agg(g.posting_intent_id),
           pg_catalog.array_agg(g.posting_intent_id) FILTER (WHERE g.ordinal >= o.ordinal)
      INTO v_release, v_later
      FROM private.accounting_release_gifts AS o
      JOIN private.accounting_release_gifts AS g
        ON g.tenant_id = o.tenant_id AND g.release_id = o.release_id
     WHERE o.tenant_id = p_tenant_id AND o.posting_intent_id = p_own_intent_id;
  END IF;

  FOREACH everything IN ARRAY ARRAY[FALSE, TRUE] LOOP
    -- When the debit takes exactly the balance with the later corrections and only then,
    -- the processor had already taken them. Require those entries before releasing it.
    FOR attempt IN 1..2 LOOP
      SELECT * INTO v_window
        FROM private.accounting_payout_window(
          p_tenant_id, p_legal_entity_id, p_opening_date, v_debit, everything, v_before,
          v_before_everything, v_release, v_later, p_booked || pg_catalog.jsonb_build_object(
            'took_all', COALESCE(p_last -> 'took_all', '[]'::JSONB),
            'latest', CASE WHEN attempt = 2 THEN TRUE END),
          COALESCE(p_last -> 'counted', '[]'::JSONB));
      deferred := v_window.deferred;
      held := private.accounting_shares_joined(
        private.accounting_shares_joined(v_before_held, v_window.held, 1), deferred, 1);
      EXIT WHEN attempt = 2 OR v_window.later_change IS NULL
        OR v_amount <> private.accounting_shares_total(held)
                        + COALESCE(v_window.opening, 0) + v_window.later_change;
    END LOOP;
    waits := v_window.waits;
    counted := v_window.counted;
    opening := v_window.opening;
    movement_count := v_window.movement_count;

    EXIT WHEN waits <> '[]'::JSONB
      OR v_amount <= private.accounting_shares_total(held) + COALESCE(opening, 0);
  END LOOP;

  reason := CASE WHEN waits <> '[]'::JSONB THEN 'movements_waiting' END;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_balance(UUID, UUID, UUID, TEXT, DATE, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_balance(UUID, UUID, UUID, TEXT, DATE, UUID, JSONB, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_balance(UUID, UUID, UUID, TEXT, DATE, UUID, JSONB, JSONB) IS
  'What each Fund had at the processor when a payout left that names no gifts, without the part that the opening balances hold (opening), and which facts that counts for the first time. reason says why nobody can tell yet. p_own_intent_id is the payout''s own intent once it is stored; p_booked and p_last are what the same release booked before it (AL-3702).';

CREATE FUNCTION private.accounting_payout_balance_holds(
  p_intent private.accounting_posting_intents, p_amount BIGINT, p_everything BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH told AS MATERIALIZED (
    SELECT private.accounting_payout_balance_text(p_intent) AS balance
  ), own AS MATERIALIZED (
    SELECT b.settlement_account_id, b.after_intent_id
      FROM private.accounting_payout_balances AS b
     WHERE b.tenant_id = (p_intent).tenant_id AND b.payout_intent_id = (p_intent).id
  ), before AS MATERIALIZED (
    SELECT i.source_fact_id, private.accounting_shares_joined(
             private.accounting_payout_balance_text(i) -> 'held',
             private.accounting_payout_balance_text(i) -> 'deferred', -1) AS held
      FROM own AS o
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = (p_intent).tenant_id AND i.id = o.after_intent_id
  ), counted AS MATERIALIZED (
    SELECT c.component_id, c.posting_intent_id,
           COALESCE(i.source_fact_id, i.posted_gift_id) AS fact_id
      FROM private.accounting_payout_counted AS c
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = c.tenant_id AND i.id = c.posting_intent_id
     WHERE c.tenant_id = (p_intent).tenant_id AND c.payout_intent_id = (p_intent).id
  ), fact AS (
    SELECT c.posting_intent_id FROM counted AS c
    UNION ALL
    -- What a payout with a list took goes with it, unless it is named by itself.
    SELECT s.posting_intent_id
      FROM counted AS c
      JOIN private.accounting_payout_sources AS s
        ON s.tenant_id = (p_intent).tenant_id AND s.payout_intent_id = c.posting_intent_id
     WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_payout_counted AS k
        WHERE k.tenant_id = s.tenant_id AND k.posting_intent_id = s.posting_intent_id)
  ), moved AS (
    SELECT l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM fact AS f
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = (p_intent).tenant_id
       AND l.posting_intent_id = f.posting_intent_id
       AND l.account_role = 'processor_clearing'
    UNION ALL
    -- So does what it took of the opening balances.
    SELECT (o.share ->> 'fund_id')::UUID, (o.share ->> 'amount')::BIGINT
      FROM counted AS c
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = (p_intent).tenant_id AND i.id = c.posting_intent_id
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
       private.accounting_payout_from_the_opening(i)) AS o(share)
     WHERE private.accounting_payout_balance_text(i) IS NULL
  ), gained AS (
    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('fund_id', f.fund_id, 'amount', f.amount)),
             '[]'::JSONB) AS shares
      FROM (
        SELECT m.fund_id, pg_catalog.sum(m.amount) AS amount FROM moved AS m GROUP BY m.fund_id
      ) AS f
  )
  SELECT CASE WHEN t.balance IS NULL OR NOT EXISTS (SELECT 1 FROM own)
    THEN t.balance IS NULL AND NOT EXISTS (SELECT 1 FROM own)
      AND ((p_intent).source_event <> 'payout_left'
        OR pg_catalog.num_nonnulls(
             (p_intent).snapshot_revision, (p_intent).payout_intent_id) = 1)
    ELSE (
      (SELECT o.settlement_account_id FROM own AS o) = (p_intent).settlement_account_id
      AND (t.balance ->> 'after')::UUID IS NOT DISTINCT FROM (SELECT b.source_fact_id FROM before AS b)
      AND private.accounting_shares_joined(t.balance -> 'held', t.balance -> 'deferred', -1)
          = private.accounting_shares_joined(
            private.accounting_shares_joined(
              COALESCE((SELECT b.held FROM before AS b), '[]'::JSONB), g.shares, 1),
            COALESCE(t.balance -> 'opening', '[]'::JSONB), 1)
      AND (t.balance ->> 'facts', t.balance ->> 'sha256') = (
        SELECT pg_catalog.count(*)::TEXT, private.accounting_payout_counted_sha256(
                 COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c)), '[]'::JSONB))
          FROM counted AS c)
      AND (private.accounting_payout_shares((p_intent).tenant_id, (p_intent).id),
           t.balance ->> 'rule') = (
        SELECT s.shares, s.rule
          FROM private.accounting_balance_shares(
            t.balance -> 'held', p_amount, p_everything) AS s)
    ) IS TRUE END
    FROM told AS t CROSS JOIN gained AS g;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_balance_holds(private.accounting_posting_intents, BIGINT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_balance_holds(private.accounting_posting_intents, BIGINT, BOOLEAN) IS
  'Whether a booked payout that names no gifts still has the shares that follow from the balance of the one before it and from the facts it counted, for the check of the books after a restore. TRUE for every other step (AL-3702).';

-- As above: each function changes in the named places only.
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('private.accounting_opening_rest(uuid,uuid,bigint,text,uuid)', 1,
       $old$    SELECT i.id
      FROM private.accounting_posting_intents AS i$old$,
       $new$    SELECT i AS intent
      FROM private.accounting_posting_intents AS i$new$),
      ('private.accounting_opening_rest(uuid,uuid,bigint,text,uuid)', 2,
       $old$    -- What a step moved on, less what of it other entries had brought.
    SELECT l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM taker AS t
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posting_intent_id = t.id AND l.ordinal % 2 = 1
    UNION ALL
    SELECT l.fund_id, COALESCE(l.credit_amount, -l.debit_amount)
      FROM taker AS t
      JOIN private.accounting_payout_sources AS s
        ON s.tenant_id = p_tenant_id AND s.payout_intent_id = t.id
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posting_intent_id = s.posting_intent_id
       AND l.account_role = 'processor_clearing'
$old$,
       $new$    SELECT (o.share ->> 'fund_id')::UUID AS fund_id, (o.share ->> 'amount')::BIGINT AS amount
      FROM taker AS t
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
       private.accounting_payout_from_the_opening(t.intent)) AS o(share)
$new$),
      ('private.accounting_payout_content(jsonb)', 1,
       $old$        'from_the_opening', p_facts -> 'from_the_opening')),
$old$,
       $new$        'from_the_opening', p_facts -> 'from_the_opening',
        'balance', p_facts -> 'balance')),
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $old$  v_detail RECORD;
$old$,
       $new$  v_detail RECORD;
  v_balance RECORD;
  v_by_balance BOOLEAN;
  v_after_payout_id TEXT;
  v_held JSONB;
  v_split RECORD;
  v_balance_facts JSONB;
  v_counted JSONB;
  v_lasts JSONB := '{}';
  v_used JSONB := '{}';
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 2,
       $old$    v_opening_amount := NULL;
    v_date$old$,
       $new$    v_opening_amount := NULL;
    v_by_balance := FALSE;
    v_after_payout_id := NULL;
    v_held := NULL;
    v_balance_facts := NULL;
    v_counted := '[]';
    v_date$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 3,
       $old$        IF v_exact.state <> 'exact' THEN
$old$,
       $new$        IF private.accounting_payout_goes_by_balance(
             v_step.settlement_account_id, v_step.payout_id, v_exact.state,
             v_exact.snapshot_revision) THEN
          -- Its list can't say whose money it is, so it is shared by what each Fund had at the
          -- processor.
          SELECT * INTO v_balance
            FROM private.accounting_payout_balance(
              p_tenant_id, p_legal_entity_id, v_step.settlement_account_id, v_step.payout_id,
              opening_date, NULL,
              v_lefts || pg_catalog.jsonb_build_object('from_the_opening', v_used),
              v_lasts -> v_step.settlement_account_id::TEXT);
          v_by_balance := TRUE;
          v_after_payout_id := v_balance.after_payout_id;
          v_reason := v_balance.reason;
          v_waits := v_balance.waits;
          v_shares := v_balance.held;
          v_counted := v_balance.counted;
          v_opening_role := v_from_role;
          v_opening_amount := v_balance.opening;
        ELSIF v_exact.state <> 'exact' THEN
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 4,
       $old$        v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
      END IF;
    END IF;
$old$,
       $new$        v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
      END IF;
    END IF;

    IF v_by_balance AND v_reason IS NULL THEN
      v_held := v_shares;
      SELECT * INTO v_split
        FROM private.accounting_balance_shares(
          v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard');
      v_shares := COALESCE(v_split.shares, '[]'::JSONB);
      v_reason := CASE WHEN v_split.rule IS NULL THEN 'balance_differs' END;
      v_balance_facts := pg_catalog.jsonb_build_object(
        'after', CASE WHEN v_after_payout_id IS NOT NULL THEN
          private.accounting_payout_fact_id(
            v_step.settlement_account_id, v_after_payout_id, 'payout_left') END,
        'movements', v_balance.movement_count,
        'facts', pg_catalog.jsonb_array_length(v_counted),
        'sha256', private.accounting_payout_counted_sha256(v_counted),
        'held', v_held,
        'opening', CASE WHEN v_opening_amount IS NOT NULL THEN v_part END,
        'everything', v_balance.everything,
        'rule', v_split.rule) || CASE WHEN v_balance.deferred <> '[]'::JSONB
          THEN pg_catalog.jsonb_build_object('deferred', v_balance.deferred) ELSE '{}'::JSONB END;
    END IF;
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 5,
       $old$    SELECT g.*, p.amount, p.status,$old$,
       $new$    SELECT g.*, p.automatic, p.method, p.amount, p.status,$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 6,
       $old$      'from_the_opening', v_opening_amount,
      'bank', v_bank_facts,
$old$,
       $new$      'from_the_opening', v_opening_amount,
      'balance', v_balance_facts,
      'bank', v_bank_facts,
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 7,
       $old$      'from_the_opening', v_opening_amount,
      'reverses_payout_id',$old$,
       $new$      'from_the_opening', v_opening_amount,
      'by_balance', CASE WHEN v_by_balance THEN pg_catalog.jsonb_build_object(
        'held', CASE WHEN v_held IS NOT NULL THEN private.accounting_shares_total(v_held) END,
        'rule', v_balance_facts -> 'rule') END,
      'reverses_payout_id',$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 8,
       $old$      IF v_step.event = 'payout_left' THEN
        v_lefts :=$old$,
       $new$      IF v_by_balance THEN
        v_lasts := v_lasts || pg_catalog.jsonb_build_object(
          v_step.settlement_account_id::TEXT, pg_catalog.jsonb_build_object(
            'payout_id', v_step.payout_id,
            'everything', v_balance.everything,
            'held', v_held,
            'deferred', v_balance.deferred,
            -- Those that took money that was still to come, so that none of it counts again.
            'took_all', COALESCE(
                v_lasts #> ARRAY[v_step.settlement_account_id::TEXT, 'took_all'], '[]'::JSONB)
              || CASE WHEN v_balance.everything THEN pg_catalog.to_jsonb(v_step.payout_id)
                   ELSE '[]'::JSONB END,
            'counted', COALESCE(
                v_lasts #> ARRAY[v_step.settlement_account_id::TEXT, 'counted'], '[]'::JSONB)
              || COALESCE((
                SELECT pg_catalog.jsonb_agg(c.fact -> 'fact_id')
                  FROM pg_catalog.jsonb_array_elements(v_counted) AS c(fact)), '[]'::JSONB)));
      ELSIF v_step.event = 'payout_left' AND v_opening_amount IS NOT NULL THEN
        v_used := v_used || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_part);
      END IF;

      IF v_step.event = 'payout_returned' THEN
        v_lefts := v_lefts || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_shares);
      END IF;

      IF v_step.event = 'payout_left' THEN
        v_lefts :=$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 9,
       $old$        'sources', v_sources,
        'intent', v_text.intent,$old$,
       $new$        'sources', v_sources,
        'by_balance', v_by_balance,
        'after_payout_id', v_after_payout_id,
        'counted', v_counted,
        'intent', v_text.intent,$new$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 1,
       $old$      posting_intent_id UUID, component_id TEXT);

  RETURN$old$,
       $new$      posting_intent_id UUID, component_id TEXT);

  IF (p_step ->> 'by_balance')::BOOLEAN THEN
    INSERT INTO private.accounting_payout_balances (
      tenant_id, payout_intent_id, settlement_account_id, after_intent_id
    )
    VALUES (
      p_tenant_id, v_stored.id, v_stored.settlement_account_id,
      private.accounting_payout_first_step(
        p_tenant_id, v_stored.settlement_account_id, p_step ->> 'after_payout_id'));

    -- Another payout that the same release booked has its ID only by now.
    INSERT INTO private.accounting_payout_counted (
      tenant_id, payout_intent_id, posting_intent_id, component_id
    )
    SELECT p_tenant_id, v_stored.id, COALESCE(c.posting_intent_id, (
             SELECT i.id FROM private.accounting_posting_intents AS i
              WHERE i.tenant_id = p_tenant_id
                AND i.settlement_account_id = v_stored.settlement_account_id
                AND i.payout_id IS NOT NULL
                AND i.source_fact_id = c.fact_id)), c.component_id
      FROM pg_catalog.jsonb_to_recordset(p_step -> 'counted') AS c(
        posting_intent_id UUID, fact_id UUID, component_id TEXT);
  END IF;

  RETURN$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 1,
       $old$  v_detail RECORD;
$old$,
       $new$  v_detail RECORD;
  v_balance RECORD;
  v_by_balance BOOLEAN := FALSE;
  v_split RECORD;
  v_balance_facts JSONB;
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 2,
       $old$      v_step_holds := v_step_holds AND v_follows.id IS NOT NULL;
    ELSE
$old$,
       $new$      v_step_holds := v_step_holds AND v_follows.id IS NOT NULL;
    ELSIF (p_intent).snapshot_revision IS NULL THEN
      PERFORM pg_catalog.set_config(
        'app.current_tenant_id', (p_intent).tenant_id::TEXT, TRUE);
      SELECT * INTO v_balance
        FROM private.accounting_payout_balance(
          (p_intent).tenant_id, (p_intent).legal_entity_id, (p_intent).settlement_account_id,
          (p_intent).payout_id, v_books.opening_date, (p_intent).id, '{}', NULL);
      PERFORM pg_catalog.set_config('app.current_tenant_id', v_entered, TRUE);
      v_by_balance := TRUE;
      v_shares := v_balance.held;
      v_opening_role := v_from_role;
      v_opening_amount := v_balance.opening;
      v_step_holds := v_step_holds
        AND v_balance.reason IS NULL
        AND (
          SELECT private.accounting_payout_goes_by_balance(
                   (p_intent).settlement_account_id, (p_intent).payout_id, s.state,
                   s.snapshot_revision)
            FROM private.settlement_exact_snapshot(
                   (p_intent).settlement_account_id, (p_intent).payout_id) AS s)
        AND EXISTS (
          SELECT 1 FROM private.accounting_payout_balances AS b
           WHERE b.tenant_id = (p_intent).tenant_id
             AND b.payout_intent_id = (p_intent).id
             AND b.settlement_account_id = (p_intent).settlement_account_id)
        AND v_balance.counted = (
          SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'component_id', c.component_id,
                     'fact_id', COALESCE(i.source_fact_id, i.posted_gift_id),
                     'posting_intent_id', c.posting_intent_id)
                   ORDER BY COALESCE(i.source_fact_id, i.posted_gift_id)), '[]'::JSONB)
            FROM private.accounting_payout_counted AS c
            JOIN private.accounting_posting_intents AS i
              ON i.tenant_id = c.tenant_id AND i.id = c.posting_intent_id
           WHERE c.tenant_id = (p_intent).tenant_id
             AND c.payout_intent_id = (p_intent).id);
    ELSE
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 3,
       $old$    v_step_holds := v_step_holds AND v_part IS NOT NULL;
  END IF;
$old$,
       $new$    v_step_holds := v_step_holds AND v_part IS NOT NULL;
  END IF;

  IF v_by_balance THEN
    SELECT * INTO v_split
      FROM private.accounting_balance_shares(
        v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard');
    v_balance_facts := pg_catalog.jsonb_build_object(
      'after', CASE WHEN v_balance.after_payout_id IS NOT NULL THEN
        private.accounting_payout_fact_id(
          (p_intent).settlement_account_id, v_balance.after_payout_id, 'payout_left') END,
      'movements', v_balance.movement_count,
      'facts', pg_catalog.jsonb_array_length(v_balance.counted),
      'sha256', private.accounting_payout_counted_sha256(v_balance.counted),
      'held', v_shares,
      'opening', CASE WHEN v_opening_amount IS NOT NULL THEN v_part END,
      'everything', v_balance.everything,
      'rule', v_split.rule) || CASE WHEN v_balance.deferred <> '[]'::JSONB
          THEN pg_catalog.jsonb_build_object('deferred', v_balance.deferred) ELSE '{}'::JSONB END;
    v_shares := COALESCE(v_split.shares, '[]'::JSONB);
  END IF;
$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 4,
       $old$      'from_the_opening', v_opening_amount,
      'bank', v_bank_facts,
$old$,
       $new$      'from_the_opening', v_opening_amount,
      'balance', v_balance_facts,
      'bank', v_bank_facts,
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $old$                SELECT CASE WHEN s.state = 'differs' THEN p.amount - p.listed END
$old$,
       $new$                SELECT CASE WHEN s.state = 'differs'
                         AND NOT private.accounting_payout_goes_by_balance(
                               p.account_id, p.id, s.state, s.snapshot_revision)
                         THEN p.amount - p.listed END
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 2,
       $old$                        SELECT pg_catalog.jsonb_build_object('state', o.state)
$old$,
       $new$                        SELECT pg_catalog.jsonb_build_object('state', CASE
                                 WHEN private.accounting_payout_goes_by_balance(
                                        s.account_id, s.id, o.state, o.snapshot_revision)
                                   THEN 'not_attributable' ELSE o.state END)
$new$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 1,
       $old$             (p_intent).tenant_id, (p_intent).payout_intent_id)) AS s(share)
$old$,
       $new$             (p_intent).tenant_id, (p_intent).payout_intent_id)) AS s(share)
    UNION ALL
    -- Of a payout that was shared from a balance, its text says what the opening held.
    SELECT l.fund_id, l.amount
      FROM line AS l
     WHERE l.ordinal % 2 = 1 AND private.accounting_payout_balance_text(p_intent) IS NOT NULL
    UNION ALL
    SELECT (o.share ->> 'fund_id')::UUID, -(o.share ->> 'amount')::BIGINT
      FROM pg_catalog.jsonb_array_elements(
             private.accounting_payout_balance_text(p_intent) -> 'opening') AS o(share)
$new$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 2,
       $old$           AND ((p_intent).payout_intent_id IS NULL
$old$,
       $new$           AND private.accounting_payout_balance_holds(
                 p_intent, p.amount, p.automatic AND p.method = 'standard')
           AND ((p_intent).payout_intent_id IS NULL
$new$),
      ('private.native_book_guards()', 1,
       $old$    ('accounting_payout_sources', 'unique_key', 'accounting_payout_sources_pkey', NULL),
$old$,
       $new$    ('accounting_payout_sources', 'unique_key', 'accounting_payout_sources_pkey', NULL),
    ('accounting_payout_balances', 'trigger', 'accounting_payout_balances_closed', 'accounting_payout_balance_closed'),
    ('accounting_payout_balances', 'trigger', 'accounting_payout_balances_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_balances', 'trigger', 'accounting_payout_balances_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_account_fk', NULL),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_after_fk', NULL),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_payout_fk', NULL),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_tenant_id_fkey', NULL),
    ('accounting_payout_balances', 'unique_key', 'accounting_payout_balances_account_key', NULL),
    ('accounting_payout_balances', 'unique_key', 'accounting_payout_balances_after_key', NULL),
    ('accounting_payout_balances', 'unique_key', 'accounting_payout_balances_pkey', NULL),
    ('accounting_payout_counted', 'trigger', 'accounting_payout_counted_closed', 'accounting_payout_counted_closed'),
    ('accounting_payout_counted', 'trigger', 'accounting_payout_counted_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_counted', 'trigger', 'accounting_payout_counted_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_counted', 'foreign_key', 'accounting_payout_counted_intent_fk', NULL),
    ('accounting_payout_counted', 'foreign_key', 'accounting_payout_counted_payout_fk', NULL),
    ('accounting_payout_counted', 'foreign_key', 'accounting_payout_counted_tenant_id_fkey', NULL),
    ('accounting_payout_counted', 'unique_key', 'accounting_payout_counted_pkey', NULL),
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

COMMIT;
