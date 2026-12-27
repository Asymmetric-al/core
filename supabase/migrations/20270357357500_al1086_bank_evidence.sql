-- AL-1086 (Phase 20, P20-46, D10): bank statements and staff-confirmed evidence.
--
-- It works for every Legal Entity, whoever keeps its books, and asks for no
-- connection, no Native books and no started accounting setup. It is evidence and
-- no bank register: nothing here holds a balance, matches a row or edits one.
--
-- 1. private.tenant_bank_accounts: an entity's bank accounts, the table that Phase
--    15 (D6, #780) names, made once by the ticket that came first. It holds a
--    label, at most the last four digits and one currency. A label with more than
--    four digits is refused, so a full account number cannot stand in it. The
--    guard has no UPDATE: whoever needs to change or close an account adds that.
-- 2. private.bank_statements: one imported file, how the person said it is to be
--    read, which of its rows moved no money and were left out, and what came of
--    it. private.bank_statement_withdrawals: a statement
--    that was withdrawn, or that another file replaced. A statement without such
--    a row is live.
-- 3. private.bank_evidence_observations: one row per observation, never changed.
--    source_lane says where it comes from: a statement, or a staff member's own
--    word. A changed, removed or withdrawn one gets a successor in the same lane
--    and account. The newest one of a line counts, unless its standing is
--    withdrawn. A successor with that standing repeats what it withdraws.
-- 4. private.bank_statement_repeats: the rows of a file that were here already.
--    They add no observation, but the file vouches for the one that is there. So
--    withdrawing a statement withdraws only what no other live statement holds.
--    When an earlier row counts again, it comes back as a new observation of one
--    live statement that held it, and the others that held it vouch for that one.
--    So does a row that gets the bank's own reference from a later file: a
--    successor with the same facts and that reference, held by the same statements.
--
-- When two rows are the same. Only within one bank account, and only:
--   a. when both carry the bank's own reference, the column the person said is
--      different in every row, and the references are equal; else
--   b. when every cell of the two rows is equal and they have the same place among
--      the equal rows of their files. Two equal withdrawals in one file are
--      therefore two rows, and the same two in the next file are the same two.
-- Where that can fail, for a file without the bank's own reference: the bank words
-- a row differently in its next export, or shows a running balance or a column
-- more, and the row comes in twice; or one file ends and the next begins inside a
-- day, and two different but fully equal rows of that day, one in each, count as
-- one. No amount, date or description decides, so Core does not guess.
-- check_bank_statement therefore says which live statements cover the same days,
-- which rows it takes as here already, which are changed or new inside those
-- statements and how many of their rows this file lacks. It shows the known rows
-- without a reference that fall on the first or last day of such a statement. The
-- import takes only the comparison the person saw: its digest covers the rows as
-- they were read, those statements, what each row was found to be and the rows a
-- replacement lets go. A bank reference that comes back with other facts replaces the
-- earlier row only when the person accepts it. A row that matches one counted row by
-- a and another by b is refused, and the answer names the statement with the other
-- one: Core cannot join two observations, so that statement has to go first.
--
-- What the database proves, and what stays the server's word. The file is a kind of
-- the private file store (AL-2437), bank_statement. The import proves in its own
-- transaction, with the row of the file locked, that this person uploaded it to
-- this organization as that kind, that the store checked it and still holds the
-- checked object, and that it has the digest the store recorded. After the last
-- answer that can refuse it keeps the file, compares the digest and the size the
-- store kept with those it was given, and undoes everything when they differ. A
-- foreign key holds statement and file together. That the rows, their
-- number and the rows left out are what the file says is the server's word: the
-- database checks their shape and cannot read a file. A person who may import may
-- also write the file, so rows sent past the server claim no more than a file
-- would, and the kept file contradicts them.
--
-- The browser's name of a file often holds the full account number. This kind takes
-- one name only, bank-statement.csv, so no other enters a row or a download.
--
-- Rights: accounting.view reads. accounting.manage_setup adds an account, checks,
-- imports, confirms and withdraws, and adds and opens the files. A file opens only
-- for a person who may act for the Legal Entity of a statement made from it. The
-- command that opens one asks only that the caller is staff, and leaves the right to
-- the store, so that a refused opening is recorded too. A file
-- that was imported for an entity in which a person may not act is refused without
-- naming the account. A description, an explanation or a reason can
-- hold a person's name: it stays in its row and never enters audit_logs.
--
-- Locks. A command that writes takes the tenant row FOR SHARE, the assignment FOR
-- SHARE, then accounting_bank_evidence:<tenant> and, for an import, the row of its
-- file, and no other lock of the accounting area. Giving, a release, a posting, a chart or a policy never take
-- that one, so a long import holds back only other bank evidence of the same
-- organization. No import touches public.legal_entities: only a new account does.
-- The public functions that check, import and withdraw a statement set their own
-- statement_timeout, which PostgREST applies to the request in place of the 8 s of
-- the authenticated role: 50,000 rows need about 6 s of processor time.
-- This file takes SHARE ROW EXCLUSIVE on public.tenants, public.legal_entities,
-- public.currency_metadata and private.stored_files while the empty tables are
-- created. lock_timeout = '5s' stops rather than queue
-- behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run
-- stops at its first statement, the row in private.file_kinds, with SQLSTATE 23505
-- (unique_violation) and changes nothing. Whether the file has committed:
-- SELECT to_regclass('private.bank_evidence_observations') IS NOT NULL;
-- Down: rollback_20270357357500_al1086_bank_evidence.sql, which refuses while any
-- bank account or uploaded statement file exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

INSERT INTO private.file_kinds (
  kind, bucket, add_by, read_by, hold_by, retention_class, max_bytes, content_types
)
VALUES (
  'bank_statement', 'private-files', ARRAY['accounting.manage_setup'],
  ARRAY['accounting.manage_setup'], ARRAY[]::TEXT[], 'bank_statement_evidence', 15728640,
  ARRAY['text/csv']
);

CREATE FUNCTION private.bank_account_text_problem(p_label TEXT, p_last4 TEXT, p_currency TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN (p_label ~ '[^[:space:]]'
                 AND p_label !~ '[[:cntrl:]]'
                 AND p_label = pg_catalog.btrim(p_label)
                 AND pg_catalog.char_length(p_label) <= 80) IS NOT TRUE
             THEN 'account_label_invalid'
           WHEN pg_catalog.char_length(
                  pg_catalog.regexp_replace(
                    pg_catalog.normalize(p_label, 'NFKC'), '[^[:digit:]]', '', 'g')) > 4
             THEN 'account_label_has_number'
           WHEN p_last4 !~ '^[0-9]{4}$'
             THEN 'account_last4_invalid'
           WHEN (p_currency ~ '^[a-z]{3}$') IS NOT TRUE
             THEN 'account_currency_invalid'
         END;
$$;

CREATE TABLE private.tenant_bank_accounts (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  id UUID NOT NULL,
  label TEXT NOT NULL,
  last4 TEXT,
  currency TEXT NOT NULL
    CONSTRAINT tenant_bank_accounts_currency_fk
      REFERENCES public.currency_metadata (code) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL,
  created_by UUID NOT NULL,
  created_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT tenant_bank_accounts_scope_key
    UNIQUE (tenant_id, legal_entity_id, id, currency),
  CONSTRAINT tenant_bank_accounts_text_check
    CHECK (private.bank_account_text_problem(label, last4, currency) IS NULL),
  CONSTRAINT tenant_bank_accounts_legal_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX tenant_bank_accounts_label_key
  ON private.tenant_bank_accounts
    (tenant_id, legal_entity_id, pg_catalog.lower(label));

COMMENT ON TABLE private.tenant_bank_accounts IS
  'The bank accounts of a Legal Entity: a label, at most the last four digits and one currency, never a full account or routing number. Phase 15 (#780) and Phase 20 share it (AL-1086).';

CREATE TABLE private.bank_statements (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  bank_account_id UUID NOT NULL,
  currency TEXT NOT NULL,
  statement_id UUID NOT NULL,
  file_kind TEXT NOT NULL DEFAULT 'bank_statement'
    CONSTRAINT bank_statements_file_kind_check CHECK (file_kind = 'bank_statement'),
  file_id UUID NOT NULL,
  file_sha256 TEXT NOT NULL
    CONSTRAINT bank_statements_file_sha256_check CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  reading JSONB NOT NULL
    CONSTRAINT bank_statements_reading_check CHECK (
      pg_catalog.jsonb_typeof(reading) = 'object'
      AND pg_catalog.char_length(reading::TEXT) <= 4000
    ),
  rows_sha256 TEXT NOT NULL,
  comparison_sha256 TEXT NOT NULL,
  first_date DATE NOT NULL,
  last_date DATE NOT NULL,
  row_count INTEGER NOT NULL,
  new_count INTEGER NOT NULL,
  changed_count INTEGER NOT NULL,
  repeated_count INTEGER NOT NULL,
  left_out_rows INTEGER[] NOT NULL,
  replaces_statement_id UUID,
  accepts_changes BOOLEAN NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL,
  imported_by UUID NOT NULL,
  imported_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, statement_id),
  CONSTRAINT bank_statements_scope_key
    UNIQUE (tenant_id, legal_entity_id, bank_account_id, currency, statement_id),
  CONSTRAINT bank_statements_counts_check CHECK (
    row_count >= 1
    AND row_count + pg_catalog.cardinality(left_out_rows) <= 50000
    AND LEAST(new_count, changed_count, repeated_count) >= 0
    AND new_count + changed_count + repeated_count = row_count
    AND (changed_count = 0 OR accepts_changes)
  ),
  CONSTRAINT bank_statements_dates_check CHECK (first_date <= last_date),
  CONSTRAINT bank_statements_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency)
    REFERENCES private.tenant_bank_accounts (tenant_id, legal_entity_id, id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT bank_statements_file_fk
    FOREIGN KEY (tenant_id, file_kind, file_id)
    REFERENCES private.stored_files (tenant_id, kind, id) ON DELETE RESTRICT,
  CONSTRAINT bank_statements_replaces_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency, replaces_statement_id)
    REFERENCES private.bank_statements
      (tenant_id, legal_entity_id, bank_account_id, currency, statement_id)
    ON DELETE RESTRICT
);

CREATE INDEX bank_statements_file_idx
  ON private.bank_statements (tenant_id, file_sha256);
CREATE INDEX bank_statements_stored_file_idx
  ON private.bank_statements (tenant_id, file_kind, file_id);

COMMENT ON TABLE private.bank_statements IS
  'One imported bank statement file, how it was read and how many of its rows were new, changed or here already. Its id is the id of the command that imported it (AL-1086).';
COMMENT ON COLUMN private.bank_statements.left_out_rows IS
  'The rows of the file that moved no money, such as a waived fee. They are no observation.';

CREATE TABLE private.bank_statement_withdrawals (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  bank_account_id UUID NOT NULL,
  currency TEXT NOT NULL,
  statement_id UUID NOT NULL,
  replaced_by_statement_id UUID,
  reason TEXT
    CONSTRAINT bank_statement_withdrawals_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  command_id UUID NOT NULL,
  withdrawn_count INTEGER NOT NULL
    CONSTRAINT bank_statement_withdrawals_withdrawn_check CHECK (withdrawn_count >= 0),
  restored_count INTEGER NOT NULL
    CONSTRAINT bank_statement_withdrawals_restored_check CHECK (restored_count >= 0),
  withdrawn_at TIMESTAMPTZ NOT NULL,
  withdrawn_by UUID NOT NULL,
  withdrawn_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, statement_id),
  CONSTRAINT bank_statement_withdrawals_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT bank_statement_withdrawals_kind_check CHECK (
    CASE WHEN replaced_by_statement_id IS NULL THEN reason IS NOT NULL
         ELSE reason IS NULL AND command_id = replaced_by_statement_id
              AND replaced_by_statement_id <> statement_id
    END
  ),
  CONSTRAINT bank_statement_withdrawals_statement_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency, statement_id)
    REFERENCES private.bank_statements
      (tenant_id, legal_entity_id, bank_account_id, currency, statement_id)
    ON DELETE RESTRICT,
  CONSTRAINT bank_statement_withdrawals_replaced_by_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency, replaced_by_statement_id)
    REFERENCES private.bank_statements
      (tenant_id, legal_entity_id, bank_account_id, currency, statement_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE private.bank_statement_withdrawals IS
  'A bank statement that no longer counts, because a person withdrew it with a reason or imported another file in its place (AL-1086).';

-- An import compares and writes as many as 50,000 rows. While this table is young, or
-- after a vacuum that found it empty, the planner believes that any index costs
-- nothing and can read the whole organization once per row. So the functions that
-- compare and write whole statements turn nested loops off and join whole sets, and
-- the check on each insert looks rows up by one index only.
CREATE TABLE private.bank_evidence_observations (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  bank_account_id UUID NOT NULL,
  currency TEXT NOT NULL,
  observation_id UUID NOT NULL,
  source_lane TEXT NOT NULL,
  standing TEXT NOT NULL
    CONSTRAINT bank_evidence_observations_standing_check
      CHECK (standing IN ('observed', 'withdrawn')),
  booking_status TEXT NOT NULL
    CONSTRAINT bank_evidence_observations_status_check
      CHECK (booking_status IN ('posted', 'pending')),
  bank_date DATE NOT NULL
    CONSTRAINT bank_evidence_observations_date_check
      CHECK (bank_date BETWEEN DATE '1900-01-01' AND DATE '9999-12-31'),
  direction TEXT NOT NULL
    CONSTRAINT bank_evidence_observations_direction_check
      CHECK (direction IN ('money_in', 'money_out')),
  amount_minor BIGINT NOT NULL
    CONSTRAINT bank_evidence_observations_amount_check
      CHECK (amount_minor BETWEEN 1 AND 99999999999999),
  description TEXT,
  bank_reference TEXT,
  statement_id UUID,
  row_number INTEGER,
  row_sha256 TEXT,
  row_place INTEGER,
  explanation TEXT
    CONSTRAINT bank_evidence_observations_explanation_check CHECK (
      explanation ~ '[^[:space:]]' AND pg_catalog.char_length(explanation) <= 500
    ),
  withdrawal_reason TEXT
    CONSTRAINT bank_evidence_observations_reason_check CHECK (
      withdrawal_reason ~ '[^[:space:]]' AND pg_catalog.char_length(withdrawal_reason) <= 500
    ),
  supersedes_observation_id UUID,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (observation_id, tenant_id),
  CONSTRAINT bank_evidence_observations_lane_check CHECK (
    CASE source_lane
      WHEN 'statement_import' THEN
        pg_catalog.num_nulls(statement_id, row_number, row_sha256, row_place) = 0
        AND pg_catalog.num_nonnulls(explanation, withdrawal_reason) = 0
      WHEN 'staff_confirmed' THEN
        pg_catalog.num_nonnulls(
          statement_id, row_number, row_sha256, row_place, description, bank_reference) = 0
        AND explanation IS NOT NULL
        AND booking_status = 'posted'
        AND (withdrawal_reason IS NOT NULL) = (standing = 'withdrawn')
      ELSE FALSE
    END
  ),
  CONSTRAINT bank_evidence_observations_withdrawn_check
    CHECK (standing = 'observed' OR supersedes_observation_id IS NOT NULL),
  CONSTRAINT bank_evidence_observations_row_check CHECK (
    row_number >= 1 AND row_place >= 1 AND row_sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT bank_evidence_observations_text_check CHECK (
    description ~ '[^[:space:]]' AND description !~ '[[:cntrl:]]'
    AND pg_catalog.char_length(description) <= 1000
  ),
  CONSTRAINT bank_evidence_observations_reference_check CHECK (
    bank_reference ~ '[^[:space:]]' AND bank_reference !~ '[[:cntrl:]]'
    AND pg_catalog.char_length(bank_reference) <= 200
  ),
  CONSTRAINT bank_evidence_observations_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency)
    REFERENCES private.tenant_bank_accounts (tenant_id, legal_entity_id, id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT bank_evidence_observations_statement_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency, statement_id)
    REFERENCES private.bank_statements
      (tenant_id, legal_entity_id, bank_account_id, currency, statement_id)
    ON DELETE RESTRICT,
  CONSTRAINT bank_evidence_observations_supersedes_fk
    FOREIGN KEY (supersedes_observation_id, tenant_id)
    REFERENCES private.bank_evidence_observations (observation_id, tenant_id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX bank_evidence_observations_one_successor_key
  ON private.bank_evidence_observations (supersedes_observation_id, tenant_id)
  WHERE supersedes_observation_id IS NOT NULL;
CREATE INDEX bank_evidence_observations_row_idx
  ON private.bank_evidence_observations (row_sha256, row_place, bank_account_id)
  WHERE row_sha256 IS NOT NULL;
CREATE INDEX bank_evidence_observations_reference_idx
  ON private.bank_evidence_observations (bank_reference, bank_account_id)
  WHERE bank_reference IS NOT NULL;
CREATE INDEX bank_evidence_observations_statement_idx
  ON private.bank_evidence_observations (statement_id)
  WHERE statement_id IS NOT NULL;
CREATE INDEX bank_evidence_observations_newest_idx
  ON private.bank_evidence_observations
    (legal_entity_id, bank_date DESC, observation_id DESC);

COMMENT ON TABLE private.bank_evidence_observations IS
  'What a bank statement, or a staff member, says happened on a bank account. Rows never change; a successor in the same lane replaces or withdraws one. A pending or withdrawn row can never confirm a Bank Match (AL-1086).';
COMMENT ON COLUMN private.bank_evidence_observations.source_lane IS
  'statement_import: read from a statement file. staff_confirmed: a staff member''s own word, never proof from a bank or a provider.';
COMMENT ON COLUMN private.bank_evidence_observations.description IS
  'The bank''s own words. They can name a donor or a worker: never copy them into a log, an audit row, a job or an address.';

CREATE TABLE private.bank_statement_repeats (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  statement_id UUID NOT NULL,
  row_number INTEGER NOT NULL
    CONSTRAINT bank_statement_repeats_row_check CHECK (row_number >= 1),
  observation_id UUID NOT NULL,
  PRIMARY KEY (statement_id, row_number, observation_id, tenant_id),
  CONSTRAINT bank_statement_repeats_once_key
    UNIQUE (observation_id, statement_id, tenant_id),
  CONSTRAINT bank_statement_repeats_statement_fk
    FOREIGN KEY (tenant_id, statement_id)
    REFERENCES private.bank_statements (tenant_id, statement_id) ON DELETE RESTRICT,
  CONSTRAINT bank_statement_repeats_observation_fk
    FOREIGN KEY (tenant_id, observation_id)
    REFERENCES private.bank_evidence_observations (tenant_id, observation_id)
    ON DELETE RESTRICT
);

COMMENT ON TABLE private.bank_statement_repeats IS
  'The rows of a statement that were here already, or that count again as an observation of another statement. They add no observation, but the statement vouches for the one that is there (AL-1086).';

ALTER TABLE private.tenant_bank_accounts OWNER TO postgres;
ALTER TABLE private.tenant_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.tenant_bank_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.tenant_bank_accounts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.tenant_bank_accounts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.tenant_bank_accounts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER tenant_bank_accounts_no_mutate
  BEFORE UPDATE OR DELETE ON private.tenant_bank_accounts
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.tenant_bank_accounts ENABLE ALWAYS TRIGGER tenant_bank_accounts_no_mutate;

CREATE TRIGGER tenant_bank_accounts_no_truncate
  BEFORE TRUNCATE ON private.tenant_bank_accounts
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.tenant_bank_accounts ENABLE ALWAYS TRIGGER tenant_bank_accounts_no_truncate;

ALTER TABLE private.bank_statements OWNER TO postgres;
ALTER TABLE private.bank_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_statements FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_statements
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_statements TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_statements
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_statements_no_mutate
  BEFORE UPDATE OR DELETE ON private.bank_statements
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_statements ENABLE ALWAYS TRIGGER bank_statements_no_mutate;

CREATE TRIGGER bank_statements_no_truncate
  BEFORE TRUNCATE ON private.bank_statements
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_statements ENABLE ALWAYS TRIGGER bank_statements_no_truncate;

ALTER TABLE private.bank_statement_withdrawals OWNER TO postgres;
ALTER TABLE private.bank_statement_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_statement_withdrawals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_statement_withdrawals
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_statement_withdrawals TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_statement_withdrawals
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_statement_withdrawals_no_mutate
  BEFORE UPDATE OR DELETE ON private.bank_statement_withdrawals
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_statement_withdrawals ENABLE ALWAYS TRIGGER bank_statement_withdrawals_no_mutate;

CREATE TRIGGER bank_statement_withdrawals_no_truncate
  BEFORE TRUNCATE ON private.bank_statement_withdrawals
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_statement_withdrawals ENABLE ALWAYS TRIGGER bank_statement_withdrawals_no_truncate;

ALTER TABLE private.bank_evidence_observations OWNER TO postgres;
ALTER TABLE private.bank_evidence_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_evidence_observations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_evidence_observations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_evidence_observations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_evidence_observations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_evidence_observations_no_mutate
  BEFORE UPDATE OR DELETE ON private.bank_evidence_observations
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_evidence_observations ENABLE ALWAYS TRIGGER bank_evidence_observations_no_mutate;

CREATE TRIGGER bank_evidence_observations_no_truncate
  BEFORE TRUNCATE ON private.bank_evidence_observations
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_evidence_observations ENABLE ALWAYS TRIGGER bank_evidence_observations_no_truncate;

ALTER TABLE private.bank_statement_repeats OWNER TO postgres;
ALTER TABLE private.bank_statement_repeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_statement_repeats FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_statement_repeats
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_statement_repeats TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_statement_repeats
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_statement_repeats_no_mutate
  BEFORE UPDATE OR DELETE ON private.bank_statement_repeats
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_statement_repeats ENABLE ALWAYS TRIGGER bank_statement_repeats_no_mutate;

CREATE TRIGGER bank_statement_repeats_no_truncate
  BEFORE TRUNCATE ON private.bank_statement_repeats
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_statement_repeats ENABLE ALWAYS TRIGGER bank_statement_repeats_no_truncate;

CREATE FUNCTION private.bank_evidence_legal_entity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT legal_entity_id UUID,
  OUT problem TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN named.anyway THEN p_legal_entity_id ELSE e.legal_entity_id END,
         CASE WHEN named.anyway THEN NULL ELSE e.problem END
    FROM private.accounting_legal_entity(p_tenant_id, p_legal_entity_id) AS e
   CROSS JOIN LATERAL (
     SELECT p_legal_entity_id IS NOT NULL
            AND e.problem IS NOT DISTINCT FROM 'multi_entity_not_ready' AS anyway
   ) AS named;
$$;

COMMENT ON FUNCTION private.bank_evidence_legal_entity(UUID, UUID) IS
  'The Legal Entity of a bank evidence command, by the rule of the accounting area. That rule waits with an organization that has more than one entity until one has started its setup. Bank evidence needs no setup, so an entity that is named, and that this staff member may work for, is taken (AL-1086).';

CREATE FUNCTION private.check_bank_evidence()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET enable_seqscan = off
SET enable_nestloop = on
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM added AS n
      JOIN private.bank_evidence_observations AS p
        ON p.tenant_id = n.tenant_id
       AND p.observation_id = n.supersedes_observation_id
     WHERE p.standing <> 'observed'
        OR p.source_lane <> n.source_lane
        OR p.bank_account_id <> n.bank_account_id
        OR (n.standing = 'withdrawn'
            AND (p.booking_status, p.bank_date, p.direction, p.amount_minor, p.description,
                 p.bank_reference, p.statement_id, p.row_number, p.row_sha256, p.row_place,
                 p.explanation)
                IS DISTINCT FROM
                (n.booking_status, n.bank_date, n.direction, n.amount_minor, n.description,
                 n.bank_reference, n.statement_id, n.row_number, n.row_sha256, n.row_place,
                 n.explanation))
  ) THEN
    RAISE EXCEPTION 'bank_evidence_observations: a successor follows a standing observation of its own lane and account, and a withdrawal repeats it'
      USING ERRCODE = '23514';
  ELSIF EXISTS (
    SELECT 1
      FROM added AS n
      JOIN private.bank_statement_withdrawals AS w
        ON w.tenant_id = n.tenant_id
       AND w.statement_id = n.statement_id
     WHERE n.standing = 'observed'
  ) THEN
    RAISE EXCEPTION 'bank_evidence_observations: a withdrawn statement vouches for nothing'
      USING ERRCODE = '23514';
  ELSIF EXISTS (
    SELECT 1
      FROM added AS n
     CROSS JOIN LATERAL (
        (SELECT o.observation_id, o.tenant_id, o.bank_account_id, o.standing
           FROM private.bank_evidence_observations AS o
          WHERE o.row_sha256 = n.row_sha256
            AND o.row_place = n.row_place
         OFFSET 0)
        UNION ALL
        (SELECT o.observation_id, o.tenant_id, o.bank_account_id, o.standing
           FROM private.bank_evidence_observations AS o
          WHERE o.bank_reference = n.bank_reference
            AND o.bank_account_id = n.bank_account_id
         OFFSET 0)
     ) AS same
     WHERE n.standing = 'observed'
       AND n.source_lane = 'statement_import'
       AND same.tenant_id = n.tenant_id
       AND same.bank_account_id = n.bank_account_id
       AND same.standing = 'observed'
       AND same.observation_id <> n.observation_id
       AND NOT EXISTS (
         SELECT 1 FROM private.bank_evidence_observations AS s
          WHERE s.supersedes_observation_id = same.observation_id)
       AND NOT EXISTS (
         SELECT 1 FROM private.bank_evidence_observations AS s
          WHERE s.supersedes_observation_id = n.observation_id)
  ) THEN
    RAISE EXCEPTION 'bank_evidence_observations: the same row of a bank account counts once'
      USING ERRCODE = '23505';
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER bank_evidence_observations_check
  AFTER INSERT ON private.bank_evidence_observations
  REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.check_bank_evidence();
ALTER TABLE private.bank_evidence_observations
  ENABLE ALWAYS TRIGGER bank_evidence_observations_check;

CREATE TYPE private.compared_bank_row AS (
  row_number INTEGER,
  bank_date DATE,
  direction TEXT,
  amount_minor BIGINT,
  booking_status TEXT,
  description TEXT,
  bank_reference TEXT,
  row_sha256 TEXT,
  row_place INTEGER,
  finding TEXT,
  observation_id UUID,
  other_observation_id UUID
);
ALTER TYPE private.compared_bank_row OWNER TO postgres;
REVOKE ALL ON TYPE private.compared_bank_row FROM PUBLIC;
GRANT USAGE ON TYPE private.compared_bank_row TO tenant_guard;

CREATE FUNCTION private.current_bank_rows(p_tenant_id UUID, p_bank_account_id UUID)
RETURNS SETOF private.bank_evidence_observations
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
  SELECT o.*
    FROM private.bank_evidence_observations AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.bank_account_id = p_bank_account_id
     AND o.source_lane = 'statement_import'
     AND o.standing = 'observed'
     AND NOT EXISTS (
       SELECT 1 FROM private.bank_evidence_observations AS s
        WHERE s.tenant_id = p_tenant_id
          AND s.bank_account_id = p_bank_account_id
          AND s.supersedes_observation_id = o.observation_id);
$$;

CREATE FUNCTION private.compare_bank_rows(
  p_tenant_id UUID,
  p_bank_account_id UUID,
  p_replaces_statement_id UUID,
  p_rows JSONB,
  p_left_out INTEGER[]
)
RETURNS private.compared_bank_row[]
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET enable_nestloop = off
SET jit = off
AS $$
DECLARE
  v_given private.compared_bank_row[];
  v_rows private.compared_bank_row[];
BEGIN
  IF (CASE WHEN pg_catalog.jsonb_typeof(p_rows) = 'array'
        THEN pg_catalog.jsonb_array_length(p_rows) >= 1
             AND pg_catalog.jsonb_array_length(p_rows)
                 + pg_catalog.cardinality(p_left_out) <= 50000
             AND p_left_out = ARRAY(
               SELECT DISTINCT n FROM pg_catalog.unnest(p_left_out) AS n
                WHERE n >= 1 ORDER BY n)
      END) IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_statement_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(ROW(
           r."row", r."date", r.direction, r.amount, r.status, r.description, r.reference,
           r.sha256, r.place, NULL, NULL, NULL
         )::private.compared_bank_row ORDER BY r."row")
    INTO v_given
    FROM pg_catalog.jsonb_to_recordset(p_rows) AS r(
      "row" INTEGER, "date" DATE, direction TEXT, amount BIGINT, status TEXT,
      description TEXT, reference TEXT, sha256 TEXT, place INTEGER);

  IF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(v_given) AS r
     WHERE (r.row_number >= 1
            AND r.bank_date BETWEEN DATE '1900-01-01' AND DATE '9999-12-31'
            AND r.direction IN ('money_in', 'money_out')
            AND r.amount_minor BETWEEN 1 AND 99999999999999
            AND r.booking_status IN ('posted', 'pending')
            AND r.row_sha256 ~ '^[0-9a-f]{64}$'
            AND r.row_place >= 1
           ) IS NOT TRUE
        OR (r.description ~ '[^[:space:]]' AND r.description !~ '[[:cntrl:]]'
            AND pg_catalog.char_length(r.description) <= 1000) IS FALSE
        OR (r.bank_reference ~ '[^[:space:]]' AND r.bank_reference !~ '[[:cntrl:]]'
            AND pg_catalog.char_length(r.bank_reference) <= 200) IS FALSE
  ) OR (
    SELECT pg_catalog.count(DISTINCT r.row_number) <> pg_catalog.count(*)
        OR pg_catalog.count(DISTINCT r.bank_reference) <> pg_catalog.count(r.bank_reference)
      FROM pg_catalog.unnest(v_given) AS r
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.unnest(v_given) AS r
     GROUP BY r.row_sha256
    HAVING pg_catalog.count(DISTINCT r.row_place) <> pg_catalog.count(*)
        OR pg_catalog.max(r.row_place) <> pg_catalog.count(*)
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.unnest(v_given) AS r
      JOIN pg_catalog.unnest(p_left_out) AS n ON n = r.row_number
  ) THEN
    RAISE EXCEPTION 'bank_statement_invalid'
      USING ERRCODE = '22023';
  END IF;

  WITH here AS MATERIALIZED (
    SELECT * FROM private.current_bank_rows(p_tenant_id, p_bank_account_id)
  )
  SELECT pg_catalog.array_agg(ROW(
           r.row_number, r.bank_date, r.direction, r.amount_minor, r.booking_status,
           r.description, r.bank_reference, r.row_sha256, r.row_place,
           CASE
             WHEN known.observation_id IS NULL THEN 'new'
             WHEN (known.bank_date, known.direction, known.amount_minor, known.booking_status,
                   known.description)
                  IS DISTINCT FROM
                  (r.bank_date, r.direction, r.amount_minor, r.booking_status, r.description)
               THEN 'changed'
             WHEN (r.bank_reference IS NOT NULL AND known.bank_reference IS NULL)
                  OR (r.bank_reference <> known.bank_reference
                      AND known.statement_id = p_replaces_statement_id)
               THEN 'referenced'
             ELSE 'already'
           END,
           known.observation_id,
           CASE WHEN named.observation_id <> equal.observation_id THEN equal.observation_id END
         )::private.compared_bank_row ORDER BY r.row_number)
    INTO v_rows
    FROM pg_catalog.unnest(v_given) AS r
    LEFT JOIN here AS named ON named.bank_reference = r.bank_reference
    LEFT JOIN here AS equal
      ON equal.row_sha256 = r.row_sha256 AND equal.row_place = r.row_place
    LEFT JOIN here AS known
      ON known.observation_id = COALESCE(named.observation_id, equal.observation_id);

  RETURN v_rows;
END;
$$;

CREATE FUNCTION private.bank_rows_let_go(
  p_tenant_id UUID,
  p_statement_id UUID,
  p_kept UUID[]
)
RETURNS TABLE (
  observation_id UUID,
  restored_from UUID,
  statement_id UUID,
  row_number INTEGER
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET enable_nestloop = off
SET jit = off
AS $$
  WITH RECURSIVE live AS MATERIALIZED (
    SELECT s.statement_id
      FROM private.bank_statements AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.statement_id <> p_statement_id
       AND s.bank_account_id = (
         SELECT own.bank_account_id FROM private.bank_statements AS own
          WHERE own.tenant_id = p_tenant_id AND own.statement_id = p_statement_id)
       AND NOT EXISTS (
         SELECT 1 FROM private.bank_statement_withdrawals AS w
          WHERE w.tenant_id = p_tenant_id AND w.statement_id = s.statement_id)
  ), named AS MATERIALIZED (
    SELECT o.observation_id, o.statement_id, o.row_number
      FROM private.bank_evidence_observations AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.statement_id IS NOT NULL
    UNION ALL
    SELECT r.observation_id, r.statement_id, r.row_number
      FROM private.bank_statement_repeats AS r
     WHERE r.tenant_id = p_tenant_id
  ), vouched AS MATERIALIZED (
    SELECT n.observation_id, n.statement_id, n.row_number
      FROM named AS n
      JOIN live AS l ON l.statement_id = n.statement_id
  ), here AS MATERIALIZED (
    SELECT c.*
      FROM private.bank_statements AS own
     CROSS JOIN LATERAL private.current_bank_rows(p_tenant_id, own.bank_account_id) AS c
     WHERE own.tenant_id = p_tenant_id
       AND own.statement_id = p_statement_id
  ), gone AS MATERIALIZED (
    SELECT h.observation_id, h.supersedes_observation_id
      FROM here AS h
     WHERE EXISTS (
             SELECT 1 FROM named AS n
              WHERE n.observation_id = h.observation_id AND n.statement_id = p_statement_id)
       AND NOT EXISTS (
             SELECT 1 FROM vouched AS v WHERE v.observation_id = h.observation_id)
       AND NOT EXISTS (
             SELECT 1 FROM pg_catalog.unnest(p_kept) AS k(observation_id)
              WHERE k.observation_id = h.observation_id)
  ), line AS (
    SELECT g.observation_id AS head, g.supersedes_observation_id AS ancestor, 1 AS steps
      FROM gone AS g
     WHERE g.supersedes_observation_id IS NOT NULL
    UNION ALL
    SELECT l.head, o.supersedes_observation_id, l.steps + 1
      FROM line AS l
      JOIN private.bank_evidence_observations AS o
        ON o.tenant_id = p_tenant_id AND o.observation_id = l.ancestor
     WHERE o.supersedes_observation_id IS NOT NULL
  ), restored AS (
    SELECT DISTINCT ON (l.head)
           l.head, a.observation_id, v.statement_id, v.row_number
      FROM line AS l
      JOIN private.bank_evidence_observations AS a
        ON a.tenant_id = p_tenant_id AND a.observation_id = l.ancestor
      JOIN vouched AS v ON v.observation_id = a.observation_id
     WHERE NOT EXISTS (
             SELECT 1 FROM here AS h
              WHERE h.bank_reference = a.bank_reference AND h.observation_id <> l.head)
       AND NOT EXISTS (
             SELECT 1 FROM here AS h
              WHERE h.row_sha256 = a.row_sha256 AND h.row_place = a.row_place
                AND h.observation_id <> l.head)
     ORDER BY l.head, l.steps, v.statement_id
  )
  SELECT g.observation_id, r.observation_id, r.statement_id, r.row_number
    FROM gone AS g
    LEFT JOIN restored AS r ON r.head = g.observation_id;
$$;

COMMENT ON FUNCTION private.bank_rows_let_go(UUID, UUID, UUID[]) IS
  'The observations that count only because of one statement, without those in p_kept. Where the statement had changed a row that another live statement still holds, it names that earlier row, which counts again (AL-1086).';

CREATE FUNCTION private.bank_let_go_list(
  p_observation_ids UUID[],
  p_restored_from UUID[],
  p_statement_ids UUID[],
  p_row_numbers INTEGER[]
)
RETURNS TABLE (observation_id UUID, restored_from UUID, statement_id UUID, row_number INTEGER)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT g.*
    FROM ROWS FROM (
           pg_catalog.unnest(p_observation_ids), pg_catalog.unnest(p_restored_from),
           pg_catalog.unnest(p_statement_ids), pg_catalog.unnest(p_row_numbers)
         ) AS g(observation_id, restored_from, statement_id, row_number);
$$;

CREATE FUNCTION private.bank_rows_held_again(
  p_tenant_id UUID,
  p_observation_ids UUID[],
  p_restored_from UUID[]
)
RETURNS TABLE (statement_id UUID, row_number INTEGER, observation_id UUID)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET enable_nestloop = off
SET jit = off
AS $$
  WITH back AS MATERIALIZED (
    SELECT o.observation_id, o.statement_id, g.restored_from
      FROM ROWS FROM (
             pg_catalog.unnest(p_observation_ids), pg_catalog.unnest(p_restored_from)
           ) AS g(let_go, restored_from)
      JOIN private.bank_evidence_observations AS o
        ON o.supersedes_observation_id = g.let_go
     WHERE o.tenant_id = p_tenant_id
       AND g.restored_from IS NOT NULL
  ), held AS MATERIALIZED (
    SELECT o.observation_id, o.statement_id, o.row_number
      FROM private.bank_evidence_observations AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.statement_id IS NOT NULL
    UNION ALL
    SELECT r.observation_id, r.statement_id, r.row_number
      FROM private.bank_statement_repeats AS r
     WHERE r.tenant_id = p_tenant_id
  )
  SELECT h.statement_id, h.row_number, b.observation_id
    FROM back AS b
    JOIN held AS h ON h.observation_id = b.restored_from
   WHERE h.statement_id <> b.statement_id
     AND NOT EXISTS (
       SELECT 1 FROM private.bank_statement_withdrawals AS w
        WHERE w.tenant_id = p_tenant_id AND w.statement_id = h.statement_id);
$$;

COMMENT ON FUNCTION private.bank_rows_held_again(UUID, UUID[], UUID[]) IS
  'The other live statements that held an earlier row which counts again, with the new observation they vouch for now (AL-1086).';

CREATE FUNCTION private.bank_statements_beside(
  p_tenant_id UUID,
  p_bank_account_id UUID,
  p_replaces_statement_id UUID,
  p_first_date DATE,
  p_last_date DATE
)
RETURNS SETOF private.bank_statements
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT s.*
    FROM private.bank_statements AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.bank_account_id = p_bank_account_id
     AND s.statement_id IS DISTINCT FROM p_replaces_statement_id
     AND s.first_date <= p_last_date
     AND s.last_date >= p_first_date
     AND NOT EXISTS (
       SELECT 1 FROM private.bank_statement_withdrawals AS w
        WHERE w.tenant_id = p_tenant_id AND w.statement_id = s.statement_id);
$$;

COMMENT ON FUNCTION private.bank_statements_beside(UUID, UUID, UUID, DATE, DATE) IS
  'The live statements of an account whose days meet those given, without the one that is being replaced (AL-1086).';

CREATE FUNCTION private.bank_statement_overlaps(
  p_tenant_id UUID,
  p_bank_account_id UUID,
  p_replaces_statement_id UUID,
  p_rows private.compared_bank_row[],
  p_first_date DATE,
  p_last_date DATE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN (
    WITH others AS MATERIALIZED (
      SELECT s.statement_id, s.first_date, s.last_date
        FROM private.bank_statements_beside(
          p_tenant_id, p_bank_account_id, p_replaces_statement_id,
          p_first_date, p_last_date) AS s
    ), given AS MATERIALIZED (
      SELECT * FROM pg_catalog.unnest(p_rows)
    ), edge AS MATERIALIZED (
      SELECT g.*
        FROM given AS g
       WHERE g.finding = 'already'
         AND g.bank_reference IS NULL
         AND g.bank_date IN (
           SELECT o.first_date FROM others AS o UNION SELECT o.last_date FROM others AS o)
    ), here AS MATERIALIZED (
      SELECT c.observation_id, c.statement_id, c.bank_date
        FROM private.current_bank_rows(p_tenant_id, p_bank_account_id) AS c
       WHERE c.bank_date BETWEEN p_first_date AND p_last_date
         AND EXISTS (SELECT 1 FROM others)
    ), held AS (
      SELECT h.statement_id, h.observation_id FROM here AS h
       UNION
      SELECT k.statement_id, h.observation_id
        FROM here AS h
        JOIN private.bank_statement_repeats AS k
          ON k.tenant_id = p_tenant_id AND k.observation_id = h.observation_id
    ), missing AS MATERIALIZED (
      SELECT h.statement_id, pg_catalog.count(*) AS missing_count
        FROM held AS h
        LEFT JOIN given AS g ON g.observation_id = h.observation_id
       WHERE g.observation_id IS NULL
       GROUP BY h.statement_id
    )
    SELECT pg_catalog.jsonb_build_object(
      'edge_count', (SELECT pg_catalog.count(*) FROM edge),
      'edge_rows', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'row', k.row_number,
                 'bank_date', k.bank_date,
                 'direction', k.direction,
                 'amount_minor', k.amount_minor,
                 'booking_status', k.booking_status,
                 'description', k.description) ORDER BY k.row_number), '[]'::JSONB)
          FROM (SELECT * FROM edge ORDER BY row_number LIMIT 50) AS k
      ),
      'overlaps', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'statement_id', s.statement_id,
                 'first_date', s.first_date,
                 'last_date', s.last_date,
                 'new_inside_count', inside.new_count,
                 'new_inside_rows', inside.new_rows,
                 'missing_inside_count', COALESCE(m.missing_count, 0)
               ) ORDER BY s.first_date, s.statement_id), '[]'::JSONB)
          FROM others AS s
          LEFT JOIN missing AS m ON m.statement_id = s.statement_id
         CROSS JOIN LATERAL (
            SELECT pg_catalog.count(*) AS new_count,
                   COALESCE((pg_catalog.array_agg(g.row_number ORDER BY g.row_number))[1:50],
                            ARRAY[]::INTEGER[]) AS new_rows
              FROM given AS g
             WHERE g.finding = 'new'
               AND g.bank_date BETWEEN s.first_date AND s.last_date
         ) AS inside
      )
    )
  );
END;
$$;

COMMENT ON FUNCTION private.bank_statement_overlaps(
  UUID, UUID, UUID, private.compared_bank_row[], DATE, DATE
) IS
  'The live statements of an account whose days meet those of a file, what each of the two holds that the other does not, and the rows counted as known on a day where a statement begins or ends (AL-1086).';

CREATE FUNCTION private.bank_evidence_page(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_statement_id UUID,
  p_with_earlier BOOLEAN,
  p_before_date DATE,
  p_before_observation_id UUID,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
BEGIN
  RETURN (
    WITH page AS MATERIALIZED (
      SELECT o.*, later.observation_id AS later_id, later.standing AS later_standing,
             later.withdrawal_reason AS later_reason
        FROM private.bank_evidence_observations AS o
        LEFT JOIN LATERAL (
          SELECT s.observation_id, s.standing, s.withdrawal_reason
            FROM private.bank_evidence_observations AS s
           WHERE s.tenant_id = p_tenant_id
             AND s.supersedes_observation_id = o.observation_id
           LIMIT 1
        ) AS later ON TRUE
       WHERE o.tenant_id = p_tenant_id
         AND o.legal_entity_id = p_legal_entity_id
         AND o.standing = 'observed'
         AND (p_with_earlier OR later.observation_id IS NULL)
         AND (p_bank_account_id IS NULL OR o.bank_account_id = p_bank_account_id)
         AND (p_statement_id IS NULL OR o.statement_id = p_statement_id
              OR o.observation_id IN (
                SELECT r.observation_id FROM private.bank_statement_repeats AS r
                 WHERE r.tenant_id = p_tenant_id
                   AND r.statement_id = p_statement_id))
         AND (p_before_date IS NULL
              OR (o.bank_date, o.observation_id) < (p_before_date, p_before_observation_id))
       ORDER BY o.bank_date DESC, o.observation_id DESC
       LIMIT p_limit + 1
    ), shown AS (
      SELECT p.*,
             COALESCE(holder.statement_id, p.statement_id) AS held_by_statement,
             COALESCE(holder.row_number, p.row_number) AS held_in_row
        FROM (
          SELECT * FROM page ORDER BY bank_date DESC, observation_id DESC LIMIT p_limit
        ) AS p
        LEFT JOIN LATERAL (
          SELECT k.statement_id, k.row_number
            FROM private.bank_statement_repeats AS k
           WHERE k.tenant_id = p_tenant_id
             AND k.observation_id = p.observation_id
             AND NOT EXISTS (
               SELECT 1 FROM private.bank_statement_withdrawals AS w
                WHERE w.tenant_id = p_tenant_id AND w.statement_id = k.statement_id)
           ORDER BY k.statement_id
           LIMIT 1
        ) AS holder
          ON p.later_id IS NULL
         AND EXISTS (
           SELECT 1 FROM private.bank_statement_withdrawals AS w
            WHERE w.tenant_id = p_tenant_id AND w.statement_id = p.statement_id)
    )
    SELECT pg_catalog.jsonb_build_object(
      'has_more', (SELECT pg_catalog.count(*) > p_limit FROM page),
      'observations', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'observation_id', o.observation_id,
                 'bank_account_id', o.bank_account_id,
                 'source_lane', o.source_lane,
                 'standing', CASE
                   WHEN o.later_id IS NULL THEN 'current'
                   WHEN o.later_standing = 'withdrawn' THEN 'withdrawn'
                   ELSE 'replaced' END,
                 'booking_status', o.booking_status,
                 'can_confirm_match', o.booking_status = 'posted' AND o.later_id IS NULL,
                 'bank_date', o.bank_date,
                 'direction', o.direction,
                 'amount_minor', o.amount_minor,
                 'currency', o.currency,
                 'description', o.description,
                 'explanation', o.explanation,
                 'withdrawal_reason', o.later_reason,
                 'statement_id', o.held_by_statement,
                 'row_number', o.held_in_row,
                 'supersedes_observation_id', o.supersedes_observation_id,
                 'recorded_at', o.recorded_at,
                 'recorded_by_name', NULLIF(
                   private.profile_display_name(o.recorded_by), o.recorded_by::TEXT)
               ) ORDER BY o.bank_date DESC, o.observation_id DESC), '[]'::JSONB)
          FROM shown AS o)
    )
  );
END;
$$;

CREATE FUNCTION private.bank_rows_come_back(
  p_tenant_id UUID,
  p_rows private.compared_bank_row[],
  p_restored UUID[]
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
  WITH back AS MATERIALIZED (
    SELECT o.row_sha256, o.row_place, o.bank_reference
      FROM private.bank_evidence_observations AS o
      JOIN pg_catalog.unnest(p_restored) AS b(id) ON b.id = o.observation_id
     WHERE o.tenant_id = p_tenant_id
  ), coming AS MATERIALIZED (
    SELECT r.row_sha256, r.row_place, r.bank_reference
      FROM pg_catalog.unnest(p_rows) AS r
     WHERE r.finding <> 'already'
  )
  SELECT EXISTS (SELECT 1 FROM coming AS c JOIN back AS b
                    ON b.row_sha256 = c.row_sha256 AND b.row_place = c.row_place)
      OR EXISTS (SELECT 1 FROM coming AS c JOIN back AS b
                    ON b.bank_reference = c.bank_reference);
$$;

COMMENT ON FUNCTION private.bank_rows_come_back(UUID, private.compared_bank_row[], UUID[]) IS
  'Whether a replacement would bring back an earlier row and add the same row beside it, because its file is now read without the bank''s own reference (AL-1086).';

CREATE FUNCTION private.bank_row_here_twice(
  p_tenant_id UUID,
  p_replaces_statement_id UUID,
  p_rows private.compared_bank_row[],
  p_let_go UUID[]
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET jit = off
AS $$
  WITH twice AS MATERIALIZED (
    SELECT r.row_number, r.other_observation_id AS observation_id
      FROM pg_catalog.unnest(p_rows) AS r
     WHERE r.other_observation_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.unnest(p_let_go) AS g(id)
          WHERE g.id = r.other_observation_id)
     ORDER BY r.row_number
     LIMIT 1
  ), holders AS (
    SELECT o.statement_id, t.row_number
      FROM twice AS t
      JOIN private.bank_evidence_observations AS o
        ON o.tenant_id = p_tenant_id AND o.observation_id = t.observation_id
     UNION
    SELECT k.statement_id, t.row_number
      FROM twice AS t
      JOIN private.bank_statement_repeats AS k
        ON k.tenant_id = p_tenant_id AND k.observation_id = t.observation_id
  )
  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'row_here_twice',
           'row', h.row_number,
           'statement_id', s.statement_id,
           'first_date', s.first_date,
           'last_date', s.last_date)
    FROM holders AS h
    JOIN private.bank_statements AS s
      ON s.tenant_id = p_tenant_id AND s.statement_id = h.statement_id
   WHERE NOT EXISTS (
           SELECT 1 FROM private.bank_statement_withdrawals AS w
            WHERE w.tenant_id = p_tenant_id AND w.statement_id = s.statement_id)
   ORDER BY s.statement_id IS NOT DISTINCT FROM p_replaces_statement_id,
            s.first_date, s.statement_id
   LIMIT 1;
$$;

COMMENT ON FUNCTION private.bank_row_here_twice(
  UUID, UUID, private.compared_bank_row[], UUID[]
) IS
  'The answer that refuses a file with a row that matches one counted row by the bank''s own reference and another by its cells, which the replacement does not let go. It names a live statement that holds the other one (AL-1086).';

CREATE FUNCTION private.bank_rows_sha256(p_rows JSONB, p_left_out INTEGER[])
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    p_rows::TEXT || '|' || pg_catalog.array_to_string(p_left_out, ','), 'UTF8')), 'hex');
$$;

CREATE FUNCTION private.bank_comparison_sha256(
  p_rows_sha256 TEXT,
  p_beside UUID[],
  p_rows private.compared_bank_row[],
  p_let_go UUID[]
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    p_rows_sha256
    || '|' ||
    COALESCE((SELECT pg_catalog.string_agg(b.id::TEXT, ',' ORDER BY b.id)
                FROM pg_catalog.unnest(p_beside) AS b(id)), '')
    || '|' ||
    (SELECT pg_catalog.string_agg(
              r.row_number || ':' || COALESCE(r.observation_id::TEXT, ''),
              ',' ORDER BY r.row_number)
       FROM pg_catalog.unnest(p_rows) AS r)
    || '|' ||
    COALESCE((SELECT pg_catalog.string_agg(g.id::TEXT, ',' ORDER BY g.id)
                FROM pg_catalog.unnest(p_let_go) AS g(id)), ''),
    'UTF8')), 'hex');
$$;

CREATE FUNCTION private.bank_statement_standing(
  p_tenant_id UUID,
  p_bank_account_id UUID,
  p_file_sha256 TEXT,
  p_rows_sha256 TEXT,
  p_replaces_statement_id UUID,
  p_legal_entities UUID[]
)
RETURNS TABLE (problem TEXT, statement_id UUID)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_same private.bank_statements;
BEGIN
  IF p_replaces_statement_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM private.bank_statements AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.bank_account_id = p_bank_account_id
         AND s.statement_id = p_replaces_statement_id
    ) THEN
      RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID;
      RETURN;
    ELSIF EXISTS (
      SELECT 1 FROM private.bank_statement_withdrawals AS w
       WHERE w.tenant_id = p_tenant_id
         AND w.statement_id = p_replaces_statement_id
    ) THEN
      RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID;
      RETURN;
    END IF;
  END IF;

  SELECT * INTO v_same
    FROM private.bank_statements AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.file_sha256 = p_file_sha256
     AND NOT EXISTS (
       SELECT 1 FROM private.bank_statement_withdrawals AS w
        WHERE w.tenant_id = p_tenant_id AND w.statement_id = s.statement_id);

  RETURN QUERY
    SELECT CASE
             WHEN v_same.statement_id IS NULL THEN NULL
             WHEN (v_same.legal_entity_id = ANY (p_legal_entities)) IS NOT TRUE
               THEN 'file_needs_administrator'
             WHEN v_same.bank_account_id <> p_bank_account_id THEN 'file_in_other_account'
             WHEN v_same.rows_sha256 = p_rows_sha256 THEN 'already_imported'
             WHEN v_same.statement_id = p_replaces_statement_id THEN NULL
             ELSE 'file_read_differently'
           END,
           v_same.statement_id;
END;
$$;

ALTER FUNCTION private.bank_account_text_problem(TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_account_text_problem(TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_account_text_problem(TEXT, TEXT, TEXT) TO tenant_guard;

ALTER FUNCTION private.bank_evidence_legal_entity(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_evidence_legal_entity(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_evidence_legal_entity(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.check_bank_evidence() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_bank_evidence()
  FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION private.current_bank_rows(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.current_bank_rows(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.current_bank_rows(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.compare_bank_rows(UUID, UUID, UUID, JSONB, INTEGER[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.compare_bank_rows(UUID, UUID, UUID, JSONB, INTEGER[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.compare_bank_rows(UUID, UUID, UUID, JSONB, INTEGER[]) TO tenant_guard;

ALTER FUNCTION private.bank_rows_let_go(UUID, UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_rows_let_go(UUID, UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_rows_let_go(UUID, UUID, UUID[]) TO tenant_guard;

ALTER FUNCTION private.bank_let_go_list(UUID[], UUID[], UUID[], INTEGER[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_let_go_list(UUID[], UUID[], UUID[], INTEGER[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_let_go_list(UUID[], UUID[], UUID[], INTEGER[]) TO tenant_guard;

ALTER FUNCTION private.bank_rows_held_again(UUID, UUID[], UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_rows_held_again(UUID, UUID[], UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_rows_held_again(UUID, UUID[], UUID[]) TO tenant_guard;

ALTER FUNCTION private.bank_statements_beside(UUID, UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_statements_beside(UUID, UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_statements_beside(UUID, UUID, UUID, DATE, DATE) TO tenant_guard;

ALTER FUNCTION private.bank_statement_overlaps(UUID, UUID, UUID, private.compared_bank_row[], DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_statement_overlaps(UUID, UUID, UUID, private.compared_bank_row[], DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_statement_overlaps(UUID, UUID, UUID, private.compared_bank_row[], DATE, DATE) TO tenant_guard;

ALTER FUNCTION private.bank_evidence_page(UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_evidence_page(UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_evidence_page(UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER) TO tenant_guard;

ALTER FUNCTION private.bank_rows_come_back(UUID, private.compared_bank_row[], UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_rows_come_back(UUID, private.compared_bank_row[], UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_rows_come_back(UUID, private.compared_bank_row[], UUID[]) TO tenant_guard;

ALTER FUNCTION private.bank_row_here_twice(UUID, UUID, private.compared_bank_row[], UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_row_here_twice(UUID, UUID, private.compared_bank_row[], UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_row_here_twice(UUID, UUID, private.compared_bank_row[], UUID[]) TO tenant_guard;

ALTER FUNCTION private.bank_rows_sha256(JSONB, INTEGER[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_rows_sha256(JSONB, INTEGER[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_rows_sha256(JSONB, INTEGER[]) TO tenant_guard;

ALTER FUNCTION private.bank_comparison_sha256(TEXT, UUID[], private.compared_bank_row[], UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_comparison_sha256(TEXT, UUID[], private.compared_bank_row[], UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_comparison_sha256(TEXT, UUID[], private.compared_bank_row[], UUID[]) TO tenant_guard;

ALTER FUNCTION private.bank_statement_standing(UUID, UUID, TEXT, TEXT, UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_statement_standing(UUID, UUID, TEXT, TEXT, UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_statement_standing(UUID, UUID, TEXT, TEXT, UUID, UUID[]) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_bank_statement_file(
  p_tenant_id UUID,
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF p_file_name IS DISTINCT FROM 'bank-statement.csv' THEN
    RAISE EXCEPTION 'file_name_not_allowed'
      USING ERRCODE = '22023';
  END IF;

  RETURN tenant_guard.start_file(
    v_ctx, 'bank_statement', p_file_name, p_content_type, p_byte_size);
END;
$$;

CREATE FUNCTION tenant_guard.pending_bank_statement_file(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  RETURN tenant_guard.pending_file(v_ctx, 'bank_statement', p_file_id);
END;
$$;

CREATE FUNCTION tenant_guard.open_bank_statement_file(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');

  IF tenant_guard.file_right(v_ctx, 'bank_statement', 'read') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM private.bank_statements AS s
        WHERE s.tenant_id = v_ctx.tenant_id
          AND s.file_id = p_file_id
          AND s.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) THEN
    PERFORM tenant_guard.record_file_opening(
      v_ctx, 'bank_statement', p_file_id, 'bank_statement_review', 'not_found');

    RETURN pg_catalog.jsonb_build_object('opened', FALSE, 'refusal', 'not_found');
  END IF;

  RETURN tenant_guard.open_file(
    v_ctx, 'bank_statement', p_file_id, 'bank_statement_review');
END;
$$;

CREATE FUNCTION tenant_guard.add_bank_account(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_label TEXT,
  p_last4 TEXT,
  p_currency TEXT,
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
  v_label TEXT;
  v_account private.tenant_bank_accounts;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_label := pg_catalog.btrim(p_label);
  v_outcome := 'exact_replay';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF pg_catalog.num_nulls(p_command_id, p_correlation_id) > 0 THEN
    RAISE EXCEPTION 'bank_account_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_account
    FROM private.tenant_bank_accounts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_command_id;

  IF FOUND THEN
    IF (v_account.created_by, v_account.legal_entity_id, v_account.label, v_account.last4,
        v_account.currency)
       IS DISTINCT FROM
       (v_ctx.actor_id, v_entity, v_label, p_last4, p_currency) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
  ELSE
    v_problem := COALESCE(
      private.bank_account_text_problem(v_label, p_last4, p_currency),
      CASE WHEN EXISTS (
        SELECT 1 FROM private.tenant_bank_accounts AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_entity
           AND pg_catalog.lower(a.label) = pg_catalog.lower(v_label)
      ) THEN 'account_label_taken' END);

    IF v_problem IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
    END IF;

    BEGIN
      INSERT INTO private.tenant_bank_accounts (
        tenant_id, legal_entity_id, id, label, last4, currency,
        created_at, created_by, created_by_assignment_id
      )
      VALUES (
        v_ctx.tenant_id, v_entity, p_command_id, v_label, p_last4, p_currency,
        pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id
      )
      RETURNING * INTO v_account;
    EXCEPTION
      WHEN foreign_key_violation THEN
        GET STACKED DIAGNOSTICS v_problem = CONSTRAINT_NAME;

        IF v_problem <> 'tenant_bank_accounts_currency_fk' THEN
          RAISE;
        END IF;

        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'refused', 'reason', 'account_currency_invalid');
    END;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'bank_account_added',
      'bank_account', v_account.id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'legal_entity_id', v_entity,
        'label', v_account.label,
        'currency', v_account.currency,
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );

    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'bank_account_id', v_account.id
  );
END;
$$;

CREATE FUNCTION tenant_guard.check_bank_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_file_id UUID,
  p_file_sha256 TEXT,
  p_rows JSONB,
  p_left_out INTEGER[],
  p_replaces_statement_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_statement UUID;
  v_rows private.compared_bank_row[];
  v_rows_sha256 TEXT;
  v_twice JSONB;
  v_let_go UUID[];
  v_from UUID[];
  v_first DATE;
  v_last DATE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_let_go := ARRAY[]::UUID[];

  IF pg_catalog.num_nulls(p_file_id, p_file_sha256, p_rows, p_left_out) > 0 THEN
    RAISE EXCEPTION 'bank_statement_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.tenant_bank_accounts AS a
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.legal_entity_id = v_entity
       AND a.id = p_bank_account_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM 1
     FROM private.stored_files AS f
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.kind = 'bank_statement'
       AND f.id = p_file_id
       AND f.created_by = v_ctx.actor_id
       AND f.sha256 = p_file_sha256
       AND f.status = 'checked'
       AND f.upload_ends_at > pg_catalog.clock_timestamp()
       AND f.object_generation = private.stored_object_generation(f.tenant_id, f.id);

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'file_missing');
  END IF;

  v_rows_sha256 := private.bank_rows_sha256(p_rows, p_left_out);

  SELECT s.problem, s.statement_id
    INTO v_problem, v_statement
    FROM private.bank_statement_standing(
      v_ctx.tenant_id, p_bank_account_id, p_file_sha256,
      v_rows_sha256,
      p_replaces_statement_id,
      authz.assignment_legal_entities(v_ctx.assignment_id)) AS s;

  IF v_problem IN ('not_found', 'stale') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF v_problem = 'already_imported' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem, 'statement_id', v_statement);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_rows := private.compare_bank_rows(
    v_ctx.tenant_id, p_bank_account_id, p_replaces_statement_id, p_rows, p_left_out);

  IF (SELECT pg_catalog.count(DISTINCT r.observation_id) <> pg_catalog.count(r.observation_id)
        FROM pg_catalog.unnest(v_rows) AS r) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'rows_match_twice');
  END IF;

  IF p_replaces_statement_id IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(g.observation_id), v_let_go),
           pg_catalog.array_agg(g.restored_from)
      INTO v_let_go, v_from
      FROM private.bank_rows_let_go(
        v_ctx.tenant_id, p_replaces_statement_id,
        ARRAY(SELECT r.observation_id FROM pg_catalog.unnest(v_rows) AS r
               WHERE r.observation_id IS NOT NULL)) AS g;

    IF private.bank_rows_come_back(v_ctx.tenant_id, v_rows, v_from) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reference_left_out');
    END IF;
  END IF;

  v_twice := private.bank_row_here_twice(
    v_ctx.tenant_id, p_replaces_statement_id, v_rows, v_let_go);

  IF v_twice IS NOT NULL THEN
    RETURN v_twice;
  END IF;

  SELECT pg_catalog.min(r.bank_date), pg_catalog.max(r.bank_date)
    INTO v_first, v_last
    FROM pg_catalog.unnest(v_rows) AS r;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'comparison_sha256', private.bank_comparison_sha256(
      v_rows_sha256,
      ARRAY(SELECT b.statement_id
              FROM private.bank_statements_beside(
                v_ctx.tenant_id, p_bank_account_id, p_replaces_statement_id,
                v_first, v_last) AS b),
      v_rows, v_let_go),
    'first_date', v_first,
    'last_date', v_last,
    'let_go_count', pg_catalog.cardinality(v_let_go),
    'new_count', (
      SELECT pg_catalog.count(*) FROM pg_catalog.unnest(v_rows) AS r WHERE r.finding = 'new'),
    'already_count', (
      SELECT pg_catalog.count(*) FROM pg_catalog.unnest(v_rows) AS r
       WHERE r.finding IN ('already', 'referenced')),
    'changed_count', (
      SELECT pg_catalog.count(*) FROM pg_catalog.unnest(v_rows) AS r WHERE r.finding = 'changed'),
    'changed_rows', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'row', c.row_number,
               'bank_date', o.bank_date,
               'direction', o.direction,
               'amount_minor', o.amount_minor,
               'booking_status', o.booking_status,
               'description', o.description) ORDER BY c.row_number), '[]'::JSONB)
        FROM (
          SELECT r.row_number, r.observation_id
            FROM pg_catalog.unnest(v_rows) AS r
           WHERE r.finding = 'changed'
           ORDER BY r.row_number
           LIMIT 50
        ) AS c
        JOIN private.bank_evidence_observations AS o
          ON o.tenant_id = v_ctx.tenant_id AND o.observation_id = c.observation_id
    ),
    'already_ranges', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_array(together.first_row, together.last_row)
               ORDER BY together.first_row), '[]'::JSONB)
        FROM (
          SELECT pg_catalog.min(k.row_number) AS first_row,
                 pg_catalog.max(k.row_number) AS last_row
            FROM (
              SELECT r.row_number,
                     r.row_number - pg_catalog.row_number() OVER (ORDER BY r.row_number) AS run
                FROM pg_catalog.unnest(v_rows) AS r
               WHERE r.finding IN ('already', 'referenced')
            ) AS k
           GROUP BY k.run
        ) AS together
    )
  ) || private.bank_statement_overlaps(
    v_ctx.tenant_id, p_bank_account_id, p_replaces_statement_id, v_rows, v_first, v_last
  );
END;
$$;

CREATE FUNCTION tenant_guard.import_bank_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_file_id UUID,
  p_file_sha256 TEXT,
  p_file_byte_size BIGINT,
  p_reading JSONB,
  p_rows JSONB,
  p_left_out INTEGER[],
  p_replaces_statement_id UUID,
  p_comparison_sha256 TEXT,
  p_accepts_changes BOOLEAN,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_account private.tenant_bank_accounts;
  v_statement private.bank_statements;
  v_same UUID;
  v_rows private.compared_bank_row[];
  v_rows_sha256 TEXT;
  v_twice JSONB;
  v_first DATE;
  v_last DATE;
  v_kept JSONB;
  v_referenced UUID[];
  v_gone UUID[];
  v_from UUID[];
  v_from_statement UUID[];
  v_from_row INTEGER[];
  v_now TIMESTAMPTZ;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_gone := ARRAY[]::UUID[];
  v_from := ARRAY[]::UUID[];
  v_from_statement := ARRAY[]::UUID[];
  v_from_row := ARRAY[]::INTEGER[];
  v_outcome := 'exact_replay';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF pg_catalog.num_nulls(
       p_file_id, p_file_sha256, p_file_byte_size, p_reading, p_rows, p_left_out,
       p_comparison_sha256,
       p_accepts_changes,
       p_command_id, p_correlation_id) > 0
     OR p_file_sha256 !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_reading) <> 'object'
     OR pg_catalog.char_length(p_reading::TEXT) > 4000 THEN
    RAISE EXCEPTION 'bank_statement_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_rows_sha256 := private.bank_rows_sha256(p_rows, p_left_out);

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_account
    FROM private.tenant_bank_accounts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.legal_entity_id = v_entity
     AND a.id = p_bank_account_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_statement
    FROM private.bank_statements AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.statement_id = p_command_id;

  IF FOUND THEN
    IF (v_statement.imported_by, v_statement.bank_account_id, v_statement.file_id,
        v_statement.file_sha256, v_statement.reading, v_statement.rows_sha256,
        v_statement.comparison_sha256, v_statement.accepts_changes,
        v_statement.replaces_statement_id)
       IS DISTINCT FROM
       (v_ctx.actor_id, p_bank_account_id, p_file_id, p_file_sha256, p_reading, v_rows_sha256,
        p_comparison_sha256, p_accepts_changes, p_replaces_statement_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
  ELSE
    PERFORM 1
      FROM private.stored_files AS f
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.kind = 'bank_statement'
       AND f.id = p_file_id
       AND f.created_by = v_ctx.actor_id
       AND f.sha256 = p_file_sha256
       AND f.status = 'checked'
       AND f.upload_ends_at > pg_catalog.clock_timestamp()
       AND f.object_generation = private.stored_object_generation(f.tenant_id, f.id)
       FOR UPDATE;

    IF NOT FOUND THEN
      SELECT s.statement_id INTO v_same
        FROM private.bank_statements AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.bank_account_id = p_bank_account_id
         AND s.file_id = p_file_id
         AND s.imported_by = v_ctx.actor_id
         AND NOT EXISTS (
           SELECT 1 FROM private.bank_statement_withdrawals AS w
            WHERE w.tenant_id = v_ctx.tenant_id AND w.statement_id = s.statement_id);

      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'already_imported', 'statement_id', v_same);
      END IF;

      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'file_missing');
    END IF;

    SELECT s.problem, s.statement_id
      INTO v_problem, v_same
      FROM private.bank_statement_standing(
        v_ctx.tenant_id, p_bank_account_id, p_file_sha256, v_rows_sha256,
        p_replaces_statement_id,
        authz.assignment_legal_entities(v_ctx.assignment_id)) AS s;

    IF v_problem IN ('not_found', 'stale') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
    ELSIF v_problem = 'already_imported' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', v_problem, 'statement_id', v_same);
    ELSIF v_problem IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
    END IF;

    v_rows := private.compare_bank_rows(
      v_ctx.tenant_id, p_bank_account_id, p_replaces_statement_id, p_rows, p_left_out);

    v_referenced := ARRAY(
      SELECT r.observation_id FROM pg_catalog.unnest(v_rows) AS r
       WHERE r.finding = 'referenced');

    IF (SELECT pg_catalog.count(DISTINCT r.observation_id) <> pg_catalog.count(r.observation_id)
          FROM pg_catalog.unnest(v_rows) AS r) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'rows_match_twice');
    END IF;

    IF p_replaces_statement_id IS NOT NULL THEN
      SELECT COALESCE(pg_catalog.array_agg(g.observation_id ORDER BY g.observation_id), v_gone),
             COALESCE(pg_catalog.array_agg(g.restored_from ORDER BY g.observation_id), v_from),
             COALESCE(pg_catalog.array_agg(g.statement_id ORDER BY g.observation_id), v_from_statement),
             COALESCE(pg_catalog.array_agg(g.row_number ORDER BY g.observation_id), v_from_row)
        INTO v_gone, v_from, v_from_statement, v_from_row
        FROM private.bank_rows_let_go(
          v_ctx.tenant_id, p_replaces_statement_id,
          ARRAY(SELECT r.observation_id FROM pg_catalog.unnest(v_rows) AS r
                 WHERE r.observation_id IS NOT NULL)) AS g;

      IF private.bank_rows_come_back(v_ctx.tenant_id, v_rows, v_from) THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reference_left_out');
      END IF;
    END IF;

    v_twice := private.bank_row_here_twice(
      v_ctx.tenant_id, p_replaces_statement_id, v_rows, v_gone);

    IF v_twice IS NOT NULL THEN
      RETURN v_twice;
    END IF;

    SELECT pg_catalog.min(r.bank_date), pg_catalog.max(r.bank_date)
      INTO v_first, v_last
      FROM pg_catalog.unnest(v_rows) AS r;

    IF private.bank_comparison_sha256(
         v_rows_sha256,
         ARRAY(SELECT b.statement_id
                 FROM private.bank_statements_beside(
                   v_ctx.tenant_id, p_bank_account_id, p_replaces_statement_id,
                   v_first, v_last) AS b),
         v_rows, v_gone) <> p_comparison_sha256 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    ELSIF NOT p_accepts_changes AND EXISTS (
      SELECT 1 FROM pg_catalog.unnest(v_rows) AS r WHERE r.finding = 'changed'
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'changes_not_accepted');
    END IF;

    v_kept := tenant_guard.keep_file(v_ctx, 'bank_statement', p_file_id);

    IF (v_kept ->> 'sha256', (v_kept ->> 'byte_size')::BIGINT)
       IS DISTINCT FROM (p_file_sha256, p_file_byte_size) THEN
      RAISE EXCEPTION 'bank_statement_file_differs'
        USING ERRCODE = '55000';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    INSERT INTO private.bank_statements (
      tenant_id, legal_entity_id, bank_account_id, currency, statement_id, file_id,
      file_sha256, reading, rows_sha256, comparison_sha256, first_date, last_date, row_count,
      new_count, changed_count, repeated_count, left_out_rows, replaces_statement_id,
      accepts_changes,
      imported_at, imported_by, imported_by_assignment_id
    )
    SELECT v_ctx.tenant_id, v_entity, v_account.id, v_account.currency, p_command_id, p_file_id,
           p_file_sha256, p_reading, v_rows_sha256, p_comparison_sha256,
           v_first, v_last, pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE r.finding = 'new'),
           pg_catalog.count(*) FILTER (WHERE r.finding = 'changed'),
           pg_catalog.count(*) FILTER (WHERE r.finding IN ('already', 'referenced')),
           p_left_out, p_replaces_statement_id, p_accepts_changes,
           v_now, v_ctx.actor_id, v_ctx.assignment_id
      FROM pg_catalog.unnest(v_rows) AS r
    RETURNING * INTO v_statement;

    IF p_replaces_statement_id IS NOT NULL THEN
      INSERT INTO private.bank_statement_withdrawals (
        tenant_id, legal_entity_id, bank_account_id, currency, statement_id,
        replaced_by_statement_id, command_id, withdrawn_count, restored_count,
        withdrawn_at, withdrawn_by, withdrawn_by_assignment_id
      )
      VALUES (
        v_ctx.tenant_id, v_entity, v_account.id, v_account.currency, p_replaces_statement_id,
        p_command_id, p_command_id,
        pg_catalog.cardinality(v_gone)
          - pg_catalog.cardinality(pg_catalog.array_remove(v_from, NULL)),
        pg_catalog.cardinality(pg_catalog.array_remove(v_from, NULL)),
        v_now, v_ctx.actor_id, v_ctx.assignment_id
      );
    END IF;

    INSERT INTO private.bank_evidence_observations (
      tenant_id, legal_entity_id, bank_account_id, currency, observation_id, source_lane,
      standing, booking_status, bank_date, direction, amount_minor, description, bank_reference,
      statement_id, row_number, row_sha256, row_place, supersedes_observation_id,
      recorded_at, recorded_by, recorded_by_assignment_id
    )
    SELECT v_ctx.tenant_id, v_entity, v_account.id, v_account.currency,
           pg_catalog.gen_random_uuid(), 'statement_import', 'observed', r.booking_status,
           r.bank_date, r.direction, r.amount_minor, r.description, r.bank_reference,
           p_command_id, r.row_number, r.row_sha256, r.row_place,
           r.observation_id,
           v_now, v_ctx.actor_id, v_ctx.assignment_id
      FROM pg_catalog.unnest(v_rows) AS r
     WHERE r.finding <> 'already'
    UNION ALL
    SELECT o.tenant_id, o.legal_entity_id, o.bank_account_id, o.currency,
           pg_catalog.gen_random_uuid(), 'statement_import',
           CASE WHEN g.restored_from IS NULL THEN 'withdrawn' ELSE 'observed' END,
           o.booking_status, o.bank_date, o.direction, o.amount_minor, o.description,
           o.bank_reference, COALESCE(g.statement_id, o.statement_id),
           COALESCE(g.row_number, o.row_number), o.row_sha256, o.row_place, g.observation_id,
           v_now, v_ctx.actor_id, v_ctx.assignment_id
      FROM private.bank_let_go_list(v_gone, v_from, v_from_statement, v_from_row) AS g
      JOIN private.bank_evidence_observations AS o
        ON o.tenant_id = v_ctx.tenant_id
       AND o.observation_id = COALESCE(g.restored_from, g.observation_id);

    INSERT INTO private.bank_statement_repeats (
      tenant_id, statement_id, row_number, observation_id
    )
    SELECT v_ctx.tenant_id, p_command_id, r.row_number, r.observation_id
      FROM pg_catalog.unnest(v_rows) AS r
     WHERE r.finding = 'already'
    UNION ALL
    SELECT v_ctx.tenant_id, h.statement_id, h.row_number, h.observation_id
      FROM private.bank_rows_held_again(
        v_ctx.tenant_id, v_gone || v_referenced, v_from || v_referenced) AS h;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'bank_statement_imported',
      'bank_statement', p_command_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'legal_entity_id', v_entity,
        'bank_account_id', v_account.id,
        'file_id', p_file_id,
        'rows', v_statement.row_count,
        'new', v_statement.new_count,
        'changed', v_statement.changed_count,
        'already_here', v_statement.repeated_count,
        'left_out', pg_catalog.cardinality(v_statement.left_out_rows),
        'replaces_statement_id', p_replaces_statement_id,
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );

    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'statement_id', v_statement.statement_id,
    'row_count', v_statement.row_count,
    'new_count', v_statement.new_count,
    'changed_count', v_statement.changed_count,
    'already_count', v_statement.repeated_count,
    'left_out_count', pg_catalog.cardinality(v_statement.left_out_rows)
  );
END;
$$;

CREATE FUNCTION tenant_guard.withdraw_bank_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_statement_id UUID,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_statement private.bank_statements;
  v_withdrawal private.bank_statement_withdrawals;
  v_gone UUID[];
  v_from UUID[];
  v_from_statement UUID[];
  v_from_row INTEGER[];
  v_now TIMESTAMPTZ;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_outcome := 'exact_replay';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF pg_catalog.num_nulls(p_statement_id, p_command_id, p_correlation_id) > 0 THEN
    RAISE EXCEPTION 'bank_statement_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_statement
    FROM private.bank_statements AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.legal_entity_id = v_entity
     AND s.statement_id = p_statement_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_withdrawal
    FROM private.bank_statement_withdrawals AS w
   WHERE w.tenant_id = v_ctx.tenant_id
     AND w.command_id = p_command_id;

  IF FOUND THEN
    IF (v_withdrawal.withdrawn_by, v_withdrawal.statement_id, v_withdrawal.reason)
       IS DISTINCT FROM (v_ctx.actor_id, p_statement_id, v_reason) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM private.bank_statement_withdrawals AS w
     WHERE w.tenant_id = v_ctx.tenant_id
       AND w.statement_id = p_statement_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSE
    IF v_reason IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
    ELSIF pg_catalog.char_length(v_reason) > 500 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(g.observation_id ORDER BY g.observation_id), ARRAY[]::UUID[]),
           COALESCE(pg_catalog.array_agg(g.restored_from ORDER BY g.observation_id), ARRAY[]::UUID[]),
           COALESCE(pg_catalog.array_agg(g.statement_id ORDER BY g.observation_id), ARRAY[]::UUID[]),
           COALESCE(pg_catalog.array_agg(g.row_number ORDER BY g.observation_id), ARRAY[]::INTEGER[])
      INTO v_gone, v_from, v_from_statement, v_from_row
      FROM private.bank_rows_let_go(v_ctx.tenant_id, p_statement_id, ARRAY[]::UUID[]) AS g;

    v_now := pg_catalog.clock_timestamp();

    INSERT INTO private.bank_statement_withdrawals (
      tenant_id, legal_entity_id, bank_account_id, currency, statement_id, reason, command_id,
      withdrawn_count, restored_count, withdrawn_at, withdrawn_by, withdrawn_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, v_entity, v_statement.bank_account_id, v_statement.currency,
      p_statement_id, v_reason, p_command_id,
      pg_catalog.cardinality(v_gone)
        - pg_catalog.cardinality(pg_catalog.array_remove(v_from, NULL)),
      pg_catalog.cardinality(pg_catalog.array_remove(v_from, NULL)),
      v_now, v_ctx.actor_id, v_ctx.assignment_id
    )
    RETURNING * INTO v_withdrawal;

    INSERT INTO private.bank_evidence_observations (
      tenant_id, legal_entity_id, bank_account_id, currency, observation_id, source_lane,
      standing, booking_status, bank_date, direction, amount_minor, description, bank_reference,
      statement_id, row_number, row_sha256, row_place, supersedes_observation_id,
      recorded_at, recorded_by, recorded_by_assignment_id
    )
    SELECT o.tenant_id, o.legal_entity_id, o.bank_account_id, o.currency,
           pg_catalog.gen_random_uuid(), 'statement_import',
           CASE WHEN g.restored_from IS NULL THEN 'withdrawn' ELSE 'observed' END,
           o.booking_status, o.bank_date, o.direction, o.amount_minor, o.description,
           o.bank_reference, COALESCE(g.statement_id, o.statement_id),
           COALESCE(g.row_number, o.row_number), o.row_sha256, o.row_place, g.observation_id,
           v_now, v_ctx.actor_id, v_ctx.assignment_id
      FROM private.bank_let_go_list(v_gone, v_from, v_from_statement, v_from_row) AS g
      JOIN private.bank_evidence_observations AS o
        ON o.tenant_id = v_ctx.tenant_id
       AND o.observation_id = COALESCE(g.restored_from, g.observation_id);

    INSERT INTO private.bank_statement_repeats (
      tenant_id, statement_id, row_number, observation_id
    )
    SELECT v_ctx.tenant_id, h.statement_id, h.row_number, h.observation_id
      FROM private.bank_rows_held_again(v_ctx.tenant_id, v_gone, v_from) AS h;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'bank_statement_withdrawn',
      'bank_statement', p_statement_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'legal_entity_id', v_entity,
        'bank_account_id', v_statement.bank_account_id,
        'withdrawn', v_withdrawal.withdrawn_count,
        'restored', v_withdrawal.restored_count,
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );

    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'statement_id', p_statement_id,
    'withdrawn_count', v_withdrawal.withdrawn_count,
    'restored_count', v_withdrawal.restored_count
  );
END;
$$;

CREATE FUNCTION tenant_guard.confirm_bank_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_bank_date DATE,
  p_direction TEXT,
  p_amount_minor BIGINT,
  p_explanation TEXT,
  p_replaces_observation_id UUID,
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
  v_explanation TEXT;
  v_account private.tenant_bank_accounts;
  v_row private.bank_evidence_observations;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_outcome := 'exact_replay';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF pg_catalog.num_nulls(p_bank_account_id, p_command_id, p_correlation_id) > 0 THEN
    RAISE EXCEPTION 'bank_evidence_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_explanation := CASE WHEN p_explanation ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_explanation, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_account
    FROM private.tenant_bank_accounts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.legal_entity_id = v_entity
     AND a.id = p_bank_account_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_row
    FROM private.bank_evidence_observations AS o
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.observation_id = p_command_id;

  IF FOUND THEN
    IF (v_row.recorded_by, v_row.source_lane, v_row.standing, v_row.bank_account_id,
        v_row.bank_date, v_row.direction, v_row.amount_minor, v_row.explanation,
        v_row.supersedes_observation_id)
       IS DISTINCT FROM
       (v_ctx.actor_id, 'staff_confirmed', 'observed', p_bank_account_id, p_bank_date,
        p_direction, p_amount_minor, v_explanation, p_replaces_observation_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
  ELSE
    IF p_replaces_observation_id IS NOT NULL THEN
      SELECT * INTO v_row
        FROM private.bank_evidence_observations AS o
       WHERE o.tenant_id = v_ctx.tenant_id
         AND o.legal_entity_id = v_entity
         AND o.bank_account_id = p_bank_account_id
         AND o.observation_id = p_replaces_observation_id;

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
      END IF;

      IF v_row.source_lane <> 'staff_confirmed' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'evidence_from_statement');
    ELSIF v_row.standing <> 'observed' OR EXISTS (
      SELECT 1 FROM private.bank_evidence_observations AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.supersedes_observation_id = v_row.observation_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    END IF;
    END IF;

    v_problem := CASE
      WHEN (p_bank_date BETWEEN DATE '1900-01-01' AND DATE '9999-12-31') IS NOT TRUE
        THEN 'bank_date_invalid'
      WHEN p_bank_date > (
        SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
          FROM public.legal_entities AS le
         WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
      ) THEN 'bank_date_in_the_future'
      WHEN (p_direction IN ('money_in', 'money_out')) IS NOT TRUE THEN 'direction_missing'
      WHEN (p_amount_minor BETWEEN 1 AND 99999999999999) IS NOT TRUE THEN 'amount_invalid'
      WHEN v_explanation IS NULL THEN 'explanation_missing'
      WHEN pg_catalog.char_length(v_explanation) > 500 THEN 'explanation_too_long'
      WHEN p_replaces_observation_id IS NOT NULL
           AND (v_row.bank_date, v_row.direction, v_row.amount_minor, v_row.explanation)
             = (p_bank_date, p_direction, p_amount_minor, v_explanation)
        THEN 'nothing_changed'
    END;

    IF v_problem IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
    END IF;

    INSERT INTO private.bank_evidence_observations (
      tenant_id, legal_entity_id, bank_account_id, currency, observation_id, source_lane,
      standing, booking_status, bank_date, direction, amount_minor, explanation,
      supersedes_observation_id, recorded_at, recorded_by, recorded_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, v_entity, v_account.id, v_account.currency, p_command_id,
      'staff_confirmed', 'observed', 'posted', p_bank_date, p_direction, p_amount_minor,
      v_explanation, p_replaces_observation_id,
      pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id
    );

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'bank_evidence_confirmed_by_staff',
      'bank_evidence', p_command_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'legal_entity_id', v_entity,
        'bank_account_id', v_account.id,
        'replaces_observation_id', p_replaces_observation_id,
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );

    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'observation_id', p_command_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.withdraw_bank_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_observation_id UUID,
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
  v_row private.bank_evidence_observations;
  v_done private.bank_evidence_observations;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_outcome := 'exact_replay';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF pg_catalog.num_nulls(p_observation_id, p_command_id, p_correlation_id) > 0 THEN
    RAISE EXCEPTION 'bank_evidence_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_row
    FROM private.bank_evidence_observations AS o
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.legal_entity_id = v_entity
     AND o.observation_id = p_observation_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_done
    FROM private.bank_evidence_observations AS o
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.observation_id = p_command_id;

  IF FOUND THEN
    IF (v_done.recorded_by, v_done.source_lane, v_done.standing,
        v_done.supersedes_observation_id, v_done.withdrawal_reason)
       IS DISTINCT FROM
       (v_ctx.actor_id, 'staff_confirmed', 'withdrawn', p_observation_id, v_reason) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
  ELSE
    IF v_row.source_lane <> 'staff_confirmed' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'evidence_from_statement');
    ELSIF v_row.standing <> 'observed' OR EXISTS (
      SELECT 1 FROM private.bank_evidence_observations AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.supersedes_observation_id = v_row.observation_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    END IF;

    IF v_reason IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
    ELSIF pg_catalog.char_length(v_reason) > 500 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
    END IF;

    INSERT INTO private.bank_evidence_observations (
      tenant_id, legal_entity_id, bank_account_id, currency, observation_id, source_lane,
      standing, booking_status, bank_date, direction, amount_minor, explanation,
      withdrawal_reason, supersedes_observation_id,
      recorded_at, recorded_by, recorded_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, v_entity, v_row.bank_account_id, v_row.currency, p_command_id,
      'staff_confirmed', 'withdrawn', v_row.booking_status, v_row.bank_date, v_row.direction,
      v_row.amount_minor, v_row.explanation, v_reason, p_observation_id,
      pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id
    );

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'bank_evidence_withdrawn_by_staff',
      'bank_evidence', p_observation_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'legal_entity_id', v_entity,
        'bank_account_id', v_row.bank_account_id,
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );

    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'observation_id', p_observation_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.read_bank_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_statement_id UUID,
  p_with_earlier BOOLEAN,
  p_before_date DATE,
  p_before_observation_id UUID,
  p_limit INTEGER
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (p_limit BETWEEN 1 AND 200
      AND p_with_earlier IS NOT NULL
      AND (p_before_date IS NULL) = (p_before_observation_id IS NULL)) IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_evidence_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.bank_evidence_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF (p_bank_account_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM private.tenant_bank_accounts AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_entity
           AND a.id = p_bank_account_id))
     OR (p_statement_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM private.bank_statements AS s
         WHERE s.tenant_id = v_ctx.tenant_id
           AND s.legal_entity_id = v_entity
           AND s.statement_id = p_statement_id)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'today', (
      SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity),
    'accounts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'bank_account_id', a.id,
               'label', a.label,
               'last4', a.last4,
               'currency', a.currency
             ) ORDER BY pg_catalog.lower(a.label), a.id), '[]'::JSONB)
        FROM private.tenant_bank_accounts AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = v_entity),
    'statements', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'statement_id', s.statement_id,
               'bank_account_id', s.bank_account_id,
               'file_id', s.file_id,
               'first_date', s.first_date,
               'last_date', s.last_date,
               'row_count', s.row_count,
               'new_count', s.new_count,
               'changed_count', s.changed_count,
               'already_count', s.repeated_count,
               'left_out_count', pg_catalog.cardinality(s.left_out_rows),
               'left_out_rows', s.left_out_rows[1:50],
               'imported_at', s.imported_at,
               'imported_by_name', NULLIF(
                 private.profile_display_name(s.imported_by), s.imported_by::TEXT),
               'standing', CASE
                 WHEN w.statement_id IS NULL THEN 'live'
                 WHEN w.replaced_by_statement_id IS NULL THEN 'withdrawn'
                 ELSE 'replaced' END,
               'withdrawal_reason', w.reason
             ) ORDER BY s.imported_at DESC, s.statement_id), '[]'::JSONB)
        FROM private.bank_statements AS s
        LEFT JOIN private.bank_statement_withdrawals AS w
          ON w.tenant_id = v_ctx.tenant_id AND w.statement_id = s.statement_id
       WHERE s.tenant_id = v_ctx.tenant_id AND s.legal_entity_id = v_entity)
  ) || private.bank_evidence_page(
    v_ctx.tenant_id, v_entity, p_bank_account_id, p_statement_id, p_with_earlier,
    p_before_date, p_before_observation_id, p_limit
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_bank_statement_file(
  UUID, TEXT, TEXT, BIGINT
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_bank_statement_file(
  UUID, TEXT, TEXT, BIGINT
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.pending_bank_statement_file(
  UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.pending_bank_statement_file(
  UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.open_bank_statement_file(
  UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_bank_statement_file(
  UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.add_bank_account(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.add_bank_account(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.check_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, JSONB, INTEGER[], UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.check_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, JSONB, INTEGER[], UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.import_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, JSONB, JSONB, INTEGER[], UUID, TEXT, BOOLEAN, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, JSONB, JSONB, INTEGER[], UUID, TEXT, BOOLEAN, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.withdraw_bank_statement(
  UUID, UUID, UUID, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.withdraw_bank_statement(
  UUID, UUID, UUID, TEXT, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.confirm_bank_evidence(
  UUID, UUID, UUID, DATE, TEXT, BIGINT, TEXT, UUID, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_bank_evidence(
  UUID, UUID, UUID, DATE, TEXT, BIGINT, TEXT, UUID, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.withdraw_bank_evidence(
  UUID, UUID, UUID, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.withdraw_bank_evidence(
  UUID, UUID, UUID, TEXT, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.read_bank_evidence(
  UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_bank_evidence(
  UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_bank_statement_file(
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_bank_statement_file(
    authz.request_tenant_id(), p_file_name, p_content_type, p_byte_size
  );
$$;

ALTER FUNCTION public.start_bank_statement_file(
  TEXT, TEXT, BIGINT
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_bank_statement_file(
  TEXT, TEXT, BIGINT
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_bank_statement_file(
  TEXT, TEXT, BIGINT
) TO authenticated;

CREATE FUNCTION public.pending_bank_statement_file(
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.pending_bank_statement_file(
    authz.request_tenant_id(), p_file_id
  );
$$;

ALTER FUNCTION public.pending_bank_statement_file(
  UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pending_bank_statement_file(
  UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pending_bank_statement_file(
  UUID
) TO authenticated;

CREATE FUNCTION public.open_bank_statement_file(
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.open_bank_statement_file(
    authz.request_tenant_id(), p_file_id
  );
$$;

ALTER FUNCTION public.open_bank_statement_file(
  UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.open_bank_statement_file(
  UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_bank_statement_file(
  UUID
) TO authenticated;

CREATE FUNCTION public.add_bank_account(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_label TEXT,
  p_last4 TEXT,
  p_currency TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.add_bank_account(
    p_tenant_id, p_legal_entity_id, p_label, p_last4, p_currency, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.add_bank_account(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.add_bank_account(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_bank_account(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID
) TO authenticated;

CREATE FUNCTION public.check_bank_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_file_id UUID,
  p_file_sha256 TEXT,
  p_rows JSONB,
  p_left_out INTEGER[],
  p_replaces_statement_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.check_bank_statement(
    p_tenant_id, p_legal_entity_id, p_bank_account_id, p_file_id, p_file_sha256, p_rows, p_left_out, p_replaces_statement_id
  );
$$;

ALTER FUNCTION public.check_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, JSONB, INTEGER[], UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, JSONB, INTEGER[], UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, JSONB, INTEGER[], UUID
) TO authenticated;

CREATE FUNCTION public.import_bank_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_file_id UUID,
  p_file_sha256 TEXT,
  p_file_byte_size BIGINT,
  p_reading JSONB,
  p_rows JSONB,
  p_left_out INTEGER[],
  p_replaces_statement_id UUID,
  p_comparison_sha256 TEXT,
  p_accepts_changes BOOLEAN,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.import_bank_statement(
    p_tenant_id, p_legal_entity_id, p_bank_account_id, p_file_id, p_file_sha256, p_file_byte_size, p_reading, p_rows, p_left_out, p_replaces_statement_id, p_comparison_sha256, p_accepts_changes, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.import_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, JSONB, JSONB, INTEGER[], UUID, TEXT, BOOLEAN, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.import_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, JSONB, JSONB, INTEGER[], UUID, TEXT, BOOLEAN, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_bank_statement(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, JSONB, JSONB, INTEGER[], UUID, TEXT, BOOLEAN, UUID, UUID
) TO authenticated;

CREATE FUNCTION public.withdraw_bank_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_statement_id UUID,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.withdraw_bank_statement(
    p_tenant_id, p_legal_entity_id, p_statement_id, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.withdraw_bank_statement(
  UUID, UUID, UUID, TEXT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.withdraw_bank_statement(
  UUID, UUID, UUID, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_bank_statement(
  UUID, UUID, UUID, TEXT, UUID, UUID
) TO authenticated;

CREATE FUNCTION public.confirm_bank_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_bank_date DATE,
  p_direction TEXT,
  p_amount_minor BIGINT,
  p_explanation TEXT,
  p_replaces_observation_id UUID,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_bank_evidence(
    p_tenant_id, p_legal_entity_id, p_bank_account_id, p_bank_date, p_direction, p_amount_minor, p_explanation, p_replaces_observation_id, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.confirm_bank_evidence(
  UUID, UUID, UUID, DATE, TEXT, BIGINT, TEXT, UUID, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_bank_evidence(
  UUID, UUID, UUID, DATE, TEXT, BIGINT, TEXT, UUID, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_bank_evidence(
  UUID, UUID, UUID, DATE, TEXT, BIGINT, TEXT, UUID, UUID, UUID
) TO authenticated;

CREATE FUNCTION public.withdraw_bank_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_observation_id UUID,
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
  SELECT tenant_guard.withdraw_bank_evidence(
    p_tenant_id, p_legal_entity_id, p_observation_id, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.withdraw_bank_evidence(
  UUID, UUID, UUID, TEXT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.withdraw_bank_evidence(
  UUID, UUID, UUID, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_bank_evidence(
  UUID, UUID, UUID, TEXT, UUID, UUID
) TO authenticated;

CREATE FUNCTION public.read_bank_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_statement_id UUID,
  p_with_earlier BOOLEAN,
  p_before_date DATE,
  p_before_observation_id UUID,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_bank_evidence(
    p_tenant_id, p_legal_entity_id, p_bank_account_id, p_statement_id, p_with_earlier, p_before_date, p_before_observation_id, p_limit
  );
$$;

ALTER FUNCTION public.read_bank_evidence(
  UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_bank_evidence(
  UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_bank_evidence(
  UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER
) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
