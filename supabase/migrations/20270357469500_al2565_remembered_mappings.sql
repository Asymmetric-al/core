-- AL-2565. Save the matches a person confirms for one source. Reuse requires
-- both the same ordered headers and explicit confirmation of the offered version.
-- Fresh tables only. The foreign keys briefly lock their referenced tables.
-- Recovery. A second run stops at CREATE TABLE public.imports_migration_remembered_mappings (42P07). No existing data is rewritten.
-- Check: SELECT pg_catalog.to_regclass('public.imports_migration_remembered_versions') IS NOT NULL;
-- Down: rollback_20270357469500_al2565_remembered_mappings.sql before the first use.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The digest bounds the index key. Compare the actual, ordered headers too.
CREATE TABLE public.imports_migration_remembered_mappings (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('preview','production')),
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  source_namespace_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind = 'people_import'),
  headers jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(headers) = 'array'),
  header_digest bytea NOT NULL CHECK (header_digest = pg_catalog.sha256(pg_catalog.convert_to(headers::text, 'UTF8'))),
  mapping_name text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(mapping_name)) BETWEEN 1 AND 120),
  deleted_at timestamptz,
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, id),
  FOREIGN KEY (tenant_id, environment, source_namespace_id)
    REFERENCES public.imports_migration_source_namespaces (tenant_id, environment, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX imports_remembered_active ON public.imports_migration_remembered_mappings
  (tenant_id, environment, source_namespace_id, kind, header_digest)
  WHERE deleted_at IS NULL;

-- A confirmed use links the exact import revision to the version the person saw.
-- A subsequent Values edit adds one decision. Other drafts never change that chain.
CREATE TABLE public.imports_migration_remembered_versions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('preview','production')),
  mapping_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  parent_version integer CHECK (parent_version > 0 AND parent_version < version),
  import_id uuid NOT NULL,
  mapping_version integer NOT NULL CHECK (mapping_version > 0),
  fields jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(fields) = 'array'),
  value_choice jsonb CHECK (pg_catalog.jsonb_typeof(value_choice) = 'object'),
  actor_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, mapping_id, version),
  UNIQUE (tenant_id, environment, import_id, mapping_version),
  FOREIGN KEY (tenant_id, environment, import_id) REFERENCES public.imports_migration_imports
    (tenant_id, environment, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, environment, mapping_id) REFERENCES public.imports_migration_remembered_mappings
    (tenant_id, environment, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, environment, mapping_id, parent_version)
    REFERENCES public.imports_migration_remembered_versions (tenant_id, environment, mapping_id, version) ON DELETE RESTRICT
);

COMMENT ON TABLE public.imports_migration_remembered_mappings IS
  'Confirmed source choices (AL-2565). tenant_guard grants: SELECT, INSERT on public.imports_migration_remembered_mappings';
ALTER TABLE public.imports_migration_remembered_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_remembered_mappings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_remembered_mappings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_remembered_mappings TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_remembered_mappings FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_remembered_mappings_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_remembered_mappings
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_remembered_mappings ENABLE ALWAYS TRIGGER imports_migration_remembered_mappings_no_mutate;
CREATE TRIGGER imports_migration_remembered_mappings_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_remembered_mappings
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_remembered_mappings ENABLE ALWAYS TRIGGER imports_migration_remembered_mappings_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_remembered_mappings', f.field_key, s.surface, false, false, false,
       CASE WHEN f.field_key IN ('mapping_name','headers','header_digest','fields','value_choice')
            THEN 'care' ELSE 'internal' END::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['tenant_id', 'environment', 'source_namespace_id', 'kind', 'id', 'headers', 'header_digest', 'mapping_name', 'deleted_at', 'retention_class']) AS f(field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s(surface);

COMMENT ON TABLE public.imports_migration_remembered_versions IS
  'Confirmed source choices (AL-2565). tenant_guard grants: SELECT, INSERT on public.imports_migration_remembered_versions';
ALTER TABLE public.imports_migration_remembered_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_remembered_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_remembered_versions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_remembered_versions TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_remembered_versions FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_remembered_versions_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_remembered_versions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_remembered_versions ENABLE ALWAYS TRIGGER imports_migration_remembered_versions_no_mutate;
CREATE TRIGGER imports_migration_remembered_versions_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_remembered_versions
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_remembered_versions ENABLE ALWAYS TRIGGER imports_migration_remembered_versions_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_remembered_versions', f.field_key, s.surface, false, false, false,
       CASE WHEN f.field_key IN ('mapping_name','headers','header_digest','fields','value_choice')
            THEN 'care' ELSE 'internal' END::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['tenant_id', 'environment', 'mapping_id', 'version', 'parent_version', 'import_id', 'mapping_version', 'fields', 'value_choice', 'actor_id', 'recorded_at', 'retention_class']) AS f(field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s(surface);

-- Masked headings and refused columns are never a reusable header set.
CREATE FUNCTION tenant_guard.import_exact_headers(p_columns jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(c.item -> 'header' ORDER BY c.place)
    FROM pg_catalog.jsonb_array_elements(p_columns) WITH ORDINALITY AS c(item, place)
  HAVING pg_catalog.bool_and(
    pg_catalog.jsonb_typeof(c.item -> 'header') IS NOT DISTINCT FROM 'string'
    AND c.item ->> 'header' !~ '^Column [0-9,]+$'
    AND c.item -> 'refused' IS NULL AND c.item -> 'column' = pg_catalog.to_jsonb(c.place));
$$;

CREATE FUNCTION tenant_guard.import_remembered_offer(
  i public.imports_migration_imports, m public.imports_migration_mapping_versions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'id', r.id, 'version', v.version, 'tenantId', r.tenant_id, 'environment', r.environment,
    'kind', r.kind, 'sourceId', r.source_namespace_id, 'headers', r.headers, 'fields', v.fields)
    FROM public.imports_migration_remembered_mappings AS r
    JOIN public.imports_migration_remembered_versions AS v
      ON v.tenant_id = r.tenant_id AND v.environment = r.environment AND v.mapping_id = r.id
   WHERE NOT m.confirmed AND i.confirmed_at IS NULL AND i.discarded_at IS NULL
     AND r.tenant_id = i.tenant_id AND r.environment = i.environment
     AND r.source_namespace_id = i.source_namespace_id AND r.kind = i.kind AND r.deleted_at IS NULL
     AND r.header_digest = pg_catalog.sha256(pg_catalog.convert_to(tenant_guard.import_exact_headers(m.columns)::text, 'UTF8'))
     AND r.headers = tenant_guard.import_exact_headers(m.columns)
   ORDER BY v.version DESC LIMIT 1;
$$;

CREATE FUNCTION tenant_guard.remember_import_mapping(
  i public.imports_migration_imports, p_actor uuid, p_source uuid, p_version integer,
  p_columns jsonb, p_offer jsonb, p_choice jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_headers jsonb;
  v_digest bytea;
  v_fields jsonb;
  v_id uuid;
  v_last integer;
  v_parent integer;
BEGIN
  -- A spreadsheet may have saved matches but no person IDs. Its mapping source
  -- must never gain authority over identity matching.
  IF p_source IS NULL AND p_choice IS NOT NULL THEN
    SELECT r.source_namespace_id INTO p_source
      FROM public.imports_migration_remembered_versions AS v
      JOIN public.imports_migration_remembered_mappings AS r
        ON r.tenant_id = v.tenant_id AND r.environment = v.environment AND r.id = v.mapping_id
     WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.import_id = i.id
       AND v.mapping_version = i.mapping_version AND r.deleted_at IS NULL;
  END IF;

  IF p_source IS NULL THEN
    RETURN p_offer IS NULL;
  END IF;

  v_headers := tenant_guard.import_exact_headers(p_columns);
  IF v_headers IS NULL OR NOT EXISTS (
    SELECT FROM public.imports_migration_mapping_versions AS prior
     WHERE prior.tenant_id = i.tenant_id AND prior.environment = i.environment
       AND prior.import_id = i.id AND prior.version = i.mapping_version
       AND tenant_guard.import_exact_headers(prior.columns) = v_headers
  ) THEN
    RETURN p_offer IS NULL;
  END IF;

  SELECT pg_catalog.jsonb_agg(c.item -> 'field' ORDER BY c.place) INTO v_fields
    FROM pg_catalog.jsonb_array_elements(p_columns) WITH ORDINALITY AS c(item, place);
  v_digest := pg_catalog.sha256(pg_catalog.convert_to(v_headers::text, 'UTF8'));

  -- Serialize only publishers of this header set, including simultaneous first use.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    i.tenant_id::text || i.environment || p_source::text || i.kind || pg_catalog.encode(v_digest, 'hex'), 0));
  SELECT r.id INTO v_id
    FROM public.imports_migration_remembered_mappings AS r
   WHERE r.tenant_id = i.tenant_id AND r.environment = i.environment AND r.kind = i.kind
     AND r.source_namespace_id = p_source AND r.header_digest = v_digest
     AND r.headers = v_headers AND r.deleted_at IS NULL;

  IF v_id IS NULL THEN
    IF p_offer IS NOT NULL THEN RETURN false; END IF;
    -- Editing a draft must never bring a deleted mapping back.
    IF p_choice IS NOT NULL THEN RETURN true; END IF;
    v_id := pg_catalog.gen_random_uuid();
    INSERT INTO public.imports_migration_remembered_mappings (
      tenant_id, environment, id, kind, source_namespace_id, headers, header_digest, mapping_name, retention_class
    ) VALUES (
      i.tenant_id, i.environment, v_id, i.kind, p_source, v_headers, v_digest,
      'People import ' || pg_catalog.left(v_id::text, 8), 'run_evidence');
  END IF;

  SELECT coalesce(pg_catalog.max(v.version), 0) INTO v_last
    FROM public.imports_migration_remembered_versions AS v
   WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.mapping_id = v_id;

  IF p_offer IS NOT NULL THEN
    IF i.source_namespace_id IS DISTINCT FROM p_source
       OR p_offer IS DISTINCT FROM pg_catalog.jsonb_build_object('id', v_id, 'version', v_last)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_remembered_versions AS v
          WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.mapping_id = v_id
            AND v.version = v_last AND v.fields = v_fields)
    THEN RETURN false; END IF;
    v_parent := v_last;
  ELSIF p_choice IS NOT NULL THEN
    SELECT v.version INTO v_parent FROM public.imports_migration_remembered_versions AS v
     WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.mapping_id = v_id
       AND v.import_id = i.id AND v.mapping_version = i.mapping_version AND v.fields = v_fields;
    IF NOT FOUND THEN RETURN true; END IF;
  END IF;

  INSERT INTO public.imports_migration_remembered_versions (
    tenant_id, environment, mapping_id, version, parent_version, import_id, mapping_version,
    fields, value_choice, actor_id, retention_class
  ) VALUES (
    i.tenant_id, i.environment, v_id, v_last + 1, v_parent, i.id, p_version, v_fields,
    p_choice - ARRAY['revision','row','base'], p_actor, 'run_evidence');
  RETURN true;
END;
$$;

ALTER FUNCTION tenant_guard.import_exact_headers(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_exact_headers(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_exact_headers(jsonb) TO tenant_guard;

ALTER FUNCTION tenant_guard.import_remembered_offer(public.imports_migration_imports, public.imports_migration_mapping_versions) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_remembered_offer(public.imports_migration_imports, public.imports_migration_mapping_versions) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_remembered_offer(public.imports_migration_imports, public.imports_migration_mapping_versions) TO tenant_guard;

ALTER FUNCTION tenant_guard.remember_import_mapping(public.imports_migration_imports, uuid, uuid, integer, jsonb, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.remember_import_mapping(public.imports_migration_imports, uuid, uuid, integer, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.remember_import_mapping(public.imports_migration_imports, uuid, uuid, integer, jsonb, jsonb, jsonb) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(p_tenant_id uuid, p_import_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_rights text[];
  v_import public.imports_migration_imports%ROWTYPE;
  v_runs_check boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_rights := authz.assignment_capabilities(v_ctx.assignment_id);
  -- Confirm compares the checked file and columns. Only a finished check needs that.
  v_runs_check := 'imports.run' = ANY(v_rights)
    AND v_import.plan_revision IS NOT NULL AND v_import.confirmed_at IS NULL;

  RETURN tenant_guard.import_results(v_import) || tenant_guard.import_last_rename(v_import)
    || pg_catalog.jsonb_build_object(
      'discard_at', CASE WHEN v_import.discarded_at IS NULL THEN tenant_guard.draft_discard_due(v_import) END,
      'discarded_at', v_import.discarded_at,
      'expired', v_import.discarded_at IS NOT NULL AND EXISTS (
        SELECT FROM public.imports_migration_import_steps AS ending
         WHERE ending.tenant_id = v_import.tenant_id AND ending.environment = v_import.environment
           AND ending.import_id = v_import.id AND ending.revision = v_import.revision AND ending.step = 'draft_expired'))
    || CASE WHEN 'imports.run' = ANY(v_rights) AND NOT 'imports.prepare' = ANY(v_rights)
                 AND v_import.status = 'needs_attention' AND v_import.importing_stopped IS NOT NULL
                 AND v_import.new_count + coalesce(v_import.update_count, 0) >
                     v_import.written_count + v_import.not_written_count + v_import.filled_in_count
                     + v_import.not_filled_in_count + v_import.kept_outcome_count
       THEN pg_catalog.jsonb_build_object('resume_fields', (
         SELECT coalesce(pg_catalog.jsonb_agg(keys.field ORDER BY keys.first_place), '[]'::jsonb)
           FROM (
             SELECT c.item ->> 'field' AS field, pg_catalog.min(c.place) AS first_place
               FROM pg_catalog.jsonb_array_elements(v_import.mapped_fields) WITH ORDINALITY AS c(item, place)
              WHERE c.item ->> 'field' IS NOT NULL
              GROUP BY c.item ->> 'field') AS keys))
       ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'started_by_name', tenant_guard.import_person_name(v_import.tenant_id, v_import.created_by),
    'shown_status', tenant_guard.shown_import_status(v_import),
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
      || CASE WHEN v_runs_check THEN pg_catalog.jsonb_build_object(
           'file_id', v_import.file_id, 'file_type', v_import.file_type,
           'mapping_version', v_import.mapping_version)
         ELSE '{}'::jsonb END,
    'time_zone', private.imports_ministry_time_zone(v_import.tenant_id),
    'history', CASE WHEN v_rights && ARRAY['imports.prepare', 'imports.run']
                    THEN tenant_guard.import_history(v_import, v_ctx.actor_id) ELSE '[]'::jsonb END,
    'stopped_for', CASE WHEN v_import.importing_stopped = 'authority_lost'
                        THEN tenant_guard.import_person_name(v_import.tenant_id, coalesce(v_import.resumed_by, v_import.confirmed_by)) END,
    'people', CASE WHEN v_import.confirmed_at IS NULL AND v_import.plan_revision IS NOT NULL
                        AND v_import.needs_fixing_count + coalesce(v_import.needs_decision_count, 0) = 0
                   THEN tenant_guard.count_import_people(v_import) END,
    'waits_for', CASE WHEN v_import.status = 'waiting_to_start' THEN coalesce(
      (SELECT pg_catalog.jsonb_build_object(
                'job', CASE WHEN j.import_id IS NULL THEN 'first_importer' ELSE 'import' END,
                'kind', j.kind, 'started_at', j.started_at, 'started_by', j.started_by_name)
         FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
        ORDER BY j.import_id NULLS LAST
        LIMIT 1),
      (SELECT pg_catalog.jsonb_build_object(
                'job', 'older_import', 'kind', NULL, 'started_at', NULL, 'started_by', NULL)
         FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = v_import.tenant_id
          AND i.environment = v_import.environment
          AND i.status = 'waiting_to_start'
          AND (i.confirmed_at, i.id) < (v_import.confirmed_at, v_import.id)
        LIMIT 1)) END,
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT CASE WHEN 'imports.prepare' = ANY(v_rights) THEN pg_catalog.jsonb_build_object(
               'remembered', tenant_guard.import_remembered_offer(v_import, m),
               'environment', v_import.environment,
               'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
               'sheet', m.sheet, 'sheet_name', m.sheet_name,
               'has_edits', EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version = v_import.mapping_version)
      OR EXISTS (
        SELECT FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.plan_revision
           AND p.mapping_version = v_import.mapping_version AND p.content::jsonb ->> 'hasEdits' = 'true'))
             ELSE pg_catalog.jsonb_build_object(
               'confirmed', m.confirmed,
               'columns', (SELECT coalesce(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object('field', c.value -> 'field')
                 || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL
                              AND c.value #>> '{rules,override,at}' IS NOT NULL
                      THEN pg_catalog.jsonb_build_object('override', pg_catalog.jsonb_build_object(
                        'column', c.value -> 'column',
                        'at', c.value #> '{rules,override,at}',
                        'yours', (c.value #>> '{rules,override,by}') IS NOT DISTINCT FROM private.caller_profile_id()::text))
                      ELSE '{}'::jsonb END
                 ORDER BY c.ordinality), '[]'::jsonb)
                 FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c)) END
        FROM public.imports_migration_mapping_versions AS m
       WHERE ('imports.prepare' = ANY(v_rights) OR v_runs_check)
         AND m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version),
    'left_out_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'field_key', l.field_key, 'reason_code', l.reason_code, 'first_row', l.first_row)
               ORDER BY l.recorded_at, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE ('imports.prepare' = ANY(v_rights)
              -- Whoever confirmed agreed to leave these fields out.
              OR ('imports.run' = ANY(v_rights) AND v_import.confirmed_by = v_ctx.actor_id
                  AND l.reason_code = 'confirmer_cannot_edit'))
         AND l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_columns(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_header_row integer, p_separator text, p_text_encoding text, p_columns jsonb, p_confirmed boolean, p_source_namespace_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_version integer;
  v_source_namespace_id uuid;
  v_earlier jsonb;
  v_columns jsonb;
  v_person_id uuid;
  v_now timestamptz;
  v_sheet integer;
  v_sheet_name text;
  v_reviewed_sheet_name text;
  v_sets_aside boolean;
  v_name text;
  v_file_choice jsonb;
  v_review_first boolean;
  v_choice_keys text[];
  v_offer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();
  v_columns := p_columns;
  v_offer := p_columns -> 'remembered';
  v_name := CASE
    WHEN p_columns @> '{"fileChoice": true}' THEN 'file_choice_saved'
    WHEN p_confirmed THEN 'columns_confirmed'
    WHEN p_columns @> '{"choices": true}' THEN 'columns_saved'
    ELSE 'header_confirmed'
  END;
  -- What Confirm of a header row does not decide.
  v_choice_keys := ARRAY['field', 'chosen', 'reason', 'rules', 'fromAddressService', 'examples', 'found'];

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  SELECT s.*
    INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_step.import_id <> v_import.id OR v_step.step <> v_name THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR v_import.file_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF v_name = 'file_choice_saved' THEN
    SELECT pg_catalog.jsonb_build_object(
             'file_id', u.id, 'read_revision', u.read_revision, 'separator', p_separator, 'header_row', p_header_row)
      INTO v_file_choice
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = v_import.tenant_id
       AND u.environment = v_import.environment
       AND u.id = v_import.file_id;

    IF v_file_choice = v_import.file_choice THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
    END IF;

    UPDATE public.imports_migration_imports AS i
       SET file_choice = v_file_choice,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;

    INSERT INTO public.imports_migration_import_steps (
      tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
    )
    VALUES (
      v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
      v_name, v_ctx.actor_id, 'run_evidence'
    );

    RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  v_source_namespace_id := CASE v_name
    WHEN 'columns_confirmed' THEN CASE
      WHEN (p_columns @> '{"mappingOnly":true}') IS NOT TRUE THEN p_source_namespace_id END
    WHEN 'columns_saved' THEN coalesce(p_source_namespace_id, v_import.source_namespace_id)
  END;

  IF pg_catalog.jsonb_typeof(p_columns) = 'object'
     AND (p_columns -> 'resetEdits' = 'true'::jsonb OR v_name = 'columns_saved' OR v_offer IS NOT NULL OR p_columns @> '{"mappingOnly":true}')
     AND pg_catalog.jsonb_typeof(p_columns -> 'columns') = 'array' THEN
    v_sets_aside := p_columns @> '{"resetEdits": true}';
    p_columns := p_columns -> 'columns';
    v_columns := p_columns;
  END IF;

  v_review_first := v_sets_aside IS NOT TRUE AND (EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version = v_import.mapping_version)
      OR EXISTS (
        SELECT FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.plan_revision
           AND p.mapping_version = v_import.mapping_version AND p.content::jsonb ->> 'hasEdits' = 'true'));

  IF p_source_namespace_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.imports_migration_source_namespaces AS n
     WHERE n.tenant_id = v_import.tenant_id
       AND n.environment = v_import.environment
       AND n.id = p_source_namespace_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'source_not_found');
  END IF;

  SELECT coalesce(pg_catalog.max(m.version), 0) + 1
    INTO v_version
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id
     AND m.environment = v_import.environment
     AND m.import_id = v_import.id;

  IF pg_catalog.jsonb_typeof(p_columns) = 'array' AND EXISTS (
    SELECT
      FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
     WHERE c.item #> '{rules,override}' IS NOT NULL
  ) THEN
    IF EXISTS (
      SELECT
        FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
       WHERE c.item #> '{rules,override}' IS NOT NULL
         AND (pg_catalog.jsonb_typeof(c.item #> '{rules,override,reason}') = 'string'
              AND pg_catalog.char_length(pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'))
                  BETWEEN 1 AND 500) IS NOT TRUE
    ) THEN
      RAISE EXCEPTION 'override_reason_is_not_usable' USING ERRCODE = '22023';
    END IF;

    v_person_id := private.caller_profile_id();

    IF v_person_id IS NULL THEN
      RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    SELECT m.columns
      INTO v_earlier
      FROM public.imports_migration_mapping_versions AS m
     WHERE m.tenant_id = v_import.tenant_id
       AND m.environment = v_import.environment
       AND m.import_id = v_import.id
       AND m.version = v_import.mapping_version;

    SELECT pg_catalog.jsonb_agg(
             CASE
               WHEN c.item #> '{rules,override}' IS NULL THEN c.item
               ELSE pg_catalog.jsonb_set(
                      c.item, '{rules,override}',
                      coalesce(
                        (SELECT e.item #> '{rules,override}'
                           FROM pg_catalog.jsonb_array_elements(v_earlier) AS e (item)
                          WHERE e.item -> 'column' = c.item -> 'column'
                            AND e.item -> 'header' = c.item -> 'header'
                            AND e.item #>> '{rules,override,reason}'
                                = pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n')
                          LIMIT 1),
                        pg_catalog.jsonb_build_object(
                          'reason', pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'),
                          'by', v_person_id,
                          'at', v_now)))
             END
             ORDER BY c.place)
      INTO v_columns
      FROM pg_catalog.jsonb_array_elements(p_columns) WITH ORDINALITY AS c (item, place);
  END IF;

  -- The caller never names the sheet of an Excel file: it is the one the read has stored.
  IF v_import.file_type = 'xlsx' THEN
    SELECT u.sheet, s.sheet ->> 'name'
      INTO v_sheet, v_sheet_name
      FROM public.imports_migration_uploads AS u
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(u.sheets) AS s (sheet)
     WHERE u.tenant_id = v_import.tenant_id
       AND u.environment = v_import.environment
       AND u.import_id = v_import.id
       AND u.id = v_import.file_id
       AND u.row_count IS NOT NULL
       AND s.sheet ->> 'ordinal' = u.sheet::text;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
  END IF;

  -- The same answer again changes nothing: no revision, no step and no new check.
  IF v_sets_aside IS NOT TRUE AND EXISTS (
    SELECT
      FROM public.imports_migration_mapping_versions AS m
     WHERE m.tenant_id = v_import.tenant_id
       AND m.environment = v_import.environment
       AND m.import_id = v_import.id
       AND m.version = v_import.mapping_version
       AND (m.header_row, m.separator, m.text_encoding, m.sheet)
           IS NOT DISTINCT FROM (p_header_row, p_separator, p_text_encoding, v_sheet)
       AND CASE
             WHEN v_name = 'header_confirmed' THEN
               (SELECT pg_catalog.jsonb_agg(c.item - v_choice_keys ORDER BY c.place)
                  FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c (item, place))
               IS NOT DISTINCT FROM
               (SELECT pg_catalog.jsonb_agg(c.item - v_choice_keys ORDER BY c.place)
                  FROM pg_catalog.jsonb_array_elements(v_columns) WITH ORDINALITY AS c (item, place))
             ELSE m.columns = v_columns
                  AND (m.confirmed OR NOT p_confirmed)
                  AND v_import.source_namespace_id IS NOT DISTINCT FROM v_source_namespace_id
           END
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF v_review_first THEN
    RAISE EXCEPTION 'review_existing_edits_first' USING ERRCODE = '22023';
  END IF;

  IF v_sheet_name IS NOT NULL AND v_import.reviewed_plan_revision IS NOT NULL THEN
    SELECT m.sheet_name
      INTO v_reviewed_sheet_name
      FROM public.imports_migration_plan_revisions AS p
      JOIN public.imports_migration_mapping_versions AS m
        ON m.tenant_id = p.tenant_id
       AND m.environment = p.environment
       AND m.import_id = p.import_id
       AND m.version = p.mapping_version
     WHERE p.tenant_id = v_import.tenant_id
       AND p.environment = v_import.environment
       AND p.import_id = v_import.id
       AND p.revision = v_import.reviewed_plan_revision;
  END IF;

  IF p_confirmed AND NOT tenant_guard.remember_import_mapping(
       v_import, v_ctx.actor_id, p_source_namespace_id, v_version, v_columns, v_offer, NULL) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, sheet, sheet_name, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_version, p_header_row, p_separator,
    p_text_encoding, v_columns, p_confirmed, v_sheet, v_sheet_name, 'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version,
         source_namespace_id = v_source_namespace_id,
         file_choice = CASE WHEN v_name <> 'header_confirmed' THEN i.file_choice END,
         reviewed_plan_revision = CASE
           WHEN i.source_namespace_id IS NOT DISTINCT FROM v_source_namespace_id
                AND (v_sheet_name IS NULL
                     OR v_reviewed_sheet_name IS NULL
                     OR v_sheet_name = v_reviewed_sheet_name)
           THEN i.reviewed_plan_revision
         END,
         -- Decisions still carry from this plan. Its corrections never do again.
         edits_set_aside_revision = CASE WHEN v_sets_aside THEN i.reviewed_plan_revision
                                         ELSE i.edits_set_aside_revision END,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    v_name, v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_value(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_row integer, p_column integer, p_option_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_cell record;
  v_version integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_operation_id IS NULL OR (p_expected_revision > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: missing operation or revision' USING ERRCODE = '22023';
  END IF;

  SELECT i.* INTO v_import FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id AND i.kind IN ('people_import','gift_file')
     FOR UPDATE OF i;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (SELECT s.is_on FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment AND s.target = v_import.kind
       ORDER BY s.revision DESC LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  SELECT s.* INTO v_step FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment AND s.operation_id = p_operation_id;
  IF FOUND THEN
    IF (v_step.import_id, v_step.actor_id, v_step.step, v_step.revision - 1)
       IS DISTINCT FROM (v_import.id, v_ctx.actor_id, 'value_saved'::text, p_expected_revision)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_mapping_versions AS m
          WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
            AND m.import_id = v_import.id AND (m.value_choice ->> 'revision')::integer = v_step.revision
            AND (m.value_choice ->> 'row')::integer = p_row AND (m.value_choice ->> 'column')::integer = p_column
            AND m.value_choice ->> 'optionId' IS NOT DISTINCT FROM p_option_id) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

IF v_import.confirmed_at IS NOT NULL OR v_import.status = 'discarded'
     OR p_expected_revision <> v_import.revision OR v_import.checking_revision IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_row IS NULL OR p_row <= 0 OR p_column IS NULL OR p_column <= 0
     OR (p_option_id IS NOT NULL AND (pg_catalog.btrim(p_option_id) = '' OR pg_catalog.length(p_option_id) > 256)) THEN
    RAISE EXCEPTION 'imports: invalid value choice' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_cell FROM tenant_guard.import_option_cells(v_import, p_column, p_row) AS c;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF EXISTS (SELECT FROM tenant_guard.import_option_choices(v_import) AS d
              WHERE d.choice -> 'column' = pg_catalog.to_jsonb(p_column)
                AND d.choice ->> 'group' = v_cell.group_key
                AND d.choice ->> 'optionId' IS NOT DISTINCT FROM p_option_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF EXISTS (
    SELECT FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
       AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision
       AND (p.content::jsonb ->> 'hasEdits' = 'true' OR EXISTS (
          SELECT FROM public.imports_migration_plan_edits AS e
           WHERE e.tenant_id = p.tenant_id AND e.environment = p.environment
             AND e.import_id = p.import_id AND e.plan_revision = p.revision))) THEN
    RAISE EXCEPTION 'review_existing_edits_first' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, sheet, sheet_name, retention_class, value_choice
  )
  SELECT m.tenant_id, m.environment, m.import_id, m.version + 1, m.header_row, m.separator,
         m.text_encoding, m.columns, true, m.sheet, m.sheet_name, 'run_staging',
         pg_catalog.jsonb_build_object('base', coalesce((m.value_choice ->> 'base')::integer, m.version),
           'revision', v_import.revision + 1, 'row', p_row, 'column', p_column,
           'field', v_cell.field_key, 'group', v_cell.group_key,
           'source', v_cell.source_value, 'optionId', p_option_id)
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment AND m.import_id = v_import.id
     AND m.version = v_import.mapping_version
  RETURNING version INTO STRICT v_version;

  PERFORM tenant_guard.remember_import_mapping(
    v_import, v_ctx.actor_id, v_import.source_namespace_id, v_version, m.columns, NULL, m.value_choice)
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
     AND m.import_id = v_import.id AND m.version = v_version;

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version, revision = i.revision + 1,
         plan_revision = NULL, row_count = NULL, new_count = NULL, needs_fixing_count = NULL,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id AND i.environment = v_import.environment AND i.id = v_import.id
  RETURNING i.* INTO STRICT v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  ) VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'value_saved', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded',
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.import_option_choices(i public.imports_migration_imports)
 RETURNS TABLE(choice jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
-- Follow only the accepted version, even if a colleague has since edited
  -- or removed the source mapping. Local choices take precedence.
  WITH RECURSIVE inherited AS (
    SELECT v.mapping_id, v.version, v.parent_version, v.value_choice
      FROM public.imports_migration_mapping_versions AS m
      JOIN public.imports_migration_remembered_versions AS v
        ON v.tenant_id = m.tenant_id AND v.environment = m.environment AND v.import_id = m.import_id
       AND v.mapping_version = coalesce((m.value_choice ->> 'base')::integer, m.version)
     WHERE m.tenant_id = i.tenant_id AND m.environment = i.environment AND m.import_id = i.id
       AND m.version = i.mapping_version AND m.confirmed
    UNION ALL
    SELECT v.mapping_id, v.version, v.parent_version, v.value_choice
      FROM inherited AS parent
      JOIN public.imports_migration_remembered_versions AS v
        ON v.tenant_id = i.tenant_id AND v.environment = i.environment
       AND v.mapping_id = parent.mapping_id AND v.version = parent.parent_version
  ), choices AS (
    SELECT false AS local_choice, v.version, v.value_choice FROM inherited AS v WHERE v.value_choice IS NOT NULL
    UNION ALL
    SELECT true, v.version, v.value_choice
      FROM public.imports_migration_mapping_versions AS m
      JOIN public.imports_migration_mapping_versions AS v
        ON v.tenant_id = m.tenant_id AND v.environment = m.environment AND v.import_id = m.import_id
       AND v.version BETWEEN (m.value_choice ->> 'base')::integer + 1 AND m.version
     WHERE m.tenant_id = i.tenant_id AND m.environment = i.environment AND m.import_id = i.id
       AND m.version = i.mapping_version AND v.value_choice IS NOT NULL
  )
  SELECT DISTINCT ON (v.value_choice -> 'column', v.value_choice -> 'group') v.value_choice
    FROM choices AS v
   ORDER BY v.value_choice -> 'column', v.value_choice -> 'group', v.local_choice DESC, v.version DESC;
$function$;

COMMIT;
