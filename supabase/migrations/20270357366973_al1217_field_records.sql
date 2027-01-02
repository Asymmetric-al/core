-- AL-1217 (P21-84; D26, ADR-0115). How long each Field Accounts record is kept and why, what
-- holds it, and what a person may see of it today.
--
-- 1. private.field_records_purposes: every kind of record, in one of the six closed families,
--    with the event that starts its period, the capability that shows it and the tables that
--    hold it. private.field_records_of_<purpose> gives its records. A ticket that adds a table
--    names it under a kind, or adds a row and such a function.
-- 2. private.field_records_schedules: the reviewed schedules. Only a migration that a qualified
--    review backs adds a version. This file adds none and puts nothing in its place: until there
--    is one, every record says that it needs records review, and none that its period is over.
-- 3. private.field_records_choices: the period that an organization chose from those a schedule
--    offers. It counts for records whose period starts after the choice.
-- 4. private.field_records_holds and field_records_hold_releases: a hold is placed and released,
--    never edited. A review date that has passed releases nothing.
-- 5. private.field_records_results: what a record resolved to, for good. A later version of the
--    schedule adds a result after it only when that version moves earlier results.
--    private.field_records_impacts: what one decision did to every record of its kind.
-- 6. private.field_account_records_rules and field_account_records_faults: what the readiness
--    review (#1220) shows and stores, and what it and the start (#1221) ask again. They can only
--    object.
--
-- The two readers, the choice of a period and the recording of results go through every record of
-- a kind, about 6 seconds for ten years of closed cycles of 2,000 Field Accounts. Their public
-- functions carry SET statement_timeout = '60s', which PostgREST applies to the request in place
-- of the 8 s of the authenticated role.
--
-- Nothing here removes, exports or moves a record, and nothing that posts, pays or closes asks
-- it. Whoever removes records later (AL-1227) takes the lock below, asks
-- private.field_record_answers again in that transaction, and removes only a record that says
-- period_over and is not held. That is needed and not enough: foreign keys set the order, and a
-- claim goes together with its packages and payments, or it would count as unpaid again.
--
-- Lock order: organization, assignment, its grants, field_records:<organization>:<Legal Entity>.
--
-- Recovery. A second run stops at CREATE TYPE (42710) and changes nothing.
-- SELECT to_regclass('private.field_records_purposes') IS NOT NULL;
-- Down: rollback_20270357366973_al1217_field_records.sql, before the first schedule or decision only.
-- Grants: docs/security/function-execute-grants/al-1217-field-records.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_records_purposes (
  purpose TEXT PRIMARY KEY CHECK (purpose ~ '^[a-z][a-z_]{1,39}$'),
  family TEXT NOT NULL
    CHECK (family IN ('support', 'expenses', 'files', 'handoffs', 'decisions', 'working')),
  starts_from TEXT NOT NULL CHECK (starts_from ~ '^[a-z][a-z_]{1,39}$'),
  read_capability TEXT NOT NULL CHECK (read_capability ~ '^[a-z_]+[.][a-z_]+$'),
  tables TEXT[] NOT NULL CHECK (pg_catalog.cardinality(tables) > 0),
  refers_to TEXT[] NOT NULL
    CHECK (refers_to <@ ARRAY['activity_log', 'gifts', 'processor_records']),
  UNIQUE (purpose, starts_from)
);

CREATE TABLE private.field_records_schedules (
  schedule TEXT GENERATED ALWAYS AS (
    purpose || '.' || jurisdiction || COALESCE('.' || relationship, '')) STORED,
  version BIGINT NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  purpose TEXT NOT NULL,
  starts_from TEXT NOT NULL,
  jurisdiction TEXT NOT NULL CHECK (jurisdiction ~ '^[A-Z]{2}$'),
  relationship TEXT
    CHECK (relationship ~ '^[a-z][a-z_]{1,39}$' AND relationship <> 'unresolved'),
  period_unit TEXT NOT NULL CHECK (period_unit IN ('day', 'month', 'year')),
  floor_length INTEGER NOT NULL CHECK (floor_length BETWEEN 1 AND 36500),
  ceiling_length INTEGER CHECK (ceiling_length <= 36500),
  keep_lengths INTEGER[] NOT NULL,
  kept_because TEXT NOT NULL CHECK (pg_catalog.btrim(kept_because) <> ''),
  use_limits TEXT NOT NULL CHECK (pg_catalog.btrim(use_limits) <> ''),
  copies TEXT NOT NULL CHECK (pg_catalog.btrim(copies) <> ''),
  sources TEXT[] NOT NULL CHECK (pg_catalog.cardinality(sources) > 0),
  reviewed_by TEXT NOT NULL CHECK (pg_catalog.btrim(reviewed_by) <> ''),
  reviewed_on DATE NOT NULL,
  review_due_on DATE NOT NULL,
  effective_from TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(effective_from)),
  earlier_results TEXT NOT NULL CHECK (earlier_results IN ('keep', 'move')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  previous_version BIGINT GENERATED ALWAYS AS (NULLIF(version - 1, 0)) STORED,
  previous_effective_from TIMESTAMPTZ,
  PRIMARY KEY (schedule, version),
  UNIQUE (schedule, version, effective_from),
  FOREIGN KEY (purpose, starts_from)
    REFERENCES private.field_records_purposes (purpose, starts_from) ON DELETE RESTRICT,
  FOREIGN KEY (schedule, previous_version, previous_effective_from)
    REFERENCES private.field_records_schedules (schedule, version, effective_from) ON DELETE RESTRICT,
  -- The first version may cover records from before it. A later one never reaches back.
  CONSTRAINT field_records_schedules_order_check CHECK (
    CASE WHEN version = 1
         THEN previous_effective_from IS NULL AND earlier_results = 'keep'
         ELSE previous_effective_from IS NOT NULL AND effective_from > previous_effective_from
              AND effective_from >= recorded_at END),
  CONSTRAINT field_records_schedules_lengths_check CHECK (
    pg_catalog.cardinality(keep_lengths) BETWEEN 1 AND 12
    AND pg_catalog.array_position(keep_lengths, NULL) IS NULL
    AND floor_length <= ALL (keep_lengths)
    AND (ceiling_length IS NULL OR ceiling_length >= ALL (keep_lengths))),
  CONSTRAINT field_records_schedules_review_check CHECK (review_due_on > reviewed_on)
);

CREATE TABLE private.field_records_impacts (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  command_id UUID NOT NULL,
  purpose TEXT NOT NULL REFERENCES private.field_records_purposes (purpose) ON DELETE RESTRICT,
  change TEXT NOT NULL CHECK (change IN ('period_chosen', 'results_recorded')),
  reviewed_sha256 TEXT CHECK (reviewed_sha256 ~ '^[0-9a-f]{64}$'),
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(recorded_at)),
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, command_id),
  UNIQUE (tenant_id, legal_entity_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT field_records_impacts_reviewed_check
    CHECK ((change = 'results_recorded') = (reviewed_sha256 IS NOT NULL)),
  CONSTRAINT field_records_impacts_digest_check CHECK (
    content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex'))
);

CREATE TABLE private.field_records_choices (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  schedule TEXT NOT NULL,
  version BIGINT NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  schedule_version BIGINT NOT NULL,
  keep_length INTEGER NOT NULL CHECK (keep_length > 0),
  reason TEXT NOT NULL CHECK (
    pg_catalog.char_length(reason) BETWEEN 1 AND 300
    AND reason !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  effective_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(effective_at)),
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, schedule, version),
  UNIQUE (tenant_id, legal_entity_id, schedule, effective_at),
  UNIQUE (tenant_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (schedule, schedule_version)
    REFERENCES private.field_records_schedules (schedule, version) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT,
  -- The impact counts the records under the new choice, so it comes second.
  CONSTRAINT field_records_choices_impact_fk
    FOREIGN KEY (tenant_id, legal_entity_id, command_id)
    REFERENCES private.field_records_impacts (tenant_id, legal_entity_id, command_id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);

-- A result has no key to its record: it has to outlive it.
CREATE TABLE private.field_records_results (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  purpose TEXT NOT NULL REFERENCES private.field_records_purposes (purpose) ON DELETE RESTRICT,
  record_key TEXT NOT NULL CHECK (record_key <> ''),
  sequence BIGINT NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
  previous_sequence BIGINT GENERATED ALWAYS AS (NULLIF(sequence - 1, 0)) STORED,
  started_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(started_at)),
  schedule TEXT NOT NULL,
  schedule_version BIGINT NOT NULL,
  choice_version BIGINT,
  keep_until TIMESTAMPTZ NOT NULL,
  keep_no_longer_than TIMESTAMPTZ,
  held BOOLEAN NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, purpose, record_key, sequence),
  UNIQUE (tenant_id, legal_entity_id, purpose, record_key, sequence, started_at),
  FOREIGN KEY (tenant_id, legal_entity_id, purpose, record_key, previous_sequence, started_at)
    REFERENCES private.field_records_results
      (tenant_id, legal_entity_id, purpose, record_key, sequence, started_at) ON DELETE RESTRICT,
  FOREIGN KEY (schedule, schedule_version)
    REFERENCES private.field_records_schedules (schedule, version) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id, schedule, choice_version)
    REFERENCES private.field_records_choices
      (tenant_id, legal_entity_id, schedule, version) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id, command_id)
    REFERENCES private.field_records_impacts (tenant_id, legal_entity_id, command_id)
    ON DELETE RESTRICT,
  CONSTRAINT field_records_results_period_check
    CHECK (keep_until > started_at AND keep_no_longer_than >= keep_until)
);

CREATE TABLE private.field_records_holds (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  id UUID NOT NULL,
  -- Null covers every family. A file is held where the file is, in private.file_holds.
  family TEXT CHECK (family IN ('support', 'expenses', 'handoffs', 'decisions')),
  support_assignment_id UUID,
  basis TEXT NOT NULL CHECK (basis IN ('litigation', 'regulator', 'audit')),
  reference TEXT NOT NULL CHECK (
    pg_catalog.char_length(reference) BETWEEN 1 AND 120
    AND reference !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'),
  review_on DATE NOT NULL CHECK (pg_catalog.isfinite(review_on)),
  placed_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(placed_at)),
  placed_by UUID NOT NULL,
  placed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, id),
  UNIQUE (tenant_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id)
    REFERENCES private.field_support_assignments (tenant_id, legal_entity_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, placed_by_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE private.field_records_hold_releases (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  hold_id UUID NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('matter_ended', 'placed_by_mistake', 'replaced')),
  released_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(released_at)),
  released_by UUID NOT NULL,
  released_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, hold_id),
  UNIQUE (tenant_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id, hold_id)
    REFERENCES private.field_records_holds (tenant_id, legal_entity_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, released_by_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT
);

DO $tables$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'field_records_purposes', 'field_records_schedules', 'field_records_impacts',
    'field_records_choices', 'field_records_results', 'field_records_holds',
    'field_records_hold_releases'
  ] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private.%I OWNER TO postgres', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON TABLE private.%I FROM PUBLIC, anon, authenticated, service_role, tenant_guard',
      v_table);
    IF v_table IN ('field_records_purposes', 'field_records_schedules') THEN
      EXECUTE pg_catalog.format('GRANT SELECT ON TABLE private.%I TO tenant_guard', v_table);
      EXECUTE pg_catalog.format(
        'CREATE POLICY tenant_guard_reads ON private.%I FOR SELECT TO tenant_guard USING (TRUE)',
        v_table);
    ELSE
      EXECUTE pg_catalog.format('GRANT SELECT, INSERT ON TABLE private.%I TO tenant_guard', v_table);
      EXECUTE pg_catalog.format(
        'CREATE POLICY tenant_guard_isolation ON private.%I FOR ALL TO tenant_guard '
        'USING (tenant_id = (SELECT tenant_guard.current_tenant_id())) '
        'WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()))', v_table);
    END IF;
    -- The kinds are code. A later migration changes them, and nothing else does.
    IF v_table <> 'field_records_purposes' THEN
      EXECUTE pg_catalog.format(
        'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON private.%I '
        'FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation()',
        v_table || '_no_mutate', v_table);
      EXECUTE pg_catalog.format(
        'CREATE TRIGGER %I BEFORE TRUNCATE ON private.%I '
        'FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation()',
        v_table || '_no_truncate', v_table);
      EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ALWAYS TRIGGER %I',
        v_table, v_table || '_no_mutate');
      EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ALWAYS TRIGGER %I',
        v_table, v_table || '_no_truncate');
    END IF;
  END LOOP;
END;
$tables$;

COMMENT ON TABLE private.field_records_purposes IS
  'The kinds of Field Accounts record, each in one of the six families of D26, with the event that starts its period, the capability that shows it, its tables and the owners it refers to. Code-owned (AL-1217). tenant_guard grants: SELECT';
COMMENT ON TABLE private.field_records_schedules IS
  'The reviewed records schedules, one row for each version. Only a migration that a qualified review backs adds one, and no row changes (AL-1217). tenant_guard grants: SELECT';
COMMENT ON TABLE private.field_records_choices IS
  'The period that an organization chose from those a schedule offers, for records whose period starts after it (AL-1217). tenant_guard grants: SELECT, INSERT';
COMMENT ON TABLE private.field_records_impacts IS
  'What one decision did to every record of its kind, as counts and digests of the keys, never a name or an amount (AL-1217). tenant_guard grants: SELECT, INSERT';
COMMENT ON TABLE private.field_records_results IS
  'What each record resolved to when its period started: the version of the schedule, the choice and the days. No row changes (AL-1217). tenant_guard grants: SELECT, INSERT';
COMMENT ON TABLE private.field_records_holds IS
  'One row for each hold on the records of a Legal Entity, of a family or of a support assignment. Only a release ends it (AL-1217). tenant_guard grants: SELECT, INSERT';
COMMENT ON TABLE private.field_records_hold_releases IS
  'The release that ended a hold (AL-1217). tenant_guard grants: SELECT, INSERT';

INSERT INTO private.field_records_purposes
  (purpose, family, starts_from, read_capability, tables, refers_to)
VALUES
  ('support_assignment', 'support', 'assignment_ended', 'field_accounts.view_assignments',
   ARRAY['private.field_support_assignments', 'private.field_accounts'], ARRAY['activity_log']),
  ('support_participant', 'support', 'association_ended', 'field_accounts.view_assignments',
   ARRAY['private.field_support_participants', 'private.field_support_participant_ends'],
   ARRAY['activity_log']),
  ('support_source', 'support', 'replaced', 'field_accounts.view_assignments',
   ARRAY['private.field_support_sources'], ARRAY['activity_log']),
  ('support_rule', 'support', 'replaced', 'field_accounts.view',
   ARRAY['private.field_account_default_currencies', 'private.field_account_assessment_policies'],
   ARRAY['activity_log']),
  ('support_cadence', 'support', 'replaced', 'field_accounts.close_cycles',
   ARRAY['private.field_account_cadences'], ARRAY['activity_log']),
  ('support_cycle', 'support', 'cycle_closed', 'field_accounts.close_cycles',
   ARRAY['private.field_account_occurrences', 'private.field_account_entries',
         'private.field_account_coverage', 'private.field_account_provider_dates',
         'private.field_account_ingestion', 'private.field_account_closes',
         'private.field_account_close_lines', 'private.field_account_close_items',
         'private.field_account_assessment_determinations'],
   ARRAY['activity_log', 'gifts', 'processor_records']),
  ('expense_program', 'expenses', 'replaced', 'expenses.manage_program',
   ARRAY['private.expense_program_versions'], ARRAY['activity_log']),
  ('expense_claim', 'expenses', 'claim_ended', 'expenses.review',
   ARRAY['private.expense_claims', 'private.expense_claim_versions', 'private.expense_claim_items', 'private.expense_card_findings',
         'private.expense_submissions', 'private.expense_draft_closures', 'private.expense_decisions',
         'private.approved_expense_snapshots', 'private.reimbursement_obligations'],
   ARRAY['activity_log']),
  ('reimbursement_payment', 'expenses', 'recorded', 'expenses.reimburse',
   ARRAY['private.external_payment_occurrences', 'private.reimbursement_payment_coverage'],
   ARRAY['activity_log']),
  ('reimbursement_package', 'handoffs', 'handed_over', 'expenses.reimburse',
   ARRAY['private.reimbursement_packages', 'private.reimbursement_package_items',
         'private.reimbursement_execution_claims', 'private.reimbursement_handoff_coverage'],
   ARRAY['activity_log']),
  ('support_access', 'decisions', 'access_ended', 'field_accounts.view_assignments',
   ARRAY['authz.assignment_support_grants'], ARRAY['activity_log']),
  ('support_publication', 'decisions', 'replaced', 'field_accounts.manage_publication',
   ARRAY['private.field_account_publications'], ARRAY['activity_log']),
  ('records_decision', 'decisions', 'replaced', 'field_accounts.manage_records',
   ARRAY['private.field_records_choices', 'private.field_records_impacts',
         'private.field_records_results'], ARRAY['activity_log']),
  ('records_hold', 'decisions', 'hold_released', 'field_accounts.manage_records',
   ARRAY['private.field_records_holds', 'private.field_records_hold_releases'],
   ARRAY['activity_log']),
  ('gift_retry', 'working', 'finished', 'field_accounts.view',
   ARRAY['private.field_account_gift_work'], ARRAY['gifts']);

CREATE TYPE private.field_record AS (
  record_key TEXT,
  recorded_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  in_use BOOLEAN,
  relationship TEXT,
  support_assignment_ids UUID[],
  party_ids UUID[],
  number BIGINT,
  currency TEXT,
  rule TEXT
);
ALTER TYPE private.field_record OWNER TO postgres;
REVOKE ALL ON TYPE private.field_record FROM PUBLIC;

COMMENT ON TYPE private.field_record IS
  'One record of a kind: its key, when it was recorded, when its period started (null until it has), whether Core still needs it (null counts as yes), the work relationship its schedule may ask for, the support assignments and people it is about (a null person is one without a safety record), and what staff know it by (AL-1217).';

-- One reader for each kind. Those that join whole sets have nested loops off: right after a
-- restore, before a table has statistics, the planner takes it for almost empty and compares every
-- row with every other. Claims keep them, since private.reimbursement_standing looks up one amount
-- at a time by index.
--
-- The support family stays in use while the Field Accounts of a Legal Entity run, also what has
-- ended or was replaced, and nothing ends them yet. A late refund follows the link of the gift's
-- day, the review of a cycle proves every earlier close again with the rules of its days, and an
-- association that ended still says whom the records of the assignment have to protect.
CREATE FUNCTION private.field_records_of_support_assignment(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT a.id::TEXT, a.created_at, NULL::TIMESTAMPTZ, TRUE, NULL::TEXT, ARRAY[a.id], '{}'::UUID[],
         NULL::BIGINT, NULL::TEXT, NULL::TEXT
    FROM private.field_support_assignments AS a
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_support_participant(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT p.id::TEXT, p.recorded_at, e.ends_at, TRUE, NULL::TEXT, ARRAY[p.support_assignment_id],
         ARRAY[p.party_id], NULL::BIGINT, NULL::TEXT, NULL::TEXT
    FROM private.field_support_participants AS p
    LEFT JOIN LATERAL private.field_support_effective_end(p.id) AS e ON TRUE
   WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_support_source(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off
AS $$
  SELECT s.id::TEXT, s.recorded_at, s.replaced_at, TRUE, NULL::TEXT,
         pg_catalog.array_remove(ARRAY[s.support_assignment_id], NULL),
         CASE WHEN COALESCE(s.missionary_id, f.missionary_id) IS NULL
              THEN '{}'::UUID[] ELSE ARRAY[m.party_id] END,
         s.version, NULL::TEXT, s.target_kind
    FROM (
      SELECT v.*, pg_catalog.lead(v.recorded_at) OVER (
               PARTITION BY v.target_kind, v.fund_id, v.missionary_id ORDER BY v.version) AS replaced_at
        FROM private.field_support_sources AS v
       WHERE v.tenant_id = p_tenant_id) AS s
    LEFT JOIN public.funds AS f ON f.tenant_id = s.tenant_id AND f.id = s.fund_id
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = s.tenant_id AND m.id = COALESCE(s.missionary_id, f.missionary_id)
   WHERE s.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_support_rule(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT 'currency:' || c.version, c.effective_from,
         pg_catalog.lead(c.effective_from) OVER (ORDER BY c.version), TRUE, NULL::TEXT,
         '{}'::UUID[], '{}'::UUID[], c.version, c.currency, 'currency'
    FROM private.field_account_default_currencies AS c
   WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
  UNION ALL
  SELECT 'assessment:' || a.version, a.effective_from,
         pg_catalog.lead(a.effective_from) OVER (ORDER BY a.version), TRUE, NULL::TEXT,
         '{}'::UUID[], '{}'::UUID[], a.version, NULL::TEXT, 'assessment'
    FROM private.field_account_assessment_policies AS a
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id;
$$;

-- One choice for the whole organization, so a record of each Legal Entity with a Field Account.
CREATE FUNCTION private.field_records_of_support_cadence(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT c.version::TEXT, c.recorded_at, pg_catalog.lead(c.recorded_at) OVER (ORDER BY c.version),
         TRUE, NULL::TEXT, '{}'::UUID[], '{}'::UUID[], c.version, NULL::TEXT, c.cadence
    FROM private.field_account_cadences AS c
   WHERE c.tenant_id = p_tenant_id AND EXISTS (
     SELECT 1 FROM private.field_accounts AS a
      WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id);
$$;

-- What is posted belongs to the cycle that covers it in private.field_account_close_items, and to
-- the open one until then: one record for each Field Account and one for the currency. The close
-- of a currency also lists what was still owed for expenses, by Field Account, so it is about the
-- people of those accounts too. An amount without an account is about somebody unknown.
CREATE FUNCTION private.field_records_of_support_cycle(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off
AS $$
  WITH closed AS (
    SELECT c.currency, c.number, c.closed_at, c.content
      FROM private.field_account_closes AS c
     WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
  ), about AS (
    SELECT c.currency, c.number, pg_catalog.array_agg(DISTINCT q.party_id) AS party_ids
      FROM closed AS c
     CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(
       c.content::JSONB #> '{review,open_positions}') AS o (field_account_id UUID)
      LEFT JOIN private.field_accounts AS a ON a.tenant_id = p_tenant_id AND a.id = o.field_account_id
      LEFT JOIN private.field_support_participants AS q
        ON q.tenant_id = a.tenant_id AND q.support_assignment_id = a.support_assignment_id
     GROUP BY c.currency, c.number
  )
  SELECT c.currency || ':' || c.number, c.closed_at, c.closed_at, TRUE, NULL::TEXT, '{}'::UUID[],
         COALESCE(about.party_ids, '{}'), c.number, c.currency, NULL::TEXT
    FROM closed AS c
    LEFT JOIN about ON about.currency = c.currency AND about.number = c.number
  UNION ALL
  SELECT c.currency || ':' || c.number || ':' || a.id, c.closed_at, c.closed_at, TRUE, NULL::TEXT,
         ARRAY[a.support_assignment_id], '{}'::UUID[], c.number, c.currency, NULL::TEXT
    FROM closed AS c
    JOIN private.field_account_close_lines AS l
      ON l.tenant_id = p_tenant_id AND l.legal_entity_id = p_legal_entity_id
     AND l.currency = c.currency AND l.number = c.number
    JOIN private.field_accounts AS a ON a.tenant_id = l.tenant_id AND a.id = l.field_account_id
  UNION ALL
  SELECT a.currency || ':open' || COALESCE(':' || a.id, ''),
         GREATEST(pg_catalog.min(s.created_at), pg_catalog.max(b.closed_at)),
         NULL::TIMESTAMPTZ, TRUE, NULL::TEXT,
         CASE WHEN a.id IS NULL THEN '{}'::UUID[] ELSE pg_catalog.array_agg(s.id) END, '{}'::UUID[],
         NULL::BIGINT, a.currency, NULL::TEXT
    FROM private.field_accounts AS a
    JOIN private.field_support_assignments AS s
      ON s.tenant_id = a.tenant_id AND s.legal_entity_id = a.legal_entity_id
     AND s.id = a.support_assignment_id
    LEFT JOIN (
      SELECT c.currency, pg_catalog.max(c.closed_at) AS closed_at FROM closed AS c GROUP BY c.currency
    ) AS b ON b.currency = a.currency
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
   GROUP BY GROUPING SETS ((a.currency), (a.currency, a.id));
$$;

CREATE FUNCTION private.field_records_of_expense_program(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT v.version::TEXT, v.recorded_at, (
           SELECT pg_catalog.min(GREATEST(
                    w.recorded_at, w.starts_on::TIMESTAMP AT TIME ZONE w.time_zone))
             FROM private.expense_program_versions AS w
            WHERE w.tenant_id = v.tenant_id AND w.legal_entity_id = v.legal_entity_id
              AND w.version > v.version),
         FALSE, NULL::TEXT, '{}'::UUID[], '{}'::UUID[], v.version, v.currency, NULL::TEXT
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = p_tenant_id AND v.legal_entity_id = p_legal_entity_id;
$$;

-- A claim has ended when it is put away or approved: a rejected one can be sent again. While
-- money is owed or overpaid, Core still works with it.
CREATE FUNCTION private.field_records_of_expense_claim(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT c.id::TEXT, c.recorded_at, COALESCE(d.recorded_at, s.recorded_at),
         COALESCE(o.stage <> 'recorded', FALSE), v.relationship, i.support_assignment_ids,
         ARRAY[c.claimant_party_id], NULL::BIGINT, NULL::TEXT, NULL::TEXT
    FROM private.expense_claims AS c
    LEFT JOIN private.expense_draft_closures AS d
      ON d.tenant_id = c.tenant_id AND d.claim_id = c.id
    LEFT JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = c.tenant_id AND s.claim_id = c.id
    LEFT JOIN private.reimbursement_standing(p_tenant_id) AS o ON o.claim_id = c.id
    LEFT JOIN (
      SELECT DISTINCT ON (w.claim_id) w.claim_id, w.relationship
        FROM private.expense_claim_versions AS w
       WHERE w.tenant_id = p_tenant_id
       ORDER BY w.claim_id, w.version DESC) AS v ON v.claim_id = c.id
    LEFT JOIN (
      SELECT l.claim_id, pg_catalog.array_agg(DISTINCT l.support_assignment_id) AS support_assignment_ids
        FROM private.expense_claim_items AS l
       WHERE l.tenant_id = p_tenant_id
       GROUP BY l.claim_id) AS i ON i.claim_id = c.id
   WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id;
$$;

-- Whose expense each amount to pay back is for, and for which support assignments.
CREATE FUNCTION private.field_records_obligation_subjects(p_tenant_id UUID)
RETURNS TABLE (obligation_id UUID, party_id UUID, support_assignment_id UUID)
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT o.id, c.claimant_party_id, i.support_assignment_id
    FROM private.reimbursement_obligations AS o
    JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = o.tenant_id AND s.id = o.approved_snapshot_id
    JOIN private.expense_claims AS c ON c.tenant_id = s.tenant_id AND c.id = s.claim_id
    JOIN private.expense_claim_items AS i
      ON i.tenant_id = s.tenant_id AND i.claim_id = s.claim_id AND i.version = s.version
   WHERE o.tenant_id = p_tenant_id;
$$;

CREATE FUNCTION private.field_records_of_reimbursement_payment(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off
AS $$
  SELECT e.id::TEXT, e.recorded_at, e.recorded_at, FALSE, NULL::TEXT, about.support_assignment_ids,
         about.party_ids, NULL::BIGINT, e.currency, e.kind
    FROM private.external_payment_occurrences AS e
    LEFT JOIN (
      SELECT l.occurrence_id, pg_catalog.array_agg(DISTINCT w.support_assignment_id) AS support_assignment_ids,
             pg_catalog.array_agg(DISTINCT w.party_id) AS party_ids
        FROM private.reimbursement_payment_coverage AS l
        JOIN private.field_records_obligation_subjects(p_tenant_id) AS w ON w.obligation_id = l.obligation_id
       WHERE l.tenant_id = p_tenant_id
       GROUP BY l.occurrence_id) AS about ON about.occurrence_id = e.id
   WHERE e.tenant_id = p_tenant_id AND e.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_reimbursement_package(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off
AS $$
  SELECT p.id::TEXT, p.recorded_at, x.recorded_at, FALSE, NULL::TEXT, about.support_assignment_ids,
         about.party_ids, p.number, p.currency, NULL::TEXT
    FROM private.reimbursement_packages AS p
    LEFT JOIN private.reimbursement_execution_claims AS x
      ON x.tenant_id = p.tenant_id AND x.package_id = p.id
    LEFT JOIN (
      SELECT l.package_id, pg_catalog.array_agg(DISTINCT w.support_assignment_id) AS support_assignment_ids,
             pg_catalog.array_agg(DISTINCT w.party_id) AS party_ids
        FROM private.reimbursement_package_items AS l
        JOIN private.field_records_obligation_subjects(p_tenant_id) AS w ON w.obligation_id = l.obligation_id
       WHERE l.tenant_id = p_tenant_id
       GROUP BY l.package_id) AS about ON about.package_id = p.id
   WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id;
$$;

-- Giving access again writes over the row, so the time it was given is part of the key.
CREATE FUNCTION private.field_records_of_support_access(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off SET plan_cache_mode = force_generic_plan
AS $$
  WITH members AS MATERIALIZED (
    SELECT DISTINCT membership_id FROM authz.assignment_support_grants
     WHERE tenant_id = p_tenant_id AND legal_entity_id = p_legal_entity_id
  ), logins AS MATERIALIZED (
    SELECT m.id, pg_catalog.unnest(private.person_logins(m.user_id)) AS user_id
      FROM members AS s
      JOIN authz.memberships AS m ON m.tenant_id = p_tenant_id AND m.id = s.membership_id
  ), people AS (
    SELECT l.id, pg_catalog.array_agg(k.party_id) AS parties
      FROM logins AS l
      JOIN public.account_links AS k ON k.tenant_id = p_tenant_id AND k.user_id = l.user_id
     GROUP BY l.id
  )
  SELECT g.id || ':' || (EXTRACT(EPOCH FROM g.granted_at) * 1000000)::BIGINT, g.granted_at,
         g.withdrawn_at, FALSE, NULL::TEXT, ARRAY[g.support_assignment_id], COALESCE(p.parties, ARRAY[NULL::UUID]),
         NULL::BIGINT, NULL::TEXT, NULL::TEXT
    FROM authz.assignment_support_grants AS g
    LEFT JOIN people AS p ON p.id = g.membership_id
   WHERE g.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_support_publication(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT v.version::TEXT, v.effective_at,
         pg_catalog.lead(v.effective_at) OVER (ORDER BY v.version), FALSE, NULL::TEXT,
         '{}'::UUID[], '{}'::UUID[], v.version, NULL::TEXT, NULL::TEXT
    FROM private.field_account_publications AS v
   WHERE v.tenant_id = p_tenant_id AND v.legal_entity_id = p_legal_entity_id;
$$;

-- A decision stays in use, also after a newer choice: records follow the choice of the day their
-- period started, results name the decision that recorded them, and nothing ends either yet.
CREATE FUNCTION private.field_records_of_records_decision(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT i.command_id::TEXT, i.recorded_at, n.effective_at, TRUE, NULL::TEXT,
         '{}'::UUID[], '{}'::UUID[], c.version, NULL::TEXT, i.change
    FROM private.field_records_impacts AS i
    LEFT JOIN private.field_records_choices AS c
      ON c.tenant_id = i.tenant_id AND c.command_id = i.command_id
    LEFT JOIN private.field_records_choices AS n
      ON n.tenant_id = c.tenant_id AND n.legal_entity_id = c.legal_entity_id
     AND n.schedule = c.schedule AND n.version = c.version + 1
   WHERE i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_records_hold(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT h.id::TEXT, h.placed_at, x.released_at, FALSE, NULL::TEXT,
         pg_catalog.array_remove(ARRAY[h.support_assignment_id], NULL), '{}'::UUID[],
         NULL::BIGINT, NULL::TEXT, h.basis
    FROM private.field_records_holds AS h
    LEFT JOIN private.field_records_hold_releases AS x
      ON x.tenant_id = h.tenant_id AND x.legal_entity_id = h.legal_entity_id AND x.hold_id = h.id
   WHERE h.tenant_id = p_tenant_id AND h.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_gift_retry(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT w.posted_gift_id::TEXT, w.first_seen, NULL::TIMESTAMPTZ, TRUE, NULL::TEXT,
         '{}'::UUID[], '{}'::UUID[], NULL::BIGINT, NULL::TEXT, w.reason
    FROM private.field_account_gift_work AS w
    JOIN public.posted_gifts AS g ON g.tenant_id = w.tenant_id AND g.id = w.posted_gift_id
   WHERE w.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id;
$$;

-- The records of a kind, from the function with its name. The estimate keeps the joins on them
-- fast in a large organization.
CREATE FUNCTION private.field_records(p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT)
RETURNS SETOF private.field_record LANGUAGE plpgsql STABLE ROWS 50000 SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_records_purposes AS p WHERE p.purpose = p_purpose) THEN
    RETURN QUERY EXECUTE pg_catalog.format(
      'SELECT * FROM private.%I($1, $2)', 'field_records_of_' || p_purpose)
      USING p_tenant_id, p_legal_entity_id;
  END IF;
END;
$$;

CREATE FUNCTION private.field_records_period_end(p_start TIMESTAMPTZ, p_unit TEXT, p_length INTEGER)
RETURNS TIMESTAMPTZ LANGUAGE sql IMMUTABLE SECURITY INVOKER
AS $$
  SELECT (p_start AT TIME ZONE 'UTC' + pg_catalog.make_interval(
           years => CASE p_unit WHEN 'year' THEN p_length ELSE 0 END,
           months => CASE p_unit WHEN 'month' THEN p_length ELSE 0 END,
           days => CASE p_unit WHEN 'day' THEN p_length ELSE 0 END)) AT TIME ZONE 'UTC';
$$;

CREATE FUNCTION private.field_records_withheld(p_security_level TEXT, p_level_source TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SECURITY INVOKER
AS $$
  SELECT CASE
           WHEN p_security_level NOT IN ('standard', 'sensitive') THEN 'protected_person'
           WHEN p_security_level IS NULL OR p_level_source = 'unreviewed_default'
             THEN 'protection_level_not_reviewed' END;
$$;

COMMENT ON FUNCTION private.field_records_withheld(TEXT, TEXT) IS
  'Why a record about a person cannot go into an ordinary copy: the person is protected, or nobody has reviewed how much protection they need. It reads the level that staff set for the person (AL-628 owns it) and decides none (AL-1217).';

-- The choice of a day for a schedule, or the first one after it that the schedule still offers.
CREATE FUNCTION private.field_records_choice(
  p_tenant_id UUID, p_legal_entity_id UUID, p_schedule TEXT, p_unit TEXT, p_lengths INTEGER[], p_on TIMESTAMPTZ
)
RETURNS TABLE (version BIGINT, keep_length INTEGER, supported BOOLEAN)
LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT o.version, o.keep_length,
         w.period_unit = p_unit AND o.keep_length = ANY (p_lengths) AS supported
    FROM private.field_records_choices AS o
    JOIN private.field_records_schedules AS w
      ON w.schedule = o.schedule AND w.version = o.schedule_version
   WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id
     AND o.schedule = p_schedule AND o.version >= (
       SELECT pg_catalog.max(b.version) FROM private.field_records_choices AS b
        WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
          AND b.schedule = p_schedule AND b.effective_at <= p_on)
   ORDER BY supported DESC, o.version LIMIT 1;
$$;

-- One row for each record of the kind: what it resolved to, or the one thing that has to be
-- reviewed. It is the only place that decides this.
CREATE FUNCTION private.field_record_answers(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_at TIMESTAMPTZ
)
RETURNS TABLE (
  record_key TEXT, recorded_at TIMESTAMPTZ, started_at TIMESTAMPTZ, support_assignment_ids UUID[],
  number BIGINT, currency TEXT, rule TEXT, schedule TEXT, schedule_version BIGINT,
  choice_version BIGINT, keep_until TIMESTAMPTZ, keep_no_longer_than TIMESTAMPTZ, sequence BIGINT,
  held BOOLEAN, step TEXT, state TEXT, cause TEXT, coverage TEXT, withheld TEXT
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET jit = off
AS $$
  WITH live_hold AS MATERIALIZED (
    SELECT h.family, h.support_assignment_id
      FROM private.field_records_holds AS h
     WHERE h.tenant_id = p_tenant_id AND h.legal_entity_id = p_legal_entity_id
       AND NOT EXISTS (
         SELECT 1 FROM private.field_records_hold_releases AS x
          WHERE x.tenant_id = h.tenant_id AND x.legal_entity_id = h.legal_entity_id
            AND x.hold_id = h.id)
  ), record AS MATERIALIZED (
    SELECT r.record_key, r.recorded_at, r.in_use, r.relationship, r.support_assignment_ids,
           r.party_ids, r.number, r.currency, r.rule,
           CASE WHEN r.started_at <= p_at THEN r.started_at END AS started_at,
           p.family, le.country_code AS jurisdiction,
           -- Working data goes when its work is done, so no hold can promise to keep it.
           p.family <> 'working' AND EXISTS (
             SELECT 1 FROM live_hold AS h
              WHERE COALESCE(h.family, p.family) = p.family
                AND (h.support_assignment_id IS NULL
                     OR h.support_assignment_id = ANY (r.support_assignment_ids))) AS held
      FROM private.field_records(p_tenant_id, p_legal_entity_id, p_purpose) AS r
      JOIN private.field_records_purposes AS p ON p.purpose = p_purpose
      JOIN public.legal_entities AS le ON le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
  ), protected AS (
    -- min() puts a protected person before a level that nobody has reviewed.
    SELECT q.support_assignment_id,
           pg_catalog.min(private.field_records_withheld(y.security_level, y.security_level_source)) AS withheld
      FROM private.field_support_participants AS q
      LEFT JOIN public.parties AS y ON y.tenant_id = q.tenant_id AND y.id = q.party_id
     WHERE q.tenant_id = p_tenant_id
     GROUP BY q.support_assignment_id
  ), about AS (
    SELECT n.record_key, pg_catalog.min(n.withheld) AS withheld
      FROM (
        SELECT r.record_key, private.field_records_withheld(y.security_level, y.security_level_source) AS withheld
          FROM record AS r CROSS JOIN LATERAL pg_catalog.unnest(r.party_ids) AS one (party_id)
          LEFT JOIN public.parties AS y ON y.tenant_id = p_tenant_id AND y.id = one.party_id
        UNION ALL
        SELECT r.record_key, w.withheld
          FROM record AS r
         CROSS JOIN LATERAL pg_catalog.unnest(r.support_assignment_ids) AS one (support_assignment_id)
          JOIN protected AS w ON w.support_assignment_id = one.support_assignment_id) AS n
     WHERE n.withheld IS NOT NULL
     GROUP BY n.record_key
  ), result AS (
    SELECT DISTINCT ON (q.record_key) q.*
      FROM private.field_records_results AS q
     WHERE q.tenant_id = p_tenant_id AND q.legal_entity_id = p_legal_entity_id
       AND q.purpose = p_purpose
     ORDER BY q.record_key, q.sequence DESC
  ), ruled AS MATERIALIZED (
    SELECT r.*, about.withheld, f.sequence, f.schedule AS fixed_schedule,
           f.schedule_version AS fixed_version, f.choice_version AS fixed_choice,
           f.keep_until AS fixed_until, f.keep_no_longer_than AS fixed_limit,
           s.schedule, s.version, s.period_unit, s.ceiling_length,
           COALESCE(c.keep_length, s.keep_lengths[1]) AS keep_length, c.version AS choice_version,
           CASE
             WHEN f.started_at <> r.started_at OR (f.sequence IS NOT NULL AND r.started_at IS NULL)
               THEN 'start_changed'
             WHEN f.sequence IS NULL AND r.relationship = 'unresolved' AND EXISTS (
               SELECT 1 FROM private.field_records_schedules AS n
                WHERE n.purpose = p_purpose AND n.jurisdiction = r.jurisdiction
                  AND n.relationship IS NOT NULL
                  AND n.effective_from <= COALESCE(r.started_at, p_at)) THEN 'relationship_not_known'
             WHEN f.sequence IS NULL AND s.version IS NULL THEN 'no_reviewed_schedule'
             WHEN NOT c.supported THEN 'choice_not_supported'
           END AS problem
      FROM record AS r
      LEFT JOIN about ON about.record_key = r.record_key
      LEFT JOIN result AS f ON f.record_key = r.record_key
      -- The version of the day the period started. For a record that has a result, only a later
      -- version that moves earlier results.
      LEFT JOIN LATERAL (
        SELECT v.* FROM private.field_records_schedules AS v
         WHERE CASE WHEN f.sequence IS NULL
                 THEN v.purpose = p_purpose AND v.jurisdiction = r.jurisdiction
                      AND (v.relationship IS NULL OR v.relationship = r.relationship)
                      AND v.effective_from <= COALESCE(r.started_at, p_at)
                 ELSE v.schedule = f.schedule AND v.version > f.schedule_version
                      AND v.earlier_results = 'move' AND v.effective_from <= p_at END
         ORDER BY v.relationship NULLS LAST, v.version DESC LIMIT 1) AS s ON TRUE
      LEFT JOIN LATERAL private.field_records_choice(
        p_tenant_id, p_legal_entity_id, s.schedule, s.period_unit, s.keep_lengths,
        COALESCE(r.started_at, p_at)) AS c ON TRUE
  ), stepped AS (
    SELECT u.*, CASE
             WHEN u.problem IS NOT NULL THEN 'needs_review'
             WHEN u.started_at IS NULL THEN 'not_started'
             WHEN u.sequence IS NULL THEN 'record'
             WHEN u.version IS NULL THEN 'keeps_result'
             WHEN u.held THEN 'stays_held'
             ELSE 'move' END AS step
      FROM ruled AS u
  ), dated AS (
    SELECT t.*, t.step = 'move' OR t.sequence IS NULL AS derived,
           CASE WHEN t.step IN ('record', 'move')
             THEN private.field_records_period_end(t.started_at, t.period_unit, t.keep_length)
             ELSE t.fixed_until END AS keep_until,
           CASE WHEN t.step IN ('record', 'move')
             THEN private.field_records_period_end(t.started_at, t.period_unit, t.ceiling_length)
             ELSE t.fixed_limit END AS keep_no_longer_than
      FROM stepped AS t
  ), judged AS (
    SELECT d.*, COALESCE(d.problem, CASE WHEN d.keep_no_longer_than <= p_at THEN
                  CASE WHEN d.held THEN 'held_past_limit' ELSE 'past_limit' END END) AS cause
      FROM dated AS d
  )
  SELECT j.record_key, j.recorded_at, j.started_at, j.support_assignment_ids, j.number, j.currency,
         j.rule, CASE WHEN j.derived THEN j.schedule ELSE j.fixed_schedule END,
         CASE WHEN j.derived THEN j.version ELSE j.fixed_version END,
         CASE WHEN j.derived THEN j.choice_version ELSE j.fixed_choice END,
         j.keep_until, j.keep_no_longer_than, j.sequence, j.held, j.step,
         CASE
           WHEN j.cause IS NOT NULL THEN 'needs_review'
           WHEN j.started_at IS NULL THEN 'not_started'
           WHEN j.in_use IS NOT FALSE OR j.keep_until > p_at THEN 'kept'
           ELSE 'period_over' END,
         j.cause,
         CASE
           WHEN j.family = 'working' THEN 'not_applicable'
           WHEN j.withheld IS NOT NULL THEN 'restricted_separate_package_required'
           ELSE 'included_exact' END,
         CASE WHEN j.family <> 'working' THEN j.withheld END
    FROM judged AS j;
$$;

COMMENT ON FUNCTION private.field_record_answers(UUID, UUID, TEXT, TIMESTAMPTZ) IS
  'For each record of a kind: the schedule version, choice and days that count, whether a hold covers it, its state, the one cause for review if there is one, and whether an ordinary copy may hold it. step says what recording results would do. A result that is recorded does not change here; the rest follows from facts that are only ever added (AL-1217).';

-- The same facts for one kind, counted. The digest names exactly the results that recording
-- would write, at most 5,000, so a person can only record what they reviewed.
CREATE FUNCTION private.field_records_review(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_at TIMESTAMPTZ, p_record BOOLEAN, p_impact BOOLEAN
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_records_tenant' USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH answer AS MATERIALIZED (
      SELECT a.*, a.step IN ('record', 'move') AS due
        FROM private.field_record_answers(p_tenant_id, p_legal_entity_id, p_purpose, p_at) AS a
    ), picked AS MATERIALIZED (
      SELECT a.* FROM answer AS a
       WHERE a.due ORDER BY a.started_at, a.record_key COLLATE "C"
       LIMIT CASE WHEN p_record THEN 5000 ELSE 0 END
    ), tally AS MATERIALIZED (
      SELECT a.state, a.cause, a.coverage, a.withheld, a.held, a.due, a.sequence IS NOT NULL AS fixed,
             pg_catalog.count(*) AS records
        FROM answer AS a GROUP BY 1, 2, 3, 4, 5, 6, 7
    ), counted AS (
      SELECT COALESCE(pg_catalog.sum(n.records), 0) AS total,
             COALESCE(pg_catalog.sum(n.records) FILTER (WHERE n.held), 0) AS held,
             COALESCE(pg_catalog.sum(n.records) FILTER (WHERE n.fixed), 0) AS fixed,
             COALESCE(pg_catalog.sum(n.records) FILTER (WHERE n.due), 0) AS due
        FROM tally AS n
    ), batch AS (
      SELECT pg_catalog.count(*) AS records, pg_catalog.count(*) FILTER (WHERE a.step = 'move') AS moves,
             COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_key', a.record_key, 'sequence', COALESCE(a.sequence, 0) + 1,
               'started_at', a.started_at, 'schedule', a.schedule,
               'schedule_version', a.schedule_version, 'choice_version', a.choice_version,
               'keep_until', a.keep_until, 'keep_no_longer_than', a.keep_no_longer_than,
               'held', a.held) ORDER BY a.record_key COLLATE "C"), '[]') AS results
        FROM picked AS a
    )
    SELECT pg_catalog.jsonb_build_object(
             'total', c.total, 'held', c.held, 'fixed', c.fixed, 'due', c.due,
             'states', (
               SELECT COALESCE(pg_catalog.jsonb_object_agg(n.state, n.records), '{}')
                 FROM (SELECT t.state, pg_catalog.sum(t.records) AS records FROM tally AS t GROUP BY 1) AS n),
             'causes', (
               SELECT COALESCE(pg_catalog.jsonb_object_agg(n.cause, n.records), '{}')
                 FROM (SELECT t.cause, pg_catalog.sum(t.records) AS records FROM tally AS t
                        WHERE t.cause IS NOT NULL GROUP BY 1) AS n),
             'coverage', (
               SELECT COALESCE(pg_catalog.jsonb_object_agg(n.coverage, n.records), '{}')
                 FROM (SELECT t.coverage, pg_catalog.sum(t.records) AS records FROM tally AS t GROUP BY 1) AS n),
             'withheld', (
               SELECT COALESCE(pg_catalog.jsonb_object_agg(n.withheld, n.records), '{}')
                 FROM (SELECT t.withheld, pg_catalog.sum(t.records) AS records FROM tally AS t
                        WHERE t.withheld IS NOT NULL GROUP BY 1) AS n),
             -- Sorting and hashing every key costs as much as the answers. Only a command keeps it.
             'impact', CASE WHEN p_impact THEN pg_catalog.jsonb_build_object(
               'schema', 'field_records_impact/1', 'legal_entity_id', p_legal_entity_id,
               'purpose', p_purpose, 'asked_at', p_at,
               'total', c.total, 'recorded', b.records, 'remaining', c.due - b.records,
               'cohorts', (
                 SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n)
                          ORDER BY n.outcome, n.cause, n.schedule, n.schedule_version, n.choice_version), '[]')
                   FROM (
                     SELECT CASE WHEN a.due AND p.record_key IS NULL THEN 'waits' ELSE a.step END AS outcome,
                            a.cause, a.schedule, a.schedule_version, a.choice_version,
                            pg_catalog.count(*) AS records,
                            pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                              pg_catalog.string_agg(a.record_key, E'\n' ORDER BY a.record_key COLLATE "C"),
                              'UTF8')), 'hex') AS keys_sha256
                       FROM answer AS a LEFT JOIN picked AS p ON p.record_key = a.record_key
                      GROUP BY 1, 2, 3, 4, 5) AS n)) END,
             'next', b.records, 'moves', b.moves, 'results', b.results,
             'sha256', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
               pg_catalog.concat_ws('|', p_tenant_id, p_legal_entity_id, p_purpose, b.results),
               'UTF8')), 'hex'))
      FROM batch AS b CROSS JOIN counted AS c);
END;
$$;

COMMENT ON FUNCTION private.field_records_review(UUID, UUID, TEXT, TIMESTAMPTZ, BOOLEAN, BOOLEAN) IS
  'Counts the records of a kind by state, cause and place in a copy. With p_record it gives the results that are due with the digest of exactly those, and with p_impact it sorts every record into the cohorts of an impact manifest (AL-1217).';

-- What counts for a record of each kind whose period starts on a day. One row for each kind, also
-- without a record or a schedule, and one more for each work relationship with its own schedule.
CREATE FUNCTION private.field_records_in_force(p_tenant_id UUID, p_legal_entity_id UUID, p_on TIMESTAMPTZ)
RETURNS TABLE (
  purpose TEXT, kind JSONB, relationship TEXT, jurisdiction TEXT, schedule TEXT, version BIGINT,
  choice_version BIGINT, reviewed_by TEXT, reviewed_on DATE, review_due_on DATE, cause TEXT
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT p.purpose, pg_catalog.to_jsonb(p), w.relationship, le.country_code, s.schedule, s.version,
         c.version, s.reviewed_by, s.reviewed_on, s.review_due_on,
         CASE
           WHEN s.version IS NULL THEN 'no_reviewed_schedule'
           WHEN NOT c.supported THEN 'choice_not_supported'
           WHEN s.review_due_on <= (p_on AT TIME ZONE 'UTC')::DATE THEN 'schedule_review_due' END
    FROM private.field_records_purposes AS p
    JOIN public.legal_entities AS le ON le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
   CROSS JOIN LATERAL (
      SELECT NULL::TEXT AS relationship
      UNION
      SELECT v.relationship FROM private.field_records_schedules AS v
       WHERE v.purpose = p.purpose AND v.jurisdiction = le.country_code AND v.effective_from <= p_on) AS w
    LEFT JOIN LATERAL (
      SELECT v.* FROM private.field_records_schedules AS v
       WHERE v.purpose = p.purpose AND v.jurisdiction = le.country_code
         AND v.relationship IS NOT DISTINCT FROM w.relationship AND v.effective_from <= p_on
       ORDER BY v.version DESC LIMIT 1) AS s ON TRUE
    LEFT JOIN LATERAL private.field_records_choice(
      p_tenant_id, p_legal_entity_id, s.schedule, s.period_unit, s.keep_lengths, p_on) AS c ON TRUE;
$$;

-- For the readiness review of a start (#1220): the rules of today and one digest over them, or
-- null for a question it can't place. p_not_used names the kinds that only serve parts the
-- organization doesn't use. Every other kind is there, also one that a later migration adds.
-- VOLATILE, because it reads the clock: a start may have waited since its statement began.
CREATE FUNCTION private.field_account_records_rules(
  p_tenant_id UUID, p_legal_entity_id UUID, p_not_used TEXT[]
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_records_tenant' USING ERRCODE = '42501';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM private.field_records_purposes AS p WHERE p.purpose = ANY (p_not_used))
     IS DISTINCT FROM pg_catalog.cardinality(p_not_used) THEN
    RETURN NULL;
  END IF;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
             'rulesSha256', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
               pg_catalog.concat_ws('|', p_tenant_id, p_legal_entity_id, pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_array(
                   r.kind, r.jurisdiction, r.schedule, r.version, r.choice_version)
                 ORDER BY r.purpose COLLATE "C", r.relationship COLLATE "C" NULLS FIRST)),
               'UTF8')), 'hex'),
             'kinds', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'purpose', r.purpose, 'family', r.kind -> 'family', 'relationship', r.relationship,
                 'schedule', r.schedule, 'version', r.version, 'choiceVersion', r.choice_version,
                 'reviewedBy', r.reviewed_by, 'reviewedOn', r.reviewed_on,
                 'reviewDueOn', r.review_due_on, 'cause', r.cause)
                 ORDER BY r.purpose COLLATE "C", r.relationship COLLATE "C" NULLS FIRST))
      FROM private.field_records_in_force(
             p_tenant_id, p_legal_entity_id, pg_catalog.clock_timestamp()) AS r
     WHERE r.purpose <> ALL (p_not_used)
    HAVING pg_catalog.count(*) > 0);
END;
$$;

-- For #1220 each time it shows its review, and for the start (#1221) in its own transaction.
CREATE FUNCTION private.field_account_records_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_not_used TEXT[], p_rules_sha256 TEXT
)
RETURNS TEXT[] LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_rules JSONB := private.field_account_records_rules(p_tenant_id, p_legal_entity_id, p_not_used);
BEGIN
  IF v_rules IS NULL THEN
    RETURN ARRAY['records_scope_unknown'];
  END IF;
  RETURN ARRAY(
    SELECT k.kind ->> 'cause' FROM pg_catalog.jsonb_array_elements(v_rules -> 'kinds') AS k (kind)
     WHERE k.kind ->> 'cause' IS NOT NULL
    UNION
    SELECT 'records_rules_changed' WHERE v_rules ->> 'rulesSha256' IS DISTINCT FROM p_rules_sha256
    ORDER BY 1);
END;
$$;

COMMENT ON FUNCTION private.field_account_records_faults(UUID, UUID, TEXT[], TEXT) IS
  'What stands against the records rules that somebody reviewed for a start, by the digest of private.field_account_records_rules. An empty list means no objection. It never means that anything may start (AL-1217, for #1220 and #1221).';

CREATE FUNCTION private.field_records_staff_name(p_tenant_id UUID, p_user_id UUID)
RETURNS TEXT LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
           WHEN y.security_level NOT IN ('standard', 'sensitive')
             THEN COALESCE(NULLIF(pg_catalog.btrim(y.public_alias), ''), 'Name withheld')
           ELSE COALESCE(NULLIF(private.profile_display_name(who.id), who.id::TEXT), 'Name not set') END
    FROM (SELECT p_user_id AS id) AS who
    LEFT JOIN LATERAL (
      SELECT party.security_level, party.public_alias
        FROM pg_catalog.unnest(private.person_logins(who.id)) AS login(user_id)
        JOIN public.account_links AS link ON link.tenant_id = p_tenant_id AND link.user_id = login.user_id
        JOIN public.parties AS party ON party.tenant_id = link.tenant_id AND party.id = link.party_id
       ORDER BY (party.security_level IN ('standard', 'sensitive')) IS TRUE, party.public_alias
       LIMIT 1
    ) AS y ON TRUE;
$$;

CREATE FUNCTION private.staff_field_records(
  p_tenant_id UUID, p_allowed UUID[], p_capabilities TEXT[], p_at TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_records_tenant' USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'id', le.id, 'name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
             'jurisdiction', le.country_code,
             'kinds', (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'purpose', p.purpose, 'family', p.family,
                          'readable', p.read_capability = ANY (p_capabilities))
                        || CASE WHEN p.read_capability = ANY (p_capabilities) THEN
                             private.staff_field_records_kind(p_tenant_id, le.id, p.purpose, p_at)
                           ELSE '{}' END
                        ORDER BY p.purpose COLLATE "C")
                 FROM private.field_records_purposes AS p),
             'holds', (
               SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        'id', h.id, 'family', h.family, 'supportAssignmentId', h.support_assignment_id,
                        'label', CASE WHEN NOT EXISTS (
                          SELECT 1 FROM private.field_support_participants AS q
                            LEFT JOIN public.parties AS y ON y.tenant_id = q.tenant_id AND y.id = q.party_id
                           WHERE q.tenant_id = h.tenant_id AND q.support_assignment_id = h.support_assignment_id
                             AND private.field_records_withheld(y.security_level, y.security_level_source) IS NOT NULL)
                        THEN a.label END,
                        'basis', h.basis, 'reference', h.reference, 'placedAt', h.placed_at,
                        'placedBy', private.field_records_staff_name(h.tenant_id, h.placed_by),
                        'reviewOn', h.review_on,
                        'reviewDue', h.review_on <= (p_at AT TIME ZONE 'UTC')::DATE)
                        ORDER BY h.placed_at, h.id), '[]')
                 FROM private.field_records_holds AS h
                 LEFT JOIN private.field_support_assignments AS a
                   ON a.tenant_id = h.tenant_id AND a.legal_entity_id = h.legal_entity_id
                  AND a.id = h.support_assignment_id
                WHERE h.tenant_id = le.tenant_id AND h.legal_entity_id = le.id
                  AND NOT EXISTS (
                    SELECT 1 FROM private.field_records_hold_releases AS x
                     WHERE x.tenant_id = h.tenant_id AND x.legal_entity_id = h.legal_entity_id
                       AND x.hold_id = h.id)))
             ORDER BY COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name), le.id)
      FROM public.legal_entities AS le
     WHERE le.tenant_id = p_tenant_id AND le.id = ANY (p_allowed));
END;
$$;

CREATE FUNCTION private.staff_field_records_kind(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_at TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  -- MATERIALIZED: without it the review runs again for each field that is read from it.
  WITH review AS MATERIALIZED (
    SELECT private.field_records_review(p_tenant_id, p_legal_entity_id, p_purpose, p_at, TRUE, FALSE) AS view
  )
  SELECT pg_catalog.jsonb_build_object(
           'startsFrom', p.starts_from, 'refersTo', p.refers_to,
           'total', r.view -> 'total', 'held', r.view -> 'held', 'fixed', r.view -> 'fixed',
           'due', r.view -> 'due', 'states', r.view -> 'states', 'causes', r.view -> 'causes',
           'coverage', r.view -> 'coverage', 'withheld', r.view -> 'withheld',
           'ruleCauses', (
             SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT f.cause), '[]')
               FROM private.field_records_in_force(p_tenant_id, p_legal_entity_id, p_at) AS f
              WHERE f.purpose = p.purpose AND f.cause IS NOT NULL),
           'next', pg_catalog.jsonb_build_object(
             'records', r.view -> 'next', 'moves', r.view -> 'moves', 'sha256', r.view -> 'sha256'),
           'schedules', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'schedule', s.schedule, 'version', s.version,
                      'inEffect', s.effective_from <= p_at AND NOT EXISTS (
                        SELECT 1 FROM private.field_records_schedules AS n
                         WHERE n.schedule = s.schedule AND n.version > s.version
                           AND n.effective_from <= p_at),
                      'effectiveFrom', s.effective_from, 'relationship', s.relationship,
                      'unit', s.period_unit, 'keepAtLeast', s.floor_length,
                      'keepAtMost', s.ceiling_length, 'lengths', s.keep_lengths,
                      'keptBecause', s.kept_because, 'useLimits', s.use_limits, 'copies', s.copies,
                      'sources', s.sources, 'reviewedBy', s.reviewed_by, 'reviewedOn', s.reviewed_on,
                      'reviewDueOn', s.review_due_on,
                      'movesEarlierResults', s.earlier_results = 'move')
                      ORDER BY s.schedule COLLATE "C", s.version DESC), '[]')
               FROM private.field_records_schedules AS s
              WHERE s.purpose = p.purpose AND s.jurisdiction = le.country_code),
           'choices', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'schedule', c.schedule, 'version', c.version, 'length', c.keep_length,
                      'unit', s.period_unit, 'reason', c.reason, 'effectiveAt', c.effective_at,
                      'chosenBy', private.field_records_staff_name(c.tenant_id, c.recorded_by))
                      ORDER BY c.schedule COLLATE "C"), '[]')
               FROM private.field_records_choices AS c
               JOIN private.field_records_schedules AS s
                 ON s.schedule = c.schedule AND s.version = c.schedule_version
              WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id
                AND s.purpose = p.purpose AND s.jurisdiction = le.country_code
                AND NOT EXISTS (
                  SELECT 1 FROM private.field_records_choices AS n
                   WHERE n.tenant_id = c.tenant_id AND n.legal_entity_id = c.legal_entity_id
                     AND n.schedule = c.schedule AND n.version > c.version)))
    FROM private.field_records_purposes AS p
    JOIN public.legal_entities AS le ON le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
   CROSS JOIN review AS r
   WHERE p.purpose = p_purpose;
$$;

-- A record about a protected or unreviewed person shows only what it is and why it is left out.
CREATE FUNCTION private.staff_field_record_list(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_cause TEXT, p_before TEXT, p_at TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_field_records_tenant' USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH answer AS MATERIALIZED (
      SELECT * FROM private.field_record_answers(p_tenant_id, p_legal_entity_id, p_purpose, p_at)
    ), edge AS (
      SELECT a.recorded_at, a.record_key COLLATE "C" AS record_key FROM answer AS a
       WHERE a.record_key = p_before
    ), page AS (
      SELECT a.* FROM answer AS a
       WHERE (p_cause IS NULL OR p_cause IN (a.cause, a.withheld))
         AND (p_before IS NULL
              OR (a.recorded_at, a.record_key COLLATE "C") < (SELECT e.recorded_at, e.record_key FROM edge AS e))
       ORDER BY a.recorded_at DESC, a.record_key COLLATE "C" DESC LIMIT 51
    ), shown AS (
      SELECT p.* FROM page AS p ORDER BY p.recorded_at DESC, p.record_key COLLATE "C" DESC LIMIT 50
    )
    SELECT CASE WHEN p_before IS NULL OR EXISTS (SELECT 1 FROM edge) THEN
             pg_catalog.jsonb_build_object(
               'outcome', 'found', 'hasMore', (SELECT pg_catalog.count(*) > 50 FROM page),
               'records', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'key', s.record_key, 'recordedAt', s.recorded_at, 'startedAt', s.started_at,
                 'keepUntil', s.keep_until, 'keepNoLongerThan', s.keep_no_longer_than,
                 'fixed', s.sequence IS NOT NULL, 'held', s.held, 'state', s.state, 'cause', s.cause,
                 'coverage', s.coverage, 'withheld', s.withheld, 'number', s.number,
                 'currency', s.currency, 'rule', s.rule,
                 'supportAssignments', COALESCE(pg_catalog.cardinality(s.support_assignment_ids), 0),
                 'labels', CASE WHEN s.withheld IS NULL AND pg_catalog.cardinality(s.support_assignment_ids) <= 3 THEN (
                   SELECT COALESCE(pg_catalog.jsonb_agg(a.label ORDER BY a.label, a.id), '[]')
                     FROM private.field_support_assignments AS a
                    WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
                      AND a.id = ANY (s.support_assignment_ids)) ELSE '[]' END)
                 ORDER BY s.recorded_at DESC, s.record_key COLLATE "C" DESC), '[]'))
           ELSE pg_catalog.jsonb_build_object('outcome', 'not_found') END
      FROM shown AS s);
END;
$$;

DO $functions$
DECLARE
  v_function REGPROCEDURE;
BEGIN
  FOR v_function IN
    SELECT p.oid::REGPROCEDURE FROM pg_catalog.pg_proc AS p
     WHERE p.pronamespace = 'private'::REGNAMESPACE
       AND p.proname ~ '^(field_records|field_record_answers|field_account_records_|staff_field_record)'
  LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_function);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_function);
  END LOOP;
END;
$functions$;

GRANT EXECUTE ON FUNCTION private.field_records_review(UUID, UUID, TEXT, TIMESTAMPTZ, BOOLEAN, BOOLEAN) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_records_rules(UUID, UUID, TEXT[]) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_records_faults(UUID, UUID, TEXT[], TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.staff_field_records(UUID, UUID[], TEXT[], TIMESTAMPTZ) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.staff_field_record_list(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO tenant_guard;

-- What every command below does before it reads or writes a record: false when the Legal Entity
-- is not one of the caller's.
CREATE FUNCTION tenant_guard.lock_field_records(p_ctx tenant_guard.command_context, p_legal_entity_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(p_ctx, 'field_accounts.manage_records');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = p_ctx.tenant_id AND g.assignment_id = p_ctx.assignment_id
     AND g.withdrawn_at IS NULL AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
   ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(p_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN FALSE;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_records:' || p_ctx.tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));
  PERFORM private.require_fresh_staff_proof(p_ctx.tenant_id, p_ctx.actor_id);
  RETURN TRUE;
END;
$$;
ALTER FUNCTION tenant_guard.lock_field_records(tenant_guard.command_context, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_field_records(tenant_guard.command_context, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_field_records(tenant_guard.command_context, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_records(p_tenant_id UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_at TIMESTAMPTZ;
  v_entities JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_records');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_records');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  v_at := pg_catalog.clock_timestamp();

  v_entities := private.staff_field_records(
    v_ctx.tenant_id, authz.assignment_legal_entities(v_ctx.assignment_id),
    authz.assignment_capabilities(v_ctx.assignment_id), v_at);
  IF v_entities IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'observedAt', v_at, 'legalEntities', v_entities);
END;
$$;

CREATE FUNCTION tenant_guard.read_field_record_list(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_cause TEXT, p_before TEXT
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_records');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_records');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE
     OR NOT EXISTS (
       SELECT 1 FROM private.field_records_purposes AS p
        WHERE p.purpose = p_purpose AND p.family <> 'working'
          AND p.read_capability = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN private.staff_field_record_list(
    v_ctx.tenant_id, p_legal_entity_id, p_purpose, p_cause, p_before, pg_catalog.clock_timestamp());
END;
$$;

CREATE FUNCTION tenant_guard.save_field_records_period(
  p_tenant_id UUID, p_legal_entity_id UUID, p_schedule TEXT, p_schedule_version BIGINT,
  p_expected_version BIGINT, p_keep_length INTEGER, p_reason TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_schedule private.field_records_schedules;
  v_prior private.field_records_impacts;
  v_choice private.field_records_choices;
  v_latest private.field_records_choices;
  v_now TIMESTAMPTZ;
  v_content TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_records');
  IF p_schedule IS NULL OR p_schedule_version IS NULL OR p_keep_length IS NULL OR p_reason IS NULL
     OR (p_expected_version BETWEEN 0 AND 9007199254740990) IS NOT TRUE
     OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_records_period' USING ERRCODE = '22023';
  END IF;
  IF NOT tenant_guard.lock_field_records(v_ctx, p_legal_entity_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_now := pg_catalog.clock_timestamp();
  SELECT s.* INTO v_schedule
    FROM private.field_records_schedules AS s
    JOIN private.field_records_purposes AS p ON p.purpose = s.purpose
    JOIN public.legal_entities AS le
      ON le.tenant_id = v_ctx.tenant_id AND le.id = p_legal_entity_id AND le.country_code = s.jurisdiction
   WHERE s.schedule = p_schedule AND s.effective_from <= v_now
     AND p.read_capability = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
   ORDER BY s.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_latest FROM private.field_records_choices AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.schedule = p_schedule
   ORDER BY c.version DESC LIMIT 1;
  SELECT * INTO v_prior FROM private.field_records_impacts AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.command_id = p_command_id;
  IF FOUND THEN
    IF v_prior.recorded_by <> v_ctx.actor_id OR v_prior.recorded_by_assignment_id <> v_ctx.assignment_id
       OR v_prior.legal_entity_id <> p_legal_entity_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    SELECT * INTO v_choice FROM private.field_records_choices AS c
     WHERE c.tenant_id = v_ctx.tenant_id AND c.command_id = p_command_id;
    IF (v_choice.schedule, v_choice.schedule_version, v_choice.version, v_choice.keep_length, v_choice.reason)
       IS DISTINCT FROM (p_schedule, p_schedule_version, p_expected_version + 1, p_keep_length, p_reason) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'version', v_choice.version,
                                         'superseded', v_latest.version > v_choice.version);
  END IF;

  IF v_schedule.version <> p_schedule_version OR COALESCE(v_latest.version, 0) <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;
  IF p_keep_length <> ALL (v_schedule.keep_lengths) THEN
    RAISE EXCEPTION 'invalid_records_period' USING ERRCODE = '22023';
  END IF;
  IF v_now <= v_latest.effective_at THEN
    RAISE EXCEPTION 'records_clock_unavailable' USING ERRCODE = '40001';
  END IF;

  INSERT INTO private.field_records_choices (
    tenant_id, legal_entity_id, schedule, version, schedule_version, keep_length, reason, effective_at,
    recorded_by, recorded_by_assignment_id, command_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_schedule, p_expected_version + 1, p_schedule_version, p_keep_length,
    p_reason, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  ) ON CONFLICT (tenant_id, command_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_content := (private.field_records_review(
    v_ctx.tenant_id, p_legal_entity_id, v_schedule.purpose, v_now, FALSE, TRUE) -> 'impact')::TEXT;
  INSERT INTO private.field_records_impacts (
    tenant_id, legal_entity_id, command_id, purpose, change, content, content_sha256,
    recorded_at, recorded_by, recorded_by_assignment_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_command_id, v_schedule.purpose, 'period_chosen', v_content,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex'),
    v_now, v_ctx.actor_id, v_ctx.assignment_id
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_records_period_chosen', 'legal_entity',
          p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id, 'correlation_id', p_correlation_id,
            'schedule', p_schedule, 'schedule_version', p_schedule_version, 'version', p_expected_version + 1,
            'keep_length', p_keep_length, 'period_unit', v_schedule.period_unit, 'effective_at', v_now
          ));
  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'version', p_expected_version + 1, 'superseded', FALSE);
END;
$$;

CREATE FUNCTION tenant_guard.place_field_records_hold(
  p_tenant_id UUID, p_legal_entity_id UUID, p_family TEXT, p_support_assignment_id UUID, p_basis TEXT,
  p_reference TEXT, p_review_on DATE, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior private.field_records_holds;
  v_now TIMESTAMPTZ;
  v_hold_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_records');
  IF p_basis IS NULL OR p_reference IS NULL OR p_review_on IS NULL
     OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_records_hold' USING ERRCODE = '22023';
  END IF;
  IF NOT tenant_guard.lock_field_records(v_ctx, p_legal_entity_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_prior FROM private.field_records_holds AS h
   WHERE h.tenant_id = v_ctx.tenant_id AND h.command_id = p_command_id;
  IF FOUND THEN
    IF v_prior.placed_by <> v_ctx.actor_id OR v_prior.placed_by_assignment_id <> v_ctx.assignment_id
       OR v_prior.legal_entity_id <> p_legal_entity_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    IF (v_prior.family, v_prior.support_assignment_id, v_prior.basis, v_prior.reference, v_prior.review_on)
       IS DISTINCT FROM (p_family, p_support_assignment_id, p_basis, p_reference, p_review_on) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'holdId', v_prior.id, 'released', EXISTS (
      SELECT 1 FROM private.field_records_hold_releases AS x
       WHERE x.tenant_id = v_prior.tenant_id AND x.legal_entity_id = v_prior.legal_entity_id
         AND x.hold_id = v_prior.id));
  END IF;

  IF p_support_assignment_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.field_support_assignments AS a
     WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = p_legal_entity_id
       AND a.id = p_support_assignment_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF p_review_on < (v_now AT TIME ZONE 'UTC')::DATE THEN
    RAISE EXCEPTION 'invalid_records_hold' USING ERRCODE = '22023';
  END IF;
  v_hold_id := pg_catalog.gen_random_uuid();

  INSERT INTO private.field_records_holds (
    tenant_id, legal_entity_id, id, family, support_assignment_id, basis, reference, review_on, placed_at,
    placed_by, placed_by_assignment_id, command_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, v_hold_id, p_family, p_support_assignment_id, p_basis, p_reference,
    p_review_on, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  ) ON CONFLICT (tenant_id, command_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- The reference can name a matter or a person, so it stays with the hold.
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_records_hold_placed', 'legal_entity',
          p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id, 'correlation_id', p_correlation_id,
            'hold_id', v_hold_id, 'family', p_family, 'support_assignment_id', p_support_assignment_id,
            'basis', p_basis, 'review_on', p_review_on
          ));
  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'holdId', v_hold_id, 'released', FALSE);
END;
$$;

CREATE FUNCTION tenant_guard.release_field_records_hold(
  p_tenant_id UUID, p_legal_entity_id UUID, p_hold_id UUID, p_reason TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior private.field_records_hold_releases;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_records');
  IF p_hold_id IS NULL OR p_reason IS NULL OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_records_hold' USING ERRCODE = '22023';
  END IF;
  IF NOT tenant_guard.lock_field_records(v_ctx, p_legal_entity_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_prior FROM private.field_records_hold_releases AS x
   WHERE x.tenant_id = v_ctx.tenant_id AND x.command_id = p_command_id;
  IF FOUND THEN
    IF v_prior.released_by <> v_ctx.actor_id OR v_prior.released_by_assignment_id <> v_ctx.assignment_id
       OR v_prior.legal_entity_id <> p_legal_entity_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', CASE
      WHEN v_prior.hold_id = p_hold_id AND v_prior.reason = p_reason THEN 'exact_replay'
      ELSE 'semantic_conflict' END);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.field_records_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id AND h.legal_entity_id = p_legal_entity_id AND h.id = p_hold_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.field_records_hold_releases AS x
     WHERE x.tenant_id = v_ctx.tenant_id AND x.legal_entity_id = p_legal_entity_id AND x.hold_id = p_hold_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_released');
  END IF;

  INSERT INTO private.field_records_hold_releases (
    tenant_id, legal_entity_id, hold_id, reason, released_at, released_by, released_by_assignment_id, command_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_hold_id, p_reason, pg_catalog.clock_timestamp(),
    v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  ) ON CONFLICT (tenant_id, command_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_records_hold_released', 'legal_entity',
          p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id, 'correlation_id', p_correlation_id,
            'hold_id', p_hold_id, 'reason', p_reason
          ));
  RETURN pg_catalog.jsonb_build_object('outcome', 'applied');
END;
$$;

CREATE FUNCTION tenant_guard.record_field_record_results(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_reviewed_sha256 TEXT,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior private.field_records_impacts;
  v_now TIMESTAMPTZ;
  v_review JSONB;
  v_content TEXT;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_records');
  IF p_purpose IS NULL OR (p_reviewed_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_records_results' USING ERRCODE = '22023';
  END IF;
  IF NOT tenant_guard.lock_field_records(v_ctx, p_legal_entity_id) OR NOT EXISTS (
    SELECT 1 FROM private.field_records_purposes AS p
     WHERE p.purpose = p_purpose
       AND p.read_capability = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_prior FROM private.field_records_impacts AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.command_id = p_command_id;
  IF FOUND THEN
    IF v_prior.recorded_by <> v_ctx.actor_id OR v_prior.recorded_by_assignment_id <> v_ctx.assignment_id
       OR v_prior.legal_entity_id <> p_legal_entity_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    IF v_prior.purpose <> p_purpose OR v_prior.reviewed_sha256 IS DISTINCT FROM p_reviewed_sha256 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'recorded', v_prior.content::JSONB -> 'recorded',
      'remaining', v_prior.content::JSONB -> 'remaining');
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_review := private.field_records_review(v_ctx.tenant_id, p_legal_entity_id, p_purpose, v_now, TRUE, TRUE);
  IF v_review ->> 'sha256' <> p_reviewed_sha256 OR v_review -> 'results' = '[]' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;
  v_content := (v_review -> 'impact')::TEXT;
  v_answer := pg_catalog.jsonb_build_object(
    'recorded', v_review -> 'next', 'remaining', v_review #> '{impact,remaining}');

  INSERT INTO private.field_records_impacts (
    tenant_id, legal_entity_id, command_id, purpose, change, reviewed_sha256, content, content_sha256,
    recorded_at, recorded_by, recorded_by_assignment_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_command_id, p_purpose, 'results_recorded', p_reviewed_sha256, v_content,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex'),
    v_now, v_ctx.actor_id, v_ctx.assignment_id
  ) ON CONFLICT (tenant_id, command_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  INSERT INTO private.field_records_results (
    tenant_id, legal_entity_id, purpose, record_key, sequence, started_at, schedule, schedule_version,
    choice_version, keep_until, keep_no_longer_than, held, command_id
  )
  SELECT v_ctx.tenant_id, p_legal_entity_id, p_purpose, r.record_key, r.sequence, r.started_at, r.schedule,
         r.schedule_version, r.choice_version, r.keep_until, r.keep_no_longer_than, r.held, p_command_id
    FROM pg_catalog.jsonb_to_recordset(v_review -> 'results') AS r (
      record_key TEXT, sequence BIGINT, started_at TIMESTAMPTZ, schedule TEXT, schedule_version BIGINT,
      choice_version BIGINT, keep_until TIMESTAMPTZ, keep_no_longer_than TIMESTAMPTZ, held BOOLEAN);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_records_results_recorded', 'legal_entity',
          p_legal_entity_id::TEXT, v_answer || pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id, 'correlation_id', p_correlation_id,
            'purpose', p_purpose, 'reviewed_sha256', p_reviewed_sha256
          ));
  RETURN v_answer || pg_catalog.jsonb_build_object('outcome', 'applied');
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_records(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_records(UUID) TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.read_field_record_list(UUID, UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_record_list(UUID, UUID, TEXT, TEXT, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.save_field_records_period(
  UUID, UUID, TEXT, BIGINT, BIGINT, INTEGER, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_field_records_period(
  UUID, UUID, TEXT, BIGINT, BIGINT, INTEGER, TEXT, UUID, UUID) TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.place_field_records_hold(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, DATE, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.place_field_records_hold(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, DATE, UUID, UUID) TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.release_field_records_hold(UUID, UUID, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.release_field_records_hold(UUID, UUID, UUID, TEXT, UUID, UUID) TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.record_field_record_results(UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_field_record_results(UUID, UUID, TEXT, TEXT, UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_records(p_tenant_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.read_field_records(p_tenant_id);
$$;
ALTER FUNCTION public.read_field_records(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_records(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_records(UUID) TO authenticated;

CREATE FUNCTION public.read_field_record_list(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_cause TEXT, p_before TEXT
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.read_field_record_list(p_tenant_id, p_legal_entity_id, p_purpose, p_cause, p_before);
$$;
ALTER FUNCTION public.read_field_record_list(UUID, UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_record_list(UUID, UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_record_list(UUID, UUID, TEXT, TEXT, TEXT) TO authenticated;

CREATE FUNCTION public.save_field_records_period(
  p_tenant_id UUID, p_legal_entity_id UUID, p_schedule TEXT, p_schedule_version BIGINT,
  p_expected_version BIGINT, p_keep_length INTEGER, p_reason TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.save_field_records_period(
    p_tenant_id, p_legal_entity_id, p_schedule, p_schedule_version, p_expected_version, p_keep_length,
    p_reason, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.save_field_records_period(
  UUID, UUID, TEXT, BIGINT, BIGINT, INTEGER, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_field_records_period(
  UUID, UUID, TEXT, BIGINT, BIGINT, INTEGER, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_field_records_period(
  UUID, UUID, TEXT, BIGINT, BIGINT, INTEGER, TEXT, UUID, UUID) TO authenticated;

CREATE FUNCTION public.place_field_records_hold(
  p_tenant_id UUID, p_legal_entity_id UUID, p_family TEXT, p_support_assignment_id UUID, p_basis TEXT,
  p_reference TEXT, p_review_on DATE, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.place_field_records_hold(
    p_tenant_id, p_legal_entity_id, p_family, p_support_assignment_id, p_basis, p_reference, p_review_on,
    p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.place_field_records_hold(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, DATE, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.place_field_records_hold(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, DATE, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.place_field_records_hold(
  UUID, UUID, TEXT, UUID, TEXT, TEXT, DATE, UUID, UUID) TO authenticated;

CREATE FUNCTION public.release_field_records_hold(
  p_tenant_id UUID, p_legal_entity_id UUID, p_hold_id UUID, p_reason TEXT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.release_field_records_hold(
    p_tenant_id, p_legal_entity_id, p_hold_id, p_reason, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.release_field_records_hold(UUID, UUID, UUID, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_field_records_hold(UUID, UUID, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_field_records_hold(UUID, UUID, UUID, TEXT, UUID, UUID) TO authenticated;

CREATE FUNCTION public.record_field_record_results(
  p_tenant_id UUID, p_legal_entity_id UUID, p_purpose TEXT, p_reviewed_sha256 TEXT,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.record_field_record_results(
    p_tenant_id, p_legal_entity_id, p_purpose, p_reviewed_sha256, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.record_field_record_results(UUID, UUID, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_field_record_results(UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_field_record_results(UUID, UUID, TEXT, TEXT, UUID, UUID) TO authenticated;

DO $capability$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
  v_finance CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.manage_people''),\n';
  v_admin CONSTANT TEXT := E'      (''tenant_administration'', ''field_accounts.manage_assignments''),\n';
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_text, v_finance)) <> 2
     OR pg_catalog.cardinality(pg_catalog.string_to_array(v_text, v_admin)) <> 2
     OR pg_catalog.strpos(v_text, 'field_accounts.manage_records') > 0 THEN
    RAISE EXCEPTION 'unexpected_assignment_capabilities' USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_text,
    v_finance, v_finance || E'      (''staff_finance'', ''field_accounts.manage_records''),\n'),
    v_admin, E'      (''tenant_administration'', ''field_accounts.manage_records''),\n' || v_admin);
END;
$capability$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
