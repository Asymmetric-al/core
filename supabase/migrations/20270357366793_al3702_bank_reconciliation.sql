-- AL-3702 (native fund accounting, task 8.1 and most of 8.2): a person reconciles a bank
-- account with the books Asym keeps, and a finished reconciliation protects its figure.
--
-- 1. The bank side is the bank evidence of #1086, read through
--    private.current_bank_rows. Nothing here copies the text of a row: a match holds
--    the id of the observation it used. Only a row the bank calls posted counts.
-- 2. private.bank_ledger_links: which account of the books a bank account belongs to.
--    A person says it, never a number or a name. One to one, same Legal Entity, U.S.
--    dollars, an account with the role bank. Each change is a new row with a reason, as
--    every setting of the books has, and the newest counts. It can change while no
--    reconciliation of the bank account is finished; the unfinished ones are then
--    dropped with their matches. One that had been finished before stays readable.
--    While an account is linked its role stays bank, entries or not: this file replaces
--    private.accounting_account_is_used, which the guard and the commands of the chart
--    ask, and tenant_guard.read_accounting_chart, which names the bank account when only
--    the link holds the role. A linked account can still be retired: it takes nothing new,
--    and what is on it is reconciled to the end.
-- 3. private.bank_reconciliations: one statement of one bank account, with the end date
--    and the closing balance a person typed. They are numbered from 1 without a gap;
--    each begins the day after the one before it ends, and the first one on the opening
--    date of the books. revision counts every change, so a second person's save on an
--    older one is refused.
-- 4. private.bank_reconciliation_members: what belongs together. The bank rows of a
--    match and its entry lines (or open items of the opening) have equal signed sums, to
--    the cent. A match without a bank row has lines that cancel each other out, and one
--    without a line has rows that do. A row or a line is in one match at most.
-- 5. private.bank_reconciliation_open_items: what had not cleared when the books opened.
--    The person states the balance of the bank at the opening and names each item. They
--    change no entry and are matched later like a line.
-- 6. private.bank_reconciliation_events: finished and reopened, added and never changed.
--    Both keep a reason. A finish keeps its figures, its matches, what was still open and
--    the share of every Fund, by id, date and amount, with a digest. An open item of the
--    opening can be corrected later, so a match holds its date, reference and amount.
--    Bank rows and entries never change, so their ids are enough. The name of a Fund, of
--    the account and of a person is read as it is today.
--
-- When it can finish. Two sums must both be exactly 0.00 off: the balance before plus
-- the bank rows of the statement against the closing balance, and the balance before
-- plus the matched lines against the same closing balance. Every bank row must be in a
-- match, every match must still hold rows that count, and the open items of the opening
-- must explain the difference between the bank and the opening entry. The balance of the
-- books less what is still open is then the balance of the statement. Nothing is rounded
-- and nothing is posted here. private.bank_reconciliation_figures is the one reading of
-- this: the page shows it and the finish asks it again under its locks.
--
-- What is proposed. A bank row and a line of the books with the same signed amount, at
-- most seven days apart, when nothing else could be the other half of either. An equal
-- reference decides first. Whatever is open on the account counts as something else, also
-- what can't be matched here and is never offered itself: pending rows, what an earlier
-- statement left open, what a match holds that has lost a bank row, and both sides up to
-- seven days past the end date. The rule looks only those seven days past the end.
-- A pair without an equal reference is not offered either while one of these lines has the
-- reference and amount of its bank row, or an open bank row those of its line, however far
-- away; only such a bank row counts from later too. A posted row from before the opening
-- counts only for that: the balance stated there holds it. A pending row settles nothing:
-- the line with its reference still counts for other rows. References are compared without
-- the spaces around them, and numbers without the zeros in front; two numbers that differ,
-- such as check numbers, are no pair. An entry with several lines on the account is never
-- offered, because one bank row may be a line of it or all of it: each open line counts,
-- and so does their sum. An entry and everything that corrects or reverses it are one
-- payment: the bank saw what they add up to. So one of them is offered without an equal
-- reference only when the others add up to 0.00 on this account, whatever their dates, and
-- what is open of those others does too: once a part was matched, the bank has seen that
-- part, and what is left is not the payment any more. Each counts as something else, and so
-- does the sum of what is open of them, beside each of them, unless one of them already
-- stands for it by that same test. A proposal is no match until a person takes it.
--
-- The protected balance (8.2). private.reconciled_balance_problem says whether the lines
-- of an entry change the balance of an account on or before the last finished end date.
-- Lines that cancel out on the account, a share that moves between Funds, are allowed. A
-- constraint trigger on private.accounting_entry_lines asks it at commit for every
-- entry, whoever posts, a replica session included. It looks at every line on its own
-- account, so the order of the lines and SET CONSTRAINTS ... IMMEDIATE make no difference.
-- The refusal has the code 23R01 and names the bank account and the date, from which the
-- API makes a sentence. Whoever owns the database can switch any trigger off, this one too.
-- Open from 8.2: the check of an entry (private.native_entry_check) doesn't ask yet, so
-- the preview doesn't show this refusal.
--
-- When the bank evidence changes afterwards. #1086 is not stopped and nothing is stored
-- twice: private.bank_evidence_changes works out, when somebody reads, which matched
-- rows no longer count and which rows of a finished statement are new. Such a
-- reconciliation counts as not reconciled until it is reopened and finished again, and
-- so does every later one of the bank account: private.changed_bank_reconciliations
-- decides both, for the page and for the close of a month. A later one that is still
-- being worked on can't be finished before (earlier_changed). Reopening the earlier one
-- doesn't end that while one of its matches holds a row that no longer counts, because the
-- line in that match is what the later one would look for. For the same reason the page
-- offers to enter a bank row only while no statement of the bank account, earlier, later or
-- this one, has a match that lost its bank row (match_to_take_apart). The command that
-- posts an entry doesn't ask this.
--
-- How long it takes. The page must not take longer as the organization posts more. So
-- whatever is asked about one entry is looked up by its id, one at a time (OFFSET 0 keeps
-- it that way), and never found by reading all entries. That holds without statistics too.
--
-- For the close of a month: private.account_reconciled_through_month. No close is here.
--
-- Rights. accounting.view reads, as it reads the bank evidence today.
-- accounting.manage_setup, which posts entries by hand today, does the work. No text asks
-- for a fresh sign-in here. Where the organization wants two persons, for everything or
-- above an amount, finishing is refused (second_person_needed), as an entry by hand is.
-- The amount is the largest of the closing balance, the money in and the money out of
-- the statement, without their signs.
--
-- Private matters. The text of a bank row can name a person. It is shown to those who may
-- read bank evidence and is in no table, audit row or error of this file. A Fund that
-- serves one worker comes back without its name, as in the entries.
--
-- Locks. A command takes the tenant row FOR SHARE, the assignment FOR SHARE,
-- accounting_books:<tenant> (exclusive to link, to begin or change a statement, to
-- finish and to reopen; shared to match), the approval policy (key 2896) shared when it
-- finishes, accounting_bank_evidence:<tenant> shared, then the row of the
-- reconciliation. No command of #1086 takes accounting_books, so none can take the two
-- the other way round. The new trigger takes accounting_books shared, which its
-- transaction holds already. This file takes SHARE ROW EXCLUSIVE on
-- private.accounting_entry_lines, private.accounting_accounts, private.accounting_destinations,
-- private.bank_evidence_observations, private.tenant_bank_accounts and public.tenants while
-- the empty tables and the trigger are created. No entity has books in Asym yet, so no
-- posting waits. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- its first CREATE TABLE with SQLSTATE 42P07 (duplicate_table) and changes nothing.
-- Whether the file has committed:
-- SELECT to_regclass('private.bank_reconciliation_events') IS NOT NULL;
-- Down: rollback_20270357366793_al3702_bank_reconciliation.sql, which refuses while a
-- bank account is linked.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.bank_ledger_links (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  bank_account_id UUID NOT NULL,
  currency TEXT NOT NULL
    CONSTRAINT bank_ledger_links_currency_check CHECK (currency = 'usd'),
  revision BIGINT NOT NULL
    CONSTRAINT bank_ledger_links_revision_check CHECK (revision >= 1),
  native_preparation BIGINT NOT NULL,
  account_id UUID,
  reason TEXT NOT NULL
    CONSTRAINT bank_ledger_links_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  changed_at TIMESTAMPTZ NOT NULL,
  changed_by UUID NOT NULL,
  changed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, bank_account_id, revision),
  CONSTRAINT bank_ledger_links_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT bank_ledger_links_bank_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency)
    REFERENCES private.tenant_bank_accounts (tenant_id, legal_entity_id, id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT bank_ledger_links_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT,
  CONSTRAINT bank_ledger_links_account_fk
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES private.accounting_accounts (tenant_id, account_id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.bank_ledger_links IS
  'Which account of the books a bank account belongs to, as a person said, and why. The newest revision counts; one without an account belongs to none (AL-3702).';

CREATE TABLE private.bank_reconciliations (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  bank_account_id UUID NOT NULL,
  currency TEXT NOT NULL
    CONSTRAINT bank_reconciliations_currency_check CHECK (currency = 'usd'),
  account_id UUID NOT NULL,
  number INTEGER NOT NULL
    CONSTRAINT bank_reconciliations_number_check CHECK (number >= 1),
  end_date DATE NOT NULL
    CONSTRAINT bank_reconciliations_date_check
      CHECK (end_date BETWEEN DATE '1900-01-01' AND DATE '9999-12-31'),
  closing_balance BIGINT NOT NULL
    CONSTRAINT bank_reconciliations_closing_check
      CHECK (closing_balance BETWEEN -99999999999999 AND 99999999999999),
  opening_balance BIGINT
    CONSTRAINT bank_reconciliations_opening_check
      CHECK (opening_balance BETWEEN -99999999999999 AND 99999999999999),
  state TEXT NOT NULL
    CONSTRAINT bank_reconciliations_state_check
      CHECK (state IN ('working', 'finished', 'dropped')),
  revision BIGINT NOT NULL
    CONSTRAINT bank_reconciliations_revision_check CHECK (revision >= 1),
  changed_at TIMESTAMPTZ NOT NULL,
  changed_by UUID NOT NULL,
  changed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  request_sha256 TEXT NOT NULL
    CONSTRAINT bank_reconciliations_request_check CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT bank_reconciliations_first_check
    CHECK (number = 1 OR opening_balance IS NULL),
  CONSTRAINT bank_reconciliations_bank_fk
    FOREIGN KEY (tenant_id, legal_entity_id, bank_account_id, currency)
    REFERENCES private.tenant_bank_accounts (tenant_id, legal_entity_id, id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT bank_reconciliations_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT,
  CONSTRAINT bank_reconciliations_account_fk
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES private.accounting_accounts (tenant_id, account_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX bank_reconciliations_number_key
  ON private.bank_reconciliations (tenant_id, bank_account_id, number)
  WHERE state <> 'dropped';
CREATE INDEX bank_reconciliations_account_idx
  ON private.bank_reconciliations (tenant_id, account_id, end_date DESC)
  WHERE state = 'finished';

COMMENT ON TABLE private.bank_reconciliations IS
  'One bank statement a person reconciles with the books: its end date, its closing balance and how far the work is. Every change counts the revision up (AL-3702).';

CREATE TABLE private.bank_reconciliation_open_items (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL,
  reconciliation_id UUID NOT NULL,
  item_date DATE NOT NULL
    CONSTRAINT bank_reconciliation_open_items_date_check
      CHECK (item_date BETWEEN DATE '1900-01-01' AND DATE '9999-12-31'),
  reference TEXT NOT NULL
    CONSTRAINT bank_reconciliation_open_items_reference_check CHECK (
      reference ~ '[^[:space:]]' AND reference !~ '[[:cntrl:]]'
      AND pg_catalog.char_length(reference) <= 100
    ),
  amount BIGINT NOT NULL
    CONSTRAINT bank_reconciliation_open_items_amount_check
      CHECK (amount BETWEEN -99999999999999 AND 99999999999999 AND amount <> 0),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT bank_reconciliation_open_items_work_fk
    FOREIGN KEY (tenant_id, reconciliation_id)
    REFERENCES private.bank_reconciliations (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX bank_reconciliation_open_items_work_idx
  ON private.bank_reconciliation_open_items (tenant_id, reconciliation_id);

COMMENT ON TABLE private.bank_reconciliation_open_items IS
  'What the bank had not cleared when the books opened, by date, reference and signed amount: money out is below zero. It changes no entry (AL-3702).';

CREATE TABLE private.bank_reconciliation_members (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  reconciliation_id UUID NOT NULL,
  group_id UUID NOT NULL,
  place INTEGER NOT NULL
    CONSTRAINT bank_reconciliation_members_place_check CHECK (place >= 1),
  observation_id UUID,
  entry_id UUID,
  ordinal INTEGER,
  open_item_id UUID,
  PRIMARY KEY (tenant_id, group_id, place),
  CONSTRAINT bank_reconciliation_members_one_check CHECK (
    pg_catalog.num_nonnulls(observation_id, entry_id, open_item_id) = 1
    AND (entry_id IS NULL) = (ordinal IS NULL)
  ),
  CONSTRAINT bank_reconciliation_members_work_fk
    FOREIGN KEY (tenant_id, reconciliation_id)
    REFERENCES private.bank_reconciliations (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT bank_reconciliation_members_row_fk
    FOREIGN KEY (observation_id, tenant_id)
    REFERENCES private.bank_evidence_observations (observation_id, tenant_id)
    ON DELETE RESTRICT,
  CONSTRAINT bank_reconciliation_members_line_fk
    FOREIGN KEY (tenant_id, entry_id, ordinal)
    REFERENCES private.accounting_entry_lines (tenant_id, entry_id, ordinal)
    ON DELETE RESTRICT,
  CONSTRAINT bank_reconciliation_members_item_fk
    FOREIGN KEY (tenant_id, open_item_id)
    REFERENCES private.bank_reconciliation_open_items (tenant_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX bank_reconciliation_members_row_key
  ON private.bank_reconciliation_members (tenant_id, observation_id)
  WHERE observation_id IS NOT NULL;
CREATE UNIQUE INDEX bank_reconciliation_members_line_key
  ON private.bank_reconciliation_members (tenant_id, entry_id, ordinal)
  WHERE entry_id IS NOT NULL;
CREATE UNIQUE INDEX bank_reconciliation_members_item_key
  ON private.bank_reconciliation_members (tenant_id, open_item_id)
  WHERE open_item_id IS NOT NULL;
CREATE INDEX bank_reconciliation_members_work_idx
  ON private.bank_reconciliation_members (tenant_id, reconciliation_id, group_id);

COMMENT ON TABLE private.bank_reconciliation_members IS
  'The matches of a reconciliation: the bank rows, entry lines and open items of a group have equal signed sums. Each is in one group at most (AL-3702).';

CREATE TABLE private.bank_reconciliation_events (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  reconciliation_id UUID NOT NULL,
  sequence INTEGER NOT NULL
    CONSTRAINT bank_reconciliation_events_sequence_check CHECK (sequence >= 1),
  outcome TEXT NOT NULL
    CONSTRAINT bank_reconciliation_events_outcome_check
      CHECK (outcome IN ('finished', 'reopened')),
  revision BIGINT NOT NULL,
  reason TEXT NOT NULL
    CONSTRAINT bank_reconciliation_events_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  content TEXT,
  content_sha256 TEXT,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, reconciliation_id, sequence),
  CONSTRAINT bank_reconciliation_events_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT bank_reconciliation_events_shape_check CHECK (
    CASE outcome
      WHEN 'finished' THEN content IS NOT NULL
        AND content_sha256 IS NOT DISTINCT FROM pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex')
      ELSE pg_catalog.num_nonnulls(content, content_sha256) = 0
    END
  ),
  CONSTRAINT bank_reconciliation_events_work_fk
    FOREIGN KEY (tenant_id, reconciliation_id)
    REFERENCES private.bank_reconciliations (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.bank_reconciliation_events IS
  'When a reconciliation was finished or reopened, by whom and why. Rows are added and never changed; a finish keeps what it held, by id, date and amount (AL-3702).';

ALTER TABLE private.bank_ledger_links OWNER TO postgres;
ALTER TABLE private.bank_ledger_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_ledger_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_ledger_links
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_ledger_links TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_ledger_links
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_ledger_links_no_mutate
  BEFORE UPDATE OR DELETE ON private.bank_ledger_links
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_ledger_links ENABLE ALWAYS TRIGGER bank_ledger_links_no_mutate;

CREATE TRIGGER bank_ledger_links_no_truncate
  BEFORE TRUNCATE ON private.bank_ledger_links
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_ledger_links ENABLE ALWAYS TRIGGER bank_ledger_links_no_truncate;

ALTER TABLE private.bank_reconciliations OWNER TO postgres;
ALTER TABLE private.bank_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_reconciliations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_reconciliations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_reconciliations TO tenant_guard;
GRANT UPDATE (end_date, closing_balance, opening_balance, state, revision, changed_at,
              changed_by, changed_by_assignment_id, command_id, request_sha256)
  ON TABLE private.bank_reconciliations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_reconciliations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_reconciliations_no_truncate
  BEFORE TRUNCATE ON private.bank_reconciliations
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_reconciliations ENABLE ALWAYS TRIGGER bank_reconciliations_no_truncate;

ALTER TABLE private.bank_reconciliation_open_items OWNER TO postgres;
ALTER TABLE private.bank_reconciliation_open_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_reconciliation_open_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_reconciliation_open_items
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, DELETE ON TABLE private.bank_reconciliation_open_items TO tenant_guard;
GRANT UPDATE (item_date, reference, amount)
  ON TABLE private.bank_reconciliation_open_items TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_reconciliation_open_items
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_reconciliation_open_items_no_truncate
  BEFORE TRUNCATE ON private.bank_reconciliation_open_items
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_reconciliation_open_items ENABLE ALWAYS TRIGGER bank_reconciliation_open_items_no_truncate;

ALTER TABLE private.bank_reconciliation_members OWNER TO postgres;
ALTER TABLE private.bank_reconciliation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_reconciliation_members FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_reconciliation_members
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, DELETE ON TABLE private.bank_reconciliation_members TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_reconciliation_members
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_reconciliation_members_no_truncate
  BEFORE TRUNCATE ON private.bank_reconciliation_members
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_reconciliation_members ENABLE ALWAYS TRIGGER bank_reconciliation_members_no_truncate;

ALTER TABLE private.bank_reconciliation_events OWNER TO postgres;
ALTER TABLE private.bank_reconciliation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bank_reconciliation_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bank_reconciliation_events
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.bank_reconciliation_events TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.bank_reconciliation_events
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER bank_reconciliation_events_no_mutate
  BEFORE UPDATE OR DELETE ON private.bank_reconciliation_events
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_reconciliation_events ENABLE ALWAYS TRIGGER bank_reconciliation_events_no_mutate;

CREATE TRIGGER bank_reconciliation_events_no_truncate
  BEFORE TRUNCATE ON private.bank_reconciliation_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.bank_reconciliation_events ENABLE ALWAYS TRIGGER bank_reconciliation_events_no_truncate;

CREATE FUNCTION private.guard_bank_ledger_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.revision <> 1 + (
    SELECT COALESCE(pg_catalog.max(k.revision), 0)
      FROM private.bank_ledger_links AS k
     WHERE k.tenant_id = NEW.tenant_id AND k.bank_account_id = NEW.bank_account_id
  ) THEN
    RAISE EXCEPTION 'bank_ledger_links: a link counts its changes'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.account_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.accounting_accounts AS a
     WHERE a.tenant_id = NEW.tenant_id
       AND a.legal_entity_id = NEW.legal_entity_id
       AND a.native_preparation = NEW.native_preparation
       AND a.account_id = NEW.account_id
       AND a.account_role = 'bank'
  ) THEN
    RAISE EXCEPTION 'bank_ledger_links: the account is no bank account of these books'
      USING ERRCODE = '23514';
  END IF;

  IF private.bank_account_of_ledger(NEW.tenant_id, NEW.account_id) <> NEW.bank_account_id THEN
    RAISE EXCEPTION 'bank_ledger_links: the account belongs to another bank account'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.bank_reconciliations AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.bank_account_id = NEW.bank_account_id
       AND r.state <> 'dropped'
  ) THEN
    RAISE EXCEPTION 'bank_ledger_links: a reconciliation uses the present link'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION private.bank_account_of_ledger(p_tenant_id UUID, p_account_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT k.bank_account_id
    FROM private.bank_ledger_links AS k
   WHERE k.tenant_id = p_tenant_id
     AND k.account_id = p_account_id
     AND NOT EXISTS (
       SELECT 1 FROM private.bank_ledger_links AS n
        WHERE n.tenant_id = p_tenant_id
          AND n.bank_account_id = k.bank_account_id
          AND n.revision > k.revision);
$$;

COMMENT ON FUNCTION private.bank_account_of_ledger(UUID, UUID) IS
  'The bank account that an account of the books belongs to now, if any (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_account_is_used(p_tenant_id UUID, p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = p_tenant_id AND l.account_id = p_account_id
  ) OR private.bank_account_of_ledger(p_tenant_id, p_account_id) IS NOT NULL;
$$;

COMMENT ON FUNCTION private.accounting_account_is_used(UUID, UUID) IS
  'Whether an account has a posted line or a bank account is linked to it now. The role of a used account never changes, and of a linked one not until the link changes (AL-3702).';

CREATE TRIGGER bank_ledger_links_guard
  BEFORE INSERT ON private.bank_ledger_links
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_bank_ledger_link();
ALTER TABLE private.bank_ledger_links ENABLE ALWAYS TRIGGER bank_ledger_links_guard;

CREATE FUNCTION private.guard_bank_reconciliation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bank_reconciliations: a reconciliation is never deleted'
      USING ERRCODE = '23514';
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'working' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'bank_reconciliations: a reconciliation begins as work, at its first revision'
        USING ERRCODE = '23514';
    END IF;
  ELSIF (NEW.tenant_id, NEW.id, NEW.legal_entity_id, NEW.native_preparation, NEW.bank_account_id,
         NEW.currency, NEW.account_id, NEW.number, NEW.revision)
        IS DISTINCT FROM
        (OLD.tenant_id, OLD.id, OLD.legal_entity_id, OLD.native_preparation, OLD.bank_account_id,
         OLD.currency, OLD.account_id, OLD.number, OLD.revision + 1) THEN
    RAISE EXCEPTION 'bank_reconciliations: a reconciliation keeps its identity and counts its changes'
      USING ERRCODE = '23514';
  ELSIF OLD.state = 'dropped'
     OR (OLD.state = 'finished' AND NEW.state <> 'working')
     OR (OLD.state <> NEW.state
         AND (NEW.end_date, NEW.closing_balance, NEW.opening_balance)
             IS DISTINCT FROM (OLD.end_date, OLD.closing_balance, OLD.opening_balance)) THEN
    RAISE EXCEPTION 'bank_reconciliations: a finished reconciliation can only be reopened as it is'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER bank_reconciliations_guard
  BEFORE INSERT OR UPDATE OR DELETE ON private.bank_reconciliations
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_bank_reconciliation();
ALTER TABLE private.bank_reconciliations ENABLE ALWAYS TRIGGER bank_reconciliations_guard;

CREATE FUNCTION private.guard_bank_reconciliation_work()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row JSONB := pg_catalog.to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
BEGIN
  IF TG_OP = 'UPDATE' AND pg_catalog.to_jsonb(NEW) - ARRAY['item_date', 'reference', 'amount']
       <> pg_catalog.to_jsonb(OLD) - ARRAY['item_date', 'reference', 'amount'] THEN
    RAISE EXCEPTION 'bank_reconciliations: a match is taken apart, never changed'
      USING ERRCODE = '23514';
  END IF;

  PERFORM 1
     FROM private.bank_reconciliations AS r
    WHERE r.tenant_id = (v_row ->> 'tenant_id')::UUID
      AND r.id = (v_row ->> 'reconciliation_id')::UUID
      AND r.state = 'working'
      FOR SHARE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bank_reconciliations: the work of a finished reconciliation never changes'
      USING ERRCODE = '23514';
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER bank_reconciliation_members_guard
  BEFORE INSERT OR UPDATE OR DELETE ON private.bank_reconciliation_members
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_bank_reconciliation_work();
ALTER TABLE private.bank_reconciliation_members
  ENABLE ALWAYS TRIGGER bank_reconciliation_members_guard;

CREATE TRIGGER bank_reconciliation_open_items_guard
  BEFORE INSERT OR UPDATE OR DELETE ON private.bank_reconciliation_open_items
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_bank_reconciliation_work();
ALTER TABLE private.bank_reconciliation_open_items
  ENABLE ALWAYS TRIGGER bank_reconciliation_open_items_guard;

CREATE FUNCTION private.reconciled_balance_problem(
  p_tenant_id UUID,
  p_entry_date DATE,
  p_lines JSONB
)
RETURNS TABLE (account_id UUID, end_date DATE, bank_account TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT moved.account_id, done.end_date, bank.label
    FROM (
      SELECT l.account_id
        FROM pg_catalog.jsonb_to_recordset(p_lines)
          AS l(account_id UUID, debit_amount BIGINT, credit_amount BIGINT)
       GROUP BY l.account_id
      HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0
    ) AS moved
   CROSS JOIN LATERAL (
     SELECT r.end_date, r.bank_account_id
       FROM private.bank_reconciliations AS r
      WHERE r.tenant_id = p_tenant_id
        AND r.account_id = moved.account_id
        AND r.state = 'finished'
      ORDER BY r.end_date DESC
      LIMIT 1
   ) AS done
    JOIN private.tenant_bank_accounts AS bank
      ON bank.tenant_id = p_tenant_id AND bank.id = done.bank_account_id
   WHERE done.end_date >= p_entry_date
   ORDER BY moved.account_id;
$$;

COMMENT ON FUNCTION private.reconciled_balance_problem(UUID, DATE, JSONB) IS
  'The accounts whose reconciled balance the lines of an entry of a day would change, each with its last finished end date and the name of its bank account. Lines that cancel out on an account change nothing (AL-3702).';

CREATE FUNCTION private.keep_reconciled_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_problem RECORD;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || NEW.tenant_id::TEXT, 0)
  );

  IF NOT EXISTS (
    SELECT 1 FROM private.bank_reconciliations AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.account_id = NEW.account_id
       AND r.state = 'finished'
  ) THEN
    RETURN NULL;
  END IF;

  SELECT p.account_id, p.end_date, p.bank_account INTO v_problem
    FROM private.reconciled_balance_problem(
      NEW.tenant_id,
      (SELECT e.entry_date FROM private.accounting_entries AS e
        WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entry_id),
      (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'account_id', l.account_id,
                'debit_amount', l.debit_amount,
                'credit_amount', l.credit_amount))
         FROM private.accounting_entry_lines AS l
        WHERE l.tenant_id = NEW.tenant_id
          AND l.entry_id = NEW.entry_id
          AND l.account_id = NEW.account_id)
    ) AS p;

  IF FOUND THEN
    RAISE EXCEPTION 'accounting_entry_changes_reconciled_balance'
      USING ERRCODE = '23R01',
            DETAIL = pg_catalog.jsonb_build_object(
              'account_id', v_problem.account_id, 'end_date', v_problem.end_date,
              'bank_account', v_problem.bank_account)::TEXT;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER accounting_entry_lines_reconciled
  AFTER INSERT ON private.accounting_entry_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION private.keep_reconciled_balance();
ALTER TABLE private.accounting_entry_lines
  ENABLE ALWAYS TRIGGER accounting_entry_lines_reconciled;

CREATE FUNCTION private.bank_reconciliation_scope(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT legal_entity_id UUID,
  OUT native_preparation BIGINT,
  OUT opening_date DATE,
  OUT today DATE,
  OUT problem JSONB
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_problem TEXT;
  v_books RECORD;
BEGIN
  SELECT e.legal_entity_id, e.problem
    INTO legal_entity_id, v_problem
    FROM private.accounting_legal_entity(p_tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    problem := pg_catalog.jsonb_build_object('outcome', v_problem);
    RETURN;
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = bank_reconciliation_scope.legal_entity_id
  ) THEN
    problem := '{"outcome": "setup_not_started"}'::JSONB;
    RETURN;
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(p_tenant_id, bank_reconciliation_scope.legal_entity_id);

  IF v_books.state <> 'native' THEN
    problem := '{"outcome": "refused", "reason": "books_not_started"}'::JSONB;
    RETURN;
  END IF;

  native_preparation := v_books.native_preparation;

  SELECT p.opening_date INTO opening_date
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = bank_reconciliation_scope.legal_entity_id
     AND p.preparation = v_books.native_preparation;

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = bank_reconciliation_scope.legal_entity_id;
END;
$$;

CREATE FUNCTION private.bank_reconciliation_start(
  p_tenant_id UUID,
  p_reconciliation_id UUID,
  OUT starts_on DATE,
  OUT balance_before BIGINT,
  OUT has_opening BOOLEAN,
  OUT opening_book_balance BIGINT,
  OUT opening_items BIGINT,
  OUT earlier_open BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN r.number = 1 THEN prepared.opening_date ELSE before.end_date + 1 END,
         CASE WHEN r.number = 1 THEN COALESCE(r.opening_balance, 0) ELSE before.closing_balance END,
         r.number = 1 AND entry.id IS NOT NULL,
         CASE WHEN r.number = 1 THEN COALESCE((
           SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
             FROM private.accounting_entry_lines AS l
            WHERE l.tenant_id = p_tenant_id
              AND l.entry_id = entry.id
              AND l.account_id = r.account_id
         ), 0)::BIGINT ELSE 0 END,
         CASE WHEN r.number = 1 THEN COALESCE((
           SELECT pg_catalog.sum(i.amount)
             FROM private.bank_reconciliation_open_items AS i
            WHERE i.tenant_id = p_tenant_id AND i.reconciliation_id = r.id
         ), 0)::BIGINT ELSE 0 END,
         COALESCE(before.state <> 'finished', FALSE)
    FROM private.bank_reconciliations AS r
    JOIN private.accounting_native_preparations AS prepared
      ON prepared.tenant_id = r.tenant_id
     AND prepared.legal_entity_id = r.legal_entity_id
     AND prepared.preparation = r.native_preparation
    LEFT JOIN private.accounting_entries AS entry
      ON entry.tenant_id = r.tenant_id
     AND entry.legal_entity_id = r.legal_entity_id
     AND entry.native_preparation = r.native_preparation
     AND entry.origin = 'opening'
    LEFT JOIN private.bank_reconciliations AS before
      ON before.tenant_id = r.tenant_id
     AND before.bank_account_id = r.bank_account_id
     AND before.number = r.number - 1
     AND before.state <> 'dropped'
   WHERE r.tenant_id = p_tenant_id AND r.id = p_reconciliation_id;
$$;

COMMENT ON FUNCTION private.bank_reconciliation_start(UUID, UUID) IS
  'Where a reconciliation begins: its first day and the balance of the statement before it. The first one begins on the opening date, with the balance of the bank a person stated there, or at zero when the books started from nothing (AL-3702).';

CREATE FUNCTION private.bank_reconciliation_rows(p_tenant_id UUID, p_reconciliation_id UUID)
RETURNS TABLE (
  observation_id UUID,
  bank_date DATE,
  amount BIGINT,
  bank_reference TEXT,
  description TEXT,
  booking_status TEXT,
  counts BOOLEAN,
  group_id UUID
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET enable_nestloop = off
SET jit = off
AS $$
DECLARE
  v_work private.bank_reconciliations;
  v_starts_on DATE;
BEGIN
  SELECT r.* INTO v_work
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = p_tenant_id AND r.id = p_reconciliation_id;
  SELECT s.starts_on INTO v_starts_on
    FROM private.bank_reconciliation_start(p_tenant_id, p_reconciliation_id) AS s;

  RETURN QUERY
    WITH present AS MATERIALIZED (
      SELECT o.*
        FROM private.current_bank_rows(p_tenant_id, v_work.bank_account_id) AS o
       WHERE o.bank_date BETWEEN v_starts_on AND v_work.end_date
    ),
    held AS MATERIALIZED (
      SELECT m.observation_id, m.group_id
        FROM private.bank_reconciliation_members AS m
       WHERE m.tenant_id = p_tenant_id
         AND m.reconciliation_id = p_reconciliation_id
         AND m.observation_id IS NOT NULL
    )
    SELECT p.observation_id, p.bank_date,
           CASE p.direction WHEN 'money_in' THEN p.amount_minor ELSE -p.amount_minor END,
           p.bank_reference, p.description, p.booking_status,
           p.booking_status = 'posted', h.group_id
      FROM present AS p
      LEFT JOIN held AS h ON h.observation_id = p.observation_id
    UNION ALL
    SELECT o.observation_id, o.bank_date,
           CASE o.direction WHEN 'money_in' THEN o.amount_minor ELSE -o.amount_minor END,
           o.bank_reference, o.description, o.booking_status, FALSE, h.group_id
      FROM held AS h
      JOIN private.bank_evidence_observations AS o
        ON o.tenant_id = p_tenant_id AND o.observation_id = h.observation_id
     WHERE NOT EXISTS (SELECT 1 FROM present AS p WHERE p.observation_id = h.observation_id);
END;
$$;

COMMENT ON FUNCTION private.bank_reconciliation_rows(UUID, UUID) IS
  'The bank rows of a reconciliation with signed amounts, money out below zero, and the match each is in. One that is pending, or was matched and no longer stands, does not count (AL-3702).';

CREATE FUNCTION private.bank_reconciliation_rows_page(
  p_tenant_id UUID,
  p_reconciliation_id UUID,
  p_only_open BOOLEAN,
  p_amount BIGINT,
  p_from DATE,
  p_to DATE,
  p_offset INTEGER,
  p_limit INTEGER
)
RETURNS TABLE (
  total BIGINT,
  place BIGINT,
  observation_id UUID,
  bank_date DATE,
  amount BIGINT,
  bank_reference TEXT,
  description TEXT,
  booking_status TEXT,
  counts BOOLEAN,
  group_id UUID,
  line_after DATE
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
  WITH work AS MATERIALIZED (
    SELECT r.bank_account_id, r.account_id, r.end_date
      FROM private.bank_reconciliations AS r
     WHERE r.tenant_id = p_tenant_id AND r.id = p_reconciliation_id
  ),
  page AS MATERIALIZED (
    SELECT b.*, pg_catalog.count(*) OVER () AS total,
           pg_catalog.row_number() OVER (ORDER BY b.bank_date, b.observation_id) AS place
      FROM private.bank_reconciliation_rows(p_tenant_id, p_reconciliation_id) AS b
     WHERE (NOT p_only_open OR (b.group_id IS NULL AND b.counts))
       AND (p_amount IS NULL OR pg_catalog.abs(b.amount) = pg_catalog.abs(p_amount))
       AND (p_from IS NULL OR b.bank_date >= p_from)
       AND (p_to IS NULL OR b.bank_date <= p_to)
     ORDER BY b.bank_date, b.observation_id
    OFFSET p_offset LIMIT p_limit
  ),
  held AS MATERIALIZED (
    SELECT m.entry_id, m.ordinal
      FROM work AS w
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id
       AND r.bank_account_id = w.bank_account_id
       AND r.state <> 'dropped'
      JOIN private.bank_reconciliation_members AS m
        ON m.tenant_id = p_tenant_id AND m.reconciliation_id = r.id
     WHERE m.entry_id IS NOT NULL
  ),
  free AS MATERIALIZED (
    SELECT l.entry_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM private.accounting_entry_lines AS l
      LEFT JOIN held AS h ON h.entry_id = l.entry_id AND h.ordinal = l.ordinal
     WHERE l.tenant_id = p_tenant_id
       AND l.account_id = (SELECT w.account_id FROM work AS w)
       AND h.entry_id IS NULL
  ),
  candidate AS MATERIALIZED (
    SELECT u.entry_id, u.amount
      FROM (
        SELECT f.entry_id, f.amount FROM free AS f
        UNION ALL
        SELECT f.entry_id, pg_catalog.sum(f.amount)::BIGINT
          FROM free AS f
         GROUP BY f.entry_id
        HAVING pg_catalog.count(*) > 1
      ) AS u
     WHERE (u.amount IN (
       SELECT p.amount FROM page AS p WHERE p.counts AND p.group_id IS NULL)) IS TRUE
  ),
  after AS MATERIALIZED (
    SELECT c.amount, pg_catalog.min(e.entry_date) AS day
      FROM candidate AS c
     CROSS JOIN LATERAL (
       SELECT x.entry_date FROM private.accounting_entries AS x
        WHERE x.tenant_id = p_tenant_id
          AND x.id = c.entry_id
          AND x.entry_date > (SELECT w.end_date FROM work AS w)
          AND x.entry_date <= (SELECT w.end_date + 7 FROM work AS w)
          AND x.correction IS DISTINCT FROM 'reversal'
       OFFSET 0
     ) AS e
     WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_entries AS n
        WHERE n.tenant_id = p_tenant_id
          AND n.corrects_entry_id = c.entry_id
          AND n.correction = 'reversal'
       OFFSET 0)
     GROUP BY c.amount
  )
  SELECT p.total, p.place, p.observation_id, p.bank_date, p.amount, p.bank_reference,
         p.description, p.booking_status, p.counts, p.group_id, a.day
    FROM page AS p
    LEFT JOIN after AS a
      ON a.amount = p.amount
     AND a.day <= p.bank_date + 7
     AND p.counts
     AND p.group_id IS NULL;
$$;

COMMENT ON FUNCTION private.bank_reconciliation_rows_page(
  UUID, UUID, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) IS
  'One page of the bank rows of a reconciliation. An open one also has the first day after the statement, at most seven days from the row, on which an entry of the books has the same signed amount on the account: one open line, or all its open lines together. A reversal, or an entry that was reversed, is not named (AL-3702).';

CREATE FUNCTION private.bank_reconciliation_lines(p_tenant_id UUID, p_reconciliation_id UUID)
RETURNS TABLE (
  entry_id UUID,
  ordinal INTEGER,
  open_item_id UUID,
  item_date DATE,
  amount BIGINT,
  reference TEXT,
  fund_id UUID,
  group_id UUID,
  matched_later BOOLEAN,
  corrects_entry_id UUID
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET enable_nestloop = on
SET jit = off
AS $$
DECLARE
  v_work private.bank_reconciliations;
BEGIN
  SELECT r.* INTO v_work
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = p_tenant_id AND r.id = p_reconciliation_id;

  RETURN QUERY
    WITH held AS MATERIALIZED (
      SELECT m.entry_id, m.ordinal, m.open_item_id, m.group_id, r.number
        FROM private.bank_reconciliations AS r
        JOIN private.bank_reconciliation_members AS m
          ON m.tenant_id = r.tenant_id AND m.reconciliation_id = r.id
       WHERE r.tenant_id = p_tenant_id
         AND r.bank_account_id = v_work.bank_account_id
         AND r.state <> 'dropped'
         AND m.observation_id IS NULL
    )
    SELECT l.entry_id, l.ordinal, NULL::UUID, e.entry_date,
           COALESCE(l.debit_amount, -l.credit_amount), e.reference, l.fund_id,
           CASE WHEN h.number = v_work.number THEN h.group_id END,
           COALESCE(h.number > v_work.number, FALSE), e.corrects_entry_id
      FROM private.accounting_entry_lines AS l
      LEFT JOIN held AS h ON h.entry_id = l.entry_id AND h.ordinal = l.ordinal
     CROSS JOIN LATERAL (
       SELECT x.entry_date, x.reference, x.corrects_entry_id, x.origin
         FROM private.accounting_entries AS x
        WHERE x.tenant_id = p_tenant_id AND x.id = l.entry_id
       OFFSET 0
     ) AS e
     WHERE l.tenant_id = p_tenant_id
       AND l.account_id = v_work.account_id
       AND e.origin <> 'opening'
       AND e.entry_date <= v_work.end_date
       AND (h.number IS NULL OR h.number >= v_work.number)
    UNION ALL
    SELECT NULL::UUID, NULL::INTEGER, i.id, i.item_date, i.amount, i.reference, NULL::UUID,
           CASE WHEN h.number = v_work.number THEN h.group_id END,
           COALESCE(h.number > v_work.number, FALSE), NULL::UUID
      FROM private.bank_reconciliations AS first
      JOIN private.bank_reconciliation_open_items AS i
        ON i.tenant_id = p_tenant_id AND i.reconciliation_id = first.id
      LEFT JOIN held AS h ON h.open_item_id = i.id
     WHERE first.tenant_id = p_tenant_id
       AND first.bank_account_id = v_work.bank_account_id
       AND first.number = 1
       AND first.state <> 'dropped'
       AND (h.number IS NULL OR h.number >= v_work.number);
END;
$$;

COMMENT ON FUNCTION private.bank_reconciliation_lines(UUID, UUID) IS
  'What the books hold for a reconciliation: the entry lines of the account through its end date and the open items of the opening, without what an earlier reconciliation matched, each with its match here and the entry it corrects. The opening entry itself is not among them (AL-3702).';

CREATE FUNCTION private.bank_reconciliation_figures(p_tenant_id UUID, p_reconciliation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET jit = off
AS $$
DECLARE
  v_work private.bank_reconciliations;
  v_start RECORD;
  v_bank RECORD;
  v_books RECORD;
  v_funds JSONB;
  v_balance BIGINT;
  v_opening_off BIGINT;
  v_bank_off BIGINT;
  v_books_off BIGINT;
  v_amount BIGINT;
BEGIN
  SELECT r.* INTO v_work
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = p_tenant_id AND r.id = p_reconciliation_id;

  IF v_work.state = 'dropped' THEN
    RETURN (
      SELECT v.content::JSONB - ARRAY['matches', 'open_list', 'opening_list']
        FROM private.bank_reconciliation_events AS v
       WHERE v.tenant_id = p_tenant_id
         AND v.reconciliation_id = p_reconciliation_id
         AND v.outcome = 'finished'
       ORDER BY v.sequence DESC
       LIMIT 1);
  END IF;

  SELECT * INTO v_start
    FROM private.bank_reconciliation_start(p_tenant_id, p_reconciliation_id);

  SELECT COALESCE(pg_catalog.sum(b.amount) FILTER (WHERE b.counts), 0)::BIGINT AS total,
         COALESCE(pg_catalog.sum(b.amount)
           FILTER (WHERE b.counts AND b.amount > 0), 0)::BIGINT AS total_in,
         COALESCE(pg_catalog.sum(b.amount)
           FILTER (WHERE b.counts AND b.amount < 0), 0)::BIGINT AS total_out,
         pg_catalog.count(*) FILTER (WHERE b.counts) AS counted,
         pg_catalog.count(*) FILTER (WHERE b.counts AND b.group_id IS NULL) AS open,
         COALESCE(pg_catalog.sum(b.amount)
           FILTER (WHERE b.counts AND b.group_id IS NULL), 0)::BIGINT AS open_total,
         pg_catalog.count(*) FILTER (WHERE NOT b.counts AND b.group_id IS NULL) AS pending,
         pg_catalog.count(DISTINCT b.group_id) FILTER (WHERE NOT b.counts) AS broken
    INTO v_bank
    FROM private.bank_reconciliation_rows(p_tenant_id, p_reconciliation_id) AS b;

  SELECT COALESCE(pg_catalog.sum(k.amount) FILTER (WHERE k.group_id IS NOT NULL), 0)::BIGINT
           AS cleared,
         pg_catalog.count(*) FILTER (WHERE k.group_id IS NULL) AS open,
         COALESCE(pg_catalog.sum(k.amount)
           FILTER (WHERE k.group_id IS NULL AND k.amount > 0), 0)::BIGINT AS open_in,
         COALESCE(pg_catalog.sum(k.amount)
           FILTER (WHERE k.group_id IS NULL AND k.amount < 0), 0)::BIGINT AS open_out
    INTO v_books
    FROM private.bank_reconciliation_lines(p_tenant_id, p_reconciliation_id) AS k;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'fund_id', s.fund_id, 'amount', s.amount) ORDER BY s.fund_id), '[]'::JSONB),
         COALESCE(pg_catalog.sum(s.amount), 0)::BIGINT
    INTO v_funds, v_balance
    FROM (
      SELECT l.fund_id,
             pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT AS amount
        FROM private.accounting_entry_lines AS l
        LEFT JOIN (
          SELECT m.entry_id, m.ordinal
            FROM private.bank_reconciliations AS r
            JOIN private.bank_reconciliation_members AS m
              ON m.tenant_id = p_tenant_id AND m.reconciliation_id = r.id
           WHERE r.tenant_id = p_tenant_id
             AND r.bank_account_id = v_work.bank_account_id
             AND r.number < v_work.number
             AND r.state <> 'dropped'
             AND m.entry_id IS NOT NULL
        ) AS earlier ON earlier.entry_id = l.entry_id AND earlier.ordinal = l.ordinal
       WHERE l.tenant_id = p_tenant_id
         AND l.account_id = v_work.account_id
         AND (earlier.entry_id IS NOT NULL
              OR (SELECT e.entry_date FROM private.accounting_entries AS e
                   WHERE e.tenant_id = p_tenant_id AND e.id = l.entry_id) <= v_work.end_date)
       GROUP BY l.fund_id
    ) AS s;

  v_opening_off := CASE WHEN v_work.number = 1
    THEN v_start.balance_before + v_start.opening_items - v_start.opening_book_balance ELSE 0 END;
  v_bank_off := v_start.balance_before + v_bank.total - v_work.closing_balance;
  v_books_off := v_start.balance_before + v_books.cleared - v_work.closing_balance;
  v_amount := GREATEST(
    pg_catalog.abs(v_work.closing_balance), v_bank.total_in, -v_bank.total_out);

  RETURN pg_catalog.jsonb_build_object(
    'starts_on', v_start.starts_on,
    'end_date', v_work.end_date,
    'balance_before', v_start.balance_before,
    'closing_balance', v_work.closing_balance,
    'has_opening', v_start.has_opening,
    'opening_book_balance', v_start.opening_book_balance,
    'opening_items', v_start.opening_items,
    'opening_off', v_opening_off,
    'rows', v_bank.counted,
    'rows_total', v_bank.total,
    'rows_in', v_bank.total_in,
    'rows_out', v_bank.total_out,
    'rows_open', v_bank.open,
    'rows_open_total', v_bank.open_total,
    'rows_pending', v_bank.pending,
    'matches_broken', v_bank.broken,
    'bank_off', v_bank_off,
    'cleared_total', v_books.cleared,
    'books_off', v_books_off,
    'lines_open', v_books.open,
    'lines_open_in', v_books.open_in,
    'lines_open_out', v_books.open_out,
    'book_balance', v_balance,
    'funds', v_funds,
    'refusals', pg_catalog.to_jsonb(pg_catalog.array_remove(ARRAY[
      CASE WHEN EXISTS (
        SELECT 1 FROM public.contribution_approval_policies AS p
         WHERE p.tenant_id = p_tenant_id
           AND (p.ownership_mode = 'separation_of_duties'
                OR v_amount > p.second_approver_amount_cents)
      ) THEN 'second_person_needed' END,
      CASE WHEN EXISTS (
        SELECT 1
          FROM private.changed_bank_reconciliations(p_tenant_id, v_work.bank_account_id) AS c
         WHERE c.reconciliation_id = p_reconciliation_id AND c.earlier_id IS NOT NULL
      ) THEN 'earlier_changed' END,
      CASE WHEN v_start.earlier_open THEN 'earlier_not_finished' END,
      CASE WHEN NOT EXISTS (
        SELECT 1 FROM private.accounting_accounts AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.account_id = v_work.account_id
           AND a.account_role = 'bank'
      ) THEN 'account_not_bank' END,
      CASE WHEN v_opening_off <> 0 THEN 'opening_unexplained' END,
      CASE WHEN v_bank.broken > 0 THEN 'evidence_changed' END,
      CASE WHEN v_bank_off <> 0 THEN 'bank_off' END,
      CASE WHEN v_bank.open > 0 THEN 'rows_open' END,
      CASE WHEN v_books_off <> 0 THEN 'books_off' END
    ]::TEXT[], NULL))
  );
END;
$$;

COMMENT ON FUNCTION private.bank_reconciliation_figures(UUID, UUID) IS
  'The two sums of a reconciliation, how far each is off, what is open, the share of every Fund at the end date, and why it cannot be finished yet. The page shows it and the finish asks it again under its locks. One that was given up has the figures of its last finish, if any (AL-3702).';

CREATE FUNCTION private.bank_reconciliation_proposals(p_tenant_id UUID, p_reconciliation_id UUID)
RETURNS TABLE (
  observation_id UUID,
  entry_id UUID,
  ordinal INTEGER,
  open_item_id UUID,
  amount BIGINT,
  bank_date DATE,
  item_date DATE,
  same_reference BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
  WITH RECURSIVE work AS MATERIALIZED (
    SELECT r.bank_account_id, r.account_id, r.end_date, s.starts_on, prepared.opening_date
      FROM private.bank_reconciliations AS r
     CROSS JOIN LATERAL private.bank_reconciliation_start(p_tenant_id, r.id) AS s
      JOIN private.accounting_native_preparations AS prepared
        ON prepared.tenant_id = r.tenant_id
       AND prepared.legal_entity_id = r.legal_entity_id
       AND prepared.preparation = r.native_preparation
     WHERE r.tenant_id = p_tenant_id AND r.id = p_reconciliation_id
  ),
  present AS MATERIALIZED (
    SELECT o.observation_id, o.bank_date, o.booking_status,
           CASE o.direction WHEN 'money_in' THEN o.amount_minor ELSE -o.amount_minor END AS amount,
           pg_catalog.btrim(o.bank_reference, E' \t') AS reference
      FROM work AS w
     CROSS JOIN LATERAL private.current_bank_rows(p_tenant_id, w.bank_account_id) AS o
  ),
  held AS MATERIALIZED (
    SELECT m.group_id, m.observation_id, m.entry_id, m.ordinal, m.open_item_id
      FROM work AS w
      JOIN private.bank_reconciliations AS r
        ON r.tenant_id = p_tenant_id
       AND r.bank_account_id = w.bank_account_id
       AND r.state <> 'dropped'
      JOIN private.bank_reconciliation_members AS m
        ON m.tenant_id = p_tenant_id AND m.reconciliation_id = r.id
  ),
  free AS MATERIALIZED (
    SELECT l.entry_id, l.ordinal, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM private.accounting_entry_lines AS l
      LEFT JOIN held AS h ON h.entry_id = l.entry_id AND h.ordinal = l.ordinal
     WHERE l.tenant_id = p_tenant_id
       AND l.account_id = (SELECT w.account_id FROM work AS w)
       AND h.entry_id IS NULL
  ),
  undone AS MATERIALIZED (
    SELECT DISTINCT h.group_id
      FROM held AS h
      LEFT JOIN present AS o ON o.observation_id = h.observation_id
     WHERE h.observation_id IS NOT NULL AND o.observation_id IS NULL
  ),
  let_go AS MATERIALIZED (
    SELECT h.observation_id, h.entry_id, h.ordinal, h.open_item_id
      FROM held AS h JOIN undone AS u ON u.group_id = h.group_id
  ),
  bank AS MATERIALIZED (
    SELECT o.observation_id, o.bank_date AS day, o.amount,
           CASE WHEN o.reference ~ '^[0-9]+$'
             THEN COALESCE(NULLIF(pg_catalog.ltrim(o.reference, '0'), ''), '0')
             ELSE NULLIF(o.reference, '') END AS said,
           o.booking_status = 'pending' AS is_pending,
           o.bank_date <= w.end_date + 7
             AND (o.booking_status = 'pending' OR o.bank_date >= w.opening_date) AS is_near,
           o.booking_status = 'posted'
             AND h.observation_id IS NULL
             AND o.bank_date BETWEEN w.starts_on AND w.end_date AS offered
      FROM work AS w
     CROSS JOIN present AS o
      LEFT JOIN held AS h ON h.observation_id = o.observation_id
      LEFT JOIN let_go AS g ON g.observation_id = o.observation_id
     WHERE h.observation_id IS NULL OR g.observation_id IS NOT NULL
  ),
  line AS MATERIALIZED (
    SELECT k.entry_id, k.ordinal, k.open_item_id, k.item_date AS day, k.amount,
           pg_catalog.btrim(k.reference, E' \t') AS reference, k.corrects_entry_id, TRUE AS offered
      FROM private.bank_reconciliation_lines(p_tenant_id, p_reconciliation_id) AS k
     WHERE k.group_id IS NULL AND NOT k.matched_later
    UNION ALL
    SELECT f.entry_id, f.ordinal, NULL::UUID, e.entry_date, f.amount,
           pg_catalog.btrim(e.reference, E' \t'), e.corrects_entry_id, FALSE
      FROM free AS f
     CROSS JOIN LATERAL (
       SELECT x.entry_date, x.reference, x.corrects_entry_id, x.origin
         FROM private.accounting_entries AS x
        WHERE x.tenant_id = p_tenant_id AND x.id = f.entry_id
       OFFSET 0
     ) AS e
     WHERE e.origin <> 'opening'
       AND e.entry_date > (SELECT w.end_date FROM work AS w)
       AND e.entry_date <= (SELECT w.end_date + 7 FROM work AS w)
    UNION ALL
    SELECT g.entry_id, g.ordinal, NULL::UUID, e.entry_date,
           COALESCE(l.debit_amount, -l.credit_amount),
           pg_catalog.btrim(e.reference, E' \t'), e.corrects_entry_id, FALSE
      FROM let_go AS g
     CROSS JOIN LATERAL (
       SELECT x.entry_date, x.reference, x.corrects_entry_id
         FROM private.accounting_entries AS x
        WHERE x.tenant_id = p_tenant_id AND x.id = g.entry_id
       OFFSET 0
     ) AS e
     CROSS JOIN LATERAL (
       SELECT x.* FROM private.accounting_entry_lines AS x
        WHERE x.tenant_id = p_tenant_id AND x.entry_id = g.entry_id AND x.ordinal = g.ordinal
       OFFSET 0
     ) AS l
     WHERE e.entry_date <= (SELECT w.end_date + 7 FROM work AS w)
    UNION ALL
    SELECT NULL::UUID, NULL::INTEGER, i.id, i.item_date, i.amount,
           pg_catalog.btrim(i.reference, E' \t'), NULL::UUID, FALSE
      FROM let_go AS g
      JOIN private.bank_reconciliation_open_items AS i
        ON i.tenant_id = p_tenant_id AND i.id = g.open_item_id
  ),
  split AS MATERIALIZED (
    SELECT DISTINCT k.entry_id
      FROM line AS k
     WHERE k.entry_id IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM private.accounting_entry_lines AS x
          WHERE x.tenant_id = p_tenant_id
            AND x.entry_id = k.entry_id
            AND x.account_id = (SELECT w.account_id FROM work AS w)
            AND x.ordinal <> k.ordinal
         OFFSET 0)
  ),
  climb AS (
    SELECT k.entry_id, k.corrects_entry_id
      FROM line AS k
     WHERE k.corrects_entry_id IS NOT NULL
        OR EXISTS (
          SELECT 1 FROM private.accounting_entries AS x
           WHERE x.tenant_id = p_tenant_id AND x.corrects_entry_id = k.entry_id
          OFFSET 0)
    UNION
    SELECT e.id, e.corrects_entry_id
      FROM climb AS c
     CROSS JOIN LATERAL (
       SELECT x.id, x.corrects_entry_id FROM private.accounting_entries AS x
        WHERE x.tenant_id = p_tenant_id AND x.id = c.corrects_entry_id
       OFFSET 0
     ) AS e
  ),
  chain AS (
    SELECT c.entry_id AS first_id, c.entry_id FROM climb AS c WHERE c.corrects_entry_id IS NULL
    UNION ALL
    SELECT c.first_id, e.id
      FROM chain AS c
     CROSS JOIN LATERAL (
       SELECT x.id FROM private.accounting_entries AS x
        WHERE x.tenant_id = p_tenant_id AND x.corrects_entry_id = c.entry_id
       OFFSET 0
     ) AS e
  ),
  corrected AS MATERIALIZED (
    SELECT c.first_id, c.entry_id,
           pg_catalog.sum(pg_catalog.sum(COALESCE(l.amount, 0))) OVER (PARTITION BY c.first_id)
             - pg_catalog.sum(COALESCE(l.amount, 0)) AS others,
           pg_catalog.sum(l.amount) FILTER (WHERE h.entry_id IS NULL OR g.entry_id IS NOT NULL)
             AS open,
           COALESCE(pg_catalog.sum(pg_catalog.sum(l.amount)
             FILTER (WHERE h.entry_id IS NULL OR g.entry_id IS NOT NULL))
             OVER (PARTITION BY c.first_id), 0)
             - COALESCE(pg_catalog.sum(l.amount)
                 FILTER (WHERE h.entry_id IS NULL OR g.entry_id IS NOT NULL), 0) AS others_open
      FROM chain AS c
      LEFT JOIN LATERAL (
        SELECT x.ordinal, COALESCE(x.debit_amount, -x.credit_amount) AS amount
          FROM private.accounting_entry_lines AS x
         WHERE x.tenant_id = p_tenant_id
           AND x.entry_id = c.entry_id
           AND x.account_id = (SELECT w.account_id FROM work AS w)
        OFFSET 0
      ) AS l ON TRUE
      LEFT JOIN held AS h ON h.entry_id = c.entry_id AND h.ordinal = l.ordinal
      LEFT JOIN let_go AS g ON g.entry_id = c.entry_id AND g.ordinal = l.ordinal
     GROUP BY c.first_id, c.entry_id
  ),
  whole AS MATERIALIZED (
    SELECT c.first_id, pg_catalog.sum(c.open)::BIGINT AS amount
      FROM corrected AS c
     GROUP BY c.first_id
    HAVING pg_catalog.count(c.open) > 1
       AND pg_catalog.sum(c.open) <> 0
       AND pg_catalog.bool_and(c.others <> 0 OR c.others_open <> 0)
  ),
  book AS MATERIALIZED (
    SELECT pg_catalog.row_number() OVER () AS n, u.entry_id, u.ordinal, u.open_item_id, u.day,
           u.amount,
           CASE WHEN u.reference ~ '^[0-9]+$'
             THEN COALESCE(NULLIF(pg_catalog.ltrim(u.reference, '0'), ''), '0')
             ELSE NULLIF(u.reference, '') END AS said,
           u.is_part, u.offered AND NOT u.is_part AS offered
      FROM (
        SELECT k.entry_id, k.ordinal, k.open_item_id, k.day, k.amount, k.reference,
               s.entry_id IS NOT NULL AS is_part, k.offered
          FROM line AS k LEFT JOIN split AS s ON s.entry_id = k.entry_id
        UNION ALL
        SELECT k.entry_id, NULL::INTEGER, NULL::UUID, k.day,
               pg_catalog.sum(k.amount)::BIGINT, k.reference, FALSE, FALSE
          FROM line AS k JOIN split AS s ON s.entry_id = k.entry_id
         GROUP BY k.entry_id, k.day, k.reference
        HAVING pg_catalog.count(*) > 1 AND pg_catalog.sum(k.amount) <> 0
        UNION ALL
        SELECT DISTINCT c.first_id, NULL::INTEGER, NULL::UUID, k.day, w.amount, k.reference,
               FALSE, FALSE
          FROM line AS k
          JOIN corrected AS c ON c.entry_id = k.entry_id
          JOIN whole AS w ON w.first_id = c.first_id
      ) AS u
  ),
  bank_named AS MATERIALIZED (
    SELECT b.amount, b.said, b.day, pg_catalog.count(*) AS found,
           pg_catalog.bool_or(b.is_pending) AS is_pending,
           (pg_catalog.array_agg(b.observation_id))[1] AS observation_id
      FROM bank AS b
     WHERE b.is_near AND b.said IS NOT NULL
     GROUP BY b.amount, b.said, b.day
  ),
  book_named AS MATERIALIZED (
    SELECT k.amount, k.said, k.day, pg_catalog.count(*) AS found,
           pg_catalog.bool_or(k.is_part) AS is_part, pg_catalog.min(k.n) AS n
      FROM book AS k
     WHERE k.said IS NOT NULL
     GROUP BY k.amount, k.said, k.day
  ),
  near_named AS MATERIALIZED (
    SELECT b.observation_id, k.n, b.is_pending OR k.is_part AS settles_nothing,
           pg_catalog.sum(k.found) OVER (PARTITION BY b.amount, b.said, b.day) AS books,
           pg_catalog.sum(b.found) OVER (PARTITION BY k.amount, k.said, k.day) AS banks
      FROM bank_named AS b
      JOIN book_named AS k
        ON k.amount = b.amount AND k.said = b.said
       AND k.day BETWEEN b.day - 7 AND b.day + 7
  ),
  named AS MATERIALIZED (
    SELECT p.observation_id, p.n FROM near_named AS p
     WHERE p.books = 1 AND p.banks = 1 AND NOT p.settles_nothing
  ),
  bank_day AS MATERIALIZED (
    SELECT b.amount, b.day, pg_catalog.count(*) AS found,
           (pg_catalog.array_agg(b.observation_id))[1] AS observation_id
      FROM bank AS b
      LEFT JOIN named AS d ON d.observation_id = b.observation_id
     WHERE b.is_near AND d.observation_id IS NULL
     GROUP BY b.amount, b.day
  ),
  book_day AS MATERIALIZED (
    SELECT k.amount, k.day, pg_catalog.count(*) AS found, pg_catalog.min(k.n) AS n
      FROM book AS k
      LEFT JOIN named AS d ON d.n = k.n
     WHERE d.n IS NULL
     GROUP BY k.amount, k.day
  ),
  near AS MATERIALIZED (
    SELECT b.observation_id, k.n,
           pg_catalog.sum(k.found) OVER (PARTITION BY b.amount, b.day) AS books,
           pg_catalog.sum(b.found) OVER (PARTITION BY k.amount, k.day) AS banks
      FROM bank_day AS b
      JOIN book_day AS k
        ON k.amount = b.amount AND k.day BETWEEN b.day - 7 AND b.day + 7
  ),
  bank_says AS MATERIALIZED (
    SELECT DISTINCT b.amount, b.said FROM bank AS b WHERE b.said IS NOT NULL
  ),
  book_says AS MATERIALIZED (
    SELECT DISTINCT k.amount, k.said FROM book AS k WHERE k.said IS NOT NULL
  ),
  pair AS (
    SELECT d.observation_id, d.n, TRUE AS same_reference FROM named AS d
    UNION ALL
    SELECT p.observation_id, p.n, FALSE
      FROM near AS p
      JOIN bank AS b ON b.observation_id = p.observation_id
      JOIN book AS k ON k.n = p.n
      LEFT JOIN book_says AS elsewhere ON elsewhere.amount = b.amount AND elsewhere.said = b.said
      LEFT JOIN bank_says AS other ON other.amount = k.amount AND other.said = k.said
      LEFT JOIN corrected AS c ON c.entry_id = k.entry_id
       AND (c.others <> 0 OR c.others_open <> 0)
     WHERE p.books = 1 AND p.banks = 1
       AND elsewhere.said IS NULL
       AND other.said IS NULL
       AND c.entry_id IS NULL
       AND (b.said ~ '^[0-9]+$' AND k.said ~ '^[0-9]+$') IS NOT TRUE
  )
  SELECT p.observation_id, k.entry_id, k.ordinal, k.open_item_id, b.amount, b.day, k.day,
         p.same_reference
    FROM pair AS p
    JOIN bank AS b ON b.observation_id = p.observation_id
    JOIN book AS k ON k.n = p.n
   WHERE b.offered AND k.offered;
$$;

COMMENT ON FUNCTION private.bank_reconciliation_proposals(UUID, UUID) IS
  'Pairs of a bank row and a line with the same signed amount, at most seven days apart, where nothing else open on the account could be the other half; an equal reference decides first. Pending rows, the week after the statement, what a match that lost a bank row holds, and the lines and the sum of an entry with several lines count and are never offered. An entry with corrections is offered only by its reference, or when they, and what is open of them, add up to nothing here. The head of the migration has the whole rule. A person decides (AL-3702).';

CREATE FUNCTION private.bank_evidence_changes(p_tenant_id UUID, p_bank_account_id UUID)
RETURNS TABLE (reconciliation_id UUID, observation_id UUID, change TEXT)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
SET enable_nestloop = off
SET jit = off
AS $$
BEGIN
  RETURN QUERY
    WITH done AS MATERIALIZED (
      SELECT r.id, s.starts_on, r.end_date
        FROM private.bank_reconciliations AS r
       CROSS JOIN LATERAL private.bank_reconciliation_start(p_tenant_id, r.id) AS s
       WHERE r.tenant_id = p_tenant_id
         AND r.bank_account_id = p_bank_account_id
         AND r.state = 'finished'
    ),
    present AS MATERIALIZED (
      SELECT o.observation_id, o.bank_date
        FROM private.current_bank_rows(p_tenant_id, p_bank_account_id) AS o
       WHERE o.booking_status = 'posted'
    ),
    held AS MATERIALIZED (
      SELECT m.reconciliation_id, m.observation_id
        FROM private.bank_reconciliation_members AS m
        JOIN done AS d ON d.id = m.reconciliation_id
       WHERE m.tenant_id = p_tenant_id AND m.observation_id IS NOT NULL
    )
    SELECT h.reconciliation_id, h.observation_id, 'gone'
      FROM held AS h
     WHERE NOT EXISTS (SELECT 1 FROM present AS p WHERE p.observation_id = h.observation_id)
    UNION ALL
    SELECT d.id, p.observation_id, 'added'
      FROM present AS p
      JOIN done AS d ON p.bank_date BETWEEN d.starts_on AND d.end_date
     WHERE NOT EXISTS (SELECT 1 FROM held AS h WHERE h.observation_id = p.observation_id);
END;
$$;

COMMENT ON FUNCTION private.bank_evidence_changes(UUID, UUID) IS
  'What changed in the bank evidence of the finished reconciliations of a bank account: matched rows that no longer count, and rows that came in since. One with a change counts as not reconciled (AL-3702).';

CREATE FUNCTION private.changed_bank_reconciliations(p_tenant_id UUID, p_bank_account_id UUID)
RETURNS TABLE (
  reconciliation_id UUID,
  end_date DATE,
  evidence_changed BOOLEAN,
  earlier_id UUID,
  earlier_end_date DATE,
  earlier_state TEXT,
  state TEXT,
  holds_broken_match BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET enable_nestloop = off
SET jit = off
AS $$
  WITH held AS MATERIALIZED (
    SELECT m.reconciliation_id, m.observation_id
      FROM private.bank_reconciliations AS r
      JOIN private.bank_reconciliation_members AS m
        ON m.tenant_id = p_tenant_id
       AND m.reconciliation_id = r.id
       AND m.observation_id IS NOT NULL
     WHERE r.tenant_id = p_tenant_id
       AND r.bank_account_id = p_bank_account_id
       AND r.state <> 'dropped'
  ),
  broken AS MATERIALIZED (
    SELECT DISTINCT h.reconciliation_id
      FROM held AS h
      LEFT JOIN private.current_bank_rows(p_tenant_id, p_bank_account_id) AS o
        ON o.observation_id = h.observation_id
     WHERE o.observation_id IS NULL
  ),
  counting AS MATERIALIZED (
    SELECT r.id, r.number, r.end_date, r.state,
           r.id IN (SELECT b.reconciliation_id FROM broken AS b) AS is_broken,
           r.id IN (
             SELECT c.reconciliation_id
               FROM private.bank_evidence_changes(p_tenant_id, p_bank_account_id) AS c
           ) AS changed
      FROM private.bank_reconciliations AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.bank_account_id = p_bank_account_id
       AND r.state <> 'dropped'
  ),
  first AS MATERIALIZED (
    SELECT d.id, d.number, d.end_date, d.state
      FROM counting AS d
     WHERE d.changed OR d.is_broken
     ORDER BY d.number
     LIMIT 1
  )
  SELECT d.id, d.end_date, d.changed,
         CASE WHEN f.number < d.number THEN f.id END,
         CASE WHEN f.number < d.number THEN f.end_date END,
         CASE WHEN f.number < d.number THEN f.state END,
         d.state, d.is_broken
    FROM counting AS d
    JOIN first AS f ON f.number <= d.number;
$$;

COMMENT ON FUNCTION private.changed_bank_reconciliations(UUID, UUID) IS
  'The first reconciliation of a bank account to put right, and every later one, finished or not: the first is a finished one whose bank evidence changed, or an unfinished one with a match that lost a bank row. None of them counts until that one is right, and an unfinished one can''t be finished before. Also says which of them hold a match that lost a bank row, finished or not (AL-3702).';

CREATE FUNCTION private.account_reconciled_through_month(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_account_id UUID,
  p_period_start DATE,
  OUT status TEXT,
  OUT end_date DATE,
  OUT reconciliation_id UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_books RECORD;
  v_bank UUID;
  v_changed RECORD;
BEGIN
  SELECT * INTO v_books
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id);

  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_accounts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.native_preparation = v_books.native_preparation
       AND a.account_id = p_account_id
       AND a.account_role = 'bank'
  ) THEN
    status := 'account_not_bank';
    RETURN;
  END IF;

  v_bank := private.bank_account_of_ledger(p_tenant_id, p_account_id);

  IF v_bank IS NULL THEN
    status := 'account_not_linked';
    RETURN;
  END IF;

  SELECT r.end_date, r.id INTO end_date, reconciliation_id
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.bank_account_id = v_bank
     AND r.state = 'finished'
     AND r.end_date >= (pg_catalog.date_trunc('month', p_period_start::TIMESTAMP)
                          + INTERVAL '1 month' - INTERVAL '1 day')::DATE
   ORDER BY r.number
   LIMIT 1;

  IF NOT FOUND THEN
    status := 'not_reconciled';
    SELECT r.end_date, r.id INTO end_date, reconciliation_id
      FROM private.bank_reconciliations AS r
     WHERE r.tenant_id = p_tenant_id AND r.bank_account_id = v_bank AND r.state = 'finished'
     ORDER BY r.number DESC
     LIMIT 1;
    RETURN;
  END IF;

  status := 'reconciled';

  SELECT c.earlier_id, c.earlier_end_date INTO v_changed
    FROM private.changed_bank_reconciliations(p_tenant_id, v_bank) AS c
   WHERE c.reconciliation_id = account_reconciled_through_month.reconciliation_id;

  IF FOUND THEN
    status := 'evidence_changed';
    end_date := COALESCE(v_changed.earlier_end_date, end_date);
    reconciliation_id := COALESCE(v_changed.earlier_id, reconciliation_id);
  END IF;
END;
$$;

COMMENT ON FUNCTION private.account_reconciled_through_month(UUID, UUID, UUID, DATE) IS
  'Whether a bank account of the books is reconciled to 0.00 through the last day of a month: reconciled, not_reconciled, evidence_changed, account_not_linked or account_not_bank. The close of a month asks this (AL-3702).';

CREATE FUNCTION private.undo_misfit_bank_matches(p_tenant_id UUID, p_bank_account_id UUID)
RETURNS TABLE (reconciliation_id UUID, matches BIGINT)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH misfit AS (
    SELECT DISTINCT m.reconciliation_id, m.group_id
      FROM private.bank_reconciliations AS r
     CROSS JOIN LATERAL private.bank_reconciliation_start(p_tenant_id, r.id) AS s
      JOIN private.bank_reconciliation_members AS m
        ON m.tenant_id = p_tenant_id AND m.reconciliation_id = r.id
      LEFT JOIN private.bank_evidence_observations AS o
        ON o.tenant_id = p_tenant_id AND o.observation_id = m.observation_id
      LEFT JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id AND e.id = m.entry_id
     WHERE r.tenant_id = p_tenant_id
       AND r.bank_account_id = p_bank_account_id
       AND r.state = 'working'
       AND (o.bank_date NOT BETWEEN s.starts_on AND r.end_date OR e.entry_date > r.end_date)
  ),
  undone AS (
    DELETE FROM private.bank_reconciliation_members AS m
     USING misfit AS f
     WHERE m.tenant_id = p_tenant_id AND m.group_id = f.group_id
    RETURNING m.group_id
  )
  SELECT f.reconciliation_id, pg_catalog.count(*)
    FROM misfit AS f
   WHERE EXISTS (SELECT 1 FROM undone AS u WHERE u.group_id = f.group_id)
   GROUP BY f.reconciliation_id;
$$;

COMMENT ON FUNCTION private.undo_misfit_bank_matches(UUID, UUID) IS
  'Takes apart the matches of unfinished reconciliations that hold a row or an entry outside the days of their statement, after its end date changed, and counts them (AL-3702).';

CREATE FUNCTION private.bank_reconciliation_content(p_tenant_id UUID, p_reconciliation_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (private.bank_reconciliation_figures(p_tenant_id, p_reconciliation_id)
    || pg_catalog.jsonb_build_object(
      'opening_list', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'open_item_id', i.id, 'date', i.item_date, 'reference', i.reference,
                 'amount', i.amount) ORDER BY i.item_date, i.id), '[]'::JSONB)
          FROM private.bank_reconciliation_open_items AS i
         WHERE i.tenant_id = p_tenant_id AND i.reconciliation_id = p_reconciliation_id
      ),
      'open_list', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'entry_id', k.entry_id, 'ordinal', k.ordinal, 'open_item_id', k.open_item_id,
                 'date', k.item_date, 'reference', k.reference, 'amount', k.amount)
                 ORDER BY k.item_date, k.entry_id, k.ordinal, k.open_item_id), '[]'::JSONB)
          FROM private.bank_reconciliation_lines(p_tenant_id, p_reconciliation_id) AS k
         WHERE k.group_id IS NULL
      ),
      'matches', (
        SELECT COALESCE(pg_catalog.jsonb_agg(g.members ORDER BY g.group_id), '[]'::JSONB)
          FROM (
            SELECT m.group_id, pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(
                     pg_catalog.jsonb_build_object(
                       'observation_id', m.observation_id, 'entry_id', m.entry_id,
                       'ordinal', m.ordinal, 'open_item_id', m.open_item_id,
                       'date', i.item_date, 'reference', i.reference, 'amount', i.amount))
                     ORDER BY m.place) AS members
              FROM private.bank_reconciliation_members AS m
              LEFT JOIN private.bank_reconciliation_open_items AS i
                ON i.tenant_id = p_tenant_id AND i.id = m.open_item_id
             WHERE m.tenant_id = p_tenant_id AND m.reconciliation_id = p_reconciliation_id
             GROUP BY m.group_id
          ) AS g
      )
    ))::TEXT;
$$;

COMMENT ON FUNCTION private.bank_reconciliation_content(UUID, UUID) IS
  'What a reconciliation holds when it is finished: its figures, the open items of the opening, what is still open and its matches. An open item can change later, so its date, reference and amount are kept; bank rows and entries never change, so their ids are enough. No text of a bank row is in it (AL-3702).';

CREATE FUNCTION private.bank_fund_shares(p_tenant_id UUID, p_legal_entity_id UUID, p_funds JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'fund_id', s.fund_id, 'fund_name', f.name, 'amount', s.amount)
           ORDER BY f.name IS NULL, pg_catalog.lower(f.name), s.fund_id), '[]'::JSONB)
    FROM pg_catalog.jsonb_to_recordset(p_funds) AS s(fund_id UUID, amount BIGINT)
    LEFT JOIN public.funds AS f
      ON f.tenant_id = p_tenant_id
     AND f.legal_entity_id = p_legal_entity_id
     AND f.id = s.fund_id
     AND f.fund_kind <> 'missionary';
$$;

COMMENT ON FUNCTION private.bank_fund_shares(UUID, UUID, JSONB) IS
  'The share of each Fund in a bank account with its name, by the rule of the entries: a Fund that serves one worker has no name here (AL-3702).';

ALTER FUNCTION private.guard_bank_ledger_link() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_bank_ledger_link()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION private.bank_account_of_ledger(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_account_of_ledger(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_account_of_ledger(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.guard_bank_reconciliation() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_bank_reconciliation()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION private.guard_bank_reconciliation_work() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_bank_reconciliation_work()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION private.reconciled_balance_problem(UUID, DATE, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.reconciled_balance_problem(UUID, DATE, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reconciled_balance_problem(UUID, DATE, JSONB) TO tenant_guard;

ALTER FUNCTION private.keep_reconciled_balance() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.keep_reconciled_balance()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION private.bank_reconciliation_scope(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_scope(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_scope(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_reconciliation_start(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_start(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_start(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_reconciliation_rows(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_rows(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_rows(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_reconciliation_rows_page(
  UUID, UUID, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_rows_page(
  UUID, UUID, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_rows_page(
  UUID, UUID, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) TO tenant_guard;

ALTER FUNCTION private.bank_reconciliation_lines(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_lines(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_reconciliation_figures(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_figures(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_figures(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_reconciliation_proposals(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_proposals(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_proposals(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_evidence_changes(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_evidence_changes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_evidence_changes(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.changed_bank_reconciliations(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.changed_bank_reconciliations(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.changed_bank_reconciliations(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.account_reconciled_through_month(UUID, UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.account_reconciled_through_month(UUID, UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.account_reconciled_through_month(UUID, UUID, UUID, DATE) TO tenant_guard;

ALTER FUNCTION private.undo_misfit_bank_matches(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.undo_misfit_bank_matches(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.undo_misfit_bank_matches(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_reconciliation_content(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_reconciliation_content(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_reconciliation_content(UUID, UUID) TO tenant_guard;

ALTER FUNCTION private.bank_fund_shares(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.bank_fund_shares(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bank_fund_shares(UUID, UUID, JSONB) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_chart(
  p_tenant_id UUID,
  p_legal_entity_id UUID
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
  v_books RECORD;
  v_asked BOOLEAN;
  v_today DATE;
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

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);
  v_asked := private.native_policy_asked(v_ctx.tenant_id, v_entity);

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'today', v_today,
    'roles', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_role', r.account_role,
                 'class', r.account_class,
                 'normal_side', r.normal_side,
                 'donor_restrictions', r.donor_restrictions,
                 'several', r.several,
                 'starter_number', r.starter_number,
                 'starter_name', r.starter_name
               ) ORDER BY r.place)
        FROM private.accounting_account_roles() AS r
    ),
    'accounts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_id', a.account_id,
                 'account_role', a.account_role,
                 'number', a.number,
                 'name', a.name,
                 'revision', a.revision,
                 'retired_at', a.retired_at,
                 'role_is_fixed', a.retired_at IS NOT NULL
                   OR private.accounting_account_is_used(a.tenant_id, a.account_id),
                 'fixed_by_bank_account', CASE
                   WHEN a.retired_at IS NULL AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_entry_lines AS l
                      WHERE l.tenant_id = a.tenant_id AND l.account_id = a.account_id
                   ) THEN (
                     SELECT b.label FROM private.tenant_bank_accounts AS b
                      WHERE b.tenant_id = a.tenant_id
                        AND b.id = private.bank_account_of_ledger(a.tenant_id, a.account_id)
                   ) END
               ) ORDER BY a.number COLLATE "C"), '[]'::JSONB)
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = v_entity
         AND a.native_preparation = v_books.native_preparation
    ),
    'designations', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'designation_id', d.designation_id,
                 'revision', d.revision,
                 'name', d.name,
                 'amount_cents', d.amount_cents,
                 'decided_by', d.decided_by,
                 'decided_on', d.decided_on,
                 'reason', d.reason,
                 'recorded_at', d.recorded_at,
                 'recorded_by_name', NULLIF(
                   private.profile_display_name(d.recorded_by), d.recorded_by::TEXT)
               ) ORDER BY d.designation_id, d.revision DESC), '[]'::JSONB)
        FROM private.accounting_board_designations AS d
       WHERE d.tenant_id = v_ctx.tenant_id
         AND d.legal_entity_id = v_entity
         AND d.native_preparation = v_books.native_preparation
    ),
    'designated_cents', (
      SELECT COALESCE(pg_catalog.sum(d.amount_cents), 0)::TEXT
        FROM private.accounting_designations_on(
          v_ctx.tenant_id, v_entity, v_books.native_preparation, v_today) AS d
    ),
    'funds', CASE WHEN v_asked THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', f.id,
                 'name', f.name,
                 'restriction_class', f.restriction_class,
                 'is_active', COALESCE(f.is_active, FALSE)
               ) ORDER BY f.name, f.id), '[]'::JSONB)
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.fund_kind NOT IN ('missionary', 'system')
    ) ELSE '[]'::JSONB END,
    'policy', CASE WHEN v_asked THEN (
      SELECT pg_catalog.jsonb_build_object(
               'confirmed', COALESCE(
                 pg_catalog.jsonb_exists(p.content::JSONB -> 'choices', 'native_books'), FALSE),
               'not_decided', private.native_policy_undecided(p.content::JSONB))
        FROM (SELECT 1) AS asked
        LEFT JOIN private.accounting_policy_in_force(
          v_ctx.tenant_id, v_entity, 'posted_contributions') AS p ON TRUE
    ) END
  );
END;
$$;

CREATE FUNCTION tenant_guard.read_bank_reconciliations(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_scope RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_scope.legal_entity_id,
      'today', v_scope.today,
      'opening_date', v_scope.opening_date,
      'has_opening', EXISTS (
        SELECT 1 FROM private.accounting_entries AS e
         WHERE e.tenant_id = v_ctx.tenant_id
           AND e.legal_entity_id = v_scope.legal_entity_id
           AND e.native_preparation = v_scope.native_preparation
           AND e.origin = 'opening'),
      'may_work', COALESCE(
        'accounting.manage_setup' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)),
        FALSE),
      'two_people', EXISTS (
        SELECT 1 FROM public.contribution_approval_policies AS a
         WHERE a.tenant_id = v_ctx.tenant_id AND a.ownership_mode = 'separation_of_duties'),
      'two_people_over', (
        SELECT a.second_approver_amount_cents FROM public.contribution_approval_policies AS a
         WHERE a.tenant_id = v_ctx.tenant_id),
      'ledger_accounts', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'account_id', a.account_id, 'number', a.number, 'name', a.name,
                 'is_retired', a.retired_at IS NOT NULL,
                 'opening_book_balance', (
                   SELECT COALESCE(pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)), 0)
                     FROM private.accounting_entries AS e
                     JOIN private.accounting_entry_lines AS l
                       ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
                    WHERE e.tenant_id = v_ctx.tenant_id
                      AND e.legal_entity_id = v_scope.legal_entity_id
                      AND e.native_preparation = v_scope.native_preparation
                      AND e.origin = 'opening'
                      AND l.account_id = a.account_id)
               ) ORDER BY a.number, a.account_id), '[]'::JSONB)
          FROM private.accounting_accounts AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_scope.legal_entity_id
           AND a.native_preparation = v_scope.native_preparation
           AND a.account_role = 'bank'),
      'bank_accounts', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'bank_account_id', b.id, 'label', b.label, 'last4', b.last4,
                 'currency', b.currency, 'link_revision', COALESCE(b.revision, 0),
                 'account_id', b.account_id,
                 'reconciliations', (
                   SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                            'reconciliation_id', r.id, 'number', r.number,
                            'end_date', r.end_date, 'closing_balance', r.closing_balance,
                            'state', r.state,
                            'evidence_changed', COALESCE(
                              (b.changed -> r.id::TEXT ->> 'evidence_changed')::BOOLEAN, FALSE),
                            'earlier_changed_to', b.changed -> r.id::TEXT ->> 'earlier_end_date',
                            'changed_at', r.changed_at,
                            'changed_by_name', NULLIF(
                              private.profile_display_name(r.changed_by), r.changed_by::TEXT)
                          ) ORDER BY r.state = 'dropped', r.number DESC, r.changed_at DESC),
                            '[]'::JSONB)
                     FROM private.bank_reconciliations AS r
                    WHERE r.tenant_id = v_ctx.tenant_id
                      AND r.bank_account_id = b.id
                      AND (r.state <> 'dropped' OR EXISTS (
                        SELECT 1 FROM private.bank_reconciliation_events AS v
                         WHERE v.tenant_id = v_ctx.tenant_id AND v.reconciliation_id = r.id)))
               ) ORDER BY pg_catalog.lower(b.label), b.id), '[]'::JSONB)
          FROM (
            SELECT a.id, a.label, a.last4, a.currency, k.revision, k.account_id,
                   (SELECT pg_catalog.jsonb_object_agg(c.reconciliation_id, pg_catalog.to_jsonb(c))
                      FROM private.changed_bank_reconciliations(v_ctx.tenant_id, a.id) AS c
                   ) AS changed
              FROM private.tenant_bank_accounts AS a
              LEFT JOIN (
                SELECT DISTINCT ON (n.bank_account_id)
                       n.bank_account_id, n.revision, n.account_id
                  FROM private.bank_ledger_links AS n
                 WHERE n.tenant_id = v_ctx.tenant_id
                 ORDER BY n.bank_account_id, n.revision DESC
              ) AS k ON k.bank_account_id = a.id
             WHERE a.tenant_id = v_ctx.tenant_id
               AND a.legal_entity_id = v_scope.legal_entity_id
            OFFSET 0
          ) AS b
      )
    )
  );
END;
$$;

CREATE FUNCTION tenant_guard.read_bank_reconciliation(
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
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', v_ctx.tenant_id,
           'legal_entity_id', v_scope.legal_entity_id,
           'today', v_scope.today,
           'may_work', COALESCE(
             'accounting.manage_setup'
               = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
           'reconciliation_id', r.id,
           'bank_account_id', r.bank_account_id,
           'bank_label', b.label,
           'bank_last4', b.last4,
           'account_id', r.account_id,
           'account_number', a.number,
           'account_name', a.name,
           'number', r.number,
           'state', r.state,
           'revision', r.revision,
           'changed_at', r.changed_at,
           'changed_by_name', NULLIF(
             private.profile_display_name(r.changed_by), r.changed_by::TEXT),
           'broken_matches', (
             SELECT COALESCE(pg_catalog.jsonb_agg(g.group_id), '[]'::JSONB)
               FROM (
                 SELECT DISTINCT b.group_id
                   FROM private.bank_reconciliation_rows(v_ctx.tenant_id, r.id) AS b
                  WHERE r.state = 'working' AND NOT b.counts AND b.group_id IS NOT NULL
                  ORDER BY b.group_id
                  LIMIT 200
               ) AS g),
           'figures', figures.shown || pg_catalog.jsonb_build_object(
             'funds', private.bank_fund_shares(
               v_ctx.tenant_id, v_scope.legal_entity_id, figures.shown -> 'funds')),
           'can_reopen', r.state = 'finished' AND NOT EXISTS (
             SELECT 1 FROM private.bank_reconciliations AS n
              WHERE n.tenant_id = v_ctx.tenant_id
                AND n.bank_account_id = r.bank_account_id
                AND n.number > r.number
                AND n.state = 'finished'),
           'opening_list', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'open_item_id', i.id, 'date', i.item_date, 'reference', i.reference,
                      'amount', i.amount) ORDER BY i.item_date, i.reference, i.id), '[]'::JSONB)
               FROM private.bank_reconciliation_open_items AS i
              WHERE i.tenant_id = v_ctx.tenant_id AND i.reconciliation_id = r.id),
           'events', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'sequence', v.sequence, 'event', v.outcome, 'reason', v.reason,
                      'recorded_at', v.recorded_at,
                      'recorded_by_name', NULLIF(
                        private.profile_display_name(v.recorded_by), v.recorded_by::TEXT)
                    ) ORDER BY v.sequence DESC), '[]'::JSONB)
               FROM private.bank_reconciliation_events AS v
              WHERE v.tenant_id = v_ctx.tenant_id AND v.reconciliation_id = r.id),
           'evidence_changes', (
             SELECT COALESCE(pg_catalog.jsonb_agg(c.shown ORDER BY c.place), '[]'::JSONB)
               FROM (
                 SELECT pg_catalog.row_number() OVER (ORDER BY o.bank_date, o.observation_id)
                          AS place,
                        pg_catalog.jsonb_build_object(
                          'observation_id', o.observation_id, 'change', e.change,
                          'date', o.bank_date,
                          'amount', CASE o.direction WHEN 'money_in' THEN o.amount_minor
                            ELSE -o.amount_minor END,
                          'description', o.description) AS shown
                   FROM private.bank_evidence_changes(v_ctx.tenant_id, r.bank_account_id) AS e
                   JOIN private.bank_evidence_observations AS o
                     ON o.tenant_id = v_ctx.tenant_id AND o.observation_id = e.observation_id
                  WHERE e.reconciliation_id = r.id
                  ORDER BY o.bank_date, o.observation_id
                  LIMIT 100
               ) AS c),
           'proposals', (
             SELECT pg_catalog.jsonb_build_object(
                      'total', COALESCE(pg_catalog.max(p.total), 0),
                      'shown', COALESCE(pg_catalog.jsonb_agg(p.shown ORDER BY p.place), '[]'::JSONB),
                      'pending_near', r.state = 'working' AND EXISTS (
                        SELECT 1
                          FROM private.current_bank_rows(v_ctx.tenant_id, r.bank_account_id) AS o
                         WHERE o.booking_status = 'pending'
                           AND o.bank_date <= r.end_date + 7))
               FROM (
                 SELECT f.place, f.total, pg_catalog.jsonb_build_object(
                          'observation_id', f.observation_id, 'entry_id', f.entry_id,
                          'ordinal', f.ordinal, 'open_item_id', f.open_item_id,
                          'amount', f.amount, 'bank_date', f.bank_date,
                          'book_date', f.item_date, 'same_reference', f.same_reference,
                          'bank_text', o.description,
                          'book_text', COALESCE(e.reason, i.reference),
                          'bank_reference', o.bank_reference, 'book_reference', e.reference) AS shown
                   FROM (
                     SELECT q.*, pg_catalog.count(*) OVER () AS total,
                            pg_catalog.row_number() OVER (
                              ORDER BY q.bank_date, q.amount, q.observation_id) AS place
                       FROM private.bank_reconciliation_proposals(v_ctx.tenant_id, r.id) AS q
                      WHERE r.state = 'working'
                      ORDER BY q.bank_date, q.amount, q.observation_id
                      LIMIT 50
                   ) AS f
                   JOIN private.bank_evidence_observations AS o
                     ON o.tenant_id = v_ctx.tenant_id AND o.observation_id = f.observation_id
                   LEFT JOIN private.accounting_entries AS e
                     ON e.tenant_id = v_ctx.tenant_id AND e.id = f.entry_id
                   LEFT JOIN private.bank_reconciliation_open_items AS i
                     ON i.tenant_id = v_ctx.tenant_id AND i.id = f.open_item_id
               ) AS p)
         )
    INTO v_answer
    FROM private.bank_reconciliations AS r
    JOIN private.tenant_bank_accounts AS b
      ON b.tenant_id = r.tenant_id AND b.id = r.bank_account_id
    JOIN private.accounting_accounts AS a
      ON a.tenant_id = r.tenant_id AND a.account_id = r.account_id
   CROSS JOIN private.bank_reconciliation_figures(v_ctx.tenant_id, r.id) AS figures(shown)
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_scope.legal_entity_id
     AND r.native_preparation = v_scope.native_preparation
     AND r.id = p_reconciliation_id
     AND figures.shown IS NOT NULL;

  IF v_answer IS NULL THEN
    RETURN '{"outcome": "not_found"}'::JSONB;
  END IF;

  RETURN v_answer || (
    SELECT pg_catalog.jsonb_build_object(
             'earlier_changed_to', pg_catalog.max(c.earlier_end_date)
               FILTER (WHERE c.reconciliation_id = p_reconciliation_id),
             'earlier_changed_state', pg_catalog.max(c.earlier_state)
               FILTER (WHERE c.reconciliation_id = p_reconciliation_id),
             'match_to_take_apart', (pg_catalog.array_agg(
               pg_catalog.jsonb_build_object(
                 'reconciliation_id', c.reconciliation_id, 'end_date', c.end_date,
                 'state', c.state)
               ORDER BY c.end_date) FILTER (WHERE c.holds_broken_match))[1])
      FROM private.changed_bank_reconciliations(
             v_ctx.tenant_id, (v_answer ->> 'bank_account_id')::UUID) AS c);
END;
$$;

CREATE FUNCTION tenant_guard.read_bank_reconciliation_list(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_list TEXT,
  p_only_open BOOLEAN,
  p_amount BIGINT,
  p_from DATE,
  p_to DATE,
  p_offset INTEGER,
  p_limit INTEGER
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
  v_page JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (p_list IN ('bank', 'books', 'matches')
      AND p_only_open IS NOT NULL
      AND p_offset >= 0
      AND p_limit BETWEEN 1 AND 200) IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  END IF;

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

  IF p_list = 'bank' THEN
    SELECT pg_catalog.jsonb_build_object(
             'total', COALESCE(pg_catalog.max(f.total), 0),
             'items', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'observation_id', f.observation_id, 'date', f.bank_date, 'amount', f.amount,
               'description', f.description, 'reference', f.bank_reference,
               'counts', f.counts, 'is_pending', f.booking_status = 'pending',
               'match_id', f.group_id, 'line_after', f.line_after
             ) ORDER BY f.place), '[]'::JSONB))
      INTO v_page
      FROM private.bank_reconciliation_rows_page(
        v_ctx.tenant_id, v_work.id, p_only_open, p_amount, p_from, p_to, p_offset, p_limit) AS f;
  ELSIF p_list = 'books' THEN
    SELECT pg_catalog.jsonb_build_object(
             'total', COALESCE(pg_catalog.max(f.total), 0),
             'items', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'entry_id', f.entry_id, 'ordinal', f.ordinal, 'open_item_id', f.open_item_id,
               'date', f.item_date, 'amount', f.amount, 'reference', f.reference,
               'reason', e.reason, 'origin', e.origin, 'fund_name', u.name,
               'match_id', f.group_id, 'is_matched_later', f.matched_later,
               'open_in_entry', (
                 SELECT pg_catalog.count(*)
                   FROM private.accounting_entry_lines AS l
                  WHERE l.tenant_id = v_ctx.tenant_id
                    AND l.entry_id = f.entry_id
                    AND l.account_id = v_work.account_id
                    AND NOT EXISTS (
                      SELECT 1
                        FROM private.bank_reconciliation_members AS m
                       WHERE m.tenant_id = l.tenant_id
                         AND m.entry_id = l.entry_id
                         AND m.ordinal = l.ordinal))
             ) ORDER BY f.place), '[]'::JSONB))
      INTO v_page
      FROM (
        SELECT k.*, pg_catalog.count(*) OVER () AS total,
               pg_catalog.row_number() OVER (
                 ORDER BY k.item_date, k.entry_id, k.ordinal, k.open_item_id) AS place
          FROM (
            SELECT b.*, pg_catalog.sum(b.amount)
                     FILTER (WHERE b.group_id IS NULL AND NOT b.matched_later)
                     OVER (PARTITION BY b.entry_id) AS open_total
              FROM private.bank_reconciliation_lines(v_ctx.tenant_id, v_work.id) AS b
          ) AS k
         WHERE (NOT p_only_open OR k.group_id IS NULL)
           AND (p_amount IS NULL
                OR pg_catalog.abs(k.amount) = pg_catalog.abs(p_amount)
                OR (k.entry_id IS NOT NULL
                    AND k.group_id IS NULL
                    AND NOT k.matched_later
                    AND pg_catalog.abs(k.open_total) = pg_catalog.abs(p_amount)))
           AND (p_from IS NULL OR k.item_date >= p_from)
           AND (p_to IS NULL OR k.item_date <= p_to)
         ORDER BY k.item_date, k.entry_id, k.ordinal, k.open_item_id
        OFFSET p_offset LIMIT p_limit
      ) AS f
      LEFT JOIN private.accounting_entries AS e
        ON e.tenant_id = v_ctx.tenant_id AND e.id = f.entry_id
      LEFT JOIN public.funds AS u
        ON u.tenant_id = v_ctx.tenant_id
       AND u.legal_entity_id = v_scope.legal_entity_id
       AND u.id = f.fund_id
       AND u.fund_kind <> 'missionary';
  ELSE
    SELECT pg_catalog.jsonb_build_object(
             'total', COALESCE(pg_catalog.max(p.total), 0),
             'items', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'match_id', p.group_id, 'is_broken', p.is_broken, 'members', p.members
             ) ORDER BY p.place), '[]'::JSONB))
      INTO v_page
      FROM (
        SELECT g.*, pg_catalog.count(*) OVER () AS total,
               pg_catalog.row_number() OVER (
                 ORDER BY g.is_broken DESC, g.day, g.group_id) AS place
          FROM (
            SELECT m.group_id,
                   pg_catalog.min(COALESCE(b.bank_date, k.item_date)) AS day,
                   COALESCE(pg_catalog.bool_or(b.counts IS FALSE), FALSE) AS is_broken,
                   pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'is_bank', m.observation_id IS NOT NULL,
                     'entry_id', m.entry_id,
                     'date', COALESCE(b.bank_date, k.item_date),
                     'amount', COALESCE(b.amount, k.amount),
                     'text', COALESCE(b.description, e.reason, k.reference),
                     'counts', COALESCE(b.counts, TRUE)) ORDER BY m.place) AS members
              FROM private.bank_reconciliation_members AS m
              LEFT JOIN private.bank_reconciliation_rows(v_ctx.tenant_id, v_work.id) AS b
                ON b.observation_id = m.observation_id
              LEFT JOIN private.bank_reconciliation_lines(v_ctx.tenant_id, v_work.id) AS k
                ON COALESCE(k.entry_id, k.open_item_id) = COALESCE(m.entry_id, m.open_item_id)
               AND COALESCE(k.ordinal, 0) = COALESCE(m.ordinal, 0)
              LEFT JOIN private.accounting_entries AS e
                ON e.tenant_id = v_ctx.tenant_id AND e.id = m.entry_id
             WHERE m.tenant_id = v_ctx.tenant_id AND m.reconciliation_id = v_work.id
             GROUP BY m.group_id
            HAVING (p_amount IS NULL
                    OR pg_catalog.bool_or(pg_catalog.abs(b.amount) = pg_catalog.abs(p_amount))
                    OR pg_catalog.bool_or(pg_catalog.abs(k.amount) = pg_catalog.abs(p_amount))
                    OR pg_catalog.abs(pg_catalog.sum(b.amount)) = pg_catalog.abs(p_amount))
               AND (p_from IS NULL
                    OR pg_catalog.max(COALESCE(b.bank_date, k.item_date)) >= p_from)
               AND (p_to IS NULL
                    OR pg_catalog.min(COALESCE(b.bank_date, k.item_date)) <= p_to)
          ) AS g
         ORDER BY g.is_broken DESC, g.day, g.group_id
        OFFSET p_offset LIMIT p_limit
      ) AS p;
  END IF;

  RETURN v_page || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id,
    'reconciliation_id', v_work.id,
    'revision', v_work.revision
  );
END;
$$;

CREATE FUNCTION tenant_guard.read_finished_bank_reconciliation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_sequence INTEGER,
  p_offset INTEGER,
  p_limit INTEGER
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
  v_event private.bank_reconciliation_events;
  v_held JSONB;
  v_matches JSONB;
  v_open JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (p_sequence >= 1 AND p_offset >= 0 AND p_limit BETWEEN 1 AND 200) IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  SELECT v.* INTO v_event
    FROM private.bank_reconciliation_events AS v
    JOIN private.bank_reconciliations AS r
      ON r.tenant_id = v.tenant_id AND r.id = v.reconciliation_id
   WHERE v.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_scope.legal_entity_id
     AND r.native_preparation = v_scope.native_preparation
     AND v.reconciliation_id = p_reconciliation_id
     AND v.sequence = p_sequence
     AND v.outcome = 'finished';

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_held := v_event.content::JSONB;

  SELECT pg_catalog.jsonb_agg(one.item ORDER BY one.place) INTO v_open
    FROM pg_catalog.jsonb_array_elements(v_held -> 'open_list')
         WITH ORDINALITY AS one(item, place)
   WHERE one.place > p_offset AND one.place <= p_offset::BIGINT + p_limit;
  SELECT pg_catalog.jsonb_agg(one.item ORDER BY one.place) INTO v_matches
    FROM pg_catalog.jsonb_array_elements(v_held -> 'matches')
         WITH ORDINALITY AS one(item, place)
   WHERE one.place > p_offset AND one.place <= p_offset::BIGINT + p_limit;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id,
    'reconciliation_id', v_event.reconciliation_id,
    'sequence', v_event.sequence,
    'recorded_at', v_event.recorded_at,
    'recorded_by_name', NULLIF(
      private.profile_display_name(v_event.recorded_by), v_event.recorded_by::TEXT),
    'content_sha256', v_event.content_sha256,
    'figures', (v_held - ARRAY['matches', 'open_list', 'opening_list'])
      || pg_catalog.jsonb_build_object('funds', private.bank_fund_shares(
           v_ctx.tenant_id, v_scope.legal_entity_id, v_held -> 'funds')),
    'opening_list', v_held -> 'opening_list',
    'open_total', pg_catalog.jsonb_array_length(v_held -> 'open_list'),
    'open_list', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               o.item || pg_catalog.jsonb_build_object('reason', e.reason)
               ORDER BY o.place), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(v_open)
             WITH ORDINALITY AS o(item, place)
        LEFT JOIN private.accounting_entries AS e
          ON e.tenant_id = v_ctx.tenant_id AND e.id = (o.item ->> 'entry_id')::UUID),
    'matches_total', pg_catalog.jsonb_array_length(v_held -> 'matches'),
    'matches', (
      SELECT COALESCE(pg_catalog.jsonb_agg(g.members ORDER BY g.place), '[]'::JSONB)
        FROM (
          SELECT held.place, pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'is_bank', o.observation_id IS NOT NULL,
                   'entry_id', l.entry_id,
                   'date', COALESCE(
                     o.bank_date, e.entry_date, (one.member ->> 'date')::DATE),
                   'amount', CASE
                     WHEN o.direction = 'money_in' THEN o.amount_minor
                     WHEN o.direction = 'money_out' THEN -o.amount_minor
                     ELSE COALESCE(
                       l.debit_amount, -l.credit_amount, (one.member ->> 'amount')::BIGINT) END,
                   'text', COALESCE(o.description, e.reason, one.member ->> 'reference'),
                   'counts', TRUE
                 ) ORDER BY one.place) AS members
            FROM pg_catalog.jsonb_array_elements(v_matches)
                 WITH ORDINALITY AS held(members, place)
           CROSS JOIN pg_catalog.jsonb_array_elements(held.members)
                 WITH ORDINALITY AS one(member, place)
            LEFT JOIN private.bank_evidence_observations AS o
              ON o.tenant_id = v_ctx.tenant_id
             AND o.observation_id = (one.member ->> 'observation_id')::UUID
            LEFT JOIN private.accounting_entry_lines AS l
              ON l.tenant_id = v_ctx.tenant_id
             AND l.entry_id = (one.member ->> 'entry_id')::UUID
             AND l.ordinal = (one.member ->> 'ordinal')::INTEGER
            LEFT JOIN private.accounting_entries AS e
              ON e.tenant_id = v_ctx.tenant_id AND e.id = l.entry_id
           GROUP BY held.place
        ) AS g)
  );
END;
$$;

CREATE FUNCTION tenant_guard.link_bank_ledger(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_chart_entry_id UUID,
  p_reason TEXT,
  p_expected_revision BIGINT,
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
  v_scope RECORD;
  v_bank private.tenant_bank_accounts;
  v_link private.bank_ledger_links;
  v_ledger private.accounting_accounts;
  v_reason TEXT;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_bank_account_id IS NULL
     OR (p_expected_revision >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  SELECT a.* INTO v_bank
    FROM private.tenant_bank_accounts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.legal_entity_id = v_scope.legal_entity_id
     AND a.id = p_bank_account_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_chart_entry_id IS NOT NULL THEN
    SELECT a.* INTO v_ledger
      FROM private.accounting_accounts AS a
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.legal_entity_id = v_scope.legal_entity_id
       AND a.native_preparation = v_scope.native_preparation
       AND a.account_id = p_chart_entry_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT k.* INTO v_link
    FROM private.bank_ledger_links AS k
   WHERE k.tenant_id = v_ctx.tenant_id AND k.command_id = p_command_id;

  IF FOUND THEN
    IF (v_link.bank_account_id, v_link.changed_by, v_link.revision, v_link.account_id,
        v_link.reason)
       IS DISTINCT FROM
       (p_bank_account_id, v_ctx.actor_id, p_expected_revision + 1, p_chart_entry_id,
        v_reason) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_scope.legal_entity_id, 'bank_account_id', v_link.bank_account_id,
      'revision', v_link.revision);
  END IF;

  IF p_expected_revision <> (
    SELECT COALESCE(pg_catalog.max(k.revision), 0)
      FROM private.bank_ledger_links AS k
     WHERE k.tenant_id = v_ctx.tenant_id AND k.bank_account_id = p_bank_account_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := CASE
    WHEN v_bank.currency <> 'usd' THEN 'currency_not_supported'
    WHEN EXISTS (
      SELECT 1 FROM private.bank_reconciliations AS r
       WHERE r.tenant_id = v_ctx.tenant_id
         AND r.bank_account_id = p_bank_account_id
         AND r.state = 'finished') THEN 'link_is_used'
    WHEN p_chart_entry_id IS NOT NULL AND v_ledger.account_role <> 'bank' THEN 'account_not_bank'
    WHEN v_ledger.retired_at IS NOT NULL THEN 'account_retired'
    WHEN private.bank_account_of_ledger(v_ctx.tenant_id, p_chart_entry_id) <> p_bank_account_id
      THEN 'account_taken'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  DELETE FROM private.bank_reconciliation_members AS m
   USING private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.bank_account_id = p_bank_account_id
     AND r.state = 'working'
     AND m.tenant_id = r.tenant_id
     AND m.reconciliation_id = r.id;
  DELETE FROM private.bank_reconciliation_open_items AS i
   USING private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.bank_account_id = p_bank_account_id
     AND r.state = 'working'
     AND i.tenant_id = r.tenant_id
     AND i.reconciliation_id = r.id;
  UPDATE private.bank_reconciliations AS r
     SET state = 'dropped', revision = r.revision + 1,
         changed_at = pg_catalog.clock_timestamp(), changed_by = v_ctx.actor_id,
         changed_by_assignment_id = v_ctx.assignment_id, command_id = p_command_id
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.bank_account_id = p_bank_account_id
     AND r.state = 'working';

  INSERT INTO private.bank_ledger_links (
    tenant_id, legal_entity_id, bank_account_id, currency, revision, native_preparation,
    account_id, reason, changed_at, changed_by, changed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_scope.legal_entity_id, p_bank_account_id, v_bank.currency,
    p_expected_revision + 1, v_scope.native_preparation, p_chart_entry_id, v_reason,
    pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'bank_ledger_linked', 'bank_account',
    p_bank_account_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_scope.legal_entity_id,
      'ledger_account_id', p_chart_entry_id,
      'reason', v_reason,
      'revision', p_expected_revision + 1,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id, 'bank_account_id', p_bank_account_id,
    'revision', p_expected_revision + 1);
END;
$$;

CREATE FUNCTION tenant_guard.save_bank_reconciliation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_reconciliation_id UUID,
  p_statement JSONB,
  p_expected_revision BIGINT,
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
  v_scope RECORD;
  v_given RECORD;
  v_items JSONB;
  v_sha256 TEXT;
  v_work private.bank_reconciliations;
  v_last private.bank_reconciliations;
  v_later DATE;
  v_ledger UUID;
  v_starts_on DATE;
  v_has_opening BOOLEAN;
  v_problem TEXT;
  v_undone RECORD;
  v_matches BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_items := p_statement -> 'opening_list';
  SELECT * INTO v_given
    FROM pg_catalog.jsonb_to_record(p_statement)
      AS g(end_date DATE, closing_balance BIGINT, opening_balance BIGINT);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_bank_account_id IS NULL
     OR (p_expected_revision >= 0) IS NOT TRUE
     OR (p_reconciliation_id IS NULL) <> (p_expected_revision = 0)
     OR (v_given.end_date BETWEEN DATE '1900-01-01' AND DATE '9999-12-31') IS NOT TRUE
     OR (v_given.closing_balance BETWEEN -99999999999999 AND 99999999999999) IS NOT TRUE
     OR (v_given.opening_balance BETWEEN -99999999999999 AND 99999999999999) IS FALSE
     OR (CASE WHEN pg_catalog.jsonb_typeof(v_items) = 'array'
           THEN pg_catalog.jsonb_array_length(v_items) <= 500 END) IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_to_recordset(v_items)
        AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
     WHERE (i."date" >= DATE '1900-01-01'
            AND i.amount BETWEEN -99999999999999 AND 99999999999999
            AND i.amount <> 0
            AND i.reference ~ '[^[:space:]]'
            AND i.reference !~ '[[:cntrl:]]'
            AND pg_catalog.char_length(i.reference) <= 100) IS NOT TRUE
  ) OR (
    SELECT pg_catalog.count(i.open_item_id) <> pg_catalog.count(DISTINCT i.open_item_id)
      FROM pg_catalog.jsonb_to_recordset(v_items) AS i(open_item_id UUID)
  ) THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array('save', v_ctx.actor_id, p_legal_entity_id, p_bank_account_id,
      p_reconciliation_id, p_statement, p_expected_revision)::TEXT, 'UTF8')), 'hex');

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.tenant_bank_accounts AS a
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.legal_entity_id = v_scope.legal_entity_id
       AND a.id = p_bank_account_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT r.* INTO v_work
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.bank_account_id = p_bank_account_id
     AND r.command_id = p_command_id
     AND r.state <> 'dropped';

  IF FOUND THEN
    IF v_work.request_sha256 <> v_sha256 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_scope.legal_entity_id, 'reconciliation_id', v_work.id,
      'revision', v_work.revision, 'matches_undone', 0);
  END IF;

  SELECT k.account_id INTO v_ledger
    FROM private.bank_ledger_links AS k
   WHERE k.tenant_id = v_ctx.tenant_id AND k.bank_account_id = p_bank_account_id
   ORDER BY k.revision DESC
   LIMIT 1;

  IF p_reconciliation_id IS NOT NULL THEN
    SELECT r.* INTO v_work
      FROM private.bank_reconciliations AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.legal_entity_id = v_scope.legal_entity_id
       AND r.bank_account_id = p_bank_account_id
       AND r.id = p_reconciliation_id
       AND r.state <> 'dropped';

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF v_work.revision <> p_expected_revision THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    ELSIF v_work.state <> 'working' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'is_finished');
    END IF;
  END IF;

  SELECT r.* INTO v_last
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.bank_account_id = p_bank_account_id
     AND r.state <> 'dropped'
     AND (p_reconciliation_id IS NULL OR r.number < v_work.number)
   ORDER BY r.number DESC
   LIMIT 1;

  SELECT r.end_date INTO v_later
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.bank_account_id = p_bank_account_id
     AND r.state <> 'dropped'
     AND r.number = v_work.number + 1;

  v_starts_on := COALESCE(v_last.end_date + 1, v_scope.opening_date);
  v_has_opening := v_last.id IS NULL AND EXISTS (
    SELECT 1 FROM private.accounting_entries AS e
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.legal_entity_id = v_scope.legal_entity_id
       AND e.native_preparation = v_scope.native_preparation
       AND e.origin = 'opening');

  v_problem := CASE
    WHEN v_ledger IS NULL THEN 'account_not_linked'
    WHEN p_reconciliation_id IS NULL AND v_last.state = 'working' THEN 'earlier_not_finished'
    WHEN v_given.end_date < v_starts_on THEN 'end_date_too_early'
    WHEN v_given.end_date > v_scope.today THEN 'end_date_in_future'
    WHEN v_given.end_date >= v_later THEN 'end_date_after_next'
    WHEN v_has_opening AND v_given.opening_balance IS NULL THEN 'opening_balance_missing'
    WHEN NOT v_has_opening
         AND (v_given.opening_balance IS NOT NULL OR v_items <> '[]'::JSONB)
      THEN 'opening_not_asked'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_items) AS i("date" DATE)
       WHERE i."date" >= v_scope.opening_date) THEN 'open_item_too_late'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_items) AS i(open_item_id UUID)
       WHERE i.open_item_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM private.bank_reconciliation_open_items AS o
          WHERE o.tenant_id = v_ctx.tenant_id
            AND o.reconciliation_id = p_reconciliation_id
            AND o.id = i.open_item_id)) THEN 'open_item_unknown'
    WHEN EXISTS (
      SELECT 1
        FROM private.bank_reconciliation_open_items AS o
        JOIN private.bank_reconciliation_members AS m
          ON m.tenant_id = v_ctx.tenant_id AND m.open_item_id = o.id
        LEFT JOIN pg_catalog.jsonb_to_recordset(v_items)
          AS i(open_item_id UUID, amount BIGINT) ON i.open_item_id = o.id
       WHERE o.tenant_id = v_ctx.tenant_id
         AND o.reconciliation_id = p_reconciliation_id
         AND i.amount IS DISTINCT FROM o.amount) THEN 'open_item_is_matched'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  IF p_reconciliation_id IS NULL THEN
    INSERT INTO private.bank_reconciliations (
      tenant_id, id, legal_entity_id, native_preparation, bank_account_id, currency, account_id,
      number, end_date, closing_balance, opening_balance, state, revision, changed_at, changed_by,
      changed_by_assignment_id, command_id, request_sha256
    )
    VALUES (
      v_ctx.tenant_id, pg_catalog.gen_random_uuid(), v_scope.legal_entity_id,
      v_scope.native_preparation, p_bank_account_id, 'usd', v_ledger,
      COALESCE(v_last.number, 0) + 1, v_given.end_date, v_given.closing_balance,
      v_given.opening_balance, 'working', 1, pg_catalog.clock_timestamp(), v_ctx.actor_id,
      v_ctx.assignment_id, p_command_id, v_sha256
    )
    RETURNING * INTO v_work;
  ELSE
    UPDATE private.bank_reconciliations AS r
       SET end_date = v_given.end_date, closing_balance = v_given.closing_balance,
           opening_balance = v_given.opening_balance, revision = r.revision + 1,
           changed_at = pg_catalog.clock_timestamp(), changed_by = v_ctx.actor_id,
           changed_by_assignment_id = v_ctx.assignment_id, command_id = p_command_id,
           request_sha256 = v_sha256
     WHERE r.tenant_id = v_ctx.tenant_id AND r.id = v_work.id
    RETURNING * INTO v_work;
  END IF;

  DELETE FROM private.bank_reconciliation_open_items AS o
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.reconciliation_id = v_work.id
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_items) AS i(open_item_id UUID)
        WHERE i.open_item_id = o.id);
  UPDATE private.bank_reconciliation_open_items AS o
     SET item_date = i."date", reference = i.reference, amount = i.amount
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.reconciliation_id = v_work.id
     AND o.id = i.open_item_id
     AND (o.item_date, o.reference, o.amount) IS DISTINCT FROM (i."date", i.reference, i.amount);
  INSERT INTO private.bank_reconciliation_open_items (
    tenant_id, id, reconciliation_id, item_date, reference, amount
  )
  SELECT v_ctx.tenant_id, pg_catalog.gen_random_uuid(), v_work.id, i."date", i.reference, i.amount
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
   WHERE i.open_item_id IS NULL;

  v_matches := 0;

  FOR v_undone IN
    SELECT u.reconciliation_id, u.matches
      FROM private.undo_misfit_bank_matches(v_ctx.tenant_id, p_bank_account_id) AS u
  LOOP
    v_matches := v_matches + v_undone.matches;

    IF v_undone.reconciliation_id <> v_work.id THEN
      UPDATE private.bank_reconciliations AS r
         SET revision = r.revision + 1, changed_at = pg_catalog.clock_timestamp(),
             changed_by = v_ctx.actor_id, changed_by_assignment_id = v_ctx.assignment_id
       WHERE r.tenant_id = v_ctx.tenant_id AND r.id = v_undone.reconciliation_id;
    END IF;
  END LOOP;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'bank_reconciliation_saved', 'bank_reconciliation',
    v_work.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_scope.legal_entity_id,
      'bank_account_id', p_bank_account_id,
      'ledger_account_id', v_work.account_id,
      'end_date', v_work.end_date,
      'closing_balance', v_work.closing_balance,
      'opening_balance', v_work.opening_balance,
      'open_items', pg_catalog.jsonb_array_length(v_items),
      'matches_undone', v_matches,
      'revision', v_work.revision,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id, 'reconciliation_id', v_work.id,
    'revision', v_work.revision, 'matches_undone', v_matches);
END;
$$;

CREATE FUNCTION tenant_guard.change_bank_matches(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_matches JSONB,
  p_undo UUID[],
  p_expected_revision BIGINT,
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
  v_sha256 TEXT;
  v_members JSONB;
  v_unequal RECORD;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_reconciliation_id IS NULL
     OR (p_expected_revision >= 1) IS NOT TRUE
     OR (CASE WHEN pg_catalog.jsonb_typeof(p_matches) = 'array'
           THEN pg_catalog.jsonb_array_length(p_matches) <= 500
                AND pg_catalog.jsonb_array_length(p_matches)
                    + pg_catalog.cardinality(p_undo) BETWEEN 1 AND 1000
         END) IS NOT TRUE
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_array_elements(p_matches) AS g(one)
        WHERE (pg_catalog.jsonb_typeof(g.one -> 'bank') = 'array'
               AND pg_catalog.jsonb_typeof(g.one -> 'books') = 'array') IS NOT TRUE) THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array('match', v_ctx.actor_id, p_reconciliation_id, p_matches, p_undo,
      p_expected_revision)::TEXT, 'UTF8')), 'hex');

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_scope
    FROM private.bank_reconciliation_scope(v_ctx.tenant_id, p_legal_entity_id);

  IF v_scope.problem IS NOT NULL THEN
    RETURN v_scope.problem;
  END IF;

  PERFORM 1
     FROM private.bank_reconciliations AS r
    WHERE r.tenant_id = v_ctx.tenant_id
      AND r.state <> 'dropped'
      AND r.bank_account_id = (
        SELECT n.bank_account_id FROM private.bank_reconciliations AS n
         WHERE n.tenant_id = v_ctx.tenant_id AND n.id = p_reconciliation_id)
    ORDER BY r.number
      FOR UPDATE OF r;

  SELECT r.* INTO v_work
    FROM private.bank_reconciliations AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_scope.legal_entity_id
     AND r.native_preparation = v_scope.native_preparation
     AND r.id = p_reconciliation_id
     AND r.state <> 'dropped';

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF v_work.command_id = p_command_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_work.request_sha256 = v_sha256 THEN 'exact_replay'
        ELSE 'semantic_conflict' END,
      'tenant_id', v_ctx.tenant_id, 'legal_entity_id', v_scope.legal_entity_id,
      'reconciliation_id', v_work.id, 'revision', v_work.revision);
  ELSIF v_work.revision <> p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_work.state <> 'working' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'is_finished');
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_undo) AS u(group_id)
     WHERE NOT EXISTS (
       SELECT 1 FROM private.bank_reconciliation_members AS m
        WHERE m.tenant_id = v_ctx.tenant_id
          AND m.reconciliation_id = v_work.id
          AND m.group_id = u.group_id)
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'match_unknown');
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) ORDER BY f.match, f.side, f.place),
                  '[]'::JSONB),
         pg_catalog.min(f.problem)
    INTO v_members, v_problem
    FROM (
      SELECT a.*,
             CASE a.side WHEN 0 THEN b.amount ELSE k.amount END AS amount,
             CASE
               WHEN a.side = 0 THEN CASE
                 WHEN b.observation_id IS NULL OR (NOT b.counts AND b.group_id IS NULL)
                   THEN 'match_member_unknown'
                 WHEN b.group_id IS NOT NULL AND (b.group_id = ANY (p_undo) AND b.counts) IS NOT TRUE
                   THEN 'match_member_taken' END
               WHEN k.amount IS NULL THEN 'match_member_unknown'
               WHEN k.matched_later
                    OR (k.group_id IS NOT NULL AND (k.group_id = ANY (p_undo)) IS NOT TRUE)
                 THEN 'match_member_taken'
             END AS problem
        FROM (
          SELECT g.place AS match, 0 AS side, w.place AS place, w.id::UUID AS observation_id,
                 NULL::UUID AS entry_id, NULL::INTEGER AS ordinal, NULL::UUID AS open_item_id
            FROM pg_catalog.jsonb_array_elements(p_matches) WITH ORDINALITY AS g(one, place)
           CROSS JOIN pg_catalog.jsonb_array_elements_text(g.one -> 'bank')
                 WITH ORDINALITY AS w(id, place)
          UNION ALL
          SELECT g.place, 1, w.place, NULL::UUID, (w.line ->> 'entry_id')::UUID,
                 (w.line ->> 'ordinal')::INTEGER, (w.line ->> 'open_item_id')::UUID
            FROM pg_catalog.jsonb_array_elements(p_matches) WITH ORDINALITY AS g(one, place)
           CROSS JOIN pg_catalog.jsonb_array_elements(g.one -> 'books')
                 WITH ORDINALITY AS w(line, place)
        ) AS a
        LEFT JOIN private.bank_reconciliation_rows(v_ctx.tenant_id, v_work.id) AS b
          ON b.observation_id = a.observation_id
        LEFT JOIN private.bank_reconciliation_lines(v_ctx.tenant_id, v_work.id) AS k
          ON k.entry_id IS NOT DISTINCT FROM a.entry_id
         AND k.ordinal IS NOT DISTINCT FROM a.ordinal
         AND k.open_item_id IS NOT DISTINCT FROM a.open_item_id
         AND a.side = 1
    ) AS f;

  IF pg_catalog.jsonb_array_length(v_members) > 10000
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_to_recordset(v_members)
           AS m(observation_id UUID, entry_id UUID, ordinal INTEGER, open_item_id UUID)
        GROUP BY m.observation_id, m.entry_id, m.ordinal, m.open_item_id
       HAVING pg_catalog.count(*) > 1) THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  SELECT g.place, COALESCE(s.bank, 0) - COALESCE(s.books, 0) AS off INTO v_unequal
    FROM pg_catalog.generate_series(1, pg_catalog.jsonb_array_length(p_matches)) AS g(place)
    LEFT JOIN (
      SELECT m.match, pg_catalog.count(*) AS members,
             pg_catalog.sum(m.amount) FILTER (WHERE m.side = 0) AS bank,
             pg_catalog.sum(m.amount) FILTER (WHERE m.side = 1) AS books
        FROM pg_catalog.jsonb_to_recordset(v_members)
          AS m(match INTEGER, side INTEGER, amount BIGINT)
       GROUP BY m.match
    ) AS s ON s.match = g.place
   WHERE s.members IS NULL OR COALESCE(s.bank, 0) <> COALESCE(s.books, 0)
   ORDER BY g.place
   LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', 'match_unequal',
      'match', v_unequal.place, 'off', v_unequal.off);
  END IF;

  DELETE FROM private.bank_reconciliation_members AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.reconciliation_id = v_work.id
     AND m.group_id = ANY (p_undo);

  INSERT INTO private.bank_reconciliation_members (
    tenant_id, reconciliation_id, group_id, place, observation_id, entry_id, ordinal, open_item_id
  )
  SELECT v_ctx.tenant_id, v_work.id, g.group_id,
         pg_catalog.row_number() OVER (PARTITION BY m.match ORDER BY m.side, m.place),
         m.observation_id, m.entry_id, m.ordinal, m.open_item_id
    FROM pg_catalog.jsonb_to_recordset(v_members)
      AS m(match INTEGER, side INTEGER, place INTEGER, observation_id UUID, entry_id UUID,
           ordinal INTEGER, open_item_id UUID)
    JOIN (
      SELECT n.match, pg_catalog.gen_random_uuid() AS group_id
        FROM pg_catalog.generate_series(1, pg_catalog.jsonb_array_length(p_matches)) AS n(match)
      OFFSET 0
    ) AS g ON g.match = m.match;

  UPDATE private.bank_reconciliations AS r
     SET revision = r.revision + 1, changed_at = pg_catalog.clock_timestamp(),
         changed_by = v_ctx.actor_id, changed_by_assignment_id = v_ctx.assignment_id,
         command_id = p_command_id, request_sha256 = v_sha256
   WHERE r.tenant_id = v_ctx.tenant_id AND r.id = v_work.id;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'bank_reconciliation_matched', 'bank_reconciliation',
    v_work.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_scope.legal_entity_id,
      'matches_made', pg_catalog.jsonb_array_length(p_matches),
      'matches_undone', pg_catalog.cardinality(p_undo),
      'revision', v_work.revision + 1,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id, 'reconciliation_id', v_work.id,
    'revision', v_work.revision + 1);
END;
$$;

CREATE FUNCTION tenant_guard.settle_bank_reconciliation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_action TEXT,
  p_reason TEXT,
  p_expected_revision BIGINT,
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
  v_event private.bank_reconciliation_events;
  v_reason TEXT;
  v_starts_on DATE;
  v_closed DATE;
  v_problem TEXT;
  v_refusals JSONB;
  v_content TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_reconciliation_id IS NULL
     OR (p_expected_revision >= 1) IS NOT TRUE
     OR (p_action IN ('finish', 'reopen')) IS NOT TRUE THEN
    RAISE EXCEPTION 'bank_reconciliation_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_ctx.tenant_id::TEXT, 2896)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_bank_evidence:' || v_ctx.tenant_id::TEXT, 0)
  );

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
     FOR UPDATE OF r;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT v.* INTO v_event
    FROM private.bank_reconciliation_events AS v
   WHERE v.tenant_id = v_ctx.tenant_id AND v.command_id = p_command_id;

  IF FOUND THEN
    IF (v_event.reconciliation_id, v_event.recorded_by, v_event.revision, v_event.outcome,
        v_event.reason)
       IS DISTINCT FROM
       (v_work.id, v_ctx.actor_id, p_expected_revision + 1,
        CASE p_action WHEN 'finish' THEN 'finished' ELSE 'reopened' END, v_reason) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_scope.legal_entity_id, 'reconciliation_id', v_work.id,
      'revision', v_event.revision);
  ELSIF v_work.revision <> p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT s.starts_on INTO v_starts_on
    FROM private.bank_reconciliation_start(v_ctx.tenant_id, v_work.id) AS s;

  IF p_action = 'finish' THEN
    IF v_work.state <> 'working' THEN
      v_problem := 'is_finished';
    ELSE
      v_content := private.bank_reconciliation_content(v_ctx.tenant_id, v_work.id);
      v_refusals := v_content::JSONB -> 'refusals';
      v_problem := v_refusals ->> 0;
    END IF;
  ELSE
    SELECT pg_catalog.max(p.period_start) INTO v_closed
      FROM private.native_periods(
        v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation, v_scope.today) AS p
     WHERE p.state = 'hard_closed'
       AND p.period_end >= v_starts_on
       AND p.period_start <= v_work.end_date;

    v_problem := CASE
      WHEN v_work.state <> 'finished' THEN 'is_not_finished'
      WHEN EXISTS (
        SELECT 1 FROM private.bank_reconciliations AS r
         WHERE r.tenant_id = v_ctx.tenant_id
           AND r.bank_account_id = v_work.bank_account_id
           AND r.number > v_work.number
           AND r.state = 'finished') THEN 'later_is_finished'
      WHEN v_closed IS NOT NULL THEN 'period_hard_closed'
    END;
  END IF;

  v_problem := COALESCE(v_problem, CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', v_problem, 'refusals', v_refusals,
      'period_start', CASE WHEN v_problem = 'period_hard_closed' THEN v_closed END));
  END IF;

  UPDATE private.bank_reconciliations AS r
     SET state = CASE p_action WHEN 'finish' THEN 'finished' ELSE 'working' END,
         revision = r.revision + 1, changed_at = pg_catalog.clock_timestamp(),
         changed_by = v_ctx.actor_id, changed_by_assignment_id = v_ctx.assignment_id,
         command_id = p_command_id
   WHERE r.tenant_id = v_ctx.tenant_id AND r.id = v_work.id
  RETURNING * INTO v_work;

  INSERT INTO private.bank_reconciliation_events (
    tenant_id, reconciliation_id, sequence, outcome, revision, reason, content, content_sha256,
    recorded_at, recorded_by, recorded_by_assignment_id, command_id
  )
  SELECT v_ctx.tenant_id, v_work.id, 1 + COALESCE(pg_catalog.max(v.sequence), 0),
         CASE p_action WHEN 'finish' THEN 'finished' ELSE 'reopened' END, v_work.revision,
         v_reason, v_content,
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex'),
         v_work.changed_at, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    FROM private.bank_reconciliation_events AS v
   WHERE v.tenant_id = v_ctx.tenant_id AND v.reconciliation_id = v_work.id
  RETURNING * INTO v_event;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE p_action WHEN 'finish' THEN 'bank_reconciliation_finished'
      ELSE 'bank_reconciliation_reopened' END,
    'bank_reconciliation', v_work.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_scope.legal_entity_id,
      'bank_account_id', v_work.bank_account_id,
      'ledger_account_id', v_work.account_id,
      'starts_on', v_starts_on,
      'end_date', v_work.end_date,
      'closing_balance', v_work.closing_balance,
      'reason', v_reason,
      'sequence', v_event.sequence,
      'content_sha256', v_event.content_sha256,
      'revision', v_work.revision,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_scope.legal_entity_id, 'reconciliation_id', v_work.id,
    'revision', v_work.revision);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_bank_reconciliations(
  UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_bank_reconciliations(
  UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.read_bank_reconciliation(
  UUID, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_bank_reconciliation(
  UUID, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.read_bank_reconciliation_list(
  UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_bank_reconciliation_list(
  UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.read_finished_bank_reconciliation(
  UUID, UUID, UUID, INTEGER, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_finished_bank_reconciliation(
  UUID, UUID, UUID, INTEGER, INTEGER, INTEGER
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.link_bank_ledger(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.link_bank_ledger(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.save_bank_reconciliation(
  UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_bank_reconciliation(
  UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.change_bank_matches(
  UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_bank_matches(
  UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.settle_bank_reconciliation(
  UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.settle_bank_reconciliation(
  UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_bank_reconciliations(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_bank_reconciliations(
    p_tenant_id,
    p_legal_entity_id
  );
$$;

ALTER FUNCTION public.read_bank_reconciliations(
  UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_bank_reconciliations(
  UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_bank_reconciliations(
  UUID, UUID
) TO authenticated;

COMMENT ON FUNCTION public.read_bank_reconciliations(
  UUID, UUID
) IS
  'The bank accounts of a Legal Entity, the account of the books each belongs to and their reconciliations (AL-3702).';

CREATE FUNCTION public.read_bank_reconciliation(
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
  SELECT tenant_guard.read_bank_reconciliation(
    p_tenant_id,
    p_legal_entity_id,
    p_reconciliation_id
  );
$$;

ALTER FUNCTION public.read_bank_reconciliation(
  UUID, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_bank_reconciliation(
  UUID, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_bank_reconciliation(
  UUID, UUID, UUID
) TO authenticated;

COMMENT ON FUNCTION public.read_bank_reconciliation(
  UUID, UUID, UUID
) IS
  'One reconciliation: its statement, both sums, the shares of the Funds, what is proposed, and what changed in the bank evidence (AL-3702).';

CREATE FUNCTION public.read_bank_reconciliation_list(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_list TEXT,
  p_only_open BOOLEAN,
  p_amount BIGINT,
  p_from DATE,
  p_to DATE,
  p_offset INTEGER,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_bank_reconciliation_list(
    p_tenant_id,
    p_legal_entity_id,
    p_reconciliation_id,
    p_list,
    p_only_open,
    p_amount,
    p_from,
    p_to,
    p_offset,
    p_limit
  );
$$;

ALTER FUNCTION public.read_bank_reconciliation_list(
  UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_bank_reconciliation_list(
  UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_bank_reconciliation_list(
  UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) TO authenticated;

COMMENT ON FUNCTION public.read_bank_reconciliation_list(
  UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
) IS
  'A page of the bank rows, the lines of the books or the matches of a reconciliation (AL-3702).';

CREATE FUNCTION public.read_finished_bank_reconciliation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_sequence INTEGER,
  p_offset INTEGER,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_finished_bank_reconciliation(
    p_tenant_id,
    p_legal_entity_id,
    p_reconciliation_id,
    p_sequence,
    p_offset,
    p_limit
  );
$$;

ALTER FUNCTION public.read_finished_bank_reconciliation(
  UUID, UUID, UUID, INTEGER, INTEGER, INTEGER
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_finished_bank_reconciliation(
  UUID, UUID, UUID, INTEGER, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_finished_bank_reconciliation(
  UUID, UUID, UUID, INTEGER, INTEGER, INTEGER
) TO authenticated;

COMMENT ON FUNCTION public.read_finished_bank_reconciliation(
  UUID, UUID, UUID, INTEGER, INTEGER, INTEGER
) IS
  'What a reconciliation held when it was finished, also after it was reopened (AL-3702).';

CREATE FUNCTION public.link_bank_ledger(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_chart_entry_id UUID,
  p_reason TEXT,
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.link_bank_ledger(
    p_tenant_id,
    p_legal_entity_id,
    p_bank_account_id,
    p_chart_entry_id,
    p_reason,
    p_expected_revision,
    p_command_id,
    p_correlation_id
  );
$$;

ALTER FUNCTION public.link_bank_ledger(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.link_bank_ledger(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.link_bank_ledger(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID
) TO authenticated;

COMMENT ON FUNCTION public.link_bank_ledger(
  UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID
) IS
  'Says which account of the books a bank account belongs to, while no reconciliation of it is finished (AL-3702).';

CREATE FUNCTION public.save_bank_reconciliation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_bank_account_id UUID,
  p_reconciliation_id UUID,
  p_statement JSONB,
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_bank_reconciliation(
    p_tenant_id,
    p_legal_entity_id,
    p_bank_account_id,
    p_reconciliation_id,
    p_statement,
    p_expected_revision,
    p_command_id,
    p_correlation_id
  );
$$;

ALTER FUNCTION public.save_bank_reconciliation(
  UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_bank_reconciliation(
  UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_bank_reconciliation(
  UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID
) TO authenticated;

COMMENT ON FUNCTION public.save_bank_reconciliation(
  UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID
) IS
  'Begins a reconciliation, or changes the statement of an unfinished one (AL-3702).';

CREATE FUNCTION public.change_bank_matches(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_matches JSONB,
  p_undo UUID[],
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.change_bank_matches(
    p_tenant_id,
    p_legal_entity_id,
    p_reconciliation_id,
    p_matches,
    p_undo,
    p_expected_revision,
    p_command_id,
    p_correlation_id
  );
$$;

ALTER FUNCTION public.change_bank_matches(
  UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.change_bank_matches(
  UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_bank_matches(
  UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID
) TO authenticated;

COMMENT ON FUNCTION public.change_bank_matches(
  UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID
) IS
  'Makes matches whose two sides are equal to the cent, and takes matches apart (AL-3702).';

CREATE FUNCTION public.settle_bank_reconciliation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reconciliation_id UUID,
  p_action TEXT,
  p_reason TEXT,
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.settle_bank_reconciliation(
    p_tenant_id,
    p_legal_entity_id,
    p_reconciliation_id,
    p_action,
    p_reason,
    p_expected_revision,
    p_command_id,
    p_correlation_id
  );
$$;

ALTER FUNCTION public.settle_bank_reconciliation(
  UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_bank_reconciliation(
  UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.settle_bank_reconciliation(
  UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID
) TO authenticated;

COMMENT ON FUNCTION public.settle_bank_reconciliation(
  UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID
) IS
  'Finishes a reconciliation whose two sums are 0.00 off, or reopens the last finished one with a reason (AL-3702).';

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
