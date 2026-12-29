-- AL-2671 FR-121. tenant_guard.resolve_parked_provider_work closes a
-- payment_contradiction case and then calls
-- private.date_adopted_gift_from_success to date an adopted gift when no other
-- contradiction remains open. That check relies on each statement seeing
-- commits made while the transaction waited on locks, which holds at
-- READ COMMITTED and not at REPEATABLE READ or SERIALIZABLE.
--
-- This migration adds the standard isolation-level check right after
-- tenant_guard.begin_human_command, refusing any level other than
-- READ COMMITTED with SQLSTATE 25001 (read_committed_required) before any lock
-- or table write. Every application path already runs at READ COMMITTED.
--
-- Signature, owner (tenant_guard), SECURITY DEFINER, search_path and EXECUTE
-- grants are unchanged. No row changes and no table is locked: function DDL
-- locks catalog objects only. The running release calls the command with the
-- same arguments and receives the same answers, so apps and database can ship
-- in either order.
--
-- Recovery. This file runs in one transaction. A second run fails with
-- "Unexpected definition of ..." and changes nothing. This read-only check is
-- true only once this file has committed:
-- Check begins
-- SELECT EXISTS (
--   SELECT 1
--     FROM pg_catalog.pg_proc
--    WHERE oid = pg_catalog.to_regprocedure(
--            'tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)')
--      AND pg_catalog.strpos(prosrc, 'read_committed_required') > 0
-- ) AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
--
-- Grants: docs/security/function-execute-grants/al-2671-fr121-parked-work-read-committed.md.
-- Down: the matching rollback_ file of the same name.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_target CONSTANT regprocedure :=
    'tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure;
  v_old CONSTANT text :=
$old$ ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.use_provider_actions');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
$old$;
  v_new CONSTANT text :=
$new$ ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.use_provider_actions');
 IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
   RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
 END IF;
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
$new$;
  v_body text := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_old, v_new);
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
