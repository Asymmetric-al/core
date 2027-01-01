-- AL-1141: who reads in the command log that the people of a support assignment changed.
--
-- The command log keeps a receipt of every change to who takes part in a Field Account or may
-- look at it. All signed-in staff of the organization could read which Support Assignment it was
-- for, with the action, the actor and the command ID, also in a Legal Entity they can't reach.
-- read_field_support_people keeps all of that from them.
--
-- 1. authz.caller_support_assignment_ids(): the Support Assignments whose people the signed-in
--    caller may see now, by the rule of read_field_support_people: the right
--    field_accounts.view_assignments and the Legal Entity of the assignment. The IDs are text,
--    as in the log, so a policy can compare them without a cast that could fail.
-- 2. The restrictive policy "support assignment receipts by legal entity" on
--    public.crm_command_logs shows a receipt that names a Support Assignment only to them.
--
-- Every other row of the log stays as visible as it was. The commands read their receipts as
-- tenant_guard and server jobs read the log as service_role; neither is under this policy.
--
-- Locks. CREATE POLICY takes ACCESS EXCLUSIVE on public.crm_command_logs for a change of the
-- catalogue; no row is read or written.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at the new function
-- with 42723 and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('authz.caller_support_assignment_ids()') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1141-expense-command-scope.md.
-- Down: rollback_20270357366856_al1141_people_receipts_in_the_command_log.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION authz.caller_support_assignment_ids()
RETURNS SETOF TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.id::TEXT
    FROM authz.request_assignment() AS a
   CROSS JOIN LATERAL pg_catalog.unnest(authz.assignment_legal_entities(a.membership_id)) AS reached(id)
    JOIN private.field_support_assignments AS s
      ON s.tenant_id = a.tenant_id
     AND s.legal_entity_id = reached.id
   WHERE 'field_accounts.view_assignments' = ANY (authz.assignment_capabilities(a.membership_id));
$$;

COMMENT ON FUNCTION authz.caller_support_assignment_ids() IS
  'The Support Assignments whose people the signed-in caller may see now, for the policy on their receipts in the command log (AL-1141).';

ALTER FUNCTION authz.caller_support_assignment_ids() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.caller_support_assignment_ids()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.caller_support_assignment_ids() TO authenticated;

CREATE POLICY "support assignment receipts by legal entity"
  ON public.crm_command_logs
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      resource_type IS DISTINCT FROM 'field_support_assignment'
      OR resource_id IN (SELECT authz.caller_support_assignment_ids())
    )
  );

COMMIT;
