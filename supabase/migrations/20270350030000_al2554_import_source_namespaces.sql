-- EXPAND-EXCEPTION: Every REVOKE on a table or function clears the default grants of an object this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2554
-- AL-2554 (P30-F09). Phase 30: the source namespaces that source IDs live in.
--
-- 1. public.imports_migration_source_namespaces: one row for each source an
--    organization imports from: the source system, the installation or provider
--    account, and whether that account is live or a test account. A row never
--    changes. It holds no supporter content.
-- 2. tenant_guard.register_imports_source_namespace and
--    read_imports_source_namespace, with their public wrappers: the human lane
--    for the people who set up an import (imports.commit). Registering the same
--    source again returns the row that exists. An ID of another organization
--    and an unknown ID get the same answer.
--
-- This file writes no namespace and no Source Record Binding. The carrier of
-- the bindings belongs to its owners (decision 17 of the Phase 30
-- specification). The first import (AL-2686) keeps its own saved source IDs;
-- docs/features/imports-migration/source-record-bindings.md says what the
-- first real adapter owes them.
--
-- Locks: the foreign key takes SHARE ROW EXCLUSIVE on public.tenants until
-- COMMIT, without a scan, because the referencing table is new and empty. The
-- field policy insert takes ROW EXCLUSIVE. Each lock waits at most five seconds.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_source_namespaces') IS NOT NULL;
-- Down: rollback_20270350030000_al2554_import_source_namespaces.sql, only while the table is empty.
-- After the first row, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_source_namespaces (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  source_system text NOT NULL CHECK (source_system ~ '^[a-z][a-z0-9_]{0,79}$'),
  installation text NOT NULL CHECK (installation ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'),
  mode text NOT NULL CHECK (mode IN ('live', 'test')),
  registered_by uuid NOT NULL CHECK (registered_by <> '00000000-0000-0000-0000-000000000000'),
  registered_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, id),
  CONSTRAINT imports_migration_source_namespaces_source_key
    UNIQUE (tenant_id, environment, source_system, installation, mode)
);

COMMENT ON TABLE public.imports_migration_source_namespaces IS
  'One row for each source an organization imports from (AL-2554). tenant_guard grants: SELECT, INSERT on public.imports_migration_source_namespaces';
ALTER TABLE public.imports_migration_source_namespaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_source_namespaces FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_source_namespaces
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_source_namespaces TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_source_namespaces
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_source_namespaces_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_source_namespaces
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_source_namespaces
  ENABLE ALWAYS TRIGGER imports_migration_source_namespaces_no_mutate;
CREATE TRIGGER imports_migration_source_namespaces_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_source_namespaces
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_source_namespaces
  ENABLE ALWAYS TRIGGER imports_migration_source_namespaces_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_source_namespaces', field.field_key, surfaces.surface, false, false, false, 'internal'
  FROM pg_catalog.unnest(ARRAY[
    'tenant_id', 'environment', 'id', 'source_system', 'installation', 'mode',
    'registered_by', 'registered_at', 'retention_class'
  ]) AS field (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.register_imports_source_namespace(
  p_tenant_id uuid,
  p_source_system text,
  p_installation text,
  p_mode text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_outcome text;
  v_row public.imports_migration_source_namespaces%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

  INSERT INTO public.imports_migration_source_namespaces (
    tenant_id, environment, source_system, installation, mode, registered_by, retention_class
  )
  VALUES (
    v_ctx.tenant_id, v_environment, p_source_system, p_installation, p_mode, v_ctx.actor_id,
    'run_evidence'
  )
  ON CONFLICT ON CONSTRAINT imports_migration_source_namespaces_source_key DO NOTHING
  RETURNING * INTO v_row;

  IF FOUND THEN
    v_outcome := 'registered';
  ELSE
    v_outcome := 'existing';

    SELECT n.*
      INTO STRICT v_row
      FROM public.imports_migration_source_namespaces AS n
     WHERE n.tenant_id = v_ctx.tenant_id
       AND n.environment = v_environment
       AND n.source_system = p_source_system
       AND n.installation = p_installation
       AND n.mode = p_mode;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'namespace', pg_catalog.jsonb_build_object(
      'id', v_row.id, 'tenant_id', v_row.tenant_id, 'environment', v_row.environment,
      'source_system', v_row.source_system, 'installation', v_row.installation, 'mode', v_row.mode));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.register_imports_source_namespace(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.register_imports_source_namespace(uuid, text, text, text) TO authenticated;

CREATE FUNCTION tenant_guard.read_imports_source_namespace(
  p_tenant_id uuid,
  p_namespace_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_row public.imports_migration_source_namespaces%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT n.*
    INTO v_row
    FROM public.imports_migration_source_namespaces AS n
   WHERE n.tenant_id = v_ctx.tenant_id
     AND n.environment = private.imports_environment()
     AND n.id = p_namespace_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'namespace', pg_catalog.jsonb_build_object(
      'id', v_row.id, 'tenant_id', v_row.tenant_id, 'environment', v_row.environment,
      'source_system', v_row.source_system, 'installation', v_row.installation, 'mode', v_row.mode));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_imports_source_namespace(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_imports_source_namespace(uuid, uuid) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.register_imports_source_namespace(
  p_tenant_id uuid,
  p_source_system text,
  p_installation text,
  p_mode text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.register_imports_source_namespace(p_tenant_id, p_source_system, p_installation, p_mode);
$$;

ALTER FUNCTION public.register_imports_source_namespace(uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_imports_source_namespace(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_imports_source_namespace(uuid, text, text, text) TO authenticated;

CREATE FUNCTION public.read_imports_source_namespace(
  p_tenant_id uuid,
  p_namespace_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_imports_source_namespace(p_tenant_id, p_namespace_id);
$$;

ALTER FUNCTION public.read_imports_source_namespace(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_imports_source_namespace(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_imports_source_namespace(uuid, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
