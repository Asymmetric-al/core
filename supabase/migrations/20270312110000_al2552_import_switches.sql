-- EXPAND-EXCEPTION: Every REVOKE on a table or function clears the default grants of an object this file creates, and IF NOT EXISTS hides that from the check. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2552
-- AL-2552 (P30-F04). Phase 30: whether an import kind or an unlock is on for
-- one ministry, whether import reversal is off, and the recorded gate evidence.
--
-- Nothing is on after this file. It writes no switch and no evidence.
--
-- 1. public.imports_migration_switch_changes: one appended row for each change
--    of a kind, an unlock or import reversal for one organization. The newest
--    revision is the state; the rows are the trail: who, when, from, to, and
--    the gate IDs that were checked. No row means off, and for the target
--    import_reversal it means on.
-- 2. public.imports_migration_gate_evidence: evidence for one organization.
-- 3. public.imports_migration_global_reversal_changes: import reversal for
--    every organization at once. No row means on.
-- 4. public.imports_migration_global_gate_evidence: evidence that holds for
--    every organization.
--    Tables 3 and 4 have no organization. They are on the reviewed global list
--    in tests/unit/acceptance/issue-2546/harness.ts.
-- 5. private.imports_environment(): 'production' or 'preview', from the
--    database's own marker. A database without a marker raises, so every
--    reader answers off. private.imports_reversal_everywhere() and
--    imports_global_evidence_recorded() let the guard read one answer each
--    from tables 3 and 4; the guard holds no privilege on those tables.
-- 6. tenant_guard.imports_switch_states, write_imports_switch and
--    write_imports_gate_evidence: the guarded data path, as command helpers
--    (postgres-owned, SECURITY INVOKER). In a tenant_guard entry point they run
--    as the guard, under its policies. In a platform command they run as
--    postgres, so each also names the organization in every read and write.
-- 7. Platform commands, on an operator's own token: change_imports_switch,
--    record_imports_gate_evidence, set_import_reversal_everywhere,
--    record_global_imports_gate_evidence and imports_switches.
--    The three that name an organization refuse an ID no organization has.
-- 8. tenant_guard.read_imports_switches (staff) and read_job_imports_switches
--    (a job, by its dispatch request).
-- 9. tenant_guard.halt_imports_kind: a registered monitor switches People
--    import or Gift file off, by its dispatch request. It can do nothing else.
--
-- The kinds, the unlocks and their gate lists are in code, in
-- packages/api/src/admin/imports-migration/activation-registry.ts. A command
-- sends the list it checked, and the row keeps it.
--
-- Locks: the two foreign keys take SHARE ROW EXCLUSIVE on public.tenants until
-- COMMIT, without a scan, because the referencing tables are new and empty. The
-- field policy insert takes ROW EXCLUSIVE. Each lock waits at most five seconds.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_switch_changes') IS NOT NULL;
-- Down: rollback_20270312110000_al2552_import_switches.sql, only while all four tables are empty.
-- After the first row, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_switch_changes (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  target text NOT NULL CHECK (target ~ '^[a-z][a-z0-9_]{1,79}$'),
  revision integer NOT NULL CHECK (revision > 0),
  was_on boolean NOT NULL,
  is_on boolean NOT NULL,
  checked_gates text[] NOT NULL
    CHECK (pg_catalog.array_position(checked_gates, NULL) IS NULL),
  operator_id uuid CHECK (operator_id <> '00000000-0000-0000-0000-000000000000'),
  monitor_id text CHECK (monitor_id ~ '^M-Q[1-9][0-9]*-[1-9][0-9]*$'),
  changed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, target, revision),
  CONSTRAINT imports_migration_switch_changes_move_check CHECK (was_on <> is_on),
  CONSTRAINT imports_migration_switch_changes_actor_check
    CHECK (pg_catalog.num_nonnulls(operator_id, monitor_id) = 1),
  CONSTRAINT imports_migration_switch_changes_monitor_check
    CHECK (monitor_id IS NULL OR (NOT is_on AND target IN ('people_import', 'gift_file')))
);

CREATE TABLE public.imports_migration_gate_evidence (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  target text NOT NULL CHECK (target ~ '^[a-z][a-z0-9_]{1,79}$'),
  gate_id text NOT NULL CHECK (gate_id ~ '^[a-z][a-z0-9_]{1,79}$'),
  evidence_reference text NOT NULL
    CHECK (evidence_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/#-]*$'
           AND pg_catalog.char_length(evidence_reference) <= 300),
  operator_id uuid NOT NULL CHECK (operator_id <> '00000000-0000-0000-0000-000000000000'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, id)
);

CREATE INDEX imports_migration_gate_evidence_gate_idx
  ON public.imports_migration_gate_evidence (tenant_id, environment, target, gate_id);

CREATE TABLE public.imports_migration_global_reversal_changes (
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  revision integer NOT NULL CHECK (revision > 0),
  was_on boolean NOT NULL,
  is_on boolean NOT NULL,
  operator_id uuid NOT NULL CHECK (operator_id <> '00000000-0000-0000-0000-000000000000'),
  changed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (environment, revision),
  CONSTRAINT imports_migration_global_reversal_changes_move_check CHECK (was_on <> is_on)
);

CREATE TABLE public.imports_migration_global_gate_evidence (
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  target text NOT NULL CHECK (target ~ '^[a-z][a-z0-9_]{1,79}$'),
  gate_id text NOT NULL CHECK (gate_id ~ '^[a-z][a-z0-9_]{1,79}$'),
  evidence_reference text NOT NULL
    CHECK (evidence_reference ~ '^[A-Za-z0-9][A-Za-z0-9._:/#-]*$'
           AND pg_catalog.char_length(evidence_reference) <= 300),
  operator_id uuid NOT NULL CHECK (operator_id <> '00000000-0000-0000-0000-000000000000'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (environment, id)
);

CREATE INDEX imports_migration_global_gate_evidence_gate_idx
  ON public.imports_migration_global_gate_evidence (environment, target, gate_id);

COMMENT ON TABLE public.imports_migration_switch_changes IS
  'One appended row for each change of an import kind, an unlock or import reversal for one organization (AL-2552). tenant_guard grants: SELECT, INSERT on public.imports_migration_switch_changes';
ALTER TABLE public.imports_migration_switch_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_switch_changes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_switch_changes
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_switch_changes TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_switch_changes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_switch_changes_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_switch_changes
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_switch_changes
  ENABLE ALWAYS TRIGGER imports_migration_switch_changes_no_mutate;
CREATE TRIGGER imports_migration_switch_changes_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_switch_changes
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_switch_changes
  ENABLE ALWAYS TRIGGER imports_migration_switch_changes_no_truncate;

COMMENT ON TABLE public.imports_migration_gate_evidence IS
  'One appended row for each piece of gate evidence recorded for one organization (AL-2552). tenant_guard grants: SELECT, INSERT on public.imports_migration_gate_evidence';
ALTER TABLE public.imports_migration_gate_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_gate_evidence FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_gate_evidence
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_gate_evidence TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_gate_evidence
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_gate_evidence_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_gate_evidence
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_gate_evidence
  ENABLE ALWAYS TRIGGER imports_migration_gate_evidence_no_mutate;
CREATE TRIGGER imports_migration_gate_evidence_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_gate_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_gate_evidence
  ENABLE ALWAYS TRIGGER imports_migration_gate_evidence_no_truncate;

COMMENT ON TABLE public.imports_migration_global_reversal_changes IS
  'One appended row for each change of import reversal for every organization at once (AL-2552).';
ALTER TABLE public.imports_migration_global_reversal_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_global_reversal_changes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_global_reversal_changes
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER imports_migration_global_reversal_changes_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_global_reversal_changes
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_global_reversal_changes
  ENABLE ALWAYS TRIGGER imports_migration_global_reversal_changes_no_mutate;
CREATE TRIGGER imports_migration_global_reversal_changes_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_global_reversal_changes
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_global_reversal_changes
  ENABLE ALWAYS TRIGGER imports_migration_global_reversal_changes_no_truncate;

COMMENT ON TABLE public.imports_migration_global_gate_evidence IS
  'One appended row for each piece of gate evidence that holds for every organization (AL-2552).';
ALTER TABLE public.imports_migration_global_gate_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_global_gate_evidence FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_global_gate_evidence
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER imports_migration_global_gate_evidence_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_global_gate_evidence
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_global_gate_evidence
  ENABLE ALWAYS TRIGGER imports_migration_global_gate_evidence_no_mutate;
CREATE TRIGGER imports_migration_global_gate_evidence_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_global_gate_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_global_gate_evidence
  ENABLE ALWAYS TRIGGER imports_migration_global_gate_evidence_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, field.field_key, surfaces.surface, false, false, false, 'internal'
  FROM (VALUES
    ('imports_migration_switch_changes', 'tenant_id'),
    ('imports_migration_switch_changes', 'environment'),
    ('imports_migration_switch_changes', 'target'),
    ('imports_migration_switch_changes', 'revision'),
    ('imports_migration_switch_changes', 'was_on'),
    ('imports_migration_switch_changes', 'is_on'),
    ('imports_migration_switch_changes', 'checked_gates'),
    ('imports_migration_switch_changes', 'operator_id'),
    ('imports_migration_switch_changes', 'monitor_id'),
    ('imports_migration_switch_changes', 'changed_at'),
    ('imports_migration_switch_changes', 'retention_class'),
    ('imports_migration_gate_evidence', 'tenant_id'),
    ('imports_migration_gate_evidence', 'environment'),
    ('imports_migration_gate_evidence', 'id'),
    ('imports_migration_gate_evidence', 'target'),
    ('imports_migration_gate_evidence', 'gate_id'),
    ('imports_migration_gate_evidence', 'evidence_reference'),
    ('imports_migration_gate_evidence', 'operator_id'),
    ('imports_migration_gate_evidence', 'recorded_at'),
    ('imports_migration_gate_evidence', 'retention_class'),
    ('imports_migration_global_reversal_changes', 'environment'),
    ('imports_migration_global_reversal_changes', 'revision'),
    ('imports_migration_global_reversal_changes', 'was_on'),
    ('imports_migration_global_reversal_changes', 'is_on'),
    ('imports_migration_global_reversal_changes', 'operator_id'),
    ('imports_migration_global_reversal_changes', 'changed_at'),
    ('imports_migration_global_gate_evidence', 'environment'),
    ('imports_migration_global_gate_evidence', 'id'),
    ('imports_migration_global_gate_evidence', 'target'),
    ('imports_migration_global_gate_evidence', 'gate_id'),
    ('imports_migration_global_gate_evidence', 'evidence_reference'),
    ('imports_migration_global_gate_evidence', 'operator_id'),
    ('imports_migration_global_gate_evidence', 'recorded_at')
  ) AS field (record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION private.imports_environment()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_kind text := private.accounting_environment();
BEGIN
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'imports: this database has no environment marker'
      USING ERRCODE = '55000';
  END IF;

  RETURN CASE v_kind WHEN 'production' THEN 'production' ELSE 'preview' END;
END;
$$;

ALTER FUNCTION private.imports_environment() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_environment()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_environment() TO tenant_guard;

CREATE FUNCTION private.imports_reversal_everywhere()
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT pg_catalog.jsonb_build_object('is_on', g.is_on, 'revision', g.revision)
      FROM public.imports_migration_global_reversal_changes AS g
     WHERE g.environment = private.imports_environment()
     ORDER BY g.revision DESC
     LIMIT 1
  ), pg_catalog.jsonb_build_object('is_on', true, 'revision', 0));
$$;

ALTER FUNCTION private.imports_reversal_everywhere() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_reversal_everywhere()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_reversal_everywhere() TO tenant_guard;

CREATE FUNCTION private.imports_global_evidence_recorded(p_target text, p_gate_id text)
RETURNS boolean
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.imports_migration_global_gate_evidence AS e
     WHERE e.environment = private.imports_environment()
       AND e.target = p_target
       AND e.gate_id = p_gate_id
  );
$$;

ALTER FUNCTION private.imports_global_evidence_recorded(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_global_evidence_recorded(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_global_evidence_recorded(text, text) TO tenant_guard;

CREATE FUNCTION tenant_guard.imports_switch_states(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_environment := private.imports_environment();

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'environment', v_environment,
    'switches', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'target', n.target, 'is_on', n.is_on, 'revision', n.revision,
               'checked_gates', n.checked_gates
             ) ORDER BY n.target)
        FROM (
          SELECT DISTINCT ON (c.target) c.target, c.is_on, c.revision, c.checked_gates
            FROM public.imports_migration_switch_changes AS c
           WHERE c.tenant_id = p_tenant_id
             AND c.environment = v_environment
           ORDER BY c.target, c.revision DESC
        ) AS n
    ), '[]'::jsonb),
    'reversal_everywhere', private.imports_reversal_everywhere()
  );
END;
$$;

ALTER FUNCTION tenant_guard.imports_switch_states(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.imports_switch_states(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.imports_switch_states(uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.write_imports_switch(
  p_tenant_id uuid,
  p_operator_id uuid,
  p_monitor_id text,
  p_target text,
  p_on boolean,
  p_expected_revision integer,
  p_gates jsonb,
  p_needs_reversal boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text;
  v_revision integer;
  v_was_on boolean;
  v_checked text[] := '{}';
  v_missing text[] := '{}';
  v_reversal_off boolean := false;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_target IS NULL OR p_on IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'imports: a target, a state and a revision are required'
      USING ERRCODE = '22023';
  END IF;

  IF p_on AND p_target <> 'import_reversal'
     AND (pg_catalog.jsonb_typeof(p_gates) = 'array'
          AND p_gates <> '[]'::jsonb
          AND p_needs_reversal IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a switch-on needs its gate list'
      USING ERRCODE = '22023';
  END IF;

  IF p_on AND p_target <> 'import_reversal' AND EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_gates) AS g (gate)
     WHERE (pg_catalog.jsonb_typeof(g.gate -> 'id') = 'string'
            AND pg_catalog.jsonb_typeof(g.gate -> 'scope') = 'string'
            AND pg_catalog.jsonb_typeof(g.gate -> 'target') = 'string') IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'imports: each gate needs its id, scope and target'
      USING ERRCODE = '22023';
  END IF;

  v_environment := private.imports_environment();

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('imports_switch:every_ministry', 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_switch:' || p_tenant_id::text, 0));

  SELECT c.revision, c.is_on
    INTO v_revision, v_was_on
    FROM public.imports_migration_switch_changes AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.environment = v_environment
     AND c.target = p_target
   ORDER BY c.revision DESC
   LIMIT 1;

  v_revision := COALESCE(v_revision, 0);
  v_was_on := COALESCE(v_was_on, p_target = 'import_reversal');

  IF p_expected_revision <> v_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_revision);
  END IF;

  IF p_on = v_was_on THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'revision', v_revision);
  END IF;

  IF p_on AND p_target <> 'import_reversal' THEN
    SELECT COALESCE(pg_catalog.array_agg(g.gate ->> 'id' ORDER BY g.position), '{}'),
           COALESCE(pg_catalog.array_agg(g.gate ->> 'id' ORDER BY g.position) FILTER (WHERE (
             CASE g.gate ->> 'scope'
               WHEN 'ministry' THEN EXISTS (
                 SELECT 1
                   FROM public.imports_migration_gate_evidence AS e
                  WHERE e.tenant_id = p_tenant_id
                    AND e.environment = v_environment
                    AND e.target = g.gate ->> 'target'
                    AND e.gate_id = g.gate ->> 'id')
               WHEN 'global' THEN private.imports_global_evidence_recorded(
                 g.gate ->> 'target', g.gate ->> 'id')
               WHEN 'switch' THEN (
                 SELECT c.is_on
                   FROM public.imports_migration_switch_changes AS c
                  WHERE c.tenant_id = p_tenant_id
                    AND c.environment = v_environment
                    AND c.target = g.gate ->> 'target'
                  ORDER BY c.revision DESC
                  LIMIT 1)
             END) IS NOT TRUE), '{}')
      INTO v_checked, v_missing
      FROM pg_catalog.jsonb_array_elements(p_gates) WITH ORDINALITY AS g (gate, position);

    IF p_needs_reversal THEN
      v_reversal_off := NOT COALESCE((
        SELECT c.is_on
          FROM public.imports_migration_switch_changes AS c
         WHERE c.tenant_id = p_tenant_id
           AND c.environment = v_environment
           AND c.target = 'import_reversal'
         ORDER BY c.revision DESC
         LIMIT 1), true)
        OR NOT (private.imports_reversal_everywhere() ->> 'is_on')::boolean;
    END IF;

    IF pg_catalog.cardinality(v_missing) > 0 OR v_reversal_off THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused', 'revision', v_revision,
        'missing', pg_catalog.to_jsonb(v_missing), 'reversal_off', v_reversal_off);
    END IF;
  END IF;

  INSERT INTO public.imports_migration_switch_changes (
    tenant_id, environment, target, revision, was_on, is_on, checked_gates,
    operator_id, monitor_id, retention_class
  )
  VALUES (
    p_tenant_id, v_environment, p_target, v_revision + 1, v_was_on, p_on, v_checked,
    p_operator_id, p_monitor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'changed', 'revision', v_revision + 1);
END;
$$;

ALTER FUNCTION tenant_guard.write_imports_switch(uuid, uuid, text, text, boolean, integer, jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.write_imports_switch(uuid, uuid, text, text, boolean, integer, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.write_imports_switch(uuid, uuid, text, text, boolean, integer, jsonb, boolean) TO tenant_guard;

CREATE FUNCTION tenant_guard.write_imports_gate_evidence(
  p_tenant_id uuid,
  p_operator_id uuid,
  p_target text,
  p_gate_id text,
  p_evidence_reference text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  INSERT INTO public.imports_migration_gate_evidence (
    tenant_id, environment, target, gate_id, evidence_reference, operator_id, retention_class
  )
  VALUES (
    p_tenant_id, private.imports_environment(), p_target, p_gate_id, p_evidence_reference,
    p_operator_id, 'run_evidence'
  )
  RETURNING id INTO v_id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'evidence_id', v_id);
END;
$$;

ALTER FUNCTION tenant_guard.write_imports_gate_evidence(uuid, uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.write_imports_gate_evidence(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.write_imports_gate_evidence(uuid, uuid, text, text, text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_imports_switches(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  RETURN tenant_guard.imports_switch_states(v_ctx.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_imports_switches(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_imports_switches(uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_job_imports_switches(
  p_tenant_id uuid,
  p_dispatch_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  PERFORM 1
     FROM public.workflow_dispatch_requests AS r
    WHERE r.id = p_dispatch_request_id
      AND r.tenant_id = p_tenant_id
      FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.imports_switch_states(p_tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_job_imports_switches(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_job_imports_switches(uuid, uuid) TO service_role;

CREATE FUNCTION tenant_guard.halt_imports_kind(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_monitor_id text,
  p_target text,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  PERFORM 1
     FROM public.workflow_dispatch_requests AS r
    WHERE r.id = p_dispatch_request_id
      AND r.tenant_id = p_tenant_id
      FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF p_monitor_id IS NULL OR (p_target IN ('people_import', 'gift_file')) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a monitor may only switch People import or Gift file off'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.write_imports_switch(
    p_tenant_id, NULL, p_monitor_id, p_target, false, p_expected_revision, NULL, NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.halt_imports_kind(uuid, uuid, text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.halt_imports_kind(uuid, uuid, text, text, integer) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION platform.change_imports_switch(
  p_tenant_id uuid,
  p_target text,
  p_on boolean,
  p_expected_revision integer,
  p_gates jsonb,
  p_needs_reversal boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;

  IF private.share_lock_tenant(p_tenant_id) IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM private.lock_platform_operator_row(v_operator);

  RETURN tenant_guard.write_imports_switch(
    p_tenant_id, v_operator, NULL, p_target, p_on, p_expected_revision, p_gates, p_needs_reversal
  );
END;
$$;

ALTER FUNCTION platform.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean) TO authenticated;

CREATE FUNCTION public.change_imports_switch(
  p_tenant_id uuid,
  p_target text,
  p_on boolean,
  p_expected_revision integer,
  p_gates jsonb,
  p_needs_reversal boolean
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.change_imports_switch(p_tenant_id, p_target, p_on, p_expected_revision, p_gates, p_needs_reversal);
$$;

ALTER FUNCTION public.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean) TO authenticated;

CREATE FUNCTION platform.record_imports_gate_evidence(
  p_tenant_id uuid,
  p_target text,
  p_gate_id text,
  p_evidence_reference text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;

  IF private.share_lock_tenant(p_tenant_id) IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM private.lock_platform_operator_row(v_operator);

  RETURN tenant_guard.write_imports_gate_evidence(
    p_tenant_id, v_operator, p_target, p_gate_id, p_evidence_reference
  );
END;
$$;

ALTER FUNCTION platform.record_imports_gate_evidence(uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.record_imports_gate_evidence(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.record_imports_gate_evidence(uuid, text, text, text) TO authenticated;

CREATE FUNCTION public.record_imports_gate_evidence(
  p_tenant_id uuid,
  p_target text,
  p_gate_id text,
  p_evidence_reference text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.record_imports_gate_evidence(p_tenant_id, p_target, p_gate_id, p_evidence_reference);
$$;

ALTER FUNCTION public.record_imports_gate_evidence(uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_imports_gate_evidence(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_imports_gate_evidence(uuid, text, text, text) TO authenticated;

CREATE FUNCTION platform.imports_switches(
  p_tenant_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'platform: tenant_id is required' USING ERRCODE = '22004';
  END IF;

  IF private.share_lock_tenant(p_tenant_id) IS NULL THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM private.lock_platform_operator_row(v_operator);

  RETURN tenant_guard.imports_switch_states(p_tenant_id);
END;
$$;

ALTER FUNCTION platform.imports_switches(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.imports_switches(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.imports_switches(uuid) TO authenticated;

CREATE FUNCTION public.imports_switches(
  p_tenant_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.imports_switches(p_tenant_id);
$$;

ALTER FUNCTION public.imports_switches(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.imports_switches(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.imports_switches(uuid) TO authenticated;

CREATE FUNCTION platform.set_import_reversal_everywhere(
  p_on boolean,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_environment text;
  v_revision integer;
  v_was_on boolean;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_on IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'imports: a state and a revision are required'
      USING ERRCODE = '22023';
  END IF;

  v_environment := private.imports_environment();

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_switch:every_ministry', 0));

  SELECT g.revision, g.is_on
    INTO v_revision, v_was_on
    FROM public.imports_migration_global_reversal_changes AS g
   WHERE g.environment = v_environment
   ORDER BY g.revision DESC
   LIMIT 1;

  v_revision := COALESCE(v_revision, 0);
  v_was_on := COALESCE(v_was_on, true);

  IF p_expected_revision <> v_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_revision);
  END IF;

  IF p_on = v_was_on THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'revision', v_revision);
  END IF;

  INSERT INTO public.imports_migration_global_reversal_changes (
    environment, revision, was_on, is_on, operator_id
  )
  VALUES (v_environment, v_revision + 1, v_was_on, p_on, v_operator);

  RETURN pg_catalog.jsonb_build_object('outcome', 'changed', 'revision', v_revision + 1);
END;
$$;

ALTER FUNCTION platform.set_import_reversal_everywhere(boolean, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.set_import_reversal_everywhere(boolean, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.set_import_reversal_everywhere(boolean, integer) TO authenticated;

CREATE FUNCTION public.set_import_reversal_everywhere(
  p_on boolean,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.set_import_reversal_everywhere(p_on, p_expected_revision);
$$;

ALTER FUNCTION public.set_import_reversal_everywhere(boolean, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_import_reversal_everywhere(boolean, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_import_reversal_everywhere(boolean, integer) TO authenticated;

CREATE FUNCTION platform.record_global_imports_gate_evidence(
  p_target text,
  p_gate_id text,
  p_evidence_reference text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_id uuid;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);

  INSERT INTO public.imports_migration_global_gate_evidence (
    environment, target, gate_id, evidence_reference, operator_id
  )
  VALUES (
    private.imports_environment(), p_target, p_gate_id, p_evidence_reference, v_operator
  )
  RETURNING id INTO v_id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'evidence_id', v_id);
END;
$$;

ALTER FUNCTION platform.record_global_imports_gate_evidence(text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.record_global_imports_gate_evidence(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.record_global_imports_gate_evidence(text, text, text) TO authenticated;

CREATE FUNCTION public.record_global_imports_gate_evidence(
  p_target text,
  p_gate_id text,
  p_evidence_reference text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.record_global_imports_gate_evidence(p_target, p_gate_id, p_evidence_reference);
$$;

ALTER FUNCTION public.record_global_imports_gate_evidence(text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_global_imports_gate_evidence(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_global_imports_gate_evidence(text, text, text) TO authenticated;

CREATE FUNCTION public.read_imports_switches(
  p_tenant_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_imports_switches(p_tenant_id);
$$;

ALTER FUNCTION public.read_imports_switches(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_imports_switches(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_imports_switches(uuid) TO authenticated;

CREATE FUNCTION public.read_job_imports_switches(
  p_dispatch_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.read_job_imports_switches(v_tenant, p_dispatch_request_id);
END;
$$;

ALTER FUNCTION public.read_job_imports_switches(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_job_imports_switches(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_job_imports_switches(uuid) TO service_role;

CREATE FUNCTION public.halt_imports_kind(
  p_dispatch_request_id uuid,
  p_monitor_id text,
  p_target text,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.halt_imports_kind(v_tenant, p_dispatch_request_id, p_monitor_id, p_target, p_expected_revision);
END;
$$;

ALTER FUNCTION public.halt_imports_kind(uuid, text, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.halt_imports_kind(uuid, text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.halt_imports_kind(uuid, text, text, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
