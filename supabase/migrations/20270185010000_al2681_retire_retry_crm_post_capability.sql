-- EXPAND-EXCEPTION: The revoke restates existing exclusions. PUBLIC, anon, authenticated and service_role lack EXECUTE on authz.assignment_capabilities(uuid) on develop, and the same transaction restates the tenant_guard grant, the function's only caller. issue=AL-2681
-- AL-2681: retire the contributions.retry_crm_post capability.
-- Twenty CRM is retired (ADR-0001), and no Twenty posting, repost or
-- synchronization action is queued (contribution-operations spec). The only
-- actions that asked for this capability, retry_staged_gift and crm_repost,
-- are refused before any write, and a
-- stored batch of either is closed without claiming its items, behind
-- contributions.apply_corrections, which the same finance staff and tenant
-- administrators hold. No tenant_guard command, policy or view names the
-- capability (a fresh replay's catalog), so it authorizes nothing.
--
-- Expand-only, and no row changes: capabilities are derived from
-- authz.memberships, not stored. It replaces authz.assignment_capabilities(uuid)
-- whole, without the two rows that gave staff_finance and contribution_admin
-- contributions.retry_crm_post, as packages/auth/capabilities/bundles.ts now
-- reads. Every mark is restated from the catalog of a fresh replay: LANGUAGE
-- sql, STABLE, PARALLEL SAFE, SECURITY INVOKER, search_path ''; owner
-- postgres; EXECUTE for postgres and tenant_guard alone. The authz SECURITY
-- DEFINER count stays 13. The comment drops its stale eve.manage clause.
--
-- Locks: the function's catalog row only; no table is touched.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Check begins
-- SELECT
--   (SELECT count(*) FROM pg_proc p
--     WHERE strpos(p.prosrc, 'contributions.retry_crm_post') > 0) AS retry_crm_post_bodies,
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'authz' AND p.prosecdef) AS authz_definers,
--   (SELECT p.proacl::text FROM pg_proc p
--     WHERE p.oid = 'authz.assignment_capabilities(uuid)'::regprocedure) AS acl;
-- -- Expected: 0, 13, {postgres=X/postgres,tenant_guard=X/postgres}.
-- Check ends
--
-- Down restores the predecessor: the body
-- 20270145010000_al2910_eve_operator_only.sql wrote and the comment
-- 20261224010000_eve_retention_human_commands.sql wrote, with the same marks,
-- owner and grants.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
--  RETURNS text[]
--  LANGUAGE sql
--  STABLE
--  PARALLEL SAFE
--  SECURITY INVOKER
--  SET search_path TO ''
-- AS $function$
--   WITH assignment AS (
--     SELECT m.role, m.staff_role, m.is_tenant_admin
--       FROM authz.memberships AS m
--      WHERE m.id = p_assignment_id
--        AND m.is_active
--        AND m.revoked_at IS NULL
--   ),
--   subject (key) AS (
--     SELECT CASE a.role
--              WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
--              ELSE 'member:' || a.role::TEXT
--            END
--       FROM assignment AS a
--     UNION ALL
--     SELECT 'tenant_admin'
--       FROM assignment AS a
--      WHERE a.is_tenant_admin
--   ),
--   -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
--   subject_bundle (subject, bundle) AS (
--     VALUES
--       ('staff:finance', 'staff_base'),
--       ('staff:finance', 'staff_finance'),
--       ('staff:mobilizer', 'staff_base'),
--       ('staff:mobilizer', 'staff_mobilizer'),
--       ('staff:development', 'staff_base'),
--       ('staff:development', 'staff_development'),
--       ('staff:hr', 'staff_base'),
--       ('staff:hr', 'staff_hr'),
--       ('staff:member_care', 'staff_base'),
--       ('staff:member_care', 'staff_member_care'),
--       ('tenant_admin', 'staff_base'),
--       ('tenant_admin', 'contribution_admin'),
--       ('tenant_admin', 'permissions_proposer'),
--       ('tenant_admin', 'tenant_administration'),
--       ('member:missionary', 'missionary_partners')
--   ),
--   -- CAPABILITY_BUNDLES, for the bundles a subject holds.
--   bundle_capability (bundle, capability) AS (
--     VALUES
--       ('staff_base', 'admin.dashboard.access'),
--       ('staff_base', 'admin.crm.manage'),
--       ('staff_base', 'admin.gifts.manage'),
--       ('staff_base', 'admin.reports.view'),
--
--       ('staff_finance', 'web_studio.edit'),
--       ('staff_finance', 'updates.review'),
--       ('staff_finance', 'contributions.view_detail'),
--       ('staff_finance', 'contributions.request_corrections'),
--       ('staff_finance', 'contributions.manage_table_preferences'),
--       ('staff_finance', 'contributions.apply_corrections'),
--       ('staff_finance', 'contributions.manage_receipts'),
--       ('staff_finance', 'contributions.retry_crm_post'),
--
--       ('staff_mobilizer', 'web_studio.edit'),
--       ('staff_mobilizer', 'updates.review'),
--       ('staff_mobilizer', 'contributions.view_detail'),
--       ('staff_mobilizer', 'contributions.request_corrections'),
--       ('staff_mobilizer', 'contributions.manage_table_preferences'),
--
--       ('staff_development', 'web_studio.edit'),
--       ('staff_development', 'updates.review'),
--       ('staff_development', 'contributions.view_detail'),
--       ('staff_development', 'contributions.request_corrections'),
--       ('staff_development', 'contributions.manage_table_preferences'),
--       ('staff_development', 'web_studio.publish'),
--
--       ('staff_hr', 'web_studio.edit'),
--       ('staff_hr', 'updates.review'),
--       ('staff_hr', 'contributions.view_detail'),
--       ('staff_hr', 'contributions.request_corrections'),
--       ('staff_hr', 'contributions.manage_table_preferences'),
--
--       ('staff_member_care', 'web_studio.edit'),
--       ('staff_member_care', 'updates.review'),
--       ('staff_member_care', 'contributions.view_detail'),
--       ('staff_member_care', 'contributions.request_corrections'),
--       ('staff_member_care', 'contributions.manage_table_preferences'),
--       ('staff_member_care', 'care.access'),
--
--       ('contribution_admin', 'contributions.view_detail'),
--       ('contribution_admin', 'contributions.request_corrections'),
--       ('contribution_admin', 'contributions.manage_table_preferences'),
--       ('contribution_admin', 'contributions.apply_corrections'),
--       ('contribution_admin', 'contributions.manage_receipts'),
--       ('contribution_admin', 'contributions.retry_crm_post'),
--       ('contribution_admin', 'contributions.approve_corrections'),
--       ('contribution_admin', 'contributions.run_refunds'),
--       ('contribution_admin', 'contributions.use_provider_actions'),
--       ('contribution_admin', 'contributions.manage_settings'),
--       ('contribution_admin', 'crm.gift_history.manage_view_defaults'),
--
--       ('permissions_proposer', 'permissions.view'),
--       ('permissions_proposer', 'permissions.propose_widening'),
--
--       ('tenant_administration', 'people.manage_members'),
--       ('tenant_administration', 'people.erase'),
--       ('tenant_administration', 'sites.manage'),
--       ('tenant_administration', 'payments.manage_account'),
--       ('tenant_administration', 'web_studio.publish'),
--       ('tenant_administration', 'safety.restrict_publication'),
--       ('tenant_administration', 'imports.commit'),
--
--       ('missionary_partners', 'partners.add')
--   )
--   SELECT COALESCE(
--            pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
--            ARRAY[]::TEXT[]
--          )
--     FROM subject AS s
--     JOIN subject_bundle AS sb ON sb.subject = s.key
--     JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
-- $function$;
--
-- COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
--   'The capabilities one live membership row holds: its sub-role or member bundle '
--   'and, with the flag, the tenant-administrator grant. Mirrors '
--   'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
--   'partners.add; AL-2681 adds eve.manage to the tenant-administrator grant).';
--
-- ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
--   FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;
-- COMMIT;
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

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
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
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
      ('member:missionary', 'missionary_partners')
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

      ('missionary_partners', 'partners.add')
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
  'contributions.retry_crm_post).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
