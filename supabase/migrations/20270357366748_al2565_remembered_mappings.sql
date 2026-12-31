-- AL-2565. Save the matches a person confirms for one source. Reuse requires
-- both the same ordered headers and explicit confirmation of the offered version.
-- What a cell held is kept only for a choice that has an option, up to 256 characters.
-- Fresh tables only. The foreign keys briefly lock their referenced tables.
-- Recovery. A second run stops at CREATE TABLE public.imports_migration_remembered_mappings (42P07). No existing data is rewritten.
-- Check: SELECT pg_catalog.to_regclass('public.imports_migration_remembered_versions') IS NOT NULL;
-- Down: rollback_20270357366748_al2565_remembered_mappings.sql before the first use.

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

-- A confirmed use links the exact import revision to the version the person saw: the parent.
-- A Values edit adds one decision. Whoever accepts a version gets every decision up to it.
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
  v_base integer;
  v_headers jsonb;
  v_digest bytea;
  v_fields jsonb;
  v_known jsonb;
  v_id uuid;
  v_last integer;
  v_parent integer;
BEGIN
  v_base := tenant_guard.import_mapping_base(i);

  -- A spreadsheet may have saved matches but no person IDs. Its mapping source
  -- must never gain authority over identity matching.
  IF p_source IS NULL AND p_choice IS NOT NULL THEN
    SELECT r.source_namespace_id INTO p_source
      FROM public.imports_migration_remembered_versions AS v
      JOIN public.imports_migration_remembered_mappings AS r
        ON r.tenant_id = v.tenant_id AND r.environment = v.environment AND r.id = v.mapping_id
     WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.import_id = i.id
       AND v.mapping_version = v_base AND r.deleted_at IS NULL;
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

  SELECT v.version, v.fields INTO v_last, v_known
    FROM public.imports_migration_remembered_versions AS v
   WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.mapping_id = v_id
   ORDER BY v.version DESC LIMIT 1;
  v_last := coalesce(v_last, 0);

  IF p_choice IS NOT NULL THEN
    SELECT v.version, v.fields INTO v_parent, v_fields
      FROM public.imports_migration_remembered_versions AS v
     WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.mapping_id = v_id
       AND v.import_id = i.id AND v.mapping_version BETWEEN v_base AND i.mapping_version
     ORDER BY v.version DESC LIMIT 1;
    -- Longer than any code: that cell holds text, and text of a row is never kept here.
    IF NOT FOUND OR pg_catalog.length(p_choice ->> 'source') > 256 THEN RETURN true; END IF;

    -- A cell that is left out is no code either. All that is kept is that an earlier match ends.
    IF p_choice ->> 'optionId' IS NULL THEN
      IF NOT EXISTS (
        SELECT FROM public.imports_migration_remembered_versions AS v
         WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.mapping_id = v_id
           AND v.value_choice -> 'column' = p_choice -> 'column'
           AND v.value_choice -> 'field' = p_choice -> 'field'
           AND v.value_choice -> 'group' = p_choice -> 'group'
           AND v.value_choice ->> 'optionId' IS NOT NULL) THEN
        RETURN true;
      END IF;
      p_choice := p_choice - 'source';
    END IF;
  ELSE
    IF p_offer IS NOT NULL THEN
      -- A column without a value, or with a field this person can't write, has no answer to compare.
      IF i.source_namespace_id IS DISTINCT FROM p_source
         OR p_offer IS DISTINCT FROM pg_catalog.jsonb_build_object('id', v_id, 'version', v_last)
         OR EXISTS (
           SELECT FROM pg_catalog.jsonb_array_elements(v_fields) WITH ORDINALITY AS c(field, place)
            WHERE c.field <> 'null'::jsonb
              AND c.field IS DISTINCT FROM v_known -> (c.place::integer - 1))
      THEN RETURN false; END IF;
      v_parent := v_last;
    ELSE
      -- Confirming the columns of the same file read again gives up nothing that was taken over for it.
      SELECT v.parent_version INTO v_parent
        FROM public.imports_migration_remembered_versions AS v
        JOIN public.imports_migration_uploads AS u
          ON u.tenant_id = v.tenant_id AND u.environment = v.environment AND u.id = i.file_id
        JOIN public.imports_migration_mapping_versions AS pm
          ON pm.tenant_id = v.tenant_id AND pm.environment = v.environment
         AND pm.import_id = v.import_id AND pm.version = v.mapping_version
        JOIN public.imports_migration_mapping_versions AS cm
          ON cm.tenant_id = i.tenant_id AND cm.environment = i.environment
         AND cm.import_id = i.id AND cm.version = i.mapping_version
       WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.mapping_id = v_id
         AND v.import_id = i.id AND v.value_choice IS NULL AND v.recorded_at > u.finished_at
         AND (pm.header_row, pm.separator, pm.text_encoding, pm.sheet)
             IS NOT DISTINCT FROM (cm.header_row, cm.separator, cm.text_encoding, cm.sheet)
       ORDER BY v.version DESC LIMIT 1;
    END IF;

    -- What this file or this person could not answer stays as it was, for the next file.
    SELECT pg_catalog.jsonb_agg(
             CASE WHEN c.item -> 'field' = 'null'::jsonb
                       AND (c.item @> '{"empty": true}' OR c.item @> '{"reason": "cannot_edit"}')
                       AND NOT v_fields @> pg_catalog.jsonb_build_array(v_known -> (c.place::integer - 1))
                  THEN coalesce(v_known -> (c.place::integer - 1), 'null'::jsonb)
                  ELSE c.item -> 'field' END ORDER BY c.place)
      INTO v_fields
      FROM pg_catalog.jsonb_array_elements(p_columns) WITH ORDINALITY AS c(item, place);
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

CREATE OR REPLACE FUNCTION tenant_guard.read_import_file_values(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_upload_id uuid, p_part text, p_read_revision integer, p_header_row integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
  v_missing jsonb;
  v_right text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_missing := '{"outcome":"not_found"}';
  -- Confirm compares the checked file with the stored one, also for a person who only runs.
  v_right := CASE WHEN p_part = 'check'
                       AND 'imports.prepare' <> ALL (authz.assignment_capabilities(p_membership_id))
                  THEN 'imports.run' ELSE 'imports.prepare' END;
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  BEGIN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, v_right);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN v_missing;
  END;

  SELECT i.* INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id AND i.file_id = p_upload_id;
  IF NOT FOUND OR (v_right = 'imports.run'
                   AND (v_import.plan_revision IS NULL OR v_import.confirmed_at IS NOT NULL)) THEN
    RETURN v_missing;
  END IF;

  SELECT u.* INTO v_upload
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = v_import.tenant_id AND u.environment = v_import.environment
     AND u.import_id = v_import.id AND u.id = v_import.file_id;

  IF p_part = 'check' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'tenant_id', v_import.tenant_id, 'import_revision', v_import.revision,
      'file', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id)
              || pg_catalog.jsonb_build_object(
                   'file_sha256', v_upload.file_sha256, 'column_ends', v_upload.column_ends),
      'plan_digest', (
        SELECT p.content::jsonb -> 'sourceDigest'
          FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.plan_revision));
  END IF;

  IF p_part = 'file' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'tenant_id', v_import.tenant_id,
      'file_id', v_import.file_id, 'import_revision', v_import.revision, 'file_name', v_import.file_name,
      'header_counts', coalesce(v_upload.header_counts, '{}'::jsonb),
      'file', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id)
              || pg_catalog.jsonb_build_object(
                   'samples', v_upload.samples, 'sheets', v_upload.sheets,
                   'file_sha256', v_upload.file_sha256, 'column_ends', v_upload.column_ends),
      'reading', tenant_guard.import_file_read_open(v_upload.tenant_id, v_upload.id, v_upload.read_revision),
      'mapping', (
        SELECT pg_catalog.jsonb_build_object(
               'remembered', tenant_guard.import_remembered_offer(v_import, m),
               'environment', v_import.environment,
               'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
               'sheet', m.sheet, 'sheet_name', m.sheet_name,
               'has_edits', EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version BETWEEN (SELECT tenant_guard.import_mapping_base(v_import)) AND v_import.mapping_version)
      OR EXISTS (
        SELECT FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision
           AND p.revision IS DISTINCT FROM v_import.edits_set_aside_revision
           AND p.mapping_version BETWEEN (SELECT tenant_guard.import_mapping_base(v_import)) AND v_import.mapping_version
           AND p.content::jsonb ->> 'hasEdits' = 'true'))
          FROM public.imports_migration_mapping_versions AS m
         WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
           AND m.import_id = v_import.id AND m.version = v_import.mapping_version),
      'restrictions', (
        SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object(
                 'column', c.item -> 'column', 'header', c.item -> 'header',
                 'field', c.item -> 'restrictionField',
                 'separator', m.separator, 'sheet', m.sheet, 'headerRow', m.header_row)), '[]'::jsonb)
          FROM public.imports_migration_mapping_versions AS m
         CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.columns) AS c(item)
         WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
           AND m.import_id = v_import.id AND m.recorded_at > v_upload.finished_at
           AND c.item ->> 'restrictionField' IS NOT NULL));
  END IF;

  IF v_upload.read_revision IS DISTINCT FROM p_read_revision OR v_upload.row_count IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_part = 'rows' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_upload.tenant_id,
      'rows', (
        SELECT coalesce(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'row', h.answer -> 'row', 'cells', coalesce(h.answer -> 'cells', '[]'::jsonb))
                 ORDER BY h.place), '[]'::jsonb)
          FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) WITH ORDINALITY AS h (answer, place)));
  END IF;

  IF p_part <> 'header' OR p_part IS NULL THEN
    RETURN v_missing;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_upload.tenant_id,
    'judged', v_upload.header_reads IS NOT NULL,
    'previous', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'column', last_choice.item -> 'column', 'header', last_choice.item -> 'header',
                 'field', last_choice.item -> 'field')
               || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                    'restrictionField', last_choice.item -> 'restrictionField'))), '[]'::jsonb)
        FROM (
          SELECT DISTINCT ON (c.item -> 'column', c.item ->> 'header') c.item
            FROM public.imports_migration_mapping_versions AS m
           CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.columns) AS c (item)
           WHERE m.tenant_id = v_upload.tenant_id
             AND m.environment = v_upload.environment
             AND m.import_id = v_upload.import_id
             AND m.recorded_at > v_upload.finished_at
             AND m.sheet IS NOT DISTINCT FROM v_upload.sheet
           ORDER BY c.item -> 'column', c.item ->> 'header', m.version DESC
        ) AS last_choice),
    'header', (
      SELECT h.answer
        FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) AS h (answer)
       WHERE h.answer ->> 'row' = p_header_row::text
       LIMIT 1));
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
  v_new_source text;
  v_offer jsonb;
  v_mapping_only boolean;
  v_remember_source_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();
  v_columns := p_columns;
  v_offer := p_columns -> 'remembered';
  v_mapping_only := p_confirmed IS TRUE AND (p_columns @> '{"mappingOnly":true}') IS TRUE;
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
    IF v_step.import_id <> v_import.id OR v_step.step <> v_name
       OR pg_catalog.to_jsonb(v_step) ->> 'column_mode_choice' IS NOT NULL THEN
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
    WHEN 'columns_confirmed' THEN p_source_namespace_id
    WHEN 'columns_saved' THEN coalesce(p_source_namespace_id, v_import.source_namespace_id)
  END;

  IF pg_catalog.jsonb_typeof(p_columns) = 'object'
     AND (p_columns -> 'resetEdits' = 'true'::jsonb OR v_name = 'columns_saved' OR p_columns ? 'newSource'
          OR v_offer IS NOT NULL OR p_columns @> '{"mappingOnly":true}')
     AND pg_catalog.jsonb_typeof(p_columns -> 'columns') = 'array' THEN
    v_new_source := p_columns ->> 'newSource';

    IF p_columns ? 'newSource'
       AND (v_name <> 'header_confirmed' AND p_source_namespace_id IS NULL
            AND pg_catalog.jsonb_typeof(p_columns -> 'newSource') = 'string'
            AND v_new_source ~ '^[a-z][a-z0-9_]{0,79}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: this source cannot be registered' USING ERRCODE = '22023';
    END IF;

    v_sets_aside := p_columns @> '{"resetEdits": true}';
    p_columns := p_columns -> 'columns';
    v_columns := p_columns;
  END IF;

  v_review_first := v_sets_aside IS NOT TRUE AND (EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version BETWEEN (SELECT tenant_guard.import_mapping_base(v_import)) AND v_import.mapping_version)
      OR EXISTS (
        SELECT FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision
           AND p.revision IS DISTINCT FROM v_import.edits_set_aside_revision
           AND p.mapping_version BETWEEN (SELECT tenant_guard.import_mapping_base(v_import)) AND v_import.mapping_version
           AND p.content::jsonb ->> 'hasEdits' = 'true'));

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

  -- Offers belong to existing sources. Reject a stale offer before registering anything.
  IF v_new_source IS NOT NULL AND v_offer IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF v_new_source IS NOT NULL THEN
    INSERT INTO public.imports_migration_source_namespaces (
      tenant_id, environment, source_system, installation, mode, registered_by, retention_class
    )
    VALUES (
      v_import.tenant_id, v_import.environment, v_new_source, 'main', 'live', v_ctx.actor_id, 'run_evidence'
    )
    ON CONFLICT ON CONSTRAINT imports_migration_source_namespaces_source_key DO NOTHING;

    SELECT n.id
      INTO STRICT v_source_namespace_id
      FROM public.imports_migration_source_namespaces AS n
     WHERE n.tenant_id = v_import.tenant_id
       AND n.environment = v_import.environment
       AND n.source_system = v_new_source
       AND n.installation = 'main'
       AND n.mode = 'live';
  END IF;

  -- Remember a layout even when the file has no IDs to use for identity matching.
  v_remember_source_id := v_source_namespace_id;
  IF v_mapping_only THEN
    v_source_namespace_id := NULL;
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
                  AND (NOT v_mapping_only OR EXISTS (
                    SELECT FROM public.imports_migration_remembered_versions AS v
                      JOIN public.imports_migration_remembered_mappings AS r
                        ON (r.tenant_id, r.environment, r.id) = (v.tenant_id, v.environment, v.mapping_id)
                     WHERE (v.tenant_id, v.environment, v.import_id, v.mapping_version)
                           = (m.tenant_id, m.environment, m.import_id, coalesce((m.value_choice ->> 'base')::integer, m.version))
                       AND r.source_namespace_id = v_remember_source_id))
           END
  ) THEN
    -- Whoever confirms this header row again has settled another pick for the same read of the
    -- file. Left there, it would close Review and come back with the next confirmed columns.
    IF v_name = 'header_confirmed' AND EXISTS (
      SELECT
        FROM public.imports_migration_uploads AS u
       WHERE u.tenant_id = v_import.tenant_id
         AND u.environment = v_import.environment
         AND u.id = v_import.file_id
         AND v_import.file_choice @> pg_catalog.jsonb_build_object(
               'file_id', u.id, 'read_revision', u.read_revision)
         AND ((v_import.file_choice ->> 'header_row')::integer <> p_header_row
              OR v_import.file_choice ->> 'separator' <> p_separator)) THEN
      UPDATE public.imports_migration_imports AS i
         SET file_choice = NULL,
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
       v_import, v_ctx.actor_id, v_remember_source_id, v_version, v_columns, v_offer, NULL) THEN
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
  -- A draft that took over a remembered mapping gets everything matched for it up to that
  -- version, from every import. Later edits by a colleague never reach it, and choices made in
  -- the draft itself come first. Both stay with the column and the field they were made for.
  WITH chosen AS (
    SELECT m.*, u.finished_at
      FROM public.imports_migration_mapping_versions AS m
      JOIN public.imports_migration_uploads AS u
        ON u.tenant_id = m.tenant_id AND u.environment = m.environment AND u.id = i.file_id
     WHERE m.tenant_id = i.tenant_id AND m.environment = i.environment AND m.import_id = i.id
       AND m.version = i.mapping_version
  ), choices AS (
    SELECT false AS is_own, v.version, v.value_choice
      FROM chosen AS m
      JOIN public.imports_migration_remembered_versions AS own
        ON own.tenant_id = m.tenant_id AND own.environment = m.environment AND own.import_id = m.import_id
       AND own.mapping_version = coalesce((m.value_choice ->> 'base')::integer, m.version)
      JOIN public.imports_migration_remembered_versions AS v
        ON v.tenant_id = own.tenant_id AND v.environment = own.environment
       AND v.mapping_id = own.mapping_id AND v.version <= own.parent_version
     WHERE m.confirmed AND v.value_choice IS NOT NULL
    UNION ALL
    SELECT true, v.version, v.value_choice
      FROM chosen AS m
      JOIN public.imports_migration_mapping_versions AS v
        ON v.tenant_id = m.tenant_id AND v.environment = m.environment AND v.import_id = m.import_id
       AND v.version <= m.version AND v.recorded_at > m.finished_at
       AND (v.header_row, v.separator, v.text_encoding, v.sheet)
           IS NOT DISTINCT FROM (m.header_row, m.separator, m.text_encoding, m.sheet)
     WHERE v.value_choice IS NOT NULL
  )
  SELECT newest.value_choice
    FROM (
      SELECT DISTINCT ON (v.value_choice -> 'column', v.value_choice -> 'group') v.value_choice
        FROM choices AS v
        JOIN chosen AS m
          ON m.columns @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
               'column', v.value_choice -> 'column', 'field', v.value_choice -> 'field'))
       ORDER BY v.value_choice -> 'column', v.value_choice -> 'group', v.is_own DESC, v.version DESC
    ) AS newest
   -- Without its text, a remembered choice only says that an earlier match ended.
   WHERE newest.value_choice ? 'source';
$function$;

COMMIT;
