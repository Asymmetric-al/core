-- LOCK-REVIEWED: issue=AL-3702 Only functions are added or changed. No table is touched and no row is read by the file itself.
-- AL-3702 for books in Asym (native fund accounting): the auditor's export of a closed year,
-- with the same bytes each time (task 9.3; design.md, decision 11).
--
-- 1. private.accounting_close_content keeps, for every Fund that doesn't stand for one worker,
--    its code beside its name, and for every Fund its kind, its restriction class and whether
--    it is active. Giving keeps only what a Fund is today, so what changed in a year shows in
--    the difference between two closes.
-- 2. The close that ends a year also keeps a "year" part, made by private.accounting_year_record
--    in the same transaction: whatever else the export shows that Core keeps only as it is
--    today (names of the entity, of the staff who acted and of files), and which versions of
--    what is only ever added to were in force (accounts, policies, donor terms, bank
--    statements, decisions about late bank evidence, entries of a later year that correct or
--    return one of this year). It is a list and not a time of day, because an act can start
--    before the close and commit after it. A bank file that was withdrawn or replaced before
--    the close is no evidence and isn't in the list, unless a decision about late bank
--    evidence names one of its rows. The close now writes its own decisions about such
--    evidence before its record and not after it, so the record holds them like all others.
-- 3. private.accounting_year_rows makes every list of the export, one row for each row of a
--    file or for what belongs to it, with the people that row names. The record takes the people
--    it keeps from those same rows and from private.accounting_entry_people, so that it holds a
--    name only when a file of that year shows it. The service holds the lists of accounts,
--    Funds, the changes of both, restrictions, regions, figures, periods, policies, bank
--    statements, files and people whole, because its checks before the first byte and the
--    names in the files need them, and takes page by page what grows with the work: entries,
--    their lines, open bank items and decisions about bank evidence.
-- 4. public.read_accounting_year_export reads one closed year in parts: its dates, each list
--    in pages of 5000, and by key the entries, their lines and what was open in the bank
--    statements. Every part names the hard close it stands on, so that a year that is reopened
--    in between answers export_changed. The part "standing" holds nothing: it answers whether
--    this person may still have the year and whether that close still stands. A year that isn't
--    closed answers with the months that are missing. Everything comes from rows that can't
--    change while that close stands, or from its record. The permission is asked for again
--    after the wait for the lock of the books, because it can end in between.
-- 5. A Fund that stood for one worker at any time from the first day of the year to its close
--    has no name and no code in the answer, and its lines say "withheld" for the region. The
--    totals by region are for the whole entity and hold every amount.
-- 6. The words of a donor's restriction are withheld by restriction and not by Fund. When a
--    restriction was ever in a Fund that ever stood for one worker, up to the end of the year,
--    or its terms or its opening line come from one, its purpose says "withheld" in every Fund
--    that holds it. The key of a restriction stays the same when money moves
--    (private.native_moved_restriction), so the close lists those keys once. Such a key can
--    hold the digest of the words, and the words of a Fund start with its name and are public,
--    so the digest would confirm a guess. In its place the export names the first line of the
--    books with that restriction, which stays the same in every Fund and every later year.
-- 7. A fee that falls names every rise of the same fee since the books last held nothing for
--    it, in the order of booking. No amounts are matched, because nobody says which rise the
--    processor gives back.
-- 8. tenant_guard.record_export_audit takes the action accounting_year_exported, for a person
--    with accounting.view.
--
-- A year closed before this file has no "year" part. It answers names_not_kept until its last
-- month is closed again. No organization keeps books in Asym yet, so there is none.
--
-- Locks. None but those of the functions' own rows in the catalogue.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops with 42723 (function
-- already exists) and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('public.read_accounting_year_export(uuid,uuid,date,bigint,text,uuid,integer)') IS NOT NULL;
-- Down: rollback_20270358100800_al3702_auditor_export.sql. Closes keep the year they hold.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_year_rows(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_sequence BIGINT,
  p_record JSONB,
  p_list TEXT
)
RETURNS TABLE(place BIGINT, people UUID[], said JSONB)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET timezone = 'UTC'
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
DECLARE
  v_year CONSTANT JSONB := p_record -> 'year';
  v_starts_on CONSTANT DATE := v_year ->> 'starts_on';
  v_ends_on CONSTANT DATE := v_year ->> 'ends_on';
  v_next_start CONSTANT DATE := v_ends_on + 1;
  v_starts_at CONSTANT TIMESTAMPTZ :=
    v_starts_on::TIMESTAMP AT TIME ZONE (v_year ->> 'time_zone');
  v_single CONSTANT UUID[] := ARRAY(
    SELECT f.id::UUID
      FROM pg_catalog.jsonb_array_elements_text(v_year -> 'one_worker_funds') AS f(id));
BEGIN
  CASE p_list
  WHEN 'people' THEN
    RETURN QUERY
    SELECT p.place, NULL::UUID[], p.item
      FROM pg_catalog.jsonb_array_elements(v_year -> 'people') WITH ORDINALITY AS p(item, place);

  WHEN 'accounts' THEN
    RETURN QUERY
    SELECT a.place, NULL::UUID[],
           a.item || pg_catalog.jsonb_build_object('retired_at', k.retired_at)
      FROM pg_catalog.jsonb_array_elements(p_record -> 'accounts')
             WITH ORDINALITY AS a(item, place)
      LEFT JOIN pg_catalog.jsonb_to_recordset(v_year -> 'accounts')
             AS k(account_id UUID, retired_at TIMESTAMPTZ)
        ON k.account_id = (a.item ->> 'account_id')::UUID;

  WHEN 'account_changes' THEN
    -- The command that retires an account says no number, name or role: they are the ones that
    -- the close keeps for it.
    RETURN QUERY
    SELECT pg_catalog.row_number() OVER (ORDER BY c.account_id, c.revision),
           ARRAY[c.applied_by],
           pg_catalog.jsonb_build_object(
             'account_id', c.account_id, 'revision', c.revision, 'action', c.action,
             'number', COALESCE(c.number, f.number), 'name', COALESCE(c.name, f.name),
             'role', COALESCE(c.account_role, f.role),
             'reason', c.reason, 'applied_at', c.applied_at, 'applied_by', c.applied_by)
      FROM pg_catalog.jsonb_to_recordset(v_year -> 'accounts')
             AS k(account_id UUID, revision BIGINT)
      JOIN private.accounting_account_commands AS c
        ON c.tenant_id = p_tenant_id
       AND c.account_id = k.account_id
       AND c.revision <= k.revision
       AND c.applied_at >= v_starts_at
      LEFT JOIN pg_catalog.jsonb_to_recordset(p_record -> 'accounts')
             AS f(account_id UUID, number TEXT, name TEXT, role TEXT)
        ON f.account_id = c.account_id;

  WHEN 'funds' THEN
    RETURN QUERY
    SELECT f.place, NULL::UUID[],
           CASE WHEN (f.item ->> 'fund_id')::UUID = ANY (v_single)
             THEN f.item || '{"one_worker": true, "name": null, "code": null}'::JSONB
             ELSE f.item END
      FROM pg_catalog.jsonb_array_elements(p_record -> 'funds')
             WITH ORDINALITY AS f(item, place);

  WHEN 'fund_changes' THEN
    RETURN QUERY
    WITH standing AS (
      SELECT DISTINCT ON (k.period_start) k.period_start, k.content::JSONB -> 'funds' AS funds
        FROM private.accounting_closes AS k
       WHERE k.tenant_id = p_tenant_id
         AND k.legal_entity_id = p_legal_entity_id
         AND k.native_preparation = p_native_preparation
         AND k.period_start BETWEEN (v_starts_on - INTERVAL '1 month')::DATE AND v_ends_on
         AND k.sequence <= p_sequence
       ORDER BY k.period_start, k.sequence DESC
    ), fund AS (
      SELECT s.period_start, (f.item ->> 'fund_id')::UUID AS fund_id,
             CASE WHEN (f.item ->> 'fund_id')::UUID = ANY (v_single)
               THEN f.item - ARRAY['fund_id', 'name', 'code'] ELSE f.item - 'fund_id' END AS seen,
             s.period_start = pg_catalog.min(s.period_start) OVER () AS first
        FROM standing AS s
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s.funds) AS f(item)
    )
    SELECT pg_catalog.row_number() OVER (ORDER BY c.period_start, c.fund_id), NULL::UUID[],
           pg_catalog.jsonb_build_object(
             'period_start', c.period_start, 'fund_id', c.fund_id,
             'before', c.before, 'after', c.seen)
      FROM (
        SELECT f.*, pg_catalog.lag(f.seen) OVER (
                 PARTITION BY f.fund_id ORDER BY f.period_start) AS before
          FROM fund AS f
      ) AS c
     WHERE NOT c.first AND c.seen IS DISTINCT FROM c.before;

  WHEN 'restrictions' THEN
    RETURN QUERY
    WITH moved AS (
      SELECT l.fund_id, l.restriction_key,
             CASE
               WHEN e.entry_date < v_starts_on THEN 'before'
               WHEN e.origin = 'opening' THEN 'opened'
               WHEN l.account_role IN ('contribution_income', 'gift_in_kind_income', 'other_income')
                 THEN 'added'
               WHEN l.account_role = 'release_from_restriction' THEN 'released'
               WHEN l.account_role IN ('refund', 'dispute') THEN 'refunded'
               WHEN l.account_role = 'fund_transfer' THEN 'moved'
               ELSE 'other'
             END AS movement,
             COALESCE(l.credit_amount, -l.debit_amount) AS amount
        FROM private.accounting_entries AS e
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = p_tenant_id
         AND l.entry_id = e.id
         AND l.restriction_key IS NOT NULL
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND e.entry_date <= v_ends_on
    ), held AS (
      SELECT m.fund_id, m.restriction_key,
             COALESCE(pg_catalog.sum(m.amount) FILTER (WHERE m.movement = 'before'), 0) AS before,
             COALESCE(pg_catalog.sum(m.amount) FILTER (WHERE m.movement = 'opened'), 0) AS opened,
             COALESCE(pg_catalog.sum(m.amount) FILTER (WHERE m.movement = 'added'), 0) AS added,
             COALESCE(pg_catalog.sum(m.amount) FILTER (WHERE m.movement = 'released'), 0)
               AS released,
             COALESCE(pg_catalog.sum(m.amount) FILTER (WHERE m.movement = 'refunded'), 0)
               AS refunded,
             COALESCE(pg_catalog.sum(m.amount) FILTER (WHERE m.movement = 'moved'), 0) AS moved,
             COALESCE(pg_catalog.sum(m.amount) FILTER (WHERE m.movement = 'other'), 0) AS other
        FROM moved AS m
       GROUP BY m.fund_id, m.restriction_key
    )
    SELECT pg_catalog.row_number() OVER (ORDER BY h.fund_id, h.restriction_key COLLATE "C"),
           NULL::UUID[],
           pg_catalog.jsonb_build_object(
             'fund_id', h.fund_id,
             'restriction_key', COALESCE(t.shown_as, h.restriction_key),
             'terms_version', t.terms_version, 'ends_by', t.ends_by, 'ends_on', t.ends_on,
             'purpose', t.purpose, 'before', h.before, 'opened', h.opened, 'added', h.added,
             'released', h.released, 'refunded', h.refunded, 'moved', h.moved, 'other', h.other)
      FROM held AS h
      LEFT JOIN pg_catalog.jsonb_to_recordset(v_year -> 'restrictions')
             AS t(fund_id UUID, restriction_key TEXT, shown_as TEXT, terms_version BIGINT,
                  ends_by TEXT, ends_on DATE, purpose TEXT)
        ON t.fund_id = h.fund_id AND t.restriction_key = h.restriction_key;

  WHEN 'regions' THEN
    RETURN QUERY
    SELECT pg_catalog.row_number() OVER (ORDER BY g.region COLLATE "C"), NULL::UUID[],
           pg_catalog.jsonb_build_object(
             'region', g.region, 'debits', g.debits, 'credits', g.credits,
             'withheld_debits', g.withheld_debits, 'withheld_credits', g.withheld_credits)
      FROM (
        SELECT l.activity_region AS region,
               COALESCE(pg_catalog.sum(l.debit_amount) FILTER (WHERE l.fund_id = ANY (v_single)), 0) AS withheld_debits,
               COALESCE(pg_catalog.sum(l.credit_amount) FILTER (WHERE l.fund_id = ANY (v_single)), 0) AS withheld_credits,
               COALESCE(pg_catalog.sum(l.debit_amount), 0) AS debits,
               COALESCE(pg_catalog.sum(l.credit_amount), 0) AS credits
          FROM private.accounting_entries AS e
          JOIN private.accounting_entry_lines AS l
            ON l.tenant_id = p_tenant_id
           AND l.entry_id = e.id
           AND l.activity_region IS NOT NULL
         WHERE e.tenant_id = p_tenant_id
           AND e.legal_entity_id = p_legal_entity_id
           AND e.native_preparation = p_native_preparation
           AND e.entry_date BETWEEN v_starts_on AND v_ends_on
         GROUP BY l.activity_region
      ) AS g;

  WHEN 'figures', 'next_year' THEN
    -- The next year can hold entries already. Only what it starts with says something about
    -- this one.
    RETURN QUERY
    SELECT pg_catalog.row_number() OVER (
             ORDER BY f.item ->> 'account_id', f.item ->> 'fund_id',
                      f.item ->> 'donor_restriction' COLLATE "C",
                      f.item ->> 'expense_function' COLLATE "C" NULLS FIRST),
           NULL::UUID[],
           CASE p_list WHEN 'figures' THEN f.item
             ELSE f.item - ARRAY['debits', 'credits'] END
      FROM pg_catalog.jsonb_array_elements(
             private.accounting_report_figures(
               p_tenant_id, p_legal_entity_id, p_native_preparation,
               CASE p_list WHEN 'figures' THEN v_starts_on ELSE v_next_start END,
               CASE p_list WHEN 'figures'
                 THEN pg_catalog.date_trunc('month', v_ends_on::TIMESTAMP)::DATE
                 ELSE v_next_start END) -> 'figures') AS f(item)
     WHERE p_list = 'figures' OR (f.item ->> 'before')::NUMERIC <> 0;

  WHEN 'periods' THEN
    RETURN QUERY
    SELECT pg_catalog.row_number() OVER (ORDER BY c.sequence), ARRAY[c.changed_by],
           pg_catalog.jsonb_build_object(
             'sequence', c.sequence, 'period_start', c.period_start,
             'from_state', c.from_state, 'to_state', c.to_state, 'reason', c.reason,
             'changed_at', c.changed_at, 'changed_by', c.changed_by,
             'statements', COALESCE(k.content::JSONB -> 'statements', '[]'::JSONB),
             'cards_text', k.content::JSONB #> '{cards,text}',
             'entry_count', k.entry_count, 'entries_sha256', k.entries_sha256,
             'chain_sha256', k.chain_sha256, 'record_sha256', k.content_sha256)
      FROM private.accounting_period_changes AS c
      LEFT JOIN private.accounting_closes AS k
        ON k.tenant_id = p_tenant_id
       AND k.legal_entity_id = p_legal_entity_id
       AND k.native_preparation = p_native_preparation
       AND k.sequence = c.sequence
     WHERE c.tenant_id = p_tenant_id
       AND c.legal_entity_id = p_legal_entity_id
       AND c.native_preparation = p_native_preparation
       AND c.period_start BETWEEN v_starts_on AND v_ends_on
       AND c.sequence <= p_sequence;

  WHEN 'period_exceptions' THEN
    RETURN QUERY
    SELECT pg_catalog.row_number() OVER (ORDER BY k.sequence, x.place), NULL::UUID[],
           x.item || pg_catalog.jsonb_build_object(
             'sequence', k.sequence, 'period_start', k.period_start)
      FROM private.accounting_closes AS k
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
              COALESCE(k.content::JSONB -> 'exceptions', '[]'::JSONB))
              WITH ORDINALITY AS x(item, place)
     WHERE k.tenant_id = p_tenant_id
       AND k.legal_entity_id = p_legal_entity_id
       AND k.native_preparation = p_native_preparation
       AND k.period_start BETWEEN v_starts_on AND v_ends_on
       AND k.sequence <= p_sequence;

  WHEN 'opening' THEN
    RETURN QUERY
    SELECT 1::BIGINT, ARRAY[p.attested_by, d.decided_by],
           pg_catalog.jsonb_build_object(
             'attested_at', p.attested_at, 'attested_by', p.attested_by,
             'decided_at', d.decided_at, 'decided_by', d.decided_by, 'reason', d.reason,
             'lines', (
               SELECT COALESCE(pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'line', l.line, 'account_number', l.account,
                          'account_role', l.account_role, 'account_name', l.account_name,
                          'fund_id', l.fund_id, 'balance', l.balance,
                          'closing_balance', l.closing_balance, 'source', l.source,
                          'reason', l.reason,
                          'purpose', CASE
                            WHEN l.purpose IS NOT NULL
                                 AND v_year -> 'withheld_restrictions' ? ('opening:' || l.line)
                              THEN 'withheld' ELSE l.purpose END,
                          'ends_on', l.ends_on, 'perpetual', l.perpetual,
                          'gift_id', l.gift_id, 'gift_reference', l.gift_reference,
                          'file_id', l.file_id)
                        ORDER BY l.line), '[]'::JSONB)
                 FROM private.native_package_lines(p.content::JSONB -> 'answers') AS l))
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
       AND d.outcome = 'approved'
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
       AND (v_year ->> 'opening_date')::DATE BETWEEN v_starts_on AND v_ends_on;

  WHEN 'policies' THEN
    RETURN QUERY
    SELECT pg_catalog.row_number() OVER (ORDER BY v.source_family COLLATE "C", v.version),
           ARRAY[v.confirmed_by],
           pg_catalog.jsonb_build_object(
             'family', v.source_family, 'version', v.version,
             'effective_from', v.effective_from, 'confirmed_at', v.confirmed_at,
             'confirmed_by', v.confirmed_by, 'reason', v.reason,
             'content', v.content::JSONB)
      FROM pg_catalog.jsonb_to_recordset(v_year -> 'policies')
             AS k(family TEXT, version BIGINT)
      JOIN private.accounting_policy_versions AS v
        ON v.tenant_id = p_tenant_id
       AND v.legal_entity_id = p_legal_entity_id
       AND v.source_family = k.family
       AND v.version = k.version;

  WHEN 'statements' THEN
    RETURN QUERY
    SELECT k.place, ARRAY[v.recorded_by],
           pg_catalog.jsonb_build_object(
             'reconciliation_id', r.id, 'bank_account_id', r.bank_account_id,
             'label', b.label, 'account_id', r.account_id, 'number', r.number,
             'finished_at', v.recorded_at, 'finished_by', v.recorded_by,
             'reason', v.reason, 'record_sha256', v.content_sha256,
             'figures', v.content::JSONB - ARRAY['matches', 'open_list', 'opening_list',
                                                 'funds', 'refusals'])
      FROM pg_catalog.jsonb_array_elements(v_year -> 'statements')
             WITH ORDINALITY AS k(item, place)
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id
       AND r.id = (k.item ->> 'reconciliation_id')::UUID
      JOIN private.tenant_bank_accounts AS b
        ON b.tenant_id = p_tenant_id AND b.id = r.bank_account_id
      JOIN private.bank_reconciliation_events AS v
        ON v.tenant_id = p_tenant_id
       AND v.reconciliation_id = r.id
       AND v.sequence = (k.item ->> 'sequence')::INTEGER;

  WHEN 'bank_decisions' THEN
    -- One row for each row of the bank that a decision was about.
    RETURN QUERY
    SELECT pg_catalog.row_number() OVER (
             ORDER BY r.bank_account_id, r.number, x.sequence, n.bank_date,
                      c.change COLLATE "C", n.statement_id, n.row_number, n.observation_id),
           ARRAY[x.accepted_by],
           pg_catalog.jsonb_build_object(
             'reconciliation_id', r.id, 'bank_account_id', r.bank_account_id,
             'label', b.label, 'number', r.number, 'sequence', x.sequence,
             'change', c.change, 'statement_id', n.statement_id, 'row_number', n.row_number,
             'bank_date', n.bank_date,
             'amount', CASE n.direction
               WHEN 'money_in' THEN n.amount_minor ELSE -n.amount_minor END,
             'reason', x.reason, 'accepted_at', x.accepted_at, 'accepted_by', x.accepted_by)
      FROM pg_catalog.jsonb_to_recordset(v_year -> 'bank_decisions')
             AS k(reconciliation_id UUID, sequence INTEGER)
      JOIN private.bank_evidence_exceptions AS x
        ON x.tenant_id = p_tenant_id
       AND x.reconciliation_id = k.reconciliation_id
       AND x.sequence = k.sequence
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id AND r.id = x.reconciliation_id
      JOIN private.tenant_bank_accounts AS b
        ON b.tenant_id = p_tenant_id AND b.id = r.bank_account_id
     CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(x.changes)
             AS c(observation_id UUID, change TEXT)
      JOIN private.bank_evidence_observations AS n
        ON n.tenant_id = p_tenant_id AND n.observation_id = c.observation_id;

  WHEN 'files' THEN
    RETURN QUERY
    SELECT f.place, NULL::UUID[], f.item
      FROM pg_catalog.jsonb_array_elements(v_year -> 'files') WITH ORDINALITY AS f(item, place);
  END CASE;
END;
$$;

COMMENT ON FUNCTION private.accounting_year_rows(UUID, UUID, BIGINT, BIGINT, JSONB, TEXT) IS
  'The rows of one list of the auditor''s export of a closed year in a fixed order, each with the people it names, from rows that cannot change while the close stands and from the close''s record. The record takes the people it keeps from the same rows (AL-3702).';

ALTER FUNCTION private.accounting_year_rows(UUID, UUID, BIGINT, BIGINT, JSONB, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_year_rows(UUID, UUID, BIGINT, BIGINT, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_year_rows(UUID, UUID, BIGINT, BIGINT, JSONB, TEXT)
  TO tenant_guard;

CREATE FUNCTION private.accounting_entry_people(p_tenant_id UUID, p_entry_ids UUID[])
RETURNS TABLE(entry_id UUID, posted_by UUID, approved_by UUID, release_sequence BIGINT)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
BEGIN
  RETURN QUERY
  SELECT e.id, e.posted_by,
         CASE e.origin WHEN 'source_fact' THEN r.released_by WHEN 'opening' THEN d.decided_by END,
         r.sequence
    FROM pg_catalog.unnest(p_entry_ids) AS k(id)
    JOIN private.accounting_entries AS e
      ON e.tenant_id = p_tenant_id AND e.id = k.id
    LEFT JOIN private.accounting_native_decisions AS d
      ON e.origin = 'opening'
     AND d.tenant_id = p_tenant_id
     AND d.legal_entity_id = e.legal_entity_id
     AND d.preparation = e.native_preparation
     AND d.outcome = 'approved'
    LEFT JOIN private.accounting_release_gifts AS m
      ON m.tenant_id = p_tenant_id AND m.posting_intent_id = e.posting_intent_id
    LEFT JOIN private.accounting_releases AS r
      ON r.tenant_id = p_tenant_id AND r.id = m.release_id;
END;
$$;

COMMENT ON FUNCTION private.accounting_entry_people(UUID, UUID[]) IS
  'Who posted each of these entries and who released or approved it, for the auditor''s export and for the names that a close keeps for it (AL-3702).';

ALTER FUNCTION private.accounting_entry_people(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_entry_people(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_entry_people(UUID, UUID[]) TO tenant_guard;

CREATE FUNCTION private.accounting_entry_returns(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_entry_ids UUID[]
)
RETURNS TABLE(entry_id UUID, returns_entry_id UUID)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
BEGIN
  RETURN QUERY
  -- LATERAL with an order or a limit keeps each step a lookup by its key. In a book that the
  -- statistics don't know yet, the planner would compare every entry with every other one.
  WITH asked AS MATERIALIZED (
    SELECT i.id, i.settlement_account_id, i.component_id, i.payout_id
      FROM pg_catalog.unnest(p_entry_ids) AS k(id)
      JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id AND e.id = k.id
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = e.posting_intent_id
  ), candidate AS (
    SELECT a.id FROM asked AS a
    UNION
    SELECT i.id
      FROM asked AS a
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.returns_intent_id = a.id
    UNION
    SELECT i.id
      FROM asked AS a
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.payout_intent_id = a.id
    UNION
    SELECT i.id
      FROM (
        SELECT DISTINCT a.settlement_account_id FROM asked AS a WHERE a.payout_id IS NOT NULL
      ) AS s
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = s.settlement_account_id
       AND i.payout_id IS NOT NULL
       AND i.source_event = 'payout_left'
       AND i.payout_by_hand
  ), movement AS (
    -- The processor can give a fee back as a movement of its own. These are the movements of
    -- the same dispute or payment as an asked one. The next step decides which share a fee.
    SELECT a.settlement_account_id, a.component_id
      FROM asked AS a
     WHERE a.component_id IS NOT NULL
    UNION
    SELECT a.settlement_account_id, o.component_id
      FROM asked AS a
     CROSS JOIN LATERAL (
       SELECT c.source_id, c.payment_intent_id
         FROM private.settlement_components AS c
        WHERE c.settlement_account_id = a.settlement_account_id
          AND c.component_id = a.component_id
        ORDER BY c.revision) AS c
     CROSS JOIN LATERAL (
       SELECT s.component_id
         FROM private.settlement_components AS s
        WHERE s.settlement_account_id = a.settlement_account_id
          AND s.source_id = c.source_id
       UNION ALL
       SELECT p.component_id
         FROM private.settlement_components AS p
        WHERE p.settlement_account_id = a.settlement_account_id
          AND p.payment_intent_id = c.payment_intent_id) AS o
  ), step AS (
    -- A dispute has a fee of its own. Any other movement shares the fee of its payment. What
    -- the books read when they first booked a movement decides, so a later reading can't
    -- change the export of a closed year.
    SELECT s.id, s.source_event, m.settlement_account_id, k.fee,
           pg_catalog.row_number() OVER of_fee AS place,
           pg_catalog.sum(CASE s.source_event WHEN 'processor_cost' THEN s.amount
             ELSE -s.amount END) OVER of_fee AS held
      FROM movement AS m
     CROSS JOIN LATERAL (
       SELECT COALESCE(
                CASE WHEN c.source_kind = 'dispute' THEN 'dispute/' || c.source_id
                     ELSE 'payment/' || c.payment_intent_id END,
                m.component_id) AS fee
         FROM private.accounting_posting_intents AS f
         LEFT JOIN private.settlement_components AS c
           ON c.settlement_account_id = f.settlement_account_id
          AND c.component_id = f.component_id
          AND c.revision = f.source_revision
        WHERE f.tenant_id = p_tenant_id
          AND f.settlement_account_id = m.settlement_account_id
          AND f.component_id = m.component_id
        ORDER BY f.source_revision
        LIMIT 1) AS k
     CROSS JOIN LATERAL (
       SELECT i.id, i.source_event, i.source_revision, i.amount, r.sequence, g.ordinal
         FROM private.accounting_posting_intents AS i
         LEFT JOIN private.accounting_release_gifts AS g
           ON g.tenant_id = p_tenant_id AND g.posting_intent_id = i.id
         LEFT JOIN private.accounting_releases AS r
           ON r.tenant_id = p_tenant_id AND r.id = g.release_id
        WHERE i.tenant_id = p_tenant_id
          AND i.settlement_account_id = m.settlement_account_id
          AND i.component_id = m.component_id
        ORDER BY i.source_revision) AS s
    WINDOW of_fee AS (
      PARTITION BY m.settlement_account_id, k.fee
      ORDER BY s.sequence, s.ordinal, s.source_revision, s.id
      ROWS UNBOUNDED PRECEDING)
  ), pair AS (
    SELECT i.id, CASE
             WHEN i.source_event IN (
               'refund_returned', 'dispute_won', 'dispute_called_off', 'dispute_won_after_loss')
               THEN i.returns_intent_id
             -- A person books a payout that reverses another one by another amount. That step
             -- names no other, but the processor says which payout it reverses.
             WHEN i.source_event = 'payout_left' AND i.payout_by_hand THEN (
               SELECT o.id
                 FROM private.processor_payouts AS p
                 JOIN private.accounting_posting_intents AS o
                   ON o.tenant_id = p_tenant_id
                  AND o.settlement_account_id = p.settlement_account_id
                  AND o.payout_id = p.original_payout_id
                  AND (o.source_event = 'payout_left'
                    OR o.source_event = 'payout_arrived' AND o.payout_intent_id IS NULL)
                  AND o.admitted_at <= i.admitted_at
                WHERE p.settlement_account_id = i.settlement_account_id
                  AND p.payout_id = i.payout_id
                  AND p.revision = i.source_revision
                  AND NOT EXISTS (
                    SELECT 1 FROM private.accounting_posting_intents AS b
                     WHERE b.tenant_id = p_tenant_id
                       AND b.payout_intent_id = o.id
                       AND b.source_event = 'payout_taken_back'
                       AND b.admitted_at <= i.admitted_at))
             -- payout_arrived names the payout that left too, but it returns nothing.
             WHEN i.source_event IN ('payout_left', 'payout_returned', 'payout_taken_back')
               THEN i.payout_intent_id
           END AS returned_id
      FROM candidate AS c
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = c.id
    UNION ALL
    -- Every rise of the fee since the books last held nothing for it.
    SELECT s.id, o.id
      FROM (
        SELECT t.id, t.source_event,
               pg_catalog.array_agg(t.id) FILTER (WHERE t.source_event = 'processor_cost') OVER (
                 PARTITION BY t.settlement_account_id, t.fee, t.ended
                 ORDER BY t.place) AS rises
          FROM (
            SELECT e.*, pg_catalog.count(*) FILTER (WHERE e.held = 0) OVER (
                     PARTITION BY e.settlement_account_id, e.fee
                     ORDER BY e.place
                     ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS ended
              FROM step AS e
          ) AS t
      ) AS s
     CROSS JOIN LATERAL pg_catalog.unnest(s.rises) AS o(id)
     WHERE s.source_event = 'processor_cost_returned'
  )
  SELECT one.id, other.id
    FROM pair AS p
   CROSS JOIN LATERAL (
     SELECT e.id, e.legal_entity_id, e.native_preparation
       FROM private.accounting_entries AS e
      WHERE e.tenant_id = p_tenant_id AND e.posting_intent_id = p.id
      LIMIT 1) AS one
   CROSS JOIN LATERAL (
     SELECT e.id, e.legal_entity_id, e.native_preparation
       FROM private.accounting_entries AS e
      WHERE e.tenant_id = p_tenant_id AND e.posting_intent_id = p.returned_id
      LIMIT 1) AS other
   WHERE one.legal_entity_id = p_legal_entity_id
     AND one.native_preparation = p_native_preparation
     AND other.legal_entity_id = p_legal_entity_id
     AND other.native_preparation = p_native_preparation
     AND (one.id = ANY (p_entry_ids) OR other.id = ANY (p_entry_ids));
END;
$$;

COMMENT ON FUNCTION private.accounting_entry_returns(UUID, UUID, BIGINT, UUID[]) IS
  'Which entry returns which, where one of the two is among the given entries: a refund that failed, a dispute that was won or called off, a payout that came back or was reversed, a step that was taken back and a fee that was given back (AL-3702).';

ALTER FUNCTION private.accounting_entry_returns(UUID, UUID, BIGINT, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_entry_returns(UUID, UUID, BIGINT, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_entry_returns(UUID, UUID, BIGINT, UUID[])
  TO tenant_guard;

CREATE FUNCTION private.accounting_year_record(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_view JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET timezone = 'UTC'
SET jit = off
AS $$
  WITH book AS MATERIALIZED (
    SELECT p.opening_date, p.content::JSONB -> 'answers' AS answers, d.tax_time_zone,
           y.starts_on, y.ends_on,
           y.starts_on::TIMESTAMP AT TIME ZONE d.tax_time_zone AS starts_at
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
       AND d.outcome = 'approved'
     CROSS JOIN LATERAL (
       SELECT (m.month + INTERVAL '1 month' - INTERVAL '1 year')::DATE AS starts_on,
              (m.month + INTERVAL '1 month' - INTERVAL '1 day')::DATE AS ends_on
         FROM (SELECT (p_view ->> 'month')::DATE AS month) AS m
     ) AS y
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
       AND (p_view -> 'closes_year')::BOOLEAN
  ), entry AS MATERIALIZED (
    SELECT pg_catalog.array_agg(e.id) AS ids
      FROM book AS b
      JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date BETWEEN b.starts_on AND b.ends_on
  ), policy AS MATERIALIZED (
    SELECT v.source_family, v.version
      FROM book AS b
     CROSS JOIN (
       SELECT o.source_family, o.version,
              pg_catalog.lead(o.effective_from) OVER (
                PARTITION BY o.source_family ORDER BY o.version) AS ends_at
         FROM private.accounting_policy_versions AS o
        WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id
     ) AS v
     WHERE v.ends_at IS NULL OR v.ends_at > b.starts_at
  ), worker AS MATERIALIZED (
    -- Every Fund that ever stood for one worker, and whether it still did in this year. The
    -- close before the year counts for the year, because changes of a Fund compare with it.
    SELECT o.fund_id, pg_catalog.bool_or(o.in_year) AS in_year
      FROM (
        SELECT f.id AS fund_id, TRUE AS in_year
          FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.legal_entity_id = p_legal_entity_id
           AND (f.fund_kind = 'missionary' OR f.missionary_id IS NOT NULL)
        UNION ALL
        SELECT s.fund_id, v.ends_at IS NULL OR v.ends_at > b.starts_at
          FROM book AS b
         CROSS JOIN (
           SELECT o.destination, o.source_family, o.version,
                  pg_catalog.lead(o.effective_from) OVER (
                    PARTITION BY o.destination, o.source_family ORDER BY o.version) AS ends_at
             FROM private.accounting_mapping_versions AS o
            WHERE o.tenant_id = p_tenant_id
              AND o.legal_entity_id = p_legal_entity_id
              AND o.destination = 'core_ledger'
         ) AS v
          JOIN private.accounting_mapping_assignments AS s
            ON s.tenant_id = p_tenant_id
           AND s.legal_entity_id = p_legal_entity_id
           AND s.destination = v.destination
           AND s.source_family = v.source_family
           AND s.version = v.version
         GROUP BY s.source_family, s.version, s.fund_id, v.ends_at, b.starts_at
        HAVING pg_catalog.count(*) = 1
        UNION ALL
        SELECT (f.fund ->> 'fund_id')::UUID,
               c.period_start >= (b.starts_on - INTERVAL '1 month')::DATE
          FROM book AS b
          JOIN private.accounting_closes AS c
            ON c.tenant_id = p_tenant_id
           AND c.legal_entity_id = p_legal_entity_id
           AND c.native_preparation = p_native_preparation
         CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.content::JSONB -> 'funds')
                AS f(fund)
         WHERE (f.fund -> 'one_worker')::BOOLEAN
      ) AS o
     GROUP BY o.fund_id
  ), held AS MATERIALIZED (
    SELECT o.fund_id, o.restriction_key, o.moved_key,
           pg_catalog.first_value('line:' || o.entry_id || ':' || o.ordinal) OVER (
             PARTITION BY o.moved_key
                 ORDER BY o.entry_date, o.posted_at, o.entry_id, o.ordinal) AS first_line
      FROM (
        SELECT DISTINCT ON (l.fund_id, l.restriction_key)
               l.fund_id, l.restriction_key, e.entry_date, e.posted_at, l.entry_id, l.ordinal,
               private.native_moved_restriction(l.fund_id, l.restriction_key, NULL) AS moved_key
          FROM book AS b
          JOIN private.accounting_entries AS e
            ON e.tenant_id = p_tenant_id
           AND e.legal_entity_id = p_legal_entity_id
           AND e.native_preparation = p_native_preparation
           AND e.entry_date <= b.ends_on
          JOIN private.accounting_entry_lines AS l
            ON l.tenant_id = p_tenant_id
           AND l.entry_id = e.id
           AND l.restriction_key IS NOT NULL
         ORDER BY l.fund_id, l.restriction_key, e.entry_date, e.posted_at, l.entry_id, l.ordinal
      ) AS o
  ), withheld AS MATERIALIZED (
    SELECT h.moved_key AS restriction_key
      FROM held AS h
      JOIN worker AS w ON w.fund_id = h.fund_id
    UNION
    SELECT 'opening:' || l.line
      FROM book AS b
     CROSS JOIN LATERAL private.native_package_lines(b.answers) AS l
      JOIN worker AS w ON w.fund_id = l.fund_id
    UNION
    SELECT private.native_moved_restriction(t.fund_id, t.terms_key, NULL)
      FROM private.accounting_terms_decisions AS t
      JOIN worker AS w ON w.fund_id = t.fund_id
     WHERE t.tenant_id = p_tenant_id AND t.legal_entity_id = p_legal_entity_id
  ), statement AS MATERIALIZED (
    SELECT r.bank_account_id, r.number, r.id, v.sequence
      FROM book AS b
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id
       AND r.legal_entity_id = p_legal_entity_id
       AND r.native_preparation = p_native_preparation
       AND r.state = 'finished'
       AND r.end_date >= b.starts_on
     CROSS JOIN LATERAL (
       SELECT o.sequence, o.content
         FROM private.bank_reconciliation_events AS o
        WHERE o.tenant_id = r.tenant_id AND o.reconciliation_id = r.id
        ORDER BY o.sequence DESC
        LIMIT 1
     ) AS v
     WHERE (v.content::JSONB ->> 'starts_on')::DATE <= b.ends_on
  ), decision AS MATERIALIZED (
    -- A decision about a statement of an earlier year belongs to the year it is made in.
    SELECT r.bank_account_id, r.number, x.reconciliation_id, x.sequence, x.changes
      FROM book AS b
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id
       AND r.legal_entity_id = p_legal_entity_id
       AND r.native_preparation = p_native_preparation
       AND r.state = 'finished'
      JOIN private.bank_evidence_exceptions AS x
        ON x.tenant_id = p_tenant_id
       AND x.reconciliation_id = r.id
       AND x.revision = r.revision
     WHERE r.id IN (SELECT s.id FROM statement AS s)
        OR (r.end_date < b.starts_on AND x.accepted_at >= b.starts_at)
  ), made AS MATERIALIZED (
    SELECT pg_catalog.jsonb_build_object(
      'version', 'accounting_year.v1',
      'starts_on', b.starts_on,
      'ends_on', b.ends_on,
      'opening_date', b.opening_date,
      'time_zone', b.tax_time_zone,
      'entity', (
        SELECT pg_catalog.jsonb_build_object('name', n.name, 'legal_name', n.legal_name)
          FROM public.legal_entities AS n
         WHERE n.tenant_id = p_tenant_id AND n.id = p_legal_entity_id),
      'accounts', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'account_id', a.account_id, 'revision', a.revision,
                   'retired_at', a.retired_at)
                 ORDER BY a.account_id), '[]'::JSONB)
          FROM private.accounting_accounts AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.legal_entity_id = p_legal_entity_id
           AND a.native_preparation = p_native_preparation),
      'one_worker_funds', (
        SELECT COALESCE(pg_catalog.jsonb_agg(w.fund_id ORDER BY w.fund_id), '[]'::JSONB)
          FROM worker AS w
         WHERE w.in_year),
      'withheld_restrictions', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 w.restriction_key ORDER BY w.restriction_key COLLATE "C"), '[]'::JSONB)
          FROM withheld AS w),
      'later_entries', (
        SELECT COALESCE(pg_catalog.jsonb_agg(o.id ORDER BY o.id), '[]'::JSONB)
          FROM (
            SELECT c.id, c.entry_date
              FROM entry AS e
              JOIN private.accounting_entries AS c
                ON c.tenant_id = p_tenant_id AND c.corrects_entry_id = ANY (e.ids)
            UNION
            SELECT c.id, c.entry_date
              FROM entry AS e
             CROSS JOIN LATERAL private.accounting_entry_returns(
                    p_tenant_id, p_legal_entity_id, p_native_preparation, e.ids) AS k
              JOIN private.accounting_entries AS c
                ON c.tenant_id = p_tenant_id AND c.id IN (k.entry_id, k.returns_entry_id)
          ) AS o
         WHERE o.entry_date > b.ends_on),
      'policies', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object('family', p.source_family, 'version', p.version)
                 ORDER BY p.source_family COLLATE "C", p.version), '[]'::JSONB)
          FROM policy AS p),
      'restrictions', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'fund_id', h.fund_id, 'restriction_key', h.restriction_key,
                   'shown_as', CASE
                     WHEN w.restriction_key IS NOT NULL AND h.restriction_key ~ '[0-9a-f]{64}'
                       THEN h.first_line END,
                   'terms_version', t.version, 'ends_by', t.ends_by, 'ends_on', t.ends_on,
                   'purpose', CASE
                     WHEN t.purpose IS NOT NULL AND w.restriction_key IS NOT NULL
                       THEN 'withheld' ELSE t.purpose END)
                 ORDER BY h.fund_id, h.restriction_key COLLATE "C"), '[]'::JSONB)
          FROM held AS h
          LEFT JOIN withheld AS w ON w.restriction_key = h.moved_key
          LEFT JOIN private.native_restriction_ends(
            p_tenant_id, p_legal_entity_id, p_native_preparation) AS t
            ON t.restriction_key = h.restriction_key
           AND COALESCE(t.fund_id, h.fund_id) = h.fund_id),
      'statements', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'reconciliation_id', s.id, 'sequence', s.sequence)
                 ORDER BY s.bank_account_id, s.number), '[]'::JSONB)
          FROM statement AS s),
      'bank_decisions', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'reconciliation_id', d.reconciliation_id, 'sequence', d.sequence)
                 ORDER BY d.bank_account_id, d.number, d.sequence), '[]'::JSONB)
          FROM decision AS d),
      'files', (
        SELECT COALESCE(pg_catalog.jsonb_agg(u.file ORDER BY u.place, u.used_by), '[]'::JSONB)
          FROM (
            SELECT 1 AS place, l.file_id AS used_by,
                   pg_catalog.jsonb_build_object(
                     'file_id', l.file_id, 'used_for', 'opening', 'file_name', f.file_name,
                     'sha256', f.sha256, 'label', o.label, 'shows', o.shows) AS file
              FROM (
                SELECT DISTINCT g.file_id
                  FROM private.native_package_lines(b.answers) AS g
                 WHERE g.file_id IS NOT NULL
                   AND b.opening_date BETWEEN b.starts_on AND b.ends_on
              ) AS l
              JOIN private.accounting_opening_files AS o
                ON o.tenant_id = p_tenant_id AND o.file_id = l.file_id
              JOIN private.stored_files AS f
                ON f.tenant_id = p_tenant_id AND f.id = l.file_id
            UNION ALL
            SELECT 2, k.statement_id,
                   pg_catalog.jsonb_build_object(
                     'file_id', k.file_id, 'used_for', 'bank_statement',
                     'file_name', f.file_name, 'sha256', k.file_sha256,
                     'bank_account_id', k.bank_account_id, 'statement_id', k.statement_id,
                     'first_date', k.first_date, 'last_date', k.last_date)
              FROM private.bank_statements AS k
              JOIN private.stored_files AS f
                ON f.tenant_id = p_tenant_id AND f.id = k.file_id
             WHERE k.tenant_id = p_tenant_id
               AND k.legal_entity_id = p_legal_entity_id
               AND ((k.first_date <= b.ends_on
                     AND k.last_date >= b.starts_on
                     AND NOT EXISTS (
                       SELECT 1
                         FROM private.bank_statement_withdrawals AS w
                        WHERE w.tenant_id = p_tenant_id AND w.statement_id = k.statement_id))
                    OR k.statement_id IN (
                      SELECT n.statement_id
                        FROM decision AS d
                       CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(d.changes)
                              AS c(observation_id UUID)
                        JOIN private.bank_evidence_observations AS n
                          ON n.tenant_id = p_tenant_id
                         AND n.observation_id = c.observation_id))
          ) AS u)) AS year
      FROM book AS b
  ), person AS (
    SELECT pg_catalog.unnest(r.people) AS user_id
      FROM made AS m
     CROSS JOIN pg_catalog.unnest(ARRAY[
              'opening', 'periods', 'account_changes', 'policies', 'statements',
              'bank_decisions']) AS k(list)
     CROSS JOIN LATERAL private.accounting_year_rows(
              p_tenant_id, p_legal_entity_id, p_native_preparation,
              (p_view ->> 'revision')::BIGINT + 1,
              p_view || pg_catalog.jsonb_build_object('year', m.year), k.list) AS r
    UNION
    SELECT pg_catalog.unnest(ARRAY[o.posted_by, o.approved_by])
      FROM entry AS e
     CROSS JOIN LATERAL private.accounting_entry_people(p_tenant_id, e.ids) AS o
  )
  SELECT COALESCE((
    SELECT pg_catalog.jsonb_build_object(
             'year', m.year || pg_catalog.jsonb_build_object(
               'people', (
                 SELECT COALESCE(pg_catalog.jsonb_agg(
                          pg_catalog.jsonb_build_object(
                            'user_id', o.user_id,
                            'name', NULLIF(
                              private.profile_display_name(o.user_id), o.user_id::TEXT))
                          ORDER BY o.user_id), '[]'::JSONB)
                   FROM person AS o
                  WHERE o.user_id IS NOT NULL)))
      FROM made AS m
  ), '{}'::JSONB);
$$;

COMMENT ON FUNCTION private.accounting_year_record(UUID, UUID, BIGINT, JSONB) IS
  'What the hard close that ends a fiscal year keeps for the auditor''s export, under "year": names that Core otherwise has only as they are today, which versions were in force, and which restrictions of donors ever touched a Fund of one worker. An empty object for a month that does not end a year. No name of a donor, a worker or a Fund of one worker (AL-3702).';

ALTER FUNCTION private.accounting_year_record(UUID, UUID, BIGINT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_year_record(UUID, UUID, BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_year_record(UUID, UUID, BIGINT, JSONB) TO tenant_guard;

-- These texts change in functions of earlier files. Whatever else they say stays. In the close
-- one statement moves up, as it is.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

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
      ('private.accounting_close_content(uuid,uuid,bigint,jsonb,uuid[])', 1,
       $old$  SELECT (p_view || pg_catalog.jsonb_build_object(
    'cards'$old$,
       $new$  SELECT (p_view || private.accounting_year_record(
    p_tenant_id, p_legal_entity_id, p_native_preparation, p_view)
    || pg_catalog.jsonb_build_object(
    'cards'$new$),
      ('private.accounting_close_content(uuid,uuid,bigint,jsonb,uuid[])', 2,
       $old$                 'name', CASE WHEN NOT w.one THEN f.name END)
$old$,
       $new$                 'name', CASE WHEN NOT w.one THEN f.name END,
                 'code', CASE WHEN NOT w.one THEN f.fund_code END,
                 'kind', f.fund_kind, 'restriction_class', f.restriction_class,
                 'is_active', COALESCE(f.is_active, FALSE))
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)', 1,
       $old$  v_content := private.accounting_close_content(
$old$,
       $new$  PERFORM private.accept_bank_evidence(
            v_ctx, (b.item ->> 'reconciliation_id')::UUID,
            (p_period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            x.item ->> 'reason', p_command_id, p_correlation_id)
     FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
     JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
       ON b.item -> 'account_id' = x.item -> 'account_id'
    WHERE b.item ->> 'status' = 'evidence_changed';

  v_content := private.accounting_close_content(
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)', 2,
       $old$  PERFORM private.accept_bank_evidence(
            v_ctx, (b.item ->> 'reconciliation_id')::UUID,
            (p_period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            x.item ->> 'reason', p_command_id, p_correlation_id)
     FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
     JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
       ON b.item -> 'account_id' = x.item -> 'account_id'
    WHERE b.item ->> 'status' = 'evidence_changed';

  INSERT INTO public.audit_logs (
$old$,
       $new$  INSERT INTO public.audit_logs (
$new$),
      ('tenant_guard.record_export_audit(uuid,uuid,uuid,text,text,text,jsonb,text,text)', 1,
       $old$    WHEN 'reimbursement_package_downloaded' THEN 'expenses.reimburse'
$old$,
       $new$    WHEN 'reimbursement_package_downloaded' THEN 'expenses.reimburse'
    WHEN 'accounting_year_exported' THEN 'accounting.view'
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

    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

CREATE FUNCTION private.accounting_year_entries(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_year JSONB,
  p_after_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET timezone = 'UTC'
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
DECLARE
  v_starts_on CONSTANT DATE := p_year ->> 'starts_on';
  v_ends_on CONSTANT DATE := p_year ->> 'ends_on';
  v_later CONSTANT UUID[] := ARRAY(
    SELECT c.id::UUID
      FROM pg_catalog.jsonb_array_elements_text(p_year -> 'later_entries') AS c(id));
  v_after RECORD;
BEGIN
  SELECT e.entry_date, e.posted_at, e.id
    INTO v_after
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.legal_entity_id = p_legal_entity_id
     AND e.native_preparation = p_native_preparation
     AND e.entry_date BETWEEN v_starts_on AND v_ends_on
     AND e.id = p_after_id;

  IF p_after_id IS NOT NULL AND v_after.id IS NULL THEN
    RAISE EXCEPTION 'accounting_export_invalid' USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH page AS MATERIALIZED (
      SELECT e.id, e.entry_date, e.posted_at, e.origin, e.entry_kind, e.amount, e.reason,
             e.reference, e.posting_intent_id, e.correction, e.corrects_entry_id,
             e.policy_version,
             pg_catalog.row_number() OVER (ORDER BY e.entry_date, e.posted_at, e.id) AS place
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND e.entry_date BETWEEN v_starts_on AND v_ends_on
         AND (p_after_id IS NULL
              OR (e.entry_date, e.posted_at, e.id)
                 > (v_after.entry_date, v_after.posted_at, v_after.id))
       ORDER BY e.entry_date, e.posted_at, e.id
       LIMIT 2001
    ), returned AS MATERIALIZED (
      SELECT k.entry_id, k.returns_entry_id, one.posted_at,
             other.posted_at AS returns_posted_at
        FROM private.accounting_entry_returns(
               p_tenant_id, p_legal_entity_id, p_native_preparation,
               ARRAY(SELECT e.id FROM page AS e)) AS k
        JOIN private.accounting_entries AS one
          ON one.tenant_id = p_tenant_id AND one.id = k.entry_id
        JOIN private.accounting_entries AS other
          ON other.tenant_id = p_tenant_id AND other.id = k.returns_entry_id
       WHERE (one.entry_date <= v_ends_on OR one.id = ANY (v_later))
         AND (other.entry_date <= v_ends_on OR other.id = ANY (v_later))
    )
    SELECT pg_catalog.jsonb_build_object(
             'more', pg_catalog.count(*) > 2000,
             'rows', COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', e.id, 'entry_date', e.entry_date, 'posted_at', e.posted_at,
                 'origin', e.origin, 'entry_kind', e.entry_kind, 'amount', e.amount,
                 'reason', e.reason, 'reference', e.reference,
                 'posted_by', o.posted_by, 'approved_by', o.approved_by,
                 'source_family', i.source_family, 'source_event', i.source_event,
                 'source_kind', CASE
                   WHEN i.payout_id IS NOT NULL THEN 'payout'
                   WHEN i.component_id IS NOT NULL THEN 'processor_movement'
                   WHEN g.donation_id IS NOT NULL THEN 'contribution' END,
                 'source_id', COALESCE(i.payout_id, i.component_id, g.donation_id::TEXT),
                 'release_sequence', o.release_sequence,
                 'correction', e.correction, 'corrects_entry_id', e.corrects_entry_id,
                 'corrected_by_entry_id', c.id, 'corrected_as', c.correction,
                 'corrected_on', c.entry_date,
                 'returns_entry_id', t.returns, 'returned_by_entry_id', t.returned_by,
                 'policy_version', e.policy_version)
               ORDER BY e.place) FILTER (WHERE e.place <= 2000), '[]'::JSONB))
      FROM page AS e
      JOIN private.accounting_entry_people(
             p_tenant_id, ARRAY(SELECT k.id FROM page AS k)) AS o
        ON o.entry_id = e.id
     CROSS JOIN LATERAL (
       SELECT pg_catalog.string_agg(k.returns_entry_id::TEXT, ' '
                ORDER BY k.returns_posted_at, k.returns_entry_id)
                FILTER (WHERE k.entry_id = e.id) AS returns,
              pg_catalog.string_agg(k.entry_id::TEXT, ' ' ORDER BY k.posted_at, k.entry_id)
                FILTER (WHERE k.returns_entry_id = e.id) AS returned_by
         FROM returned AS k
        WHERE k.entry_id = e.id OR k.returns_entry_id = e.id
     ) AS t
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = e.posting_intent_id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id AND g.id = i.posted_gift_id
      LEFT JOIN private.accounting_entries AS c
        ON c.tenant_id = p_tenant_id
       AND c.corrects_entry_id = e.id
       AND (c.entry_date <= v_ends_on OR c.id = ANY (v_later))
  );
END;
$$;

COMMENT ON FUNCTION private.accounting_year_entries(UUID, UUID, BIGINT, JSONB, UUID) IS
  'Up to 2000 entries of one closed year after the given one, by day, time of posting and ID, with their source, who posted and approved them, and which entries corrected or returned them as far as was known when the year closed (AL-3702).';

ALTER FUNCTION private.accounting_year_entries(UUID, UUID, BIGINT, JSONB, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_year_entries(UUID, UUID, BIGINT, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_year_entries(UUID, UUID, BIGINT, JSONB, UUID)
  TO tenant_guard;

CREATE FUNCTION private.accounting_year_lines(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_year JSONB,
  p_after_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
DECLARE
  v_starts_on CONSTANT DATE := p_year ->> 'starts_on';
  v_ends_on CONSTANT DATE := p_year ->> 'ends_on';
  v_single CONSTANT UUID[] := ARRAY(
    SELECT f.id::UUID
      FROM pg_catalog.jsonb_array_elements_text(p_year -> 'one_worker_funds') AS f(id));
  v_after RECORD;
BEGIN
  SELECT e.entry_date, e.posted_at, e.id
    INTO v_after
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.legal_entity_id = p_legal_entity_id
     AND e.native_preparation = p_native_preparation
     AND e.entry_date BETWEEN v_starts_on AND v_ends_on
     AND e.id = p_after_id;

  IF pg_catalog.num_nonnulls(p_after_id, p_after_ordinal) = 1
     OR (p_after_id IS NOT NULL AND v_after.id IS NULL) THEN
    RAISE EXCEPTION 'accounting_export_invalid' USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH entry AS MATERIALIZED (
      SELECT e.id, e.entry_date, e.posted_at
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND e.entry_date BETWEEN v_starts_on AND v_ends_on
         AND (p_after_id IS NULL
              OR (e.entry_date, e.posted_at, e.id)
                 >= (v_after.entry_date, v_after.posted_at, v_after.id))
       ORDER BY e.entry_date, e.posted_at, e.id
       LIMIT 5002
    ), page AS MATERIALIZED (
      SELECT l.*, e.entry_date, pg_catalog.row_number() OVER (
               ORDER BY e.entry_date, e.posted_at, e.id, l.ordinal) AS place
        FROM entry AS e
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = p_tenant_id AND l.entry_id = e.id
       WHERE (e.id = p_after_id AND l.ordinal <= p_after_ordinal) IS NOT TRUE
       ORDER BY e.entry_date, e.posted_at, e.id, l.ordinal
       LIMIT 5001
    ), hidden AS MATERIALIZED (
      SELECT k.fund_id, k.restriction_key, k.shown_as
        FROM pg_catalog.jsonb_to_recordset(p_year -> 'restrictions')
               AS k(fund_id UUID, restriction_key TEXT, shown_as TEXT)
       WHERE k.shown_as IS NOT NULL
    )
    SELECT pg_catalog.jsonb_build_object(
             'more', pg_catalog.count(*) > 5000,
             'rows', COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'entry_id', l.entry_id, 'ordinal', l.ordinal, 'entry_date', l.entry_date,
                 'account_id', l.account_id,
                 'fund_id', l.fund_id, 'donor_restriction', l.donor_restriction,
                 'restriction_key', COALESCE(r.shown_as, l.restriction_key),
                 'expense_function', l.expense_function,
                 'region', CASE WHEN l.activity_region IS NOT NULL AND l.fund_id = ANY (v_single)
                   THEN 'withheld' ELSE l.activity_region END,
                 'debit', l.debit_amount, 'credit', l.credit_amount)
               ORDER BY l.place) FILTER (WHERE l.place <= 5000), '[]'::JSONB))
      FROM page AS l
      LEFT JOIN hidden AS r
        ON r.fund_id = l.fund_id AND r.restriction_key = l.restriction_key
  );
END;
$$;

COMMENT ON FUNCTION private.accounting_year_lines(UUID, UUID, BIGINT, JSONB, UUID, INTEGER) IS
  'Up to 5000 lines of one closed year after the given one, in the order of their entries. The region of a line in a Fund of one worker says withheld, and a restriction whose words are withheld is named by its first line in the books (AL-3702).';

ALTER FUNCTION private.accounting_year_lines(UUID, UUID, BIGINT, JSONB, UUID, INTEGER)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_year_lines(UUID, UUID, BIGINT, JSONB, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_year_lines(UUID, UUID, BIGINT, JSONB, UUID, INTEGER)
  TO tenant_guard;

CREATE FUNCTION private.accounting_year_open_items(
  p_tenant_id UUID,
  p_year JSONB,
  p_after_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_after BIGINT;
  v_statement RECORD;
BEGIN
  SELECT k.place INTO v_after
    FROM pg_catalog.jsonb_array_elements(p_year -> 'statements')
           WITH ORDINALITY AS k(item, place)
   WHERE (k.item ->> 'reconciliation_id')::UUID = p_after_id;

  IF (p_after_id IS NOT NULL AND v_after IS NULL)
     OR (p_after_ordinal IS NOT NULL AND (p_after_id IS NOT NULL AND p_after_ordinal >= 1)
           IS NOT TRUE) THEN
    RAISE EXCEPTION 'accounting_export_invalid' USING ERRCODE = '22023';
  END IF;

  -- Without an ordinal the statement that is named has been read to its end.
  SELECT s.id, s.sequence, s.place < s.found AS more
    INTO v_statement
    FROM (
      SELECT (k.item ->> 'reconciliation_id')::UUID AS id,
             (k.item ->> 'sequence')::INTEGER AS sequence, k.place,
             pg_catalog.count(*) OVER () AS found
        FROM pg_catalog.jsonb_array_elements(p_year -> 'statements')
               WITH ORDINALITY AS k(item, place)
    ) AS s
   WHERE s.place = COALESCE(v_after, 0) + CASE WHEN p_after_ordinal IS NULL THEN 1 ELSE 0 END;

  IF NOT FOUND THEN
    RETURN '{"more": false, "reconciliation_id": null, "through": null, "rows": []}'::JSONB;
  END IF;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
             'more', v_statement.more OR pg_catalog.count(*) > 5000,
             'reconciliation_id', v_statement.id,
             'through', CASE WHEN pg_catalog.count(*) > 5000
               THEN COALESCE(p_after_ordinal, 0) + 5000 END,
             'rows', COALESCE(pg_catalog.jsonb_agg(o.item ORDER BY o.place)
               FILTER (WHERE o.place <= COALESCE(p_after_ordinal, 0) + 5000), '[]'::JSONB))
      FROM private.bank_reconciliation_events AS v
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(v.content::JSONB -> 'open_list')
              WITH ORDINALITY AS o(item, place)
     WHERE v.tenant_id = p_tenant_id
       AND v.reconciliation_id = v_statement.id
       AND v.sequence = v_statement.sequence
       AND o.place > COALESCE(p_after_ordinal, 0)
       AND o.place <= COALESCE(p_after_ordinal, 0) + 5001);
END;
$$;

COMMENT ON FUNCTION private.accounting_year_open_items(UUID, JSONB, UUID, INTEGER) IS
  'Up to 5000 items that the books held and the bank had not shown yet, after the given place in the given finished bank statement, or from the statement after it when no place is given. From the record of the day it was finished (AL-3702).';

ALTER FUNCTION private.accounting_year_open_items(UUID, JSONB, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_year_open_items(UUID, JSONB, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_year_open_items(UUID, JSONB, UUID, INTEGER)
  TO tenant_guard;

SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_year_export(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_year_start DATE,
  p_close_sequence BIGINT,
  p_part TEXT,
  p_after_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET timezone = 'UTC'
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
  v_months RECORD;
  v_close RECORD;
  v_record JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (CASE
        WHEN p_part IN ('standing', 'year', 'entries')
          THEN p_after_ordinal IS NULL AND (p_part = 'entries' OR p_after_id IS NULL)
        WHEN p_part IN ('lines', 'open_items') THEN TRUE
        WHEN p_part IN (
          'people', 'accounts', 'account_changes', 'funds', 'fund_changes', 'restrictions',
          'regions', 'figures', 'next_year', 'periods', 'period_exceptions', 'opening',
          'policies', 'statements', 'bank_decisions', 'files')
          THEN p_after_id IS NULL AND COALESCE(p_after_ordinal, 0) >= 0
      END
      AND pg_catalog.date_trunc('month', p_year_start::TIMESTAMP)::DATE = p_year_start
      AND p_year_start BETWEEN DATE '1900-01-01' AND DATE '9998-12-01') IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_export_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0));
  -- The permission can end while this waits for a close.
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

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  ELSIF p_year_start > pg_catalog.clock_timestamp()::DATE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'year_unknown');
  END IF;

  SELECT pg_catalog.count(*) AS found,
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'period_start', p.period_start, 'state', p.state, 'out_of_date', p.out_of_date)
           ORDER BY p.period_start)
           FILTER (WHERE p.state <> 'hard_closed' OR p.out_of_date) AS missing,
         pg_catalog.max(p.period_start) AS last_month
    INTO v_months
    FROM private.native_periods(
      v_ctx.tenant_id, v_entity, v_books.native_preparation,
      (p_year_start + INTERVAL '1 year' - INTERVAL '1 day')::DATE) AS p
   WHERE p.fiscal_year_start = p_year_start;

  IF v_months.found = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'year_unknown');
  ELSIF v_months.missing IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', 'year_not_closed', 'months', v_months.missing);
  END IF;

  SELECT c.sequence, c.content_sha256, c.chain_sha256, h.changed_at, h.changed_by
    INTO v_close
    FROM private.accounting_closes AS c
    JOIN private.accounting_period_changes AS h
      ON h.tenant_id = c.tenant_id
     AND h.legal_entity_id = c.legal_entity_id
     AND h.native_preparation = c.native_preparation
     AND h.sequence = c.sequence
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.legal_entity_id = v_entity
     AND c.native_preparation = v_books.native_preparation
     AND c.period_start = v_months.last_month
   ORDER BY c.sequence DESC
   LIMIT 1;

  IF v_close.sequence IS DISTINCT FROM COALESCE(p_close_sequence, v_close.sequence) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'export_changed');
  ELSIF p_part = 'standing' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'part', p_part, 'close_sequence', v_close.sequence,
      'found', '{}'::JSONB);
  END IF;

  SELECT c.content::JSONB INTO v_record
    FROM private.accounting_closes AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.legal_entity_id = v_entity
     AND c.native_preparation = v_books.native_preparation
     AND c.sequence = v_close.sequence;

  IF (v_record #>> '{year,version}' = 'accounting_year.v1') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'names_not_kept');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'part', p_part,
    'close_sequence', v_close.sequence,
    'found', CASE p_part
      WHEN 'year' THEN pg_catalog.jsonb_build_object(
        'legal_entity_id', v_entity,
        'books', v_books.native_preparation,
        'close', pg_catalog.jsonb_build_object(
          'sequence', v_close.sequence, 'period_start', v_months.last_month,
          'closed_at', v_close.changed_at, 'closed_by', v_close.changed_by,
          'chain_sha256', v_close.chain_sha256, 'record_sha256', v_close.content_sha256),
        'year', (
          SELECT pg_catalog.jsonb_object_agg(k.key, k.value)
            FROM pg_catalog.jsonb_each(v_record -> 'year') AS k
           WHERE k.key IN (
             'version', 'starts_on', 'ends_on', 'opening_date', 'time_zone', 'entity')),
        'roles', (
          SELECT pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'account_role', r.account_role, 'account_class', r.account_class)
                   ORDER BY r.place)
            FROM private.accounting_account_roles() AS r))
      WHEN 'entries' THEN private.accounting_year_entries(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, v_record -> 'year', p_after_id)
      WHEN 'lines' THEN private.accounting_year_lines(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, v_record -> 'year', p_after_id,
        p_after_ordinal)
      WHEN 'open_items' THEN private.accounting_year_open_items(
        v_ctx.tenant_id, v_record -> 'year', p_after_id, p_after_ordinal)
      ELSE (
        SELECT pg_catalog.jsonb_build_object(
                 'more', pg_catalog.count(*) > 5000,
                 'rows', COALESCE(pg_catalog.jsonb_agg(r.said ORDER BY r.place)
                   FILTER (WHERE r.place <= COALESCE(p_after_ordinal, 0) + 5000), '[]'::JSONB))
          FROM private.accounting_year_rows(
                 v_ctx.tenant_id, v_entity, v_books.native_preparation, v_close.sequence,
                 v_record, p_part) AS r
         WHERE r.place > COALESCE(p_after_ordinal, 0)
           AND r.place <= COALESCE(p_after_ordinal, 0)::BIGINT + 5001)
    END);
END;
$$;

COMMENT ON FUNCTION tenant_guard.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER) IS
  'Command body of public.read_accounting_year_export: one part of one closed fiscal year of books in Asym, for a signed-in person with accounting.view (AL-3702).';

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_year_export(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_year_start DATE,
  p_close_sequence BIGINT,
  p_part TEXT,
  p_after_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_year_export(
    p_tenant_id, p_legal_entity_id, p_year_start, p_close_sequence, p_part, p_after_id,
    p_after_ordinal);
$$;

COMMENT ON FUNCTION public.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER) IS
  'Reads one part of a closed fiscal year for the auditor''s export: its dates, or a page of one of its lists, of its entries, their lines or the open bank items. Each part names the hard close it stands on; name that close in the next call. The part standing answers whether this person may still have the year and whether that close still stands (AL-3702).';

ALTER FUNCTION public.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_year_export(
  UUID, UUID, DATE, BIGINT, TEXT, UUID, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
