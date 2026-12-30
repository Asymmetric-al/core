-- AL-2565. Manage remembered mappings without writing to imports or saved choices.
-- Adding the activity table and changing the guard briefly lock the mapping table.
-- Recovery. A second run stops at CREATE TABLE public.imports_migration_remembered_activity (42P07).
-- Check: SELECT pg_catalog.to_regclass('public.imports_migration_remembered_activity') IS NOT NULL;
-- Down: rollback_20270357469600_al2565_manage_mappings.sql before the first change.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_remembered_activity (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('preview','production')),
  mapping_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  version integer NOT NULL CHECK (version > 0),
  operation_id uuid NOT NULL,
  activity text NOT NULL CHECK (activity IN ('renamed','deleted')),
  actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, mapping_id, sequence),
  UNIQUE (tenant_id, environment, operation_id),
  FOREIGN KEY (tenant_id, environment, mapping_id, version)
    REFERENCES public.imports_migration_remembered_versions (tenant_id, environment, mapping_id, version)
    ON DELETE RESTRICT
);
COMMENT ON TABLE public.imports_migration_remembered_activity IS
  'Source mapping management (AL-2565). tenant_guard grants: SELECT, INSERT on public.imports_migration_remembered_activity';
ALTER TABLE public.imports_migration_remembered_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_remembered_activity FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_remembered_activity FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_remembered_activity TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_remembered_activity FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_remembered_activity_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_remembered_activity
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_remembered_activity ENABLE ALWAYS TRIGGER imports_migration_remembered_activity_no_mutate;
CREATE TRIGGER imports_migration_remembered_activity_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_remembered_activity
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_remembered_activity ENABLE ALWAYS TRIGGER imports_migration_remembered_activity_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_remembered_activity', f.field_key, s.surface, false, false, false, 'internal'
  FROM pg_catalog.unnest(ARRAY['tenant_id','environment','mapping_id','sequence','version',
                               'operation_id','activity','actor_id','recorded_at','retention_class']) AS f(field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s(surface);

-- The heading, source and every version are permanent. Only the current label
-- can change. Retirement is final and releases the active header index entry.
CREATE FUNCTION private.guard_remembered_mapping()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL
     AND (pg_catalog.to_jsonb(NEW) - ARRAY['mapping_name','deleted_at'])
       = (pg_catalog.to_jsonb(OLD) - ARRAY['mapping_name','deleted_at'])
     AND (NEW.deleted_at IS NULL OR NEW.mapping_name = OLD.mapping_name) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'imports: a saved mapping is permanent' USING ERRCODE = '55000';
END;
$$;
REVOKE ALL ON FUNCTION private.guard_remembered_mapping() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER imports_migration_remembered_mappings_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_remembered_mappings
  FOR EACH ROW EXECUTE FUNCTION private.guard_remembered_mapping();
ALTER TABLE public.imports_migration_remembered_mappings ENABLE ALWAYS TRIGGER imports_migration_remembered_mappings_no_mutate;
GRANT UPDATE (mapping_name, deleted_at) ON TABLE public.imports_migration_remembered_mappings TO tenant_guard;
COMMENT ON TABLE public.imports_migration_remembered_mappings IS
  'Confirmed source choices (AL-2565). UPDATE covers mapping_name and deleted_at only. tenant_guard grants: SELECT, INSERT, UPDATE on public.imports_migration_remembered_mappings';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_remembered_mappings(p_tenant_id uuid, p_page integer, p_page_size integer, p_search text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_answer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.view');
  IF (p_page >= 1 AND p_page_size BETWEEN 1 AND 100 AND pg_catalog.length(p_search) <= 120) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: invalid page' USING ERRCODE = '22023';
  END IF;
  v_environment := private.imports_environment();

  WITH available AS MATERIALIZED (
    SELECT r.id, r.mapping_name, s.source_system, s.installation, s.mode
      FROM public.imports_migration_remembered_mappings AS r
      JOIN public.imports_migration_source_namespaces AS s
        ON s.tenant_id = r.tenant_id AND s.environment = r.environment AND s.id = r.source_namespace_id
     WHERE r.tenant_id = v_ctx.tenant_id AND r.environment = v_environment AND r.deleted_at IS NULL
  ), matched AS MATERIALIZED (
    SELECT a.* FROM available AS a
     WHERE p_search = '' OR pg_catalog.strpos(pg_catalog.lower(a.mapping_name),pg_catalog.lower(p_search)) > 0
        OR pg_catalog.strpos(pg_catalog.replace(a.source_system,'_',' '),pg_catalog.lower(p_search)) > 0
        OR pg_catalog.strpos(pg_catalog.lower(a.installation),pg_catalog.lower(p_search)) > 0
  ), counts AS (
    SELECT pg_catalog.count(*) AS total FROM matched
  ), bounds AS (
    SELECT total, least(p_page, greatest(1, (total + p_page_size - 1) / p_page_size)) AS page FROM counts
  ), showing AS (
    SELECT * FROM matched
     ORDER BY source_system, installation, mode, mapping_name, id
     LIMIT p_page_size OFFSET (SELECT (page - 1) * p_page_size FROM bounds)
  )
  SELECT pg_catalog.jsonb_build_object(
    'outcome','found','tenant_id',v_ctx.tenant_id,'time_zone',private.imports_ministry_time_zone(v_ctx.tenant_id),
    'can_manage',coalesce(authz.assignment_capabilities(v_ctx.assignment_id)
                         @> ARRAY['imports.view','imports.prepare','imports.run'], false),
    'any',EXISTS (SELECT FROM available),'page',b.page,'total',b.total,
    'mappings',coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id',p.id,'name',p.mapping_name,'source_system',p.source_system,'installation',p.installation,'mode',p.mode,
        'version',v.version,'used_at',v.recorded_at,'used_by',tenant_guard.import_person_name(v.tenant_id,v.actor_id),
        'sequence',coalesce((SELECT pg_catalog.max(a.sequence) FROM public.imports_migration_remembered_activity AS a
                               WHERE a.tenant_id = v_ctx.tenant_id AND a.environment = v_environment
                                 AND a.mapping_id = p.id),0))
        ORDER BY p.source_system,p.installation,p.mode,p.mapping_name,p.id)
        FROM showing AS p
        JOIN LATERAL (
          SELECT usage.tenant_id, usage.version, usage.recorded_at, usage.actor_id
            FROM public.imports_migration_remembered_versions AS usage
           WHERE usage.tenant_id = v_ctx.tenant_id AND usage.environment = v_environment
             AND usage.mapping_id = p.id ORDER BY usage.version DESC LIMIT 1
        ) AS v ON true
    ),'[]'::jsonb)) INTO v_answer FROM bounds AS b;
  RETURN v_answer;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_remembered_mappings(uuid, integer, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_remembered_mappings(uuid, integer, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.change_remembered_mapping(p_tenant_id uuid, p_operation_id uuid, p_mapping_id uuid, p_expected_sequence integer, p_expected_version integer, p_activity text, p_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_mapping public.imports_migration_remembered_mappings;
  v_prior public.imports_migration_remembered_activity;
  v_version integer;
  v_sequence integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.view');
  v_environment := private.imports_environment();
  SELECT r.* INTO v_mapping FROM public.imports_migration_remembered_mappings AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.environment = v_environment AND r.id = p_mapping_id;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('outcome','not_found'); END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');
  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view','imports.prepare','imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage changes remembered mappings' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_activity IN ('renamed','deleted') AND p_operation_id IS NOT NULL
      AND p_expected_sequence >= 0 AND p_expected_version > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: invalid change' USING ERRCODE = '22023';
  END IF;
  IF (p_name ~ '[^[:space:]\u00A0\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]'
      AND p_name = pg_catalog.btrim(p_name) AND pg_catalog.length(p_name) <= 120
      AND p_name !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome','name_needed');
  END IF;

  -- Use the same lock as a confirmation or Value selection. A change
  -- against an older use or a former name must be reviewed again.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    v_ctx.tenant_id::text || v_environment || v_mapping.source_namespace_id::text
      || v_mapping.kind || pg_catalog.encode(v_mapping.header_digest, 'hex'), 0));
  SELECT r.* INTO v_mapping FROM public.imports_migration_remembered_mappings AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.environment = v_environment AND r.id = p_mapping_id
   FOR UPDATE OF r;
  SELECT a.* INTO v_prior FROM public.imports_migration_remembered_activity AS a
   WHERE a.tenant_id = v_ctx.tenant_id AND a.environment = v_environment AND a.operation_id = p_operation_id;
  IF FOUND AND (v_prior.mapping_id, v_prior.actor_id, v_prior.activity, v_prior.version, v_prior.sequence)
       IS NOT DISTINCT FROM (p_mapping_id, v_ctx.actor_id, p_activity, p_expected_version, p_expected_sequence + 1)
       AND v_mapping.mapping_name = p_name THEN
    RETURN pg_catalog.jsonb_build_object('outcome','existing');
  END IF;
  IF v_mapping.deleted_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome','not_found');
  END IF;
  IF v_prior.operation_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome','changed_elsewhere');
  END IF;

  SELECT pg_catalog.max(v.version) INTO v_version FROM public.imports_migration_remembered_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id AND v.environment = v_environment AND v.mapping_id = p_mapping_id;
  SELECT coalesce(pg_catalog.max(a.sequence),0) INTO v_sequence FROM public.imports_migration_remembered_activity AS a
   WHERE a.tenant_id = v_ctx.tenant_id AND a.environment = v_environment AND a.mapping_id = p_mapping_id;
  IF v_sequence IS DISTINCT FROM p_expected_sequence OR v_version IS DISTINCT FROM p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome','changed_elsewhere');
  END IF;
  IF p_activity = 'deleted' AND p_name <> v_mapping.mapping_name THEN
    RETURN pg_catalog.jsonb_build_object('outcome','name_needed');
  END IF;
  IF p_activity = 'renamed' AND p_name = v_mapping.mapping_name THEN
    RETURN pg_catalog.jsonb_build_object('outcome','existing');
  END IF;

  INSERT INTO public.imports_migration_remembered_activity (
    tenant_id, environment, mapping_id, sequence, version, operation_id, activity, actor_id, retention_class
  ) VALUES (
    v_ctx.tenant_id,v_environment,p_mapping_id,v_sequence + 1,v_version,p_operation_id,p_activity,v_ctx.actor_id,'run_evidence'
  ) ON CONFLICT (tenant_id, environment, operation_id) DO NOTHING;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('outcome','changed_elsewhere'); END IF;

  UPDATE public.imports_migration_remembered_mappings AS r
     SET mapping_name = p_name,
         deleted_at = CASE WHEN p_activity = 'deleted' THEN pg_catalog.clock_timestamp() END
   WHERE r.tenant_id = v_ctx.tenant_id AND r.environment = v_environment AND r.id = p_mapping_id;
  RETURN pg_catalog.jsonb_build_object('outcome','recorded');
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_remembered_mappings(p_tenant_id uuid, p_page integer, p_page_size integer, p_search text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.read_remembered_mappings(p_tenant_id, p_page, p_page_size, p_search);
$$;
ALTER FUNCTION public.read_remembered_mappings(uuid, integer, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_remembered_mappings(uuid, integer, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_remembered_mappings(uuid, integer, integer, text) TO authenticated;

CREATE FUNCTION public.change_remembered_mapping(p_tenant_id uuid, p_operation_id uuid, p_mapping_id uuid, p_expected_sequence integer, p_expected_version integer, p_activity text, p_name text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.change_remembered_mapping(p_tenant_id, p_operation_id, p_mapping_id, p_expected_sequence, p_expected_version, p_activity, p_name);
$$;
ALTER FUNCTION public.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text) TO authenticated;

COMMIT;
