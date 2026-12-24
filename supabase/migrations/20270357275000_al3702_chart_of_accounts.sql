-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- AL-3702 (native fund accounting, tasks 2.1 to 2.3): the chart of accounts, the
-- board designations and the policy choices of Native books.
--
-- 1. private.accounting_account_roles(): the closed list of account roles, in
--    this one place. A role carries its class, its normal side, the net-asset
--    classes a line on it may have, and its account in the starter chart. The
--    words are those of #1052 and #1053. A later slice that needs another role
--    adds it here and gives every started book its account in the same file.
-- 2. The chart an entity adapts is an answer of its preparation ("chart", beside
--    the other answers). So #3702's one digest covers it, the approver approves
--    exactly what was prepared, a changed chart is a new preparation, and there is
--    no second record. private.accounting_chart_problem(...) says what is wrong.
-- 3. private.accounting_accounts: the accounts of started books. Its key to
--    accounting_destinations needs an approved start, so an entity whose books
--    are elsewhere, or nowhere in Core, cannot have one. Approval writes them from
--    the approved content. Nobody deletes one. Its number and name may change at
--    any time; its role only while private.accounting_account_is_used(...) says no,
--    and its class follows from its role. A retired account stays retired.
--    At commit every role has a live account, and a role that is one control
--    account has exactly one. private.accounting_account_commands keeps every
--    applied request about an account, one appended row each. The same request
--    again answers with its first result, also after later changes; its id never
--    counts for another request.
-- 4. private.accounting_board_designations: what a board set aside inside net
--    assets without donor restrictions, one appended row per decision. It holds no
--    entry, Fund, income or release. An amount of zero ends it.
-- 5. private.accounting_native_policy_choices(): the choices of ADR-0246 for
--    Native books. They are asked in #1052's policy, under the key native_books of
--    its choices, and only of an entity that prepares or has Native books.
--    Without that key private.accounting_policy_content(...) gives the same bytes
--    as before, so every stored version and every policy for books outside Asym
--    keeps its digest. Core stores the amounts and judges nothing.
-- 6. private.native_books_waiting_for(...) also waits for that policy and for the
--    confirmation that every operation works in U.S. dollars.
-- 7. private.native_posting_admission(...): the one question a posting asks: may
--    this role be posted to now, on which account, and does it wait for a policy
--    choice. Nothing posts yet. Group 4 calls it.
--    It always waits until the policy says that every operation is in U.S.
--    dollars, also when an organization takes that answer back later.
-- 8. Three human commands with their public wrappers. read_accounting_chart needs
--    accounting.view. change_accounting_account and record_board_designation need
--    accounting.manage_setup. Neither is on the list of changes that need a fresh
--    proof or of acts that need two people. Each keeps its reason, and what was
--    there before and after, in audit_logs in the same transaction.
--
-- The funds a missionary has and the internal fund for covered fees are not listed.
-- Funds stay with Giving. read_accounting_chart reads their name, state and
-- restriction class where it shows them, and nothing here stores or locks one.
--
-- Locks. A command that changes the chart or a designation takes the locks of
-- #3702's books commands in their order: tenant row FOR SHARE, assignment FOR
-- SHARE, then accounting_books:<tenant>. Approval then takes the shared lock of
-- the approval policy and the shared lock accounting_policy:<tenant>.
-- native_posting_admission takes accounting_books:<tenant> and then
-- accounting_policy:<tenant>, both shared. A confirmation of the policy takes only
-- the second. Nothing in giving takes either. This file takes SHARE ROW EXCLUSIVE
-- on public.tenants and private.accounting_destinations while the empty tables
-- are created. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run
-- stops at its first statement, CREATE FUNCTION private.accounting_account_roles(),
-- with SQLSTATE 42723 (duplicate_function) and changes nothing. Whether the file
-- has committed:
-- SELECT to_regprocedure('private.accounting_account_roles()') IS NOT NULL;
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_account_roles()
RETURNS TABLE (
  place INTEGER,
  account_role TEXT,
  account_class TEXT,
  normal_side TEXT,
  donor_restrictions TEXT[],
  several BOOLEAN,
  starter_number TEXT,
  starter_name TEXT
)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT r.place, r.account_role, r.account_class, r.normal_side,
         CASE r.carries
           WHEN 'either' THEN ARRAY['with_donor_restrictions', 'without_donor_restrictions']
           WHEN 'with' THEN ARRAY['with_donor_restrictions']
           WHEN 'without' THEN ARRAY['without_donor_restrictions']
           ELSE ARRAY['not_applicable']
         END,
         r.several, r.starter_number, r.starter_name
    FROM (VALUES
      (1, 'bank', 'asset', 'debit', 'none', TRUE, '1000', 'Bank account'),
      (2, 'undeposited_funds', 'asset', 'debit', 'none', FALSE, '1050', 'Undeposited funds'),
      (3, 'processor_clearing', 'asset', 'debit', 'none', FALSE, '1100', 'Money at the payment processor'),
      (4, 'payout_in_transit', 'asset', 'debit', 'none', FALSE, '1110', 'Payouts on their way'),
      (5, 'processor_dispute_receivable', 'asset', 'debit', 'none', FALSE, '1120', 'Disputed gifts held by the processor'),
      (6, 'promise_receivable', 'asset', 'debit', 'none', FALSE, '1200', 'Promises to give'),
      (7, 'due_from_other_funds', 'asset', 'debit', 'none', FALSE, '1300', 'Due from other Funds'),
      (8, 'other_asset', 'asset', 'debit', 'none', TRUE, '1400', 'Other assets'),
      (9, 'property_and_equipment', 'asset', 'debit', 'none', TRUE, '1500', 'Property and equipment'),
      (10, 'accumulated_depreciation', 'asset', 'credit', 'none', FALSE, '1590', 'Accumulated depreciation'),
      (11, 'payable', 'liability', 'credit', 'none', FALSE, '2000', 'Accounts payable'),
      (12, 'accrued_expense', 'liability', 'credit', 'none', FALSE, '2100', 'Accrued expenses'),
      (13, 'organization_card', 'liability', 'credit', 'none', FALSE, '2200', 'Organization cards'),
      (14, 'conditional_gift_liability', 'liability', 'credit', 'none', FALSE, '2300', 'Gifts with a condition not yet met'),
      (15, 'agent_gift_liability', 'liability', 'credit', 'none', FALSE, '2400', 'Money held for others'),
      (16, 'due_to_other_funds', 'liability', 'credit', 'none', FALSE, '2500', 'Due to other Funds'),
      (17, 'other_liability', 'liability', 'credit', 'none', TRUE, '2600', 'Other liabilities'),
      (18, 'net_assets_without_donor_restrictions', 'net_assets', 'credit', 'without', FALSE, '3000', 'Net assets without donor restrictions'),
      (19, 'net_assets_with_donor_restrictions', 'net_assets', 'credit', 'with', FALSE, '3100', 'Net assets with donor restrictions'),
      (20, 'contribution_income', 'revenue', 'credit', 'either', FALSE, '4000', 'Contributions'),
      (21, 'refund', 'reduction_of_contributions', 'debit', 'either', FALSE, '4050', 'Refunds of contributions'),
      (22, 'dispute', 'reduction_of_contributions', 'debit', 'either', FALSE, '4060', 'Contributions lost to disputes'),
      (23, 'gift_in_kind_income', 'revenue', 'credit', 'either', FALSE, '4100', 'Gifts in kind'),
      (24, 'other_income', 'revenue', 'credit', 'either', TRUE, '4200', 'Other income'),
      (25, 'release_from_restriction', 'reclassification', 'credit', 'either', FALSE, '4900', 'Net assets released from restrictions'),
      (26, 'expense', 'expense', 'debit', 'without', TRUE, '5000', 'Expenses'),
      (27, 'processor_fee', 'expense', 'debit', 'without', FALSE, '6000', 'Payment processing fees'),
      (28, 'dispute_fee', 'expense', 'debit', 'without', FALSE, '6010', 'Dispute fees')
    ) AS r(place, account_role, account_class, normal_side, carries, several,
           starter_number, starter_name);
$$;

ALTER FUNCTION private.accounting_account_roles() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_account_roles()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_account_roles() TO tenant_guard;

COMMENT ON FUNCTION private.accounting_account_roles() IS
  'The closed list of account roles of Native books, and the starter chart. The normal side of release_from_restriction is that of net assets without donor restrictions; the other side is in net assets with donor restrictions (AL-3702).';

CREATE FUNCTION private.accounting_account_text_problem(p_number TEXT, p_name TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN (p_number ~ '^[0-9]([0-9.-]{0,18}[0-9])?$') IS NOT TRUE
             THEN 'account_number_invalid'
           WHEN (p_name ~ '[^[:space:]]'
                 AND p_name !~ '[[:cntrl:]]'
                 AND p_name = pg_catalog.btrim(p_name)
                 AND pg_catalog.char_length(p_name) <= 120) IS NOT TRUE
             THEN 'account_name_invalid'
         END;
$$;

ALTER FUNCTION private.accounting_account_text_problem(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_account_text_problem(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_account_text_problem(TEXT, TEXT) TO tenant_guard;

CREATE FUNCTION private.accounting_chart_problem(p_chart JSONB)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_problem TEXT;
BEGIN
  IF (pg_catalog.jsonb_typeof(p_chart) = 'array') IS NOT TRUE THEN
    RETURN 'chart_malformed';
  ELSIF pg_catalog.jsonb_array_length(p_chart) > 500 THEN
    RETURN 'chart_too_long';
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(p_chart) AS a(account)
     WHERE (CASE WHEN pg_catalog.jsonb_typeof(a.account) = 'object' THEN
              (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
                 FROM pg_catalog.jsonb_object_keys(a.account) AS k(name)
              ) = ARRAY['account_role', 'name', 'number']
              AND pg_catalog.jsonb_typeof(a.account -> 'name') = 'string'
              AND pg_catalog.jsonb_typeof(a.account -> 'number') = 'string'
              AND pg_catalog.jsonb_typeof(a.account -> 'account_role') = 'string'
              AND EXISTS (
                SELECT 1 FROM private.accounting_account_roles() AS r
                 WHERE r.account_role = a.account ->> 'account_role')
            END) IS NOT TRUE
  ) THEN
    RETURN 'chart_malformed';
  END IF;

  SELECT private.accounting_account_text_problem(a.account ->> 'number', a.account ->> 'name')
    INTO v_problem
    FROM pg_catalog.jsonb_array_elements(p_chart) WITH ORDINALITY AS a(account, place)
   WHERE private.accounting_account_text_problem(
           a.account ->> 'number', a.account ->> 'name') IS NOT NULL
   ORDER BY a.place
   LIMIT 1;

  IF v_problem IS NOT NULL THEN
    RETURN v_problem;
  ELSIF (SELECT pg_catalog.count(DISTINCT a.account ->> 'number')
           FROM pg_catalog.jsonb_array_elements(p_chart) AS a(account)
        ) <> pg_catalog.jsonb_array_length(p_chart) THEN
    RETURN 'account_number_taken';
  END IF;

  RETURN (
    SELECT CASE WHEN n.accounts = 0 THEN 'role_needs_account' ELSE 'role_has_account' END
      FROM (
        SELECT r.place, r.several, (
                 SELECT pg_catalog.count(*)
                   FROM pg_catalog.jsonb_array_elements(p_chart) AS a(account)
                  WHERE a.account ->> 'account_role' = r.account_role
               ) AS accounts
          FROM private.accounting_account_roles() AS r
      ) AS n
     WHERE n.accounts = 0 OR (n.accounts > 1 AND NOT n.several)
     ORDER BY n.accounts, n.place
     LIMIT 1
  );
END;
$$;

ALTER FUNCTION private.accounting_chart_problem(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_chart_problem(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_chart_problem(JSONB) TO tenant_guard;

CREATE FUNCTION private.accounting_account_is_used(p_tenant_id UUID, p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT FALSE;
$$;

ALTER FUNCTION private.accounting_account_is_used(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_account_is_used(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_account_is_used(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_account_is_used(UUID, UUID) IS
  'Whether anything was ever posted to an account. No, until Core has journal entries. The slice that adds them replaces this function (AL-3702).';

CREATE TABLE private.accounting_accounts (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  account_id UUID NOT NULL,
  account_role TEXT NOT NULL,
  number TEXT NOT NULL,
  name TEXT NOT NULL,
  revision BIGINT NOT NULL
    CONSTRAINT accounting_accounts_revision_check CHECK (revision >= 1),
  retired_at TIMESTAMPTZ,
  changed_at TIMESTAMPTZ NOT NULL,
  changed_by UUID NOT NULL,
  PRIMARY KEY (tenant_id, account_id),
  CONSTRAINT accounting_accounts_number_key
    UNIQUE (tenant_id, legal_entity_id, native_preparation, number),
  CONSTRAINT accounting_accounts_text_check
    CHECK (private.accounting_account_text_problem(number, name) IS NULL),
  CONSTRAINT accounting_accounts_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_accounts OWNER TO postgres;
ALTER TABLE private.accounting_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_accounts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_accounts TO tenant_guard;
GRANT UPDATE (account_role, number, name, revision, retired_at, changed_at, changed_by)
  ON TABLE private.accounting_accounts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_accounts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.guard_accounting_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_account_roles() AS r
     WHERE r.account_role = NEW.account_role
  ) THEN
    RAISE EXCEPTION 'accounting_accounts: no such account role'
      USING ERRCODE = '23514';
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.revision <> 1 OR NEW.retired_at IS NOT NULL THEN
      RAISE EXCEPTION 'accounting_accounts: an account starts live, at its first revision'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.tenant_id <> OLD.tenant_id
     OR NEW.legal_entity_id <> OLD.legal_entity_id
     OR NEW.native_preparation <> OLD.native_preparation
     OR NEW.account_id <> OLD.account_id
     OR NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'accounting_accounts: an account keeps its identity and counts its changes'
      USING ERRCODE = '23514';
  ELSIF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
    RAISE EXCEPTION 'accounting_accounts: a retired account stays retired'
      USING ERRCODE = '23514';
  ELSIF NEW.account_role <> OLD.account_role
     AND (OLD.retired_at IS NOT NULL
          OR private.accounting_account_is_used(OLD.tenant_id, OLD.account_id) IS NOT FALSE) THEN
    RAISE EXCEPTION 'accounting_accounts: the role of a used or retired account never changes'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.guard_accounting_account() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_accounting_account()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER accounting_accounts_guard
  BEFORE INSERT OR UPDATE ON private.accounting_accounts
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_accounting_account();
ALTER TABLE private.accounting_accounts ENABLE ALWAYS TRIGGER accounting_accounts_guard;

CREATE TRIGGER accounting_accounts_no_delete
  BEFORE DELETE ON private.accounting_accounts
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_accounts ENABLE ALWAYS TRIGGER accounting_accounts_no_delete;

CREATE TRIGGER accounting_accounts_no_truncate
  BEFORE TRUNCATE ON private.accounting_accounts
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_accounts ENABLE ALWAYS TRIGGER accounting_accounts_no_truncate;

CREATE FUNCTION private.check_accounting_chart()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM private.accounting_account_roles() AS r
      LEFT JOIN private.accounting_accounts AS a
        ON a.tenant_id = NEW.tenant_id
       AND a.legal_entity_id = NEW.legal_entity_id
       AND a.native_preparation = NEW.native_preparation
       AND a.account_role = r.account_role
       AND a.retired_at IS NULL
     GROUP BY r.account_role, r.several
    HAVING pg_catalog.count(a.account_id) = 0
        OR (pg_catalog.count(a.account_id) > 1 AND NOT r.several)
  ) THEN
    RAISE EXCEPTION 'accounting_accounts: every role needs its account'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.check_accounting_chart() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_accounting_chart()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER accounting_accounts_roles
  AFTER INSERT OR UPDATE OF account_role, retired_at ON private.accounting_accounts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION private.check_accounting_chart();
ALTER TABLE private.accounting_accounts ENABLE ALWAYS TRIGGER accounting_accounts_roles;

COMMENT ON TABLE private.accounting_accounts IS
  'The chart of accounts of a Legal Entity''s started Native books, found by role. What changed, who changed it and why is in audit_logs (AL-3702).';

CREATE TABLE private.accounting_account_commands (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  command_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  account_id UUID NOT NULL,
  action TEXT NOT NULL,
  expected_revision BIGINT NOT NULL,
  account_role TEXT,
  number TEXT,
  name TEXT,
  reason TEXT NOT NULL
    CONSTRAINT accounting_account_commands_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  revision BIGINT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL,
  applied_by UUID NOT NULL,
  PRIMARY KEY (tenant_id, command_id),
  CONSTRAINT accounting_account_commands_revision_key
    UNIQUE (tenant_id, account_id, revision),
  CONSTRAINT accounting_account_commands_revision_check
    CHECK (revision = expected_revision + 1),
  CONSTRAINT accounting_account_commands_action_check CHECK (
    CASE action
      WHEN 'add' THEN expected_revision = 0 AND account_id = command_id
        AND pg_catalog.num_nulls(account_role, number, name) = 0
      WHEN 'change' THEN expected_revision >= 1
        AND pg_catalog.num_nulls(account_role, number, name) = 0
      WHEN 'retire' THEN expected_revision >= 1
        AND pg_catalog.num_nonnulls(account_role, number, name) = 0
      ELSE FALSE
    END
  ),
  CONSTRAINT accounting_account_commands_account_fk
    FOREIGN KEY (tenant_id, account_id)
    REFERENCES private.accounting_accounts (tenant_id, account_id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_account_commands OWNER TO postgres;
ALTER TABLE private.accounting_account_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_account_commands FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_account_commands
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_account_commands TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_account_commands
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_account_commands_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_account_commands
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_account_commands
  ENABLE ALWAYS TRIGGER accounting_account_commands_no_mutate;

CREATE TRIGGER accounting_account_commands_no_truncate
  BEFORE TRUNCATE ON private.accounting_account_commands
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_account_commands
  ENABLE ALWAYS TRIGGER accounting_account_commands_no_truncate;

COMMENT ON TABLE private.accounting_account_commands IS
  'Every applied request to add, change or retire an account of Native books, one appended row each, so a command id counts once for good (AL-3702).';

CREATE TABLE private.accounting_board_designations (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  designation_id UUID NOT NULL,
  revision BIGINT NOT NULL
    CONSTRAINT accounting_board_designations_revision_check CHECK (revision >= 1),
  replaces_revision BIGINT,
  replaces_decided_on DATE,
  name TEXT NOT NULL
    CONSTRAINT accounting_board_designations_name_check CHECK (
      name ~ '[^[:space:]]' AND name !~ '[[:cntrl:]]' AND pg_catalog.char_length(name) <= 120
    ),
  amount_cents BIGINT NOT NULL
    CONSTRAINT accounting_board_designations_amount_check
      CHECK (amount_cents BETWEEN 0 AND 99999999999999),
  decided_by TEXT NOT NULL
    CONSTRAINT accounting_board_designations_decided_by_check CHECK (
      decided_by ~ '[^[:space:]]' AND decided_by !~ '[[:cntrl:]]'
      AND pg_catalog.char_length(decided_by) <= 200
    ),
  decided_on DATE NOT NULL
    CONSTRAINT accounting_board_designations_decided_on_check
      CHECK (decided_on BETWEEN DATE '1900-01-01' AND DATE '9999-12-31'),
  reason TEXT NOT NULL
    CONSTRAINT accounting_board_designations_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, designation_id, revision),
  CONSTRAINT accounting_board_designations_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_board_designations_line_key
    UNIQUE (tenant_id, legal_entity_id, native_preparation, designation_id, revision, decided_on),
  CONSTRAINT accounting_board_designations_line_check CHECK (
    CASE WHEN revision = 1
      THEN replaces_revision IS NULL AND replaces_decided_on IS NULL AND amount_cents > 0
      ELSE (replaces_revision = revision - 1 AND replaces_decided_on <= decided_on) IS TRUE
    END
  ),
  CONSTRAINT accounting_board_designations_line_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation, designation_id,
                 replaces_revision, replaces_decided_on)
    REFERENCES private.accounting_board_designations
      (tenant_id, legal_entity_id, native_preparation, designation_id,
       revision, decided_on) ON DELETE RESTRICT,
  CONSTRAINT accounting_board_designations_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_board_designations OWNER TO postgres;
ALTER TABLE private.accounting_board_designations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_board_designations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_board_designations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_board_designations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_board_designations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_board_designations_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_board_designations
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_board_designations
  ENABLE ALWAYS TRIGGER accounting_board_designations_no_mutate;

CREATE TRIGGER accounting_board_designations_no_truncate
  BEFORE TRUNCATE ON private.accounting_board_designations
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_board_designations
  ENABLE ALWAYS TRIGGER accounting_board_designations_no_truncate;

COMMENT ON TABLE private.accounting_board_designations IS
  'What a board set aside inside net assets without donor restrictions, one appended row per decision, with who decided and when. It is no income, release or entry. Zero ends it (AL-3702).';

CREATE FUNCTION private.accounting_designations_on(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_day DATE
)
RETURNS SETOF private.accounting_board_designations
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT l.*
    FROM (
      SELECT DISTINCT ON (d.designation_id) d.*
        FROM private.accounting_board_designations AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.legal_entity_id = p_legal_entity_id
         AND d.native_preparation = p_native_preparation
         AND d.decided_on <= p_day
       ORDER BY d.designation_id, d.revision DESC
    ) AS l
   WHERE l.amount_cents > 0;
$$;

ALTER FUNCTION private.accounting_designations_on(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_designations_on(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_designations_on(UUID, UUID, BIGINT, DATE)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_designations_on(UUID, UUID, BIGINT, DATE) IS
  'The board designations in force on a day, all inside net assets without donor restrictions. The test at close reads this (AL-3702).';

CREATE FUNCTION private.accounting_native_policy_choices()
RETURNS TABLE (
  place INTEGER,
  choice TEXT,
  answers TEXT[],
  takes TEXT,
  starting_answer TEXT
)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES
    (1, 'opening_restriction_evidence',
     ARRAY['donor_terms', 'accountant_schedule', 'not_decided'], NULL, 'not_decided'),
    (2, 'processor_fee_fund',
     ARRAY['fund_of_the_gift', 'general_fund', 'not_decided'], NULL, 'not_decided'),
    (3, 'shared_cash',
     ARRAY['by_fund_balance', 'not_decided'], NULL, 'by_fund_balance'),
    (4, 'loans_between_funds',
     ARRAY['each_authorized', 'none_allowed', 'not_decided'], NULL, 'each_authorized'),
    (5, 'donor_preference',
     ARRAY['accepted_terms_decide', 'not_decided'], NULL, 'accepted_terms_decide'),
    (6, 'earlier_expense',
     ARRAY['can_release', 'cannot_release', 'not_decided'], NULL, 'not_decided'),
    (7, 'gifts_held_as_agent',
     ARRAY['accepted_terms_decide', 'finance_decides_each', 'not_decided'], NULL, 'not_decided'),
    (8, 'support_deficits_and_refunds',
     ARRAY['general_fund_bears', 'finance_decides_each', 'not_decided'], NULL, 'not_decided'),
    (9, 'promise_discount_rate',
     ARRAY['not_decided'], 'rate', 'not_decided'),
    (10, 'wire_fee',
     ARRAY['bank_expense', 'part_of_the_grant', 'not_decided'], NULL, 'not_decided'),
    (11, 'partial_return',
     ARRAY['reduces_the_grant', 'finance_decides_each', 'not_decided'], NULL, 'not_decided'),
    (12, 'control_over_foreign_grants',
     ARRAY['approved_before_sending', 'not_decided'], NULL, 'not_decided'),
    (13, 'operations_in_usd',
     ARRAY['confirmed', 'not_decided'], NULL, 'not_decided'),
    (14, 'field_and_partner_advances',
     ARRAY['asset_until_reported', 'not_decided'], NULL, 'not_decided'),
    (15, 'foreign_items',
     ARRAY['held_until_known_in_usd', 'not_decided'], NULL, 'held_until_known_in_usd'),
    (16, 'foreign_activity_location',
     ARRAY['where_the_work_was_done', 'where_the_money_was_sent', 'not_decided'],
     NULL, 'not_decided'),
    (17, 'cash_definition',
     ARRAY['accepted', 'not_accepted', 'not_decided'], NULL, 'accepted'),
    (18, 'liquidity_order',
     ARRAY['nearness_to_cash', 'current_and_noncurrent', 'not_decided'], NULL, 'not_decided'),
    (19, 'part_year_statements',
     ARRAY['issued_for_the_part_year', 'not_issued', 'not_decided'], NULL, 'not_decided'),
    (20, 'year_end_exception',
     ARRAY['none'], 'amount', 'none'),
    (21, 'uncorrected_differences_referral',
     ARRAY['not_decided'], 'amount', 'not_decided');
$$;

ALTER FUNCTION private.accounting_native_policy_choices() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_native_policy_choices()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_native_policy_choices() TO tenant_guard;

COMMENT ON FUNCTION private.accounting_native_policy_choices() IS
  'What an organization settles in its accounting policy for Native books (ADR-0246). An amount is whole cents and a rate is hundredths of a percent a year, both as numbers. What is not_decided holds only the postings and statements that need it (AL-3702).';

CREATE FUNCTION private.accounting_native_choices_problem(p_choices JSONB)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN 'choices_malformed'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
       WHERE NOT EXISTS (
         SELECT 1 FROM private.accounting_native_policy_choices() AS k
          WHERE k.choice = given.choice)
    ) THEN 'choice_unknown'
    WHEN EXISTS (
      SELECT 1 FROM private.accounting_native_policy_choices() AS k
       WHERE NOT pg_catalog.jsonb_exists(p_choices, k.choice)
    ) THEN 'choice_missing'
    WHEN EXISTS (
      SELECT 1 FROM private.accounting_native_policy_choices() AS k
       WHERE (CASE pg_catalog.jsonb_typeof(p_choices -> k.choice)
                WHEN 'string' THEN p_choices ->> k.choice = ANY (k.answers)
                WHEN 'number' THEN CASE k.takes
                  WHEN 'amount' THEN p_choices ->> k.choice ~ '^(0|[1-9][0-9]{0,13})$'
                  WHEN 'rate' THEN p_choices ->> k.choice ~ '^(0|[1-9][0-9]{0,3})$'
                END
              END) IS NOT TRUE
    ) THEN 'choice_answer_unknown'
  END;
$$;

ALTER FUNCTION private.accounting_native_choices_problem(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_native_choices_problem(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_native_choices_problem(JSONB) TO tenant_guard;

CREATE FUNCTION private.native_policy_asked(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT b.state = 'native' OR EXISTS (
           SELECT 1 FROM private.accounting_native_preparations AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.legal_entity_id = p_legal_entity_id
              AND NOT EXISTS (
                SELECT 1 FROM private.accounting_native_decisions AS d
                 WHERE d.tenant_id = p.tenant_id
                   AND d.legal_entity_id = p.legal_entity_id
                   AND d.preparation = p.preparation)
         )
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;
$$;

ALTER FUNCTION private.native_policy_asked(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_policy_asked(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_policy_asked(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.native_policy_undecided(p_content JSONB)
RETURNS TEXT[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT k.choice
      FROM private.accounting_native_policy_choices() AS k
     WHERE COALESCE(p_content #>> ARRAY['choices', 'native_books', k.choice], 'not_decided')
           = 'not_decided'
     ORDER BY k.place
  );
$$;

ALTER FUNCTION private.native_policy_undecided(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_policy_undecided(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_policy_undecided(JSONB) TO tenant_guard;

CREATE FUNCTION private.native_policy_problem(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_choices JSONB
)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN q.asked AND NOT q.given THEN 'choice_missing'
           WHEN q.given AND NOT q.asked THEN 'native_choices_not_asked'
         END
    FROM (SELECT private.native_policy_asked(p_tenant_id, p_legal_entity_id) AS asked,
                 pg_catalog.jsonb_exists(p_choices, 'native_books') AS given) AS q;
$$;

ALTER FUNCTION private.native_policy_problem(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_policy_problem(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_policy_problem(UUID, UUID, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_books_opening(
  p_legal_entity_id UUID,
  p_answers JSONB,
  OUT content TEXT,
  OUT opening_date DATE,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_month INTEGER;
BEGIN
  IF (pg_catalog.jsonb_typeof(p_answers) = 'object') IS NOT TRUE
     OR (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
           FROM pg_catalog.jsonb_object_keys(p_answers) AS k(name)
        ) IS DISTINCT FROM ARRAY[
          'basis', 'chart', 'currency', 'field_offices', 'fiscal_year_first_month',
          'foreign_items', 'opening_date', 'outside_books'
        ]
     OR (p_answers -> 'outside_books' IN ('"none"', '"exist"')
         AND p_answers -> 'basis' IN ('"accrual"', '"other"')
         AND p_answers -> 'currency' IN ('"usd"', '"other"')
         AND p_answers -> 'foreign_items' IN ('"none"', '"exist"')
         AND p_answers -> 'field_offices' IN ('"none"', '"all_usd"', '"not_confirmed"')
         AND p_answers ->> 'fiscal_year_first_month' ~ '^([1-9]|1[0-2])$'
         AND pg_catalog.jsonb_typeof(p_answers -> 'fiscal_year_first_month') = 'number'
         AND pg_catalog.jsonb_typeof(p_answers -> 'opening_date') = 'string'
         AND p_answers ->> 'opening_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND pg_catalog.pg_input_is_valid(p_answers ->> 'opening_date', 'date')) IS NOT TRUE
  THEN
    problem := 'answers_malformed';
    RETURN;
  END IF;

  problem := CASE
    WHEN p_answers ->> 'outside_books' = 'exist' THEN 'existing_books'
    WHEN p_answers ->> 'basis' = 'other' THEN 'basis_not_accrual'
    WHEN p_answers ->> 'currency' = 'other' THEN 'currency_not_usd'
    WHEN p_answers ->> 'foreign_items' = 'exist' THEN 'foreign_items'
    WHEN p_answers ->> 'field_offices' = 'not_confirmed' THEN 'field_office_not_confirmed'
  END;

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  problem := private.accounting_chart_problem(p_answers -> 'chart');

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  v_month := (p_answers ->> 'fiscal_year_first_month')::INTEGER;
  opening_date := (p_answers ->> 'opening_date')::DATE;

  IF EXTRACT(DAY FROM opening_date) <> 1 OR EXTRACT(MONTH FROM opening_date) <> v_month THEN
    problem := 'opening_date_not_fiscal_year_start';
    RETURN;
  END IF;

  content := pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'legal_entity_id', p_legal_entity_id,
    'path', 'from_nothing',
    'opening', 'zero',
    'answers', p_answers,
    'earlier_activity', pg_catalog.jsonb_build_object(
      'gifts', 'none', 'deposits', 'none', 'field_accounts', 'none',
      'releases', 'none', 'books', 'none'
    ),
    'limits', pg_catalog.jsonb_build_array(
      'no_move_from_native_books_yet', 'no_year_close_with_offline_gifts_yet'
    ),
    'attestation', private.native_books_attestation(),
    'acceptance', 'I have the authority to approve this for our organization. I confirm that '
      'the statement above is true, and I approve that these books open at zero on that date.'
  )::TEXT;
END;
$$;

ALTER FUNCTION private.native_books_opening(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_opening(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_opening(UUID, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_books_waiting_for(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_approver UUID
)
RETURNS TEXT[]
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.array_remove(ARRAY[
           private.native_books_refusal(p_tenant_id, p_legal_entity_id),
           CASE WHEN p.content IS DISTINCT FROM (
             SELECT o.content
               FROM private.native_books_opening(
                 p_legal_entity_id, p.content::JSONB -> 'answers') AS o
           ) THEN 'preparation_out_of_date' END,
           CASE WHEN p.opening_date > (
             SELECT (pg_catalog.clock_timestamp()
                     AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
               FROM public.legal_entities AS le
              WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
           ) THEN 'opening_date_not_reached' END,
           CASE WHEN p.attested_by = p_approver AND EXISTS (
             SELECT 1 FROM public.contribution_approval_policies AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.ownership_mode = 'separation_of_duties'
           ) THEN 'second_person_needed' END,
           (SELECT CASE
                     WHEN pg_catalog.jsonb_exists(
                       v.content::JSONB -> 'choices', 'native_books') IS NOT TRUE
                       THEN 'policy_not_confirmed'
                     WHEN (v.content::JSONB #>> '{choices,native_books,operations_in_usd}'
                           = 'confirmed') IS NOT TRUE
                       THEN 'policy_usd_not_confirmed'
                   END
              FROM (SELECT 1) AS asked
              LEFT JOIN private.accounting_policy_in_force(
                p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE),
           CASE WHEN private.native_books_can_start(p_tenant_id, p_legal_entity_id) IS NOT TRUE
             THEN 'books_not_usable_yet' END
         ], NULL)
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_preparation;
$$;

ALTER FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_policy_content(
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  OUT content TEXT,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_contract INTEGER;
  v_refund_role TEXT;
  v_dispute_role TEXT;
BEGIN
  SELECT c.contract_version
    INTO v_contract
    FROM private.accounting_source_contracts() AS c
   WHERE c.source_family = p_source_family;

  IF NOT FOUND THEN
    problem := 'source_family_unknown';
    RETURN;
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
  ) THEN
    problem := 'source_family_not_covered';
    RETURN;
  ELSIF p_contract_version IS DISTINCT FROM v_contract THEN
    problem := 'contract_unsupported';
    RETURN;
  ELSIF (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN
    problem := 'choices_malformed';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
     WHERE given.choice <> 'native_books' AND NOT EXISTS (
       SELECT 1 FROM private.accounting_policy_choices() AS k
        WHERE k.source_family = p_source_family AND k.choice = given.choice
     )
  ) THEN
    problem := 'choice_unknown';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND NOT pg_catalog.jsonb_exists(p_choices, k.choice)
  ) THEN
    problem := 'choice_missing';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND (pg_catalog.jsonb_typeof(p_choices -> k.choice) = 'string'
            AND (p_choices ->> k.choice) = ANY (k.answers)) IS NOT TRUE
  ) THEN
    problem := 'choice_answer_unknown';
    RETURN;
  END IF;

  IF pg_catalog.jsonb_exists(p_choices, 'native_books') THEN
    problem := private.accounting_native_choices_problem(p_choices -> 'native_books');

    IF problem IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;

  v_refund_role := CASE p_choices ->> 'refunds'
    WHEN 'separate_reduction_line' THEN 'refund' ELSE 'contribution_income' END;
  v_dispute_role := CASE p_choices ->> 'lost_disputes'
    WHEN 'separate_reduction_line' THEN 'dispute' ELSE 'contribution_income' END;

  content := pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'source_family', p_source_family,
    'contract_version', v_contract,
    'choices', p_choices,
    'account_roles', pg_catalog.jsonb_build_object(
      'processor_clearing', 'asset',
      'contribution_income', 'revenue',
      'refund', 'reduction_of_contributions',
      'dispute', 'reduction_of_contributions'
    ),
    'events', pg_catalog.jsonb_build_object(
      'gift_posted', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'contribution_income'
      ),
      'refund', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_refund_role,
        'credit', 'processor_clearing'
      ),
      'refund_returned', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'refund'
      ),
      'dispute_lost', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_dispute_role,
        'credit', 'not_covered_yet'
      ),
      'dispute_won_after_loss', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'dispute_lost'
      )
    ),
    'fee_cover', 'contribution_income_on_its_own_line',
    'reductions', pg_catalog.jsonb_build_object(
      'order', pg_catalog.jsonb_build_array('liability', 'revenue', 'promise_receivable'),
      'covered', pg_catalog.jsonb_build_array('revenue')
    ),
    'currency', 'legal_entity_currency_only',
    'kept_apart', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array('contribution', 'exchange'),
      pg_catalog.jsonb_build_array('conditional', 'unconditional'),
      pg_catalog.jsonb_build_array('donor_restriction', 'internal_designation'),
      pg_catalog.jsonb_build_array('natural_expense', 'functional_expense')
    ),
    'donor_restriction_comes_from', 'terms_the_donor_accepted',
    'gift_with_undecided_terms', 'waits',
    'excluded', pg_catalog.jsonb_build_array('gift_recorded_outside_asym'),
    'not_covered_yet', pg_catalog.jsonb_build_array(
      'open_dispute', 'gift_correction', 'gift_void', 'gift_write_off',
      'conditional_gift', 'gift_held_as_agent', 'gift_toward_missionary',
      'gift_in_kind', 'gift_outside_online_processor', 'gift_in_other_currency',
      'gift_dated_before_the_books', 'gift_dated_in_a_closed_period',
      'exchange_payment', 'processor_fee', 'dispute_fee', 'payout'
    ),
    'acceptance', CASE WHEN pg_catalog.jsonb_exists(p_choices, 'native_books')
      THEN 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts and for our books in Asym. '
        'Asym applies the rules and does not certify them.'
      ELSE 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts. Asym applies the rules and does not certify them.'
      END
  )::TEXT;
END;
$$;

ALTER FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB) TO tenant_guard;

CREATE FUNCTION private.native_posting_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_account_role TEXT,
  p_account_id UUID,
  p_settles BOOLEAN,
  p_choices TEXT[],
  OUT status TEXT,
  OUT account_id UUID,
  OUT policy_version BIGINT,
  OUT content_sha256 TEXT,
  OUT waits_for TEXT[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_books RECORD;
  v_policy RECORD;
  v_account private.accounting_accounts;
  v_several BOOLEAN;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT r.several INTO v_several
    FROM private.accounting_account_roles() AS r
   WHERE r.account_role = p_account_role;

  IF NOT FOUND OR p_settles IS NULL OR p_choices IS NULL OR EXISTS (
    SELECT 1 FROM pg_catalog.unnest(p_choices) AS asked(choice)
     WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_native_policy_choices() AS k
        WHERE k.choice = asked.choice)
  ) THEN
    RAISE EXCEPTION 'native_posting_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_books
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id);

  IF v_books.state <> 'native' THEN
    status := 'books_not_native';
    RETURN;
  END IF;

  SELECT * INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', (
        SELECT c.contract_version FROM private.accounting_source_contracts() AS c
         WHERE c.source_family = 'posted_contributions'
      ), 'gift_posted');

  IF v_policy.status <> 'confirmed' THEN
    status := 'policy_not_confirmed';
    RETURN;
  END IF;

  waits_for := ARRAY(
    SELECT u.choice
      FROM pg_catalog.unnest(private.native_policy_undecided(v_policy.content)) AS u(choice)
     WHERE u.choice = 'operations_in_usd' OR u.choice = ANY (p_choices)
  );

  IF pg_catalog.cardinality(waits_for) > 0 THEN
    status := 'policy_choice_not_decided';
    RETURN;
  ELSIF p_account_id IS NULL AND v_several THEN
    status := 'account_needed';
    RETURN;
  END IF;

  SELECT a.* INTO v_account
    FROM private.accounting_accounts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.legal_entity_id = p_legal_entity_id
     AND a.native_preparation = v_books.native_preparation
     AND a.account_role = p_account_role
     AND (a.account_id = p_account_id OR (p_account_id IS NULL AND a.retired_at IS NULL));

  IF NOT FOUND THEN
    status := 'account_unknown';
  ELSIF v_account.retired_at IS NOT NULL AND NOT p_settles THEN
    status := 'account_retired';
  ELSE
    status := 'admitted';
    account_id := v_account.account_id;
    policy_version := v_policy.policy_version;
    content_sha256 := v_policy.content_sha256;
  END IF;
END;
$$;

ALTER FUNCTION private.native_posting_admission(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT[])
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_posting_admission(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_posting_admission(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT[])
  TO tenant_guard;

COMMENT ON FUNCTION private.native_posting_admission(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT[]) IS
  'What every posting to Native books asks first: the account of a role, and whether the posting waits for a policy choice. p_settles says that the line settles what is already on the account, which a retired account still takes. Held until the transaction ends, so no change of the chart, books or policy overtakes the posting (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.approve_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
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
  v_open private.accounting_native_preparations;
  v_decision private.accounting_native_decisions;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_preparation IS NULL
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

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

  SELECT * INTO v_decision
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_decision.decided_by = v_ctx.actor_id
        AND v_decision.legal_entity_id = v_entity
        AND v_decision.preparation = p_preparation
        AND v_decision.outcome = 'approved'
        AND v_decision.reason = v_reason
        AND v_decision.content_sha256 = p_content_sha256
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_decision.preparation
    );
  END IF;

  SELECT * INTO v_open
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_native_decisions AS d
        WHERE d.tenant_id = p.tenant_id
          AND d.legal_entity_id = p.legal_entity_id
          AND d.preparation = p.preparation
     );

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF v_open.content_sha256 <> p_content_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_ctx.tenant_id::TEXT, 2896)
  );

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
  );

  v_problem := (private.native_books_waiting_for(
    v_ctx.tenant_id, v_entity, p_preparation, v_ctx.actor_id))[1];

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
    tenant_id, legal_entity_id, preparation, outcome, content_sha256, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_preparation, 'approved', v_open.content_sha256, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO private.accounting_destinations (
    tenant_id, legal_entity_id, sequence, kind, effective_from,
    native_preparation, native_outcome
  )
  VALUES (
    v_ctx.tenant_id, v_entity, 1, 'core_ledger', v_now, p_preparation, 'approved'
  );

  INSERT INTO private.accounting_accounts (
    tenant_id, legal_entity_id, native_preparation, account_id, account_role,
    number, name, revision, changed_at, changed_by
  )
  SELECT v_ctx.tenant_id, v_entity, p_preparation, pg_catalog.gen_random_uuid(),
         c.account ->> 'account_role', c.account ->> 'number', c.account ->> 'name',
         1, v_now, v_ctx.actor_id
    FROM pg_catalog.jsonb_array_elements(v_open.content::JSONB #> '{answers,chart}') AS c(account);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_approved', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_preparation,
      'content_sha256', v_open.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_preparation
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_policy(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB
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
  v_policy private.accounting_policy_versions;
  v_choices JSONB;
  v_content TEXT;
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

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, p_source_family);

  v_choices := COALESCE(
    p_choices,
    (SELECT pg_catalog.jsonb_object_agg(
              k.choice,
              CASE WHEN v_policy.content::JSONB #>> ARRAY['choices', k.choice] = ANY (k.answers)
                THEN v_policy.content::JSONB #>> ARRAY['choices', k.choice]
                ELSE k.starting_answer
              END)
       FROM private.accounting_policy_choices() AS k
      WHERE k.source_family = p_source_family)
    || CASE WHEN private.native_policy_asked(v_ctx.tenant_id, v_entity) THEN
         pg_catalog.jsonb_build_object('native_books', (
           SELECT pg_catalog.jsonb_object_agg(
                    k.choice,
                    COALESCE(
                      v_policy.content::JSONB #> ARRAY['choices', 'native_books', k.choice],
                      pg_catalog.to_jsonb(k.starting_answer)))
             FROM private.accounting_native_policy_choices() AS k))
         ELSE '{}'::JSONB END,
    '{}'::JSONB
  );

  SELECT c.content, c.problem
    INTO v_content, v_problem
    FROM private.accounting_policy_content(p_source_family, p_contract_version, v_choices) AS c;
  v_problem := COALESCE(
    v_problem, private.native_policy_problem(v_ctx.tenant_id, v_entity, v_choices));

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'version', COALESCE(v_policy.version, 0),
    'proposed', pg_catalog.jsonb_build_object(
      'content', v_content::JSONB,
      'content_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex')
    ),
    'versions', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'version', v.version,
                 'content', v.content::JSONB,
                 'content_sha256', v.content_sha256,
                 'reason', v.reason,
                 'effective_from', v.effective_from,
                 'confirmed_at', v.confirmed_at,
                 'confirmed_by_name', NULLIF(
                   private.profile_display_name(v.confirmed_by), v.confirmed_by::TEXT)
               ) ORDER BY v.version DESC
             ), '[]'::JSONB)
        FROM private.accounting_policy_versions AS v
       WHERE v.tenant_id = v_ctx.tenant_id
         AND v.legal_entity_id = v_entity
         AND v.source_family = p_source_family
         AND v.version <= COALESCE(v_policy.version, 0)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_policy(UUID, UUID, TEXT, INTEGER, JSONB)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_accounting_policy(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  p_expected_version BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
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
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_entity UUID;
  v_problem TEXT;
  v_policy private.accounting_policy_versions;
  v_version BIGINT;
  v_content TEXT;
  v_digest TEXT;
  v_reason TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.confirm_policy');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_version IS NULL
     OR p_expected_version < 0
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_policy_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;
  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('accounting.confirm_policy' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
  );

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

  SELECT * INTO v_policy
    FROM private.accounting_policy_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.command_id = p_command_id;

  IF FOUND THEN
    IF (v_policy.confirmed_by = v_ctx.actor_id
        AND v_policy.legal_entity_id = v_entity
        AND v_policy.source_family = p_source_family
        AND v_policy.contract_version = p_contract_version
        AND v_policy.content::JSONB -> 'choices' = p_choices
        AND v_policy.content_sha256 = p_content_sha256
        AND v_policy.replaces_version = p_expected_version
        AND v_policy.reason IS NOT DISTINCT FROM v_reason
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'version', v_policy.version,
      'content_sha256', v_policy.content_sha256,
      'effective_from', v_policy.effective_from
    );
  END IF;

  SELECT c.content, c.problem
    INTO v_content, v_problem
    FROM private.accounting_policy_content(p_source_family, p_contract_version, p_choices) AS c;
  v_problem := COALESCE(
    v_problem, private.native_policy_problem(v_ctx.tenant_id, v_entity, p_choices));

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex');

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, p_source_family);
  v_version := COALESCE(v_policy.version, 0);

  IF p_expected_version <> v_version OR p_content_sha256 <> v_digest THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'version', v_version);
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_version > 0 AND v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF v_version = 0 AND v_reason IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_not_expected');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_policy.effective_from + INTERVAL '1 microsecond'
  );

  INSERT INTO private.accounting_policy_versions (
    tenant_id, legal_entity_id, source_family, version, replaces_version,
    contract_version, rules_version, content, content_sha256, reason,
    effective_from, confirmed_at, confirmed_by, confirmed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_source_family, v_version + 1, v_version,
    p_contract_version, (v_content::JSONB ->> 'rules_version')::INTEGER, v_content, v_digest,
    v_reason, v_now, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'accounting_policy_confirmed',
    'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'source_family', p_source_family,
      'version', v_version + 1,
      'content_sha256', v_digest,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'version', v_version + 1,
    'content_sha256', v_digest,
    'effective_from', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_policy(
  UUID, UUID, TEXT, INTEGER, JSONB, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID
) TO authenticated;

CREATE FUNCTION tenant_guard.read_accounting_chart(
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
                   OR private.accounting_account_is_used(a.tenant_id, a.account_id)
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

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_chart(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_chart(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.change_accounting_account(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_action TEXT,
  p_chart_entry_id UUID,
  p_expected_revision BIGINT,
  p_chart_role TEXT,
  p_number TEXT,
  p_name TEXT,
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
  v_name TEXT;
  v_books RECORD;
  v_command private.accounting_account_commands;
  v_before private.accounting_accounts;
  v_after private.accounting_accounts;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (CASE p_action
           WHEN 'add' THEN p_chart_entry_id IS NULL AND p_expected_revision = 0
             AND pg_catalog.num_nulls(p_chart_role, p_number, p_name) = 0
           WHEN 'change' THEN p_chart_entry_id IS NOT NULL AND p_expected_revision >= 1
             AND pg_catalog.num_nulls(p_chart_role, p_number, p_name) = 0
           WHEN 'retire' THEN p_chart_entry_id IS NOT NULL AND p_expected_revision >= 1
             AND pg_catalog.num_nonnulls(p_chart_role, p_number, p_name) = 0
         END) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_account_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;
  v_name := pg_catalog.btrim(p_name);

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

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

  SELECT * INTO v_command
    FROM private.accounting_account_commands AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.command_id = p_command_id;

  IF FOUND THEN
    IF (v_command.applied_by = v_ctx.actor_id
        AND v_command.legal_entity_id = v_entity
        AND v_command.action = p_action
        AND v_command.account_id = COALESCE(p_chart_entry_id, p_command_id)
        AND v_command.expected_revision = p_expected_revision
        AND v_command.account_role IS NOT DISTINCT FROM p_chart_role
        AND v_command.number IS NOT DISTINCT FROM p_number
        AND v_command.name IS NOT DISTINCT FROM v_name
        AND v_command.reason = v_reason) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'account_id', v_command.account_id,
      'revision', v_command.revision
    );
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  END IF;

  -- An account that is added gets the id of its command, so the id of an account
  -- that is already there cannot name a new command.
  IF EXISTS (
    SELECT 1 FROM private.accounting_accounts AS a
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.account_id = p_command_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
  END IF;

  SELECT * INTO v_before
    FROM private.accounting_accounts AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.legal_entity_id = v_entity
     AND a.native_preparation = v_books.native_preparation
     AND a.account_id = COALESCE(p_chart_entry_id, p_command_id);

  IF COALESCE(v_before.revision, 0) <> p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  IF p_action = 'retire' THEN
    v_problem := CASE
      WHEN v_before.retired_at IS NOT NULL THEN 'account_retired'
      WHEN NOT EXISTS (
        SELECT 1 FROM private.accounting_accounts AS o
         WHERE o.tenant_id = v_before.tenant_id
           AND o.legal_entity_id = v_before.legal_entity_id
           AND o.native_preparation = v_before.native_preparation
           AND o.account_role = v_before.account_role
           AND o.account_id <> v_before.account_id
           AND o.retired_at IS NULL
      ) THEN 'role_needs_account'
    END;
  ELSE
    v_problem := CASE
      WHEN NOT EXISTS (
        SELECT 1 FROM private.accounting_account_roles() AS r
         WHERE r.account_role = p_chart_role
      ) THEN 'role_unknown'
      WHEN private.accounting_account_text_problem(p_number, v_name) IS NOT NULL
        THEN private.accounting_account_text_problem(p_number, v_name)
      WHEN EXISTS (
        SELECT 1 FROM private.accounting_accounts AS o
         WHERE o.tenant_id = v_ctx.tenant_id
           AND o.legal_entity_id = v_entity
           AND o.native_preparation = v_books.native_preparation
           AND o.number = p_number
           AND o.account_id IS DISTINCT FROM v_before.account_id
      ) THEN 'account_number_taken'
      WHEN p_chart_role = v_before.account_role THEN
        CASE WHEN p_number = v_before.number AND v_name = v_before.name
          THEN 'nothing_changed' END
      WHEN v_before.account_id IS NOT NULL AND (
        v_before.retired_at IS NOT NULL
        OR private.accounting_account_is_used(v_ctx.tenant_id, v_before.account_id)
      ) THEN 'role_is_fixed'
      WHEN EXISTS (
        SELECT 1 FROM private.accounting_account_roles() AS r
         WHERE r.account_role = p_chart_role AND NOT r.several
      ) THEN 'role_has_account'
      WHEN v_before.account_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM private.accounting_accounts AS o
         WHERE o.tenant_id = v_before.tenant_id
           AND o.legal_entity_id = v_before.legal_entity_id
           AND o.native_preparation = v_before.native_preparation
           AND o.account_role = v_before.account_role
           AND o.account_id <> v_before.account_id
           AND o.retired_at IS NULL
      ) THEN 'role_needs_account'
    END;
  END IF;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF p_action = 'add' THEN
    INSERT INTO private.accounting_accounts (
      tenant_id, legal_entity_id, native_preparation, account_id, account_role,
      number, name, revision, changed_at, changed_by
    )
    VALUES (
      v_ctx.tenant_id, v_entity, v_books.native_preparation, p_command_id, p_chart_role,
      p_number, v_name, 1, v_now, v_ctx.actor_id
    )
    RETURNING * INTO v_after;
  ELSE
    UPDATE private.accounting_accounts AS a
       SET account_role = COALESCE(p_chart_role, a.account_role),
           number = COALESCE(p_number, a.number),
           name = COALESCE(v_name, a.name),
           retired_at = CASE WHEN p_action = 'retire' THEN v_now ELSE a.retired_at END,
           revision = a.revision + 1,
           changed_at = v_now,
           changed_by = v_ctx.actor_id
     WHERE a.tenant_id = v_ctx.tenant_id
       AND a.account_id = p_chart_entry_id
    RETURNING * INTO v_after;
  END IF;

  INSERT INTO private.accounting_account_commands (
    tenant_id, command_id, legal_entity_id, account_id, action, expected_revision,
    account_role, number, name, reason, revision, applied_at, applied_by
  )
  VALUES (
    v_ctx.tenant_id, p_command_id, v_entity, v_after.account_id, p_action, p_expected_revision,
    p_chart_role, p_number, v_name, v_reason, v_after.revision, v_now, v_ctx.actor_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE p_action
      WHEN 'add' THEN 'accounting_account_added'
      WHEN 'change' THEN 'accounting_account_changed'
      ELSE 'accounting_account_retired'
    END,
    'accounting_account', v_after.account_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_entity,
      'before', CASE WHEN p_action <> 'add' THEN pg_catalog.jsonb_build_object(
        'account_role', v_before.account_role, 'number', v_before.number, 'name', v_before.name,
        'revision', v_before.revision, 'retired', v_before.retired_at IS NOT NULL) END,
      'after', pg_catalog.jsonb_build_object(
        'account_role', v_after.account_role, 'number', v_after.number, 'name', v_after.name,
        'revision', v_after.revision, 'retired', v_after.retired_at IS NOT NULL),
      'reason', v_reason,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'account_id', v_after.account_id,
    'revision', v_after.revision
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.change_accounting_account(UUID, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_accounting_account(UUID, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.record_board_designation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_designation_id UUID,
  p_expected_revision BIGINT,
  p_name TEXT,
  p_amount_cents BIGINT,
  p_decided_by TEXT,
  p_decided_on DATE,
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
  v_name TEXT;
  v_decided_by TEXT;
  v_books RECORD;
  v_before private.accounting_board_designations;
  v_after private.accounting_board_designations;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (CASE WHEN p_designation_id IS NULL THEN p_expected_revision = 0
              ELSE p_expected_revision >= 1 END) IS NOT TRUE THEN
    RAISE EXCEPTION 'board_designation_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;
  v_name := pg_catalog.btrim(p_name);
  v_decided_by := pg_catalog.btrim(p_decided_by);

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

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

  SELECT * INTO v_after
    FROM private.accounting_board_designations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_after.recorded_by = v_ctx.actor_id
        AND v_after.legal_entity_id = v_entity
        AND v_after.designation_id = COALESCE(p_designation_id, p_command_id)
        AND v_after.revision = p_expected_revision + 1
        AND v_after.name = v_name
        AND v_after.amount_cents = p_amount_cents
        AND v_after.decided_by = v_decided_by
        AND v_after.decided_on = p_decided_on
        AND v_after.reason = v_reason) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'designation_id', v_after.designation_id,
      'revision', v_after.revision
    );
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  END IF;

  SELECT * INTO v_before
    FROM private.accounting_board_designations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.native_preparation = v_books.native_preparation
     AND d.designation_id = COALESCE(p_designation_id, p_command_id)
   ORDER BY d.revision DESC
   LIMIT 1;

  IF COALESCE(v_before.revision, 0) <> p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := CASE
    WHEN v_before.amount_cents = 0 THEN 'designation_ended'
    WHEN (v_name ~ '[^[:space:]]' AND v_name !~ '[[:cntrl:]]'
          AND pg_catalog.char_length(v_name) <= 120) IS NOT TRUE THEN 'designation_name_invalid'
    WHEN (p_amount_cents BETWEEN
            CASE WHEN p_expected_revision = 0 THEN 1 ELSE 0 END AND 99999999999999
         ) IS NOT TRUE THEN 'designation_amount_invalid'
    WHEN (v_decided_by ~ '[^[:space:]]' AND v_decided_by !~ '[[:cntrl:]]'
          AND pg_catalog.char_length(v_decided_by) <= 200) IS NOT TRUE THEN 'decided_by_invalid'
    WHEN (p_decided_on BETWEEN DATE '1900-01-01' AND DATE '9999-12-31') IS NOT TRUE
      THEN 'decided_on_invalid'
    WHEN p_decided_on > (
      SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ) THEN 'decided_on_in_the_future'
    WHEN p_decided_on < v_before.decided_on THEN 'decided_on_before_the_last'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN v_name = v_before.name AND p_amount_cents = v_before.amount_cents
         AND v_decided_by = v_before.decided_by AND p_decided_on = v_before.decided_on
      THEN 'nothing_changed'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  INSERT INTO private.accounting_board_designations (
    tenant_id, legal_entity_id, native_preparation, designation_id, revision,
    replaces_revision, replaces_decided_on, name, amount_cents, decided_by, decided_on,
    reason, recorded_at, recorded_by, recorded_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation,
    COALESCE(p_designation_id, p_command_id), p_expected_revision + 1,
    v_before.revision, v_before.decided_on, v_name, p_amount_cents, v_decided_by, p_decided_on,
    v_reason, pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  RETURNING * INTO v_after;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'board_designation_recorded',
    'board_designation', v_after.designation_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_entity,
      'before', CASE WHEN v_before.revision IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'name', v_before.name, 'amount_cents', v_before.amount_cents,
        'decided_by', v_before.decided_by, 'decided_on', v_before.decided_on,
        'revision', v_before.revision) END,
      'after', pg_catalog.jsonb_build_object(
        'name', v_after.name, 'amount_cents', v_after.amount_cents,
        'decided_by', v_after.decided_by, 'decided_on', v_after.decided_on,
        'revision', v_after.revision),
      'reason', v_reason,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'designation_id', v_after.designation_id,
    'revision', v_after.revision
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_board_designation(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, TEXT, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_board_designation(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, TEXT, DATE, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_chart(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_chart(
    p_tenant_id, p_legal_entity_id
  );
$$;

ALTER FUNCTION public.read_accounting_chart(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_chart(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_chart(UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.change_accounting_account(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_action TEXT,
  p_chart_entry_id UUID,
  p_expected_revision BIGINT,
  p_chart_role TEXT,
  p_number TEXT,
  p_name TEXT,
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
  SELECT tenant_guard.change_accounting_account(
    p_tenant_id, p_legal_entity_id, p_action, p_chart_entry_id, p_expected_revision, p_chart_role, p_number, p_name, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.change_accounting_account(UUID, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.change_accounting_account(UUID, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_accounting_account(UUID, UUID, TEXT, UUID, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.record_board_designation(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_designation_id UUID,
  p_expected_revision BIGINT,
  p_name TEXT,
  p_amount_cents BIGINT,
  p_decided_by TEXT,
  p_decided_on DATE,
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
  SELECT tenant_guard.record_board_designation(
    p_tenant_id, p_legal_entity_id, p_designation_id, p_expected_revision, p_name, p_amount_cents, p_decided_by, p_decided_on, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.record_board_designation(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, TEXT, DATE, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_board_designation(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, TEXT, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_board_designation(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, TEXT, DATE, TEXT, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
