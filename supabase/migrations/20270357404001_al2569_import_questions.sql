-- AL-2569, live half. The three questions that a People import asks the CRM: who is in Asym already,
-- what would a row change, and file these possible duplicates. The rules are in
-- 20270357366527_al2569_live_matching.sql; the entries here add none.
--
-- The entries are for the server only (service_role). Each public wrapper takes the organization from
-- the dispatch request of the check or the import. The entry then reads the import again inside the
-- organization. Filing needs the request of a confirmed import and the profile that acts for it.
-- No page, route or job calls them yet.
--
-- Locks of this file: none on a table. It creates six functions.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regprocedure('public.file_crm_duplicates(uuid,uuid,uuid,jsonb)') IS NOT NULL;
-- Down: rollback_20270357404001_al2569_import_questions.sql, before the rollback of 20270357366527.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.find_crm_people(p_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = p_import_id) THEN
    RAISE EXCEPTION 'crm: the import is not known' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(),
    'people', private.find_crm_people(p_tenant_id, p_rows));
END;
$$;

CREATE FUNCTION tenant_guard.check_crm_people(p_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = p_import_id) THEN
    RAISE EXCEPTION 'crm: the import is not known' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(),
    'people', private.check_crm_people(p_tenant_id, p_rows));
END;
$$;

CREATE FUNCTION tenant_guard.file_crm_duplicates(
  p_tenant_id uuid,
  p_import_id uuid,
  p_acting_profile_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row record;
  v_answers jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_answers := '[]'::jsonb;

  IF NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = p_import_id
       AND i.acting_profile_id = p_acting_profile_id) THEN
    RAISE EXCEPTION 'crm: the import is not known' USING ERRCODE = '42501';
  END IF;

  FOR v_row IN
    SELECT asked.row_number, asked.identity, asked.added_id, asked.matched_id, asked.reason
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, identity text, added_id uuid, matched_id uuid, reason text)
  LOOP
    IF pg_catalog.starts_with(v_row.identity, 'import/' || p_import_id::text || '/') IS NOT TRUE THEN
      RAISE EXCEPTION 'crm: the identity is not one of this import' USING ERRCODE = '22023';
    END IF;

    v_answers := v_answers || (
      pg_catalog.jsonb_build_object('row_number', v_row.row_number)
      || private.file_crm_duplicate(
           p_tenant_id, p_import_id, v_row.identity, v_row.added_id, v_row.matched_id, v_row.reason));
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(), 'people', v_answers);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.find_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.check_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.file_crm_duplicates(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.find_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.check_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.file_crm_duplicates(uuid, uuid, uuid, jsonb) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.find_crm_people(p_expected_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type IN ('import_plan', 'import');

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.find_crm_people(v_tenant, p_import_id, p_rows);
END;
$$;

CREATE FUNCTION public.check_crm_people(p_expected_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type IN ('import_plan', 'import');

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.check_crm_people(v_tenant, p_import_id, p_rows);
END;
$$;

CREATE FUNCTION public.file_crm_duplicates(
  p_expected_tenant_id uuid,
  p_import_id uuid,
  p_acting_profile_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type = 'import';

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.file_crm_duplicates(v_tenant, p_import_id, p_acting_profile_id, p_rows);
END;
$$;

ALTER FUNCTION public.find_crm_people(uuid, uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION public.check_crm_people(uuid, uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION public.file_crm_duplicates(uuid, uuid, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.find_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.check_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.file_crm_duplicates(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.find_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.file_crm_duplicates(uuid, uuid, uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
