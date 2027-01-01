-- Rollback of 20270357366850_al1184_expense_claims.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the
-- newest applied and after the application that calls these functions is
-- rolled back. It refuses once a person has saved an expense, and for a role
-- that row security would keep from seeing one.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF pg_catalog.to_regclass('private.expense_decisions') IS NOT NULL
     OR COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'previous_submission') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.read_own_expenses(uuid,uuid,boolean)')), FALSE)
     OR pg_catalog.to_regprocedure('private.own_expense_is_readable(uuid,uuid,uuid,bigint)') IS NOT NULL
     OR pg_catalog.to_regclass('private.reimbursement_packages') IS NOT NULL
     OR COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'private.field_command_reused(') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)')), FALSE)
     OR pg_catalog.to_regprocedure('authz.caller_support_assignment_ids()') IS NOT NULL
     OR pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857, 20270357366856, 20270357366855, 20270357366854, 20270357366853, 20270357366852 and 20270357366851 first.';
  END IF;
END;
$order$;

SET LOCAL row_security = off;

LOCK TABLE private.expense_claims IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.expense_claims) THEN
    RAISE EXCEPTION 'The expense tables hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
SET LOCAL row_security = on;

DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = pg_catalog.to_regprocedure('authz.assignment_capabilities(uuid)')
       AND pg_catalog.md5(p.prosrc) = '1c33095515d654e17779d67043f5c30d'
       AND p.proowner = 'postgres'::pg_catalog.regrole
       AND pg_catalog.cardinality(p.proacl) = 2
       AND p.proacl @> ARRAY['postgres=X/postgres', 'tenant_guard=X/postgres']::pg_catalog.aclitem[]
  ) THEN
    RAISE EXCEPTION 'Unexpected definition, owner or grants for authz.assignment_capabilities(uuid)';
  END IF;
END
$check$;

DROP FUNCTION public.read_submitted_expenses(UUID, UUID);
DROP FUNCTION public.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION public.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION public.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID);
DROP FUNCTION public.read_own_expenses(UUID, UUID, BOOLEAN);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_submitted_expenses(UUID, UUID);
DROP FUNCTION tenant_guard.close_expense_draft(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.submit_expense_claim(UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.save_expense_claim(UUID, UUID, BIGINT, UUID, DATE, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, UUID, UUID);
DROP FUNCTION tenant_guard.read_own_expenses(UUID, UUID, BOOLEAN);
RESET ROLE;
DROP FUNCTION private.expense_decision(UUID, UUID, BIGINT);
DROP FUNCTION private.expense_claim_end(UUID, UUID);
DROP FUNCTION private.expense_claimant_assignments(UUID, UUID);
DROP TABLE private.expense_draft_closures;
DROP TABLE private.expense_submissions;
DROP TABLE private.expense_claim_items;
DROP TABLE private.expense_claim_versions;
DROP TABLE private.expense_claims;
DROP FUNCTION private.check_expense_claim_items();

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners and missionary_support.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners'),
      ('member:missionary', 'missionary_support')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'contributions.approve_corrections'),
      ('staff_finance', 'contributions.run_refunds'),
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'accounting.adjust_closed_periods'),
      ('staff_finance', 'accounting.release'),
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),
      ('staff_finance', 'field_accounts.manage_people'),
      ('staff_finance', 'field_accounts.manage_publication'),
      ('staff_finance', 'expenses.manage_program'),
      ('staff_finance', 'expenses.activate_program'),
      ('staff_finance', 'expenses.assign_reviewer'),
      ('staff_finance', 'expenses.cancel_program'),
      ('staff_finance', 'expenses.review'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'accounting.view'),
      ('tenant_administration', 'accounting.manage_setup'),
      ('tenant_administration', 'accounting.confirm_policy'),
      ('tenant_administration', 'accounting.adjust_closed_periods'),
      ('tenant_administration', 'accounting.open_closed_periods'),
      ('tenant_administration', 'accounting.release'),
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'workspace_resources.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

      ('missionary_partners', 'partners.add'),

      ('missionary_support', 'field_accounts.view_own')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2910 leaves eve.manage with no holder; AL-2681 retires '
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, AL-1136 adds '
  'field_accounts.view_assignments and field_accounts.manage_assignments to the '
  'same two, AL-2145 adds workspace_resources.manage to tenant administrators, '
  'AL-3702 adds accounting.adjust_closed_periods to finance staff and '
  'tenant administrators and accounting.open_closed_periods to tenant '
  'administrators, AL-1063 adds accounting.release to finance staff and '
  'tenant administrators, and AL-1137 adds field_accounts.manage_people to '
  'finance staff and field_accounts.view_own to missionaries). AL-2983 adds contributions.run_refunds and '
  'contributions.approve_corrections to the starter Finance role. AL-1184 adds '
  'expenses.manage_program, expenses.activate_program, expenses.assign_reviewer, '
  'expenses.cancel_program and expenses.review to finance staff. AL-1161 adds '
  'field_accounts.manage_publication to finance staff.';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
