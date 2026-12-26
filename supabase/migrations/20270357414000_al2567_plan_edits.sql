-- AL-2567. Corrections and deliberate exclusions, only for Everyday People imports.
-- The evidence belongs to the import, not the disposable staging row. Values
-- may be removed separately by retention. An absent latest value never reveals
-- an earlier value. Only a fresh plan may be confirmed after a cell changes.
-- Recovery. A second run stops at ADD COLUMN (42701). This check is true after commit:
-- SELECT to_regclass('public.imports_migration_plan_edit_values') IS NOT NULL;
-- Down: rollback_20270357414000_al2567_plan_edits.sql before the first edit only.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN edited_plan_revision integer,
  ADD CONSTRAINT imports_migration_check_edits
    CHECK (confirmed_at IS NULL OR edited_plan_revision IS DISTINCT FROM plan_revision) NOT VALID;

CREATE TABLE public.imports_migration_plan_edits (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  row_number integer NOT NULL CHECK (row_number > 0),
  column_number integer NOT NULL CHECK (column_number >= 0),
  file_id uuid NOT NULL,
  plan_revision integer NOT NULL CHECK (plan_revision > 0),
  edit_kind text NOT NULL CHECK (edit_kind IN ('fix', 'replace', 'undo', 'exclude', 'restore')),
  actor_id uuid NOT NULL CHECK (actor_id <> '00000000-0000-0000-0000-000000000000'),
  operation_id uuid NOT NULL CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  row_choice_digest text CHECK ((column_number = 0) = (row_choice_digest IS NOT NULL)),
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, revision, row_number, column_number),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CHECK ((column_number = 0) = (edit_kind IN ('exclude', 'restore')))
);

CREATE INDEX imports_migration_latest_edit
  ON public.imports_migration_plan_edits (tenant_id, environment, import_id, file_id, row_number, column_number, revision DESC);

CREATE TABLE public.imports_migration_plan_edit_values (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  revision integer NOT NULL,
  row_number integer NOT NULL,
  column_number integer NOT NULL CHECK (column_number > 0),
  old_value text NOT NULL CHECK (pg_catalog.octet_length(old_value) <= 98301),
  new_value text NOT NULL CHECK (old_value <> new_value AND pg_catalog.octet_length(new_value) <= 98301),
  cell_change_digest text NOT NULL,
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'plan_edit_cell_values'),
  PRIMARY KEY (tenant_id, environment, import_id, revision, row_number, column_number),
  FOREIGN KEY (tenant_id, environment, import_id, revision, row_number, column_number)
    REFERENCES public.imports_migration_plan_edits (tenant_id, environment, import_id, revision, row_number, column_number)
    ON DELETE RESTRICT
);

CREATE FUNCTION private.require_import_edit_values()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NEW.column_number > 0 AND NOT EXISTS (
    SELECT FROM public.imports_migration_plan_edit_values AS v
     WHERE v.tenant_id = NEW.tenant_id AND v.environment = NEW.environment AND v.import_id = NEW.import_id
       AND v.revision = NEW.revision AND v.row_number = NEW.row_number AND v.column_number = NEW.column_number
       AND v.retention_class = 'plan_edit_cell_values') THEN
    RAISE EXCEPTION 'import_edit_requires_values' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.require_import_edit_values() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.require_import_edit_values() TO postgres;
CREATE CONSTRAINT TRIGGER imports_migration_require_values
  AFTER INSERT ON public.imports_migration_plan_edits NOT DEFERRABLE
  FOR EACH ROW EXECUTE FUNCTION private.require_import_edit_values();
ALTER TABLE public.imports_migration_plan_edits ENABLE ALWAYS TRIGGER imports_migration_require_values;

COMMENT ON TABLE public.imports_migration_plan_edits IS
  'People import plan_edits (AL-2567). tenant_guard grants: SELECT, INSERT on public.imports_migration_plan_edits';
ALTER TABLE public.imports_migration_plan_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_plan_edits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_plan_edits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_plan_edits TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_plan_edits FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_plan_edits_no_mutate BEFORE UPDATE OR DELETE ON public.imports_migration_plan_edits
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_edits ENABLE ALWAYS TRIGGER imports_migration_plan_edits_no_mutate;
CREATE TRIGGER imports_migration_plan_edits_no_truncate BEFORE TRUNCATE ON public.imports_migration_plan_edits
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_edits ENABLE ALWAYS TRIGGER imports_migration_plan_edits_no_truncate;

COMMENT ON TABLE public.imports_migration_plan_edit_values IS
  'People import plan_edit_values (AL-2567). tenant_guard grants: SELECT, INSERT on public.imports_migration_plan_edit_values';
ALTER TABLE public.imports_migration_plan_edit_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_plan_edit_values FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_plan_edit_values FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_plan_edit_values TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_plan_edit_values FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_plan_edit_values_no_mutate BEFORE UPDATE ON public.imports_migration_plan_edit_values
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_edit_values ENABLE ALWAYS TRIGGER imports_migration_plan_edit_values_no_mutate;
CREATE TRIGGER imports_migration_plan_edit_values_no_truncate BEFORE TRUNCATE ON public.imports_migration_plan_edit_values
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_edit_values ENABLE ALWAYS TRIGGER imports_migration_plan_edit_values_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT f.name, k.field_key, s.surface, false, false, false, f.category::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_imports', 'internal', ARRAY['edited_plan_revision']),
    ('imports_migration_plan_edits', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'revision', 'row_number', 'column_number', 'file_id', 'plan_revision', 'edit_kind', 'actor_id', 'operation_id', 'recorded_at', 'row_choice_digest', 'retention_class']),
    ('imports_migration_plan_edit_values', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'revision', 'row_number', 'column_number', 'retention_class']),
    ('imports_migration_plan_edit_values', 'care', ARRAY['old_value', 'new_value', 'cell_change_digest'])
  ) AS f(name, category, keys)
 CROSS JOIN LATERAL pg_catalog.unnest(f.keys) AS k(field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s(surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_staged_row()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.position,
      NEW.file_source_id, NEW.content_key, NEW.retention_class)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.position,
      OLD.file_source_id, OLD.content_key, OLD.retention_class) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF OLD.planned = 'checking' THEN
    IF NEW.planned = 'checking'
       OR (NEW.planned <> 'needs_fixing' AND NEW.content <> OLD.content)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = NEW.tenant_id
            AND i.environment = NEW.environment
            AND i.id = NEW.import_id
            AND i.checking_revision = NEW.plan_revision) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF OLD.reason_code IS NULL AND NEW.reason_code IS NULL AND OLD.decision IS NULL AND NEW.decision IS NULL
     AND (pg_catalog.to_jsonb(NEW) - 'planned' - 'content') = (pg_catalog.to_jsonb(OLD) - 'planned' - 'content')
     AND ((OLD.planned = 'needs_fixing' AND NEW.planned = 'left_out'
           AND NEW.content = OLD.content || '{"disposition":"proposed","excluded":true}'::jsonb)
       OR (OLD.planned = 'left_out' AND OLD.content ? 'excluded' AND NEW.planned = 'needs_fixing'
           AND NEW.content = (OLD.content - 'excluded') || '{"disposition":"needs_correction"}'::jsonb))
     AND EXISTS (
       SELECT FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = NEW.tenant_id AND i.environment = NEW.environment AND i.id = NEW.import_id
          AND i.plan_revision = NEW.plan_revision AND i.confirmed_at IS NULL AND i.kind = 'people_import') THEN
    RETURN NEW;
  END IF;

  IF OLD.reason_code IS NULL OR NEW.decision IS NULL
     OR (NEW.content, NEW.reason_code, NEW.record_id, NEW.record_revision, NEW.matched_by,
         NEW.match_planned, NEW.changes, NEW.refused_choice, NEW.refused_fields)
        IS DISTINCT FROM
        (OLD.content, OLD.reason_code, OLD.record_id, OLD.record_revision, OLD.matched_by,
         OLD.match_planned, OLD.changes, OLD.refused_choice, OLD.refused_fields)
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = NEW.tenant_id
          AND i.environment = NEW.environment
          AND i.id = NEW.import_id
          AND i.plan_revision = NEW.plan_revision
          AND i.confirmed_at IS NULL) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

-- The review grid and the edit command share this one invoker read. Filtering
-- and keyset limits on the staged row stay outside the cell projection.
CREATE VIEW private.import_review_source WITH (security_invoker = true) AS
SELECT s.*,
       coalesce(c.visible, '[]'::jsonb) AS visible_cells,
       coalesce(c.fixable, '[]'::jsonb) AS fixable_cells
  FROM public.imports_migration_staged_rows AS s
  JOIN public.imports_migration_plan_revisions AS p
    ON p.tenant_id = s.tenant_id AND p.environment = s.environment
   AND p.import_id = s.import_id AND p.revision = s.plan_revision
  JOIN public.imports_migration_mapping_versions AS m
    ON m.tenant_id = s.tenant_id AND m.environment = s.environment
   AND m.import_id = s.import_id AND m.version = p.mapping_version
  LEFT JOIN LATERAL (
    SELECT pg_catalog.jsonb_agg(x.cell || pg_catalog.jsonb_build_object('value', coalesce(v.new_value, x.cell ->> 'value'))
             ORDER BY x.col) FILTER (WHERE x.shown OR
               (v.new_value <> '' AND v.new_value <> x.cell ->> 'value')) AS visible,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('column', x.col, 'value', coalesce(v.new_value, x.cell ->> 'value'))
             ORDER BY x.col) FILTER (WHERE s.planned = 'needs_fixing' AND x.problem
              AND m.columns -> (x.col - 1) ->> 'field' IS NOT NULL
              AND m.columns -> (x.col - 1) ->> 'column' = x.col::text) AS fixable
      FROM (
        SELECT f.cell, (f.cell ->> 'column')::integer AS col, true AS shown,
               EXISTS (SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'problems') AS b(item)
                        WHERE b.item ->> 'column' = f.cell ->> 'column'
                          AND b.item ->> 'code' NOT IN ('malformed_quote','shifted_row','number_for_word','extra_cell')) AS problem
          FROM pg_catalog.jsonb_array_elements(CASE WHEN s.planned = 'needs_fixing' OR s.content ? 'excluded'
            THEN coalesce(s.content -> 'cells', s.content -> 'effects') ELSE s.content -> 'effects' END) AS f(cell)
        UNION ALL
        SELECT b.item - 'code', (b.item ->> 'column')::integer, false, true
          FROM pg_catalog.jsonb_array_elements(s.content -> 'problems') AS b(item)
         WHERE b.item ->> 'code' = 'missing_value' AND b.item ? 'value'
           AND NOT EXISTS (SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'problems') AS q(item)
                            WHERE q.item ->> 'code' IN ('malformed_quote','shifted_row','number_for_word','extra_cell'))
           AND NOT EXISTS (SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'cells') AS f(cell)
                            WHERE f.cell ->> 'column' = b.item ->> 'column')
      ) AS x
      LEFT JOIN LATERAL (
        SELECT e.revision
          FROM public.imports_migration_plan_edits AS e
         WHERE e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.import_id = s.import_id
           AND e.plan_revision = s.plan_revision AND e.file_id::text = p.content::jsonb ->> 'sourceRef'
           AND e.row_number = s.row_number AND e.column_number = x.col
         ORDER BY e.revision DESC LIMIT 1
      ) AS recent ON true
      LEFT JOIN public.imports_migration_plan_edit_values AS v
        ON v.tenant_id = s.tenant_id AND v.environment = s.environment AND v.import_id = s.import_id
       AND v.revision = recent.revision AND v.row_number = s.row_number AND v.column_number = x.col
     WHERE (recent.revision IS NULL OR v.revision IS NOT NULL)
       AND m.columns -> (x.col - 1) ->> 'refused' IS NULL
       AND m.columns -> (x.col - 1) #>> '{found,doubt}' IS NULL
  ) AS c ON true;

REVOKE ALL ON TABLE private.import_review_source FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE private.import_review_source TO tenant_guard;

-- A mapping version freezes the separator, encoding, heading, fields and
-- rules. Rechecks reuse it. A deliberately replaced mapping never revives
-- old corrections, even if a later version restores the old separator.
CREATE VIEW private.import_mapped_edits WITH (security_invoker = true) AS
SELECT e.*, p.mapping_version, p.content AS original_plan
  FROM public.imports_migration_plan_edits AS e
  JOIN public.imports_migration_plan_revisions AS p
    ON p.tenant_id = e.tenant_id AND p.environment = e.environment
   AND p.import_id = e.import_id AND p.revision = e.plan_revision
   AND p.content::jsonb ->> 'sourceRef' = e.file_id::text;
REVOKE ALL ON TABLE private.import_mapped_edits FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE private.import_mapped_edits TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT pg_catalog.jsonb_build_object(
               'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
                 'has_edits', EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version = v_import.mapping_version))
        FROM public.imports_migration_mapping_versions AS m
       WHERE m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean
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

  IF pg_catalog.jsonb_typeof(p_columns) = 'object'
     AND p_columns -> 'resetEdits' = 'true'::jsonb
     AND pg_catalog.jsonb_typeof(p_columns -> 'columns') = 'array' THEN
    p_columns := p_columns -> 'columns';
    v_columns := p_columns;
  ELSIF EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version = v_import.mapping_version) THEN
    RAISE EXCEPTION 'review_existing_edits_first' USING ERRCODE = '22023';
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

CREATE FUNCTION tenant_guard.edit_import_problem_rows(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid,
  p_import_id uuid, p_plan_revision integer, p_expected_revision integer, p_action text, p_changes jsonb
)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_stale jsonb;
  v_changed integer;
  v_action text;
  v_cells jsonb;
  v_digest text;
  v_matches boolean;
  v_revision integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT i.* INTO v_import FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id AND i.kind = 'people_import' FOR UPDATE OF i;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  IF (SELECT s.is_on FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.target = v_import.kind ORDER BY s.revision DESC LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  -- Only cell-value retention holds a fingerprint derived from cell text.
  -- The literal replacement request is stable even when a retry cannot rescan
  -- the superseded revision. Never reconstruct its identity from current rows.
  IF p_action = 'replace' AND pg_catalog.jsonb_typeof(p_changes -> 'request') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'missing_replacement_request' USING ERRCODE = '22023';
  END IF;
  v_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_operation_id, p_action,
      CASE WHEN p_action = 'replace' THEN p_changes -> 'request' ELSE p_changes END)::text, 'UTF8')), 'hex');

  v_stale := pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere', 'changed_at', v_import.updated_at);
  SELECT s.* INTO v_step FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
     AND s.operation_id = p_operation_id;
  IF FOUND THEN
    SELECT pg_catalog.count(*), pg_catalog.bool_and(
             (CASE WHEN e.column_number = 0 THEN e.row_choice_digest ELSE v.cell_change_digest END)
             IS NOT DISTINCT FROM v_digest)
      INTO v_changed, v_matches
      FROM public.imports_migration_plan_edits AS e
      LEFT JOIN public.imports_migration_plan_edit_values AS v
        USING (tenant_id, environment, import_id, revision, row_number, column_number)
     WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
       AND e.import_id = v_import.id AND e.operation_id = p_operation_id AND e.actor_id = v_ctx.actor_id
       AND e.revision = p_expected_revision + 1 AND e.plan_revision = p_plan_revision;
    IF v_changed = 0 OR v_matches IS NOT TRUE THEN RETURN v_stale; END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'changed', v_changed,
      'operationRevision', p_expected_revision + 1);
  END IF;
  IF v_import.confirmed_at IS NOT NULL OR v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_import.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN v_stale;
  END IF;
  v_revision := v_import.revision + 1;

  v_action := p_action;
  v_cells := CASE WHEN p_action = 'replace' THEN p_changes -> 'cells' ELSE p_changes END;
  IF v_action = 'undo' THEN
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'row', e.row_number, 'column', e.column_number, 'seen', v.new_value, 'value', v.old_value))
      INTO v_cells
      FROM public.imports_migration_plan_edits AS e
      LEFT JOIN public.imports_migration_plan_edit_values AS v
        USING (tenant_id, environment, import_id, revision, row_number, column_number)
     WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
       AND e.import_id = v_import.id AND e.plan_revision = p_plan_revision
       AND e.revision = v_import.revision AND e.actor_id = v_ctx.actor_id AND e.column_number > 0
       AND e.operation_id = (p_changes ->> 'undoOperationId')::uuid AND e.edit_kind IN ('fix', 'replace');
  END IF;

  IF v_action IN ('fix', 'replace', 'undo') THEN
    IF pg_catalog.jsonb_typeof(v_cells) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_cells) = 0 THEN
      RETURN v_stale;
    END IF;
    WITH accepted AS MATERIALIZED (
      SELECT s.row_number, g."column" AS col, c.cell ->> 'value' AS old_value, g.value AS new_value
        FROM pg_catalog.jsonb_to_recordset(v_cells) AS g("row" integer, "column" integer, seen text, value text)
        JOIN private.import_review_source AS s
          ON s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.import_id = v_import.id AND s.plan_revision = p_plan_revision AND s.row_number = g."row"
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s.fixable_cells) AS c(cell)
       WHERE s.planned = 'needs_fixing' AND c.cell ->> 'column' = g."column"::text
         AND c.cell ->> 'value' = g.seen AND g.seen <> g.value
         AND (v_action = 'undo' OR pg_catalog.length(g.value) <= 32767)
    ), edits AS (
      INSERT INTO public.imports_migration_plan_edits (
        tenant_id, environment, import_id, revision, row_number, column_number, file_id, plan_revision,
        edit_kind, actor_id, operation_id, retention_class)
      SELECT v_import.tenant_id, v_import.environment, v_import.id, v_revision, a.row_number, a.col,
             v_import.file_id, p_plan_revision, v_action, v_ctx.actor_id, p_operation_id, 'run_evidence'
        FROM accepted AS a
       WHERE (SELECT pg_catalog.count(*) FROM accepted) = pg_catalog.jsonb_array_length(v_cells)
      RETURNING *
    )
    INSERT INTO public.imports_migration_plan_edit_values (
      tenant_id, environment, import_id, revision, row_number, column_number, old_value, new_value, cell_change_digest, retention_class)
    SELECT e.tenant_id, e.environment, e.import_id, e.revision, e.row_number, e.column_number,
           a.old_value, a.new_value, v_digest, 'plan_edit_cell_values'
      FROM edits AS e JOIN accepted AS a ON e.row_number = a.row_number AND e.column_number = a.col;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSIF v_action IN ('exclude', 'excludeGroup', 'restore') THEN
    WITH chosen AS (
      SELECT s.row_number
        FROM private.import_review_source AS s
       WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.import_id = v_import.id AND s.plan_revision = p_plan_revision
         AND CASE v_action
           WHEN 'restore' THEN s.planned = 'left_out' AND s.content ? 'excluded' AND s.row_number = (p_changes ->> 'row')::integer
           WHEN 'exclude' THEN s.planned = 'needs_fixing' AND s.row_number = (p_changes ->> 'row')::integer
           ELSE s.planned = 'needs_fixing' AND s.content -> 'problems' @> pg_catalog.jsonb_build_array(
             pg_catalog.jsonb_build_object('code', p_changes ->> 'problem', 'column', (p_changes ->> 'column')::integer))
         END
    ), changed AS (
      UPDATE public.imports_migration_staged_rows AS s
         SET planned = CASE WHEN v_action = 'restore' THEN 'needs_fixing' ELSE 'left_out' END,
             content = CASE WHEN v_action = 'restore'
                            THEN (s.content - 'excluded') || '{"disposition":"needs_correction"}'::jsonb
                            ELSE s.content || '{"disposition":"proposed","excluded":true}'::jsonb END
        FROM chosen AS c
       WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.import_id = v_import.id AND s.plan_revision = p_plan_revision AND s.row_number = c.row_number
      RETURNING s.row_number
    )
    INSERT INTO public.imports_migration_plan_edits (
      tenant_id, environment, import_id, revision, row_number, column_number, file_id, plan_revision,
      edit_kind, actor_id, operation_id, row_choice_digest, retention_class)
    SELECT v_import.tenant_id, v_import.environment, v_import.id, v_revision, c.row_number, 0, v_import.file_id,
           p_plan_revision, CASE WHEN v_action = 'restore' THEN 'restore' ELSE 'exclude' END,
           v_ctx.actor_id, p_operation_id, v_digest, 'run_evidence'
      FROM changed AS c;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSE
    RETURN v_stale;
  END IF;
  IF v_changed = 0 THEN RETURN v_stale; END IF;

  UPDATE public.imports_migration_imports AS i
     SET revision = v_revision, updated_at = pg_catalog.clock_timestamp(),
         edited_plan_revision = CASE WHEN v_action IN ('fix','replace','undo','restore') THEN p_plan_revision
                                     ELSE i.edited_plan_revision END
   WHERE i.tenant_id = v_import.tenant_id AND i.environment = v_import.environment AND i.id = v_import.id
  RETURNING i.* INTO v_import;
  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class)
  VALUES (v_import.tenant_id, v_import.environment, v_import.id, v_revision, p_operation_id,
          'rows_decided', v_ctx.actor_id, 'run_evidence');
  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'changed', v_changed,
    'operationRevision', v_revision);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.edit_import_problem_rows(uuid, uuid, uuid, uuid, uuid, integer, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.edit_import_problem_rows(uuid, uuid, uuid, uuid, uuid, integer, integer, text, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.read_import_cell_edits(
  p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_after_row integer, p_after_column integer
)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;
  v_import := v_held.import;
  IF (v_held.lease).chunk_key <> 1 THEN
    RAISE EXCEPTION 'import_edits_first_chunk_only' USING ERRCODE = '22023';
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome','found','tenant_id',v_import.tenant_id,
    'cells', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('row', e.row_number, 'column', e.column_number, 'value', v.new_value, 'original', first_cell.old_value)
               ORDER BY e.row_number, e.column_number), '[]'::jsonb)
        FROM (
          SELECT DISTINCT ON (a.row_number, a.column_number) a.*
            FROM private.import_mapped_edits AS a
           WHERE a.tenant_id = v_import.tenant_id AND a.environment = v_import.environment
             AND a.import_id = v_import.id AND a.file_id = v_import.file_id AND a.column_number > 0
             AND a.mapping_version = v_import.mapping_version
             AND (a.row_number, a.column_number) > (p_after_row, p_after_column)
           ORDER BY a.row_number, a.column_number, a.revision DESC LIMIT 1000
        ) AS e
        LEFT JOIN public.imports_migration_plan_edit_values AS v
          USING (tenant_id, environment, import_id, revision, row_number, column_number)
        LEFT JOIN LATERAL (
          SELECT orig.old_value
            FROM private.import_mapped_edits AS a
            LEFT JOIN public.imports_migration_plan_edit_values AS orig
              USING (tenant_id, environment, import_id, revision, row_number, column_number)
           WHERE a.tenant_id = e.tenant_id AND a.environment = e.environment
             AND a.import_id = e.import_id AND a.file_id = e.file_id AND a.mapping_version = e.mapping_version
             AND a.row_number = e.row_number AND a.column_number = e.column_number
           ORDER BY a.revision LIMIT 1
        ) AS first_cell ON true
    ));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_import_cell_edits(uuid, uuid, bigint, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_cell_edits(uuid, uuid, bigint, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_rows(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_reason_code text,
  p_problem_code text,
  p_search text,
  p_outcome text,
  p_after_row integer,
  p_limit integer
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

  IF v_import.plan_revision IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'revision', v_import.revision,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', page.planned,
                 'cells', page.visible_cells,
                 'fixable', page.fixable_cells,
                 'excluded', page.content ? 'excluded',
                 'problems', page.content -> 'problems',
                 'reason_code', page.reason_code,
                 'record_id', page.record_id,
                 'matched_by', page.matched_by,
                 'match_planned', page.match_planned,
                 'changes', page.changes,
                 'refused_choice', page.refused_choice,
                 'refused_fields', page.refused_fields,
                 'decision', page.decision,
                 'decision_id', last.revision,
                 'decided_by_viewer', last.actor_id = v_ctx.actor_id,
                 'outcome_code', written.reason_code)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          SELECT s.*
            FROM private.import_review_source AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL OR s.planned = p_group)
             AND s.row_number > p_after_row
             AND (p_reason_code IS NULL OR s.reason_code = p_reason_code)
             AND (p_problem_code IS NULL
                  OR s.content -> 'problems' @> pg_catalog.jsonb_build_array(
                       pg_catalog.jsonb_build_object('code', p_problem_code)))
             AND (p_search IS NULL OR EXISTS (
               SELECT FROM pg_catalog.jsonb_array_elements(s.visible_cells) AS c (cell)
                WHERE pg_catalog.strpos(
                        pg_catalog.lower(c.cell ->> 'value'), pg_catalog.lower(p_search)) > 0))
             AND (p_outcome IS NULL OR EXISTS (
               SELECT FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = s.tenant_id
                  AND o.environment = s.environment
                  AND o.import_id = s.import_id
                  AND o.row_number = s.row_number
                  AND o.outcome = p_outcome))
           ORDER BY s.row_number
           LIMIT least(greatest(p_limit, 1), 1000)
        ) AS page
        LEFT JOIN LATERAL (
          SELECT d.revision, d.actor_id
            FROM public.imports_migration_plan_decisions AS d
           WHERE d.tenant_id = page.tenant_id
             AND d.environment = page.environment
             AND d.import_id = page.import_id
             AND d.plan_revision = page.plan_revision
             AND d.row_number = page.row_number
           ORDER BY d.revision DESC
           LIMIT 1
        ) AS last ON true
        LEFT JOIN public.imports_migration_row_outcomes AS written
          ON written.tenant_id = page.tenant_id
         AND written.environment = page.environment
         AND written.import_id = page.import_id
         AND written.row_number = page.row_number));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_records(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_outcome text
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

  IF v_import.plan_revision IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'excluded', r.excluded,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT s.record_id, s.reason_code, s.refused_choice, s.content ? 'excluded' AS excluded, pg_catalog.count(*) AS found,
                 pg_catalog.max(s.row_number) AS last_row
            FROM private.import_review_source AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.planned = p_group
             AND (p_outcome IS NULL OR EXISTS (
               SELECT FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = s.tenant_id
                  AND o.environment = s.environment
                  AND o.import_id = s.import_id
                  AND o.row_number = s.row_number
                  AND o.outcome = p_outcome))
           GROUP BY s.record_id, s.reason_code, s.refused_choice, s.content ? 'excluded'
        ) AS r));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_plan_chunk(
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
        SELECT e.original_plan FROM private.import_mapped_edits AS e
         WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
           AND e.import_id = v_import.id AND e.file_id = v_import.file_id
           AND e.mapping_version = v_import.mapping_version
         ORDER BY e.revision LIMIT 1),
      'decisions_from', v_import.reviewed_plan_revision,
      'mapping', (
        SELECT pg_catalog.jsonb_build_object(
                 'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
                 'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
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
               'policy_revision', p.content::json #>> '{revisions,policy}')
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number, 'source_id', s.file_source_id, 'effects', s.content -> 'effects')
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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.stage_import_plan_rows(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_first_position integer,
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
    file_source_id, content_key, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
         (r.item #>> '{content,ordinal}')::integer, p_first_position + r.place::integer - 1,
         CASE WHEN last.edit_kind = 'exclude' THEN 'left_out'
              WHEN r.item #>> '{content,disposition}' = 'proposed' THEN 'checking' ELSE 'needs_fixing' END,
         CASE WHEN last.edit_kind = 'exclude' THEN
                (r.item -> 'content') || '{"disposition":"proposed","excluded":true}'::jsonb
              ELSE r.item -> 'content' END, r.item ->> 'source_id', r.item ->> 'content_key', 'run_staging'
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
$$;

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
  v_same_file boolean;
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

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  SELECT p.content::jsonb ->> 'sourceRef' = v_import.file_id::text INTO v_same_file
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
     AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision;

  WITH given AS (
    SELECT g.*
      FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
             row_number integer, planned text, reason_code text, record_id uuid, record_revision text,
             matched_by text, match_planned text, changes jsonb, refused_choice text, refused_fields jsonb, problems jsonb)
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, g.record_id, g.record_revision, g.refused_choice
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
      FROM (SELECT DISTINCT CASE WHEN v_same_file THEN a.row_number END AS original, a.content_key, a.reason_code, a.record_id, a.record_revision, a.refused_choice
              FROM asked AS a) AS q
     CROSS JOIN LATERAL (
       SELECT pg_catalog.min(e.decision) AS choice,
              pg_catalog.array_agg(e.row_number ORDER BY e.row_number) AS rows_before
         FROM public.imports_migration_staged_rows AS e
        WHERE e.tenant_id = v_import.tenant_id
          AND e.environment = v_import.environment
          AND e.import_id = v_import.id
          AND e.plan_revision = v_import.reviewed_plan_revision
          AND (q.original IS NULL OR e.row_number = q.original)
          AND e.content_key = q.content_key
          AND e.reason_code = q.reason_code
          AND e.record_id IS NOT DISTINCT FROM q.record_id
          AND e.record_revision IS NOT DISTINCT FROM q.record_revision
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
          AND (q.original IS NULL OR w.row_number = q.original)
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.edit_import_problem_rows(
  p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_expected_revision integer, p_action text, p_changes jsonb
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

  RETURN tenant_guard.edit_import_problem_rows(v_tenant, p_membership_id, p_actor_user_id, p_operation_id, p_import_id, p_plan_revision, p_expected_revision, p_action, p_changes);
END;
$$;
REVOKE ALL ON FUNCTION public.edit_import_problem_rows(uuid, uuid, uuid, uuid, integer, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.edit_import_problem_rows(uuid, uuid, uuid, uuid, integer, integer, text, jsonb) TO service_role;

CREATE FUNCTION public.read_import_cell_edits(
  p_dispatch_request_id uuid, p_fencing_token bigint, p_after_row integer, p_after_column integer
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

  RETURN tenant_guard.read_import_cell_edits(v_tenant, p_dispatch_request_id, p_fencing_token, p_after_row, p_after_column);
END;
$$;
REVOKE ALL ON FUNCTION public.read_import_cell_edits(uuid, bigint, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_cell_edits(uuid, bigint, integer, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
