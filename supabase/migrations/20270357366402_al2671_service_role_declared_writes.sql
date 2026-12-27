-- EXPAND-EXCEPTION: revokes from service_role only the writes that the six tables' own migrations never granted; no build, job, script or function of the running release uses them as that role issue=AL-2671
-- AL-2671 (FR-195): service_role holds on six tables the writes their own
-- migrations granted it, and no others.
--
-- Each of these tables names service_role's grant when it is created:
--   contribution_refund_attempts      SELECT, INSERT, UPDATE  (20260710170000)
--   eve_model_policies                SELECT                  (20260718005737)
--   eve_model_budget_overrides        SELECT                  (20260718005737)
--   eve_shared_context_claims         SELECT, INSERT          (20260718070400)
--   eve_shared_context_conflicts      SELECT, INSERT          (20260718070400)
--   eve_shared_context_resolutions    SELECT, INSERT          (20260718070400)
-- Hosted Supabase's default privileges had already given service_role every
-- write on them (scripts/sql/hosted-default-privileges.sql), and a GRANT takes
-- nothing away. So a hosted database held more than the migrations and the
-- rule tests of issue 2674 say, while the plain replay did not. This file
-- revokes the difference. On a plain replay it changes nothing.
--
-- Decision D-111 (service_role keeps the platform's default privileges until
-- WP4's exit) stands for every other table and for the default privileges
-- themselves, which this file does not touch.
--
-- Unchanged: the tables' owner, tenant_guard's grants, the functions that
-- write these tables as their owner, and foreign-key actions, which run as the
-- owner of the table they change. No row is read or written.
--
-- Recovery. A second run does not fail and changes nothing more. This file has
-- committed when this read-only check is true. It is also true on a plain
-- replay before this file, where there is nothing to revoke:
--   SELECT NOT EXISTS (
--     SELECT 1
--       FROM (VALUES
--         ('contribution_refund_attempts', 'DELETE'),
--         ('eve_model_policies', 'INSERT, UPDATE, DELETE'),
--         ('eve_model_budget_overrides', 'INSERT, UPDATE, DELETE'),
--         ('eve_shared_context_claims', 'UPDATE, DELETE'),
--         ('eve_shared_context_conflicts', 'UPDATE, DELETE'),
--         ('eve_shared_context_resolutions', 'UPDATE, DELETE')
--       ) AS undeclared (name, writes)
--      WHERE has_table_privilege('service_role', 'public.' || name, writes)
--   ) AS committed;
--
-- Down: rollback_20270357366402_al2671_service_role_declared_writes.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE DELETE ON TABLE public.contribution_refund_attempts FROM service_role;

REVOKE INSERT, UPDATE, DELETE ON TABLE
  public.eve_model_policies,
  public.eve_model_budget_overrides
FROM service_role;

REVOKE UPDATE, DELETE ON TABLE
  public.eve_shared_context_claims,
  public.eve_shared_context_conflicts,
  public.eve_shared_context_resolutions
FROM service_role;

COMMIT;
