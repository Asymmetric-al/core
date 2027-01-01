-- AL-1184 (Phase 21, P21-52, second part): a missionary writes down one expense
-- they paid themselves, saves it and sends it to the reviewer (D10, D13,
-- ADR-0099, ADR-0102). It ends at sent: nobody decides, nothing is owed, and
-- no balance, payment or accounting record changes.
--
-- 1. private.expense_claims: the lasting identity of one expense, and whose it
--    is. private.expense_claim_versions: what the claimant said about it, one
--    appended row for each save. private.expense_claim_items: how a version's
--    amount is divided over support assignments. One item for now; a check
--    keeps the items equal to the version's amount.
-- 2. private.expense_submissions: one version, sent once. It holds the program
--    version that counted on the day of the expense, which decides the rules,
--    and the one that counted on the day it was sent, which decides the
--    reviewer. private.expense_draft_closures: an expense that was never sent
--    and that the claimant put away.
--    No row in any of the five is ever changed or removed. There is no status:
--    whether an expense is a draft follows from its submissions.
-- 3. private.expense_claimant_assignments(tenant, membership): the support
--    assignments a membership may claim for now. It takes both of AL-1137's
--    facts: the person takes part, and the membership has access.
--    private.expense_claim_end(tenant, claim): why an expense can no longer be
--    changed, or null. private.expense_decision(tenant, claim, version): what
--    was decided about a sent version. It is always null here; both readers
--    already show it, so the slice that decides replaces one small function.
-- 4. For missionaries (expenses.submit_own): read_own_expenses,
--    save_expense_claim, submit_expense_claim and close_expense_draft. For
--    staff (expenses.review): read_submitted_expenses. Each is a tenant_guard
--    command with a public wrapper. An expense of another person, of another
--    organization, or that does not exist gets the same answer. So does every
--    call of a person whose organization has no program and who has no expense.
-- 5. authz.assignment_capabilities(uuid), replaced whole: missionaries hold
--    expenses.submit_own, as packages/auth/capabilities/bundles.ts reads.
--
-- Locks, in this order: the tenant and the caller's membership, the caller's
-- support access, the entity's program (shared; saving the setup takes the same
-- lock alone), the expense, the command that saves it, and the reviewer's
-- membership. Never a gift or a Field Account. The foreign keys take SHARE ROW
-- EXCLUSIVE on public.tenants, public.legal_entities, public.parties,
-- private.field_support_assignments, private.expense_program_versions and
-- authz.memberships while the empty tables are created. lock_timeout = '5s'
-- stops rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.expense_claims') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1184-expense-claims.md.
-- Down: rollback_20270357366850_al1184_expense_claims.sql, which refuses while
-- an expense exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.expense_claims (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claimant_party_id UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT expense_claims_scope_key UNIQUE (tenant_id, legal_entity_id, id),
  CONSTRAINT expense_claims_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT expense_claims_legal_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT expense_claims_claimant_same_tenant_fk
    FOREIGN KEY (tenant_id, claimant_party_id)
    REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.expense_claims OWNER TO postgres;
ALTER TABLE private.expense_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_claims FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_claims
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_claims TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_claims
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_claims_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_claims
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_claims
  ENABLE ALWAYS TRIGGER expense_claims_no_mutate;

CREATE TRIGGER expense_claims_no_truncate
  BEFORE TRUNCATE ON private.expense_claims
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_claims
  ENABLE ALWAYS TRIGGER expense_claims_no_truncate;

COMMENT ON TABLE private.expense_claims IS
  'One expense a person paid themselves, and whose it is. What it says is in private.expense_claim_versions (AL-1184).';

CREATE TRIGGER import_person_touch_claimant_party_id
  AFTER INSERT OR DELETE OR UPDATE OF claimant_party_id ON private.expense_claims
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('party', 'claimant_party_id', 'refuse');

CREATE INDEX expense_claims_claimant_newest_idx
  ON private.expense_claims (tenant_id, claimant_party_id, recorded_at DESC, id DESC);

CREATE TABLE private.expense_claim_versions (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claim_id UUID NOT NULL,
  version BIGINT NOT NULL
    CONSTRAINT expense_claim_versions_version_check CHECK (version >= 1),
  incurred_on DATE NOT NULL
    CONSTRAINT expense_claim_versions_incurred_on_check CHECK (incurred_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  merchant TEXT NOT NULL
    CONSTRAINT expense_claim_versions_merchant_check
    CHECK (pg_catalog.char_length(merchant) BETWEEN 1 AND 200 AND merchant !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  business_purpose TEXT NOT NULL
    CONSTRAINT expense_claim_versions_business_purpose_check
    CHECK (pg_catalog.char_length(business_purpose) BETWEEN 1 AND 500 AND business_purpose !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  currency TEXT NOT NULL
    CONSTRAINT expense_claim_versions_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  amount_minor BIGINT NOT NULL
    CONSTRAINT expense_claim_versions_amount_minor_check CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  paid_by TEXT NOT NULL
    CONSTRAINT expense_claim_versions_paid_by_check CHECK (paid_by = 'claimant'),
  relationship TEXT NOT NULL
    CONSTRAINT expense_claim_versions_relationship_check CHECK (relationship = 'unresolved'),
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, claim_id, version),
  CONSTRAINT expense_claim_versions_scope_key UNIQUE (tenant_id, legal_entity_id, claim_id, version),
  CONSTRAINT expense_claim_versions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT expense_claim_versions_claim_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, claim_id)
    REFERENCES private.expense_claims (tenant_id, legal_entity_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.expense_claim_versions OWNER TO postgres;
ALTER TABLE private.expense_claim_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_claim_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_claim_versions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_claim_versions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_claim_versions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_claim_versions_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_claim_versions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_claim_versions
  ENABLE ALWAYS TRIGGER expense_claim_versions_no_mutate;

CREATE TRIGGER expense_claim_versions_no_truncate
  BEFORE TRUNCATE ON private.expense_claim_versions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_claim_versions
  ENABLE ALWAYS TRIGGER expense_claim_versions_no_truncate;

COMMENT ON TABLE private.expense_claim_versions IS
  'What a claimant said about one expense at one time. Every save appends a version. The working relationship stays unresolved until Core has a source for it (AL-1184).';

CREATE TABLE private.expense_claim_items (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claim_id UUID NOT NULL,
  version BIGINT NOT NULL,
  item INTEGER NOT NULL
    CONSTRAINT expense_claim_items_item_check CHECK (item = 1),
  support_assignment_id UUID NOT NULL,
  amount_minor BIGINT NOT NULL
    CONSTRAINT expense_claim_items_amount_minor_check CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (tenant_id, claim_id, version, item),
  CONSTRAINT expense_claim_items_version_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, claim_id, version)
    REFERENCES private.expense_claim_versions (tenant_id, legal_entity_id, claim_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT expense_claim_items_support_assignment_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id)
    REFERENCES private.field_support_assignments (tenant_id, legal_entity_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.expense_claim_items OWNER TO postgres;
ALTER TABLE private.expense_claim_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_claim_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_claim_items
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_claim_items TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_claim_items
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_claim_items_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_claim_items
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_claim_items
  ENABLE ALWAYS TRIGGER expense_claim_items_no_mutate;

CREATE TRIGGER expense_claim_items_no_truncate
  BEFORE TRUNCATE ON private.expense_claim_items
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_claim_items
  ENABLE ALWAYS TRIGGER expense_claim_items_no_truncate;

COMMENT ON TABLE private.expense_claim_items IS
  'How the amount of one version of an expense is divided over support assignments. The items always add up to the version. One item for now (AL-1184).';

CREATE INDEX expense_claim_items_support_assignment_idx
  ON private.expense_claim_items (tenant_id, legal_entity_id, support_assignment_id);

CREATE FUNCTION private.check_expense_claim_items()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (
    SELECT pg_catalog.sum(i.amount_minor::NUMERIC) = v.amount_minor
      FROM private.expense_claim_versions AS v
      LEFT JOIN private.expense_claim_items AS i
        ON i.tenant_id = v.tenant_id
       AND i.claim_id = v.claim_id
       AND i.version = v.version
     WHERE v.tenant_id = NEW.tenant_id
       AND v.claim_id = NEW.claim_id
       AND v.version = NEW.version
     GROUP BY v.amount_minor
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'expense_claim_items_do_not_add_up'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.check_expense_claim_items() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_expense_claim_items()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_expense_claim_items() IS
  'Refuses a version of an expense whose items do not add up to its amount. A version and its items are therefore written in one statement (AL-1184).';

CREATE CONSTRAINT TRIGGER expense_claim_versions_items
  AFTER INSERT ON private.expense_claim_versions
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_expense_claim_items();
ALTER TABLE private.expense_claim_versions
  ENABLE ALWAYS TRIGGER expense_claim_versions_items;

CREATE CONSTRAINT TRIGGER expense_claim_items_add_up
  AFTER INSERT ON private.expense_claim_items
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_expense_claim_items();
ALTER TABLE private.expense_claim_items
  ENABLE ALWAYS TRIGGER expense_claim_items_add_up;

CREATE TABLE private.expense_submissions (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claim_id UUID NOT NULL,
  version BIGINT NOT NULL,
  policy_version BIGINT NOT NULL,
  route_version BIGINT NOT NULL,
  reviewer_assignment_id UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT expense_submissions_version_key UNIQUE (tenant_id, claim_id, version),
  CONSTRAINT expense_submissions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT expense_submissions_version_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, claim_id, version)
    REFERENCES private.expense_claim_versions (tenant_id, legal_entity_id, claim_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT expense_submissions_policy_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, policy_version)
    REFERENCES private.expense_program_versions (tenant_id, legal_entity_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT expense_submissions_route_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, route_version)
    REFERENCES private.expense_program_versions (tenant_id, legal_entity_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT expense_submissions_reviewer_same_tenant_fk
    FOREIGN KEY (tenant_id, reviewer_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.expense_submissions OWNER TO postgres;
ALTER TABLE private.expense_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_submissions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_submissions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_submissions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_submissions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_submissions_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_submissions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_submissions
  ENABLE ALWAYS TRIGGER expense_submissions_no_mutate;

CREATE TRIGGER expense_submissions_no_truncate
  BEFORE TRUNCATE ON private.expense_submissions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_submissions
  ENABLE ALWAYS TRIGGER expense_submissions_no_truncate;

COMMENT ON TABLE private.expense_submissions IS
  'One version of an expense, sent once to one reviewer. policy_version is the program version of the day of the expense and gives the rules; route_version is that of the day it was sent and gives the reviewer (AL-1184).';

CREATE INDEX expense_submissions_newest_idx
  ON private.expense_submissions (tenant_id, recorded_at DESC, id DESC);
CREATE INDEX expense_submissions_reviewer_idx
  ON private.expense_submissions (tenant_id, reviewer_assignment_id);
CREATE INDEX expense_submissions_policy_idx
  ON private.expense_submissions (tenant_id, legal_entity_id, policy_version);
CREATE INDEX expense_submissions_route_idx
  ON private.expense_submissions (tenant_id, legal_entity_id, route_version);

CREATE TABLE private.expense_draft_closures (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  claim_id UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, claim_id),
  CONSTRAINT expense_draft_closures_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT expense_draft_closures_claim_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, claim_id)
    REFERENCES private.expense_claims (tenant_id, legal_entity_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.expense_draft_closures OWNER TO postgres;
ALTER TABLE private.expense_draft_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_draft_closures FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_draft_closures
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_draft_closures TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_draft_closures
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_draft_closures_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_draft_closures
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_draft_closures
  ENABLE ALWAYS TRIGGER expense_draft_closures_no_mutate;

CREATE TRIGGER expense_draft_closures_no_truncate
  BEFORE TRUNCATE ON private.expense_draft_closures
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_draft_closures
  ENABLE ALWAYS TRIGGER expense_draft_closures_no_truncate;

COMMENT ON TABLE private.expense_draft_closures IS
  'That a claimant put away an expense they never sent. The expense itself stays (AL-1184).';

CREATE FUNCTION private.expense_claimant_assignments(p_tenant_id UUID, p_membership_id UUID)
RETURNS TABLE (support_assignment_id UUID, legal_entity_id UUID, party_id UUID)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT DISTINCT p.support_assignment_id, p.legal_entity_id, p.party_id
    FROM authz.memberships AS m
    JOIN public.account_links AS own
      ON own.tenant_id = m.tenant_id
     AND own.user_id = m.user_id
    JOIN private.field_support_participants AS p
      ON p.tenant_id = own.tenant_id
     AND p.party_id = own.party_id
    LEFT JOIN LATERAL private.field_support_effective_end(p.id) AS e ON TRUE
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_membership_id
     AND p.support_assignment_id = ANY (authz.assignment_support_assignments(m.id))
     AND p.starts_at <= pg_catalog.clock_timestamp()
     AND (e.ends_at IS NULL OR e.ends_at > pg_catalog.clock_timestamp());
$$;
ALTER FUNCTION private.expense_claimant_assignments(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_claimant_assignments(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_claimant_assignments(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.expense_claimant_assignments(UUID, UUID) IS
  'The support assignments one membership may claim expenses for now, with the person it belongs to: the person takes part in it, and the membership has access to it (AL-1184).';

CREATE FUNCTION private.expense_claim_end(p_tenant_id UUID, p_claim_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN EXISTS (
             SELECT 1
               FROM private.expense_draft_closures AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.claim_id = p_claim_id
           ) THEN 'put_away'
         END;
$$;
ALTER FUNCTION private.expense_claim_end(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_claim_end(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_claim_end(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.expense_claim_end(UUID, UUID) IS
  'Why an expense can no longer be changed or sent, or null. The slice that decides about expenses adds its own reason (AL-1184).';

CREATE FUNCTION private.expense_decision(p_tenant_id UUID, p_claim_id UUID, p_version BIGINT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::JSONB;
$$;
ALTER FUNCTION private.expense_decision(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_decision(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_decision(UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.expense_decision(UUID, UUID, BIGINT) IS
  'What was decided about one sent version of an expense, or null. Nobody can decide yet: the slice that adds the decision replaces this function (AL-1184).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_own_expenses(
  p_tenant_id UUID,
  p_before UUID,
  p_entry_only BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now TIMESTAMPTZ;
  v_choices JSONB;
  v_before TIMESTAMPTZ;
  v_expenses JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.submit_own');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.submit_own');
  PERFORM 1
     FROM authz.assignment_support_grants AS g
    WHERE g.tenant_id = v_ctx.tenant_id
      AND g.membership_id = v_ctx.assignment_id
      AND g.withdrawn_at IS NULL
    ORDER BY g.id
      FOR SHARE;
  v_now := pg_catalog.clock_timestamp();

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'support_assignment_id', s.id,
               'label', s.label,
               'legal_entity_id', s.legal_entity_id,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'currency', program.currency,
               'today', program.today
             )
             ORDER BY s.label, s.id
           ),
           '[]'::JSONB
         )
    INTO v_choices
    FROM private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
    JOIN private.field_support_assignments AS s
      ON s.tenant_id = v_ctx.tenant_id
     AND s.id = mine.support_assignment_id
    JOIN public.legal_entities AS le
      ON le.tenant_id = s.tenant_id
     AND le.id = s.legal_entity_id
    CROSS JOIN LATERAL (
      SELECT (v_now AT TIME ZONE private.expense_program_time_zone(s.tenant_id, s.legal_entity_id))::DATE AS today
    ) AS clock
    JOIN LATERAL (
      SELECT v.currency, clock.today
        FROM private.expense_program_versions AS v
       WHERE v.tenant_id = s.tenant_id
         AND v.legal_entity_id = s.legal_entity_id
         AND v.version = private.expense_program_version_on(s.tenant_id, s.legal_entity_id, clock.today)
         AND v.state = 'on'
    ) AS program ON TRUE;

  IF p_before IS NOT NULL THEN
    SELECT c.recorded_at
      INTO v_before
      FROM private.expense_claims AS c
      JOIN LATERAL (
        SELECT i.support_assignment_id
          FROM private.expense_claim_items AS i
         WHERE i.tenant_id = c.tenant_id
           AND i.claim_id = c.id
           AND i.item = 1
         ORDER BY i.version DESC
         LIMIT 1
      ) AS newest ON TRUE
      JOIN private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
        ON mine.party_id = c.claimant_party_id
       AND mine.support_assignment_id = newest.support_assignment_id
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = p_before;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  WITH allowed AS (
    SELECT mine.support_assignment_id, mine.legal_entity_id, mine.party_id
      FROM private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'claim_id', page.claim_id,
               'version', page.version,
               'support_assignment_id', page.support_assignment_id,
               'label', page.label,
               'legal_entity_id', page.legal_entity_id,
               'legal_entity_name', page.legal_entity_name,
               'incurred_on', page.incurred_on,
               'merchant', page.merchant,
               'business_purpose', page.business_purpose,
               'currency', page.currency,
               'amount_minor', page.amount_minor,
               'day_is_covered', page.day_is_covered,
               'sent_version', page.sent_version,
               'sent_at', page.sent_at,
               'decision', private.expense_decision(v_ctx.tenant_id, page.claim_id, page.sent_version)
             )
             ORDER BY page.recorded_at DESC, page.claim_id DESC
           ),
           '[]'::JSONB
         )
    INTO v_expenses
    FROM (
      SELECT c.id AS claim_id, c.legal_entity_id, c.recorded_at, v.version, i.support_assignment_id, s.label,
             COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name) AS legal_entity_name,
             v.incurred_on, v.merchant, v.business_purpose, v.currency, v.amount_minor,
             EXISTS (
               SELECT 1
                 FROM private.expense_program_versions AS policy
                WHERE policy.tenant_id = c.tenant_id
                  AND policy.legal_entity_id = c.legal_entity_id
                  AND policy.version = private.expense_program_version_on(c.tenant_id, c.legal_entity_id, v.incurred_on)
                  AND policy.state = 'on'
             ) AS day_is_covered,
             sent.version AS sent_version,
             sent.recorded_at AS sent_at
        FROM public.account_links AS own
        JOIN private.expense_claims AS c
          ON c.tenant_id = own.tenant_id
         AND c.claimant_party_id = own.party_id
        JOIN public.legal_entities AS le
          ON le.tenant_id = c.tenant_id
         AND le.id = c.legal_entity_id
        JOIN LATERAL (
          SELECT newest.*
            FROM private.expense_claim_versions AS newest
           WHERE newest.tenant_id = c.tenant_id
             AND newest.legal_entity_id = c.legal_entity_id
             AND newest.claim_id = c.id
           ORDER BY newest.version DESC
           LIMIT 1
        ) AS v ON TRUE
        JOIN private.expense_claim_items AS i
          ON i.tenant_id = v.tenant_id
         AND i.legal_entity_id = v.legal_entity_id
         AND i.claim_id = v.claim_id
         AND i.version = v.version
         AND i.item = 1
        JOIN allowed AS mine
          ON mine.party_id = c.claimant_party_id
         AND mine.legal_entity_id = i.legal_entity_id
         AND mine.support_assignment_id = i.support_assignment_id
        JOIN private.field_support_assignments AS s
          ON s.tenant_id = i.tenant_id
         AND s.legal_entity_id = i.legal_entity_id
         AND s.id = i.support_assignment_id
        LEFT JOIN LATERAL (
          -- Decide access to the actual last submission. Filtering inside the
          -- lookup could make an older, still visible submission take its place.
          SELECT latest.version, latest.recorded_at,
                 EXISTS (
                   SELECT 1
                     FROM private.expense_claim_items AS item
                     JOIN allowed AS access
                       ON access.party_id = c.claimant_party_id
                      AND access.legal_entity_id = item.legal_entity_id
                      AND access.support_assignment_id = item.support_assignment_id
                    WHERE item.tenant_id = latest.tenant_id
                      AND item.legal_entity_id = latest.legal_entity_id
                      AND item.claim_id = latest.claim_id
                      AND item.version = latest.version
                      AND item.item = 1
                 ) AS visible
            FROM private.expense_submissions AS latest
           WHERE latest.tenant_id = c.tenant_id
             AND latest.legal_entity_id = c.legal_entity_id
             AND latest.claim_id = c.id
           ORDER BY latest.version DESC
           LIMIT 1
        ) AS sent ON TRUE
       WHERE own.tenant_id = v_ctx.tenant_id
         AND own.user_id = v_ctx.actor_id
         AND (sent.version IS NULL OR sent.visible)
         AND private.expense_claim_end(c.tenant_id, c.id) IS DISTINCT FROM 'put_away'
         AND (p_before IS NULL OR (c.recorded_at, c.id) < (v_before, p_before))
       ORDER BY c.recorded_at DESC, c.id DESC
       LIMIT CASE WHEN p_entry_only THEN 1 ELSE 51 END
    ) AS page;

  IF v_choices = '[]' AND v_expenses = '[]' AND p_before IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF p_entry_only THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'offered');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'choices', v_choices,
    'expenses', CASE
      WHEN pg_catalog.jsonb_array_length(v_expenses) > 50 THEN v_expenses - 50
      ELSE v_expenses
    END,
    'has_more', pg_catalog.jsonb_array_length(v_expenses) > 50,
    'observed_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_own_expenses(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_own_expenses(UUID, UUID, BOOLEAN)
  TO authenticated;

CREATE FUNCTION tenant_guard.save_expense_claim(
  p_tenant_id UUID,
  p_claim_id UUID,
  p_expected_version BIGINT,
  p_support_id UUID,
  p_incurred_on DATE,
  p_merchant TEXT,
  p_business_purpose TEXT,
  p_currency TEXT,
  p_amount_minor BIGINT,
  p_paid_by_claimant BOOLEAN,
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
  v_merchant TEXT;
  v_purpose TEXT;
  v_scope RECORD;
  v_earlier RECORD;
  v_newest BIGINT;
  v_now TIMESTAMPTZ;
  v_today DATE;
  v_currency TEXT;
  v_claim_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.submit_own');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_merchant := pg_catalog.btrim(p_merchant);
  v_purpose := pg_catalog.btrim(p_business_purpose);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_expected_version >= 0 AND (p_expected_version = 0) = (p_claim_id IS NULL)) IS NOT TRUE
     OR p_paid_by_claimant IS NOT TRUE
     OR (p_incurred_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31') IS NOT TRUE
     OR (p_amount_minor BETWEEN 1 AND 9007199254740991) IS NOT TRUE
     OR (p_currency ~ '^[a-z]{3}$') IS NOT TRUE
     OR (pg_catalog.char_length(v_merchant) BETWEEN 1 AND 200 AND v_merchant !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]') IS NOT TRUE
     OR (pg_catalog.char_length(v_purpose) BETWEEN 1 AND 500 AND v_purpose !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'expense_claim_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.submit_own');
  PERFORM 1
     FROM authz.assignment_support_grants AS g
    WHERE g.tenant_id = v_ctx.tenant_id
      AND g.membership_id = v_ctx.assignment_id
      AND g.withdrawn_at IS NULL
    ORDER BY g.id
      FOR SHARE;

  SELECT mine.legal_entity_id, mine.party_id
    INTO v_scope
    FROM private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
   WHERE mine.support_assignment_id = p_support_id;

  IF NOT FOUND OR (p_claim_id IS NOT NULL AND NOT EXISTS (
       SELECT 1
         FROM private.expense_claims AS c
         JOIN LATERAL (
           SELECT i.support_assignment_id
             FROM private.expense_claim_items AS i
            WHERE i.tenant_id = c.tenant_id
              AND i.claim_id = c.id
            ORDER BY i.version DESC
            LIMIT 1
         ) AS so_far ON TRUE
         JOIN private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
           ON mine.support_assignment_id = so_far.support_assignment_id
        WHERE c.tenant_id = v_ctx.tenant_id
          AND c.id = p_claim_id
          AND c.legal_entity_id = v_scope.legal_entity_id
          AND c.claimant_party_id = v_scope.party_id
     )) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'expense_program:' || v_ctx.tenant_id::TEXT || ':' || v_scope.legal_entity_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'expense_claim:' || v_ctx.tenant_id::TEXT || ':' || p_claim_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'expense_claim_command:' || v_ctx.tenant_id::TEXT || ':' || p_command_id::TEXT, 0)
  );

  SELECT v.recorded_by, v.claim_id, v.version, v.incurred_on, v.merchant, v.business_purpose,
         v.currency, v.amount_minor, i.support_assignment_id
    INTO v_earlier
    FROM private.expense_claim_versions AS v
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = v.tenant_id
     AND i.claim_id = v.claim_id
     AND i.version = v.version
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.command_id = p_command_id;

  IF FOUND THEN
    IF v_earlier.recorded_by <> v_ctx.actor_id
       OR v_earlier.version <> p_expected_version + 1
       OR (p_claim_id IS NOT NULL AND v_earlier.claim_id <> p_claim_id)
       OR (v_earlier.incurred_on, v_earlier.merchant, v_earlier.business_purpose, v_earlier.currency,
           v_earlier.amount_minor, v_earlier.support_assignment_id)
          IS DISTINCT FROM
          (p_incurred_on, v_merchant, v_purpose, p_currency, p_amount_minor, p_support_id) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', v_earlier.claim_id, 'version', v_earlier.version);
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_today := (v_now AT TIME ZONE private.expense_program_time_zone(v_ctx.tenant_id, v_scope.legal_entity_id))::DATE;

  SELECT v.currency
    INTO v_currency
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.legal_entity_id = v_scope.legal_entity_id
     AND v.version = private.expense_program_version_on(v_ctx.tenant_id, v_scope.legal_entity_id, v_today)
     AND v.state = 'on';

  IF v_currency IS NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM private.expense_claims AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.claimant_party_id = v_scope.party_id
         AND c.legal_entity_id = v_scope.legal_entity_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'expenses_are_off');
  END IF;

  IF p_claim_id IS NOT NULL THEN
    SELECT pg_catalog.max(v.version)
      INTO v_newest
      FROM private.expense_claim_versions AS v
     WHERE v.tenant_id = v_ctx.tenant_id
       AND v.claim_id = p_claim_id;

    IF v_newest <> p_expected_version
       OR private.expense_claim_end(v_ctx.tenant_id, p_claim_id) IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    END IF;
  END IF;

  IF p_incurred_on > v_today THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'day_is_ahead');
  ELSIF p_currency <> v_currency THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'other_currency');
  END IF;

  IF p_claim_id IS NULL THEN
    INSERT INTO private.expense_claims (
      tenant_id, legal_entity_id, claimant_party_id,
      recorded_at, recorded_by, recorded_by_assignment_id, command_id
    )
    VALUES (
      v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.party_id,
      v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    )
    RETURNING id INTO v_claim_id;
  ELSE
    v_claim_id := p_claim_id;
  END IF;

  WITH saved AS (
    INSERT INTO private.expense_claim_versions (
      tenant_id, legal_entity_id, claim_id, version, incurred_on, merchant, business_purpose,
      currency, amount_minor, paid_by, relationship,
      recorded_at, recorded_by, recorded_by_assignment_id, command_id
    )
    VALUES (
      v_ctx.tenant_id, v_scope.legal_entity_id, v_claim_id, p_expected_version + 1, p_incurred_on,
      v_merchant, v_purpose, p_currency, p_amount_minor, 'claimant', 'unresolved',
      v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    )
    RETURNING tenant_id, legal_entity_id, claim_id, version, amount_minor
  )
  INSERT INTO private.expense_claim_items (
    tenant_id, legal_entity_id, claim_id, version, item, support_assignment_id, amount_minor
  )
  SELECT saved.tenant_id, saved.legal_entity_id, saved.claim_id, saved.version, 1, p_support_id, saved.amount_minor
    FROM saved;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'expense_claim_saved', 'expense_claim', v_claim_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_scope.legal_entity_id,
      'support_assignment_id', p_support_id,
      'version', p_expected_version + 1,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'claim_id', v_claim_id, 'version', p_expected_version + 1);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.submit_expense_claim(
  p_tenant_id UUID,
  p_claim_id UUID,
  p_expected_version BIGINT,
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
  v_entity_id UUID;
  v_newest RECORD;
  v_earlier RECORD;
  v_now TIMESTAMPTZ;
  v_today DATE;
  v_policy_version BIGINT;
  v_route private.expense_program_versions;
  v_submission_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.submit_own');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_expected_version >= 1) IS NOT TRUE THEN
    RAISE EXCEPTION 'expense_claim_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.submit_own');
  PERFORM 1
     FROM authz.assignment_support_grants AS g
    WHERE g.tenant_id = v_ctx.tenant_id
      AND g.membership_id = v_ctx.assignment_id
      AND g.withdrawn_at IS NULL
    ORDER BY g.id
      FOR SHARE;

  SELECT c.legal_entity_id
    INTO v_entity_id
    FROM private.expense_claims AS c
    JOIN public.account_links AS own
      ON own.tenant_id = c.tenant_id
     AND own.party_id = c.claimant_party_id
     AND own.user_id = v_ctx.actor_id
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_claim_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'expense_program:' || v_ctx.tenant_id::TEXT || ':' || v_entity_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'expense_claim:' || v_ctx.tenant_id::TEXT || ':' || p_claim_id::TEXT, 0)
  );

  SELECT v.version, v.incurred_on, v.currency, i.support_assignment_id
    INTO v_newest
    FROM private.expense_claim_versions AS v
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = v.tenant_id
     AND i.claim_id = v.claim_id
     AND i.version = v.version
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.claim_id = p_claim_id
   ORDER BY v.version DESC
   LIMIT 1;

  IF NOT EXISTS (
    SELECT 1
      FROM private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
     WHERE mine.support_assignment_id = v_newest.support_assignment_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.id, s.recorded_by, s.claim_id, s.version
    INTO v_earlier
    FROM private.expense_submissions AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.command_id = p_command_id;

  IF FOUND AND (v_earlier.recorded_by, v_earlier.claim_id, v_earlier.version)
               IS DISTINCT FROM (v_ctx.actor_id, p_claim_id, p_expected_version) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  -- A version is sent once. Sending it again, from another tab or after a lost
  -- answer, ends in the same submission.
  SELECT s.id
    INTO v_submission_id
    FROM private.expense_submissions AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.claim_id = p_claim_id
     AND s.version = p_expected_version;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', p_claim_id, 'version', p_expected_version,
      'submission_id', v_submission_id);
  END IF;

  IF v_newest.version <> p_expected_version
     OR private.expense_claim_end(v_ctx.tenant_id, p_claim_id) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_today := (v_now AT TIME ZONE private.expense_program_time_zone(v_ctx.tenant_id, v_entity_id))::DATE;

  SELECT * INTO v_route
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.legal_entity_id = v_entity_id
     AND v.version = private.expense_program_version_on(v_ctx.tenant_id, v_entity_id, v_today)
     AND v.state = 'on';

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'expenses_are_off');
  ELSIF v_newest.currency <> v_route.currency THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'other_currency');
  END IF;

  SELECT v.version
    INTO v_policy_version
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.legal_entity_id = v_entity_id
     AND v.version = private.expense_program_version_on(v_ctx.tenant_id, v_entity_id, v_newest.incurred_on)
     AND v.state = 'on';

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'day_is_not_covered');
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND m.id = v_route.reviewer_assignment_id
      FOR SHARE;

  IF private.expense_reviewer_problem(v_ctx.tenant_id, v_entity_id, v_route.reviewer_assignment_id) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'nobody_can_review');
  END IF;

  INSERT INTO private.expense_submissions (
    tenant_id, legal_entity_id, claim_id, version, policy_version, route_version,
    reviewer_assignment_id, recorded_at, recorded_by, recorded_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity_id, p_claim_id, p_expected_version, v_policy_version, v_route.version,
    v_route.reviewer_assignment_id, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  ON CONFLICT ON CONSTRAINT expense_submissions_command_key DO NOTHING
  RETURNING id INTO v_submission_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'expense_claim_sent', 'expense_claim', p_claim_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_entity_id,
      'version', p_expected_version,
      'submission_id', v_submission_id,
      'policy_version', v_policy_version,
      'route_version', v_route.version,
      'reviewer_assignment_id', v_route.reviewer_assignment_id,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'claim_id', p_claim_id, 'version', p_expected_version,
    'submission_id', v_submission_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.close_expense_draft(
  p_tenant_id UUID,
  p_claim_id UUID,
  p_expected_version BIGINT,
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
  v_entity_id UUID;
  v_newest RECORD;
  v_earlier RECORD;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.submit_own');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_expected_version >= 1) IS NOT TRUE THEN
    RAISE EXCEPTION 'expense_claim_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.submit_own');
  PERFORM 1
     FROM authz.assignment_support_grants AS g
    WHERE g.tenant_id = v_ctx.tenant_id
      AND g.membership_id = v_ctx.assignment_id
      AND g.withdrawn_at IS NULL
    ORDER BY g.id
      FOR SHARE;

  SELECT c.legal_entity_id
    INTO v_entity_id
    FROM private.expense_claims AS c
    JOIN public.account_links AS own
      ON own.tenant_id = c.tenant_id
     AND own.party_id = c.claimant_party_id
     AND own.user_id = v_ctx.actor_id
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_claim_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'expense_claim:' || v_ctx.tenant_id::TEXT || ':' || p_claim_id::TEXT, 0)
  );

  SELECT v.version, v.incurred_on, i.support_assignment_id
    INTO v_newest
    FROM private.expense_claim_versions AS v
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = v.tenant_id
     AND i.claim_id = v.claim_id
     AND i.version = v.version
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.claim_id = p_claim_id
   ORDER BY v.version DESC
   LIMIT 1;

  IF NOT EXISTS (
    SELECT 1
      FROM private.expense_claimant_assignments(v_ctx.tenant_id, v_ctx.assignment_id) AS mine
     WHERE mine.support_assignment_id = v_newest.support_assignment_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT d.claim_id, d.command_id
    INTO v_earlier
    FROM private.expense_draft_closures AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND (d.command_id = p_command_id OR d.claim_id = p_claim_id)
   ORDER BY d.command_id = p_command_id DESC
   LIMIT 1;

  IF FOUND THEN
    IF v_earlier.claim_id <> p_claim_id THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'claim_id', p_claim_id, 'version', v_newest.version);
  END IF;

  IF v_newest.version <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.expense_submissions AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.claim_id = p_claim_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'already_sent');
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.expense_draft_closures (
    tenant_id, legal_entity_id, claim_id,
    recorded_at, recorded_by, recorded_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity_id, p_claim_id,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  ON CONFLICT ON CONSTRAINT expense_draft_closures_command_key DO NOTHING;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'expense_draft_put_away', 'expense_claim', p_claim_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_entity_id,
      'version', p_expected_version,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'claim_id', p_claim_id, 'version', p_expected_version);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_submitted_expenses(p_tenant_id UUID, p_before UUID)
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
  v_expenses JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.review');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.review');
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_before IS NOT NULL THEN
    SELECT s.recorded_at
      INTO v_before
      FROM private.expense_submissions AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.legal_entity_id = ANY (v_allowed)
       AND s.id = p_before;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'submission_id', page.id,
               'claim_id', page.claim_id,
               'version', page.version,
               'claimant', CASE
                 WHEN pa.security_level IN ('standard', 'sensitive')
                   THEN COALESCE(NULLIF(pg_catalog.btrim(pa.display_name), ''), 'Name not set')
                 ELSE COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
               END,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'label', support.label,
               'incurred_on', v.incurred_on,
               'merchant', v.merchant,
               'business_purpose', v.business_purpose,
               'currency', v.currency,
               'amount_minor', v.amount_minor,
               'relationship', v.relationship,
               'sent_at', page.recorded_at,
               'replaces_earlier', EXISTS (
                 SELECT 1
                   FROM private.expense_submissions AS earlier
                  WHERE earlier.tenant_id = page.tenant_id
                    AND earlier.claim_id = page.claim_id
                    AND earlier.version < page.version
               ),
               'changed_since', EXISTS (
                 SELECT 1
                   FROM private.expense_claim_versions AS later
                  WHERE later.tenant_id = page.tenant_id
                    AND later.claim_id = page.claim_id
                    AND later.version > page.version
               ),
               'reviewer', pg_catalog.jsonb_build_object(
                 'is_you', page.reviewer_assignment_id = v_ctx.assignment_id,
                 'name', CASE
                   WHEN rp.security_level NOT IN ('standard', 'sensitive')
                     THEN COALESCE(NULLIF(pg_catalog.btrim(rp.public_alias), ''), 'Name withheld')
                   ELSE COALESCE(
                     NULLIF(private.profile_display_name(rm.user_id), rm.user_id::TEXT), 'Name not set')
                 END,
                 'problem', CASE
                   WHEN EXISTS (
                     SELECT 1
                       FROM public.account_links AS own
                      WHERE own.tenant_id = rm.tenant_id
                        AND own.user_id = ANY (private.person_logins(rm.user_id))
                        AND own.party_id = c.claimant_party_id
                   ) THEN 'own_expense'
                   ELSE private.expense_reviewer_problem(page.tenant_id, page.legal_entity_id, page.reviewer_assignment_id)
                 END
               ),
               'decision', private.expense_decision(page.tenant_id, page.claim_id, page.version)
             )
             ORDER BY page.recorded_at DESC, page.id DESC
           ),
           '[]'::JSONB
         )
    INTO v_expenses
    FROM (
      SELECT s.*
        FROM private.expense_submissions AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.legal_entity_id = ANY (v_allowed)
         AND NOT EXISTS (
           SELECT 1
             FROM private.expense_submissions AS later
            WHERE later.tenant_id = s.tenant_id
              AND later.claim_id = s.claim_id
              AND later.version > s.version
         )
         AND (p_before IS NULL OR (s.recorded_at, s.id) < (v_before, p_before))
       ORDER BY s.recorded_at DESC, s.id DESC
       LIMIT 51
    ) AS page
    JOIN private.expense_claims AS c
      ON c.tenant_id = page.tenant_id
     AND c.id = page.claim_id
    JOIN public.parties AS pa
      ON pa.tenant_id = c.tenant_id
     AND pa.id = c.claimant_party_id
    JOIN public.legal_entities AS le
      ON le.tenant_id = page.tenant_id
     AND le.id = page.legal_entity_id
    JOIN private.expense_claim_versions AS v
      ON v.tenant_id = page.tenant_id
     AND v.claim_id = page.claim_id
     AND v.version = page.version
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = v.tenant_id
     AND i.claim_id = v.claim_id
     AND i.version = v.version
     AND i.item = 1
    JOIN private.field_support_assignments AS support
      ON support.tenant_id = i.tenant_id
     AND support.id = i.support_assignment_id
    JOIN authz.memberships AS rm
      ON rm.tenant_id = page.tenant_id
     AND rm.id = page.reviewer_assignment_id
    LEFT JOIN LATERAL (
      SELECT record.security_level, record.public_alias
        FROM public.account_links AS al
        JOIN public.parties AS record
          ON record.tenant_id = al.tenant_id
         AND record.id = al.party_id
       WHERE al.tenant_id = rm.tenant_id
         AND al.user_id = ANY (private.person_logins(rm.user_id))
       ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
       LIMIT 1
    ) AS rp ON TRUE;

  IF v_expenses = '[]' AND p_before IS NULL AND NOT EXISTS (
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
    'expenses', CASE
      WHEN pg_catalog.jsonb_array_length(v_expenses) > 50 THEN v_expenses - 50
      ELSE v_expenses
    END,
    'has_more', pg_catalog.jsonb_array_length(v_expenses) > 50,
    'observed_at', pg_catalog.clock_timestamp()
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_submitted_expenses(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_submitted_expenses(UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_own_expenses(
  p_tenant_id UUID,
  p_before UUID,
  p_entry_only BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_own_expenses(p_tenant_id, p_before, p_entry_only);
$$;

ALTER FUNCTION public.read_own_expenses(UUID, UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_own_expenses(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_own_expenses(UUID, UUID, BOOLEAN)
  TO authenticated;

CREATE FUNCTION public.save_expense_claim(
  p_tenant_id UUID,
  p_claim_id UUID,
  p_expected_version BIGINT,
  p_support_id UUID,
  p_incurred_on DATE,
  p_merchant TEXT,
  p_business_purpose TEXT,
  p_currency TEXT,
  p_amount_minor BIGINT,
  p_paid_by_claimant BOOLEAN,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_expense_claim(
    p_tenant_id, p_claim_id, p_expected_version, p_support_id,
    p_incurred_on, p_merchant, p_business_purpose, p_currency,
    p_amount_minor, p_paid_by_claimant, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.submit_expense_claim(
  p_tenant_id UUID,
  p_claim_id UUID,
  p_expected_version BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.submit_expense_claim(
    p_tenant_id, p_claim_id, p_expected_version, p_command_id,
    p_correlation_id
  );
$$;

ALTER FUNCTION public.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.close_expense_draft(
  p_tenant_id UUID,
  p_claim_id UUID,
  p_expected_version BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.close_expense_draft(
    p_tenant_id, p_claim_id, p_expected_version, p_command_id,
    p_correlation_id
  );
$$;

ALTER FUNCTION public.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.read_submitted_expenses(
  p_tenant_id UUID,
  p_before UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_submitted_expenses(p_tenant_id, p_before);
$$;

ALTER FUNCTION public.read_submitted_expenses(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_submitted_expenses(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_submitted_expenses(UUID, UUID)
  TO authenticated;

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure('authz.assignment_capabilities(uuid)')
       AND pg_catalog.md5(p.prosrc) = '7cc7bc50a3f1a32965cc3ed2b538c242'
       AND p.proowner = 'postgres'::pg_catalog.regrole
       AND pg_catalog.cardinality(p.proacl) = 2
       AND p.proacl @> ARRAY['postgres=X/postgres', 'tenant_guard=X/postgres']::pg_catalog.aclitem[]
  ) THEN
    RAISE EXCEPTION 'Unexpected definition, owner or grants for authz.assignment_capabilities(uuid)';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners and missionary_support.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners'),
      ('member:missionary', 'missionary_support')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'contributions.approve_corrections'),
      ('staff_finance', 'contributions.run_refunds'),
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'accounting.adjust_closed_periods'),
      ('staff_finance', 'accounting.release'),
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),
      ('staff_finance', 'field_accounts.manage_people'),
      ('staff_finance', 'field_accounts.manage_publication'),
      ('staff_finance', 'expenses.manage_program'),
      ('staff_finance', 'expenses.activate_program'),
      ('staff_finance', 'expenses.assign_reviewer'),
      ('staff_finance', 'expenses.cancel_program'),
      ('staff_finance', 'expenses.review'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'accounting.view'),
      ('tenant_administration', 'accounting.manage_setup'),
      ('tenant_administration', 'accounting.confirm_policy'),
      ('tenant_administration', 'accounting.adjust_closed_periods'),
      ('tenant_administration', 'accounting.open_closed_periods'),
      ('tenant_administration', 'accounting.release'),
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'workspace_resources.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

      ('missionary_partners', 'partners.add'),

      ('missionary_support', 'field_accounts.view_own'),
      ('missionary_support', 'expenses.submit_own')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2910 leaves eve.manage with no holder; AL-2681 retires '
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, AL-1136 adds '
  'field_accounts.view_assignments and field_accounts.manage_assignments to the '
  'same two, AL-2145 adds workspace_resources.manage to tenant administrators, '
  'AL-3702 adds accounting.adjust_closed_periods to finance staff and '
  'tenant administrators and accounting.open_closed_periods to tenant '
  'administrators, AL-1063 adds accounting.release to finance staff and '
  'tenant administrators, and AL-1137 adds field_accounts.manage_people to '
  'finance staff and field_accounts.view_own to missionaries). AL-2983 adds contributions.run_refunds and '
  'contributions.approve_corrections to the starter Finance role. AL-1184 adds '
  'expenses.manage_program, expenses.activate_program, expenses.assign_reviewer, '
  'expenses.cancel_program and expenses.review to finance staff. AL-1161 adds '
  'field_accounts.manage_publication to finance staff. AL-1184 adds '
  'expenses.submit_own to missionaries.';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
