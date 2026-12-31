-- AL-2565. Roll back only before the first recorded value choice.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_import_steps WHERE step = 'value_saved') THEN
    RAISE EXCEPTION 'imports: a choice was recorded' USING ERRCODE = '55000';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.stage_import_plan_rows(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_first_position integer, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF v_lease.chunk_key <> 1 THEN
    RAISE EXCEPTION 'imports: only the first chunk stores the rows of a plan' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_staged_rows (
    tenant_id, environment, import_id, plan_revision, row_number, position, planned, content,
    file_source_id, content_key, household_key, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
         (r.item #>> '{content,ordinal}')::integer, p_first_position + r.place::integer - 1,
         CASE WHEN last.edit_kind = 'exclude' OR r.item #>> '{content,correction,excluded}' = 'true' THEN 'left_out'
              WHEN r.item #>> '{content,disposition}' = 'proposed' THEN 'checking' ELSE 'needs_fixing' END,
         CASE WHEN last.edit_kind = 'exclude' OR r.item #>> '{content,correction,excluded}' = 'true' THEN
                (r.item -> 'content') || '{"disposition":"proposed","excluded":true}'::jsonb
              ELSE r.item -> 'content' END, r.item ->> 'source_id', r.item ->> 'content_key',
         r.item ->> 'household_key', 'run_staging'
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r (item, place)
    LEFT JOIN LATERAL (
      SELECT e.edit_kind FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id AND e.column_number = 0
         AND e.mapping_version = v_import.mapping_version
         AND e.row_number = (r.item #>> '{content,ordinal}')::integer
       ORDER BY e.revision DESC LIMIT 1
    ) AS last ON true
  ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'staged', 'tenant_id', v_import.tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_plan_chunk(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF v_lease.chunk_key = 1 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_import.tenant_id,
      'file_id', v_import.file_id,
      'file_type', v_import.file_type,
      'edit_source', (
        SELECT p.content FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision
           AND p.revision IS DISTINCT FROM v_import.edits_set_aside_revision
           AND (p.mapping_version = v_import.mapping_version OR p.content::jsonb ->> 'sourceRef' <> v_import.file_id::text)
           AND (EXISTS (
             SELECT FROM public.imports_migration_plan_edits AS e
              WHERE e.tenant_id = p.tenant_id AND e.environment = p.environment
                AND e.import_id = p.import_id AND e.plan_revision = p.revision)
             OR p.content::jsonb ->> 'hasEdits' = 'true')),
      'decisions_from', v_import.reviewed_plan_revision,
      'mapping', (
        SELECT pg_catalog.jsonb_build_object(
                 'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
                 'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
                 'sheet', m.sheet, 'sheet_name', m.sheet_name)
          FROM public.imports_migration_mapping_versions AS m
         WHERE m.tenant_id = v_import.tenant_id
           AND m.environment = v_import.environment
           AND m.import_id = v_import.id
           AND m.version = v_import.mapping_version));
  END IF;

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', (
      SELECT p.row_count
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'source', (
      SELECT pg_catalog.jsonb_build_object(
               'file_id', p.content::json ->> 'sourceRef',
               'mapping_version', p.mapping_version,
               'catalog_revision', p.content::json #>> '{revisions,catalog}',
               'policy_revision', p.content::json #>> '{revisions,policy}',
               'use', p.content::json -> 'use')
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number, 'source_id', s.file_source_id, 'effects', s.content -> 'effects',
                 'household_rows', CASE WHEN s.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(*)
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = s.tenant_id
                                        AND h.environment = s.environment
                                        AND h.import_id = s.import_id
                                        AND h.plan_revision = s.plan_revision
                                        AND h.household_key = s.household_key
                                        AND h.planned NOT IN ('needs_fixing', 'held', 'left_out')) END)
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.checking_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND s.planned = 'checking'));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.read_import_option_values(uuid, uuid, uuid, integer, integer, integer, text, integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_import_option_values(uuid, uuid, uuid, uuid, integer, integer, integer, text, integer);
RESET ROLE;

DROP FUNCTION public.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text);
RESET ROLE;

DROP FUNCTION tenant_guard.import_option_cells(public.imports_migration_imports, integer, integer);

DROP FUNCTION tenant_guard.import_option_choices(public.imports_migration_imports);
DROP FUNCTION tenant_guard.import_mapping_base(public.imports_migration_imports);

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 11;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.draft_discard_due(i public.imports_migration_imports)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN i.confirmed_at IS NOT NULL OR i.kind NOT IN ('people_import', 'gift_file') THEN NULL
    WHEN i.status = 'discarded' THEN i.discarded_at
    ELSE private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object(
      'changed_at', GREATEST(i.created_at, i.checking_started_at, i.plan_started_at, (
        SELECT pg_catalog.max(s.recorded_at)
          FROM public.imports_migration_import_steps AS s
         WHERE s.tenant_id = i.tenant_id AND s.environment = i.environment AND s.import_id = i.id
           AND s.step IN ('draft_started','file_recorded','file_choice_saved','letters_confirmed',
                          'header_confirmed','columns_saved','columns_confirmed','rows_decided')), (
        SELECT pg_catalog.max(a.recorded_at)
          FROM public.imports_migration_import_activity AS a
         WHERE a.tenant_id = i.tenant_id AND a.environment = i.environment AND a.import_id = i.id
           AND a.activity = 'renamed'))))
  END;
$function$;

ALTER TABLE public.imports_migration_import_steps
  DROP CONSTRAINT imports_migration_import_steps_step_check,
  ADD CONSTRAINT imports_migration_import_steps_step_check
    CHECK (step IN ('draft_started', 'file_recorded', 'file_choice_saved', 'letters_confirmed', 'header_confirmed',
                    'columns_saved', 'columns_confirmed', 'plan_built',
                    'rows_decided', 'import_confirmed', 'import_cancelled', 'import_stop_asked', 'import_resumed',
                    'draft_discarded', 'draft_expired'));

DELETE FROM public.field_policies
 WHERE record_type = 'imports_migration_mapping_versions' AND field_key = 'value_choice';

ALTER TABLE public.imports_migration_mapping_versions DROP COLUMN value_choice;

COMMIT;
