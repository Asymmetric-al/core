-- AL-2671 / FR-130: a staff member or missionary of a suspended organization
-- reads the suspended notice on Core's own address too.
--
-- public.current_user_in_suspended_organization(text), new: whether the
-- signed-in caller holds a live membership of the given role, staff or
-- missionary, in a suspended organization. The answer is true or false. It
-- takes no person and no organization and names neither. It is false without a
-- signed-in caller, for a membership that has ended, for an organization in any
-- other state, for any other role, and while a staff session that the caller
-- needs has ended, as tenant_guard.begin_human_command decides it.
--
-- Mission Control and the missionary workspace ask it on an address that names
-- no organization, and only choose a sentence with the answer. It admits nobody.
-- Donors keep public.current_user_suspended_donor_assignments().
--
-- Locks: none on any table. No row is read or written.
--
-- Recovery. This file runs in one transaction. A second run fails at its
-- CREATE FUNCTION (42723) and changes nothing. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.current_user_in_suspended_organization(text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357361500.
--
-- Grants: docs/security/function-execute-grants/al-2671-suspended-member-notice.md.
-- Down: rollback_20270357361500_al2671_suspended_member_notice.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.current_user_in_suspended_organization(p_role text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM authz.memberships AS m
      JOIN public.tenants AS t ON t.id = m.tenant_id
     WHERE m.user_id = auth.uid()
       AND m.role IN ('staff', 'missionary')
       AND m.role::text = p_role
       AND m.is_active
       AND m.revoked_at IS NULL
       AND t.status = 'suspended'
  ) AND (
    NOT private.staff_session_required(auth.uid(), private.staff_request_session_id())
    OR private.staff_session_is_current(auth.uid(), private.staff_request_session_id())
  );
$function$;

ALTER FUNCTION public.current_user_in_suspended_organization(text) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.current_user_in_suspended_organization(text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.current_user_in_suspended_organization(text)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
