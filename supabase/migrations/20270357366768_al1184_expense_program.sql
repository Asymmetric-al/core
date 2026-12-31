-- EXPAND-EXCEPTION: The function REVOKEs clear default grants on functions this file creates or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. issue=AL-1184
-- AL-1184 (Phase 21, P21-52, first part): an organization can set up an Expense
-- Program for one Legal Entity (D13, ADR-0102). Off is the default, and off is
-- the absence of a row: nothing is backfilled, so nobody has a program.
--
-- 1. private.expense_program_versions: one appended row for each time finance
--    turns the program on, changes it or turns it off. An "on" row holds what
--    claims will need: the first day, the entity's time zone, the confirmed
--    Field Account currency, the closed set of rules and the one reviewer. An
--    "off" row holds none of the last three. No row is ever changed or removed.
-- 2. private.expense_program_version_on(tenant, entity, day): which version
--    counts on a day, the newest of those that had begun. A version that was
--    replaced before its first day never begins, so only the newest plan can
--    still start. A version that had begun keeps its past days.
--    private.expense_program_time_zone(tenant, entity): the zone those days are
--    in, never UTC. The first version pins the entity's zone for the program
--    (ADR-0102, "the Legal Entity's pinned business timezone"). A later change
--    of the entity's zone therefore moves no day and brings no program back.
-- 3. private.expense_program_can_start(tenant, entity): whether the program may
--    be turned on. Only in a disposable or shared environment, because nobody
--    can decide about a claim yet. The slice that delivers the reviewer's
--    decision (#1192) replaces this function.
-- 4. private.expense_reviewer_problem(tenant, entity, assignment): why a staff
--    assignment can't review for an entity, or null. A person who takes part in
--    a support assignment there is refused, whether or not they may open it: by
--    Party, not by login (ADR-0102: nobody with an interest reviews).
-- 5. tenant_guard.read_expense_program and tenant_guard.save_expense_program
--    (expenses.manage_program), with their public wrappers. Both answer only
--    for the Legal Entities the caller's assignment holds. Saving "on" also
--    needs expenses.activate_program and expenses.assign_reviewer. Turning off
--    or replacing a start before its first day needs expenses.cancel_program.
--    The live assignment is locked for reads, writes and repeated commands.
--    Each new "on" must match the reviewed program zone and confirmed currency.
--    FOR UPDATE on the Legal Entity waits for changes to its tax time zone and
--    for the foreign key's KEY SHARE on new currency versions. Read both in
--    fresh statements after that wait, before assigning the first day.
-- 6. authz.assignment_capabilities(uuid), replaced whole: finance staff hold
--    those four rights and expenses.review, as
--    packages/auth/capabilities/bundles.ts reads.
--
-- No claim, receipt, approval, payment, notice or balance is made here, and no
-- missionary gets a right, a page or an answer from it.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants,
-- public.legal_entities, private.field_account_default_currencies and
-- authz.memberships while the empty table is created. lock_timeout = '5s'
-- stops rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.expense_program_versions') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1184-expense-program.md.
-- Down: rollback_20270357366768_al1184_expense_program.sql, which refuses while
-- the table holds a row.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.expense_program_versions (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  version BIGINT NOT NULL
    CONSTRAINT expense_program_versions_version_check CHECK (version >= 1),
  state TEXT NOT NULL
    CONSTRAINT expense_program_versions_state_check CHECK (state IN ('on', 'off')),
  starts_on DATE NOT NULL
    CONSTRAINT expense_program_versions_starts_on_check CHECK (starts_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  time_zone TEXT NOT NULL
    CONSTRAINT expense_program_versions_time_zone_check CHECK (pg_catalog.btrim(time_zone) <> ''),
  currency TEXT,
  currency_version BIGINT,
  rules JSONB
    CONSTRAINT expense_program_versions_rules_check CHECK (
      rules = '{"rules_version": 1, "required": ["business_purpose", "merchant", "incurred_on", "amount", "currency", "paid_by_claimant"]}'::JSONB
    ),
  reviewer_assignment_id UUID,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, version),
  CONSTRAINT expense_program_versions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT expense_program_versions_complete_check CHECK (
    pg_catalog.num_nonnulls(currency, currency_version, rules, reviewer_assignment_id)
      = CASE state WHEN 'on' THEN 4 ELSE 0 END
  ),
  CONSTRAINT expense_program_versions_legal_entity_same_tenant_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT expense_program_versions_confirmed_currency_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency_version, currency)
    REFERENCES private.field_account_default_currencies (tenant_id, legal_entity_id, version, currency)
    ON DELETE RESTRICT,
  CONSTRAINT expense_program_versions_reviewer_same_tenant_fk
    FOREIGN KEY (tenant_id, reviewer_assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.expense_program_versions OWNER TO postgres;
ALTER TABLE private.expense_program_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.expense_program_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.expense_program_versions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.expense_program_versions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.expense_program_versions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER expense_program_versions_no_mutate
  BEFORE UPDATE OR DELETE ON private.expense_program_versions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_program_versions
  ENABLE ALWAYS TRIGGER expense_program_versions_no_mutate;

CREATE TRIGGER expense_program_versions_no_truncate
  BEFORE TRUNCATE ON private.expense_program_versions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.expense_program_versions
  ENABLE ALWAYS TRIGGER expense_program_versions_no_truncate;

COMMENT ON TABLE private.expense_program_versions IS
  'A Legal Entity''s Expense Program, one appended row each time finance turns it on, changes it or turns it off. No row means off (AL-1184).';

CREATE INDEX expense_program_versions_reviewer_idx
  ON private.expense_program_versions (tenant_id, reviewer_assignment_id);

CREATE FUNCTION private.expense_program_version_on(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_day DATE
)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.max(v.version)
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = p_tenant_id
     AND v.legal_entity_id = p_legal_entity_id
     AND v.starts_on <= p_day
     AND NOT EXISTS (
       SELECT 1
         FROM private.expense_program_versions AS later
        WHERE later.tenant_id = v.tenant_id
          AND later.legal_entity_id = v.legal_entity_id
          AND later.version > v.version
          AND (later.recorded_at AT TIME ZONE v.time_zone)::DATE < v.starts_on
     );
$$;

ALTER FUNCTION private.expense_program_version_on(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_program_version_on(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_program_version_on(UUID, UUID, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.expense_program_version_on(UUID, UUID, DATE) IS
  'The version of an Expense Program that counts on a day in the program''s time zone: the newest one that had begun. A version replaced before its first day never begins. Null means no version had begun, which is off (AL-1184).';

CREATE FUNCTION private.expense_program_time_zone(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT v.time_zone
        FROM private.expense_program_versions AS v
       WHERE v.tenant_id = p_tenant_id
         AND v.legal_entity_id = p_legal_entity_id
       ORDER BY v.version
       LIMIT 1
    ),
    (
      SELECT NULLIF(pg_catalog.btrim(le.tax_time_zone), '')
        FROM public.legal_entities AS le
       WHERE le.tenant_id = p_tenant_id
         AND le.id = p_legal_entity_id
    )
  );
$$;

ALTER FUNCTION private.expense_program_time_zone(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_program_time_zone(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_program_time_zone(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.expense_program_time_zone(UUID, UUID) IS
  'The time zone an Expense Program counts its days in: the one its first version recorded, or the entity''s own before there is a version. A later change of the entity''s zone moves no day of the program (AL-1184, ADR-0102).';

CREATE FUNCTION private.expense_program_can_start(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(private.environment_kind() IN ('disposable', 'shared'), FALSE);
$$;

ALTER FUNCTION private.expense_program_can_start(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_program_can_start(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_program_can_start(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.expense_program_can_start(UUID, UUID) IS
  'Whether a Legal Entity may turn its Expense Program on. No in production and without an environment marker, because nobody can decide about a claim yet. The slice that delivers the decision (#1192) replaces this function (AL-1184).';

CREATE FUNCTION private.expense_reviewer_problem(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_assignment_id UUID
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN NOT EXISTS (
             SELECT 1
               FROM authz.memberships AS m
              WHERE m.tenant_id = p_tenant_id
                AND m.id = p_assignment_id
                AND m.role = 'staff'
                AND 'expenses.review' = ANY (authz.assignment_capabilities(m.id))
                AND p_legal_entity_id = ANY (authz.assignment_legal_entities(m.id))
           ) THEN 'reviewer_not_eligible'
           WHEN EXISTS (
             SELECT 1
               FROM authz.memberships AS m
               JOIN public.account_links AS reviewer
                 ON reviewer.tenant_id = m.tenant_id
                AND reviewer.user_id = m.user_id
               JOIN private.field_support_participants AS p
                 ON p.tenant_id = m.tenant_id
                AND p.party_id = reviewer.party_id
                AND p.legal_entity_id = p_legal_entity_id
               LEFT JOIN LATERAL private.field_support_effective_end(p.id) AS e ON TRUE
              WHERE m.tenant_id = p_tenant_id
                AND m.id = p_assignment_id
                AND (e.ends_at IS NULL OR e.ends_at > pg_catalog.clock_timestamp())
           ) THEN 'reviewer_could_claim'
         END;
$$;

ALTER FUNCTION private.expense_reviewer_problem(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.expense_reviewer_problem(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.expense_reviewer_problem(UUID, UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.expense_reviewer_problem(UUID, UUID, UUID) IS
  'Why a staff assignment can''t review expenses for a Legal Entity: it doesn''t hold the right or the entity, or the person takes part in a support assignment there. Null means they can (AL-1184).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_expense_program(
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
  v_allowed UUID[];
  v_entities JSONB;
  v_entity_id UUID;
  v_zone TEXT;
  v_newest private.expense_program_versions;
  v_current private.expense_program_versions;
  v_newest_version BIGINT;
  v_current_version BIGINT;
  v_now TIMESTAMPTZ;
  v_today DATE;
  v_currency TEXT;
  v_reviewers JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.manage_program');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.manage_program');
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0
     OR (p_legal_entity_id IS NOT NULL AND NOT p_legal_entity_id = ANY (v_allowed)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', le.id,
             'name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name)
           )
           ORDER BY COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name), le.id
         )
    INTO v_entities
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = ANY (v_allowed);

  IF p_legal_entity_id IS NULL AND pg_catalog.cardinality(v_allowed) > 1 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'legal_entities', v_entities, 'setup', NULL);
  END IF;

  v_entity_id := COALESCE(p_legal_entity_id, v_allowed[1]);

  v_now := pg_catalog.clock_timestamp();

  SELECT program.zone,
         (v_now AT TIME ZONE program.zone)::DATE,
         (
           SELECT pg_catalog.max(v.version)
             FROM private.expense_program_versions AS v
            WHERE v.tenant_id = v_ctx.tenant_id
              AND v.legal_entity_id = v_entity_id
         ),
         private.expense_program_version_on(
           v_ctx.tenant_id, v_entity_id, (v_now AT TIME ZONE program.zone)::DATE)
    INTO v_zone, v_today, v_newest_version, v_current_version
    FROM (
      SELECT private.expense_program_time_zone(v_ctx.tenant_id, v_entity_id) AS zone
    ) AS program;

  SELECT * INTO v_newest
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.legal_entity_id = v_entity_id
     AND v.version = v_newest_version;

  SELECT * INTO v_current
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.legal_entity_id = v_entity_id
     AND v.version = v_current_version;

  SELECT d.currency
    INTO v_currency
    FROM private.field_account_default_currencies AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity_id
   ORDER BY d.version DESC
   LIMIT 1;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'assignment_id', staff.id,
               'name', staff.name,
               'problem', staff.problem
             )
             ORDER BY staff.name, staff.id
           ),
           '[]'::JSONB
         )
    INTO v_reviewers
    FROM (
      SELECT m.id,
             private.expense_reviewer_problem(v_ctx.tenant_id, v_entity_id, m.id) AS problem,
             CASE
               WHEN pa.security_level NOT IN ('standard', 'sensitive')
                 THEN COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
               ELSE COALESCE(
                 NULLIF(private.profile_display_name(m.user_id), m.user_id::TEXT), 'Name not set')
             END AS name
        FROM authz.memberships AS m
        LEFT JOIN public.account_links AS al
          ON al.tenant_id = m.tenant_id
         AND al.user_id = m.user_id
        LEFT JOIN public.parties AS pa
          ON pa.tenant_id = al.tenant_id
         AND pa.id = al.party_id
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.role = 'staff'
         AND (
           (m.is_active AND m.revoked_at IS NULL)
           OR m.id IN (v_newest.reviewer_assignment_id, v_current.reviewer_assignment_id)
         )
    ) AS staff
   WHERE staff.problem IS DISTINCT FROM 'reviewer_not_eligible'
      OR staff.id IN (v_newest.reviewer_assignment_id, v_current.reviewer_assignment_id);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'legal_entities', v_entities,
    'setup', pg_catalog.jsonb_build_object(
      'legal_entity_id', v_entity_id,
      'version', COALESCE(v_newest.version, 0),
      'current', CASE WHEN v_current.version IS NOT NULL THEN
        pg_catalog.jsonb_build_object(
          'state', v_current.state,
          'starts_on', v_current.starts_on,
          'currency', v_current.currency,
          'reviewer_assignment_id', v_current.reviewer_assignment_id
        )
      END,
      'planned', CASE WHEN v_newest.version IS DISTINCT FROM v_current.version THEN
        pg_catalog.jsonb_build_object(
          'state', v_newest.state,
          'starts_on', v_newest.starts_on,
          'currency', v_newest.currency,
          'reviewer_assignment_id', v_newest.reviewer_assignment_id
        )
      END,
      'can_start', private.expense_program_can_start(v_ctx.tenant_id, v_entity_id),
      'time_zone', v_zone,
      'today', v_today,
      'currency', v_currency,
      'reviewers', v_reviewers,
      'observed_at', pg_catalog.statement_timestamp()
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_expense_program(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_expense_program(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.save_expense_program(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_version BIGINT,
  p_state TEXT,
  p_starts_on DATE,
  p_reviewer_id UUID,
  p_expected_time_zone TEXT,
  p_expected_currency TEXT,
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
  v_earlier private.expense_program_versions;
  v_earlier_entity UUID;
  v_previous private.expense_program_versions;
  v_saved private.expense_program_versions;
  v_currency private.field_account_default_currencies;
  v_zone TEXT;
  v_now TIMESTAMPTZ;
  v_today DATE;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'expenses.manage_program');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_version IS NULL
     OR p_expected_version < 0
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (CASE p_state
           WHEN 'on' THEN p_reviewer_id IS NOT NULL
             AND p_starts_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
             AND p_expected_time_zone COLLATE "C" ~ '^[^[:space:]]+$'
             AND p_expected_currency COLLATE "C" ~ '^[a-z]{3}$'
           WHEN 'off' THEN p_reviewer_id IS NULL AND p_starts_on IS NULL
             AND p_expected_time_zone IS NULL AND p_expected_currency IS NULL
         END) IS NOT TRUE THEN
    RAISE EXCEPTION 'expense_program_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.manage_program');
  IF p_state = 'on' THEN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.activate_program');
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.assign_reviewer');
  ELSE
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'expenses.cancel_program');
  END IF;

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND m.id = p_reviewer_id
      FOR SHARE;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'expense_program:' || v_ctx.tenant_id::TEXT || ':' || COALESCE(p_legal_entity_id::TEXT, ''), 0)
  );

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_earlier
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.command_id = p_command_id;

  IF FOUND AND (
       v_earlier.recorded_by <> v_ctx.actor_id
       OR v_earlier.legal_entity_id <> p_legal_entity_id
       OR v_earlier.version <> p_expected_version + 1
       OR v_earlier.state <> p_state
       OR (p_state = 'on' AND (
         v_earlier.starts_on <> p_starts_on
         OR v_earlier.time_zone IS DISTINCT FROM p_expected_time_zone
         OR v_earlier.currency IS DISTINCT FROM p_expected_currency
       ))
       OR v_earlier.reviewer_assignment_id IS DISTINCT FROM p_reviewer_id
     ) THEN
    IF (v_earlier.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  IF v_earlier.version IS NULL AND p_state = 'on'
     AND private.expense_program_can_start(v_ctx.tenant_id, p_legal_entity_id) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'not_available_yet');
  END IF;

  SELECT * INTO v_previous
    FROM private.expense_program_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.legal_entity_id = p_legal_entity_id
     AND (v_earlier.version IS NULL OR v.version < v_earlier.version)
   ORDER BY v.version DESC
   LIMIT 1;

  IF p_expected_version <> COALESCE(v_previous.version, 0) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF v_earlier.version IS NULL AND p_state = 'on' THEN
    PERFORM 1
      FROM public.legal_entities AS le
     WHERE le.tenant_id = v_ctx.tenant_id
       AND le.id = p_legal_entity_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
  END IF;

  v_now := COALESCE(v_earlier.recorded_at, pg_catalog.clock_timestamp());
  IF p_state = 'on' AND v_previous.state = 'on'
     AND (v_now AT TIME ZONE v_previous.time_zone)::DATE < v_previous.starts_on
     AND ('expenses.cancel_program' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF v_earlier.version IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'state', v_earlier.state,
      'version', v_earlier.version,
      'starts_on', v_earlier.starts_on,
      'superseded', EXISTS (
        SELECT 1
          FROM private.expense_program_versions AS later
         WHERE later.tenant_id = v_earlier.tenant_id
           AND later.legal_entity_id = v_earlier.legal_entity_id
           AND later.version > v_earlier.version
      )
    );
  END IF;

  v_zone := private.expense_program_time_zone(v_ctx.tenant_id, p_legal_entity_id);
  v_today := (v_now AT TIME ZONE v_zone)::DATE;

  IF p_state = 'on' THEN
    SELECT * INTO v_currency
      FROM private.field_account_default_currencies AS d
     WHERE d.tenant_id = v_ctx.tenant_id
       AND d.legal_entity_id = p_legal_entity_id
     ORDER BY d.version DESC
     LIMIT 1;

    IF v_zone IS NULL THEN
      v_problem := 'time_zone_missing';
    ELSIF v_currency.version IS NULL THEN
      v_problem := 'currency_not_confirmed';
    ELSIF v_zone IS DISTINCT FROM p_expected_time_zone
          OR v_currency.currency IS DISTINCT FROM p_expected_currency THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    ELSIF p_starts_on < v_today THEN
      v_problem := 'starts_too_early';
    ELSE
      v_problem := private.expense_reviewer_problem(v_ctx.tenant_id, p_legal_entity_id, p_reviewer_id);
    END IF;
  ELSIF v_previous.state IS DISTINCT FROM 'on' THEN
    v_problem := 'already_off';
  END IF;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', v_problem);
  END IF;

  INSERT INTO private.expense_program_versions (
    tenant_id, legal_entity_id, version, state, starts_on, time_zone, currency, currency_version,
    rules, reviewer_assignment_id, recorded_at, recorded_by, recorded_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_expected_version + 1, p_state,
    COALESCE(p_starts_on, v_today), v_zone, v_currency.currency, v_currency.version,
    CASE WHEN p_state = 'on' THEN
      '{"rules_version": 1, "required": ["business_purpose", "merchant", "incurred_on", "amount", "currency", "paid_by_claimant"]}'::JSONB
    END,
    p_reviewer_id, v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  ON CONFLICT ON CONSTRAINT expense_program_versions_command_key DO NOTHING
  RETURNING * INTO v_saved;

  IF NOT FOUND THEN
    SELECT v.legal_entity_id INTO v_earlier_entity
      FROM private.expense_program_versions AS v
     WHERE v.tenant_id = v_ctx.tenant_id
       AND v.command_id = p_command_id;

    IF (v_earlier_entity = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'semantic_conflict', 'reason', 'command_reused');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE
      WHEN p_state = 'off' THEN 'expense_program_turned_off'
      WHEN v_previous.state = 'on' THEN 'expense_program_changed'
      ELSE 'expense_program_turned_on'
    END,
    'legal_entity', p_legal_entity_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', p_legal_entity_id,
      'version', v_saved.version,
      'starts_on', v_saved.starts_on,
      'reviewer_assignment_id', v_saved.reviewer_assignment_id,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'state', v_saved.state,
    'version', v_saved.version,
    'starts_on', v_saved.starts_on,
    'superseded', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_expense_program(UUID, UUID, BIGINT, TEXT, DATE, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_expense_program(UUID, UUID, BIGINT, TEXT, DATE, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_expense_program(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_expense_program(p_tenant_id, p_legal_entity_id);
$$;

ALTER FUNCTION public.read_expense_program(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_expense_program(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_expense_program(UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.save_expense_program(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_version BIGINT,
  p_state TEXT,
  p_starts_on DATE,
  p_reviewer_id UUID,
  p_expected_time_zone TEXT,
  p_expected_currency TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_expense_program(
    p_tenant_id, p_legal_entity_id, p_expected_version, p_state, p_starts_on, p_reviewer_id,
    p_expected_time_zone, p_expected_currency, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.save_expense_program(UUID, UUID, BIGINT, TEXT, DATE, UUID, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_expense_program(UUID, UUID, BIGINT, TEXT, DATE, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_expense_program(UUID, UUID, BIGINT, TEXT, DATE, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure('authz.assignment_capabilities(uuid)')
       AND pg_catalog.md5(p.prosrc) = 'b29792b93dcbac4ac4f39ccfd4ead290'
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

      ('missionary_support', 'field_accounts.view_own')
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
  'expenses.cancel_program and expenses.review to finance staff.';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
