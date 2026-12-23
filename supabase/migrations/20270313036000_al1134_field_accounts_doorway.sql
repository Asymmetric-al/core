-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1134
-- AL-1134 (Phase 21, P21-02, staff half): staff can read whether Field
-- Accounts has started for their organization's Legal Entity.
--
-- 1. tenant_guard.read_field_accounts_doorway(tenant, entity), with its public
--    wrapper, behind field_accounts.view. It answers not_started, the entity
--    and the time. The status is written here as a constant and not derived:
--    only the Operational Cutover (D17) starts Field Accounts, and Core has no
--    cutover yet. The migration that brings it replaces this function. No
--    gift, fund, person, amount, currency or Accounting record is read.
--    The entity comes from authz.assignment_legal_entities (AL-3581), by the
--    rule private.accounting_legal_entity uses without its started roots:
--    - a named entity the assignment does not hold answers not_found, the same
--      for another organization's, an unknown and a withheld one;
--    - an organization without any entity answers legal_entity_missing;
--    - an assignment that holds none answers not_found;
--    - an assignment that holds more than one, with none named, answers
--      multi_entity_not_ready: the reader picks none of them. A named one that
--      the assignment holds gets its own answer. What the organization has
--      beyond the assignment changes no answer.
-- 2. authz.assignment_capabilities(uuid), replaced whole from
--    20270312005000 with field_accounts.view added to staff_finance and
--    tenant_administration, as packages/auth/capabilities/bundles.ts reads.
--    The right opens the start status only. Every later command and every
--    view of an assignment or account brings its own right (D17, D19).
--
-- No table, no row and no switch is added.
--
-- Recovery. A second run stops at the first CREATE FUNCTION (42723) and
-- changes nothing. This file has committed when this read-only check is true:
--   SELECT to_regprocedure('tenant_guard.read_field_accounts_doorway(uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270313036000_al1134_field_accounts_doorway.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_accounts_doorway(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view');

  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_legal_entity_id IS NOT NULL
     AND (p_legal_entity_id = ANY (v_allowed)) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF NOT EXISTS (
    SELECT FROM public.legal_entities AS le WHERE le.tenant_id = v_ctx.tenant_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'legal_entity_missing');
  ELSIF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF p_legal_entity_id IS NULL AND pg_catalog.cardinality(v_allowed) > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'multi_entity_not_ready');
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'status', 'not_started',
           'legal_entity_id', le.id,
           'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
           'observed_at', pg_catalog.statement_timestamp()
         )
    INTO v_answer
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = COALESCE(p_legal_entity_id, v_allowed[1]);

  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_accounts_doorway(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_accounts_doorway(UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_accounts_doorway(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_accounts_doorway(p_tenant_id, p_legal_entity_id);
$$;

ALTER FUNCTION public.read_field_accounts_doorway(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_accounts_doorway(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_accounts_doorway(UUID, UUID)
  TO authenticated;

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
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'field_accounts.view'),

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
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'field_accounts.view'),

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
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, and AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
