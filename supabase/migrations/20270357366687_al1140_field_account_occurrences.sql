-- AL-1140 and AL-1143 (Phase 21, P21-08 and P21-11): one balanced occurrence
-- under the Field Accounts, and the zero assessment every Legal Entity starts
-- with. Nothing writes an occurrence yet, and nothing shows a balance.
--
-- 1. private.field_account_occurrences: one append-only row for each thing that
--    happened to a posted gift (D11, ADR-0100). The balance of a Field Account is
--    the sum of its entries. It is stored nowhere. The kinds are a closed list; a
--    later family adds its own, and there is none for "other".
-- 2. private.field_account_entries: signed whole minor units, on two sides. A plus
--    on the account side raises the balance. The control side is what the
--    organization holds against it. Whoever appends writes both: a control entry
--    is a row of its own and never the account side with its sign turned.
-- 3. private.field_account_coverage: which facts of Giving an occurrence counts, a
--    posted line, an entry or a successor. A fact counts once for each line. The
--    line is in the key because an old entry can name none and change several.
-- 4. The foreign keys keep an occurrence, its gift, its lines and its accounts in one
--    Tenant, Legal Entity and currency, and its assessment policy, which has no
--    currency, in one Tenant and Legal Entity.
--    private.field_accounts gets the unique key they need.
-- 5. private.check_field_account_occurrence(...) refuses an occurrence without both
--    sides, with entries that do not add up to zero, without coverage, or that
--    changes a line whose own amount was never counted. Coverage is conserving too:
--    the entries for a line equal the facts named for it, so no fact is used up
--    without its money. Check each affected occurrence once at the end of the
--    statement writing entries and when its header constraint comes due. An early
--    constraint check inside a writable CTE cannot miss a later addition in that
--    statement. The append's caller can catch a refusal before returning to Giving.
--    private.field_account_occurrence_closed() refuses any later statement.
-- 6. private.append_field_account_occurrence(...) is the one way in. Nobody but its
--    owner may call it, and no role may read or write the three tables.
-- 7. private.field_account_assessment_policies: the administrative assessment of a
--    Legal Entity, one appended version each (D3, ADR-0092). Version 1 says that
--    there is none. tenant_guard.create_field_support_assignment, replaced whole
--    from 20270357270000, writes it with the first confirmed currency, and this
--    file adds it for the entities that have one. Both paths derive the first
--    policy ID from the legal entity's primary key so the currency confirmation
--    audit still points to it after rollback and reapplication.
--    A missing policy or unsupported method stops the append.
-- 8. private.field_accounts_started_at(...): the cutover instant and frozen
--    business zone for an entity and currency. It answers NULL until the
--    Operational Cutover (D17, #1221) replaces it. Nothing else decides this.
-- 9. private.accounting_earlier_activity(...), replaced whole from 20270357366130,
--    also finds occurrences (field_accounts). So an entity with Field Account
--    activity can't open its books from nothing, and the words 'field_accounts',
--    'none' in private.native_books_opening(...) are true whenever they are written.
--    The accounting side reads Field Accounts here, never the other way round.
--
-- Expand only: no existing row changes. No row of the four tables is ever changed
-- or removed.
--
-- Locks. SHARE ROW EXCLUSIVE on private.field_account_default_currencies, so that no
-- currency is confirmed between the new function and the policies this file adds; then
-- ACCESS EXCLUSIVE on private.field_accounts while its key is built, in the order in
-- which the command writes them. The foreign keys take SHARE ROW EXCLUSIVE on
-- public.tenants, public.legal_entities, public.posted_gifts and
-- public.posted_gift_lines while the tables are empty. lock_timeout = '5s' stops
-- rather than queue behind traffic. A command that was already running and waited for
-- this file still ends with its old text. Its entity then has no policy, and an append
-- for it stops. This finds such entities:
--   SELECT c.tenant_id, c.legal_entity_id
--     FROM private.field_account_default_currencies AS c
--    WHERE c.version = 1 AND NOT EXISTS (
--      SELECT 1 FROM private.field_account_assessment_policies AS p
--       WHERE p.tenant_id = c.tenant_id AND p.legal_entity_id = c.legal_entity_id);
-- and this repairs them:
--   INSERT INTO private.field_account_assessment_policies (
--     id, tenant_id, legal_entity_id, version, method, effective_from, command_id)
--   SELECT pg_catalog.md5(c.legal_entity_id::TEXT || ':field_account_assessment:1')::UUID,
--          c.tenant_id, c.legal_entity_id, 1, 'no_assessment', c.effective_from, c.command_id
--     FROM private.field_account_default_currencies AS c
--    WHERE c.version = 1 AND NOT EXISTS (
--      SELECT 1 FROM private.field_account_assessment_policies AS p
--       WHERE p.tenant_id = c.tenant_id AND p.legal_entity_id = c.legal_entity_id);
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.field_account_occurrences') IS NOT NULL;
-- Down: rollback_20270357366687_al1140_field_account_occurrences.sql, which refuses
-- while an occurrence or a second policy version exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_assessment_policies (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  version BIGINT NOT NULL
    CONSTRAINT field_account_assessment_policies_version_check CHECK (version >= 1),
  method TEXT NOT NULL
    CONSTRAINT field_account_assessment_policies_method_check CHECK (method = 'no_assessment'),
  effective_from TIMESTAMPTZ NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT field_account_assessment_policies_version_key
    UNIQUE (tenant_id, legal_entity_id, version),
  CONSTRAINT field_account_assessment_policies_scope_key
    UNIQUE (tenant_id, legal_entity_id, id),
  CONSTRAINT field_account_assessment_policies_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_account_assessment_policies_legal_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_account_assessment_policies OWNER TO postgres;
ALTER TABLE private.field_account_assessment_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_assessment_policies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_assessment_policies
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_assessment_policies TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_account_assessment_policies
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.field_account_assessment_policies IS
  'The administrative assessment of a Legal Entity, one appended row per version. Version 1 says that there is none. An entity with a confirmed currency has a row; a missing one is a fault and never means zero (AL-1143).';

LOCK TABLE private.field_account_default_currencies IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE private.field_accounts
  ADD CONSTRAINT field_accounts_scope_key UNIQUE (tenant_id, legal_entity_id, currency, id);

CREATE TABLE private.field_account_occurrences (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  kind TEXT NOT NULL
    CONSTRAINT field_account_occurrences_kind_check CHECK (
      kind IN ('gift', 'gift_reversal', 'gift_reinstated', 'gift_correction', 'gift_moved')
    ),
  posted_gift_id UUID NOT NULL,
  occurred_on DATE NOT NULL
    CONSTRAINT field_account_occurrences_occurred_on_check CHECK (pg_catalog.isfinite(occurred_on)),
  recorded_at TIMESTAMPTZ NOT NULL,
  written_in XID8 NOT NULL DEFAULT pg_catalog.pg_current_xact_id(),
  assessment_policy_id UUID NOT NULL,
  CONSTRAINT field_account_occurrences_scope_key
    UNIQUE (tenant_id, posted_gift_id, legal_entity_id, currency, id),
  CONSTRAINT field_account_occurrences_gift_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gifts (tenant_id, id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_occurrences_assessment_policy_fk
    FOREIGN KEY (tenant_id, legal_entity_id, assessment_policy_id)
    REFERENCES private.field_account_assessment_policies (tenant_id, legal_entity_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX field_account_occurrences_entity_date_idx
  ON private.field_account_occurrences (tenant_id, legal_entity_id, occurred_on);

COMMENT ON TABLE private.field_account_occurrences IS
  'What happened to the support of a posted gift, append-only. Its entries say what it did to the Field Accounts, and its coverage which facts of Giving it counts. Written only by private.append_field_account_occurrence (AL-1140).';

CREATE TABLE private.field_account_entries (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  occurrence_id UUID NOT NULL,
  posted_gift_id UUID NOT NULL,
  posted_gift_line_id UUID NOT NULL,
  side TEXT NOT NULL
    CONSTRAINT field_account_entries_side_check CHECK (side IN ('account', 'control')),
  field_account_id UUID,
  amount_minor BIGINT NOT NULL
    CONSTRAINT field_account_entries_amount_check CHECK (amount_minor <> 0),
  CONSTRAINT field_account_entries_account_check CHECK (
    (side = 'control') = (field_account_id IS NULL)
  ),
  CONSTRAINT field_account_entries_occurrence_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency, occurrence_id)
    REFERENCES private.field_account_occurrences
      (tenant_id, posted_gift_id, legal_entity_id, currency, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_entries_line_fk
    FOREIGN KEY (tenant_id, posted_gift_line_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gift_lines (tenant_id, id, posted_gift_id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_entries_field_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, field_account_id)
    REFERENCES private.field_accounts (tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT
);

CREATE INDEX field_account_entries_occurrence_idx
  ON private.field_account_entries (tenant_id, occurrence_id);
CREATE INDEX field_account_entries_field_account_idx
  ON private.field_account_entries (tenant_id, field_account_id) INCLUDE (amount_minor)
  WHERE field_account_id IS NOT NULL;

COMMENT ON TABLE private.field_account_entries IS
  'The signed amounts of an occurrence in whole minor units, append-only. On the account side a plus raises the balance of the Field Account. The control side is what the organization holds against it, a row of its own. The balance of an account is the sum of its rows and is stored nowhere (AL-1140).';

CREATE TABLE private.field_account_coverage (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  occurrence_id UUID NOT NULL,
  posted_gift_id UUID NOT NULL,
  posted_gift_line_id UUID NOT NULL,
  source_kind TEXT NOT NULL
    CONSTRAINT field_account_coverage_source_kind_check CHECK (
      source_kind IN ('line', 'entry', 'successor')
    ),
  source_id UUID NOT NULL,
  CONSTRAINT field_account_coverage_once_key
    PRIMARY KEY (tenant_id, source_kind, source_id, posted_gift_line_id),
  CONSTRAINT field_account_coverage_line_check CHECK (
    source_kind <> 'line' OR source_id = posted_gift_line_id
  ),
  CONSTRAINT field_account_coverage_occurrence_fk
    FOREIGN KEY (tenant_id, posted_gift_id, legal_entity_id, currency, occurrence_id)
    REFERENCES private.field_account_occurrences
      (tenant_id, posted_gift_id, legal_entity_id, currency, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_coverage_line_fk
    FOREIGN KEY (tenant_id, posted_gift_line_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gift_lines (tenant_id, id, posted_gift_id, legal_entity_id, currency)
    ON DELETE RESTRICT
);

CREATE INDEX field_account_coverage_occurrence_idx
  ON private.field_account_coverage (tenant_id, occurrence_id);

COMMENT ON TABLE private.field_account_coverage IS
  'Which facts of Giving an occurrence counts: a posted line, an entry or a successor, for one line of the gift. The key lets each count once. Append-only (AL-1140).';

ALTER TABLE private.field_account_occurrences OWNER TO postgres;
ALTER TABLE private.field_account_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_occurrences FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_occurrences
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER TABLE private.field_account_entries OWNER TO postgres;
ALTER TABLE private.field_account_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_entries FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_entries
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER TABLE private.field_account_coverage OWNER TO postgres;
ALTER TABLE private.field_account_coverage ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_coverage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_coverage
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.field_account_occurrence_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  -- The append writes coverage first, then all entries in one INSERT. STABLE
  -- sees earlier statements but no rows from the INSERT that fired this trigger.
  IF NOT EXISTS (
    SELECT 1 FROM private.field_account_occurrences AS o
     WHERE o.id = NEW.occurrence_id
       AND o.tenant_id = NEW.tenant_id
       AND o.written_in = pg_catalog.pg_current_xact_id()
  ) OR EXISTS (
    SELECT 1 FROM private.field_account_entries AS e
     WHERE e.tenant_id = NEW.tenant_id AND e.occurrence_id = NEW.occurrence_id
  ) THEN
    RAISE EXCEPTION 'field_account_occurrence_closed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.field_account_occurrence_closed() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_occurrence_closed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.field_account_occurrence_closed() IS
  'Only the transaction that created the occurrence may add coverage and entries. The first statement that writes entries closes it to both (AL-1140).';

CREATE FUNCTION private.check_field_account_occurrence(
  p_tenant_id UUID,
  p_occurrence_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT pg_catalog.sum(e.amount_minor::NUMERIC) = 0
             AND pg_catalog.bool_or(e.side = 'account')
             AND pg_catalog.bool_or(e.side = 'control')
        FROM private.field_account_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.occurrence_id = p_occurrence_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_occurrence_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.field_account_coverage AS c
     WHERE c.tenant_id = p_tenant_id AND c.occurrence_id = p_occurrence_id
  ) THEN
    RAISE EXCEPTION 'field_account_occurrence_uncovered'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.field_account_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.occurrence_id = p_occurrence_id
       AND e.side = 'account'
       AND NOT EXISTS (
         SELECT 1 FROM private.field_account_coverage AS c
          WHERE c.tenant_id = e.tenant_id
            AND c.source_kind = 'line'
            AND c.source_id = e.posted_gift_line_id
            AND c.posted_gift_line_id = e.posted_gift_line_id
       )
  ) THEN
    RAISE EXCEPTION 'field_account_line_uncounted'
      USING ERRCODE = '23514';
  END IF;

  -- A move can net to zero at any size. Match each line's credits and debits
  -- separately to Giving, with opposite signs on the control side.
  -- A successor identifies the change and adds no money.
  IF EXISTS (
    WITH facts AS MATERIALIZED (
      SELECT c.posted_gift_id, c.posted_gift_line_id AS line_id, c.source_id,
             CASE c.source_kind
               WHEN 'line' THEN (
                 SELECT l.amount FROM public.posted_gift_lines AS l
                  WHERE l.tenant_id = c.tenant_id AND l.id = c.source_id
               )
               WHEN 'entry' THEN (
                 SELECT p.amount_delta_cents FROM public.posted_gift_entries AS p
                  WHERE p.tenant_id = c.tenant_id AND p.posted_gift_id = c.posted_gift_id
                    AND p.id = c.source_id AND p.posted_gift_line_id = c.posted_gift_line_id
               )
               WHEN 'successor' THEN 0
             END AS direct_minor
        FROM private.field_account_coverage AS c
       WHERE c.tenant_id = p_tenant_id AND c.occurrence_id = p_occurrence_id
    ), ordered AS MATERIALIZED (
      -- Only a covered gift-wide entry needs replay. Unnumbered history comes first.
      SELECT e.id, e.posted_gift_id, e.posted_gift_line_id, pg_catalog.row_number() OVER (
               ORDER BY e.entry_number NULLS FIRST, e.created_at, e.effective_at,
                        e.posted_gift_line_id NULLS FIRST, e.id
             ) AS position
        FROM public.posted_gift_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.posted_gift_id = (SELECT DISTINCT posted_gift_id FROM facts WHERE direct_minor IS NULL)
    ), shares AS MATERIALIZED (
      -- Giving owns the split. The difference between adjacent prefixes is
      -- the entry's share, even when other lines will be counted later.
      SELECT e.id, b.line_id, b.cents - a.cents AS minor
        FROM ordered AS e
        CROSS JOIN LATERAL private.historic_designated_balances(p_tenant_id, e.posted_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position >= e.position)) AS a
        JOIN LATERAL private.historic_designated_balances(p_tenant_id, e.posted_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position > e.position)) AS b
          ON b.line_id = a.line_id
       WHERE e.posted_gift_line_id IS NULL AND b.cents <> a.cents
         AND e.id = ANY (ARRAY(SELECT source_id FROM facts WHERE direct_minor IS NULL))
    ), amounts AS (
      SELECT e.posted_gift_line_id AS line_id, e.amount_minor AS minor, e.side
        FROM private.field_account_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.occurrence_id = p_occurrence_id
      UNION ALL
      SELECT f.line_id, COALESCE(f.direct_minor, s.minor), 'source'
        FROM facts AS f
        LEFT JOIN shares AS s ON f.direct_minor IS NULL AND s.id = f.source_id AND s.line_id = f.line_id
    )
    SELECT 1 FROM amounts
     GROUP BY line_id
    HAVING pg_catalog.bool_or(minor IS NULL)
        OR pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'account')
           IS DISTINCT FROM pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'account')
           IS DISTINCT FROM pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'control')
           IS DISTINCT FROM -pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'control')
           IS DISTINCT FROM -pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'source')
  ) THEN
    RAISE EXCEPTION 'field_account_coverage_amount'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER FUNCTION private.check_field_account_occurrence(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_field_account_occurrence(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_field_account_occurrence(UUID, UUID) IS
  'Refuses an occurrence without both sides, that does not add up to zero, that covers nothing, that changes a line whose own amount was never counted, or whose credits or debits differ from the covered facts on any line. Giving supplies each line''s share of a gift-wide entry. Every kind is held to all of this: a later kind that needs an exception, such as an opening figure (#1221), must be named here (AL-1140).';

CREATE FUNCTION private.field_account_occurrence_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_LEVEL = 'ROW' THEN
    PERFORM private.check_field_account_occurrence(NEW.tenant_id, NEW.id);
  ELSE
    -- Coverage normally comes first. Once there are entries, check the whole
    -- statement, even if it forced the deferred header check partway through.
    PERFORM private.check_field_account_occurrence(changed.tenant_id, changed.occurrence_id)
      FROM (SELECT DISTINCT tenant_id, occurrence_id FROM inserted_rows) AS changed
     WHERE EXISTS (
       SELECT 1 FROM private.field_account_entries AS e
        WHERE e.tenant_id = changed.tenant_id AND e.occurrence_id = changed.occurrence_id
     );
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.field_account_occurrence_complete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_occurrence_complete()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.field_account_occurrence_complete() IS
  'Checks each occurrence with entries at statement end, and each header when the constraint comes due (AL-1140).';

CREATE TRIGGER field_account_assessment_policies_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_assessment_policies
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_assessment_policies_no_truncate
  BEFORE TRUNCATE ON private.field_account_assessment_policies
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_assessment_policies
  ENABLE ALWAYS TRIGGER field_account_assessment_policies_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_assessment_policies_no_truncate;

CREATE TRIGGER field_account_occurrences_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_occurrences
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_occurrences_no_truncate
  BEFORE TRUNCATE ON private.field_account_occurrences
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE CONSTRAINT TRIGGER field_account_occurrences_complete
  AFTER INSERT ON private.field_account_occurrences
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.field_account_occurrence_complete();
ALTER TABLE private.field_account_occurrences
  ENABLE ALWAYS TRIGGER field_account_occurrences_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_occurrences_no_truncate,
  ENABLE ALWAYS TRIGGER field_account_occurrences_complete;

CREATE TRIGGER field_account_entries_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_entries
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_entries_no_truncate
  BEFORE TRUNCATE ON private.field_account_entries
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_entries_closed
  BEFORE INSERT ON private.field_account_entries
  FOR EACH ROW EXECUTE FUNCTION private.field_account_occurrence_closed();
CREATE TRIGGER field_account_entries_complete
  AFTER INSERT ON private.field_account_entries
  REFERENCING NEW TABLE AS inserted_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.field_account_occurrence_complete();
ALTER TABLE private.field_account_entries
  ENABLE ALWAYS TRIGGER field_account_entries_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_entries_no_truncate,
  ENABLE ALWAYS TRIGGER field_account_entries_complete,
  ENABLE ALWAYS TRIGGER field_account_entries_closed;

CREATE TRIGGER field_account_coverage_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_coverage
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_coverage_no_truncate
  BEFORE TRUNCATE ON private.field_account_coverage
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER field_account_coverage_closed
  BEFORE INSERT ON private.field_account_coverage
  FOR EACH ROW EXECUTE FUNCTION private.field_account_occurrence_closed();
CREATE TRIGGER field_account_coverage_complete
  AFTER INSERT ON private.field_account_coverage
  REFERENCING NEW TABLE AS inserted_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.field_account_occurrence_complete();
ALTER TABLE private.field_account_coverage
  ENABLE ALWAYS TRIGGER field_account_coverage_no_mutate,
  ENABLE ALWAYS TRIGGER field_account_coverage_no_truncate,
  ENABLE ALWAYS TRIGGER field_account_coverage_complete,
  ENABLE ALWAYS TRIGGER field_account_coverage_closed;

CREATE FUNCTION private.append_field_account_occurrence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_currency TEXT,
  p_kind TEXT,
  p_posted_gift_id UUID,
  p_occurred_on DATE,
  p_entries JSONB,
  p_coverage JSONB
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_policy private.field_account_assessment_policies;
  v_id UUID;
BEGIN
  -- The entries follow the occurrence, also for a caller that checks constraints at once.
  SET CONSTRAINTS private.field_account_occurrences_complete DEFERRED;

  SELECT * INTO v_policy
    FROM private.field_account_assessment_policies AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
   ORDER BY p.version DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'assessment_policy_missing'
      USING ERRCODE = '23514';
  ELSIF v_policy.method <> 'no_assessment' THEN
    RAISE EXCEPTION 'assessment_policy_unsupported'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO private.field_account_occurrences (
    tenant_id, legal_entity_id, currency, kind, posted_gift_id, occurred_on,
    recorded_at, assessment_policy_id
  )
  VALUES (
    p_tenant_id, p_legal_entity_id, p_currency, p_kind, p_posted_gift_id, p_occurred_on,
    pg_catalog.clock_timestamp(), v_policy.id
  )
  RETURNING id INTO v_id;

  -- One order for every writer, so that two that cover the same facts wait and do not deadlock.
  INSERT INTO private.field_account_coverage (
    tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
    posted_gift_line_id, source_kind, source_id
  )
  SELECT p_tenant_id, p_legal_entity_id, p_currency, v_id, p_posted_gift_id,
         c.posted_gift_line_id, c.source_kind, c.source_id
    FROM pg_catalog.jsonb_to_recordset(p_coverage) AS c(
      source_kind TEXT, source_id UUID, posted_gift_line_id UUID)
   ORDER BY c.source_kind, c.source_id, c.posted_gift_line_id;

  IF EXISTS (
    SELECT 1
      FROM private.field_account_coverage AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.occurrence_id = v_id
       AND CASE c.source_kind
             WHEN 'entry' THEN NOT EXISTS (
               SELECT 1 FROM public.posted_gift_entries AS e
                WHERE e.id = c.source_id
                  AND e.tenant_id = c.tenant_id
                  AND e.posted_gift_id = c.posted_gift_id
                  AND COALESCE(e.posted_gift_line_id, c.posted_gift_line_id) = c.posted_gift_line_id
             )
             WHEN 'successor' THEN NOT EXISTS (
               SELECT 1 FROM public.posted_gift_successors AS s
                WHERE s.id = c.source_id
                  AND s.tenant_id = c.tenant_id
                  AND s.posted_gift_id = c.posted_gift_id
                  AND COALESCE(s.posted_gift_line_id, c.posted_gift_line_id) = c.posted_gift_line_id
             )
             WHEN 'line' THEN FALSE
             ELSE TRUE
           END
  ) THEN
    RAISE EXCEPTION 'field_account_source_unknown'
      USING ERRCODE = '23503';
  END IF;

  INSERT INTO private.field_account_entries (
    tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
    posted_gift_line_id, side, field_account_id, amount_minor
  )
  SELECT p_tenant_id, p_legal_entity_id, p_currency, v_id, p_posted_gift_id,
         e.posted_gift_line_id, e.side, e.field_account_id, e.amount_minor
    FROM pg_catalog.jsonb_to_recordset(p_entries) AS e(
      side TEXT, field_account_id UUID, posted_gift_line_id UUID, amount_minor BIGINT);

  -- An empty insert has no transition rows for the statement trigger to check.
  IF NOT FOUND THEN
    PERFORM private.check_field_account_occurrence(p_tenant_id, v_id);
  END IF;

  RETURN v_id;
END;
$$;

ALTER FUNCTION private.append_field_account_occurrence(UUID, UUID, TEXT, TEXT, UUID, DATE, JSONB, JSONB)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.append_field_account_occurrence(UUID, UUID, TEXT, TEXT, UUID, DATE, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.append_field_account_occurrence(UUID, UUID, TEXT, TEXT, UUID, DATE, JSONB, JSONB) IS
  'The one way to write a Field Account occurrence. p_entries: side, field_account_id (control: none), posted_gift_line_id, amount_minor; the caller gives both sides. p_coverage: source_kind, source_id, posted_gift_line_id; a fact is named for a line only when its money is in the entries. A wrong occurrence is refused by the call itself. It checks no person and no organization: whoever calls it has. Nothing calls it yet (AL-1140).';

CREATE FUNCTION private.field_accounts_started_at(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_currency TEXT,
  OUT started_at TIMESTAMPTZ,
  OUT cutover_zone TEXT
)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::TIMESTAMPTZ, NULL::TEXT WHERE FALSE;
$$;

ALTER FUNCTION private.field_accounts_started_at(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_accounts_started_at(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.field_accounts_started_at(UUID, UUID, TEXT) IS
  'The immutable cutover instant and issuer time zone for a Legal Entity and currency. NULL means not started. Only Operational Cutover (#1221) replaces this function (AL-1140).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_field_support_assignment(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_label TEXT,
  p_currency TEXT,
  p_currency_version BIGINT,
  p_confirm_currency BOOLEAN,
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
  v_label TEXT;
  v_entity_currency TEXT;
  v_confirmed private.field_account_default_currencies;
  v_version BIGINT;
  v_assignment private.field_support_assignments;
  v_account private.field_accounts;
  v_now TIMESTAMPTZ;
  v_policy_id UUID;
  v_details JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_assignments');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_label IS NULL
     OR p_currency IS NULL
     OR p_currency_version IS NULL
     OR p_currency_version < 0
     OR p_confirm_currency IS NULL
     OR (p_confirm_currency AND p_currency_version > 0)
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'field_support_assignment_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_assignments');

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || COALESCE(p_legal_entity_id::TEXT, ''), 0)
  );

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- The rule for fund names: no control or text direction characters, and no
  -- blank or invisible ones at the ends.
  BEGIN
    v_label := pg_catalog.normalize(private.normalize_fund_text(p_label), 'NFC');
  EXCEPTION WHEN invalid_parameter_value THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid');
  END;

  IF pg_catalog.char_length(v_label) NOT BETWEEN 1 AND 120 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid');
  END IF;

  SELECT * INTO v_assignment
    FROM private.field_support_assignments AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.command_id = p_command_id;

  IF FOUND THEN
    SELECT * INTO v_account
      FROM private.field_accounts AS a
     WHERE a.tenant_id = v_assignment.tenant_id
       AND a.legal_entity_id = v_assignment.legal_entity_id
       AND a.support_assignment_id = v_assignment.id
       AND a.currency = p_currency;

    IF NOT FOUND
       OR v_assignment.created_by <> v_ctx.actor_id
       OR v_assignment.legal_entity_id <> p_legal_entity_id
       OR v_assignment.label <> v_label
       OR p_confirm_currency <> EXISTS (
         SELECT 1
           FROM private.field_account_default_currencies AS d
          WHERE d.tenant_id = v_ctx.tenant_id
            AND d.command_id = p_command_id
       )
       OR p_currency_version <> (
         CASE WHEN p_confirm_currency THEN 0 ELSE v_account.currency_version END
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'legal_entity_id', v_assignment.legal_entity_id,
      'support_assignment_id', v_assignment.id,
      'field_account_id', v_account.id,
      'currency', v_account.currency,
      'currency_version', v_account.currency_version,
      'created_at', v_assignment.created_at
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.field_support_assignments AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.legal_entity_id = p_legal_entity_id
       AND pg_catalog.lower(s.label) = pg_catalog.lower(v_label)
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'label_taken');
  END IF;

  SELECT * INTO v_confirmed
    FROM private.field_account_default_currencies AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = p_legal_entity_id
   ORDER BY d.version DESC
   LIMIT 1;
  v_version := COALESCE(v_confirmed.version, 0);

  SELECT le.currency
    INTO v_entity_currency
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = p_legal_entity_id;

  IF p_currency_version <> v_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'currency_version', v_version);
  ELSIF v_version = 0 AND NOT p_confirm_currency THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', 'currency_not_confirmed');
  ELSIF p_currency IS DISTINCT FROM v_entity_currency
        OR (v_version > 0 AND p_currency <> v_confirmed.currency) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', 'currency_not_supported');
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.field_support_assignments (
    tenant_id, legal_entity_id, label, created_at, created_by, created_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, p_legal_entity_id, v_label, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  ON CONFLICT ON CONSTRAINT field_support_assignments_command_key DO NOTHING
  RETURNING * INTO v_assignment;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  IF p_confirm_currency THEN
    v_version := 1;
  END IF;

  v_details := pg_catalog.jsonb_build_object(
    'assignment_id', v_ctx.assignment_id,
    'legal_entity_id', p_legal_entity_id,
    'currency', p_currency,
    'currency_version', v_version,
    'command_id', p_command_id,
    'correlation_id', p_correlation_id
  );

  IF p_confirm_currency THEN
    INSERT INTO private.field_account_default_currencies (
      tenant_id, legal_entity_id, version, currency, effective_from,
      confirmed_by, confirmed_by_assignment_id, command_id
    )
    VALUES (
      v_ctx.tenant_id, p_legal_entity_id, v_version, p_currency, v_now,
      v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    );

    INSERT INTO private.field_account_assessment_policies (
      id, tenant_id, legal_entity_id, version, method, effective_from, command_id
    )
    VALUES (
      pg_catalog.md5(p_legal_entity_id::TEXT || ':field_account_assessment:1')::UUID,
      v_ctx.tenant_id, p_legal_entity_id, 1, 'no_assessment', v_now, p_command_id
    )
    RETURNING id INTO v_policy_id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'field_account_currency_confirmed',
      'legal_entity', p_legal_entity_id::TEXT,
      v_details || pg_catalog.jsonb_build_object(
        'assessment_policy_id', v_policy_id,
        'assessment_method', 'no_assessment'
      )
    );
  END IF;

  INSERT INTO private.field_accounts (
    tenant_id, legal_entity_id, support_assignment_id, currency, currency_version
  )
  VALUES (
    v_ctx.tenant_id, p_legal_entity_id, v_assignment.id, p_currency, v_version
  )
  RETURNING * INTO v_account;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'field_support_assignment_created',
    'field_support_assignment', v_assignment.id::TEXT,
    v_details || pg_catalog.jsonb_build_object('field_account_id', v_account.id)
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'legal_entity_id', p_legal_entity_id,
    'support_assignment_id', v_assignment.id,
    'field_account_id', v_account.id,
    'currency', v_account.currency,
    'currency_version', v_account.currency_version,
    'created_at', v_assignment.created_at
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

INSERT INTO private.field_account_assessment_policies (
  id, tenant_id, legal_entity_id, version, method, effective_from, command_id
)
SELECT pg_catalog.md5(c.legal_entity_id::TEXT || ':field_account_assessment:1')::UUID,
       c.tenant_id, c.legal_entity_id, 1, 'no_assessment', c.effective_from, c.command_id
  FROM private.field_account_default_currencies AS c
 WHERE c.version = 1;

CREATE OR REPLACE FUNCTION private.accounting_earlier_activity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_dated_before DATE
)
RETURNS TEXT[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_earlier_activity: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN ARRAY(
    SELECT k.kind
      FROM (VALUES
        (1, 'gifts', private.accounting_gifts_held(
           p_tenant_id, p_legal_entity_id, NULL, p_dated_before)),
        (2, 'field_accounts', EXISTS (
           SELECT 1 FROM private.field_account_occurrences AS o
            WHERE o.tenant_id = p_tenant_id
              AND o.legal_entity_id = p_legal_entity_id
              AND (p_dated_before IS NULL OR o.occurred_on < p_dated_before)
         )),
        (3, 'releases', EXISTS (
           SELECT 1 FROM private.accounting_releases AS r
            WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id
         )),
        (4, 'books', EXISTS (
           SELECT 1 FROM private.accounting_destinations AS b
            WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
         ))
      ) AS k(place, kind, held)
     WHERE k.held
     ORDER BY k.place
  );
END;
$$;

COMMENT ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) IS
  'Which kinds of activity Core already holds for a Legal Entity of the entered organization, never a row. With a date, only gifts and Field Account activity dated before it count (AL-3702, AL-1140).';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
