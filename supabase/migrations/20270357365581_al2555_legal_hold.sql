-- LOCK-REVIEWED: issue=AL-2555 the findings of the sweep hold one row for each change of an answer since 20270357365580, which no client can write; the check reads them once
-- AL-2555 (P30-F12, part B). Phase 30: the Legal hold.
--
-- 1. public.imports_migration_legal_holds: one row for each hold, for a whole ministry or for one import.
--    The scope is a rule and not a list, so what is added later is held too. public.imports_migration_legal_hold_releases
--    ends a hold. Both are append-only: a hold is never edited, and nothing but a release ends it. No
--    function reads the review date to decide anything.
-- 2. tenant_guard.sweep_answers, the one deletion guard, now answers held before every other reason.
-- 3. public.imports_migration_storage_holds: each step of the hold on a stored file. The storage service
--    gets its own reference for each one, so removing an old one can't undo a newer one. A reference that was
--    removed can never be applied again: the storage service has to keep to that. A file counts as covered only
--    after the storage service has confirmed it. A file that two imports name is decided once.
-- 4. The purge of the first importer (20270258010000) also stops under a hold on the ministry: its claim and
--    its deletion read it where they read held.
--
-- Asym's legal role has no way in yet: tenant_guard.place_legal_hold_as and release_legal_hold_as know
-- asym_legal, and only tests call them with it until Phase 12 delivers that identity.
--
-- Lock order: dispatch request, chunk lease, sweep run, import, Legal hold, sweep settings, rows of the
-- import. The first importer: batch, Legal hold. A deletion takes the lock of the Legal hold shared; placing,
-- releasing and planning the storage holds take it alone. So a hold that has been placed is seen by every
-- deletion that follows, and a deletion that came first has ended when the hold is answered.
--
-- Grants: the REVOKEs on existing objects remove only this transaction's temporary grants to tenant_guard, CREATE on its schema and EXECUTE on tenant_guard.claim_import_purge and tenant_guard.purge_import_chunk, which their owner needs to replace the bodies. Every role ends with exactly the privileges it had.
--
-- Locks: the new tables have a foreign key to public.tenants, which takes SHARE ROW EXCLUSIVE on it until
-- COMMIT. The new check of the findings takes ACCESS EXCLUSIVE on that table and reads it once; it holds one
-- row for each change of an answer since 20270357365580. Each lock waits at most five seconds. The field
-- policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_legal_holds') IS NOT NULL;
-- Down: rollback_20270357365581_al2555_legal_hold.sql, only while no hold is recorded and no finding says
-- held. After the first one, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_legal_holds (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('ministry', 'import')),
  import_id uuid,
  reason_code text NOT NULL CHECK (reason_code IN ('litigation', 'regulator', 'audit')),
  review_on date NOT NULL CHECK (review_on BETWEEN DATE '2000-01-01' AND DATE '9999-12-31'),
  placed_as text NOT NULL CHECK (placed_as IN ('member', 'asym_legal')),
  placed_by uuid NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, id),
  CONSTRAINT imports_migration_legal_holds_import_check CHECK ((scope = 'import') = (import_id IS NOT NULL))
);

CREATE TABLE public.imports_migration_legal_hold_releases (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  hold_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  reason_code text NOT NULL CHECK (reason_code IN ('matter_ended', 'placed_by_mistake', 'replaced')),
  released_as text NOT NULL CHECK (released_as IN ('member', 'asym_legal')),
  released_by uuid NOT NULL,
  released_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, hold_id),
  CONSTRAINT imports_migration_legal_hold_releases_operation_key UNIQUE (tenant_id, environment, operation_id),
  CONSTRAINT imports_migration_legal_hold_releases_hold_fkey
    FOREIGN KEY (tenant_id, environment, hold_id)
    REFERENCES public.imports_migration_legal_holds (tenant_id, environment, id) ON DELETE RESTRICT
);

CREATE TABLE public.imports_migration_storage_holds (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('wanted', 'applied', 'released', 'removed')),
  file_id uuid NOT NULL,
  import_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, id, step)
);

CREATE INDEX imports_migration_storage_holds_file_idx
  ON public.imports_migration_storage_holds (tenant_id, environment, file_id);

COMMENT ON TABLE public.imports_migration_legal_holds IS
  'One row for each Legal hold of a ministry (AL-2555). It carries no name and no free text. tenant_guard grants: SELECT, INSERT on public.imports_migration_legal_holds';
ALTER TABLE public.imports_migration_legal_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_legal_holds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_legal_holds
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_legal_holds TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_legal_holds
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_legal_holds_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_legal_holds
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_legal_holds
  ENABLE ALWAYS TRIGGER imports_migration_legal_holds_no_mutate;
CREATE TRIGGER imports_migration_legal_holds_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_legal_holds
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_legal_holds
  ENABLE ALWAYS TRIGGER imports_migration_legal_holds_no_truncate;

COMMENT ON TABLE public.imports_migration_legal_hold_releases IS
  'The release that ended a Legal hold (AL-2555). tenant_guard grants: SELECT, INSERT on public.imports_migration_legal_hold_releases';
ALTER TABLE public.imports_migration_legal_hold_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_legal_hold_releases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_legal_hold_releases
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_legal_hold_releases TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_legal_hold_releases
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_legal_hold_releases_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_legal_hold_releases
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_legal_hold_releases
  ENABLE ALWAYS TRIGGER imports_migration_legal_hold_releases_no_mutate;
CREATE TRIGGER imports_migration_legal_hold_releases_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_legal_hold_releases
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_legal_hold_releases
  ENABLE ALWAYS TRIGGER imports_migration_legal_hold_releases_no_truncate;

COMMENT ON TABLE public.imports_migration_storage_holds IS
  'The steps of the hold on each stored file under a Legal hold (AL-2555). tenant_guard grants: SELECT, INSERT on public.imports_migration_storage_holds';
ALTER TABLE public.imports_migration_storage_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_storage_holds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_storage_holds
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_storage_holds TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_storage_holds
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_storage_holds_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_storage_holds
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_storage_holds
  ENABLE ALWAYS TRIGGER imports_migration_storage_holds_no_mutate;
CREATE TRIGGER imports_migration_storage_holds_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_storage_holds
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_storage_holds
  ENABLE ALWAYS TRIGGER imports_migration_storage_holds_no_truncate;

ALTER TABLE public.imports_migration_sweep_findings
  DROP CONSTRAINT imports_migration_sweep_findings_answer_check,
  ADD CONSTRAINT imports_migration_sweep_findings_answer_check CHECK (answer IN (
    'would_delete', 'to_delete', 'partly_deleted', 'paused', 'held', 'in_use', 'waiting_for_review',
    'no_longer_due', 'deleted'));

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_' || field.record_type, field.field_key, surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM (
    SELECT 'legal_holds', pg_catalog.unnest(ARRAY[
      'tenant_id', 'environment', 'id', 'scope', 'import_id', 'reason_code', 'review_on', 'placed_as', 'placed_by',
      'placed_at', 'retention_class'])
    UNION ALL
    SELECT 'legal_hold_releases', pg_catalog.unnest(ARRAY[
      'tenant_id', 'environment', 'hold_id', 'operation_id', 'reason_code', 'released_as', 'released_by',
      'released_at', 'retention_class'])
    UNION ALL
    SELECT 'storage_holds', pg_catalog.unnest(ARRAY[
      'tenant_id', 'environment', 'id', 'step', 'file_id', 'import_id', 'recorded_at', 'retention_class'])
  ) AS field (record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.lock_legal_holds(
  p_tenant_id uuid,
  p_alone boolean
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_alone THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('imports_legal_hold:' || p_tenant_id::text, 0));
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('imports_legal_hold:' || p_tenant_id::text, 0));
  END IF;
END;
$$;

ALTER FUNCTION tenant_guard.lock_legal_holds(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_legal_holds(uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_legal_holds(uuid, boolean) TO tenant_guard;

-- The holds that stand over one artifact. An artifact of the source imports belongs to the import whose ID
-- it has. A new source needs its own branch here.
CREATE FUNCTION tenant_guard.standing_legal_holds(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid
)
RETURNS SETOF uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.id
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = private.imports_environment()
     AND (h.scope = 'ministry' OR h.import_id = p_artifact_id)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_legal_hold_releases AS r
        WHERE r.tenant_id = h.tenant_id
          AND r.environment = h.environment
          AND r.hold_id = h.id);
END;
$$;

ALTER FUNCTION tenant_guard.standing_legal_holds(uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.standing_legal_holds(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.standing_legal_holds(uuid, text, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.artifact_is_held(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN EXISTS (SELECT FROM tenant_guard.standing_legal_holds(p_tenant_id, p_source, p_artifact_id));
END;
$$;

ALTER FUNCTION tenant_guard.artifact_is_held(uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.artifact_is_held(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.artifact_is_held(uuid, text, uuid) TO tenant_guard;

-- For the first importer, whose batches are no import of Phase 30: only a hold on the ministry covers them.
CREATE FUNCTION tenant_guard.ministry_is_held(
  p_tenant_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, false);

  RETURN EXISTS (
    SELECT FROM public.imports_migration_legal_holds AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.scope = 'ministry'
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_legal_hold_releases AS r
          WHERE r.tenant_id = h.tenant_id
            AND r.environment = h.environment
            AND r.hold_id = h.id));
END;
$$;

ALTER FUNCTION tenant_guard.ministry_is_held(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.ministry_is_held(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.ministry_is_held(uuid) TO tenant_guard;

-- Each stored file of the ministry's imports. A later table that holds a file in custody adds its own files here.
CREATE FUNCTION tenant_guard.import_stored_files(
  p_tenant_id uuid
)
RETURNS TABLE (file_id uuid, import_id uuid)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.file_id, i.id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.file_id IS NOT NULL
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_deletion_log AS d
        WHERE d.tenant_id = i.tenant_id
          AND d.environment = i.environment
          AND d.artifact_id = i.file_id);
$$;

ALTER FUNCTION tenant_guard.import_stored_files(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_stored_files(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_stored_files(uuid) TO tenant_guard;

-- The storage hold on a file that has not been given up. There is at most one, because only
-- tenant_guard.plan_import_storage_holds starts and gives up one, with the lock of the Legal hold alone.
CREATE FUNCTION tenant_guard.open_storage_hold(
  p_tenant_id uuid,
  p_file_id uuid
)
RETURNS TABLE (id uuid, is_applied boolean)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT w.id,
         EXISTS (
           SELECT FROM public.imports_migration_storage_holds AS a
            WHERE a.tenant_id = w.tenant_id
              AND a.environment = w.environment
              AND a.id = w.id
              AND a.step = 'applied')
    FROM public.imports_migration_storage_holds AS w
   WHERE w.tenant_id = p_tenant_id
     AND w.environment = private.imports_environment()
     AND w.file_id = p_file_id
     AND w.step = 'wanted'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_storage_holds AS r
        WHERE r.tenant_id = w.tenant_id
          AND r.environment = w.environment
          AND r.id = w.id
          AND r.step = 'released');
$$;

ALTER FUNCTION tenant_guard.open_storage_hold(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.open_storage_hold(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_storage_hold(uuid, uuid) TO tenant_guard;

-- What a person may see of the holds: identifiers, scopes, reasons, classes with counts, and dates. A member
-- who placed or released one is named by the ID of their sign-in, a person of Asym is not. A released hold
-- covers nothing, so its counts are empty. A file that two imports name counts once.
CREATE FUNCTION tenant_guard.describe_legal_holds(
  p_tenant_id uuid,
  p_only uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN (
    WITH artifacts AS MATERIALIZED (
      SELECT s.source, a.artifact_id, a.artifact_class
        FROM tenant_guard.sweep_sources() AS s
       CROSS JOIN LATERAL tenant_guard.list_sweep_artifacts(p_tenant_id, s.source, NULL, NULL, NULL) AS a
       WHERE a.artifact_class IS NOT NULL
    ), classes AS (
      SELECT c.hold_id, pg_catalog.jsonb_object_agg(c.artifact_class, c.artifacts) AS counts
        FROM (
          SELECT s.hold_id, a.artifact_class, pg_catalog.count(*) AS artifacts
            FROM artifacts AS a
           CROSS JOIN LATERAL tenant_guard.standing_legal_holds(p_tenant_id, a.source, a.artifact_id) AS s (hold_id)
           GROUP BY s.hold_id, a.artifact_class
        ) AS c
       GROUP BY c.hold_id
    ), deletions AS (
      SELECT s.hold_id,
             pg_catalog.count(*) FILTER (WHERE f.is_deleted) AS deleted,
             pg_catalog.count(*) FILTER (WHERE NOT f.is_deleted) AS partly_deleted
        FROM (
          SELECT g.source, g.artifact_id, pg_catalog.bool_or(g.answer = 'deleted') AS is_deleted
            FROM public.imports_migration_sweep_findings AS g
           WHERE g.tenant_id = p_tenant_id
             AND g.environment = private.imports_environment()
             AND g.answer IN ('deleted', 'partly_deleted')
           GROUP BY g.source, g.artifact_id
        ) AS f
       CROSS JOIN LATERAL tenant_guard.standing_legal_holds(p_tenant_id, f.source, f.artifact_id) AS s (hold_id)
       GROUP BY s.hold_id
    ), files AS (
      SELECT s.hold_id,
             pg_catalog.count(DISTINCT f.file_id) AS stored,
             pg_catalog.count(DISTINCT f.file_id) FILTER (WHERE o.is_applied IS NOT TRUE) AS pending
        FROM tenant_guard.import_stored_files(p_tenant_id) AS f
       CROSS JOIN LATERAL tenant_guard.standing_legal_holds(p_tenant_id, 'imports', f.import_id) AS s (hold_id)
        LEFT JOIN LATERAL tenant_guard.open_storage_hold(p_tenant_id, f.file_id) AS o ON true
       GROUP BY s.hold_id
    )
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'id', h.id,
             'scope', h.scope,
             'import_id', h.import_id,
             'reason', h.reason_code,
             'review_on', h.review_on,
             'placed_as', h.placed_as,
             'placed_by', CASE WHEN h.placed_as = 'member' THEN h.placed_by END,
             'placed_at', h.placed_at,
             'released', CASE WHEN r.hold_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
               'reason', r.reason_code, 'released_as', r.released_as,
               'released_by', CASE WHEN r.released_as = 'member' THEN r.released_by END,
               'released_at', r.released_at) END,
             'classes', coalesce(c.counts, '{}'::jsonb),
             'already_deleted', coalesce(d.deleted, 0),
             'partly_deleted', coalesce(d.partly_deleted, 0),
             'files', coalesce(f.stored, 0),
             'files_pending', coalesce(f.pending, 0)) ORDER BY h.placed_at, h.id), '[]'::jsonb)
      FROM public.imports_migration_legal_holds AS h
      LEFT JOIN public.imports_migration_legal_hold_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.environment = h.environment
       AND r.hold_id = h.id
      LEFT JOIN classes AS c ON c.hold_id = h.id
      LEFT JOIN deletions AS d ON d.hold_id = h.id
      LEFT JOIN files AS f ON f.hold_id = h.id
     WHERE h.tenant_id = p_tenant_id
       AND h.environment = private.imports_environment()
       AND (p_only IS NULL OR h.id = p_only));
END;
$$;

ALTER FUNCTION tenant_guard.describe_legal_holds(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.describe_legal_holds(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.describe_legal_holds(uuid, uuid) TO tenant_guard;

-- Places a hold for a person whose authority the caller has proved. It decides nothing about who may.
CREATE FUNCTION tenant_guard.place_legal_hold_as(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_scope text,
  p_import_id uuid,
  p_reason text,
  p_review_on date,
  p_placed_as text,
  p_placed_by uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text := private.imports_environment();
  v_hold public.imports_migration_legal_holds%ROWTYPE;
  v_request_id uuid;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_operation_id IS NULL OR p_scope IS NULL OR p_reason IS NULL OR p_review_on IS NULL
     OR (p_scope = 'import') <> (p_import_id IS NOT NULL) THEN
    RAISE EXCEPTION 'imports: a scope, a reason and a review date are required' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, true);

  SELECT h.*
    INTO v_hold
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = v_environment
     AND h.id = p_operation_id;

  IF FOUND THEN
    IF (v_hold.scope, v_hold.import_id, v_hold.reason_code, v_hold.review_on, v_hold.placed_as, v_hold.placed_by)
       IS DISTINCT FROM (p_scope, p_import_id, p_reason, p_review_on, p_placed_as, p_placed_by) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.idempotency_key = 'workflow-chunk/import_legal_hold/' || p_operation_id::text || '/1/1'
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'tenant_id', p_tenant_id, 'request_id', v_request_id,
      'hold', tenant_guard.describe_legal_holds(p_tenant_id, p_operation_id) -> 0);
  END IF;

  IF p_review_on <= (pg_catalog.clock_timestamp() AT TIME ZONE private.imports_ministry_time_zone(p_tenant_id))::date THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_date_passed');
  END IF;

  IF p_scope = 'import' AND NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = v_environment
       AND i.id = p_import_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', CASE WHEN EXISTS (
      SELECT FROM public.imports_migration_deletion_log AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.environment = v_environment
         AND d.artifact_id = p_import_id
         AND d.artifact_retention_class = 'import_draft') THEN 'import_deleted' ELSE 'import_not_found' END);
  END IF;

  INSERT INTO public.imports_migration_legal_holds (
    tenant_id, environment, id, scope, import_id, reason_code, review_on, placed_as, placed_by, retention_class
  )
  VALUES (
    p_tenant_id, v_environment, p_operation_id, p_scope, p_import_id, p_reason, p_review_on, p_placed_as,
    p_placed_by, 'run_evidence'
  );

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    p_tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_legal_hold', p_operation_id::text,
    'workflow-chunk/import_legal_hold/' || p_operation_id::text || '/1/1', '{"planRevision": 1, "chunk": 1}'::jsonb
  )
  RETURNING id INTO v_request_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'tenant_id', p_tenant_id, 'request_id', v_request_id,
    'hold', tenant_guard.describe_legal_holds(p_tenant_id, p_operation_id) -> 0);
END;
$$;

ALTER FUNCTION tenant_guard.place_legal_hold_as(uuid, uuid, text, uuid, text, date, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.place_legal_hold_as(uuid, uuid, text, uuid, text, date, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.place_legal_hold_as(uuid, uuid, text, uuid, text, date, text, uuid) TO tenant_guard;

-- Releases a hold for a person whose authority the caller has proved. Asym can't release a hold of the
-- ministry, and the ministry can't release one of Asym.
CREATE FUNCTION tenant_guard.release_legal_hold_as(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_hold_id uuid,
  p_reason text,
  p_released_as text,
  p_released_by uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text := private.imports_environment();
  v_hold public.imports_migration_legal_holds%ROWTYPE;
  v_release public.imports_migration_legal_hold_releases%ROWTYPE;
  v_request_id uuid;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_operation_id IS NULL OR p_reason IS NULL THEN
    RAISE EXCEPTION 'imports: a reason is required' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, true);

  SELECT h.*
    INTO v_hold
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = v_environment
     AND h.id = p_hold_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'hold_not_found');
  END IF;

  IF v_hold.placed_as IS DISTINCT FROM p_released_as THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'placed_by_others');
  END IF;

  SELECT r.*
    INTO v_release
    FROM public.imports_migration_legal_hold_releases AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.environment = v_environment
     AND r.hold_id = p_hold_id;

  IF FOUND THEN
    IF (v_release.operation_id, v_release.reason_code, v_release.released_by)
       IS DISTINCT FROM (p_operation_id, p_reason, p_released_by) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.idempotency_key = 'workflow-chunk/import_legal_hold/' || p_hold_id::text || '/2/1'
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'tenant_id', p_tenant_id, 'request_id', v_request_id,
      'hold', tenant_guard.describe_legal_holds(p_tenant_id, p_hold_id) -> 0);
  END IF;

  INSERT INTO public.imports_migration_legal_hold_releases (
    tenant_id, environment, hold_id, operation_id, reason_code, released_as, released_by, retention_class
  )
  VALUES (
    p_tenant_id, v_environment, p_hold_id, p_operation_id, p_reason, p_released_as, p_released_by, 'run_evidence'
  );

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    p_tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_legal_hold', p_hold_id::text,
    'workflow-chunk/import_legal_hold/' || p_hold_id::text || '/2/1', '{"planRevision": 2, "chunk": 1}'::jsonb
  )
  RETURNING id INTO v_request_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'tenant_id', p_tenant_id, 'request_id', v_request_id,
    'hold', tenant_guard.describe_legal_holds(p_tenant_id, p_hold_id) -> 0);
END;
$$;

ALTER FUNCTION tenant_guard.release_legal_hold_as(uuid, uuid, uuid, text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.release_legal_hold_as(uuid, uuid, uuid, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.release_legal_hold_as(uuid, uuid, uuid, text, text, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_storage_hold_job(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT r.*
    INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  IF (v_request.workflow_name = 'workflows/chunk.requested'
      AND v_request.subject_type IN ('import_sweep', 'import_legal_hold')) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the request is no work on storage holds' USING ERRCODE = '22023';
  END IF;

  SELECT l.*
    INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer
     FOR UPDATE OF l;

  IF (v_lease.dispatch_request_id = p_dispatch_request_id
      AND v_lease.fencing_token = p_fencing_token
      AND v_lease.status = 'leased'
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;
END;
$$;

ALTER FUNCTION tenant_guard.hold_storage_hold_job(uuid, uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_storage_hold_job(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_storage_hold_job(uuid, uuid, bigint) TO tenant_guard;

-- The three functions of the sweep below are those of 20270357365580 with the hold added.
CREATE OR REPLACE FUNCTION tenant_guard.sweep_answers(
  p_tenant_id uuid,
  p_source text,
  p_after uuid,
  p_limit integer,
  p_only uuid
)
RETURNS TABLE (artifact_id uuid, artifact_class public.imports_migration_retention_class, answer text, due_at timestamptz, is_new boolean, seen_class public.imports_migration_retention_class)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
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
         AND f.artifact_id = a.artifact_id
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
$$;

-- The three functions of the first importer's purge are those of 20270258010000 with the hold on the ministry
-- added. The claim refuses with a code of its own, so that the wrapper passes over the whole ministry: its
-- batches would come first every time and leave no try for the others. The view of the due batches does not
-- read the hold, because it runs as its owner and a table of Phase 30 is read only inside the entered tenant.
-- So public.report_import_purge() still names the batches of a ministry under a hold.
CREATE OR REPLACE FUNCTION public.claim_import_purge()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_batch_id UUID;
  v_tenant_id UUID;
  v_claim JSONB;
  v_passed UUID[];
  v_held UUID[];
BEGIN
  IF (SELECT m.deletes FROM tenant_guard.import_purge_mode AS m) IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  v_passed := ARRAY[]::UUID[];
  v_held := ARRAY[]::UUID[];

  WHILE pg_catalog.cardinality(v_passed) < 10 LOOP
    SELECT d.id
      INTO v_batch_id
      FROM tenant_guard.import_purge_due AS d
     WHERE d.id <> ALL (v_passed)
       AND d.tenant_id <> ALL (v_held)
     ORDER BY d.tenant_tried_at ASC NULLS FIRST,
              d.purge_tried_at ASC NULLS FIRST,
              d.purge_at ASC,
              d.id ASC
     LIMIT 1;

    IF v_batch_id IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT b.tenant_id
      INTO v_tenant_id
      FROM tenant_guard.import_batch_anchors AS b
     WHERE b.id = v_batch_id;

    IF v_tenant_id IS NULL THEN
      RETURN NULL;
    END IF;

    BEGIN
      v_claim := tenant_guard.claim_import_purge(v_tenant_id, v_batch_id);

      IF v_claim IS NULL THEN
        RAISE EXCEPTION 'import_purge_passed' USING ERRCODE = 'P2671';
      END IF;

      RETURN v_claim;
    EXCEPTION
      WHEN SQLSTATE 'P2671' THEN
        v_passed := v_passed || v_batch_id;
      WHEN SQLSTATE 'P2555' THEN
        v_held := v_held || v_tenant_id;
    END;
  END LOOP;

  RETURN NULL;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.report_import_sweep_page(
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
  v_run public.imports_migration_sweep_runs%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_source text;
  v_last uuid;
  v_seen integer;
  v_due integer;
  v_kept integer;
  v_due_ids uuid[];
  v_classes public.imports_migration_retention_class[];
  v_delete jsonb;
  v_first boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_sweep(p_tenant_id, p_dispatch_request_id, p_fencing_token);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome, 'tenant_id', p_tenant_id);
  END IF;

  v_run := v_held.run;
  v_lease := v_held.lease;
  v_first := v_lease.chunk_key > v_run.chunk;
  v_delete := '[]'::jsonb;

  IF v_lease.chunk_key NOT BETWEEN v_run.chunk AND v_run.chunk + 1 THEN
    RAISE EXCEPTION 'imports: the page is not the next one of this run' USING ERRCODE = '22023';
  END IF;

  IF v_first THEN
    v_run.failed_count := v_run.failed_count
      + tenant_guard.count_undeleted_artifacts(p_tenant_id, v_run.due_artifact_ids);
    v_run.due_artifact_ids := '{}';
    v_run.from_place := v_run.to_place;
    v_run.from_artifact_id := v_run.to_artifact_id;
  END IF;

  SELECT s.source
    INTO v_source
    FROM tenant_guard.sweep_sources() AS s
   WHERE s.cadence = v_run.sweep_cadence
     AND s.place = v_run.from_place;

  IF FOUND THEN
    WITH answers AS MATERIALIZED (
      SELECT a.*
        FROM tenant_guard.sweep_answers(
               p_tenant_id, v_source, v_run.from_artifact_id, v_lease.chunk_size, NULL) AS a
       WHERE v_first
      UNION ALL
      SELECT a.*
        FROM pg_catalog.unnest(v_run.due_artifact_ids) AS d (artifact_id)
       CROSS JOIN LATERAL tenant_guard.sweep_answers(p_tenant_id, v_source, NULL, 1, d.artifact_id) AS a
       WHERE NOT v_first
    ), written AS (
      INSERT INTO public.imports_migration_sweep_findings (
        tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
        due_at, retention_class
      )
      SELECT p_tenant_id, v_run.environment, a.artifact_id, v_run.id, v_source, a.artifact_class, a.answer,
             tenant_guard.sweep_artifact_size(p_tenant_id, v_source, a.artifact_id), private.imports_deletion_rule_version(),
             a.due_at, 'run_evidence'
        FROM answers AS a
       WHERE a.is_new
    )
    SELECT pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE a.answer IN ('would_delete', 'to_delete', 'paused')),
           pg_catalog.count(*) FILTER (WHERE a.answer IN ('held', 'in_use', 'waiting_for_review')),
           (pg_catalog.array_agg(a.artifact_id ORDER BY a.artifact_id DESC))[1],
           coalesce(pg_catalog.array_agg(a.artifact_id ORDER BY a.artifact_id)
             FILTER (WHERE a.answer IN ('would_delete', 'to_delete', 'paused')), '{}'),
           pg_catalog.array_agg(DISTINCT a.seen_class) FILTER (WHERE a.seen_class IS NOT NULL),
           coalesce(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('source', v_source, 'artifact_id', a.artifact_id)
             ORDER BY a.artifact_id) FILTER (WHERE a.answer = 'to_delete'), '[]'::jsonb)
      INTO v_seen, v_due, v_kept, v_last, v_due_ids, v_classes, v_delete
      FROM answers AS a;

    IF v_first THEN
      v_run.seen_count := v_run.seen_count + v_seen;
      v_run.due_count := v_run.due_count + v_due;
      v_run.kept_count := v_run.kept_count + v_kept;
      v_run.due_artifact_ids := v_due_ids;
      v_run.seen_classes := ARRAY(
        SELECT DISTINCT c.seen_class FROM pg_catalog.unnest(v_run.seen_classes || v_classes) AS c (seen_class));

      IF v_seen = v_lease.chunk_size THEN
        v_run.to_place := v_run.from_place;
        v_run.to_artifact_id := v_last;
      ELSE
        SELECT coalesce(pg_catalog.min(s.place), 2147483647)
          INTO v_run.to_place
          FROM tenant_guard.sweep_sources() AS s
         WHERE s.cadence = v_run.sweep_cadence
           AND s.place > v_run.from_place;

        v_run.to_artifact_id := NULL;
      END IF;
    END IF;
  END IF;

  UPDATE public.imports_migration_sweep_runs AS r
     SET chunk = v_lease.chunk_key,
         from_place = v_run.from_place,
         from_artifact_id = v_run.from_artifact_id,
         to_place = v_run.to_place,
         to_artifact_id = v_run.to_artifact_id,
         due_artifact_ids = v_run.due_artifact_ids,
         seen_classes = v_run.seen_classes,
         seen_count = v_run.seen_count,
         due_count = v_run.due_count,
         kept_count = v_run.kept_count,
         failed_count = v_run.failed_count
   WHERE r.tenant_id = v_run.tenant_id
     AND r.environment = v_run.environment
     AND r.id = v_run.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'reported',
    'tenant_id', p_tenant_id,
    'seen', v_run.seen_count,
    'due', v_run.due_count,
    'kept', v_run.kept_count,
    'delete', v_delete,
    'last_page', v_run.to_place = 2147483647);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_import_sweep_artifact(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_source text,
  p_artifact_id uuid,
  p_piece integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
     AND f.artifact_id = p_artifact_id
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
$$;

GRANT EXECUTE ON FUNCTION tenant_guard.claim_import_purge(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.purge_import_chunk(uuid, uuid, bigint, text) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.claim_import_purge(
  p_tenant_id UUID,
  p_batch_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch private.import_batches%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_attempt BIGINT;
  v_lease_until TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id
     FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_batch.purged_at IS NOT NULL
     OR v_batch.held
     OR NOT (
       v_batch.state IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
       OR (v_batch.state = 'paused' AND v_batch.phase = 'validate')
     )
     OR v_batch.purge_at IS NULL
     OR v_batch.purge_at > v_now
     OR (v_batch.lease_until IS NOT NULL AND v_batch.lease_until > v_now)
     OR (
       v_batch.purge_problem IS NOT NULL
       AND v_batch.purge_tried_at IS NOT NULL
       AND v_batch.purge_tried_at > v_now - INTERVAL '1 hour'
     ) THEN
    RETURN NULL;
  END IF;

  IF tenant_guard.ministry_is_held(p_tenant_id) THEN
    RAISE EXCEPTION 'import_purge_ministry_held' USING ERRCODE = 'P2555';
  END IF;

  v_attempt := v_batch.attempt + 1;
  v_lease_until := v_now + INTERVAL '60 seconds';

  UPDATE private.import_batches AS b
     SET state = CASE WHEN b.state IN ('uploading', 'ready', 'paused') THEN 'rejected' ELSE b.state END,
         phase = NULL,
         problem = CASE WHEN b.state IN ('uploading', 'ready', 'paused') THEN 'expired' ELSE b.problem END,
         attempt = v_attempt,
         lease_until = v_lease_until,
         next_at = v_lease_until,
         purge_tried_at = v_now
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  RETURN pg_catalog.jsonb_build_object(
    'batch_id', v_batch.id,
    'phase', 'purge',
    'attempt', v_attempt,
    'byte_offset', v_batch.byte_offset,
    'object_key', v_batch.object_key,
    'cursor', v_batch.cursor
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.purge_import_chunk(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_attempt BIGINT,
  p_problem TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch private.import_batches%ROWTYPE;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL
     OR p_attempt IS NULL
     OR (p_problem IS NOT NULL AND p_problem !~ '^[a-z0-9_]{1,64}$') THEN
    RAISE EXCEPTION 'Invalid purge_import_chunk arguments' USING ERRCODE = '22023';
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_batch.attempt IS DISTINCT FROM p_attempt
     OR v_batch.lease_until IS NULL
     OR v_batch.lease_until <= v_now
     OR v_batch.purged_at IS NOT NULL
     OR v_batch.held
     OR tenant_guard.ministry_is_held(p_tenant_id)
     OR v_batch.state NOT IN ('rejected', 'committed', 'reversed', 'stopped')
     OR v_batch.purge_at IS NULL
     OR v_batch.purge_at > v_now THEN
    RAISE EXCEPTION 'Import chunk lease is stale or expired' USING ERRCODE = '40001';
  END IF;

  IF p_problem IS NOT NULL THEN
    UPDATE private.import_batches AS b
       SET purge_problem = p_problem,
           lease_until = NULL,
           next_at = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    RETURN pg_catalog.jsonb_build_object(
      'state', v_batch.state,
      'cursor', v_batch.cursor,
      'problem', p_problem
    );
  END IF;

  DELETE FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no IN (
       SELECT s.row_no
         FROM private.import_rows AS s
        WHERE s.tenant_id = p_tenant_id
          AND s.batch_id = p_batch_id
        ORDER BY s.row_no ASC
        LIMIT 1000
     );

  IF EXISTS (
    SELECT 1
      FROM private.import_rows AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.batch_id = p_batch_id
  ) THEN
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           next_at = NULL,
           purge_problem = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;
  ELSE
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           next_at = NULL,
           purge_problem = NULL,
           purged_at = v_now
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'import.purged',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'state', v_batch.state,
        'problem', v_batch.problem,
        'purge_at', v_batch.purge_at,
        'purged_at', v_now
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', v_batch.state,
    'cursor', v_batch.cursor,
    'problem', v_batch.problem
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION tenant_guard.claim_import_purge(uuid, uuid) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION tenant_guard.purge_import_chunk(uuid, uuid, bigint, text) FROM tenant_guard;

CREATE FUNCTION tenant_guard.place_import_legal_hold(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_scope text,
  p_import_id uuid,
  p_reason text,
  p_review_on date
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
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  RETURN tenant_guard.place_legal_hold_as(
    v_ctx.tenant_id, p_operation_id, p_scope, p_import_id, p_reason, p_review_on, 'member', v_ctx.actor_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.place_import_legal_hold(uuid, uuid, text, uuid, text, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.place_import_legal_hold(uuid, uuid, text, uuid, text, date) TO authenticated;

CREATE FUNCTION tenant_guard.release_import_legal_hold(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_hold_id uuid,
  p_reason text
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
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  RETURN tenant_guard.release_legal_hold_as(
    v_ctx.tenant_id, p_operation_id, p_hold_id, p_reason, 'member', v_ctx.actor_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.release_import_legal_hold(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.release_import_legal_hold(uuid, uuid, uuid, text) TO authenticated;

CREATE FUNCTION tenant_guard.list_import_legal_holds(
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
    'outcome', 'found', 'tenant_id', v_ctx.tenant_id,
    'holds', tenant_guard.describe_legal_holds(v_ctx.tenant_id, NULL));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.list_import_legal_holds(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.list_import_legal_holds(uuid) TO authenticated;

-- What the storage service still has to do for one page of the ministry's files, decided now. Two imports can
-- name one file: it is decided once, and it is held while a hold covers any of them. A file that a hold covers
-- and the storage service has not confirmed comes back on every call. A file in the deletion log gets no hold,
-- but a hold that is being taken off is finished.
CREATE FUNCTION tenant_guard.plan_import_storage_holds(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_offset integer,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_environment text;
  v_file record;
  v_id uuid;
  v_seen integer;
  v_work jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.hold_storage_hold_job(p_tenant_id, p_dispatch_request_id, p_fencing_token);

  IF (p_offset >= 0 AND p_limit BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a place and a page of at most 100 files are required' USING ERRCODE = '22023';
  END IF;

  v_environment := private.imports_environment();
  v_seen := 0;
  v_work := '[]'::jsonb;
  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, true);

  FOR v_file IN
    WITH named AS MATERIALIZED (
      SELECT s.file_id, s.import_id
        FROM tenant_guard.import_stored_files(p_tenant_id) AS s
      UNION
      SELECT w.file_id, w.import_id
        FROM public.imports_migration_storage_holds AS w
       WHERE w.tenant_id = p_tenant_id
         AND w.environment = v_environment
         AND w.step = 'wanted'
    ), page AS (
      SELECT DISTINCT n.file_id
        FROM named AS n
       ORDER BY n.file_id
      OFFSET p_offset
       LIMIT p_limit
    ), decided AS (
      SELECT n.file_id,
             pg_catalog.bool_or(a.is_held) AS is_held,
             (pg_catalog.array_agg(n.import_id ORDER BY a.is_held DESC, n.import_id))[1] AS import_id
        FROM page AS p
        JOIN named AS n ON n.file_id = p.file_id
       CROSS JOIN LATERAL (
         SELECT tenant_guard.artifact_is_held(p_tenant_id, 'imports', n.import_id) AS is_held) AS a
       GROUP BY n.file_id
    )
    SELECT d.file_id, d.import_id, d.is_held, o.id AS open_id, o.is_applied,
           EXISTS (
             SELECT FROM public.imports_migration_deletion_log AS g
              WHERE g.tenant_id = p_tenant_id
                AND g.environment = v_environment
                AND g.artifact_id = d.file_id) AS is_deleted
      FROM decided AS d
      LEFT JOIN LATERAL tenant_guard.open_storage_hold(p_tenant_id, d.file_id) AS o ON true
     ORDER BY d.file_id
  LOOP
    v_seen := v_seen + 1;

    IF v_file.is_held AND NOT v_file.is_deleted AND v_file.is_applied IS NOT TRUE THEN
      v_id := v_file.open_id;

      IF v_id IS NULL THEN
        v_id := pg_catalog.gen_random_uuid();

        INSERT INTO public.imports_migration_storage_holds (
          tenant_id, environment, id, step, file_id, import_id, retention_class
        )
        VALUES (p_tenant_id, v_environment, v_id, 'wanted', v_file.file_id, v_file.import_id, 'run_evidence');
      END IF;

      v_work := v_work || pg_catalog.jsonb_build_object('id', v_id, 'file_id', v_file.file_id, 'action', 'apply');
    ELSIF NOT v_file.is_held AND v_file.open_id IS NOT NULL THEN
      INSERT INTO public.imports_migration_storage_holds (
        tenant_id, environment, id, step, file_id, import_id, retention_class
      )
      VALUES (
        p_tenant_id, v_environment, v_file.open_id, 'released', v_file.file_id, v_file.import_id, 'run_evidence'
      );
    END IF;

    SELECT v_work || coalesce(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', r.id, 'file_id', r.file_id, 'action', 'remove') ORDER BY r.id),
             '[]'::jsonb)
      INTO v_work
      FROM public.imports_migration_storage_holds AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.environment = v_environment
       AND r.file_id = v_file.file_id
       AND r.step = 'released'
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_storage_holds AS d
          WHERE d.tenant_id = r.tenant_id
            AND d.environment = r.environment
            AND d.id = r.id
            AND d.step = 'removed');
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'planned', 'tenant_id', p_tenant_id, 'work', v_work, 'last_page', v_seen < p_limit);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.plan_import_storage_holds(uuid, uuid, bigint, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.plan_import_storage_holds(uuid, uuid, bigint, integer, integer) TO service_role;

-- The storage service has confirmed a step. It answers released when the hold was given up in the meantime:
-- then the worker takes it off the file again. A removal is written only an hour after the release: a request
-- to apply the hold that is still under way can arrive after the first removal, so the next sweep asks again.
CREATE FUNCTION tenant_guard.record_import_storage_hold(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_storage_hold_id uuid,
  p_step text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wanted public.imports_migration_storage_holds%ROWTYPE;
  v_released_at timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.hold_storage_hold_job(p_tenant_id, p_dispatch_request_id, p_fencing_token);
  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, false);

  SELECT w.*
    INTO v_wanted
    FROM public.imports_migration_storage_holds AS w
   WHERE w.tenant_id = p_tenant_id
     AND w.environment = private.imports_environment()
     AND w.id = p_storage_hold_id
     AND w.step = 'wanted';

  SELECT r.recorded_at
    INTO v_released_at
    FROM public.imports_migration_storage_holds AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.environment = v_wanted.environment
     AND r.id = v_wanted.id
     AND r.step = 'released';

  IF v_wanted.id IS NULL OR (p_step = 'applied' OR (p_step = 'removed' AND v_released_at IS NOT NULL)) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the step does not follow for this storage hold' USING ERRCODE = '22023';
  END IF;

  IF p_step = 'applied' OR v_released_at <= pg_catalog.clock_timestamp() - interval '1 hour' THEN
    INSERT INTO public.imports_migration_storage_holds (
      tenant_id, environment, id, step, file_id, import_id, retention_class
    )
    VALUES (
      p_tenant_id, v_wanted.environment, v_wanted.id, p_step, v_wanted.file_id, v_wanted.import_id, 'run_evidence'
    )
    ON CONFLICT (tenant_id, environment, id, step) DO NOTHING;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN p_step = 'applied' AND v_released_at IS NOT NULL THEN 'released' ELSE 'recorded' END,
    'tenant_id', p_tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_import_storage_hold(uuid, uuid, bigint, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_import_storage_hold(uuid, uuid, bigint, uuid, text) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.place_import_legal_hold(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_scope text,
  p_import_id uuid,
  p_reason text,
  p_review_on date
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.place_import_legal_hold(p_tenant_id, p_operation_id, p_scope, p_import_id, p_reason, p_review_on);
$$;

ALTER FUNCTION public.place_import_legal_hold(uuid, uuid, text, uuid, text, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.place_import_legal_hold(uuid, uuid, text, uuid, text, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.place_import_legal_hold(uuid, uuid, text, uuid, text, date) TO authenticated;

CREATE FUNCTION public.release_import_legal_hold(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_hold_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.release_import_legal_hold(p_tenant_id, p_operation_id, p_hold_id, p_reason);
$$;

ALTER FUNCTION public.release_import_legal_hold(uuid, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_import_legal_hold(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_import_legal_hold(uuid, uuid, uuid, text) TO authenticated;

CREATE FUNCTION public.list_import_legal_holds(
  p_tenant_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.list_import_legal_holds(p_tenant_id);
$$;

ALTER FUNCTION public.list_import_legal_holds(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_import_legal_holds(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_import_legal_holds(uuid) TO authenticated;

CREATE FUNCTION public.plan_import_storage_holds(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_offset integer,
  p_limit integer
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

  RETURN tenant_guard.plan_import_storage_holds(v_tenant, p_dispatch_request_id, p_fencing_token, p_offset, p_limit);
END;
$$;

ALTER FUNCTION public.plan_import_storage_holds(uuid, bigint, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.plan_import_storage_holds(uuid, bigint, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.plan_import_storage_holds(uuid, bigint, integer, integer) TO service_role;

CREATE FUNCTION public.record_import_storage_hold(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_storage_hold_id uuid,
  p_step text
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

  RETURN tenant_guard.record_import_storage_hold(v_tenant, p_dispatch_request_id, p_fencing_token, p_storage_hold_id, p_step);
END;
$$;

ALTER FUNCTION public.record_import_storage_hold(uuid, bigint, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_import_storage_hold(uuid, bigint, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_import_storage_hold(uuid, bigint, uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
