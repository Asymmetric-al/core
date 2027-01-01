-- AL-1212 and AL-1214 (Phase 21, P21-79 and P21-81; D15, ADR-0104): what the
-- organization owes for an approved expense is handed over once for a payment
-- outside Asym, and what finance records about payments covers it once. Asym
-- calls no provider and moves no money. What is owed is the obligation of
-- AL-1192 (private.reimbursement_obligations); nothing here adds a second one.
--
-- 1. private.reimbursement_packages and private.reimbursement_package_items: a
--    fixed list of whole amounts owed, of one legal entity and one currency. Its
--    text and the SHA-256 of that text never change, and the same amounts give
--    the same package. Preparing, reading and downloading it change nothing else,
--    so an amount may be in several packages until one of them is handed over.
--    From then on read_reimbursement_packages lists none of the others and
--    answers stale for them, so that no file asks for the same amount again. The
--    package that was handed over can still be read and downloaded. Until then
--    read_reimbursements says of each amount in which of them it is, prepared when
--    and by whom, so that nobody hands over a second file.
-- 2. private.reimbursement_execution_claims and
--    private.reimbursement_handoff_coverage: the one release of a package, with
--    what the person says about the handoff, and which package handed each amount
--    over. The key on the amount makes a second handoff impossible. The only lane
--    is outside_asym. AL-1213's connected lanes are not here.
-- 3. private.external_payment_occurrences and
--    private.reimbursement_payment_coverage: a payment to one person, money of it
--    that came back, or the correction of a record made by mistake, each a new
--    signed row that names what it covers of each amount. A check at the end of
--    the statement holds the rule: what is covered is what was paid and not
--    returned, up to the amount owed; the rest is overpaid. So a second payment
--    is never a second reimbursement, and when one of two payments comes back
--    nothing is wrongly owed again. Every row says recorded_by_finance: a person
--    said so, and nothing stronger proves it.
--    No row in any of the six is ever changed or removed.
-- 4. private.reimbursement_standing(tenant): where each amount owed stands, computed from
--    these facts. private.expense_decision(tenant, claim, version), replaced:
--    read_own_expenses and read_submitted_expenses now show it too.
-- 5. expenses.reimburse, a capability of its own, for finance staff:
--    authz.assignment_capabilities(uuid) is replaced by its own text plus one
--    line. Reading, preparing, handing over and recording need it. Who may
--    approve an expense does not get it from that.
--    tenant_guard.record_export_audit(...) is replaced the same way, so that every
--    download of a package leaves an audit row. A download hands nothing over.
-- 6. Five tenant_guard commands with public wrappers. read_reimbursements and
--    read_reimbursement_packages write nothing. prepare_reimbursement_package,
--    release_reimbursement_package and record_reimbursement_payment write once
--    for each command. Nobody hands over or records a payment of their own
--    expense. A second payment is refused (already_recorded for the same
--    reference, recorded_for_another when that record leaves out an amount sent
--    now, more_than_owed otherwise) unless the person names exactly what was paid
--    beyond the amount owed, and too_large when one record or one amount can't
--    hold it. read_reimbursements(..., p_with_amount_id) gives the
--    other amounts that one payment with this one can have covered: at most 99,
--    because one record names at most 100. A return is refused the same way when the
--    same payment has a return with that reference which nobody corrected. The
--    day of a handoff or a payment is a day of our era, not ahead, and not before
--    the first of its expenses was paid by the person: the rows can't be changed,
--    so a mistyped year is refused before it is stored.
--
-- Not here: the effect of an approved expense on the support balance (#1198), any
-- entry in the books (the Accounting-Ready Expense Handoff owns that), provider
-- lanes (#1213), a replacement handoff after a returned payment. No row of
-- private.field_account_* or private.accounting_* is written, so a payment can't
-- lower a support balance.
--
-- The program still can't be turned on in production
-- (private.expense_program_can_start): an approved expense does not lower the
-- support balance yet.
--
-- Locks, in this order: the tenant and the caller's membership, then
-- reimbursements:<tenant>:<legal entity>, which every command that writes takes.
-- private.check_reimbursement_payment() takes the same key first, so that rows
-- written around the commands also wait for each other and then see each other.
-- The new key and index on private.reimbursement_obligations are built while it
-- holds one row for each approved expense of organizations that try the program.
-- The foreign keys take SHARE ROW EXCLUSIVE on it and on public.tenants while the
-- empty tables are created. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- Recovery. A second run stops at the first ALTER TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.external_payment_occurrences') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1212-claim-payment.md.
-- Down: rollback_20270357366854_al1212_claim_payment.sql, which refuses while a
-- package exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.reimbursement_obligations
  ADD CONSTRAINT reimbursement_obligations_scope_key UNIQUE (tenant_id, legal_entity_id, id, currency);
CREATE INDEX reimbursement_obligations_newest_idx
  ON private.reimbursement_obligations (tenant_id, recorded_at DESC, id DESC);

CREATE TABLE private.reimbursement_packages (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  number BIGINT NOT NULL
    CONSTRAINT reimbursement_packages_number_check CHECK (number > 0),
  currency TEXT NOT NULL,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT reimbursement_packages_content_sha256_check
    CHECK (content_sha256 = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex')),
  CONSTRAINT reimbursement_packages_content_key UNIQUE (tenant_id, content_sha256),
  CONSTRAINT reimbursement_packages_number_key UNIQUE (tenant_id, legal_entity_id, number),
  CONSTRAINT reimbursement_packages_scope_key UNIQUE (tenant_id, legal_entity_id, id, currency),
  CONSTRAINT reimbursement_packages_command_key UNIQUE (tenant_id, command_id)
);

ALTER TABLE private.reimbursement_packages OWNER TO postgres;
ALTER TABLE private.reimbursement_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reimbursement_packages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.reimbursement_packages
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.reimbursement_packages TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.reimbursement_packages
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER reimbursement_packages_no_mutate
  BEFORE UPDATE OR DELETE ON private.reimbursement_packages
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER reimbursement_packages_no_truncate
  BEFORE TRUNCATE ON private.reimbursement_packages
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reimbursement_packages
  ENABLE ALWAYS TRIGGER reimbursement_packages_no_mutate,
  ENABLE ALWAYS TRIGGER reimbursement_packages_no_truncate;

COMMENT ON TABLE private.reimbursement_packages IS
  'A fixed list of amounts owed that somebody prepared for a payment outside Asym. The same amounts give the same package. Preparing, reading and downloading it hands nothing over and pays nobody (AL-1212).';

CREATE TABLE private.reimbursement_package_items (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  package_id UUID NOT NULL,
  obligation_id UUID NOT NULL,
  currency TEXT NOT NULL,
  PRIMARY KEY (tenant_id, package_id, obligation_id),
  CONSTRAINT reimbursement_package_items_package_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, package_id, currency)
    REFERENCES private.reimbursement_packages (tenant_id, legal_entity_id, id, currency) ON DELETE RESTRICT,
  CONSTRAINT reimbursement_package_items_obligation_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, obligation_id, currency)
    REFERENCES private.reimbursement_obligations (tenant_id, legal_entity_id, id, currency) ON DELETE RESTRICT
);
CREATE INDEX reimbursement_package_items_obligation_idx
  ON private.reimbursement_package_items (tenant_id, obligation_id, package_id);

ALTER TABLE private.reimbursement_package_items OWNER TO postgres;
ALTER TABLE private.reimbursement_package_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reimbursement_package_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.reimbursement_package_items
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.reimbursement_package_items TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.reimbursement_package_items
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER reimbursement_package_items_no_mutate
  BEFORE UPDATE OR DELETE ON private.reimbursement_package_items
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER reimbursement_package_items_no_truncate
  BEFORE TRUNCATE ON private.reimbursement_package_items
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reimbursement_package_items
  ENABLE ALWAYS TRIGGER reimbursement_package_items_no_mutate,
  ENABLE ALWAYS TRIGGER reimbursement_package_items_no_truncate;

COMMENT ON TABLE private.reimbursement_package_items IS
  'Which whole amounts owed a package holds, all of one legal entity and one currency. An amount may be in several packages until one of them is handed over (AL-1212).';

CREATE FUNCTION private.reimbursement_package_content(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_currency TEXT,
  p_obligation_ids UUID[]
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.format(
           '{"schema_version":1,"legal_entity_id":"%s","currency":"%s","items":[%s]}',
           p_legal_entity_id, p_currency,
           pg_catalog.string_agg(
             pg_catalog.format('{"obligation_id":"%s","payee_id":"%s","amount_minor":%s}',
               o.id, c.claimant_party_id, o.amount_minor),
             ',' ORDER BY o.id))
    FROM private.reimbursement_obligations AS o
    JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = o.tenant_id
     AND s.id = o.approved_snapshot_id
    JOIN private.expense_claims AS c
      ON c.tenant_id = s.tenant_id
     AND c.id = s.claim_id
   WHERE o.tenant_id = p_tenant_id
     AND o.id = ANY (p_obligation_ids)
  HAVING pg_catalog.count(*) > 0;
$$;
ALTER FUNCTION private.reimbursement_package_content(UUID, UUID, TEXT, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.reimbursement_package_content(UUID, UUID, TEXT, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reimbursement_package_content(UUID, UUID, TEXT, UUID[]) TO tenant_guard;

COMMENT ON FUNCTION private.reimbursement_package_content(UUID, UUID, TEXT, UUID[]) IS
  'The exact text of a package: which amounts, to whom by ID, and how much. It holds no name and no purpose of an expense (AL-1212).';

CREATE FUNCTION private.check_reimbursement_package()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_package_id UUID;
BEGIN
  IF TG_TABLE_NAME = 'reimbursement_packages' THEN
    v_package_id := NEW.id;
  ELSE
    v_package_id := NEW.package_id;
  END IF;

  IF (
    SELECT p.content = private.reimbursement_package_content(
             p.tenant_id, p.legal_entity_id, p.currency,
             ARRAY(
               SELECT i.obligation_id
                 FROM private.reimbursement_package_items AS i
                WHERE i.tenant_id = p.tenant_id
                  AND i.package_id = p.id
             ))
      FROM private.reimbursement_packages AS p
     WHERE p.tenant_id = NEW.tenant_id
       AND p.id = v_package_id
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'reimbursement_package_does_not_match_its_items'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.check_reimbursement_package() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_reimbursement_package()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_reimbursement_package() IS
  'Refuses a package whose text is not that of its items, one without items, and an item added later (AL-1212).';

CREATE CONSTRAINT TRIGGER reimbursement_packages_match
  AFTER INSERT ON private.reimbursement_packages
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_reimbursement_package();
ALTER TABLE private.reimbursement_packages
  ENABLE ALWAYS TRIGGER reimbursement_packages_match;

CREATE CONSTRAINT TRIGGER reimbursement_package_items_match
  AFTER INSERT ON private.reimbursement_package_items
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_reimbursement_package();
ALTER TABLE private.reimbursement_package_items
  ENABLE ALWAYS TRIGGER reimbursement_package_items_match;

CREATE TABLE private.reimbursement_execution_claims (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  package_id UUID NOT NULL,
  currency TEXT NOT NULL,
  lane TEXT NOT NULL
    CONSTRAINT reimbursement_execution_claims_lane_check CHECK (lane = 'outside_asym'),
  handed_to TEXT NOT NULL
    CONSTRAINT reimbursement_execution_claims_handed_to_check
    CHECK (pg_catalog.char_length(handed_to) BETWEEN 1 AND 200 AND handed_to !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  method TEXT NOT NULL
    CONSTRAINT reimbursement_execution_claims_method_check
    CHECK (method IN ('sent_file', 'on_paper', 'entered_by_hand')),
  handed_on DATE NOT NULL
    CONSTRAINT reimbursement_execution_claims_handed_on_check
    CHECK (handed_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  reference TEXT
    CONSTRAINT reimbursement_execution_claims_reference_check
    CHECK (pg_catalog.char_length(reference) BETWEEN 1 AND 200 AND reference !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT reimbursement_execution_claims_package_key UNIQUE (tenant_id, package_id),
  CONSTRAINT reimbursement_execution_claims_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT reimbursement_execution_claims_package_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, package_id, currency)
    REFERENCES private.reimbursement_packages (tenant_id, legal_entity_id, id, currency) ON DELETE RESTRICT
);

ALTER TABLE private.reimbursement_execution_claims OWNER TO postgres;
ALTER TABLE private.reimbursement_execution_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reimbursement_execution_claims FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.reimbursement_execution_claims
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.reimbursement_execution_claims TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.reimbursement_execution_claims
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER reimbursement_execution_claims_no_mutate
  BEFORE UPDATE OR DELETE ON private.reimbursement_execution_claims
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER reimbursement_execution_claims_no_truncate
  BEFORE TRUNCATE ON private.reimbursement_execution_claims
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reimbursement_execution_claims
  ENABLE ALWAYS TRIGGER reimbursement_execution_claims_no_mutate,
  ENABLE ALWAYS TRIGGER reimbursement_execution_claims_no_truncate;

COMMENT ON TABLE private.reimbursement_execution_claims IS
  'The one release of a package, with what the person who did it says: to whom it went outside Asym, how, on which day and under which reference. It proves the handoff and no payment (AL-1212).';

CREATE TABLE private.reimbursement_handoff_coverage (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  obligation_id UUID NOT NULL,
  package_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, obligation_id),
  CONSTRAINT reimbursement_handoff_coverage_item_fk
    FOREIGN KEY (tenant_id, package_id, obligation_id)
    REFERENCES private.reimbursement_package_items (tenant_id, package_id, obligation_id) ON DELETE RESTRICT,
  CONSTRAINT reimbursement_handoff_coverage_claim_fk
    FOREIGN KEY (tenant_id, package_id)
    REFERENCES private.reimbursement_execution_claims (tenant_id, package_id) ON DELETE RESTRICT
);
CREATE INDEX reimbursement_handoff_coverage_package_idx
  ON private.reimbursement_handoff_coverage (tenant_id, package_id);

ALTER TABLE private.reimbursement_handoff_coverage OWNER TO postgres;
ALTER TABLE private.reimbursement_handoff_coverage ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reimbursement_handoff_coverage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.reimbursement_handoff_coverage
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.reimbursement_handoff_coverage TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.reimbursement_handoff_coverage
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER reimbursement_handoff_coverage_no_mutate
  BEFORE UPDATE OR DELETE ON private.reimbursement_handoff_coverage
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER reimbursement_handoff_coverage_no_truncate
  BEFORE TRUNCATE ON private.reimbursement_handoff_coverage
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reimbursement_handoff_coverage
  ENABLE ALWAYS TRIGGER reimbursement_handoff_coverage_no_mutate,
  ENABLE ALWAYS TRIGGER reimbursement_handoff_coverage_no_truncate;

COMMENT ON TABLE private.reimbursement_handoff_coverage IS
  'The one package that handed an amount owed over. One amount has one place where it is paid, so a second package can never hand it over again (AL-1212).';

CREATE FUNCTION private.check_reimbursement_handoff()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM private.reimbursement_package_items AS i
     WHERE i.tenant_id = NEW.tenant_id
       AND i.package_id = NEW.package_id
       AND NOT EXISTS (
         SELECT 1
           FROM private.reimbursement_handoff_coverage AS h
          WHERE h.tenant_id = i.tenant_id
            AND h.package_id = i.package_id
            AND h.obligation_id = i.obligation_id
       )
  ) THEN
    RAISE EXCEPTION 'reimbursement_handoff_is_not_the_whole_package'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.check_reimbursement_handoff() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_reimbursement_handoff()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_reimbursement_handoff() IS
  'Refuses a release that leaves an amount of its package behind (AL-1212).';

CREATE CONSTRAINT TRIGGER reimbursement_execution_claims_match
  AFTER INSERT ON private.reimbursement_execution_claims
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_reimbursement_handoff();
ALTER TABLE private.reimbursement_execution_claims
  ENABLE ALWAYS TRIGGER reimbursement_execution_claims_match;

CREATE TABLE private.external_payment_occurrences (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  kind TEXT NOT NULL,
  payment_id UUID NOT NULL,
  corrects_id UUID,
  currency TEXT NOT NULL,
  amount_minor BIGINT NOT NULL
    CONSTRAINT external_payment_occurrences_amount_minor_check
    CHECK (amount_minor BETWEEN -9007199254740991 AND 9007199254740991),
  happened_on DATE
    CONSTRAINT external_payment_occurrences_happened_on_check
    CHECK (happened_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  reference TEXT
    CONSTRAINT external_payment_occurrences_reference_check
    CHECK (pg_catalog.char_length(reference) BETWEEN 1 AND 200 AND reference !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  evidence TEXT NOT NULL
    CONSTRAINT external_payment_occurrences_evidence_check CHECK (evidence = 'recorded_by_finance'),
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT external_payment_occurrences_kind_check CHECK (
    CASE kind
      WHEN 'payment' THEN payment_id = id AND corrects_id IS NULL AND amount_minor > 0
      WHEN 'return' THEN payment_id <> id AND corrects_id IS NULL AND amount_minor < 0
      WHEN 'payment_correction' THEN COALESCE(corrects_id = payment_id, FALSE) AND payment_id <> id AND amount_minor < 0
      WHEN 'return_correction' THEN COALESCE(corrects_id NOT IN (payment_id, id), FALSE) AND payment_id <> id AND amount_minor > 0
      ELSE FALSE
    END
  ),
  CONSTRAINT external_payment_occurrences_says_when_and_which_check CHECK (
    pg_catalog.num_nonnulls(happened_on, reference) = CASE WHEN corrects_id IS NULL THEN 2 ELSE 0 END
  ),
  CONSTRAINT external_payment_occurrences_scope_key UNIQUE (tenant_id, legal_entity_id, id, currency),
  CONSTRAINT external_payment_occurrences_corrects_key UNIQUE (tenant_id, corrects_id),
  CONSTRAINT external_payment_occurrences_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT external_payment_occurrences_payment_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, payment_id, currency)
    REFERENCES private.external_payment_occurrences (tenant_id, legal_entity_id, id, currency) ON DELETE RESTRICT,
  CONSTRAINT external_payment_occurrences_corrects_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, corrects_id, currency)
    REFERENCES private.external_payment_occurrences (tenant_id, legal_entity_id, id, currency) ON DELETE RESTRICT
);
CREATE INDEX external_payment_occurrences_payment_idx
  ON private.external_payment_occurrences (tenant_id, payment_id);
CREATE INDEX external_payment_occurrences_reference_idx
  ON private.external_payment_occurrences (tenant_id, legal_entity_id, pg_catalog.lower(reference))
  WHERE kind = 'payment';

ALTER TABLE private.external_payment_occurrences OWNER TO postgres;
ALTER TABLE private.external_payment_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.external_payment_occurrences FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.external_payment_occurrences
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.external_payment_occurrences TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.external_payment_occurrences
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER external_payment_occurrences_no_mutate
  BEFORE UPDATE OR DELETE ON private.external_payment_occurrences
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER external_payment_occurrences_no_truncate
  BEFORE TRUNCATE ON private.external_payment_occurrences
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.external_payment_occurrences
  ENABLE ALWAYS TRIGGER external_payment_occurrences_no_mutate,
  ENABLE ALWAYS TRIGGER external_payment_occurrences_no_truncate;

COMMENT ON TABLE private.external_payment_occurrences IS
  'One payment that was made outside Asym to one person, money of it that came back, or the correction of a record made by mistake, as finance recorded it. Never derived from a handoff, an accounting entry or a bank statement. Asym moves no money (AL-1214).';

CREATE TABLE private.reimbursement_payment_coverage (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  occurrence_id UUID NOT NULL,
  obligation_id UUID NOT NULL,
  currency TEXT NOT NULL,
  covered_minor BIGINT NOT NULL,
  overpaid_minor BIGINT NOT NULL,
  PRIMARY KEY (tenant_id, occurrence_id, obligation_id),
  CONSTRAINT reimbursement_payment_coverage_one_direction_check CHECK (
    (covered_minor >= 0 AND overpaid_minor >= 0 AND covered_minor + overpaid_minor > 0)
    OR (covered_minor <= 0 AND overpaid_minor <= 0 AND covered_minor + overpaid_minor < 0)
  ),
  CONSTRAINT reimbursement_payment_coverage_occurrence_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, occurrence_id, currency)
    REFERENCES private.external_payment_occurrences (tenant_id, legal_entity_id, id, currency) ON DELETE RESTRICT,
  CONSTRAINT reimbursement_payment_coverage_obligation_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, obligation_id, currency)
    REFERENCES private.reimbursement_obligations (tenant_id, legal_entity_id, id, currency) ON DELETE RESTRICT,
  CONSTRAINT reimbursement_payment_coverage_handed_over_fk
    FOREIGN KEY (tenant_id, obligation_id)
    REFERENCES private.reimbursement_handoff_coverage (tenant_id, obligation_id) ON DELETE RESTRICT
);
CREATE INDEX reimbursement_payment_coverage_obligation_idx
  ON private.reimbursement_payment_coverage (tenant_id, obligation_id);

ALTER TABLE private.reimbursement_payment_coverage OWNER TO postgres;
ALTER TABLE private.reimbursement_payment_coverage ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.reimbursement_payment_coverage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.reimbursement_payment_coverage
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.reimbursement_payment_coverage TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.reimbursement_payment_coverage
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER reimbursement_payment_coverage_no_mutate
  BEFORE UPDATE OR DELETE ON private.reimbursement_payment_coverage
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER reimbursement_payment_coverage_no_truncate
  BEFORE TRUNCATE ON private.reimbursement_payment_coverage
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.reimbursement_payment_coverage
  ENABLE ALWAYS TRIGGER reimbursement_payment_coverage_no_mutate,
  ENABLE ALWAYS TRIGGER reimbursement_payment_coverage_no_truncate;

COMMENT ON TABLE private.reimbursement_payment_coverage IS
  'What one payment record means for one amount owed: how much of the amount it covers, and how much was paid beyond it. What came back has minus signs (AL-1214).';

CREATE FUNCTION private.check_reimbursement_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_record_id UUID;
  v_obligation_id UUID;
  v_record RECORD;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'reimbursements:' || NEW.tenant_id::TEXT || ':' || NEW.legal_entity_id::TEXT, 0)
  );

  IF TG_TABLE_NAME = 'external_payment_occurrences' THEN
    v_record_id := NEW.id;
  ELSE
    v_record_id := NEW.occurrence_id;
    v_obligation_id := NEW.obligation_id;
  END IF;

  SELECT e.kind, e.payment_id, e.corrects_id, e.amount_minor
    INTO STRICT v_record
    FROM private.external_payment_occurrences AS e
   WHERE e.tenant_id = NEW.tenant_id
     AND e.id = v_record_id;

  IF (
    SELECT pg_catalog.sum(l.covered_minor::NUMERIC + l.overpaid_minor) = v_record.amount_minor
           AND pg_catalog.count(DISTINCT c.claimant_party_id) = 1
      FROM private.reimbursement_payment_coverage AS l
      JOIN private.reimbursement_obligations AS o
        ON o.tenant_id = l.tenant_id
       AND o.id = l.obligation_id
      JOIN private.approved_expense_snapshots AS s
        ON s.tenant_id = o.tenant_id
       AND s.id = o.approved_snapshot_id
      JOIN private.expense_claims AS c
        ON c.tenant_id = s.tenant_id
       AND c.id = s.claim_id
     WHERE l.tenant_id = NEW.tenant_id
       AND l.occurrence_id = v_record_id
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'reimbursement_payment_does_not_match_its_amounts'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.reimbursement_payment_coverage AS l
      JOIN private.reimbursement_obligations AS o
        ON o.tenant_id = l.tenant_id
       AND o.id = l.obligation_id
     CROSS JOIN LATERAL (
       SELECT pg_catalog.sum(one.covered_minor::NUMERIC) AS covered,
              pg_catalog.sum(one.covered_minor::NUMERIC + one.overpaid_minor) AS paid,
              pg_catalog.sum(one.covered_minor::NUMERIC + one.overpaid_minor)
                FILTER (WHERE e.payment_id = v_record.payment_id) AS kept,
              pg_catalog.sum(one.covered_minor::NUMERIC + one.overpaid_minor)
                FILTER (WHERE e.id = v_record.payment_id) AS first_paid
         FROM private.reimbursement_payment_coverage AS one
         JOIN private.external_payment_occurrences AS e
           ON e.tenant_id = one.tenant_id
          AND e.id = one.occurrence_id
        WHERE one.tenant_id = l.tenant_id
          AND one.obligation_id = l.obligation_id
     ) AS total
     WHERE l.tenant_id = NEW.tenant_id
       AND l.occurrence_id = v_record_id
       AND (v_obligation_id IS NULL OR l.obligation_id = v_obligation_id)
       AND (total.paid BETWEEN 0 AND 9007199254740991
            AND total.covered = LEAST(total.paid, o.amount_minor)
            AND total.kept BETWEEN 0 AND total.first_paid) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'reimbursement_payment_covers_the_wrong_amount'
      USING ERRCODE = '23514';
  END IF;

  IF v_record.corrects_id IS NOT NULL AND (
    NOT EXISTS (
      SELECT 1
        FROM private.external_payment_occurrences AS wrong
       WHERE wrong.tenant_id = NEW.tenant_id
         AND wrong.id = v_record.corrects_id
         AND wrong.payment_id = v_record.payment_id
         AND wrong.kind || '_correction' = v_record.kind
    ) OR EXISTS (
      SELECT 1
        FROM private.reimbursement_payment_coverage AS l
       WHERE l.tenant_id = NEW.tenant_id
         AND l.occurrence_id IN (v_record_id, v_record.corrects_id)
       GROUP BY l.obligation_id
      HAVING pg_catalog.sum(l.covered_minor::NUMERIC + l.overpaid_minor) <> 0
    )
  ) THEN
    RAISE EXCEPTION 'reimbursement_correction_is_not_the_whole_record'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.check_reimbursement_payment() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_reimbursement_payment()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_reimbursement_payment() IS
  'Holds payment records to the amounts owed: a record is the sum of its amounts for one person; what is covered is what was paid and not returned, up to the amount owed; the rest is overpaid; no more comes back than was paid; a correction takes back a whole record. It takes the lock of the Legal Entity first, so two writers at once can not both cover the same amount (AL-1214).';

CREATE CONSTRAINT TRIGGER external_payment_occurrences_match
  AFTER INSERT ON private.external_payment_occurrences
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_reimbursement_payment();
ALTER TABLE private.external_payment_occurrences
  ENABLE ALWAYS TRIGGER external_payment_occurrences_match;

CREATE CONSTRAINT TRIGGER reimbursement_payment_coverage_match
  AFTER INSERT ON private.reimbursement_payment_coverage
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_reimbursement_payment();
ALTER TABLE private.reimbursement_payment_coverage
  ENABLE ALWAYS TRIGGER reimbursement_payment_coverage_match;

CREATE FUNCTION private.reimbursement_standing(p_tenant_id UUID)
RETURNS TABLE (
  tenant_id UUID,
  legal_entity_id UUID,
  obligation_id UUID,
  recorded_at TIMESTAMPTZ,
  claim_id UUID,
  version BIGINT,
  payee_id UUID,
  currency TEXT,
  owed_minor BIGINT,
  covered_minor BIGINT,
  overpaid_minor BIGINT,
  paid_on DATE,
  package_id UUID,
  stage TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT o.tenant_id, o.legal_entity_id, o.id AS obligation_id, o.recorded_at,
         s.claim_id, s.version, c.claimant_party_id AS payee_id,
         o.currency, o.amount_minor AS owed_minor,
         paid.covered_minor, paid.overpaid_minor, paid.paid_on, h.package_id,
         CASE
           WHEN paid.overpaid_minor > 0 THEN 'overpaid'
           WHEN paid.covered_minor = o.amount_minor THEN 'recorded'
           WHEN paid.came_back THEN 'returned'
           WHEN paid.covered_minor > 0 THEN 'partly_paid'
           WHEN h.package_id IS NOT NULL THEN 'waiting'
           ELSE 'ready'
         END AS stage
    FROM private.reimbursement_obligations AS o
    JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = o.tenant_id
     AND s.id = o.approved_snapshot_id
    JOIN private.expense_claims AS c
      ON c.tenant_id = s.tenant_id
     AND c.id = s.claim_id
    LEFT JOIN private.reimbursement_handoff_coverage AS h
      ON h.tenant_id = o.tenant_id
     AND h.obligation_id = o.id
   CROSS JOIN LATERAL (
     SELECT COALESCE(pg_catalog.sum(one.covered_minor), 0)::BIGINT AS covered_minor,
            COALESCE(pg_catalog.sum(one.overpaid_minor), 0)::BIGINT AS overpaid_minor,
            COALESCE(pg_catalog.bool_or(one.came_back), FALSE) AS came_back,
            pg_catalog.max(one.paid_on) FILTER (WHERE one.covered_minor + one.overpaid_minor > 0) AS paid_on
       FROM (
         SELECT pg_catalog.sum(l.covered_minor) AS covered_minor,
                pg_catalog.sum(l.overpaid_minor) AS overpaid_minor,
                pg_catalog.bool_or(
                  e.kind = 'return' AND NOT EXISTS (
                    SELECT 1
                      FROM private.external_payment_occurrences AS fix
                     WHERE fix.tenant_id = e.tenant_id
                       AND fix.corrects_id = e.id
                  )
                ) AS came_back,
                pg_catalog.max(e.happened_on) FILTER (WHERE e.kind = 'payment') AS paid_on
           FROM private.reimbursement_payment_coverage AS l
           JOIN private.external_payment_occurrences AS e
             ON e.tenant_id = l.tenant_id
            AND e.id = l.occurrence_id
          WHERE l.tenant_id = o.tenant_id
            AND l.obligation_id = o.id
          GROUP BY e.payment_id
       ) AS one
   ) AS paid
   WHERE o.tenant_id = p_tenant_id;
$$;
ALTER FUNCTION private.reimbursement_standing(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.reimbursement_standing(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reimbursement_standing(UUID) TO tenant_guard;

COMMENT ON FUNCTION private.reimbursement_standing(UUID) IS
  'Where each amount an organization owes stands: ready to hand over, waiting outside Asym, partly paid, returned, recorded as paid by finance, or overpaid. Returned means that money for the amount came back, nobody corrected that record, and the whole amount is not covered now; in which order finance recorded it does not matter. The day is that of the latest payment that still stands in part or whole. Computed from the facts and stored nowhere. It has no SET clause so that the planner can put it into the calling query and read one amount or one page by index; every name in it has its schema (AL-1212, AL-1214).';

CREATE OR REPLACE FUNCTION private.expense_decision(p_tenant_id UUID, p_claim_id UUID, p_version BIGINT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'disposition', d.disposition,
           'note', d.note,
           'decided_at', d.recorded_at,
           'owed_minor', o.owed_minor,
           'reimbursement', CASE WHEN o.obligation_id IS NOT NULL THEN
             pg_catalog.jsonb_build_object(
               'stage', o.stage,
               'covered_minor', o.covered_minor,
               'overpaid_minor', o.overpaid_minor,
               'paid_on', o.paid_on
             )
           END
         )
    FROM private.expense_decisions AS d
    LEFT JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = d.tenant_id
     AND s.claim_id = d.claim_id
     AND s.version = d.version
    LEFT JOIN private.reimbursement_obligations AS owed
      ON owed.tenant_id = s.tenant_id
     AND owed.approved_snapshot_id = s.id
    LEFT JOIN private.reimbursement_standing(p_tenant_id) AS o
      ON o.obligation_id = owed.id
   WHERE d.tenant_id = p_tenant_id
     AND d.claim_id = p_claim_id
     AND d.version = p_version
     AND d.item = 1;
$$;
COMMENT ON FUNCTION private.expense_decision(UUID, UUID, BIGINT) IS
  'What was decided about one sent version of an expense, why, what is owed for it and where that amount stands, or null while nobody decided (AL-1192, AL-1212).';

COMMENT ON FUNCTION private.expense_program_can_start(UUID, UUID) IS
  'Whether a Legal Entity may turn its Expense Program on. No in production and without an environment marker, because an approved expense does not lower the support balance yet (#1198) (AL-1184, AL-1212).';

DO $patch$
DECLARE
  v_old CONSTANT TEXT := $old$      ('staff_finance', 'expenses.review'),
$old$;
  v_new CONSTANT TEXT := $new$      ('staff_finance', 'expenses.reimburse'),
$new$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected text of authz.assignment_capabilities';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_old, v_old || v_new);
END;
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_old CONSTANT TEXT := $old$    WHEN 'receipt_file_downloaded' THEN 'admin.gifts.manage'
$old$;
  v_new CONSTANT TEXT := $new$    WHEN 'reimbursement_package_downloaded' THEN 'expenses.reimburse'
$new$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('tenant_guard.record_export_audit(uuid,uuid,uuid,text,text,text,jsonb,text,text)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected text of tenant_guard.record_export_audit';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_old, v_old || v_new);
END;
$patch$;

CREATE FUNCTION tenant_guard.read_reimbursements(
  p_tenant_id UUID,
  p_section TEXT,
  p_before UUID,
  p_with_amount_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_stages TEXT[];
  v_limit INTEGER;
  v_before TIMESTAMPTZ;
  v_payee_id UUID;
  v_legal_entity_id UUID;
  v_currency TEXT;
  v_paid_along UUID[];
  v_amounts JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.reimburse');

  v_stages := CASE
    WHEN p_with_amount_id IS NOT NULL THEN ARRAY['waiting', 'partly_paid', 'returned']
    WHEN p_section = 'attention' THEN ARRAY['returned', 'overpaid']
    WHEN p_section = 'ready' THEN ARRAY['ready']
    WHEN p_section = 'waiting' THEN ARRAY['waiting', 'partly_paid']
    WHEN p_section = 'recorded' THEN ARRAY['recorded']
  END;
  v_limit := CASE WHEN p_with_amount_id IS NULL THEN 50 ELSE 99 END;

  IF v_stages IS NULL OR pg_catalog.num_nonnulls(p_section, p_with_amount_id) <> 1 THEN
    RAISE EXCEPTION 'reimbursement_section_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.reimburse');
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_before IS NOT NULL THEN
    SELECT o.recorded_at
      INTO v_before
      FROM private.reimbursement_obligations AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.legal_entity_id = ANY (v_allowed)
       AND o.id = p_before;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  IF p_with_amount_id IS NOT NULL THEN
    SELECT s.payee_id, s.legal_entity_id, s.currency
      INTO v_payee_id, v_legal_entity_id, v_currency
      FROM private.reimbursement_standing(v_ctx.tenant_id) AS s
     WHERE s.legal_entity_id = ANY (v_allowed)
       AND s.obligation_id = p_with_amount_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    SELECT pg_catalog.array_agg(along.obligation_id)
      INTO v_paid_along
      FROM private.reimbursement_payment_coverage AS l
      JOIN private.external_payment_occurrences AS e
        ON e.tenant_id = l.tenant_id
       AND e.id = l.occurrence_id
       AND e.kind = 'payment'
      JOIN private.reimbursement_payment_coverage AS along
        ON along.tenant_id = e.tenant_id
       AND along.occurrence_id = e.id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.obligation_id = p_with_amount_id
       AND NOT EXISTS (
         SELECT 1
           FROM private.external_payment_occurrences AS fix
          WHERE fix.tenant_id = e.tenant_id
            AND fix.corrects_id = e.id
       );
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'amount_id', page.obligation_id,
               'claim_id', page.claim_id,
               'payee_id', page.payee_id,
               'payee', CASE
                 WHEN pa.security_level IN ('standard', 'sensitive')
                   THEN COALESCE(NULLIF(pg_catalog.btrim(pa.display_name), ''), 'Name not set')
                 ELSE COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
               END,
               'is_you', EXISTS (
                 SELECT 1
                   FROM public.account_links AS own
                  WHERE own.tenant_id = page.tenant_id
                    AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))
                    AND own.party_id = page.payee_id
               ),
               'legal_entity_id', page.legal_entity_id,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'merchant', v.merchant,
               'incurred_on', v.incurred_on,
               'currency', page.currency,
               'owed_minor', page.owed_minor,
               'covered_minor', page.covered_minor,
               'overpaid_minor', page.overpaid_minor,
               'stage', page.stage,
               'approved_at', page.recorded_at,
               'handoff', handoff.facts,
               'packages', prepared.facts,
               'records', records.facts
             )
             ORDER BY page.recorded_at DESC, page.obligation_id DESC
           ),
           '[]'::JSONB
         )
    INTO v_amounts
    FROM (
      SELECT s.*
        FROM private.reimbursement_standing(v_ctx.tenant_id) AS s
       WHERE s.legal_entity_id = ANY (v_allowed)
         AND (s.stage = ANY (v_stages) OR s.obligation_id = ANY (v_paid_along))
         AND (p_with_amount_id IS NULL
              OR (s.payee_id = v_payee_id
                  AND s.legal_entity_id = v_legal_entity_id
                  AND s.currency = v_currency
                  AND s.obligation_id <> p_with_amount_id))
         AND (p_before IS NULL OR (s.recorded_at, s.obligation_id) < (v_before, p_before))
       ORDER BY s.recorded_at DESC, s.obligation_id DESC
       LIMIT v_limit + 1
    ) AS page
    JOIN public.parties AS pa
      ON pa.tenant_id = page.tenant_id
     AND pa.id = page.payee_id
    JOIN public.legal_entities AS le
      ON le.tenant_id = page.tenant_id
     AND le.id = page.legal_entity_id
    JOIN private.expense_claim_versions AS v
      ON v.tenant_id = page.tenant_id
     AND v.claim_id = page.claim_id
     AND v.version = page.version
    LEFT JOIN LATERAL (
      SELECT pg_catalog.jsonb_build_object(
               'package_id', p.id,
               'number', p.number,
               'handed_to', r.handed_to,
               'method', r.method,
               'handed_on', r.handed_on,
               'reference', r.reference
             ) AS facts
        FROM private.reimbursement_execution_claims AS r
        JOIN private.reimbursement_packages AS p
          ON p.tenant_id = r.tenant_id
         AND p.id = r.package_id
       WHERE r.tenant_id = page.tenant_id
         AND r.package_id = page.package_id
    ) AS handoff ON TRUE
   CROSS JOIN LATERAL (
     SELECT COALESCE(
              pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'package_id', p.id,
                  'number', p.number,
                  'prepared_at', p.recorded_at,
                  'prepared_by', CASE
                    WHEN by_party.security_level NOT IN ('standard', 'sensitive')
                      THEN COALESCE(NULLIF(pg_catalog.btrim(by_party.public_alias), ''), 'Name withheld')
                    ELSE COALESCE(
                      NULLIF(private.profile_display_name(p.recorded_by), p.recorded_by::TEXT), 'Name not set')
                  END
                )
                ORDER BY p.number
              ),
              '[]'::JSONB
            ) AS facts
       FROM private.reimbursement_package_items AS i
       JOIN private.reimbursement_packages AS p
         ON p.tenant_id = i.tenant_id
        AND p.id = i.package_id
       LEFT JOIN LATERAL (
         SELECT record.security_level, record.public_alias
           FROM pg_catalog.unnest(private.person_logins(p.recorded_by)) AS login(user_id)
           JOIN public.account_links AS al
             ON al.tenant_id = p.tenant_id
            AND al.user_id = login.user_id
           JOIN public.parties AS record
             ON record.tenant_id = al.tenant_id
            AND record.id = al.party_id
          ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
          LIMIT 1
       ) AS by_party ON TRUE
      WHERE i.tenant_id = page.tenant_id
        AND i.obligation_id = page.obligation_id
        AND page.package_id IS NULL
        AND NOT EXISTS (
          SELECT 1
            FROM private.reimbursement_package_items AS along
            JOIN private.reimbursement_handoff_coverage AS h
              ON h.tenant_id = along.tenant_id
             AND h.obligation_id = along.obligation_id
           WHERE along.tenant_id = p.tenant_id
             AND along.package_id = p.id
        )
   ) AS prepared
   CROSS JOIN LATERAL (
     SELECT COALESCE(
              pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'record_id', e.id,
                  'kind', e.kind,
                  'amount_minor', l.covered_minor + l.overpaid_minor,
                  'happened_on', e.happened_on,
                  'reference', e.reference,
                  'recorded_at', e.recorded_at,
                  'corrected', EXISTS (
                    SELECT 1
                      FROM private.external_payment_occurrences AS fix
                     WHERE fix.tenant_id = e.tenant_id
                       AND fix.corrects_id = e.id
                  ),
                  'kept', CASE WHEN e.kind = 'payment' THEN (
                    SELECT pg_catalog.jsonb_agg(
                             pg_catalog.jsonb_build_object(
                               'amount_id', part.obligation_id,
                               'merchant', part.merchant,
                               'incurred_on', part.incurred_on,
                               'kept_minor', part.kept_minor
                             )
                             ORDER BY part.incurred_on, part.obligation_id
                           )
                      FROM (
                        SELECT one.obligation_id, bought.merchant, bought.incurred_on,
                               pg_catalog.sum(one.covered_minor + one.overpaid_minor) AS kept_minor
                          FROM private.external_payment_occurrences AS same
                          JOIN private.reimbursement_payment_coverage AS one
                            ON one.tenant_id = same.tenant_id
                           AND one.occurrence_id = same.id
                          JOIN private.reimbursement_obligations AS o
                            ON o.tenant_id = one.tenant_id
                           AND o.id = one.obligation_id
                          JOIN private.approved_expense_snapshots AS s
                            ON s.tenant_id = o.tenant_id
                           AND s.id = o.approved_snapshot_id
                          JOIN private.expense_claim_versions AS bought
                            ON bought.tenant_id = s.tenant_id
                           AND bought.claim_id = s.claim_id
                           AND bought.version = s.version
                         WHERE same.tenant_id = e.tenant_id
                           AND same.payment_id = e.id
                         GROUP BY one.obligation_id, bought.merchant, bought.incurred_on
                      ) AS part
                  ) END
                )
                ORDER BY e.recorded_at, e.id
              ),
              '[]'::JSONB
            ) AS facts
       FROM private.reimbursement_payment_coverage AS l
       JOIN private.external_payment_occurrences AS e
         ON e.tenant_id = l.tenant_id
        AND e.id = l.occurrence_id
      WHERE l.tenant_id = page.tenant_id
        AND l.obligation_id = page.obligation_id
   ) AS records;

  IF v_amounts = '[]' AND p_before IS NULL
     AND NOT EXISTS (
       SELECT 1
         FROM private.reimbursement_obligations AS o
        WHERE o.tenant_id = v_ctx.tenant_id
          AND o.legal_entity_id = ANY (v_allowed)
     )
     AND NOT EXISTS (
       SELECT 1
         FROM private.expense_program_versions AS v
        WHERE v.tenant_id = v_ctx.tenant_id
          AND v.legal_entity_id = ANY (v_allowed)
          AND v.state = 'on'
     ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'amounts', CASE
      WHEN pg_catalog.jsonb_array_length(v_amounts) > v_limit THEN v_amounts - v_limit
      ELSE v_amounts
    END,
    'has_more', pg_catalog.jsonb_array_length(v_amounts) > v_limit,
    'observed_at', pg_catalog.clock_timestamp()
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_reimbursements(UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_reimbursements(UUID, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_reimbursement_packages(
  p_tenant_id UUID,
  p_package_id UUID,
  p_before UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_before TIMESTAMPTZ;
  v_packages JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.reimburse');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.reimburse');
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_before IS NOT NULL THEN
    SELECT p.recorded_at
      INTO v_before
      FROM private.reimbursement_packages AS p
     WHERE p.tenant_id = v_ctx.tenant_id
       AND p.legal_entity_id = ANY (v_allowed)
       AND p.id = p_before;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'package_id', page.id,
               'number', page.number,
               'legal_entity_id', page.legal_entity_id,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'currency', page.currency,
               'prepared_at', page.recorded_at,
               'handed_on', r.handed_on,
               'items', items.facts
             )
             ORDER BY page.recorded_at DESC, page.id DESC
           ),
           '[]'::JSONB
         )
    INTO v_packages
    FROM (
      SELECT p.*
        FROM private.reimbursement_packages AS p
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.legal_entity_id = ANY (v_allowed)
         AND CASE
               WHEN p_package_id IS NOT NULL THEN p.id = p_package_id
               ELSE NOT EXISTS (
                 SELECT 1
                   FROM private.reimbursement_package_items AS i
                   JOIN private.reimbursement_handoff_coverage AS h
                     ON h.tenant_id = i.tenant_id
                    AND h.obligation_id = i.obligation_id
                  WHERE i.tenant_id = p.tenant_id
                    AND i.package_id = p.id
               )
             END
         AND (p_before IS NULL OR (p.recorded_at, p.id) < (v_before, p_before))
       ORDER BY p.recorded_at DESC, p.id DESC
       LIMIT 21
    ) AS page
    JOIN public.legal_entities AS le
      ON le.tenant_id = page.tenant_id
     AND le.id = page.legal_entity_id
    LEFT JOIN private.reimbursement_execution_claims AS r
      ON r.tenant_id = page.tenant_id
     AND r.package_id = page.id
   CROSS JOIN LATERAL (
     SELECT pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'amount_id', o.id,
                'payee_id', c.claimant_party_id,
                'payee', CASE
                 WHEN pa.security_level IN ('standard', 'sensitive')
                   THEN COALESCE(NULLIF(pg_catalog.btrim(pa.display_name), ''), 'Name not set')
                 ELSE COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
               END,
                'is_you', EXISTS (
                  SELECT 1
                    FROM public.account_links AS own
                   WHERE own.tenant_id = c.tenant_id
                     AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))
                     AND own.party_id = c.claimant_party_id
                ),
                'merchant', v.merchant,
                'incurred_on', v.incurred_on,
                'amount_minor', o.amount_minor
              )
              ORDER BY o.recorded_at DESC, o.id DESC
            ) AS facts
       FROM private.reimbursement_package_items AS i
       JOIN private.reimbursement_obligations AS o
         ON o.tenant_id = i.tenant_id
        AND o.id = i.obligation_id
       JOIN private.approved_expense_snapshots AS s
         ON s.tenant_id = o.tenant_id
        AND s.id = o.approved_snapshot_id
       JOIN private.expense_claims AS c
         ON c.tenant_id = s.tenant_id
        AND c.id = s.claim_id
       JOIN private.expense_claim_versions AS v
         ON v.tenant_id = s.tenant_id
        AND v.claim_id = s.claim_id
        AND v.version = s.version
       JOIN public.parties AS pa
         ON pa.tenant_id = c.tenant_id
        AND pa.id = c.claimant_party_id
      WHERE i.tenant_id = page.tenant_id
        AND i.package_id = page.id
   ) AS items;

  IF v_packages = '[]' AND p_package_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF EXISTS (
    SELECT 1
      FROM private.reimbursement_package_items AS i
      JOIN private.reimbursement_handoff_coverage AS h
        ON h.tenant_id = i.tenant_id
       AND h.obligation_id = i.obligation_id
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.package_id = p_package_id
       AND h.package_id <> i.package_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'packages', CASE
      WHEN pg_catalog.jsonb_array_length(v_packages) > 20 THEN v_packages - 20
      ELSE v_packages
    END,
    'has_more', pg_catalog.jsonb_array_length(v_packages) > 20,
    'observed_at', pg_catalog.clock_timestamp()
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_reimbursement_packages(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_reimbursement_packages(UUID, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.prepare_reimbursement_package(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_obligation_ids UUID[],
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
  v_owed RECORD;
  v_content TEXT;
  v_earlier RECORD;
  v_package_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.reimburse');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (pg_catalog.cardinality(p_obligation_ids) BETWEEN 1 AND 100) IS NOT TRUE
     OR (SELECT pg_catalog.count(DISTINCT given.id)
           FROM pg_catalog.unnest(p_obligation_ids) AS given(id))
        <> pg_catalog.cardinality(p_obligation_ids) THEN
    RAISE EXCEPTION 'reimbursement_package_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.reimburse');

  SELECT pg_catalog.count(*) AS amounts,
         pg_catalog.count(DISTINCT o.currency) AS currencies,
         pg_catalog.min(o.currency) AS currency
    INTO v_owed
    FROM private.reimbursement_obligations AS o
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.legal_entity_id = p_legal_entity_id
     AND o.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     AND o.id = ANY (p_obligation_ids);

  IF v_owed.amounts <> pg_catalog.cardinality(p_obligation_ids) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF v_owed.currencies > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'not_together');
  END IF;

  v_content := private.reimbursement_package_content(
    v_ctx.tenant_id, p_legal_entity_id, v_owed.currency, p_obligation_ids);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'reimbursements:' || v_ctx.tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0)
  );

  SELECT p.id, p.recorded_by, p.content
    INTO v_earlier
    FROM private.reimbursement_packages AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.command_id = p_command_id;

  IF FOUND THEN
    IF (v_earlier.recorded_by, v_earlier.content) IS DISTINCT FROM (v_ctx.actor_id, v_content) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'package_id', v_earlier.id);
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.reimbursement_handoff_coverage AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.obligation_id = ANY (p_obligation_ids)
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT p.id
    INTO v_package_id
    FROM private.reimbursement_packages AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.content_sha256 = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex');

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_prepared', 'package_id', v_package_id);
  END IF;

  WITH package AS (
    INSERT INTO private.reimbursement_packages (
      tenant_id, legal_entity_id, number, currency, content, content_sha256,
      recorded_at, recorded_by, recorded_by_assignment_id, command_id
    )
    SELECT v_ctx.tenant_id, p_legal_entity_id, COALESCE(pg_catalog.max(p.number), 0) + 1, v_owed.currency,
           v_content, pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex'),
           pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      FROM private.reimbursement_packages AS p
     WHERE p.tenant_id = v_ctx.tenant_id
       AND p.legal_entity_id = p_legal_entity_id
    ON CONFLICT ON CONSTRAINT reimbursement_packages_command_key DO NOTHING
    RETURNING id
  ), items AS (
    INSERT INTO private.reimbursement_package_items (
      tenant_id, legal_entity_id, package_id, obligation_id, currency
    )
    SELECT v_ctx.tenant_id, p_legal_entity_id, package.id, given.id, v_owed.currency
      FROM package
     CROSS JOIN pg_catalog.unnest(p_obligation_ids) AS given(id)
  )
  SELECT package.id
    INTO v_package_id
    FROM package;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'reimbursement_package_prepared', 'reimbursement_package',
    v_package_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', p_legal_entity_id,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'package_id', v_package_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.prepare_reimbursement_package(UUID, UUID, UUID[], UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_reimbursement_package(UUID, UUID, UUID[], UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.release_reimbursement_package(
  p_tenant_id UUID,
  p_package_id UUID,
  p_handed_to TEXT,
  p_method TEXT,
  p_handed_on DATE,
  p_reference TEXT,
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
  v_handed_to TEXT;
  v_reference TEXT;
  v_package RECORD;
  v_earlier RECORD;
  v_claim_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.reimburse');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_handed_to := pg_catalog.btrim(p_handed_to);
  v_reference := pg_catalog.btrim(p_reference);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_handed_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31') IS NOT TRUE
     OR (p_method IN ('sent_file', 'on_paper', 'entered_by_hand')) IS NOT TRUE
     OR (pg_catalog.char_length(v_handed_to) BETWEEN 1 AND 200 AND v_handed_to !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]') IS NOT TRUE
     OR (pg_catalog.char_length(v_reference) BETWEEN 1 AND 200 AND v_reference !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]') IS FALSE THEN
    RAISE EXCEPTION 'reimbursement_handoff_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.reimburse');

  SELECT p.legal_entity_id, p.currency
    INTO v_package
    FROM private.reimbursement_packages AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.id = p_package_id
     AND p.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id));

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'reimbursements:' || v_ctx.tenant_id::TEXT || ':' || v_package.legal_entity_id::TEXT, 0)
  );

  SELECT r.recorded_by, r.package_id, r.handed_to, r.method, r.handed_on, r.reference
    INTO v_earlier
    FROM private.reimbursement_execution_claims AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.command_id = p_command_id;

  IF FOUND THEN
    IF (v_earlier.recorded_by, v_earlier.package_id, v_earlier.handed_to, v_earlier.method,
        v_earlier.handed_on, v_earlier.reference)
       IS DISTINCT FROM
       (v_ctx.actor_id, p_package_id, v_handed_to, p_method, p_handed_on, v_reference) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'package_id', p_package_id);
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.reimbursement_package_items AS i
      JOIN private.reimbursement_handoff_coverage AS h
        ON h.tenant_id = i.tenant_id
       AND h.obligation_id = i.obligation_id
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.package_id = p_package_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF EXISTS (
    SELECT 1
      FROM private.reimbursement_package_items AS i
      JOIN private.reimbursement_obligations AS o
        ON o.tenant_id = i.tenant_id
       AND o.id = i.obligation_id
      JOIN private.approved_expense_snapshots AS s
        ON s.tenant_id = o.tenant_id
       AND s.id = o.approved_snapshot_id
      JOIN private.expense_claims AS c
        ON c.tenant_id = s.tenant_id
       AND c.id = s.claim_id
      JOIN public.account_links AS own
        ON own.tenant_id = c.tenant_id
       AND own.party_id = c.claimant_party_id
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.package_id = p_package_id
       AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'own_expense');
  ELSIF p_handed_on > (pg_catalog.clock_timestamp()
          AT TIME ZONE private.expense_program_time_zone(v_ctx.tenant_id, v_package.legal_entity_id))::DATE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'day_is_ahead');
  ELSIF p_handed_on < (
    SELECT pg_catalog.min(v.incurred_on)
      FROM private.reimbursement_package_items AS i
      JOIN private.reimbursement_obligations AS o
        ON o.tenant_id = i.tenant_id
       AND o.id = i.obligation_id
      JOIN private.approved_expense_snapshots AS s
        ON s.tenant_id = o.tenant_id
       AND s.id = o.approved_snapshot_id
      JOIN private.expense_claim_versions AS v
        ON v.tenant_id = s.tenant_id
       AND v.claim_id = s.claim_id
       AND v.version = s.version
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.package_id = p_package_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'day_before_expense');
  END IF;

  WITH released AS (
    INSERT INTO private.reimbursement_execution_claims (
      tenant_id, legal_entity_id, package_id, currency, lane, handed_to, method, handed_on, reference,
      recorded_at, recorded_by, recorded_by_assignment_id, command_id
    )
    VALUES (
      v_ctx.tenant_id, v_package.legal_entity_id, p_package_id, v_package.currency, 'outside_asym',
      v_handed_to, p_method, p_handed_on, v_reference,
      pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    )
    ON CONFLICT ON CONSTRAINT reimbursement_execution_claims_command_key DO NOTHING
    RETURNING id
  ), covered AS (
    INSERT INTO private.reimbursement_handoff_coverage (tenant_id, obligation_id, package_id)
    SELECT i.tenant_id, i.obligation_id, i.package_id
      FROM released
     CROSS JOIN private.reimbursement_package_items AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.package_id = p_package_id
  )
  SELECT released.id
    INTO v_claim_id
    FROM released;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'reimbursement_package_handed_over', 'reimbursement_package',
    p_package_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_package.legal_entity_id,
      'execution_claim_id', v_claim_id,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'package_id', p_package_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.release_reimbursement_package(UUID, UUID, TEXT, TEXT, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.release_reimbursement_package(UUID, UUID, TEXT, TEXT, DATE, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.record_reimbursement_payment(
  p_tenant_id UUID,
  p_kind TEXT,
  p_record_id UUID,
  p_amounts JSONB,
  p_overpaid_minor BIGINT,
  p_happened_on DATE,
  p_reference TEXT,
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
  v_allowed UUID[];
  v_reference TEXT;
  v_well_formed BOOLEAN;
  v_of private.external_payment_occurrences;
  v_about RECORD;
  v_lines JSONB;
  v_earlier RECORD;
  v_same RECORD;
  v_overpaid NUMERIC;
  v_too_large BOOLEAN;
  v_record_id UUID;
  v_kind TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.reimburse');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_record_id := pg_catalog.gen_random_uuid();
  v_reference := pg_catalog.btrim(p_reference);
  v_well_formed := p_command_id IS NOT NULL
    AND p_correlation_id IS NOT NULL
    AND COALESCE(p_kind IN ('payment', 'return', 'correction'), FALSE)
    AND (p_kind = 'payment') = (p_record_id IS NULL)
    AND (p_kind = 'payment') = (p_overpaid_minor IS NOT NULL)
    AND COALESCE(p_overpaid_minor BETWEEN 0 AND 9007199254740991, TRUE)
    AND COALESCE(p_happened_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31', TRUE)
    AND pg_catalog.num_nonnulls(p_amounts, p_happened_on, v_reference)
        = CASE WHEN p_kind = 'correction' THEN 0 ELSE 3 END
    AND (pg_catalog.char_length(v_reference) BETWEEN 1 AND 200 AND v_reference !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]') IS NOT FALSE;

  IF v_well_formed AND p_kind <> 'correction' THEN
    v_well_formed := CASE WHEN pg_catalog.jsonb_typeof(p_amounts) = 'array'
      THEN pg_catalog.jsonb_array_length(p_amounts) BETWEEN 1 AND 100
      ELSE FALSE
    END;
  END IF;

  IF v_well_formed AND p_kind <> 'correction' THEN
    SELECT pg_catalog.bool_and(
             CASE WHEN pg_catalog.jsonb_typeof(given.entry) = 'object'
               THEN given.entry - 'amount_id' - 'amount_minor' = '{}'::JSONB
                    AND pg_catalog.jsonb_typeof(given.entry -> 'amount_id') = 'string'
                    AND pg_catalog.pg_input_is_valid(given.entry ->> 'amount_id', 'uuid')
                    AND pg_catalog.jsonb_typeof(given.entry -> 'amount_minor') = 'number'
                    AND given.entry ->> 'amount_minor' ~ '^[1-9][0-9]{0,15}$'
                    AND (given.entry ->> 'amount_minor')::NUMERIC <= 9007199254740991
             END IS TRUE)
           AND pg_catalog.count(DISTINCT pg_catalog.lower(given.entry ->> 'amount_id'))
               = pg_catalog.jsonb_array_length(p_amounts)
      INTO v_well_formed
      FROM pg_catalog.jsonb_array_elements(p_amounts) AS given(entry);
  END IF;

  IF v_well_formed IS NOT TRUE THEN
    RAISE EXCEPTION 'reimbursement_payment_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.reimburse');
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_kind = 'payment' THEN
    SELECT pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('obligation_id', given.amount_id, 'amount_minor', given.amount_minor)
             ORDER BY given.amount_id)
      INTO v_lines
      FROM pg_catalog.jsonb_to_recordset(p_amounts) AS given(amount_id UUID, amount_minor BIGINT);
  ELSE
    SELECT e.*
      INTO v_of
      FROM private.external_payment_occurrences AS e
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.id = p_record_id
       AND e.legal_entity_id = ANY (v_allowed)
       AND e.kind = ANY (CASE p_kind WHEN 'return' THEN ARRAY['payment'] ELSE ARRAY['payment', 'return'] END);

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    SELECT pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'obligation_id', l.obligation_id,
               'amount_minor', -COALESCE(given.amount_minor, l.covered_minor + l.overpaid_minor))
             ORDER BY l.obligation_id)
      INTO v_lines
      FROM private.reimbursement_payment_coverage AS l
      LEFT JOIN pg_catalog.jsonb_to_recordset(p_amounts) AS given(amount_id UUID, amount_minor BIGINT)
        ON given.amount_id = l.obligation_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.occurrence_id = v_of.id
       AND (p_kind = 'correction' OR given.amount_id IS NOT NULL);
  END IF;

  SELECT pg_catalog.count(*) AS amounts,
         pg_catalog.min(o.legal_entity_id::TEXT)::UUID AS legal_entity_id,
         pg_catalog.min(o.currency) AS currency,
         pg_catalog.count(DISTINCT (o.legal_entity_id, o.currency, o.payee_id)) > 1 AS apart,
         pg_catalog.min(o.payee_id::TEXT)::UUID AS payee_id,
         pg_catalog.min(v.incurred_on) AS spent_from
    INTO v_about
    FROM pg_catalog.jsonb_to_recordset(v_lines) AS line(obligation_id UUID)
    JOIN private.reimbursement_standing(v_ctx.tenant_id) AS o
      ON o.obligation_id = line.obligation_id
     AND o.legal_entity_id = ANY (v_allowed)
    JOIN private.expense_claim_versions AS v
      ON v.tenant_id = o.tenant_id
     AND v.claim_id = o.claim_id
     AND v.version = o.version;

  IF v_about.amounts <> pg_catalog.jsonb_array_length(COALESCE(p_amounts, v_lines)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF v_about.apart THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'not_together');
  END IF;

  v_kind := CASE p_kind WHEN 'correction' THEN v_of.kind || '_correction' ELSE p_kind END;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'reimbursements:' || v_ctx.tenant_id::TEXT || ':' || v_about.legal_entity_id::TEXT, 0)
  );

  SELECT e.id, e.recorded_by, e.kind, NULLIF(e.payment_id, e.id) AS payment_id, e.corrects_id,
         e.happened_on, e.reference,
         CASE WHEN e.kind = 'payment' THEN stored.overpaid END AS overpaid, stored.lines
    INTO v_earlier
    FROM private.external_payment_occurrences AS e
   CROSS JOIN LATERAL (
     SELECT pg_catalog.sum(l.overpaid_minor)::BIGINT AS overpaid,
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'obligation_id', l.obligation_id, 'amount_minor', l.covered_minor + l.overpaid_minor)
              ORDER BY l.obligation_id) AS lines
       FROM private.reimbursement_payment_coverage AS l
      WHERE l.tenant_id = e.tenant_id
        AND l.occurrence_id = e.id
   ) AS stored
   WHERE e.tenant_id = v_ctx.tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF (v_earlier.recorded_by, v_earlier.kind, v_earlier.payment_id, v_earlier.corrects_id,
        v_earlier.happened_on, v_earlier.reference, v_earlier.overpaid, v_earlier.lines)
       IS DISTINCT FROM
       (v_ctx.actor_id, v_kind,
        v_of.payment_id,
        CASE WHEN p_kind = 'correction' THEN v_of.id END,
        p_happened_on, v_reference, p_overpaid_minor, v_lines) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'record_id', v_earlier.id);
  END IF;

  IF p_kind <> 'payment' AND EXISTS (
    SELECT 1
      FROM private.external_payment_occurrences AS fix
     WHERE fix.tenant_id = v_ctx.tenant_id
       AND fix.corrects_id IN (v_of.id, v_of.payment_id)
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF EXISTS (
    SELECT 1
      FROM public.account_links AS own
     WHERE own.tenant_id = v_ctx.tenant_id
       AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))
       AND own.party_id = v_about.payee_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'own_expense');
  ELSIF p_happened_on > (pg_catalog.clock_timestamp()
          AT TIME ZONE private.expense_program_time_zone(v_ctx.tenant_id, v_about.legal_entity_id))::DATE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'day_is_ahead');
  ELSIF p_kind = 'payment' AND p_happened_on < v_about.spent_from THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'day_before_expense');
  ELSIF p_kind = 'return' AND p_happened_on < v_of.happened_on THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'day_before_payment');
  ELSIF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_to_recordset(v_lines) AS line(obligation_id UUID)
     WHERE NOT EXISTS (
       SELECT 1
         FROM private.reimbursement_handoff_coverage AS h
        WHERE h.tenant_id = v_ctx.tenant_id
          AND h.obligation_id = line.obligation_id
     )
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'not_handed_over');
  ELSIF p_kind = 'return' AND EXISTS (
    SELECT 1
      FROM private.external_payment_occurrences AS e
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.payment_id = v_of.payment_id
       AND e.kind = 'return'
       AND pg_catalog.lower(e.reference) = pg_catalog.lower(v_reference)
       AND NOT EXISTS (
         SELECT 1
           FROM private.external_payment_occurrences AS fix
          WHERE fix.tenant_id = e.tenant_id
            AND fix.corrects_id = e.id
       )
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'already_recorded');
  ELSIF v_kind IN ('return', 'payment_correction') AND EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_to_recordset(v_lines) AS line(obligation_id UUID, amount_minor BIGINT)
     WHERE line.amount_minor + (
       SELECT pg_catalog.sum(l.covered_minor + l.overpaid_minor)
         FROM private.external_payment_occurrences AS same
         JOIN private.reimbursement_payment_coverage AS l
           ON l.tenant_id = same.tenant_id
          AND l.occurrence_id = same.id
        WHERE same.tenant_id = v_ctx.tenant_id
          AND same.payment_id = v_of.payment_id
          AND l.obligation_id = line.obligation_id
     ) < 0
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked',
      'reason', CASE p_kind WHEN 'return' THEN 'more_than_paid' ELSE 'returned_already' END);
  END IF;

  IF p_kind = 'payment' THEN
    SELECT known.has_all, known.first
      INTO v_same
      FROM private.external_payment_occurrences AS e
     CROSS JOIN LATERAL (
       SELECT pg_catalog.count(line.obligation_id) = pg_catalog.jsonb_array_length(v_lines) AS has_all,
              (pg_catalog.array_agg(
                 pg_catalog.jsonb_build_object('merchant', v.merchant, 'incurred_on', v.incurred_on)
                 ORDER BY v.incurred_on, l.obligation_id))[1] AS first
         FROM private.reimbursement_payment_coverage AS l
         JOIN private.reimbursement_standing(v_ctx.tenant_id) AS o
           ON o.obligation_id = l.obligation_id
         JOIN private.expense_claim_versions AS v
           ON v.tenant_id = o.tenant_id
          AND v.claim_id = o.claim_id
          AND v.version = o.version
         LEFT JOIN pg_catalog.jsonb_to_recordset(v_lines) AS line(obligation_id UUID)
           ON line.obligation_id = l.obligation_id
        WHERE l.tenant_id = e.tenant_id
          AND l.occurrence_id = e.id
          AND o.payee_id = v_about.payee_id
     ) AS known
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.legal_entity_id = v_about.legal_entity_id
       AND e.kind = 'payment'
       AND pg_catalog.lower(e.reference) = pg_catalog.lower(v_reference)
       AND known.first IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
           FROM private.external_payment_occurrences AS fix
          WHERE fix.tenant_id = e.tenant_id
            AND fix.corrects_id = e.id
       )
     ORDER BY known.has_all DESC, e.recorded_at, e.id
     LIMIT 1;

    IF FOUND AND v_same.has_all THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'already_recorded');
    ELSIF FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'blocked', 'reason', 'recorded_for_another') || v_same.first;
    END IF;
  END IF;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'obligation_id', o.obligation_id,
             'covered_minor', split.covered,
             'overpaid_minor', line.amount_minor - split.covered)),
         pg_catalog.sum(line.amount_minor - split.covered),
         pg_catalog.sum(line.amount_minor) > 9007199254740991
           OR pg_catalog.max(o.covered_minor::NUMERIC + o.overpaid_minor + line.amount_minor) > 9007199254740991
    INTO v_lines, v_overpaid, v_too_large
    FROM pg_catalog.jsonb_to_recordset(v_lines) AS line(obligation_id UUID, amount_minor BIGINT)
    JOIN private.reimbursement_standing(v_ctx.tenant_id) AS o
      ON o.obligation_id = line.obligation_id
   CROSS JOIN LATERAL (
     SELECT LEAST(o.covered_minor + o.overpaid_minor + line.amount_minor, o.owed_minor)
            - LEAST(o.covered_minor + o.overpaid_minor, o.owed_minor) AS covered
   ) AS split;

  IF p_kind = 'payment' AND v_too_large THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'too_large');
  ELSIF p_kind = 'payment' AND v_overpaid > p_overpaid_minor THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', 'more_than_owed', 'overpaid_minor', v_overpaid);
  ELSIF p_kind = 'payment' AND v_overpaid < p_overpaid_minor THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  WITH record AS (
    INSERT INTO private.external_payment_occurrences (
      id, tenant_id, legal_entity_id, kind, payment_id, corrects_id, currency, amount_minor,
      happened_on, reference, evidence, recorded_at, recorded_by, recorded_by_assignment_id, command_id
    )
    SELECT v_record_id, v_ctx.tenant_id, v_about.legal_entity_id, v_kind,
           COALESCE(v_of.payment_id, v_record_id),
           CASE p_kind WHEN 'correction' THEN v_of.id END,
           v_about.currency, pg_catalog.sum(line.covered_minor + line.overpaid_minor),
           p_happened_on, v_reference, 'recorded_by_finance',
           pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      FROM pg_catalog.jsonb_to_recordset(v_lines) AS line(covered_minor BIGINT, overpaid_minor BIGINT)
    ON CONFLICT ON CONSTRAINT external_payment_occurrences_command_key DO NOTHING
    RETURNING id
  ), lines AS (
    INSERT INTO private.reimbursement_payment_coverage (
      tenant_id, legal_entity_id, occurrence_id, obligation_id, currency, covered_minor, overpaid_minor
    )
    SELECT v_ctx.tenant_id, v_about.legal_entity_id, record.id, line.obligation_id, v_about.currency,
           line.covered_minor, line.overpaid_minor
      FROM record
     CROSS JOIN pg_catalog.jsonb_to_recordset(v_lines)
             AS line(obligation_id UUID, covered_minor BIGINT, overpaid_minor BIGINT)
  )
  SELECT record.id
    INTO v_record_id
    FROM record;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'reimbursement_' || v_kind || '_recorded', 'external_payment',
    v_record_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_about.legal_entity_id,
      'payment_id', COALESCE(v_of.payment_id, v_record_id),
      'corrects_id', CASE p_kind WHEN 'correction' THEN v_of.id END,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'record_id', v_record_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.record_reimbursement_payment(UUID, TEXT, UUID, JSONB, BIGINT, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_reimbursement_payment(UUID, TEXT, UUID, JSONB, BIGINT, DATE, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_reimbursements(
  p_tenant_id UUID,
  p_section TEXT,
  p_before UUID,
  p_with_amount_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_reimbursements(
    p_tenant_id, p_section, p_before, p_with_amount_id);
$$;
ALTER FUNCTION public.read_reimbursements(UUID, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_reimbursements(UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_reimbursements(UUID, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.read_reimbursement_packages(
  p_tenant_id UUID,
  p_package_id UUID,
  p_before UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_reimbursement_packages(
    p_tenant_id, p_package_id, p_before);
$$;
ALTER FUNCTION public.read_reimbursement_packages(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_reimbursement_packages(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_reimbursement_packages(UUID, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.prepare_reimbursement_package(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_obligation_ids UUID[],
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.prepare_reimbursement_package(
    p_tenant_id, p_legal_entity_id, p_obligation_ids, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.prepare_reimbursement_package(UUID, UUID, UUID[], UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prepare_reimbursement_package(UUID, UUID, UUID[], UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_reimbursement_package(UUID, UUID, UUID[], UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.release_reimbursement_package(
  p_tenant_id UUID,
  p_package_id UUID,
  p_handed_to TEXT,
  p_method TEXT,
  p_handed_on DATE,
  p_reference TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.release_reimbursement_package(
    p_tenant_id, p_package_id, p_handed_to, p_method, p_handed_on, p_reference, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.release_reimbursement_package(UUID, UUID, TEXT, TEXT, DATE, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_reimbursement_package(UUID, UUID, TEXT, TEXT, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_reimbursement_package(UUID, UUID, TEXT, TEXT, DATE, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.record_reimbursement_payment(
  p_tenant_id UUID,
  p_kind TEXT,
  p_record_id UUID,
  p_amounts JSONB,
  p_overpaid_minor BIGINT,
  p_happened_on DATE,
  p_reference TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.record_reimbursement_payment(
    p_tenant_id, p_kind, p_record_id, p_amounts, p_overpaid_minor, p_happened_on, p_reference, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.record_reimbursement_payment(UUID, TEXT, UUID, JSONB, BIGINT, DATE, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_reimbursement_payment(UUID, TEXT, UUID, JSONB, BIGINT, DATE, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_reimbursement_payment(UUID, TEXT, UUID, JSONB, BIGINT, DATE, TEXT, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
