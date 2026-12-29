-- EXPAND-EXCEPTION: confirm_data_import is dropped and made again with one more argument, the fields the person who confirms can't edit. The running release can't reach the old one: no kind of import is switched on for any organization and People import has no live owner (LIVE_IMPORT_OWNERS), so its Confirm is refused before the database is asked. The REVOKEs clear default grants of the table and the functions this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2560
-- AL-2560 (P30-E04). Phase 30: the fields an import leaves out because of a right.
--
-- 1. public.imports_migration_left_out_fields: one row for each field of a confirmed import that
--    isn't written because the person who confirmed can't edit it. It is written once and never
--    changed. It holds the key of the field, a reason and, when the right ended while the import
--    ran, the first row it applied to: no value and no person's name.
-- 2. confirm_data_import takes p_left_out_fields. The server asks the owner of edit rights for
--    them. They are stored in the transaction that confirms, and each must be a field of the plan.
--    mapped_fields and the plan stay as they are. It confirms nothing when no row can be written
--    without them. count_data_import_people says how many people can be, for the words of Confirm.
-- 3. read_import_chunk gives the job no value under such a field. For each row it says which of
--    them had a value, and if one of them was a restriction that says yes. It also stops giving
--    the job raw cells, warnings or other staging details. read_import_chunk_sources gives no
--    source ID when the field of the source ID is left out.
-- 4. record_import_lost_fields is a worker entry, anchored on the dispatch request and the live
--    fencing token. It records completed outcomes in the same transaction before it stores
--    a field whose right ended, with the first row of this piece that
--    has a value under it and no outcome yet. A field stays left out for the rest of the import.
-- 5. read_data_import also gives the fields that were left out. For the action only, count
--    New rows by the source IDs that reach the owner, then by the same first name
--    and email comparison the CRM owner uses. A later row with the same pair needs a distinct ID on both rows. When two
--    pairs share an ID and one also has a row without an ID, the job decides which adds
--    succeed in file order. Don't promise a count then. The original content key still
--    proves the whole row for carrying a decision through another check. A retained ID
--    cannot both create and update a person or update two different people. Confirm
--    checks that again under the import lock before recording any omissions or work.
--
-- 6. read_data_import_header returns the last decision per column number and heading since
--    this upload finished. A new choice of header row or separator cannot erase a restriction.
--
-- Lock order: as in AL-2259. The dispatch request, its lease, the organization, the assignment,
-- the import.
--
-- Locks of this file: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and on the
-- imports, which hold no row, until COMMIT. Each lock waits at most five seconds. The field
-- policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_left_out_fields') IS NOT NULL;
-- Down: rollback_20270357366641_al2560_columns_step.sql, only while no field was left out of an
-- import. After the first one, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_left_out_fields (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  field_key text NOT NULL CHECK (pg_catalog.btrim(field_key) <> ''),
  reason_code text NOT NULL CHECK (reason_code IN ('confirmer_cannot_edit', 'right_ended')),
  first_row integer CHECK (first_row > 0),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, field_key),
  CONSTRAINT imports_migration_left_out_fields_import_fkey
    FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CONSTRAINT imports_migration_left_out_fields_reason_check
    CHECK ((first_row IS NOT NULL) = (reason_code = 'right_ended'))
);

COMMENT ON TABLE public.imports_migration_left_out_fields IS
  'The fields a confirmed import leaves out because the person who confirmed it can''t edit them (AL-2560). tenant_guard grants: SELECT, INSERT on public.imports_migration_left_out_fields';
ALTER TABLE public.imports_migration_left_out_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_left_out_fields FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_left_out_fields
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_left_out_fields TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_left_out_fields
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_left_out_fields_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_left_out_fields
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_left_out_fields
  ENABLE ALWAYS TRIGGER imports_migration_left_out_fields_no_mutate;
CREATE TRIGGER imports_migration_left_out_fields_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_left_out_fields
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_left_out_fields
  ENABLE ALWAYS TRIGGER imports_migration_left_out_fields_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_left_out_fields', field.field_key, surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['tenant_id', 'environment', 'import_id', 'field_key', 'reason_code', 'first_row', 'recorded_at', 'retention_class']) AS field (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- What the check of the rows decided about a restriction is stored with the row, so the
-- database never reads a value again. A row without that decision counts as restricted.
CREATE FUNCTION tenant_guard.import_fields_of_kinds(p_content jsonb, p_kinds text[])
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(f.item -> 'key'), '[]'::jsonb)
    FROM pg_catalog.jsonb_array_elements(p_content #> '{use,fields}') AS f (item)
   WHERE f.item ->> 'kind' = ANY (p_kinds);
$$;

CREATE FUNCTION tenant_guard.import_row_restrictions(p_row jsonb, p_restriction_fields jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(
    p_row -> 'restrictions',
    (SELECT pg_catalog.jsonb_agg(e.item -> 'field')
       FROM pg_catalog.jsonb_array_elements(p_row -> 'effects') AS e (item)
      WHERE p_restriction_fields ? (e.item ->> 'field')),
    '[]'::jsonb);
$$;

GRANT EXECUTE ON FUNCTION private.crm_folded_text(text) TO tenant_guard;

CREATE FUNCTION tenant_guard.count_writable_import_people(
  p_import public.imports_migration_imports,
  p_left_out_fields text[]
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH plan AS MATERIALIZED (
    SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) AS emails,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['restriction']) AS restrictions,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_id']) AS households,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_person']) AS seconds,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['source_id']) ?| p_left_out_fields AS lacks_source,
           tenant_guard.import_fields_of_kinds(
             p.content::jsonb, ARRAY['makes_current', 'makes_primary', 'restriction', 'source_id']) AS not_alone,
           p.content::jsonb -> 'requiredFields' AS required
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), every_row AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id,
           CASE WHEN r.planned = 'new' AND plan.emails <> '[]'::jsonb THEN (
             SELECT pg_catalog.jsonb_build_array(m.first_name, m.email)
               FROM (
                 SELECT pg_catalog.min(e.item ->> 'value') FILTER (WHERE e.item ->> 'field' = 'first_name') AS first_name,
                        public.normalize_email(private.normalize_safety_text(
                          (pg_catalog.array_agg(e.item ->> 'value' ORDER BY e.place)
                            FILTER (WHERE plan.emails ? (e.item ->> 'field')))[1])) AS email
                   FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') WITH ORDINALITY AS e (item, place)
                  WHERE NOT (e.item ->> 'field' = ANY (p_left_out_fields))
                 OFFSET 0) AS m
              WHERE m.first_name IS NOT NULL AND m.email IS NOT NULL)
           END AS name_and_email,
           CASE WHEN NOT plan.lacks_source THEN r.file_source_id END AS file_source_id,
           (pg_catalog.cardinality(p_left_out_fields) = 0
            OR NOT EXISTS (
              SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
               WHERE e.item ->> 'field' = ANY (p_left_out_fields))
            OR (NOT coalesce(r.content -> 'restrictions',
                             tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND CASE WHEN r.planned = 'new' THEN
                      NOT EXISTS (
                        SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                         WHERE e.item ->> 'field' = ANY (p_left_out_fields)
                           AND plan.required ? (e.item ->> 'field'))
                      AND (pg_catalog.jsonb_array_length(coalesce(r.content -> 'restrictions',
                             tenant_guard.import_row_restrictions(r.content, plan.restrictions))) > 0
                           OR EXISTS (
                             SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                              WHERE NOT (e.item ->> 'field' = ANY (p_left_out_fields))
                                AND NOT plan.not_alone ? (e.item ->> 'field')
                                AND NOT (family.alone AND plan.households ? (e.item ->> 'field'))))
                    ELSE EXISTS (
                      SELECT FROM pg_catalog.jsonb_array_elements(r.changes) AS c (item)
                       WHERE c.item -> 'kept' = 'false'::jsonb
                         AND NOT (c.item ->> 'field' = ANY (p_left_out_fields))
                         AND NOT (family.alone AND plan.households ? (c.item ->> 'field'))) END)) AS is_writable
      FROM public.imports_migration_staged_rows AS r
     CROSS JOIN plan
     CROSS JOIN LATERAL (
       SELECT r.household_key IS NOT NULL
          AND pg_catalog.cardinality(p_left_out_fields) > 0
          AND NOT EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
             WHERE plan.seconds ? (e.item ->> 'field')
               AND NOT (e.item ->> 'field' = ANY (p_left_out_fields)))
          AND NOT EXISTS (
            SELECT FROM public.imports_migration_staged_rows AS h
             WHERE h.tenant_id = r.tenant_id
               AND h.environment = r.environment
               AND h.import_id = r.import_id
               AND h.plan_revision = r.plan_revision
               AND h.household_key = r.household_key
               AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')
               AND h.row_number <> r.row_number
               AND (h.planned = 'new' OR r.planned = 'new' OR h.record_id IS DISTINCT FROM r.record_id))
     ) AS family (alone)
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
       AND r.plan_revision = p_import.plan_revision
       AND (r.planned IN ('new', 'fill_in')
            OR (r.planned = 'kept' AND r.changes @> '[{"kept": false}]'::jsonb))
  ), planned AS MATERIALIZED (
    SELECT e.* FROM every_row AS e WHERE e.is_writable
  ), additions AS (
    SELECT d.file_source_id, d.person_key,
           pg_catalog.first_value(d.file_source_id) OVER (pairs ORDER BY d.row_number) AS first_source_id,
           pg_catalog.bool_or(d.file_source_id IS NULL) OVER pairs AS has_unbound
      FROM (
        SELECT s.row_number, s.file_source_id,
               coalesce(CASE WHEN s.is_shared THEN (
                          SELECT pg_catalog.jsonb_build_array(n.first_name, s.name_and_email -> 1)
                            FROM (SELECT private.crm_folded_text(s.name_and_email ->> 0) AS first_name OFFSET 0) AS n
                           WHERE n.first_name IS NOT NULL) END,
                        pg_catalog.to_jsonb(s.row_number)) AS person_key
          FROM (
            SELECT p.row_number, p.file_source_id, p.name_and_email,
                   p.name_and_email IS NOT NULL
                     AND pg_catalog.count(*) OVER (PARTITION BY p.name_and_email -> 1) > 1 AS is_shared
              FROM planned AS p
             WHERE p.planned = 'new'
          ) AS s
        OFFSET 0) AS d
    WINDOW pairs AS (PARTITION BY d.person_key)
  )
  SELECT pg_catalog.jsonb_build_object(
    'not_writable', (SELECT pg_catalog.count(*) FROM every_row AS e WHERE NOT e.is_writable))
    || CASE WHEN EXISTS (
         SELECT FROM planned AS d
          WHERE d.file_source_id IS NOT NULL
          GROUP BY d.file_source_id
         HAVING pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
       THEN '{"source_conflict":true,"new":0,"updates":0}'::jsonb
       ELSE pg_catalog.jsonb_build_object(
         'new', (SELECT pg_catalog.count(DISTINCT a.file_source_id) FILTER (WHERE a.first_source_id IS NOT NULL)
                      + pg_catalog.count(DISTINCT a.person_key) FILTER (WHERE a.first_source_id IS NULL)
                   FROM additions AS a),
         'updates', (SELECT pg_catalog.count(DISTINCT d.record_id) FROM planned AS d WHERE d.planned <> 'new'))
         || CASE WHEN EXISTS (
              SELECT FROM additions AS a
               WHERE a.file_source_id IS NOT NULL
               GROUP BY a.file_source_id
              HAVING pg_catalog.bool_or(a.has_unbound) AND pg_catalog.count(DISTINCT a.person_key) > 1)
            THEN '{"uncertain":true}'::jsonb ELSE '{}'::jsonb END
       END;
$$;

COMMENT ON FUNCTION tenant_guard.count_writable_import_people(public.imports_migration_imports, text[]) IS
  'How many people an import can add and update when it leaves these fields out, for the words of Confirm (AL-2560). Two rows for one person are one person. not_writable counts the rows of which nothing is written. For tenant_guard only.';

CREATE OR REPLACE FUNCTION tenant_guard.count_import_people(p_import public.imports_migration_imports)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.count_writable_import_people(p_import, '{}'::text[]) - 'not_writable';
$$;

ALTER FUNCTION tenant_guard.import_fields_of_kinds(jsonb, text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_fields_of_kinds(jsonb, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_fields_of_kinds(jsonb, text[]) TO tenant_guard;
ALTER FUNCTION tenant_guard.import_row_restrictions(jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_row_restrictions(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_row_restrictions(jsonb, jsonb) TO tenant_guard;
ALTER FUNCTION tenant_guard.count_writable_import_people(public.imports_migration_imports, text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.count_writable_import_people(public.imports_migration_imports, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.count_writable_import_people(public.imports_migration_imports, text[]) TO tenant_guard;

DROP FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean);

CREATE FUNCTION tenant_guard.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_expected_revision integer,
  p_may_wait boolean,
  p_left_out_fields jsonb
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
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content jsonb;
  v_person_id uuid;
  v_key text;
  v_request_id uuid;
  v_waits boolean;
  v_left_out text[];
  v_writable jsonb;
  v_now timestamptz;
  v_replay boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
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

  v_key := 'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/1';

  SELECT s.import_id = v_import.id AND s.step = 'import_confirmed'
    INTO v_replay
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND AND NOT v_replay THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_import.confirmed_at IS NOT NULL THEN
    IF v_import.plan_revision IS DISTINCT FROM p_plan_revision
       OR (v_replay IS NOT TRUE AND NOT EXISTS (
         SELECT FROM public.imports_migration_import_steps AS s
          WHERE s.tenant_id = v_ctx.tenant_id
            AND s.environment = v_environment
            AND s.import_id = v_import.id
            AND s.step = 'import_confirmed'
            AND s.revision - 1 = p_expected_revision
            AND CASE WHEN pg_catalog.jsonb_typeof(p_left_out_fields) = 'array' THEN (
              SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(p_left_out_fields)
                 AND coalesce(pg_catalog.bool_and(p_left_out_fields ? f.field_key), true)
                FROM public.imports_migration_left_out_fields AS f
               WHERE f.tenant_id = s.tenant_id
                 AND f.environment = s.environment
                 AND f.import_id = s.import_id
                 AND f.reason_code = 'confirmer_cannot_edit')
              ELSE false END
       )) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_key
       AND r.status = 'pending'
       AND (v_import.status <> 'waiting_to_start' OR NOT EXISTS (
         SELECT FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
          WHERE j.import_id IS NULL));

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));
  v_now := pg_catalog.clock_timestamp();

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

  IF v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_import.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF (v_import.plan_started_at >= v_now - interval '24 hours') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'check_out_of_date');
  END IF;

  IF v_import.needs_fixing_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
  END IF;

  IF v_import.needs_decision_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_decision');
  END IF;

  IF v_import.new_count + coalesce(v_import.update_count, 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_to_add');
  END IF;

  v_waits := EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.environment = v_environment
       AND i.status = 'waiting_to_start')
    OR EXISTS (SELECT FROM tenant_guard.running_heavy_job(v_ctx.tenant_id))
    OR tenant_guard.paused_import_still_writes(v_ctx.tenant_id)
    OR tenant_guard.import_still_files_duplicates(v_ctx.tenant_id);

  IF v_waits AND p_may_wait IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  SELECT p.*
    INTO STRICT v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  v_content := v_plan.content::jsonb;

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the fields to leave out are not a list' USING ERRCODE = '22023';
  END IF;

  v_left_out := ARRAY(SELECT DISTINCT f.field_key
                        FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key));

  IF pg_catalog.cardinality(v_left_out) <> pg_catalog.jsonb_array_length(p_left_out_fields)
     OR (v_left_out <@ ARRAY(
           SELECT c.item ->> 'field'
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}') AS c (item)
            WHERE c.item ->> 'field' IS NOT NULL)) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a field to leave out is not in the plan' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.cardinality(v_left_out) > 0
     OR (v_import.source_namespace_id IS NOT NULL AND v_import.update_count > 0) THEN
    v_writable := tenant_guard.count_writable_import_people(v_import, v_left_out);
    IF v_writable ? 'source_conflict' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
    END IF;
    IF v_writable @> '{"new": 0, "updates": 0}'::jsonb THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_editable');
    END IF;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = CASE WHEN v_waits THEN 'waiting_to_start' ELSE 'importing' END,
         started_at = CASE WHEN v_waits THEN NULL ELSE v_now END,
         confirmed_by = v_ctx.actor_id,
         confirmed_at = v_now,
         acting_profile_id = v_person_id,
         acting_assignment_id = v_ctx.assignment_id,
         acting_needs = '[{"key": "imports.run"}]'::jsonb,
         file_sha256 = v_content ->> 'sourceDigest',
         plan_sha256 = v_plan.content_sha256,
         schema_version = v_plan.schema_version,
         profile_id = v_plan.profile_id,
         profile_version = v_plan.profile_version,
         mapped_fields = (
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object('column', c.item -> 'column', 'field', c.item -> 'field')
                    ORDER BY c.place)
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}')
                    WITH ORDINALITY AS c (item, place)),
         retention_class = 'run_evidence',
         revision = i.revision + 1,
         updated_at = v_now
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'import_confirmed', v_ctx.actor_id, 'run_evidence'
  );

  INSERT INTO public.imports_migration_left_out_fields (
    tenant_id, environment, import_id, field_key, reason_code, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, f.field_key, 'confirmer_cannot_edit', 'run_evidence'
    FROM pg_catalog.unnest(v_left_out) AS f (field_key);

  -- An import that waits gets its request when its turn comes. Nothing may be running
  -- while an older one waits, so this asks for that one again.
  IF v_waits THEN
    v_request_id := tenant_guard.request_next_import(v_import.tenant_id);
    -- Confirm can send only its own request. An older waiter has a different subject.
    -- While the first importer runs, leave the first send to the recovery scan.
    IF v_request_id IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_import.tenant_id AND r.id = v_request_id
         AND r.subject_id = v_import.id::text
         AND NOT EXISTS (
           SELECT FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
            WHERE j.import_id IS NULL)
    ) THEN
      v_request_id := NULL;
    END IF;
  ELSE
    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    )
    VALUES (
      v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text, v_key,
      pg_catalog.jsonb_build_object(
        'planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_person_id)
    )
    RETURNING id INTO v_request_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import_header(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_read_revision integer,
  p_header_row integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT u.*
    INTO v_upload
    FROM public.imports_migration_uploads AS u
    JOIN public.imports_migration_imports AS i
      ON i.tenant_id = u.tenant_id
     AND i.environment = u.environment
     AND i.id = u.import_id
     AND i.file_id = u.id
   WHERE u.tenant_id = v_ctx.tenant_id
     AND u.environment = private.imports_environment()
     AND u.import_id = p_import_id
     AND u.id = p_upload_id
     AND u.read_revision = p_read_revision
     AND u.row_count IS NOT NULL;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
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
           ORDER BY c.item -> 'column', c.item ->> 'header', m.version DESC
        ) AS last_choice),
    'header', (
      SELECT h.answer
        FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) AS h (answer)
       WHERE h.answer ->> 'row' = p_header_row::text
       LIMIT 1));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(
  p_tenant_id uuid,
  p_import_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'import', pg_catalog.to_jsonb(v_import),
    'time_zone', private.imports_ministry_time_zone(v_import.tenant_id),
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
      SELECT pg_catalog.jsonb_build_object(
               'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
        FROM public.imports_migration_mapping_versions AS m
       WHERE m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version),
    'left_out_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'field_key', l.field_key, 'reason_code', l.reason_code, 'first_row', l.first_row)
               ORDER BY l.recorded_at, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id));
END;
$$;

CREATE FUNCTION tenant_guard.count_data_import_people(
  p_tenant_id uuid,
  p_import_id uuid,
  p_left_out_fields jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the fields to leave out are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'people', tenant_guard.count_writable_import_people(v_import, ARRAY(
      SELECT f.field_key FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key))));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.count_data_import_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.count_data_import_people(uuid, uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_content jsonb;
  v_left_out text[];
  v_restrictions jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  SELECT p.content::jsonb
    INTO STRICT v_content
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  v_left_out := ARRAY(
    SELECT l.field_key
      FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
     ORDER BY l.recorded_at, l.field_key);

  v_restrictions := tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'plan_revision', v_import.plan_revision,
    'confirmed_on', (v_import.confirmed_at AT TIME ZONE 'UTC')::date,
    'use', v_content -> 'use',
    'left_out_fields', pg_catalog.to_jsonb(v_left_out),
    'lost_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(l.field_key ORDER BY l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'),
    'required_fields', v_content -> 'requiredFields',
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', s.row_number,
                 'planned', s.planned,
                 'effects', (
                   SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                            'field', e.item -> 'field', 'value', e.item -> 'value',
                            'date', e.item -> 'date', 'country', e.item -> 'country')) ORDER BY e.place), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') WITH ORDINALITY AS e (item, place)
                    WHERE NOT (e.item ->> 'field' = ANY (v_left_out))),
                 'withheld', (
                   SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT e.item ->> 'field'), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
                    WHERE e.item ->> 'field' = ANY (v_left_out)),
                 'withheld_restrictions', (
                   SELECT coalesce(pg_catalog.jsonb_agg(w.field_key), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements_text(
                            tenant_guard.import_row_restrictions(s.content, v_restrictions)) AS w (field_key)
                    WHERE w.field_key = ANY (v_left_out)),
                 'household_rows', CASE WHEN s.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(DISTINCT coalesce(
                                              CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = s.tenant_id
                                        AND h.environment = s.environment
                                        AND h.import_id = s.import_id
                                        AND h.plan_revision = s.plan_revision
                                        AND h.household_key = s.household_key
                                        AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')) END)
               || CASE WHEN s.planned = 'new' THEN '{}'::jsonb
                       ELSE pg_catalog.jsonb_build_object(
                              'record_id', s.record_id,
                              'record_revision', s.record_revision,
                              'fitted_record_ids', s.fitted_record_ids,
                              'changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                                         'field', c.item -> 'field', 'kept', c.item -> 'kept',
                                         'result', c.item -> 'result')) ORDER BY c.place), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) WITH ORDINALITY AS c (item, place)
                                 WHERE NOT (c.item ->> 'field' = ANY (v_left_out))),
                              'withheld_changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) AS c (item)
                                 WHERE c.item -> 'kept' = 'false'::jsonb
                                   AND c.item ->> 'field' = ANY (v_left_out))) END
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND (s.planned IN ('new', 'fill_in')
              OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk_sources(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_kind text;
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_source_left_out boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.subject_type
    INTO v_kind
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id;

  IF v_kind = 'import_plan' THEN
    v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  ELSE
    v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  END IF;

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  v_source_left_out := EXISTS (
    SELECT
      FROM public.imports_migration_left_out_fields AS l
      JOIN public.imports_migration_plan_revisions AS p
        ON p.tenant_id = l.tenant_id
       AND p.environment = l.environment
       AND p.import_id = l.import_id
       AND p.revision = v_import.plan_revision
     CROSS JOIN pg_catalog.jsonb_array_elements(p.content::jsonb #> '{use,fields}') AS f (item)
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
       AND f.item ->> 'key' = l.field_key
       AND f.item ->> 'kind' = 'source_id');

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'namespace', (
      SELECT pg_catalog.jsonb_build_object(
               'id', n.id, 'tenant_id', n.tenant_id, 'environment', n.environment,
               'source_system', n.source_system, 'installation', n.installation, 'mode', n.mode)
        FROM public.imports_migration_source_namespaces AS n
       WHERE n.tenant_id = v_import.tenant_id
         AND n.environment = v_import.environment
         AND n.id = v_import.source_namespace_id),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number, 'source_id', CASE WHEN NOT v_source_left_out THEN s.file_source_id END,
                 'separate_from', CASE WHEN s.decision = 'add_as_new' THEN s.fitted_record_ids END,
                 'chosen', coalesce(s.decision = 'use_match' AND s.reason_code <> 'address_from_service', false))
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE v_kind = 'import'
         AND s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND (s.planned IN ('new', 'fill_in')
              OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$$;

CREATE FUNCTION tenant_guard.record_import_lost_fields(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_fields jsonb,
  p_outcomes jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_recorded jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_recorded := tenant_guard.record_import_outcomes(
    p_tenant_id, p_dispatch_request_id, p_fencing_token, p_outcomes);

  IF v_recorded ->> 'outcome' IS DISTINCT FROM 'recorded' THEN
    RETURN v_recorded;
  END IF;

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF pg_catalog.jsonb_typeof(p_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the lost fields are not a list' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_left_out_fields (
    tenant_id, environment, import_id, field_key, reason_code, first_row, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id,
         f.field_key, 'right_ended', pg_catalog.min(s.row_number), 'run_evidence'
    FROM pg_catalog.jsonb_array_elements_text(p_fields) AS f (field_key)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.position > v_from
     AND s.position <= v_from + v_lease.chunk_size
     AND (s.planned IN ('new', 'fill_in')
          OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
     AND EXISTS (
       SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
        WHERE e.item ->> 'field' = f.field_key)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = s.tenant_id
          AND o.environment = s.environment
          AND o.import_id = s.import_id
          AND o.row_number = s.row_number)
   GROUP BY f.field_key
  ON CONFLICT (tenant_id, environment, import_id, field_key) DO NOTHING;

  RETURN v_recorded;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_import_lost_fields(uuid, uuid, bigint, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_import_lost_fields(uuid, uuid, bigint, jsonb, jsonb) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_expected_revision integer,
  p_may_wait boolean,
  p_left_out_fields jsonb
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_data_import(
    p_tenant_id, p_operation_id, p_import_id, p_plan_revision, p_expected_revision, p_may_wait, p_left_out_fields);
$$;

ALTER FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.record_import_lost_fields(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_fields jsonb,
  p_outcomes jsonb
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

  RETURN tenant_guard.record_import_lost_fields(v_tenant, p_dispatch_request_id, p_fencing_token, p_fields, p_outcomes);
END;
$$;

ALTER FUNCTION public.record_import_lost_fields(uuid, bigint, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_import_lost_fields(uuid, bigint, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_import_lost_fields(uuid, bigint, jsonb, jsonb) TO service_role;

CREATE FUNCTION public.count_data_import_people(
  p_tenant_id uuid,
  p_import_id uuid,
  p_left_out_fields jsonb
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.count_data_import_people(p_tenant_id, p_import_id, p_left_out_fields);
$$;

ALTER FUNCTION public.count_data_import_people(uuid, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.count_data_import_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
