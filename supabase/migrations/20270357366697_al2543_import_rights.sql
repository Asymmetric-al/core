-- AL-2543. Data Tools checks the selected assignment at entry and under the
-- existing locks. The first importer keeps imports.commit. The Legal hold
-- list stays closed until restricted reads can be recorded.
-- Lock order is unchanged: dispatch request, lease, organization, assignment,
-- import, then its dependent records. No user data is rewritten.
--
-- Recovery. A second run fails at CREATE FUNCTION require_import_reader.
-- Check the grant and helper together:
-- Check begins
-- SELECT pg_catalog.has_function_privilege('authenticated', 'public.start_data_import(uuid,uuid,text)', 'EXECUTE')
--    AND pg_catalog.to_regprocedure('tenant_guard.require_import_reader(tenant_guard.command_context)') IS NOT NULL AS committed;
-- Check ends
-- Follow docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Down: rollback_20270357366697_al2543_import_rights.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Keep the first statement of each reader the standard human-command opening.
CREATE FUNCTION tenant_guard.require_import_reader(p_ctx tenant_guard.command_context)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
BEGIN
  IF (authz.assignment_capabilities(p_ctx.assignment_id) && ARRAY['imports.prepare', 'imports.view']) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.require_import_reader(tenant_guard.command_context) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_guard.require_import_reader(tenant_guard.command_context) TO tenant_guard;

-- The append-only facts already record actor and time. Earlier facts and
-- actions of the separate Asym legal role have no ministry assignment.
ALTER TABLE public.imports_migration_legal_holds ADD COLUMN placed_assignment_id uuid;
ALTER TABLE public.imports_migration_legal_hold_releases ADD COLUMN released_assignment_id uuid;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, field.field_key, s.surface, false, false, false, 'internal'
  FROM (VALUES ('imports_migration_legal_holds', 'placed_assignment_id'),
               ('imports_migration_legal_hold_releases', 'released_assignment_id')) AS field(record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s(surface);

-- Match the whole opening, including the second check under lock where present.
-- A change in either check must stop the transaction before any wrapper opens.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_open CONSTANT text := $sql$v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');$sql$;
  v_lock CONSTANT text := $sql$PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');$sql$;
  v_download CONSTANT text := $sql$WHEN 'import_rows_downloaded' THEN 'imports.commit'$sql$;
  v_write CONSTANT text := v_open || E'\n  ' || v_lock;
  v_reader CONSTANT text := $sql$v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);$sql$;
  -- The same rule for a read the server asks for: checked again under the lock.
  v_reader_lock CONSTANT text := $sql$PERFORM tenant_guard.lock_live_assignment(v_ctx,
    CASE WHEN 'imports.prepare' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
         THEN 'imports.prepare' ELSE 'imports.view' END);$sql$;
  v_switches CONSTANT text := $sql$v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  IF (authz.assignment_capabilities(v_ctx.assignment_id) && ARRAY[
    'imports.view', 'imports.prepare', 'imports.run', 'imports.replace_values',
    'imports.clear_values', 'imports.reverse', 'imports.switch'
  ]) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;$sql$;
  v_target regprocedure;
  v_old text;
  v_new text;
  v_body text;
BEGIN
  FOR v_target, v_old, v_new IN
    SELECT signature::regprocedure, old_text, new_text FROM (VALUES
      ('tenant_guard.start_data_import(uuid,uuid,text)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.start_data_import_upload(uuid,uuid,uuid,integer,text,text,bigint,text,text)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.record_data_import_upload_part(uuid,uuid,uuid,bigint,bigint)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.finish_data_import_upload(uuid,uuid,uuid,text,text)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.cancel_data_import_upload(uuid,uuid,uuid)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.record_data_import_file(uuid,uuid,uuid,integer,uuid,text,text,bigint)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.request_data_import_file_read(uuid,uuid,uuid,integer,uuid,integer,text,integer)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.confirm_data_import_file_encoding(uuid,uuid,uuid)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.read_data_import_header(uuid,uuid,uuid,integer,integer)', v_open, replace(v_open, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.read_data_import_first_rows(uuid,uuid,uuid,integer)', v_open, replace(v_open, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.record_data_import_columns(uuid,uuid,uuid,integer,integer,text,text,jsonb,boolean,uuid)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.request_data_import_plan(uuid,uuid,uuid,integer)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.open_data_import_plan(uuid,uuid,uuid,integer,text)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.stage_data_import_rows(uuid,uuid,integer,integer,jsonb)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.finish_data_import_plan(uuid,uuid,uuid,integer)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.register_imports_source_namespace(uuid,text,text,text)', v_write, replace(v_write, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.decide_import_review_rows(uuid,uuid,uuid,uuid,uuid,integer,text,text,jsonb,integer,boolean)', v_lock, replace(v_lock, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.read_import_review_rows(uuid,uuid,uuid,uuid,integer,text,text,text,text,text,integer,integer)', v_lock, v_reader_lock),
      ('tenant_guard.read_import_review_records(uuid,uuid,uuid,uuid,integer,text,text)', v_lock, v_reader_lock),
      ('tenant_guard.read_import_duplicates(uuid,uuid,uuid,uuid,jsonb)', v_lock, v_reader_lock),
      ('tenant_guard.edit_import_problem_rows(uuid,uuid,uuid,uuid,uuid,integer,integer,text,jsonb)', v_lock, replace(v_lock, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.record_export_audit(uuid,uuid,uuid,text,text,text,jsonb,text,text)', v_download, replace(v_download, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.confirm_data_import(uuid,uuid,uuid,integer,integer,boolean,jsonb,jsonb)', v_write, replace(v_write, 'imports.commit', 'imports.run')),
      ('tenant_guard.end_data_import(uuid,uuid,uuid,text)', v_write, replace(v_write, 'imports.commit', 'imports.run')),
      ('tenant_guard.read_data_import(uuid,uuid)', v_open, v_reader),
      ('tenant_guard.read_data_import_file(uuid,uuid)', v_open, v_reader),
      ('tenant_guard.read_data_import_plan(uuid,uuid,integer)', v_open, v_reader),
      ('tenant_guard.read_data_import_outcomes(uuid,uuid,text,integer,integer)', v_open, v_reader),
      ('tenant_guard.read_data_import_problems(uuid,uuid,integer,integer)', v_open, v_reader),
      ('tenant_guard.count_data_import_people(uuid,uuid,jsonb)', v_open, v_reader),
      ('tenant_guard.read_imports_source_namespace(uuid,uuid)', v_open, v_reader),
      ('tenant_guard.list_imports_source_namespaces(uuid)', v_open, v_reader),
      ('tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)', v_open, replace(v_open, 'imports.commit', 'imports.view')),
      ('tenant_guard.read_imports_switches(uuid)', v_open, v_switches),
      ('tenant_guard.place_import_legal_hold(uuid,uuid,text,uuid,text,date)', v_write, replace(v_write, 'imports.commit', 'imports.switch')),
      ('tenant_guard.release_import_legal_hold(uuid,uuid,uuid,text)', v_write, replace(v_write, 'imports.commit', 'imports.switch')),
      ('tenant_guard.list_import_legal_holds(uuid)', v_open, replace(v_open, 'imports.commit', 'imports.switch'))
    ) AS edits(signature, old_text, new_text)
  LOOP
    v_body := pg_catalog.pg_get_functiondef(v_target);
    IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_target;
    END IF;
    EXECUTE replace(v_body, v_old, v_new);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- The worker checks and Legal hold writers are postgres-owned invokers.
DO $patch$
DECLARE
  v_prove CONSTANT text := $sql$v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.commit');$sql$;
  v_target regprocedure;
  v_old text;
  v_new text;
  v_body text;
BEGIN
  FOR v_target, v_old, v_new IN
    SELECT signature::regprocedure, old_text, new_text FROM (VALUES
      ('tenant_guard.hold_import(uuid,uuid,bigint,boolean)', v_prove, replace(v_prove, 'imports.commit', 'imports.run')),
      ('tenant_guard.hold_import_file(uuid,uuid,bigint,boolean)', v_prove, replace(v_prove, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.hold_import_plan(uuid,uuid,bigint,boolean)', v_prove, replace(v_prove, 'imports.commit', 'imports.prepare')),
      ('tenant_guard.place_legal_hold_as(uuid,uuid,text,uuid,text,date,text,uuid)',
       'placed_by, retention_class', 'placed_by, placed_assignment_id, retention_class'),
      ('tenant_guard.place_legal_hold_as(uuid,uuid,text,uuid,text,date,text,uuid)',
       $was$p_placed_by, 'run_evidence'$was$,
       $now$p_placed_by,
    CASE WHEN p_placed_as = 'member' THEN
      (tenant_guard.begin_human_command(p_tenant_id, 'imports.switch')).assignment_id END, 'run_evidence'$now$),
      ('tenant_guard.release_legal_hold_as(uuid,uuid,uuid,text,text,uuid)',
       'released_by, retention_class', 'released_by, released_assignment_id, retention_class'),
      ('tenant_guard.release_legal_hold_as(uuid,uuid,uuid,text,text,uuid)',
       $was$p_released_by, 'run_evidence'$was$,
       $now$p_released_by,
    CASE WHEN p_released_as = 'member' THEN
      (tenant_guard.begin_human_command(p_tenant_id, 'imports.switch')).assignment_id END, 'run_evidence'$now$)
    ) AS edits(signature, old_text, new_text)
  LOOP
    v_body := pg_catalog.pg_get_functiondef(v_target);
    IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_target;
    END IF;
    EXECUTE replace(v_body, v_old, v_new);
  END LOOP;
END $patch$;

-- Four commands stay closed: record_data_import_file, open_data_import_plan,
-- stage_data_import_rows and finish_data_import_plan. The workers replaced
-- them, no page asks for them, and with them a person could write a plan that
-- no file and no check stands behind.
GRANT EXECUTE ON FUNCTION
  public.cancel_data_import_upload(uuid, uuid, uuid),
  public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb),
  public.confirm_data_import_file_encoding(uuid, uuid, uuid),
  public.count_data_import_people(uuid, uuid, jsonb),
  public.end_data_import(uuid, uuid, uuid, text),
  public.finish_data_import_upload(uuid, uuid, uuid, text, text),
  public.list_imports_source_namespaces(uuid),
  public.place_import_legal_hold(uuid, uuid, text, uuid, text, date),
  public.read_data_import(uuid, uuid),
  public.read_data_import_file(uuid, uuid),
  public.read_data_import_first_rows(uuid, uuid, uuid, integer),
  public.read_data_import_header(uuid, uuid, uuid, integer, integer),
  public.read_data_import_outcomes(uuid, uuid, text, integer, integer),
  public.read_data_import_plan(uuid, uuid, integer),
  public.read_data_import_problems(uuid, uuid, integer, integer),
  public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer),
  public.read_imports_source_namespace(uuid, uuid),
  public.read_imports_switches(uuid),
  public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid),
  public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint),
  public.register_imports_source_namespace(uuid, text, text, text),
  public.release_import_legal_hold(uuid, uuid, uuid, text),
  public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer),
  public.request_data_import_plan(uuid, uuid, uuid, integer),
  public.start_data_import(uuid, uuid, text),
  public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)
TO authenticated;

-- The server asks for a correction after its own checks. The worker reads the
-- cells under its lease, where hold_import_plan rechecks Prepare.
GRANT EXECUTE ON FUNCTION
  public.edit_import_problem_rows(uuid, uuid, uuid, uuid, integer, integer, text, jsonb),
  public.read_import_cell_edits(uuid, bigint, integer, integer)
TO service_role;

COMMIT;
