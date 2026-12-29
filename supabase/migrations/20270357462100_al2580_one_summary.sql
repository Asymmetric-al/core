-- EXPAND-EXCEPTION: settle_import_stop is dropped and made again in both schemas with the rows it counted in place of one flag, so that no way stays open that ends an import without them. The running release can't reach the old one: no kind of import is switched on for any organization and People import has no live owner (LIVE_IMPORT_OWNERS), so no import can be stopping. The REVOKEs clear default grants of the functions this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2580
-- AL-2580. The page and the list read one summary of the results: the same counters, the
-- same finish time and the same reversal deadline, also after the staged rows are gone.
--
-- 1. no_result_count: rows of the last batch for which nobody can say whether they were written.
--    partly_saved_count: rows without an outcome of which a part was saved.
--    Every other row that was to be written and has no outcome was not reached.
-- 2. settle_import_stop takes both numbers from the look-up, which knows them for each row.
--    give_up_running_import counts the whole open batch, because its look-up failed.
--    Both hand them to end_import in the import's row, and end_import to the trigger
--    imports_migration_imports_retain_open_rows. It runs after imports_migration_imports_guard,
--    which refuses every direct change of the two columns after Confirm.
-- 3. read_data_imports works the results out for the rows of the page it shows. No filter
--    and no order needs them.
--
-- Lock order is unchanged: request, lease, organization, assignment, own import, advisory lock.
-- ADD COLUMN and ADD CONSTRAINT take ACCESS EXCLUSIVE on the imports until COMMIT. Both columns
-- start at 0, so every stored row meets the constraint. Field policies take ROW EXCLUSIVE.
--
-- Recovery. A second run stops at ADD COLUMN no_result_count (42701) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('tenant_guard.import_results(public.imports_migration_imports)') IS NOT NULL;
-- Down: rollback_20270357462100_al2580_one_summary.sql, only while neither number is kept.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN no_result_count integer NOT NULL DEFAULT 0,
  ADD COLUMN partly_saved_count integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT imports_migration_imports_open_rows_check CHECK (
    no_result_count >= 0 AND partly_saved_count >= 0
    AND (no_result_count + partly_saved_count = 0 OR (
      finished_at IS NOT NULL
      AND no_result_count + partly_saved_count <= coalesce(new_count, 0) + coalesce(update_count, 0)
        - written_count - not_written_count - filled_in_count - not_filled_in_count - kept_outcome_count))
  );

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_imports', f.field_key, s.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['no_result_count', 'partly_saved_count']) AS f (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.import_unknown_count(p_import public.imports_migration_imports)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.count(*)::integer
      FROM public.imports_migration_staged_rows AS s
     WHERE p_import.handed_out_to > 0
       AND s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.plan_revision = p_import.plan_revision
       AND NOT s.omitted_at_confirmation
       AND s.position <= p_import.handed_out_to
       AND s.position > p_import.handed_out_to - tenant_guard.import_chunk_size(p_import)
       AND (s.planned IN ('new', 'fill_in')
            OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_row_outcomes AS o
          WHERE o.tenant_id = s.tenant_id
            AND o.environment = s.environment
            AND o.import_id = s.import_id
            AND o.row_number = s.row_number);
$function$;

ALTER FUNCTION tenant_guard.import_unknown_count(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_unknown_count(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_unknown_count(public.imports_migration_imports) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.import_has_unknown_rows(p_import public.imports_migration_imports)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.import_unknown_count(p_import) > 0;
$function$;

-- end_import names the import and its two numbers for its own update only.
CREATE FUNCTION private.retain_import_open_rows()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_open jsonb := NULLIF(pg_catalog.current_setting('app.import_open_rows', true), '')::jsonb;
BEGIN
  IF v_open ->> 'import_id' = NEW.id::text THEN
    NEW.no_result_count := (v_open ->> 'no_result')::integer;
    NEW.partly_saved_count := (v_open ->> 'partly_saved')::integer;
  END IF;

  RETURN NEW;
END;
$$;
ALTER FUNCTION private.retain_import_open_rows() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retain_import_open_rows() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER imports_migration_imports_retain_open_rows
  BEFORE UPDATE ON public.imports_migration_imports
  FOR EACH ROW WHEN (OLD.finished_at IS NULL AND NEW.finished_at IS NOT NULL)
  EXECUTE FUNCTION private.retain_import_open_rows();
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_retain_open_rows;

CREATE FUNCTION tenant_guard.import_saved_part(p_import public.imports_migration_imports)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (p_import.not_filled_in_count > 0 AND EXISTS (
      SELECT FROM public.imports_migration_row_outcomes AS o
       WHERE o.tenant_id = p_import.tenant_id
         AND o.environment = p_import.environment
         AND o.import_id = p_import.id
         AND o.outcome = 'not_filled_in'
         AND o.reason_code IN ('restriction_partly_saved', 'row_unfinished')));
$$;
ALTER FUNCTION tenant_guard.import_saved_part(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_saved_part(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_saved_part(public.imports_migration_imports) TO tenant_guard;

-- The caller gives no_result_count and partly_saved_count in p_import. A row read from an
-- import that isn't finished has 0 in both.
CREATE OR REPLACE FUNCTION tenant_guard.end_import(p_import public.imports_migration_imports, p_code text, p_handed_out_to integer, p_wrote_part boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_code text := coalesce(p_code, p_import.importing_stopped);
  v_part boolean;
  v_written boolean;
  v_ended boolean;
  v_chunk integer;
  v_request uuid;
  v_next uuid;
BEGIN
  v_part := p_wrote_part IS NOT FALSE
    OR tenant_guard.import_saved_part(p_import);
  v_written := v_part
    OR p_import.written_count + p_import.filled_in_count + p_import.kept_saved_count > 0;

  PERFORM pg_catalog.set_config('app.import_open_rows', pg_catalog.jsonb_build_object(
    'import_id', p_import.id, 'no_result', p_import.no_result_count,
    'partly_saved', p_import.partly_saved_count)::text, true);

  UPDATE public.imports_migration_imports AS i
     SET status = CASE
           WHEN i.status = 'waiting_to_start' AND v_code = 'repeated_failure' THEN 'failed'
           WHEN i.status = 'waiting_to_start' THEN 'stopped'
           WHEN v_written OR v_code = 'write_not_confirmed' THEN 'needs_attention'
           WHEN v_code IN ('cancelled_by_person', 'stopped_by_person') THEN 'stopped'
           WHEN v_code = 'repeated_failure' THEN 'failed'
           ELSE 'needs_attention' END,
         importing_stopped = v_code,
         handed_out_to = p_handed_out_to,
         writing_token = NULL,
         part_saved = v_part,
         finished_at = pg_catalog.clock_timestamp(),
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id
     AND i.status IN ('waiting_to_start', 'importing', 'stopping');
  v_ended := FOUND;
  PERFORM pg_catalog.set_config('app.import_open_rows', '', true);

  IF NOT v_ended THEN
    RETURN NULL;
  END IF;

  -- A delivery that was given up cannot carry the filing. Give it a fresh chunk after
  -- all prior deliveries, so a completed lease never replays the last write as a filing.
  IF p_import.written_count > 0 AND v_code <> 'authority_lost'
     AND NOT tenant_guard.import_still_files_duplicates(p_import.tenant_id, p_import.id)
     AND EXISTS (SELECT FROM tenant_guard.unfiled_import_rows(p_import)) THEN
    SELECT coalesce(pg_catalog.max((r.context ->> 'chunk')::integer), 0) + 1
      INTO v_chunk
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_import.tenant_id AND r.subject_type = 'import'
       AND r.subject_id = p_import.id::text
       AND r.context ->> 'planRevision' = p_import.plan_revision::text;

    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    ) VALUES (
      p_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', p_import.id::text,
      'workflow-chunk/import/' || p_import.id::text || '/' || p_import.plan_revision::text || '/' || v_chunk::text,
      pg_catalog.jsonb_build_object(
        'planRevision', p_import.plan_revision, 'chunk', v_chunk, 'actorId', p_import.acting_profile_id)
    ) RETURNING id INTO v_request;
  END IF;

  v_next := tenant_guard.request_next_import(p_import.tenant_id);
  RETURN coalesce(v_request, v_next);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.give_up_running_import(p_import public.imports_migration_imports, OUT request_id uuid, OUT failure jsonb)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_unknown boolean;
  v_code text;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  IF (p_import.status IN ('waiting_to_start', 'importing', 'stopping')) IS NOT TRUE
     OR tenant_guard.import_has_open_request(p_import)
     OR tenant_guard.import_is_being_written(p_import) THEN
    RETURN;
  END IF;

  v_unknown := tenant_guard.import_has_unknown_rows(p_import);

  IF p_import.look_up_requested OR NOT v_unknown THEN
    v_code := CASE WHEN v_unknown THEN 'write_not_confirmed'
                   WHEN p_import.status IN ('waiting_to_start', 'importing') THEN 'repeated_failure'
                   ELSE p_import.importing_stopped END;
    IF v_unknown THEN
      p_import.no_result_count := tenant_guard.import_unknown_count(p_import);
    END IF;
    request_id := tenant_guard.end_import(p_import, v_code, p_import.handed_out_to, false);
    IF v_code IN ('repeated_failure', 'write_not_confirmed') THEN
      failure := pg_catalog.jsonb_build_object('import_id', p_import.id, 'code', v_code);
    END IF;
    RETURN;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = 'stopping',
         importing_stopped = coalesce(i.importing_stopped, 'repeated_failure'),
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id
  RETURNING i.* INTO v_import;

  request_id := tenant_guard.request_import_look_up(v_import);
END;
$function$;

DROP FUNCTION public.settle_import_stop(uuid, uuid, bigint, boolean, boolean);

-- p_is_sure says that the look-up knows of every row whether it was written whole or not at all,
-- or that a part of it was. p_unsure_rows are the rows nobody can say anything about.
-- p_part_rows are the rows of which it saw a saved part, also when it can't say the rest.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, boolean);
CREATE FUNCTION tenant_guard.settle_import_stop(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_is_sure boolean, p_unsure_rows integer, p_part_rows integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_open integer;
  v_unknown boolean;
  v_reason text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  v_import := v_held.import;

  IF v_held.outcome NOT IN ('held', 'authority_lost') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  IF v_import.status = 'stopping' THEN
    v_from := ((v_held.lease).chunk_key::bigint - 1) * (v_held.lease).chunk_size;
    v_open := tenant_guard.import_unknown_count(v_import);
    v_unknown := v_open > 0;

    IF v_import.writing_token IS NOT NULL THEN
      RAISE EXCEPTION 'imports: close the batch before looking up writes' USING ERRCODE = '22023';
    END IF;

    IF p_is_sure IS TRUE AND v_unknown AND v_import.handed_out_to <> v_from + (v_held.lease).chunk_size THEN
      RAISE EXCEPTION 'imports: the rows to look up are in another chunk' USING ERRCODE = '22023';
    END IF;

    IF (p_unsure_rows >= 0 AND p_part_rows >= 0
        AND p_unsure_rows::bigint + p_part_rows <= v_open
        AND CASE WHEN p_is_sure THEN p_unsure_rows = 0
                 ELSE p_unsure_rows::bigint + p_part_rows > 0 END) IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: the counted rows do not fit the open batch' USING ERRCODE = '22023';
    END IF;

    v_import.no_result_count := p_unsure_rows;
    v_import.partly_saved_count := p_part_rows;

    PERFORM tenant_guard.end_import(
      v_import,
      CASE WHEN v_unknown AND p_is_sure IS NOT TRUE THEN 'write_not_confirmed' END,
      CASE WHEN v_unknown AND p_is_sure IS TRUE THEN v_from::integer ELSE v_import.handed_out_to END,
      p_part_rows > 0);
  END IF;

  SELECT i.importing_stopped
    INTO v_reason
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'settled', 'tenant_id', p_tenant_id, 'reason', v_reason,
    'is_filing', tenant_guard.import_still_files_duplicates(p_tenant_id, v_import.id));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, integer, integer) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.settle_import_stop(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_is_sure boolean, p_unsure_rows integer, p_part_rows integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.settle_import_stop(v_tenant, p_dispatch_request_id, p_fencing_token, p_is_sure, p_unsure_rows, p_part_rows);
END;
$function$;
ALTER FUNCTION public.settle_import_stop(uuid, uuid, bigint, boolean, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_import_stop(uuid, uuid, bigint, boolean, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.settle_import_stop(uuid, uuid, bigint, boolean, integer, integer) TO service_role;

CREATE FUNCTION tenant_guard.import_results(i public.imports_migration_imports)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'finished_at', i.finished_at,
    'reversal_deadline', CASE WHEN i.kind IN ('people_import', 'gift_file')
      AND i.finished_at IS NOT NULL
      AND (i.part_saved OR i.written_count + i.filled_in_count + i.kept_saved_count > 0
           OR tenant_guard.import_saved_part(i))
      THEN i.finished_at + interval '720 hours' END,
    'outcomes', CASE WHEN i.confirmed_at IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'added', i.written_count,
      'not_added', i.not_written_count,
      'filled_in', i.filled_in_count,
      'not_filled_in', i.not_filled_in_count,
      'no_change', coalesce(i.no_change_count, 0),
      'kept', coalesce(i.kept_count, 0) - coalesce(i.update_count - i.fill_in_count, 0)
              + i.kept_outcome_count,
      'left_out', coalesce(i.left_out_count, 0),
      'held', coalesce(i.held_count, 0),
      'waiting', CASE WHEN i.finished_at IS NULL THEN remaining ELSE 0 END,
      'partly_saved', i.partly_saved_count,
      'no_result', i.no_result_count,
      'not_reached', CASE WHEN i.finished_at IS NOT NULL THEN remaining - i.partly_saved_count - i.no_result_count ELSE 0 END)
    END)
  FROM (SELECT coalesce(i.new_count, 0) + coalesce(i.update_count, 0)
               - i.written_count - i.not_written_count - i.filled_in_count
               - i.not_filled_in_count - i.kept_outcome_count AS remaining) AS pending;
$$;
ALTER FUNCTION tenant_guard.import_results(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_results(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_results(public.imports_migration_imports) TO tenant_guard;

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
  IF (v_rights @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    v_import.file_name := NULL;
  END IF;

  RETURN tenant_guard.import_results(v_import) || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'started_by_name', tenant_guard.import_person_name(v_import.tenant_id, v_import.created_by),
    'import', CASE WHEN 'imports.prepare' = ANY(v_rights)
      THEN pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up'
      ELSE pg_catalog.jsonb_build_object(
        'tenant_id', v_import.tenant_id,
        'id', v_import.id,
        'kind', v_import.kind,
        'name', v_import.name,
        'status', v_import.status,
        'revision', v_import.revision,
        'updated_at', v_import.updated_at,
        'edited_plan_revision', v_import.edited_plan_revision,
        'plan_revision', v_import.plan_revision,
        'row_count', v_import.row_count,
        'new_count', v_import.new_count,
        'needs_fixing_count', v_import.needs_fixing_count,
        'needs_decision_count', v_import.needs_decision_count,
        'fill_in_count', v_import.fill_in_count,
        'no_change_count', v_import.no_change_count,
        'kept_count', v_import.kept_count,
        'left_out_count', v_import.left_out_count,
        'held_count', v_import.held_count,
        'replaced_counts', v_import.replaced_counts,
        'update_count', v_import.update_count,
        'checking_started_at', v_import.checking_started_at,
        'checking_stopped', v_import.checking_stopped,
        'checking_revision', v_import.checking_revision,
        'written_count', v_import.written_count,
        'not_written_count', v_import.not_written_count,
        'filled_in_count', v_import.filled_in_count,
        'not_filled_in_count', v_import.not_filled_in_count,
        'kept_outcome_count', v_import.kept_outcome_count,
        'kept_saved_count', v_import.kept_saved_count,
        'moved_to_kept_count', v_import.moved_to_kept_count,
        'handed_out_to', v_import.handed_out_to,
        'part_saved', v_import.part_saved,
        'finished_at', v_import.finished_at,
        'confirmed_at', v_import.confirmed_at,
        'importing_stopped', v_import.importing_stopped)
        || CASE WHEN 'imports.run' = ANY(v_rights) THEN pg_catalog.jsonb_build_object(
             'file_id', v_import.file_id, 'file_type', v_import.file_type,
             'mapping_version', v_import.mapping_version)
           ELSE '{}'::jsonb END END,
    'time_zone', private.imports_ministry_time_zone(v_import.tenant_id),
    'stopped_for', CASE WHEN v_import.importing_stopped = 'authority_lost'
                        THEN tenant_guard.import_person_name(v_import.tenant_id, v_import.confirmed_by) END,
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
       WHERE v_rights && ARRAY['imports.prepare', 'imports.run']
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
       WHERE 'imports.prepare' = ANY(v_rights)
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
           CASE WHEN i.status = 'ready_to_review' AND i.plan_revision IS NULL THEN 'checking_file'
                ELSE i.status END AS status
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

COMMIT;
