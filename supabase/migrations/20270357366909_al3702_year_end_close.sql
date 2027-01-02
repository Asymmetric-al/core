-- AL-3702 for books in Asym (native fund accounting, task 3.4): bank accounts in the close of a
-- month, exceptions that a person accepts, and the end of a year.
--
-- 1. A bank account must be reconciled through month end. A retired account without a link
--    stops counting when its balance is zero. The review covers the rows of every changed
--    reconciliation the close can accept and the unmatched rows of an unfinished statement.
--    The list the person sees and the digest that asks again when it changes use the same rows.
-- 2. An accepted exception belongs to one account in one month and is part of the close: a
--    person with accounting.manage_setup and accounting.confirm_policy gives a reason for each
--    account that isn't reconciled, or whose bank evidence changed. The record of the close
--    keeps the reason with what was known: the last reconciled day and the difference, or
--    "unknown". An account that belongs to no bank account has no exception. It ends by itself
--    when the account is reconciled past the month.
-- 3. The last month of a fiscal year takes no such exception. The one way round is the choice
--    year_end_exception of the accounting policy, none by default. With an amount, every account
--    that isn't reconciled needs a statement through the last day, begun or finished, and the
--    larger of its differences, added up over the statements and accounts, must not be above the
--    amount. Unmatched rows count without signs so that two equal and opposite rows never
--    hide a difference. What is unknown never fits. The record names the version of the policy.
-- 4. After a close, reopen the month to correct the statement or accept its changed rows
--    with a reason. private.bank_evidence_exceptions keeps the rows that were gone or new.
--    Later reconciliations can then finish. The statement still shows the change. Its own
--    month asks again at the next close, and so does the last month of that fiscal year.
-- 5. A year needs no act and no closing entry: it is closed when its twelve months are.
--
-- Not here: card accounts and their statements (group 11). A person attests to card debt.
--
-- Locks. The close takes accounting_bank_evidence shared after accounting_mapping, so an import
-- of bank rows is before the close or after it. Accepting a change takes the tenant, the
-- assignment, accounting_books exclusive, accounting_bank_evidence shared and then the row of the
-- reconciliation, as settling one does. The new table is empty and nothing waits for it.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and can
-- run again as it is. After a run that committed, a second run stops at CREATE TABLE
-- private.bank_evidence_exceptions with SQLSTATE 42P07 (duplicate_table) and changes nothing.
-- Whether the file has committed:
-- SELECT to_regclass('private.bank_evidence_exceptions') IS NOT NULL;
-- Down: rollback_20270357366909_al3702_year_end_close.sql, which refuses while an exception is
-- accepted.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.bank_evidence_exceptions (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  reconciliation_id UUID NOT NULL,
  sequence INTEGER NOT NULL
    CONSTRAINT bank_evidence_exceptions_sequence_check CHECK (sequence >= 1),
  revision BIGINT NOT NULL,
  changes JSONB NOT NULL
    CONSTRAINT bank_evidence_exceptions_changes_check
      CHECK (pg_catalog.jsonb_typeof(changes) = 'array' AND changes <> '[]'::JSONB),
  reason TEXT NOT NULL
    CONSTRAINT bank_evidence_exceptions_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  accepted_at TIMESTAMPTZ NOT NULL,
  accepted_by UUID NOT NULL,
  accepted_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, reconciliation_id, sequence),
  CONSTRAINT bank_evidence_exceptions_command_key
    UNIQUE (tenant_id, command_id, reconciliation_id),
  CONSTRAINT bank_evidence_exceptions_work_fk
    FOREIGN KEY (tenant_id, reconciliation_id)
    REFERENCES private.bank_reconciliations (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.bank_evidence_exceptions OWNER TO postgres;
ALTER TABLE private.bank_evidence_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_evidence_exceptions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_evidence_exceptions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_evidence_exceptions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_evidence_exceptions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.bank_evidence_exceptions IS
  'Changes of the bank evidence of a finished reconciliation that a person with finance authority accepted, with the reason and exactly which bank rows were gone or new. It counts for that finish only and for no later change. Rows are added and never changed (AL-3702).';

CREATE TRIGGER bank_evidence_exceptions_no_mutate
  BEFORE UPDATE OR DELETE ON private.bank_evidence_exceptions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER bank_evidence_exceptions_no_truncate
  BEFORE TRUNCATE ON private.bank_evidence_exceptions
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_evidence_exceptions
  ENABLE ALWAYS TRIGGER bank_evidence_exceptions_no_mutate;
ALTER TABLE private.bank_evidence_exceptions
  ENABLE ALWAYS TRIGGER bank_evidence_exceptions_no_truncate;

CREATE FUNCTION private.bank_evidence_change_list(
  p_tenant_id UUID,
  p_bank_account_id UUID,
  p_reconciliation_id UUID
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('observation_id', c.observation_id, 'change', c.change)
           ORDER BY c.change, c.observation_id), '[]'::JSONB)
    FROM private.bank_evidence_changes(p_tenant_id, p_bank_account_id) AS c
   WHERE c.reconciliation_id = p_reconciliation_id;
$$;

ALTER FUNCTION private.bank_evidence_change_list(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_evidence_change_list(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_evidence_change_list(UUID, UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.bank_evidence_change_list(UUID, UUID, UUID) IS
  'The bank rows of a finished reconciliation that are gone or new since, as one ordered list. A person accepts exactly this list (AL-3702).';

CREATE FUNCTION private.bank_evidence_accepted(p_tenant_id UUID, p_bank_account_id UUID)
RETURNS TABLE (reconciliation_id UUID)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH accepted AS MATERIALIZED (
    SELECT DISTINCT ON (r.id) r.id, x.changes
      FROM private.bank_reconciliations AS r
      JOIN private.bank_evidence_exceptions AS x
        ON x.tenant_id = p_tenant_id
       AND x.reconciliation_id = r.id
       AND x.revision = r.revision
     WHERE r.tenant_id = p_tenant_id
       AND r.bank_account_id = p_bank_account_id
       AND r.state = 'finished'
     ORDER BY r.id, x.sequence DESC
  ), change AS MATERIALIZED (
    SELECT c.reconciliation_id, c.observation_id, c.change
      FROM private.bank_evidence_changes(p_tenant_id, p_bank_account_id) AS c
     WHERE EXISTS (SELECT 1 FROM accepted)
  )
  SELECT c.reconciliation_id
    FROM change AS c
    JOIN accepted AS a ON a.id = c.reconciliation_id
    LEFT JOIN LATERAL pg_catalog.jsonb_to_recordset(a.changes)
      AS k(observation_id UUID, change TEXT)
      ON k.observation_id = c.observation_id AND k.change = c.change
   GROUP BY c.reconciliation_id
  HAVING pg_catalog.bool_and(k.observation_id IS NOT NULL);
$$;

ALTER FUNCTION private.bank_evidence_accepted(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_evidence_accepted(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_evidence_accepted(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.bank_evidence_accepted(UUID, UUID) IS
  'The finished reconciliations of a bank account whose bank evidence changed and where a person accepted every one of the changes since that finish (AL-3702).';

CREATE FUNCTION private.close_year_end_exception(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT amount BIGINT,
  OUT policy_version BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(c.choice) = 'number'
              THEN (c.choice #>> '{}')::BIGINT END,
         v.version
    FROM (SELECT 1) AS asked
    LEFT JOIN private.accounting_policy_in_force(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE
   CROSS JOIN LATERAL (
     SELECT v.content::JSONB #> '{choices,native_books,year_end_exception}' AS choice
   ) AS c;
$$;

ALTER FUNCTION private.close_year_end_exception(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_year_end_exception(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_year_end_exception(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.close_year_end_exception(UUID, UUID) IS
  'The amount that the accounting policy in force allows bank accounts to be off at the end of a fiscal year, in cents, or NULL when it allows none (AL-3702).';

CREATE FUNCTION private.close_bank_account_states(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_month DATE
)
RETURNS TABLE (
  account_id UUID,
  number TEXT,
  status TEXT,
  reconciled_through DATE,
  reconciliation_id UUID,
  difference BIGINT,
  may_accept BOOLEAN, changes_sha256 TEXT, changes JSONB
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH book AS MATERIALIZED (
    SELECT (p_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE AS ends,
           EXTRACT(MONTH FROM p_month + INTERVAL '1 month') = p.fiscal_year_first_month
             AS closes_year,
           (p_month - INTERVAL '11 months')::DATE AS year_starts
      FROM private.accounting_native_preparations AS p
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  ), account AS MATERIALIZED (
    SELECT a.account_id, a.number, k.bank_account_id,
           CASE WHEN k.bank_account_id IS NULL AND a.retired_at IS NOT NULL
                THEN 'account_retired' ELSE s.status END AS status
      FROM private.accounting_accounts AS a
     CROSS JOIN LATERAL (
       SELECT private.bank_account_of_ledger(p_tenant_id, a.account_id) AS bank_account_id
     ) AS k
     CROSS JOIN LATERAL private.account_reconciled_through_month(
       p_tenant_id, p_legal_entity_id, a.account_id, p_month) AS s
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.native_preparation = p_native_preparation
       AND a.account_role = 'bank'
       AND (k.bank_account_id IS NOT NULL OR EXISTS (
         SELECT 1
           FROM private.accounting_entry_lines AS l
           JOIN private.accounting_entries AS e
             ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
          WHERE l.tenant_id = p_tenant_id
            AND l.account_id = a.account_id
            AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
         HAVING pg_catalog.count(*) > 0 AND (a.retired_at IS NULL
           OR pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0)))
  ), covering AS MATERIALIZED (
    SELECT a.account_id, pg_catalog.min(r.number) AS number
      FROM account AS a
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id
       AND r.bank_account_id = a.bank_account_id
       AND r.state <> 'dropped'
      JOIN book AS b ON r.end_date >= b.ends
     GROUP BY a.account_id
  ), statement AS MATERIALIZED (
    SELECT a.account_id, r.id, r.number, r.end_date, r.state,
           r.state = 'working' OR (
             COALESCE(c.evidence_changed, FALSE)
             AND (x.reconciliation_id IS NULL
                  OR r.number = v.number
                  OR (b.closes_year AND r.end_date >= b.year_starts))) AS is_open
      FROM account AS a
     CROSS JOIN book AS b
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id
       AND r.bank_account_id = a.bank_account_id
       AND r.state <> 'dropped'
      LEFT JOIN covering AS v ON v.account_id = a.account_id
      LEFT JOIN (
        SELECT DISTINCT n.bank_account_id, d.reconciliation_id, d.evidence_changed
          FROM account AS n
         CROSS JOIN LATERAL private.changed_bank_reconciliations(
           p_tenant_id, n.bank_account_id) AS d
      ) AS c ON c.reconciliation_id = r.id
      LEFT JOIN (
        SELECT DISTINCT d.reconciliation_id
          FROM account AS n
         CROSS JOIN LATERAL private.bank_evidence_accepted(
           p_tenant_id, n.bank_account_id) AS d
      ) AS x ON x.reconciliation_id = r.id
  ), stand AS MATERIALIZED (
    SELECT a.account_id, a.number, a.bank_account_id, v.number AS covers, o.number AS opens, o.id AS first_id,
           CASE WHEN a.status = 'reconciled' AND o.number <= v.number
             THEN 'evidence_changed' ELSE a.status END AS status
      FROM account AS a
      LEFT JOIN covering AS v ON v.account_id = a.account_id
      LEFT JOIN LATERAL (
        SELECT s.number, s.id
          FROM statement AS s
         WHERE s.account_id = a.account_id AND s.is_open
         ORDER BY s.number
         LIMIT 1
      ) AS o ON TRUE
  ), known AS MATERIALIZED (
    SELECT n.account_id, n.number, n.status,
           -- Use the same two sides as rows_unmatched: a posted row without a match, or a
           -- match whose row is gone. An earlier exception outside this close stays accepted.
           (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'reconciliation_id', s.id, 'observation_id', r.observation_id,
                     'change', CASE WHEN NOT r.counts THEN 'gone'
                       WHEN s.state = 'working' THEN 'unmatched' ELSE 'added' END,
                     'date', r.bank_date, 'amount', r.amount, 'description', r.description)
                     ORDER BY s.number, r.bank_date, r.counts, r.observation_id)
              FROM statement AS s
             CROSS JOIN LATERAL private.bank_reconciliation_rows(p_tenant_id, s.id) AS r
             WHERE s.account_id = n.account_id AND s.number >= n.opens
               AND (n.covers IS NULL OR s.number <= n.covers)
               AND r.counts = (r.group_id IS NULL)) AS changes,
           (SELECT pg_catalog.max(s.end_date) FROM statement AS s
             WHERE s.account_id = n.account_id AND (n.opens IS NULL OR s.number < n.opens)
           ) AS reconciled_through,
           CASE WHEN n.status <> 'reconciled' THEN n.first_id END AS reconciliation_id,
           CASE WHEN n.status = 'reconciled' THEN 0 ELSE (
             SELECT pg_catalog.sum(GREATEST(
                      pg_catalog.abs((f.figures ->> 'opening_off')::BIGINT),
                      pg_catalog.abs((f.figures ->> 'bank_off')::BIGINT),
                      pg_catalog.abs((f.figures ->> 'books_off')::BIGINT),
                      (f.figures ->> 'rows_unmatched')::BIGINT))::BIGINT
               FROM statement AS s
              CROSS JOIN LATERAL private.bank_reconciliation_figures(p_tenant_id, s.id)
                AS f(figures)
              WHERE s.account_id = n.account_id AND s.number BETWEEN n.opens AND n.covers) END
             AS difference
      FROM stand AS n
  )
  SELECT k.account_id, k.number, k.status, k.reconciled_through, k.reconciliation_id,
         k.difference,
         k.status IN ('not_reconciled', 'evidence_changed')
           AND (NOT b.closes_year OR COALESCE((
             SELECT pg_catalog.bool_and(o.difference IS NOT NULL)
                    AND pg_catalog.sum(o.difference) <= e.amount
               FROM known AS o), FALSE)),
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(k.changes::TEXT, 'UTF8')), 'hex'),
         COALESCE(k.changes, '[]'::JSONB)
    FROM known AS k
   CROSS JOIN book AS b
   CROSS JOIN private.close_year_end_exception(p_tenant_id, p_legal_entity_id) AS e;
$$;

ALTER FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE) TO tenant_guard;
COMMENT ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE) IS
  'How far each bank account of the books is reconciled for the close of a month: its status, the last day that is right, the first reconciliation to put right, how far it is off (NULL when nobody knows) and whether a person may accept that (AL-3702).';

CREATE OR REPLACE FUNCTION private.close_bank_accounts(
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
         CASE WHEN pg_catalog.bool_and(o.difference IS NOT NULL)
              THEN pg_catalog.sum(o.difference) END::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'account', 'id', o.account_id, 'why', o.status,
             'reconciled_through', o.reconciled_through, 'difference', o.difference)
           ORDER BY o.place) FILTER (WHERE o.place <= 20), '[]'::JSONB)
    FROM (
      SELECT s.*, pg_catalog.row_number() OVER (
               ORDER BY s.number COLLATE "C", s.account_id) AS place
        FROM private.close_bank_account_states(
          p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS s
       WHERE s.status <> 'reconciled'
    ) AS o;
$$;
COMMENT ON FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE) IS
  'The bank accounts of the books that are not reconciled to 0.00 through the last day of a month. A person can accept that for the month, or at the end of a fiscal year only within the amount of the accounting policy (AL-3702).';

CREATE FUNCTION private.accept_bank_evidence(
  p_ctx tenant_guard.command_context,
  p_reconciliation_id UUID,
  p_until DATE,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS BIGINT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH changed AS MATERIALIZED (
    SELECT r.id, r.revision, r.legal_entity_id, r.bank_account_id, r.end_date, c.changes
      FROM private.bank_reconciliations AS named
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = named.tenant_id
       AND r.bank_account_id = named.bank_account_id
       AND r.number >= named.number
       AND r.state = 'finished'
     CROSS JOIN LATERAL private.bank_reconciliation_start(named.tenant_id, r.id) AS s
     CROSS JOIN LATERAL (
       SELECT private.bank_evidence_change_list(
                named.tenant_id, r.bank_account_id, r.id) AS changes
     ) AS c
     WHERE named.tenant_id = p_ctx.tenant_id
       AND named.id = p_reconciliation_id
       AND s.starts_on <= p_until
       AND c.changes <> '[]'::JSONB
  ), added AS (
    INSERT INTO private.bank_evidence_exceptions (
      tenant_id, reconciliation_id, sequence, revision, changes, reason, accepted_at,
      accepted_by, accepted_by_assignment_id, command_id
    )
    SELECT p_ctx.tenant_id, c.id,
           1 + (SELECT COALESCE(pg_catalog.max(x.sequence), 0)
                  FROM private.bank_evidence_exceptions AS x
                 WHERE x.tenant_id = p_ctx.tenant_id AND x.reconciliation_id = c.id),
           c.revision, c.changes, p_reason, pg_catalog.clock_timestamp(), p_ctx.actor_id,
           p_ctx.assignment_id, p_command_id
      FROM changed AS c
    RETURNING reconciliation_id, sequence, revision, changes
  ), told AS (
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    SELECT p_ctx.tenant_id, p_ctx.actor_id, 'bank_evidence_change_accepted',
           'bank_reconciliation', a.reconciliation_id::TEXT,
           pg_catalog.jsonb_build_object(
             'assignment_id', p_ctx.assignment_id,
             'legal_entity_id', c.legal_entity_id,
             'bank_account_id', c.bank_account_id,
             'end_date', c.end_date,
             'sequence', a.sequence,
             'revision', a.revision,
             'changes', a.changes,
             'reason', p_reason,
             'command_id', p_command_id,
             'correlation_id', p_correlation_id)
      FROM added AS a
      JOIN changed AS c ON c.id = a.reconciliation_id
    RETURNING 1
  )
  SELECT pg_catalog.count(*) FROM told;
$$;

ALTER FUNCTION private.accept_bank_evidence(tenant_guard.command_context, UUID, DATE, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accept_bank_evidence(tenant_guard.command_context, UUID, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accept_bank_evidence(tenant_guard.command_context, UUID, DATE, TEXT, UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accept_bank_evidence(tenant_guard.command_context, UUID, DATE, TEXT, UUID, UUID) IS
  'Keeps what a person accepted about the changed bank evidence of an account: from the reconciliation that is named, for every finished one that begins on or before a day, exactly the bank rows that are gone or new now. The caller holds the locks and has checked the rights (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT v.*
      FROM (VALUES
      ('private.bank_reconciliation_figures(uuid,uuid)',
       $old$         pg_catalog.count(DISTINCT b.group_id) FILTER (WHERE NOT b.counts) AS broken
$old$,
       $new$         pg_catalog.count(DISTINCT b.group_id) FILTER (WHERE NOT b.counts) AS broken,
         -- Count new unmatched rows and withdrawn matches, each without its sign.
         COALESCE(pg_catalog.sum(pg_catalog.abs(b.amount))
           FILTER (WHERE b.counts = (b.group_id IS NULL)), 0)::BIGINT AS unmatched
$new$),
      ('private.bank_reconciliation_figures(uuid,uuid)',
       $old$    'matches_broken', v_bank.broken,
$old$,
       $new$    'matches_broken', v_bank.broken,
    'rows_unmatched', v_bank.unmatched,
$new$),
      ('private.changed_bank_reconciliations(uuid,uuid)',
       $old$               FROM private.bank_evidence_changes(p_tenant_id, p_bank_account_id) AS c
           ) AS changed
$old$,
       $new$               FROM private.bank_evidence_changes(p_tenant_id, p_bank_account_id) AS c
           ) AS changed,
           r.id IN (
             SELECT a.reconciliation_id
               FROM private.bank_evidence_accepted(p_tenant_id, p_bank_account_id) AS a
           ) AS accepted
$new$),
      ('private.changed_bank_reconciliations(uuid,uuid)',
       $old$     WHERE d.changed OR d.is_broken
$old$,
       $new$     WHERE (d.changed OR d.is_broken) AND NOT d.accepted
$new$),
      ('private.changed_bank_reconciliations(uuid,uuid)',
       $old$         d.state, d.is_broken
    FROM counting AS d
    JOIN first AS f ON f.number <= d.number;$old$,
       $new$         d.state, d.is_broken AND NOT d.accepted
    FROM counting AS d
    LEFT JOIN first AS f ON f.number <= d.number
   WHERE f.id IS NOT NULL OR d.accepted;$new$),
      ('tenant_guard.read_bank_reconciliations(uuid,uuid)',
       $old$                            'earlier_changed_to', b.changed -> r.id::TEXT ->> 'earlier_end_date',
$old$,
       $new$                            'evidence_accepted', CASE
                              WHEN (b.changed -> r.id::TEXT ->> 'evidence_changed')::BOOLEAN
                                THEN r.id IN (
                                  SELECT x.reconciliation_id
                                    FROM private.bank_evidence_accepted(v_ctx.tenant_id, b.id) AS x)
                              ELSE FALSE END,
                            'earlier_changed_to', b.changed -> r.id::TEXT ->> 'earlier_end_date',
$new$),
      ('private.accounting_close_view(uuid,uuid,bigint,date)',
       $old$    'statements', pg_catalog.jsonb_build_array(
$old$,
       $new$    'bank_accounts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_id', b.account_id, 'status', b.status,
                 'reconciled_through', b.reconciled_through,
                 'reconciliation_id', b.reconciliation_id, 'difference', b.difference,
                 'changes_sha256', b.changes_sha256, 'changes', b.changes,
                 'may_accept', b.may_accept)
               ORDER BY b.number COLLATE "C", b.account_id), '[]'::JSONB)
        FROM private.close_bank_account_states(
          p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS b),
    'year_end_exception', CASE WHEN m.closes_year THEN (
      SELECT pg_catalog.jsonb_build_object(
               'amount', e.amount, 'policy_version', e.policy_version)
        FROM private.close_year_end_exception(p_tenant_id, p_legal_entity_id) AS e) END,
    'statements', pg_catalog.jsonb_build_array(
$new$),
      ('tenant_guard.read_accounting_close(uuid,uuid,date)',
       $old$    'second_person_asked', v_second.asked,
$old$,
       $new$    'may_accept_exceptions', COALESCE(
      ARRAY['accounting.manage_setup', 'accounting.confirm_policy']
        <@ authz.assignment_capabilities(v_ctx.assignment_id), FALSE),
    'second_person_asked', v_second.asked,
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$        WHERE pg_catalog.pg_input_is_valid(c.id, 'uuid') IS NOT TRUE) THEN
$old$,
       $new$        WHERE pg_catalog.pg_input_is_valid(c.id, 'uuid') IS NOT TRUE)
     OR COALESCE(pg_catalog.jsonb_typeof(p_attestation -> 'exceptions'), 'array') <> 'array'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_array_elements(p_attestation -> 'exceptions') AS x(item)
        WHERE (pg_catalog.pg_input_is_valid(x.item ->> 'account_id', 'uuid')
               AND pg_catalog.jsonb_typeof(x.item -> 'reason') = 'string') IS NOT TRUE)
     OR (
       SELECT pg_catalog.count(*) > 200
              OR pg_catalog.count(*)
                 <> pg_catalog.count(DISTINCT (x.item ->> 'account_id')::UUID)
         FROM pg_catalog.jsonb_array_elements(p_attestation -> 'exceptions') AS x(item)) THEN
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$  v_codes TEXT[];
$old$,
       $new$  v_codes TEXT[];
  v_exceptions JSONB;
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$old$,
       $new$  v_exceptions := (
    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'account_id', (x.item ->> 'account_id')::UUID,
               'reason', pg_catalog.btrim(x.item ->> 'reason', E' \t\r\n'))
             ORDER BY (x.item ->> 'account_id')::UUID), '[]'::JSONB)
      FROM pg_catalog.jsonb_array_elements(p_attestation -> 'exceptions') AS x(item));

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$    pg_catalog.hashtextextended('accounting_mapping:' || v_ctx.tenant_id::TEXT, 0));
$old$,
       $new$    pg_catalog.hashtextextended('accounting_mapping:' || v_ctx.tenant_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0));
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$             AND r.content::JSONB #> '{cards,accounts}' = pg_catalog.to_jsonb(v_cards)
$old$,
       $new$             AND r.content::JSONB #> '{cards,accounts}' = pg_catalog.to_jsonb(v_cards)
             AND (
               SELECT COALESCE(pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'account_id', x.item -> 'account_id', 'reason', x.item -> 'reason')
                        ORDER BY x.place), '[]'::JSONB)
                 FROM pg_catalog.jsonb_array_elements(r.content::JSONB -> 'exceptions')
                      WITH ORDINALITY AS x(item, place)) = v_exceptions
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$     WHERE (f.finding ->> 'state' = 'clear') IS NOT TRUE
$old$,
       $new$     WHERE (f.finding ->> 'state' = 'clear') IS NOT TRUE
       AND (f.finding ->> 'state' = 'open'
            AND f.finding ->> 'code' IN ('bank_accounts', 'bank_accounts_at_year_end')
            AND NOT EXISTS (
              SELECT 1 FROM pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
               WHERE b.item ->> 'status' <> 'reconciled'
                 AND ((b.item -> 'may_accept')::BOOLEAN
                      AND v_exceptions @> pg_catalog.jsonb_build_array(
                        pg_catalog.jsonb_build_object('account_id', b.item -> 'account_id'))
                     ) IS NOT TRUE)) IS NOT TRUE
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$    WHEN v_second.asked AND v_second.prepared THEN 'close_needs_second_person'
$old$,
       $new$    WHEN v_second.asked AND v_second.prepared THEN 'close_needs_second_person'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
       WHERE NOT (v_view -> 'bank_accounts') @> pg_catalog.jsonb_build_array(
         pg_catalog.jsonb_build_object(
           'account_id', x.item -> 'account_id', 'may_accept', TRUE))) THEN 'exception_not_possible'
    WHEN v_exceptions <> '[]'::JSONB
      AND ('accounting.confirm_policy'
           = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
      THEN 'exception_needs_authority'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
       WHERE x.item ->> 'reason' !~ '[^[:space:]]') THEN 'exception_reason_missing'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
       WHERE pg_catalog.char_length(x.item ->> 'reason') > 500) THEN 'exception_reason_too_long'
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$    v_view || pg_catalog.jsonb_build_object('view_sha256', p_view_sha256), v_cards);
$old$,
       $new$    v_view || pg_catalog.jsonb_build_object(
      'view_sha256', p_view_sha256,
      'exceptions', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 x.item || pg_catalog.jsonb_build_object(
                   'status', b.item -> 'status',
                   'reconciled_through', b.item -> 'reconciled_through',
                   'reconciliation_id', b.item -> 'reconciliation_id',
                   'difference', COALESCE(
                     NULLIF(b.item -> 'difference', 'null'::JSONB), '"unknown"'::JSONB),
                   'policy_version', v_view #> '{year_end_exception,policy_version}')
                 ORDER BY x.place), '[]'::JSONB)
          FROM pg_catalog.jsonb_array_elements(v_exceptions) WITH ORDINALITY AS x(item, place)
          JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
            ON b.item -> 'account_id' = x.item -> 'account_id')), v_cards);
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex')
  );
$old$,
       $new$    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex')
  );

  PERFORM private.accept_bank_evidence(
            v_ctx, (b.item ->> 'reconciliation_id')::UUID,
            (p_period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            x.item ->> 'reason', p_command_id, p_correlation_id)
     FROM pg_catalog.jsonb_array_elements(v_exceptions) AS x(item)
     JOIN pg_catalog.jsonb_array_elements(v_view -> 'bank_accounts') AS b(item)
       ON b.item -> 'account_id' = x.item -> 'account_id'
    WHERE b.item ->> 'status' = 'evidence_changed';
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)',
       $old$      'command_id', p_command_id,
      'correlation_id', p_correlation_id
$old$,
       $new$      'accepted_accounts', pg_catalog.jsonb_path_query_array(v_exceptions, '$[*].account_id'),
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
$new$)
      ) AS v(target, old_text, new_text)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.length(v_definition)
         - pg_catalog.length(pg_catalog.replace(v_definition, change.old_text, ''))
       <> pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of %: %', change.target, change.old_text;
    END IF;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE pg_catalog.replace(v_definition, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$patch$;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_bank_evidence_changes(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID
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
  v_scope RECORD;
  v_work private.bank_reconciliations;
  v_starts_on DATE;
  v_changes JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  SELECT r.* INTO v_work
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_scope.legal_entity_id
     AND r.native_preparation = v_scope.native_preparation
     AND r.id = p_reconciliation_id
     AND r.state <> 'dropped';

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.starts_on INTO v_starts_on
    FROM private.bank_reconciliation_start(v_ctx.tenant_id, v_work.id) AS s;

  v_changes := private.bank_evidence_change_list(
    v_ctx.tenant_id, v_work.bank_account_id, v_work.id);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id,
    'reconciliation_id', v_work.id,
    'revision', v_work.revision,
    'state', v_work.state,
    'closed_month', (
      SELECT pg_catalog.max(p.period_start)
        FROM private.native_periods(
          v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation, v_scope.today) AS p
       WHERE p.state = 'hard_closed'
         AND p.period_end >= v_starts_on
         AND p.period_start <= v_work.end_date),
    'may_accept', COALESCE(
      ARRAY['accounting.manage_setup', 'accounting.confirm_policy']
        <@ authz.assignment_capabilities(v_ctx.assignment_id), FALSE),
    'is_accepted', EXISTS (
      SELECT 1
        FROM private.bank_evidence_accepted(v_ctx.tenant_id, v_work.bank_account_id) AS a
       WHERE a.reconciliation_id = v_work.id),
    'changes_sha256', pg_catalog.encode(pg_catalog.sha256(
      pg_catalog.convert_to(v_changes::TEXT, 'UTF8')), 'hex'),
    'found', pg_catalog.jsonb_array_length(v_changes),
    'items', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'observation_id', o.observation_id, 'change', o.change,
                 'date', o.bank_date, 'amount', o.amount, 'description', o.description) ORDER BY o.place), '[]'::JSONB)
        FROM (
          SELECT n.observation_id, n.bank_date, n.description, k.item ->> 'change' AS change,
                 CASE n.direction WHEN 'money_in' THEN n.amount_minor ELSE -n.amount_minor END
                   AS amount,
                 pg_catalog.row_number() OVER (
                   ORDER BY n.bank_date, k.item ->> 'change' DESC, n.observation_id) AS place
            FROM pg_catalog.jsonb_array_elements(v_changes) AS k(item)
            JOIN private.bank_evidence_observations AS n
              ON n.tenant_id = v_ctx.tenant_id
             AND n.observation_id = (k.item ->> 'observation_id')::UUID
        ) AS o),
    'exceptions', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'sequence', x.sequence, 'reason', x.reason, 'accepted_at', x.accepted_at,
                 'accepted_by_name', NULLIF(
                   private.profile_display_name(x.accepted_by), x.accepted_by::TEXT),
                 'command_id', x.command_id,
                 'counts_now', x.revision = v_work.revision)
               ORDER BY x.sequence DESC), '[]'::JSONB)
        FROM private.bank_evidence_exceptions AS x
       WHERE x.tenant_id = v_ctx.tenant_id AND x.reconciliation_id = v_work.id));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_bank_evidence_changes(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_bank_evidence_changes(UUID, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION tenant_guard.read_bank_evidence_changes(UUID, UUID, UUID) IS
  'Which bank rows of a reconciliation are gone or new since it was finished, whether a closed month keeps it from being reopened, and what a person accepted (AL-3702).';

CREATE FUNCTION tenant_guard.accept_bank_evidence_change(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_expected_revision BIGINT,
  p_changes_sha256 TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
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
  v_scope RECORD;
  v_work private.bank_reconciliations;
  v_given private.bank_evidence_exceptions;
  v_reason TEXT;
  v_starts_on DATE;
  v_changes JSONB;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF (p_command_id IS NOT NULL
      AND p_correlation_id IS NOT NULL
      AND p_reconciliation_id IS NOT NULL
      AND p_expected_revision >= 1
      AND p_changes_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_evidence_acceptance_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.confirm_policy');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0));

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  SELECT r.* INTO v_work
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_scope.legal_entity_id
     AND r.native_preparation = v_scope.native_preparation
     AND r.id = p_reconciliation_id
     AND r.state <> 'dropped'
     FOR SHARE OF r;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT x.* INTO v_given
    FROM private.bank_evidence_exceptions AS x
   WHERE x.tenant_id = v_ctx.tenant_id AND x.command_id = p_command_id
   LIMIT 1;

  IF FOUND THEN
    IF (v_given.reconciliation_id = v_work.id
        AND v_given.accepted_by = v_ctx.actor_id
        AND v_given.revision = p_expected_revision
        AND v_given.reason = v_reason
        AND pg_catalog.encode(pg_catalog.sha256(
              pg_catalog.convert_to(v_given.changes::TEXT, 'UTF8')), 'hex') = p_changes_sha256
       ) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_scope.legal_entity_id, 'reconciliation_id', v_work.id,
      'revision', v_given.revision);
  END IF;

  v_changes := private.bank_evidence_change_list(
    v_ctx.tenant_id, v_work.bank_account_id, v_work.id);

  IF v_work.revision <> p_expected_revision
     OR p_changes_sha256 <> pg_catalog.encode(pg_catalog.sha256(
          pg_catalog.convert_to(v_changes::TEXT, 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT s.starts_on INTO v_starts_on
    FROM private.bank_reconciliation_start(v_ctx.tenant_id, v_work.id) AS s;

  v_problem := COALESCE(
    private.native_books_hold(
      v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation),
    CASE
      WHEN v_work.state <> 'finished' THEN 'is_not_finished'
      WHEN v_changes = '[]'::JSONB THEN 'nothing_changed'
      WHEN NOT EXISTS (
        SELECT 1
          FROM private.native_periods(
            v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation, v_scope.today) AS p
         WHERE p.state = 'hard_closed'
           AND p.period_end >= v_starts_on
           AND p.period_start <= v_work.end_date) THEN 'month_not_closed'
      WHEN EXISTS (
        SELECT 1
          FROM private.bank_evidence_accepted(v_ctx.tenant_id, v_work.bank_account_id) AS a
         WHERE a.reconciliation_id = v_work.id) THEN 'already_accepted'
      WHEN v_reason IS NULL THEN 'reason_missing'
      WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    END);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  PERFORM private.accept_bank_evidence(
    v_ctx, v_work.id, v_starts_on, v_reason, p_command_id, p_correlation_id);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id, 'reconciliation_id', v_work.id,
    'revision', v_work.revision);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION tenant_guard.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID) IS
  'A person with finance authority accepts, with a reason, that the bank evidence of a reconciliation in a closed month changed. Later reconciliations then no longer wait for it; the reconciliation stays shown as changed (AL-3702).';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_bank_evidence_changes(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_bank_evidence_changes(
    p_tenant_id, p_legal_entity_id, p_reconciliation_id);
$$;
REVOKE ALL ON FUNCTION public.read_bank_evidence_changes(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_bank_evidence_changes(UUID, UUID, UUID) TO authenticated;
COMMENT ON FUNCTION public.read_bank_evidence_changes(UUID, UUID, UUID) IS
  'Which bank rows of a reconciliation changed since it was finished, and what a person accepted (AL-3702).';

CREATE FUNCTION public.accept_bank_evidence_change(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_expected_revision BIGINT,
  p_changes_sha256 TEXT,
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
  SELECT tenant_guard.accept_bank_evidence_change(
    p_tenant_id, p_legal_entity_id, p_reconciliation_id, p_expected_revision, p_changes_sha256,
    p_reason, p_command_id, p_correlation_id);
$$;
REVOKE ALL ON FUNCTION public.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION public.accept_bank_evidence_change(UUID, UUID, UUID, BIGINT, TEXT, TEXT, UUID, UUID) IS
  'Accepts changed bank evidence of a reconciliation in a closed month, with a reason (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
