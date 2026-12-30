-- LOCK-REVIEWED: issue=AL-2567 People import is not active. The foreign keys reference empty import tables. The new check is NOT VALID.
-- Deletion rule version 6. Unconfirmed edits follow the draft. A confirmed import keeps
-- attribution and loses only cell values 30 days after finishing. Both paths honor Legal hold.
-- Reviewed digest: e88afe8fcf0afd329a81b4aff23cd7e5fef380f62a1d4e26c78d6d7efa361f58
-- AL-2567. Corrections and deliberate exclusions, only for Everyday People imports.
-- The evidence belongs to the import, not the disposable staging row. Values
-- may be removed separately by retention. An absent latest value never reveals
-- an earlier value. Only a fresh plan may be confirmed after a cell changes.
-- Recovery. A second run stops at ADD COLUMN (42701). This check is true after commit:
-- SELECT to_regclass('public.imports_migration_plan_edit_values') IS NOT NULL;
-- Down: rollback_20270357366681_al2567_plan_edits.sql before the first edit only.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN edited_plan_revision integer,
  ADD COLUMN edits_set_aside_revision integer,
  ADD CONSTRAINT imports_migration_check_edits
    CHECK (confirmed_at IS NULL OR edited_plan_revision IS DISTINCT FROM plan_revision) NOT VALID;

-- Both keys put the row and column before the revision: Review asks for the
-- latest edit of one cell, thousands of times in one read.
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
  PRIMARY KEY (tenant_id, environment, import_id, row_number, column_number, revision),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CHECK ((column_number = 0) = (edit_kind IN ('exclude', 'restore')))
);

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
  PRIMARY KEY (tenant_id, environment, import_id, row_number, column_number, revision),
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
GRANT SELECT, INSERT, DELETE ON TABLE public.imports_migration_plan_edits TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_plan_edits FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE FUNCTION private.guard_import_plan_edit()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = OLD.tenant_id AND i.environment = OLD.environment AND i.id = OLD.import_id
       AND i.confirmed_at IS NULL) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'imports: plan edits are immutable' USING ERRCODE = '55000';
END;
$$;
REVOKE ALL ON FUNCTION private.guard_import_plan_edit() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER imports_migration_plan_edits_no_mutate BEFORE UPDATE OR DELETE ON public.imports_migration_plan_edits
  FOR EACH ROW EXECUTE FUNCTION private.guard_import_plan_edit();
ALTER TABLE public.imports_migration_plan_edits ENABLE ALWAYS TRIGGER imports_migration_plan_edits_no_mutate;
CREATE TRIGGER imports_migration_plan_edits_no_truncate BEFORE TRUNCATE ON public.imports_migration_plan_edits
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_edits ENABLE ALWAYS TRIGGER imports_migration_plan_edits_no_truncate;

COMMENT ON TABLE public.imports_migration_plan_edit_values IS
  'People import plan_edit_values (AL-2567). tenant_guard grants: SELECT, INSERT on public.imports_migration_plan_edit_values';
ALTER TABLE public.imports_migration_plan_edit_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_plan_edit_values FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_plan_edit_values FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.imports_migration_plan_edit_values TO tenant_guard;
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
    ('imports_migration_imports', 'internal', ARRAY['edited_plan_revision', 'edits_set_aside_revision']),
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
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.omitted_at_confirmation IS DISTINCT FROM OLD.omitted_at_confirmation THEN
    IF current_user <> 'tenant_guard' OR OLD.omitted_at_confirmation
       OR OLD.planned NOT IN ('new', 'fill_in', 'kept')
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = OLD.tenant_id
            AND i.environment = OLD.environment
            AND i.id = OLD.import_id
            AND i.plan_revision = OLD.plan_revision
            AND i.confirmed_at IS NULL) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    -- Compare the complete staged row with just the new flag put back.
    NEW.omitted_at_confirmation := OLD.omitted_at_confirmation;
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;
    NEW.omitted_at_confirmation := true;
    RETURN NEW;
  END IF;

  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.position,
      NEW.file_source_id, NEW.content_key, NEW.household_key, NEW.retention_class)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.position,
      OLD.file_source_id, OLD.content_key, OLD.household_key, OLD.retention_class) THEN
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
$function$;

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
              AND mapped.item ->> 'field' IS NOT NULL
              AND mapped.item ->> 'column' = x.col::text) AS fixable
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
      LEFT JOIN LATERAL pg_catalog.jsonb_array_elements(m.columns) AS mapped(item)
        ON mapped.item ->> 'column' = x.col::text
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
       AND mapped.item ->> 'refused' IS NULL
       AND (mapped.item #>> '{found,doubt}' IS NULL OR mapped.item #> '{rules,override}' IS NOT NULL)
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

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 6;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_sources()
 RETURNS TABLE(source text, place integer, cadence text, classes public.imports_migration_retention_class[], tables text[])
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  VALUES (
    'imports', 1, 'daily',
    ARRAY['import_draft', 'run_staging']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_plan_edit_values', 'imports_migration_plan_edits',
          'imports_migration_held_rows', 'imports_migration_plan_decisions', 'imports_migration_staged_rows',
          'imports_migration_plan_revisions', 'imports_migration_mapping_versions', 'imports_migration_imports']),
  ('uploads', 2, 'daily',
    ARRAY['unfinished_upload', 'import_file']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_uploads']),
  ('plan_edit_values', 3, 'daily',
    ARRAY['plan_edit_cell_values']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_plan_edit_values']);
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.standing_legal_holds(p_tenant_id uuid, p_source text, p_artifact_id uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_import_id uuid := p_artifact_id;
BEGIN
  IF p_source = 'uploads' THEN
    SELECT u.origin_import_id INTO STRICT v_import_id
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.id = p_artifact_id;
  ELSIF p_source NOT IN ('imports', 'plan_edit_values') THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.id
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = private.imports_environment()
     AND (h.scope = 'ministry' OR h.import_id = v_import_id)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_legal_hold_releases AS r
        WHERE r.tenant_id = h.tenant_id
          AND r.environment = h.environment
          AND r.hold_id = h.id);
END;
$function$;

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
                  AND h.import_id = i.id))))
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

CREATE OR REPLACE FUNCTION tenant_guard.sweep_artifact_size(p_tenant_id uuid, p_source text, p_artifact_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
BEGIN
  IF p_source = 'uploads' THEN
    RETURN (SELECT u.received_bytes FROM public.imports_migration_uploads AS u
             WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id);
  END IF;

  IF p_source = 'plan_edit_values' THEN
    RETURN (SELECT coalesce(pg_catalog.sum(pg_catalog.pg_column_size(v.*)), 0)
              FROM public.imports_migration_plan_edit_values AS v
             WHERE v.tenant_id = p_tenant_id AND v.environment = v_environment AND v.import_id = p_artifact_id);
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN coalesce((
    SELECT pg_catalog.sum(z.bytes)
      FROM (
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edits AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edit_values AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_held_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_decisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_staged_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_revisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_mapping_versions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_imports AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.id = p_artifact_id
           AND t.confirmed_at IS NULL
      ) AS z), 0)::bigint;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_sweep_piece(p_tenant_id uuid, p_source text, p_artifact_id uuid, p_limit integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
  v_left integer := p_limit;
  v_gone integer;
BEGIN
  IF p_source = 'uploads' THEN
    RAISE EXCEPTION 'imports: custody has not confirmed that the file is gone' USING ERRCODE = '55000';
  END IF;

  IF p_source NOT IN ('imports', 'plan_edit_values') OR (p_limit > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a known source and a piece size are required' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'plan_edit_values' AND NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
       AND i.id = p_artifact_id AND i.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'imports: the values belong to a draft' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'plan_edit_values' OR EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL) THEN
    DELETE FROM public.imports_migration_plan_edit_values AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edit_values AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;

    IF p_source = 'plan_edit_values' THEN
      RETURN NOT EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS d
                          WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id);
    END IF;

    DELETE FROM public.imports_migration_plan_edits AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edits AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = NULL,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         checking_revision = NULL,
         checking_operation_id = NULL,
         checking_profile_id = NULL,
         checking_actor_id = NULL,
         checking_assignment_id = NULL,
         checking_started_at = NULL,
         checking_stopped = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = v_environment
     AND i.id = p_artifact_id
     AND i.confirmed_at IS NULL
     AND i.mapping_version IS NOT NULL;

  DELETE FROM public.imports_migration_held_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_held_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_decisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_decisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_staged_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_staged_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_revisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_revisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_mapping_versions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_mapping_versions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  IF v_left > 0 THEN
    DELETE FROM public.imports_migration_imports AS t
     WHERE t.tenant_id = p_tenant_id
       AND t.environment = v_environment
       AND t.id = p_artifact_id
       AND t.confirmed_at IS NULL;
  END IF;

  RETURN NOT (
    EXISTS (SELECT FROM public.imports_migration_held_rows AS d
             WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_decisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_staged_rows AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_revisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_mapping_versions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_imports AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.id = p_artifact_id
                  AND d.confirmed_at IS NULL));
END;
$function$;

COMMENT ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) IS
  'The only function that deletes an artifact with a Retention class (AL-2555). tenant_guard grants: DELETE on public.imports_migration_held_rows. tenant_guard grants: DELETE on public.imports_migration_plan_decisions. tenant_guard grants: DELETE on public.imports_migration_staged_rows. tenant_guard grants: DELETE on public.imports_migration_plan_revisions. tenant_guard grants: DELETE on public.imports_migration_mapping_versions. tenant_guard grants: DELETE on public.imports_migration_imports. tenant_guard grants: DELETE on public.imports_migration_plan_edit_values. tenant_guard grants: DELETE on public.imports_migration_plan_edits.';

CREATE OR REPLACE FUNCTION tenant_guard.sweep_answers(p_tenant_id uuid, p_source text, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, answer text, due_at timestamp with time zone, is_new boolean, seen_class public.imports_migration_retention_class)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_state jsonb := private.imports_sweep_state();
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  RETURN QUERY
  SELECT a.artifact_id,
         CASE WHEN n.answer = 'no_longer_due' THEN l.artifact_class ELSE a.artifact_class END,
         n.answer,
         a.due_at,
         n.answer IS NOT NULL AND (
           l.answer IS NULL
           OR n.answer <> l.answer
           OR (n.answer <> 'no_longer_due'
               AND (a.artifact_class, a.due_at, private.imports_deletion_rule_version())
                   IS DISTINCT FROM (l.artifact_class, l.due_at, l.rule_version))),
         a.artifact_class
    FROM tenant_guard.list_sweep_artifacts(p_tenant_id, p_source, p_after, p_limit, p_only) AS a
    LEFT JOIN LATERAL (
      SELECT CASE f.answer WHEN 'partly_deleted' THEN 'to_delete' ELSE f.answer END AS answer,
             f.artifact_class, f.due_at, f.rule_version
        FROM public.imports_migration_sweep_findings AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.environment = private.imports_environment()
         AND f.source = p_source AND f.artifact_id = a.artifact_id
       ORDER BY f.place DESC
       LIMIT 1) AS l ON true
   CROSS JOIN LATERAL (
     SELECT CASE
       WHEN (a.artifact_class IS NOT NULL AND a.due_at <= v_now) IS NOT TRUE THEN
         CASE WHEN l.answer <> 'deleted' THEN 'no_longer_due' END
       WHEN tenant_guard.artifact_is_held(p_tenant_id, p_source, a.artifact_id) IS DISTINCT FROM false THEN 'held'
       WHEN a.kept_because IS NOT NULL THEN a.kept_because
       WHEN (v_state -> 'deleting' ?& a.needed_classes) IS NOT TRUE THEN 'would_delete'
       WHEN (v_state -> 'paused') IS DISTINCT FROM 'false'::jsonb THEN 'paused'
       ELSE 'to_delete'
     END AS answer) AS n
   ORDER BY a.artifact_id;
END;
$function$;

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
    'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up',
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
      SELECT pg_catalog.jsonb_build_object(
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

  IF pg_catalog.jsonb_typeof(p_columns) = 'object'
     AND p_columns -> 'resetEdits' = 'true'::jsonb
     AND pg_catalog.jsonb_typeof(p_columns -> 'columns') = 'array' THEN
    p_columns := p_columns -> 'columns';
    v_columns := p_columns;
    v_sets_aside := true;
  ELSIF EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version = v_import.mapping_version)
      OR EXISTS (
        SELECT FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.plan_revision
           AND p.mapping_version = v_import.mapping_version AND p.content::jsonb ->> 'hasEdits' = 'true') THEN
    RAISE EXCEPTION 'review_existing_edits_first' USING ERRCODE = '22023';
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
    CASE WHEN p_confirmed THEN 'columns_confirmed' ELSE 'header_confirmed' END, v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$function$;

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
  IF p_action = 'undo' AND pg_catalog.jsonb_typeof(p_changes -> 'closed') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'missing_closed_columns' USING ERRCODE = '22023';
  END IF;
  v_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_operation_id, p_action,
      CASE p_action WHEN 'replace' THEN p_changes -> 'request' WHEN 'undo' THEN p_changes - 'closed'
                    ELSE p_changes END)::text, 'UTF8')), 'hex');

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
      LEFT JOIN LATERAL (
        SELECT c.old_value, c.new_value, c.cell_change_digest
          FROM public.imports_migration_plan_edit_values AS c
         WHERE c.tenant_id = e.tenant_id AND c.environment = e.environment AND c.import_id = e.import_id
           AND c.revision = e.revision AND c.row_number = e.row_number AND c.column_number = e.column_number
        OFFSET 0
      ) AS v ON true
     WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
       AND e.import_id = v_import.id AND e.operation_id = p_operation_id AND e.actor_id = v_ctx.actor_id
       AND e.revision = p_expected_revision + 1 AND e.plan_revision = p_plan_revision;
    IF v_changed = 0 OR v_matches IS NOT TRUE THEN RETURN v_stale; END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up', 'changed', v_changed,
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
      LEFT JOIN LATERAL (
        SELECT c.old_value, c.new_value, c.cell_change_digest
          FROM public.imports_migration_plan_edit_values AS c
         WHERE c.tenant_id = e.tenant_id AND c.environment = e.environment AND c.import_id = e.import_id
           AND c.revision = e.revision AND c.row_number = e.row_number AND c.column_number = e.column_number
        OFFSET 0
      ) AS v ON true
     WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
       AND e.import_id = v_import.id AND e.plan_revision = p_plan_revision
       AND e.revision = v_import.revision AND e.actor_id = v_ctx.actor_id AND e.column_number > 0
       AND e.operation_id = (p_changes ->> 'undoOperationId')::uuid AND e.edit_kind IN ('fix', 'replace');
    -- The person may have lost a field since the fix. The whole undo is refused.
    IF EXISTS (SELECT FROM pg_catalog.jsonb_array_elements(v_cells) AS c (cell)
                WHERE p_changes -> 'closed' @> (c.cell -> 'column')) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'column_closed');
    END IF;
  END IF;

  IF v_action IN ('fix', 'replace', 'undo') THEN
    IF pg_catalog.jsonb_typeof(v_cells) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_cells) = 0 THEN
      RETURN v_stale;
    END IF;
    -- The view is read once for each given row (OFFSET 0 keeps it that way),
    -- and nothing joins the given cells to each other: a file of thousands of
    -- problem rows stays proportional to its rows.
    WITH accepted AS MATERIALIZED (
      SELECT g."row" AS row_number, g."column" AS col, g.seen AS old_value, g.value AS new_value
        FROM pg_catalog.jsonb_to_recordset(v_cells) AS g("row" integer, "column" integer, seen text, value text)
       CROSS JOIN LATERAL (
         SELECT r.fixable_cells
           FROM private.import_review_source AS r
          WHERE r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment
            AND r.import_id = v_import.id AND r.plan_revision = p_plan_revision AND r.row_number = g."row"
            AND r.planned = 'needs_fixing'
         OFFSET 0
       ) AS s
       WHERE g.seen <> g.value
         AND EXISTS (SELECT FROM pg_catalog.jsonb_array_elements(s.fixable_cells) AS c(cell)
                      WHERE c.cell ->> 'column' = g."column"::text AND c.cell ->> 'value' = g.seen)
         AND (v_action = 'undo'
              OR (pg_catalog.length(g.value) <= 32767 AND pg_catalog.octet_length(g.value) <= 98301))
    ), whole AS MATERIALIZED (
      SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(v_cells)
             AND pg_catalog.count(DISTINCT (a.row_number, a.col)) = pg_catalog.jsonb_array_length(v_cells) AS is_whole
        FROM accepted AS a
    ), edits AS (
      INSERT INTO public.imports_migration_plan_edits (
        tenant_id, environment, import_id, revision, row_number, column_number, file_id, plan_revision,
        edit_kind, actor_id, operation_id, retention_class)
      SELECT v_import.tenant_id, v_import.environment, v_import.id, v_revision, a.row_number, a.col,
             v_import.file_id, p_plan_revision, v_action, v_ctx.actor_id, p_operation_id, 'run_evidence'
        FROM accepted AS a
       WHERE (SELECT w.is_whole FROM whole AS w)
    )
    INSERT INTO public.imports_migration_plan_edit_values (
      tenant_id, environment, import_id, revision, row_number, column_number, old_value, new_value, cell_change_digest, retention_class)
    SELECT v_import.tenant_id, v_import.environment, v_import.id, v_revision, a.row_number, a.col,
           a.old_value, a.new_value, v_digest, 'plan_edit_cell_values'
      FROM accepted AS a
     WHERE (SELECT w.is_whole FROM whole AS w);
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSIF v_action IN ('exclude', 'excludeGroup', 'restore') THEN
    WITH changed AS (
      UPDATE public.imports_migration_staged_rows AS s
         SET planned = CASE WHEN v_action = 'restore' THEN 'needs_fixing' ELSE 'left_out' END,
             content = CASE WHEN v_action = 'restore'
                            THEN (s.content - 'excluded') || '{"disposition":"needs_correction"}'::jsonb
                            ELSE s.content || '{"disposition":"proposed","excluded":true}'::jsonb END
       WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.import_id = v_import.id AND s.plan_revision = p_plan_revision
         AND CASE v_action
           WHEN 'restore' THEN s.planned = 'left_out' AND s.content ? 'excluded' AND s.row_number = (p_changes ->> 'row')::integer
           WHEN 'exclude' THEN s.planned = 'needs_fixing' AND s.row_number = (p_changes ->> 'row')::integer
           ELSE s.planned = 'needs_fixing' AND s.content -> 'problems' @> pg_catalog.jsonb_build_array(
             pg_catalog.jsonb_build_object('code', p_changes ->> 'problem', 'column', (p_changes ->> 'column')::integer))
         END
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
  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up', 'changed', v_changed,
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
      WITH targets AS (
        SELECT s.row_number, s.content #>> '{correction,key}' AS key,
               x.col, x.source_row, x.revision
          FROM private.import_review_source AS s
         CROSS JOIN LATERAL (
           SELECT DISTINCT ON (a.col) a.col, a.source_row, a.revision
             FROM (
               SELECT d.column_number AS col, d.row_number AS source_row, d.revision
                 FROM public.imports_migration_plan_edits AS d
                WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment
                  AND d.import_id = s.import_id AND d.plan_revision = s.plan_revision
                  AND d.row_number = s.row_number AND d.column_number > 0
               UNION ALL
               SELECT r."column", r."row", r.revision
                 FROM pg_catalog.jsonb_to_recordset(s.content #> '{correction,applied}')
                   AS r("column" integer, "row" integer, revision integer)
               UNION ALL
               SELECT 0, s.row_number, s.plan_revision WHERE s.content ? 'excluded'
             ) AS a ORDER BY a.col, a.revision DESC
         ) AS x
         WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
           AND s.import_id = v_import.id AND s.plan_revision = v_import.reviewed_plan_revision
           AND s.row_number >= p_after_row
           AND (s.row_number, x.col) > (p_after_row, p_after_column)
         ORDER BY s.row_number, x.col LIMIT 1000
      )
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('row', e.row_number, 'column', e.col, 'value', v.new_value,
                 'key', e.key, 'sourceRow', e.source_row, 'revision', e.revision)
               ORDER BY e.row_number, e.col), '[]'::jsonb)
        FROM targets AS e
        LEFT JOIN public.imports_migration_plan_edit_values AS v
          ON v.tenant_id = v_import.tenant_id AND v.environment = v_import.environment
         AND v.import_id = v_import.id AND v.revision = e.revision
         AND v.row_number = e.source_row AND v.column_number = e.col
    ));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_import_cell_edits(uuid, uuid, bigint, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_cell_edits(uuid, uuid, bigint, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_reason_code text, p_problem_code text, p_search text, p_outcome text, p_after_row integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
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

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept'] ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'revision', v_import.revision,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', CASE page.outcome WHEN 'kept' THEN 'kept' ELSE page.planned END,
                 'cells', page.visible_cells,
                 'file_cells', CASE WHEN page.planned IN ('held','left_out') THEN
                     coalesce(page.content -> 'file_cells', page.visible_cells)
                     ELSE page.visible_cells END,
                 'fixable', page.fixable_cells,
                 'found_in', page.found_in,
                 'excluded', page.content ? 'excluded',
                 'problems', page.content -> 'problems',
                 'reason_code', page.reason_code,
                 'record_id', page.record_id,
                 'matched_by', page.matched_by,
                 'match_planned', page.match_planned,
                 'changes', page.changes,
                 'refused_choice', page.refused_choice,
                 'refused_fields', page.refused_fields,
                 'address_from_service', coalesce((page.content ->> 'address_from_service')::boolean, false),
                 'decision', page.decision,
                 'decision_id', last.revision,
                 'decided_by_viewer', last.actor_id = v_ctx.actor_id,
                 'outcome_code', page.outcome_code,
                 'household_rows', CASE WHEN page.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(DISTINCT coalesce(
                                              CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = page.tenant_id
                                        AND h.environment = page.environment
                                        AND h.import_id = page.import_id
                                        AND h.plan_revision = page.plan_revision
                                        AND h.household_key = page.household_key
                                        AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')) END)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          -- The columns that hold the search term, so the caller can leave out
          -- a row that only a column closed to the person matches.
          SELECT s.*, o.outcome, o.reason_code AS outcome_code,
                 CASE WHEN p_search IS NOT NULL THEN (
                   SELECT pg_catalog.jsonb_agg(c.cell -> 'column')
                     FROM pg_catalog.jsonb_array_elements(s.visible_cells) AS c (cell)
                    WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)) END AS found_in
            FROM private.import_review_source AS s
           CROSS JOIN (SELECT t.plain, t.pattern FROM authz.search_term(p_search) AS t OFFSET 0) AS term
            LEFT JOIN public.imports_migration_row_outcomes AS o
              ON o.tenant_id = s.tenant_id
             AND o.environment = s.environment
             AND o.import_id = s.import_id
             AND o.row_number = s.row_number
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE o.outcome WHEN 'kept' THEN 'kept' ELSE s.planned END = p_group))
             AND s.row_number > p_after_row
             AND (p_reason_code IS NULL OR s.reason_code = p_reason_code)
             AND (p_problem_code IS NULL
                  OR s.content -> 'problems' @> pg_catalog.jsonb_build_array(
                       pg_catalog.jsonb_build_object('code', p_problem_code)))
             AND (p_search IS NULL OR EXISTS (
               SELECT FROM pg_catalog.jsonb_array_elements(s.visible_cells) AS c (cell)
                WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)))
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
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
        ) AS last ON true));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_records(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_outcome text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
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

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept'] ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'excluded', r.excluded,
               'address_from_service', r.address_from_service,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT s.record_id, s.reason_code, s.refused_choice, s.content ? 'excluded' AS excluded, f.address_from_service,
                 pg_catalog.count(*) AS found, pg_catalog.max(s.row_number) AS last_row
            FROM private.import_review_source AS s
            LEFT JOIN public.imports_migration_row_outcomes AS o
              ON o.tenant_id = s.tenant_id
             AND o.environment = s.environment
             AND o.import_id = s.import_id
             AND o.row_number = s.row_number
           CROSS JOIN LATERAL (
             SELECT coalesce((s.content ->> 'address_from_service')::boolean, false)
           ) AS f (address_from_service)
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE o.outcome WHEN 'kept' THEN 'kept' ELSE s.planned END = p_group))
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
           GROUP BY s.record_id, s.reason_code, s.refused_choice, f.address_from_service, s.content ? 'excluded'
        ) AS r));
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

CREATE OR REPLACE FUNCTION tenant_guard.record_import_plan_rows(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_rows jsonb)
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

  SELECT p.content::jsonb ->> 'sourceRef' = v_import.file_id::text
         AND old_map.sheet IS NOT DISTINCT FROM current_map.sheet INTO v_same_file
    FROM public.imports_migration_plan_revisions AS p
    JOIN public.imports_migration_mapping_versions AS old_map
      ON old_map.tenant_id = p.tenant_id AND old_map.environment = p.environment
     AND old_map.import_id = p.import_id AND old_map.version = p.mapping_version
    JOIN public.imports_migration_mapping_versions AS current_map
      ON current_map.tenant_id = p.tenant_id AND current_map.environment = p.environment
     AND current_map.import_id = p.import_id AND current_map.version = v_import.mapping_version
   WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
     AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision;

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
              FROM asked AS a WHERE v_same_file IS NOT TRUE) AS q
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
    UNION ALL
    SELECT a.content_key, a.reason_code, a.record_id, a.record_revision, a.fitted,
           a.refused_choice, e.decision, ARRAY[a.row_number], ARRAY[a.row_number]
      FROM asked AS a
      JOIN public.imports_migration_staged_rows AS e
        ON e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
       AND e.import_id = v_import.id AND e.plan_revision = v_import.reviewed_plan_revision
       AND e.row_number = a.row_number AND e.content_key = a.content_key
       AND e.reason_code = a.reason_code AND e.record_id IS NOT DISTINCT FROM a.record_id
       AND e.record_revision IS NOT DISTINCT FROM a.record_revision AND e.fitted_record_ids = a.fitted
     WHERE v_same_file AND e.decision IS NOT NULL AND e.decision IS DISTINCT FROM a.refused_choice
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
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_import_sweep_artifact(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_source text, p_artifact_id uuid, p_piece integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_run public.imports_migration_sweep_runs%ROWTYPE;
  v_found record;
  v_started record;
  v_size bigint;
  v_deleted_at timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_sweep(p_tenant_id, p_dispatch_request_id, p_fencing_token);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome, 'tenant_id', p_tenant_id);
  END IF;

  v_run := v_held.run;

  IF (p_piece BETWEEN 1 AND 1000) IS NOT TRUE OR p_artifact_id IS NULL
     OR NOT EXISTS (SELECT FROM tenant_guard.sweep_sources() AS s
                     WHERE s.source = p_source AND s.cadence = v_run.sweep_cadence) THEN
    RAISE EXCEPTION 'imports: an artifact of this sweep and a piece of at most 1000 rows are required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.imports_migration_imports AS i
    WHERE i.tenant_id = p_tenant_id
      AND i.environment = v_run.environment
      AND i.id = p_artifact_id
      FOR UPDATE OF i;

  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, false);
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('imports_sweep_settings', 0));

  SELECT a.*
    INTO v_found
    FROM tenant_guard.sweep_answers(p_tenant_id, p_source, NULL, 1, p_artifact_id) AS a;

  IF v_found.is_new THEN
    INSERT INTO public.imports_migration_sweep_findings (
      tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
      due_at, retention_class
    )
    VALUES (
      p_tenant_id, v_run.environment, p_artifact_id, v_run.id, p_source, v_found.artifact_class, v_found.answer,
      tenant_guard.sweep_artifact_size(p_tenant_id, p_source, p_artifact_id), private.imports_deletion_rule_version(),
      v_found.due_at, 'run_evidence'
    );
  END IF;

  IF v_found.answer IS DISTINCT FROM 'to_delete' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'tenant_id', p_tenant_id);
  END IF;

  SELECT f.answer, f.size_bytes
    INTO v_started
    FROM public.imports_migration_sweep_findings AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.environment = v_run.environment
     AND f.source = p_source AND f.artifact_id = p_artifact_id
     AND f.answer IN ('partly_deleted', 'no_longer_due')
   ORDER BY f.place DESC
   LIMIT 1;

  v_size := CASE WHEN v_started.answer = 'partly_deleted' THEN v_started.size_bytes
                 ELSE tenant_guard.sweep_artifact_size(p_tenant_id, p_source, p_artifact_id) END;

  IF NOT tenant_guard.delete_sweep_piece(p_tenant_id, p_source, p_artifact_id, p_piece) THEN
    IF v_started.answer IS DISTINCT FROM 'partly_deleted' THEN
      INSERT INTO public.imports_migration_sweep_findings (
        tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
        due_at, retention_class
      )
      VALUES (
        p_tenant_id, v_run.environment, p_artifact_id, v_run.id, p_source, v_found.artifact_class, 'partly_deleted',
        v_size, private.imports_deletion_rule_version(), v_found.due_at, 'run_evidence'
      );
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'more', 'tenant_id', p_tenant_id);
  END IF;

  v_deleted_at := pg_catalog.clock_timestamp();

  INSERT INTO public.imports_migration_deletion_log (
    tenant_id, environment, artifact_id, artifact_retention_class, size_bytes, rule_version, deleted_at,
    verified_at, verification_result, retention_class
  )
  VALUES (
    p_tenant_id, v_run.environment, p_artifact_id, v_found.artifact_class, v_size, private.imports_deletion_rule_version(),
    v_deleted_at, pg_catalog.clock_timestamp(), 'confirmed_absent', 'run_evidence'
  );

  INSERT INTO public.imports_migration_sweep_findings (
    tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
    due_at, retention_class
  )
  VALUES (
    p_tenant_id, v_run.environment, p_artifact_id, v_run.id, p_source, v_found.artifact_class, 'deleted',
    v_size, private.imports_deletion_rule_version(), v_found.due_at, 'run_evidence'
  );

  UPDATE public.imports_migration_sweep_runs AS r
     SET deleted_count = r.deleted_count + 1
   WHERE r.tenant_id = v_run.tenant_id
     AND r.environment = v_run.environment
     AND r.id = v_run.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'deleted', 'tenant_id', p_tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_export_audit(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_action text, p_resource_type text, p_resource_id text, p_details jsonb, p_ip_address text, p_user_agent text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_capability TEXT;
  v_tenant_status TEXT;
  v_member RECORD;
  v_member_found BOOLEAN;
  v_id UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_capability := CASE p_action
    WHEN 'import_rows_downloaded' THEN 'imports.commit'
    WHEN 'crm_export_created' THEN 'admin.reports.view'
    WHEN 'support_report_exported' THEN 'admin.dashboard.access'
    WHEN 'receipt_file_downloaded' THEN 'admin.gifts.manage'
  END;
  IF v_capability IS NULL
     OR pg_catalog.btrim(COALESCE(p_resource_type, '')) = ''
     OR (p_details IS NOT NULL AND pg_catalog.jsonb_typeof(p_details) <> 'object') THEN
    RAISE EXCEPTION 'The export audit entry is not valid.' USING ERRCODE = '22023';
  END IF;

  IF p_action = 'import_rows_downloaded' THEN
    IF (p_resource_type = 'import' AND p_details - ARRAY['rowCount','heldCount','planRevision'] = '{}'::jsonb
        AND p_details ->> 'rowCount' ~ '^[0-9]+$' AND p_details ->> 'heldCount' ~ '^[0-9]+$'
        AND p_details ->> 'planRevision' ~ '^[0-9]+$'
        AND EXISTS (SELECT FROM public.imports_migration_imports AS i
                     WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment()
                       AND i.id = p_resource_id::uuid AND i.kind = 'people_import'
                       AND i.plan_revision = (p_details ->> 'planRevision')::integer)) IS NOT TRUE THEN
      RAISE EXCEPTION 'The import audit entry is not valid.' USING ERRCODE = '22023';
    END IF;
    p_ip_address := NULL;
    p_user_agent := NULL;
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT m.user_id, m.role::TEXT AS role, m.is_active, m.revoked_at
    INTO v_member
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_membership_id
     FOR SHARE;
  v_member_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_member_found
       AND p_actor_user_id IS NOT NULL
       AND v_member.user_id = p_actor_user_id
       AND v_member.is_active
       AND v_member.revoked_at IS NULL
       AND v_member.role = 'staff'
     ) IS NOT TRUE
     OR (v_capability = ANY (authz.assignment_capabilities(p_membership_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'The exporting assignment does not hold the authority this export requires.'
      USING ERRCODE = '42501';
  END IF;

  v_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.audit_logs (
    id, tenant_id, user_id, action, resource_type, resource_id, details,
    ip_address, user_agent
  )
  VALUES (
    v_id,
    p_tenant_id,
    p_actor_user_id,
    p_action,
    p_resource_type,
    p_resource_id,
    COALESCE(p_details, '{}'::JSONB),
    p_ip_address,
    p_user_agent
  );

  RETURN v_id;
END;
$function$;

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

NOTIFY pgrst, 'reload schema';
COMMIT;
