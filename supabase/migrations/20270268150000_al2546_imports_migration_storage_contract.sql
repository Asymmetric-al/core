-- AL-2546 (P30-F02). The Phase 30 storage contract. Nothing writes here yet.
--
-- Phase 30 table prefix: imports_migration_
--
-- Every table of the Phase 30 imports domain is in public and starts with this
-- prefix, the name of its module, packages/api/src/admin/imports-migration.
-- The harness in tests/unit/acceptance/issue-2546 finds the tables by it and
-- checks each one:
--   * tenant_id and environment are required, and the primary key starts with
--     tenant_id. A key to another Phase 30 table carries both columns.
--   * environment is 'production' or 'preview', as on
--     public.site_domain_verification_attempts. It is not the test or live mode
--     of a payment account, which Core calls livemode.
--   * row security is enabled and forced, with the policy
--     tenant_guard_isolation and no deny-by-default exception.
--   * retention_class is required, has no default and is of the type below.
--   * it is a plain table. An update that moves a row to another partition
--     fires no AFTER UPDATE trigger, so the state guard would not see it.
--   * a column named state, status or stage is protected by
--     private.imports_migration_forward_only().
--   * PUBLIC, anon, authenticated and service_role hold nothing. tenant_guard
--     holds what a comment declares, in the form
--     "tenant_guard grants: SELECT, INSERT on public.<table>": the comment of
--     the table or of a function. Only a function can declare DELETE.
--   * a function that reads or writes one follows one of the two lanes of
--     docs/security/tenant-guard.md. A human entry point opens with
--     tenant_guard.begin_human_command, for authenticated only. A worker entry
--     point opens with tenant_guard.enter, for service_role only, and its
--     public wrapper takes the ID of a stored row, never a tenant. The
--     catalogue gate judges both.
-- A table without a tenant needs a reviewed entry in the harness's list.
--
-- This file adds:
--   1. public.imports_migration_retention_class: the eight classes of decision
--      19 of the Phase 30 specification, and run_evidence (decision 18).
--      The values follow the order of that decision's table. superseded_export
--      is its second row: practice and superseded exports, backfill inputs, the
--      switch-off export and kept-list returns.
--   2. private.imports_migration_forward_only(): the state guard. A table
--      declares its rule in the trigger: the state column, then
--      {"states": [in order], "forward": ["a>b"], "terminal": ["b"],
--       "exceptions": ["b>a"]}. Any other move is refused for every role.
--   3. public.imports_migration_deletion_log: one row for each deletion the
--      Retention sweep verified, and one only for each artifact and class, so
--      a retry can use ON CONFLICT DO NOTHING. A deletion that is not verified
--      has no row. It has no column for a name or a value. Its
--      rows are fixed by private.refuse_posted_fact_mutation(), which Core
--      already has.
--
-- Expand only. The first import (AL-2686) keeps its five private.import_*
-- tables; this file does not touch them.
--
-- Locks: the foreign key takes SHARE ROW EXCLUSIVE on public.tenants until
-- COMMIT, without a scan, because the referencing table is new and empty. The
-- field policy insert takes ROW EXCLUSIVE. Each lock waits at most five seconds.
--
-- Running the file again changes nothing.
--
-- EXPAND-EXCEPTION: The revokes set the first grants of a table this file creates. IF NOT EXISTS, which lets the file run again, hides that from the check. issue=AL-2546
--
-- Recovery. This file has committed when this read-only check is true (false,
-- never an error, before it has):
-- Check begins
-- SELECT to_regtype('public.imports_migration_retention_class') IS NOT NULL
--   AND to_regprocedure('private.imports_migration_forward_only()') IS NOT NULL
--   AND EXISTS (SELECT FROM pg_catalog.pg_class
--                WHERE oid = to_regclass('public.imports_migration_deletion_log')
--                  AND relrowsecurity AND relforcerowsecurity);
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270268150000.
--
-- Down: rollback_20270268150000_al2546_imports_migration_storage_contract.sql,
-- only while the deletion log is empty and no later table uses the contract.
-- After the first row, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $type$
BEGIN
  IF to_regtype('public.imports_migration_retention_class') IS NULL THEN
    CREATE TYPE public.imports_migration_retention_class AS ENUM (
      'final_export',
      'superseded_export',
      'run_staging',
      'unfinished_upload',
      'import_draft',
      'import_file',
      'reversal_prior_values',
      'plan_edit_cell_values',
      'run_evidence'
    );
  END IF;
END;
$type$;

CREATE OR REPLACE FUNCTION private.imports_migration_forward_only()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_column text := TG_ARGV[0];
  v_rule jsonb := TG_ARGV[1]::jsonb;
  v_from text := to_jsonb(OLD) ->> v_column;
  v_to text := to_jsonb(NEW) ->> v_column;
  v_move text := v_from || '>' || v_to;
BEGIN
  IF v_from = v_to THEN
    RETURN NULL;
  END IF;

  IF v_rule -> 'states' ? v_from
    AND v_rule -> 'states' ? v_to
    AND NOT v_rule -> 'terminal' ? v_from
    AND (
      v_rule -> 'forward' ? v_move
      OR coalesce(v_rule -> 'exceptions' ? v_move, false)
    )
  THEN
    RETURN NULL;
  END IF;

  RAISE EXCEPTION 'imports_migration_state_move_refused'
    USING ERRCODE = '23514',
          DETAIL = format('%I.%I does not declare the move of %I from %L to %L.', TG_TABLE_SCHEMA, TG_TABLE_NAME, v_column, v_from, v_to);
END;
$$;

REVOKE ALL ON FUNCTION private.imports_migration_forward_only()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TABLE IF NOT EXISTS public.imports_migration_deletion_log (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  artifact_id uuid NOT NULL,
  artifact_retention_class public.imports_migration_retention_class NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  rule_version integer NOT NULL CHECK (rule_version > 0),
  deleted_at timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  verification_result text NOT NULL
    CHECK (verification_result = 'confirmed_absent'),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, environment, id),
  CONSTRAINT imports_migration_deletion_log_times_check CHECK (verified_at >= deleted_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS imports_migration_deletion_log_artifact_idx
  ON public.imports_migration_deletion_log (tenant_id, environment, artifact_id, artifact_retention_class);

COMMENT ON TABLE public.imports_migration_deletion_log IS
  'One row for each Phase 30 deletion the Retention sweep verified (AL-2546). tenant_guard grants: SELECT, INSERT on public.imports_migration_deletion_log';

ALTER TABLE public.imports_migration_deletion_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_deletion_log FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.imports_migration_deletion_log
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_deletion_log TO tenant_guard;

DROP POLICY IF EXISTS tenant_guard_isolation ON public.imports_migration_deletion_log;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_deletion_log
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE OR REPLACE TRIGGER imports_migration_deletion_log_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_deletion_log
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_deletion_log
  ENABLE ALWAYS TRIGGER imports_migration_deletion_log_no_mutate;

CREATE OR REPLACE TRIGGER imports_migration_deletion_log_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_deletion_log
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_deletion_log
  ENABLE ALWAYS TRIGGER imports_migration_deletion_log_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_deletion_log', field_key, surface, false, false, false, 'internal'
  FROM unnest(ARRAY[
    'tenant_id', 'environment', 'id', 'artifact_id', 'artifact_retention_class', 'size_bytes',
    'rule_version', 'deleted_at', 'verified_at', 'verification_result', 'retention_class', 'recorded_at'
  ]) AS field (field_key)
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
