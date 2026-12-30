-- AL-2580. A person who holds Manage gives an import another name. The page and the list show
-- who did it and when, apart from who started the import.
--
-- 1. public.imports_migration_import_activity: what a person did with an import that no step
--    of its work records. A row holds identifiers, the kind of activity and the time, never a name: the
--    old name and the new one stay out of it. The sequence is given under the lock of the import.
-- 2. The human command rename_data_import writes imports_migration_imports.name and nothing
--    else of the import: not the revision, the file, the plan, a job or a time. The version of
--    a name is the sequence of the change that gave it, and 0 for the name an import starts with.
--    A name given to an older version is refused. A repeated operation answers like the first.
-- 3. The command needs the rights to view, prepare and run together, which only Manage gives,
--    checked under the lock of the assignment. The kind of import must be switched on. It says
--    what is wrong with a name without repeating it.
-- 4. read_data_import and read_data_imports add the last change of name. A protected person has
--    no name there, like a protected starter.
-- 5. list_sweep_artifacts counts a change of name as a change of a draft, so the draft is kept
--    from that day on. private.imports_deletion_rule_version is 10.
--    Reviewed digest: 12b754b42d7bd460d8f9bf553e8cc96d5f06a6dc07680dfa8a1d68157b584308
--
-- Lock order is unchanged: organization, assignment, own import. A running job that holds the
-- import makes this command wait for its transaction, and the other way round.
--
-- Locks of this file: CREATE TABLE takes SHARE ROW EXCLUSIVE on public.tenants for its foreign
-- key until COMMIT. The field policy insert takes ROW EXCLUSIVE. Each lock waits at most five
-- seconds.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_import_activity') IS NOT NULL;
-- Down: rollback_20270357469200_al2580_rename_import.sql, only while nobody has renamed an import.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_import_activity (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  operation_id uuid NOT NULL CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  activity text NOT NULL CHECK (activity = 'renamed'),
  actor_id uuid NOT NULL CHECK (actor_id <> '00000000-0000-0000-0000-000000000000'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, sequence),
  CONSTRAINT imports_migration_import_activity_operation_key
    UNIQUE (tenant_id, environment, operation_id)
);

COMMENT ON TABLE public.imports_migration_import_activity IS
  'Who did what with an import beside its steps (AL-2580). Identifiers only. tenant_guard grants: SELECT, INSERT on public.imports_migration_import_activity';
ALTER TABLE public.imports_migration_import_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_import_activity FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_import_activity
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_import_activity TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_import_activity
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_import_activity_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_import_activity
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_activity
  ENABLE ALWAYS TRIGGER imports_migration_import_activity_no_mutate;
CREATE TRIGGER imports_migration_import_activity_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_import_activity
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_activity
  ENABLE ALWAYS TRIGGER imports_migration_import_activity_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_import_activity', f.field_key, s.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['tenant_id', 'environment', 'import_id', 'sequence', 'operation_id',
    'activity', 'actor_id', 'recorded_at', 'retention_class']) AS f (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.import_last_rename(p_import public.imports_migration_imports)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object('last_rename', (
    SELECT pg_catalog.jsonb_build_object(
             'version', a.sequence,
             'renamed_at', a.recorded_at,
             'renamed_by_name', tenant_guard.import_person_name(a.tenant_id, a.actor_id))
      FROM public.imports_migration_import_activity AS a
     WHERE a.tenant_id = p_import.tenant_id
       AND a.environment = p_import.environment
       AND a.import_id = p_import.id
       AND a.activity = 'renamed'
     ORDER BY a.sequence DESC
     LIMIT 1));
$function$;
ALTER FUNCTION tenant_guard.import_last_rename(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_last_rename(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_last_rename(public.imports_migration_imports) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.rename_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_name_version integer, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_known record;
  v_last integer;
  v_version integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage changes the name of an import' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_operation_id IS NOT NULL AND p_expected_name_version >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a new name has an operation and the version it replaces' USING ERRCODE = '22023';
  END IF;

  -- Spaces and signs that show nothing are no name.
  IF (p_name ~ '[^[:space:]\u00A0\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF]') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'name_needed');
  END IF;

  -- The CHECK of the table would repeat the whole row in its message.
  IF p_name <> pg_catalog.btrim(p_name)
     OR pg_catalog.char_length(p_name) > 200
     OR p_name ~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]' THEN
    RAISE EXCEPTION 'imports: this name cannot be stored' USING ERRCODE = '22023';
  END IF;

  v_environment := private.imports_environment();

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

  IF (SELECT s.is_on
        FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.environment = v_environment
         AND s.target = v_import.kind
       ORDER BY s.revision DESC
       LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  SELECT coalesce(pg_catalog.max(a.sequence), 0),
         coalesce(pg_catalog.max(a.sequence) FILTER (WHERE a.activity = 'renamed'), 0)
    INTO v_last, v_version
    FROM public.imports_migration_import_activity AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.environment = v_environment
     AND a.import_id = v_import.id;

  SELECT a.import_id, a.actor_id, a.activity, a.sequence
    INTO v_known
    FROM public.imports_migration_import_activity AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.environment = v_environment
     AND a.operation_id = p_operation_id;

  IF FOUND AND ((v_known.import_id, v_known.actor_id, v_known.activity)
                  IS DISTINCT FROM (v_import.id, v_ctx.actor_id, 'renamed')
                OR (v_known.sequence = v_version AND v_import.name <> p_name)) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF NOT FOUND AND v_version <> p_expected_name_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF FOUND OR v_import.name = p_name THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET name = p_name
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = v_import.id
  RETURNING i.* INTO STRICT v_import;

  INSERT INTO public.imports_migration_import_activity (
    tenant_id, environment, import_id, sequence, operation_id, activity, actor_id, retention_class
  )
  VALUES (
    v_ctx.tenant_id, v_environment, v_import.id, v_last + 1, p_operation_id, 'renamed',
    v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.rename_data_import(uuid, uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.rename_data_import(uuid, uuid, uuid, integer, text) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.rename_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_name_version integer, p_name text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.rename_data_import(p_tenant_id, p_operation_id, p_import_id, p_expected_name_version, p_name);
$function$;
ALTER FUNCTION public.rename_data_import(uuid, uuid, uuid, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.rename_data_import(uuid, uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rename_data_import(uuid, uuid, uuid, integer, text) TO authenticated;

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

CREATE OR REPLACE FUNCTION tenant_guard.read_data_imports(p_tenant_id uuid, p_needs_attention boolean, p_kind text, p_status text, p_started_by uuid, p_from date, p_to date, p_page integer, p_page_size integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_zone text;
  v_answer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.view');

  IF (p_needs_attention IS NOT NULL AND p_page >= 1 AND p_page_size BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: this page of the list cannot be read'
      USING ERRCODE = '22023';
  END IF;

  v_zone := private.imports_ministry_time_zone(v_ctx.tenant_id);

  WITH listed AS MATERIALIZED (
    SELECT i.id, i.kind, i.name, i.created_by, i.created_at, i.row_count,
           tenant_guard.shown_import_status(i) AS status
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.environment = private.imports_environment()
       AND i.kind IN ('people_import', 'gift_file', 'switch_run')
  ), starters AS MATERIALIZED (
    SELECT s.created_by AS id, r.is_protected,
           CASE WHEN r.is_protected THEN NULL
                ELSE NULLIF(private.profile_display_name(s.created_by), s.created_by::text) END AS name
      FROM (SELECT DISTINCT l.created_by FROM listed AS l) AS s
     CROSS JOIN LATERAL (
       SELECT EXISTS (
                SELECT FROM public.account_links AS a
                  JOIN public.parties AS p ON p.tenant_id = a.tenant_id AND p.id = a.party_id
                 WHERE a.tenant_id = v_ctx.tenant_id
                   AND a.user_id = s.created_by
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) AS is_protected
     ) AS r
  ), matched AS MATERIALIZED (
    SELECT l.*
      FROM listed AS l
     WHERE (NOT p_needs_attention OR l.status IN ('needs_attention', 'stopped', 'failed'))
       AND (p_kind IS NULL OR l.kind = p_kind)
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_started_by IS NULL
            OR l.created_by = p_started_by
            OR NOT EXISTS (
                 SELECT FROM starters AS s WHERE s.id = p_started_by AND NOT s.is_protected))
       AND (p_from IS NULL OR (l.created_at AT TIME ZONE v_zone)::date >= p_from)
       AND (p_to IS NULL OR (l.created_at AT TIME ZONE v_zone)::date <= p_to)
  ), counted AS (
    SELECT pg_catalog.count(*)::integer AS total FROM matched
  ), asked AS (
    SELECT c.total,
           LEAST(p_page, GREATEST(1, pg_catalog.ceil(c.total::numeric / p_page_size)::integer)) AS page
      FROM counted AS c
  ), shown AS (
    SELECT m.*
      FROM matched AS m
     ORDER BY m.created_at DESC, m.id DESC
    OFFSET (SELECT (a.page - 1)::bigint * p_page_size FROM asked AS a)
     LIMIT p_page_size
  )
  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', v_ctx.tenant_id,
           'time_zone', v_zone,
           'any', EXISTS (SELECT FROM listed),
           'total', a.total,
           'page', a.page,
           'kinds', (
             SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT l.kind), '[]'::jsonb) FROM listed AS l),
           'statuses', (
             SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT l.status), '[]'::jsonb) FROM listed AS l),
           'people', (
             SELECT coalesce(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object('id', s.id, 'name', s.name)
                      ORDER BY pg_catalog.lower(s.name) NULLS LAST, s.id), '[]'::jsonb)
               FROM starters AS s
              WHERE NOT s.is_protected),
           'imports', (
             SELECT coalesce(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', p.id,
                        'kind', p.kind,
                        'name', p.name,
                        'status', p.status,
                        'started_by_name', s.name,
                        'created_at', p.created_at,
                        'row_count', p.row_count) || tenant_guard.import_results(i)
                          || tenant_guard.import_last_rename(i)
                      ORDER BY p.created_at DESC, p.id DESC), '[]'::jsonb)
               FROM shown AS p
               JOIN starters AS s ON s.id = p.created_by
               JOIN public.imports_migration_imports AS i
                 ON i.tenant_id = v_ctx.tenant_id
                AND i.environment = private.imports_environment()
                AND i.id = p.id))
    INTO STRICT v_answer
    FROM asked AS a;

  RETURN v_answer;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.list_sweep_artifacts(p_tenant_id uuid, p_source text, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamp with time zone, kept_because text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_closed timestamptz := private.imports_tenant_closed_at(p_tenant_id);
BEGIN
  IF p_source = 'uploads' THEN
    RETURN QUERY SELECT * FROM tenant_guard.list_upload_artifacts(p_tenant_id, p_after, p_limit, p_only);
    RETURN;
  END IF;

  IF p_source = 'plan_edit_values' THEN
    RETURN QUERY
    SELECT i.id, 'plan_edit_cell_values'::public.imports_migration_retention_class,
           ARRAY['plan_edit_cell_values'],
           private.imports_deletion_date('plan_edit_cell_values', pg_catalog.jsonb_build_object(
             'reversal_window_ends_at', i.finished_at + interval '30 days')),
           CASE WHEN i.finished_at IS NULL THEN 'in_use' END
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment()
       AND i.confirmed_at IS NOT NULL
       AND (p_only IS NULL OR i.id = p_only)
       AND (p_after IS NULL OR i.id > p_after)
       AND EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS v
                    WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.import_id = i.id)
     ORDER BY i.id LIMIT p_limit;
    RETURN;
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT i.id,
         k.artifact_class,
         CASE WHEN k.artifact_class = 'import_draft' AND s.staged THEN ARRAY['import_draft', 'run_staging']
              ELSE ARRAY[k.artifact_class::text] END,
         CASE k.artifact_class
           WHEN 'import_draft' THEN private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object(
             'changed_at', GREATEST(i.created_at, i.checking_started_at, (
               SELECT pg_catalog.max(h.recorded_at)
                 FROM public.imports_migration_import_steps AS h
                WHERE h.tenant_id = i.tenant_id
                  AND h.environment = i.environment
                  AND h.import_id = i.id), (
               SELECT pg_catalog.max(a.recorded_at)
                 FROM public.imports_migration_import_activity AS a
                WHERE a.tenant_id = i.tenant_id
                  AND a.environment = i.environment
                  AND a.import_id = i.id))))
           WHEN 'run_staging' THEN private.imports_deletion_date('run_staging', pg_catalog.jsonb_build_object(
             'committed_at', i.finished_at, 'final_run', false, 'tenant_closed_at', v_closed))
         END,
         CASE
           WHEN k.artifact_class = 'import_draft'
                AND tenant_guard.import_draft_file_in_use(i.tenant_id, i.id, i.file_id) THEN 'in_use'
           WHEN k.artifact_class = 'import_draft'
                AND i.checking_revision IS NOT NULL AND i.checking_stopped IS NULL
                AND EXISTS (
                  SELECT FROM public.workflow_dispatch_requests AS r
                   WHERE r.tenant_id = i.tenant_id
                     AND r.subject_type = 'import_plan'
                     AND r.subject_id = i.id::text
                     AND r.context ->> 'planRevision' = i.checking_revision::text
                     AND (r.status IN ('pending', 'processing', 'failed')
                          OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL))) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging'
                AND i.status IN ('waiting_to_start', 'importing', 'stopping') THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status IN ('done', 'needs_attention', 'stopped', 'failed')
                AND tenant_guard.import_still_files_duplicates(i.tenant_id, i.id) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status NOT IN ('stopped', 'failed') AND EXISTS (
             SELECT FROM public.imports_migration_held_rows AS h
              WHERE h.tenant_id = i.tenant_id
                AND h.environment = i.environment
                AND h.import_id = i.id
                AND h.plan_revision = i.plan_revision
                AND h.state = 'held') THEN 'waiting_for_review'
         END
    FROM public.imports_migration_imports AS i
   CROSS JOIN LATERAL (
     SELECT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = i.tenant_id
          AND m.environment = i.environment
          AND m.import_id = i.id) AS staged) AS s
   CROSS JOIN LATERAL (
     SELECT (CASE WHEN i.confirmed_at IS NULL THEN 'import_draft'
                  WHEN s.staged THEN 'run_staging'
             END)::public.imports_migration_retention_class AS artifact_class) AS k
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND (p_only IS NULL OR i.id = p_only)
     AND (p_after IS NULL OR i.id > p_after)
   ORDER BY i.id
   LIMIT p_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 10;
$function$;

COMMIT;
