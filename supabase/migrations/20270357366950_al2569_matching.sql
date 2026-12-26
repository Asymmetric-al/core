-- EXPAND-EXCEPTION: public.record_data_import_columns is dropped and created again in this transaction with one more argument that has a default, so the call of the running release still finds it. The tenant_guard function behind it has no other caller. The REVOKE statements clear the default grants of objects this file creates. issue=AL-2569
-- LOCK-REVIEWED: issue=AL-2569 public.imports_migration_imports, public.imports_migration_staged_rows and public.imports_migration_row_outcomes are empty: no kind of import is switched on for any organization and People import has no live owner. The keys, the check and the added columns scan no row.
-- AL-2569 (P30-E12). Phase 30: what a People import needs to match by source ID and to file
-- possible duplicates.
--
-- 1. public.imports_migration_imports.source_namespace_id: the source the IDs in the file come
--    from (AL-2554). It is set with the confirmed columns, in the same statement as their new
--    version, and must be a source of the same organization and environment. A change
--    of source, including clearing it, ends carry-forward from the earlier review.
-- 2. public.imports_migration_row_duplicates: at most one answer of the owner of possible
--    duplicates for each row that added a person after an uncertain match. Without a
--    duplicate_id the owner had nothing to file. A row without an entry is still to be filed.
-- 3. The human lane (imports.commit): list_imports_source_namespaces, and
--    record_data_import_columns, which takes the source as one more argument.
-- 4. The worker lane (service_role, through a public wrapper that takes the dispatch request and
--    no organization): read_import_chunk_sources gives the source of a check or an import, and
--    to an import, for each row it adds in this chunk, the source ID and, when a member decided to
--    add the row as a separate person, the records it fitted.
--    read_import_unfiled_duplicates and record_import_duplicates serve the step after the rows.
--    hold_import and hold_import_plan prove the request, the lease and the assignment for them.
-- 5. The review lane (service_role only, anchored on the assignment of the person who asks):
--    read_import_duplicates. It names records, so no client role may call it. The server shows a
--    record only after its owner said that this person may see it.
-- 6. public.imports_migration_staged_rows.fitted_record_ids: every record an uncertain row fitted
--    at the check, as IDs. record_import_plan_rows (AL-2570) is replaced: it stores the list, and
--    carries a decision to a new check only while the list is the same. Nothing changes the list
--    after the check.
--
-- This file writes no Source Record Binding and no table of the owner of possible duplicates.
-- A source ID is personal data: no function here writes one to a log or to an error.
--
-- Lock order: as in AL-2259. The dispatch request, its lease, the organization, the assignment,
-- the import.
--
-- Locks of this file: ALTER TABLE takes ACCESS EXCLUSIVE on the imports and the staged rows, which hold no row, and
-- the foreign keys take SHARE ROW EXCLUSIVE on public.tenants, the source namespaces and the row
-- outcomes until COMMIT. Each lock waits at most five seconds. The field policy insert takes ROW
-- EXCLUSIVE.
--
-- Recovery. A second run stops at ADD COLUMN source_namespace_id (42701) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_row_duplicates') IS NOT NULL;
-- Down: rollback_20270357366950_al2569_matching.sql, only while no import names a source, no
-- uncertain row was checked and nothing was filed. After the first one, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN source_namespace_id uuid,
  ADD CONSTRAINT imports_migration_imports_source_fkey
    FOREIGN KEY (tenant_id, environment, source_namespace_id)
    REFERENCES public.imports_migration_source_namespaces (tenant_id, environment, id) ON DELETE RESTRICT;

CREATE TABLE public.imports_migration_row_duplicates (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  row_number integer NOT NULL,
  duplicate_id uuid CHECK (duplicate_id <> '00000000-0000-0000-0000-000000000000'),
  duplicate_kind text CHECK (duplicate_kind IN ('possible_duplicate', 'likely_spouses')),
  other_record_id uuid CHECK (other_record_id <> '00000000-0000-0000-0000-000000000000'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, row_number),
  CONSTRAINT imports_migration_row_duplicates_outcome_fkey
    FOREIGN KEY (tenant_id, environment, import_id, row_number)
    REFERENCES public.imports_migration_row_outcomes (tenant_id, environment, import_id, row_number)
    ON DELETE RESTRICT,
  CONSTRAINT imports_migration_row_duplicates_filed_check
    CHECK (pg_catalog.num_nonnulls(duplicate_id, duplicate_kind, other_record_id) IN (0, 3))
);

COMMENT ON TABLE public.imports_migration_row_duplicates IS
  'What was filed for a person an import added after an uncertain match (AL-2569). tenant_guard grants: SELECT, INSERT on public.imports_migration_row_duplicates';
ALTER TABLE public.imports_migration_row_duplicates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_row_duplicates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_row_duplicates
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_row_duplicates TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_row_duplicates
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_row_duplicates_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_row_duplicates
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_row_duplicates
  ENABLE ALWAYS TRIGGER imports_migration_row_duplicates_no_mutate;
CREATE TRIGGER imports_migration_row_duplicates_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_row_duplicates
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_row_duplicates
  ENABLE ALWAYS TRIGGER imports_migration_row_duplicates_no_truncate;

ALTER TABLE public.imports_migration_staged_rows
  ADD COLUMN fitted_record_ids uuid[],
  ADD CONSTRAINT imports_migration_staged_rows_fitted_check
    CHECK ((reason_code IS NULL) = (fitted_record_ids IS NULL)
           AND pg_catalog.array_position(fitted_record_ids, NULL) IS NULL
           AND (record_id IS NULL OR fitted_record_ids IS NULL OR record_id = ANY (fitted_record_ids)));

CREATE TRIGGER imports_migration_staged_rows_fitted_no_mutate
  BEFORE UPDATE ON public.imports_migration_staged_rows
  FOR EACH ROW
  WHEN (OLD.planned <> 'checking' AND NEW.fitted_record_ids IS DISTINCT FROM OLD.fitted_record_ids)
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_staged_rows
  ENABLE ALWAYS TRIGGER imports_migration_staged_rows_fitted_no_mutate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, field.field_key, surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_imports', 'source_namespace_id'),
    ('imports_migration_staged_rows', 'fitted_record_ids'),
    ('imports_migration_row_duplicates', 'tenant_id'),
    ('imports_migration_row_duplicates', 'environment'),
    ('imports_migration_row_duplicates', 'import_id'),
    ('imports_migration_row_duplicates', 'row_number'),
    ('imports_migration_row_duplicates', 'duplicate_id'),
    ('imports_migration_row_duplicates', 'duplicate_kind'),
    ('imports_migration_row_duplicates', 'other_record_id'),
    ('imports_migration_row_duplicates', 'recorded_at'),
    ('imports_migration_row_duplicates', 'retention_class')
  ) AS field (record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

DROP FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean);
DROP FUNCTION tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean,
  p_source_namespace_id uuid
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
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_version integer;
  v_source_namespace_id uuid;
  v_earlier jsonb;
  v_columns jsonb;
  v_person_id uuid;
  v_now timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();
  v_columns := p_columns;
  v_source_namespace_id := CASE WHEN p_confirmed THEN p_source_namespace_id END;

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
    IF v_step.import_id <> v_import.id OR v_step.step <> (CASE WHEN p_confirmed THEN 'columns_confirmed' ELSE 'header_confirmed' END) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR v_import.file_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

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

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_version, p_header_row, p_separator,
    p_text_encoding, v_columns, p_confirmed, 'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version,
         source_namespace_id = v_source_namespace_id,
         reviewed_plan_revision = CASE WHEN i.source_namespace_id IS NOT DISTINCT FROM v_source_namespace_id
                                       THEN i.reviewed_plan_revision END,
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
    CASE WHEN p_confirmed THEN 'columns_confirmed' ELSE 'header_confirmed' END, v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.list_imports_source_namespaces(
  p_tenant_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'namespaces', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', n.id, 'tenant_id', n.tenant_id, 'environment', n.environment,
                 'source_system', n.source_system, 'installation', n.installation, 'mode', n.mode)
               ORDER BY n.source_system, n.installation, n.mode), '[]'::jsonb)
        FROM public.imports_migration_source_namespaces AS n
       WHERE n.tenant_id = v_ctx.tenant_id
         AND n.environment = private.imports_environment()));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.list_imports_source_namespaces(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.list_imports_source_namespaces(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_plan_rows(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_rows jsonb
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
  v_found integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF pg_catalog.jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the rows are not a list' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (planned text, held_record_id uuid, held_record_revision text)
     WHERE pg_catalog.num_nonnulls(g.held_record_id, g.held_record_revision)
           <> CASE g.planned WHEN 'held' THEN 2 ELSE 0 END) THEN
    RAISE EXCEPTION 'imports: a held row, and no other row, names the record it is held for'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (reason_code text, record_id uuid, fitted_record_ids uuid[])
     WHERE (g.reason_code IS NULL) <> (g.fitted_record_ids IS NULL)
        OR pg_catalog.array_position(g.fitted_record_ids, NULL) IS NOT NULL
        OR (g.record_id IS NOT NULL AND g.record_id <> ALL (g.fitted_record_ids))) THEN
    RAISE EXCEPTION 'imports: an uncertain row, and no other row, names every record it fits'
      USING ERRCODE = '22023';
  END IF;

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  WITH given AS (
    SELECT g.*,
           CASE WHEN g.fitted_record_ids IS NOT NULL
                THEN ARRAY(SELECT DISTINCT f.id FROM pg_catalog.unnest(g.fitted_record_ids) AS f (id) ORDER BY f.id)
           END AS fitted
      FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
             row_number integer, planned text, reason_code text, record_id uuid, record_revision text,
             fitted_record_ids uuid[], matched_by text, match_planned text, changes jsonb, refused_choice text,
             refused_fields jsonb, problems jsonb)
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, g.record_id, g.record_revision, g.fitted, g.refused_choice
      FROM given AS g
      JOIN public.imports_migration_staged_rows AS s
        ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
       AND s.plan_revision = v_import.checking_revision
       AND s.row_number = g.row_number
     WHERE g.planned = 'needs_decision'
  ), reviewed AS MATERIALIZED (
    SELECT q.*, b.choice, b.rows_before, n.rows_now
      FROM (SELECT DISTINCT a.content_key, a.reason_code, a.record_id, a.record_revision, a.fitted,
                              a.refused_choice
              FROM asked AS a) AS q
     CROSS JOIN LATERAL (
       SELECT pg_catalog.min(e.decision) AS choice,
              pg_catalog.array_agg(e.row_number ORDER BY e.row_number) AS rows_before
         FROM public.imports_migration_staged_rows AS e
        WHERE e.tenant_id = v_import.tenant_id
          AND e.environment = v_import.environment
          AND e.import_id = v_import.id
          AND e.plan_revision = v_import.reviewed_plan_revision
          AND e.content_key = q.content_key
          AND e.reason_code = q.reason_code
          AND e.record_id IS NOT DISTINCT FROM q.record_id
          AND e.record_revision IS NOT DISTINCT FROM q.record_revision
          AND e.fitted_record_ids = q.fitted
       HAVING pg_catalog.count(e.decision) = pg_catalog.count(*)
          AND pg_catalog.min(e.decision) = pg_catalog.max(e.decision)
     ) AS b
     CROSS JOIN LATERAL (
       SELECT pg_catalog.array_agg(w.row_number ORDER BY w.row_number) AS rows_now
         FROM public.imports_migration_staged_rows AS w
        WHERE w.tenant_id = v_import.tenant_id
          AND w.environment = v_import.environment
          AND w.import_id = v_import.id
          AND w.plan_revision = v_import.checking_revision
          AND w.content_key = q.content_key
     ) AS n
     WHERE b.choice IS DISTINCT FROM q.refused_choice
       AND pg_catalog.cardinality(b.rows_before) >= pg_catalog.cardinality(n.rows_now)
  ), carried AS (
    SELECT a.row_number, r.choice, (
             SELECT d.actor_id
               FROM public.imports_migration_plan_decisions AS d
              WHERE d.tenant_id = v_import.tenant_id
                AND d.environment = v_import.environment
                AND d.import_id = v_import.id
                AND d.plan_revision = v_import.reviewed_plan_revision
                AND d.row_number = r.rows_before[p.place]
              ORDER BY d.revision DESC
              LIMIT 1) AS actor_id
      FROM reviewed AS r
     CROSS JOIN LATERAL pg_catalog.unnest(r.rows_now) WITH ORDINALITY AS p (row_number, place)
      JOIN asked AS a
        ON a.row_number = p.row_number
       AND a.reason_code = r.reason_code
       AND a.record_id IS NOT DISTINCT FROM r.record_id
       AND a.record_revision IS NOT DISTINCT FROM r.record_revision
       AND a.fitted = r.fitted
       AND a.refused_choice IS NOT DISTINCT FROM r.refused_choice
  ), changed AS (
    UPDATE public.imports_migration_staged_rows AS s
       SET planned = CASE c.choice WHEN 'add_as_new' THEN 'new'
                                   WHEN 'leave_out' THEN 'left_out'
                                   WHEN 'use_match' THEN g.match_planned
                                   ELSE g.planned END,
           decision = c.choice,
           reason_code = g.reason_code,
           record_id = g.record_id,
           record_revision = g.record_revision,
           fitted_record_ids = g.fitted,
           matched_by = g.matched_by,
           match_planned = g.match_planned,
           changes = g.changes,
           refused_choice = g.refused_choice,
           refused_fields = g.refused_fields,
           content = CASE WHEN g.planned = 'needs_fixing'
                          THEN s.content || pg_catalog.jsonb_build_object(
                                 'disposition', 'needs_correction', 'effects', '[]'::jsonb,
                                 'cells', s.content -> 'effects', 'problems', g.problems)
                          ELSE s.content END
      FROM given AS g
      LEFT JOIN carried AS c ON c.row_number = g.row_number
     WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
       AND s.plan_revision = v_import.checking_revision
       AND s.row_number = g.row_number
       AND s.position > v_from
       AND s.position <= v_from + v_lease.chunk_size
       AND s.planned = 'checking'
    RETURNING s.row_number
  ), kept AS (
    INSERT INTO public.imports_migration_plan_decisions (
      tenant_id, environment, import_id, plan_revision, row_number, revision, choice, reason_code,
      actor_id, operation_id, carried_from, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision, c.row_number,
           v_import.revision, c.choice, g.reason_code, c.actor_id, v_import.checking_operation_id,
           v_import.reviewed_plan_revision, 'run_staging'
      FROM carried AS c
      JOIN given AS g ON g.row_number = c.row_number
      JOIN changed AS w ON w.row_number = c.row_number
  )
  SELECT pg_catalog.count(*) INTO v_found FROM changed;

  IF v_found <> pg_catalog.jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_held_rows (
    tenant_id, environment, import_id, plan_revision, row_number, record_id, record_revision, state,
    prepared_by, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision, g.row_number,
         g.held_record_id, g.held_record_revision, 'held', v_import.checking_profile_id, 'run_staging'
    FROM pg_catalog.jsonb_to_recordset(p_rows)
           AS g (row_number integer, planned text, held_record_id uuid, held_record_revision text)
   WHERE g.planned = 'held';

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_import.tenant_id);
END;
$$;

CREATE FUNCTION tenant_guard.read_import_chunk_sources(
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
                 'row', s.row_number, 'source_id', s.file_source_id,
                 'separate_from', CASE WHEN s.decision = 'add_as_new' THEN s.fitted_record_ids END)
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE v_kind = 'import'
         AND s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND s.planned = 'new'
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_chunk_sources(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_chunk_sources(uuid, uuid, bigint) TO service_role;

CREATE FUNCTION tenant_guard.read_import_unfiled_duplicates(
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
  v_found jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'row', due.row_number, 'added_record_id', due.added_record_id,
             'matched_id', due.record_id, 'reason_code', due.reason_code)
           ORDER BY due.row_number), '[]'::jsonb)
    INTO v_found
    FROM (
          SELECT s.row_number, s.record_id, s.reason_code, (
                   SELECT o.added_record_id
                     FROM public.imports_migration_row_outcomes AS o
                    WHERE o.tenant_id = s.tenant_id
                      AND o.environment = s.environment
                      AND o.import_id = s.import_id
                      AND o.row_number = s.row_number
                    LIMIT 1) AS added_record_id
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.planned = 'new'
             AND s.reason_code IS NOT NULL
             AND (SELECT o.outcome
                    FROM public.imports_migration_row_outcomes AS o
                   WHERE o.tenant_id = s.tenant_id
                     AND o.environment = s.environment
                     AND o.import_id = s.import_id
                     AND o.row_number = s.row_number
                   LIMIT 1) = 'added'
             AND (SELECT d.row_number
                    FROM public.imports_migration_row_duplicates AS d
                   WHERE d.tenant_id = s.tenant_id
                     AND d.environment = s.environment
                     AND d.import_id = s.import_id
                     AND d.row_number = s.row_number
                   LIMIT 1) IS NULL
           ORDER BY s.row_number
           LIMIT v_lease.chunk_size + 1
         ) AS due;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'more', pg_catalog.jsonb_array_length(v_found) > v_lease.chunk_size,
    'rows', CASE WHEN pg_catalog.jsonb_array_length(v_found) > v_lease.chunk_size
                 THEN v_found - v_lease.chunk_size ELSE v_found END);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_unfiled_duplicates(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_unfiled_duplicates(uuid, uuid, bigint) TO service_role;

CREATE FUNCTION tenant_guard.record_import_duplicates(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_duplicates jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_known integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  IF pg_catalog.jsonb_typeof(p_duplicates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the duplicates are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_known
    FROM pg_catalog.jsonb_to_recordset(p_duplicates) AS g (row_number integer)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND s.planned = 'new'
     AND s.reason_code IS NOT NULL
    JOIN public.imports_migration_row_outcomes AS o
      ON o.tenant_id = s.tenant_id
     AND o.environment = s.environment
     AND o.import_id = s.import_id
     AND o.row_number = s.row_number
     AND o.outcome = 'added';

  IF v_known <> pg_catalog.jsonb_array_length(p_duplicates) THEN
    RAISE EXCEPTION 'imports: a row has no possible duplicate to file' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_row_duplicates (
    tenant_id, environment, import_id, row_number, duplicate_id, duplicate_kind, other_record_id, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id,
         g.row_number, g.duplicate_id, g.duplicate_kind, g.other_record_id, 'run_evidence'
    FROM pg_catalog.jsonb_to_recordset(p_duplicates)
           AS g (row_number integer, duplicate_id uuid, duplicate_kind text, other_record_id uuid)
  ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_import.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_import_duplicates(uuid, uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_import_duplicates(uuid, uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.read_import_duplicates(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_rows jsonb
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
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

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
    'plan_revision', v_import.plan_revision,
    'waiting', v_import.confirmed_at IS NOT NULL AND EXISTS (
          SELECT
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.planned = 'new'
             AND s.reason_code IS NOT NULL
             AND (SELECT o.outcome
                    FROM public.imports_migration_row_outcomes AS o
                   WHERE o.tenant_id = s.tenant_id
                     AND o.environment = s.environment
                     AND o.import_id = s.import_id
                     AND o.row_number = s.row_number
                   LIMIT 1) = 'added'
             AND (SELECT d.row_number
                    FROM public.imports_migration_row_duplicates AS d
                   WHERE d.tenant_id = s.tenant_id
                     AND d.environment = s.environment
                     AND d.import_id = s.import_id
                     AND d.row_number = s.row_number
                   LIMIT 1) IS NULL),
    'fitted', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('row', s.row_number, 'record_ids', s.fitted_record_ids)
               ORDER BY s.row_number), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements_text(p_rows) AS wanted (value)
        JOIN public.imports_migration_staged_rows AS s
          ON s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.row_number = wanted.value::integer
       WHERE s.fitted_record_ids IS NOT NULL),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', d.row_number, 'added_record_id', o.added_record_id,
                 'duplicate_id', d.duplicate_id, 'duplicate_kind', d.duplicate_kind,
                 'other_record_id', d.other_record_id)
               ORDER BY d.row_number), '[]'::jsonb)
        FROM public.imports_migration_row_duplicates AS d
        JOIN public.imports_migration_row_outcomes AS o
          ON o.tenant_id = d.tenant_id
         AND o.environment = d.environment
         AND o.import_id = d.import_id
         AND o.row_number = d.row_number
       WHERE d.tenant_id = v_import.tenant_id
         AND d.environment = v_import.environment
         AND d.import_id = v_import.id
         AND d.row_number IN (SELECT wanted.value::integer FROM pg_catalog.jsonb_array_elements_text(p_rows) AS wanted)
         AND d.duplicate_id IS NOT NULL));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_duplicates(uuid, uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_duplicates(uuid, uuid, uuid, uuid, jsonb) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean,
  p_source_namespace_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.record_data_import_columns(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_header_row, p_separator, p_text_encoding, p_columns, p_confirmed, p_source_namespace_id);
$$;

ALTER FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid) TO authenticated;

CREATE FUNCTION public.list_imports_source_namespaces(
  p_tenant_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.list_imports_source_namespaces(p_tenant_id);
$$;

ALTER FUNCTION public.list_imports_source_namespaces(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_imports_source_namespaces(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_imports_source_namespaces(uuid) TO authenticated;

CREATE FUNCTION public.read_import_chunk_sources(
  p_dispatch_request_id uuid,
  p_fencing_token bigint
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

  RETURN tenant_guard.read_import_chunk_sources(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$$;

ALTER FUNCTION public.read_import_chunk_sources(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_chunk_sources(uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_chunk_sources(uuid, bigint) TO service_role;

CREATE FUNCTION public.read_import_unfiled_duplicates(
  p_dispatch_request_id uuid,
  p_fencing_token bigint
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

  RETURN tenant_guard.read_import_unfiled_duplicates(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$$;

ALTER FUNCTION public.read_import_unfiled_duplicates(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_unfiled_duplicates(uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_unfiled_duplicates(uuid, bigint) TO service_role;

CREATE FUNCTION public.record_import_duplicates(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_duplicates jsonb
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

  RETURN tenant_guard.record_import_duplicates(v_tenant, p_dispatch_request_id, p_fencing_token, p_duplicates);
END;
$$;

ALTER FUNCTION public.record_import_duplicates(uuid, bigint, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_import_duplicates(uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_import_duplicates(uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION public.read_import_duplicates(
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_rows jsonb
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
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_import_duplicates(v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_rows);
END;
$$;

ALTER FUNCTION public.read_import_duplicates(uuid, uuid, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_duplicates(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_duplicates(uuid, uuid, uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
