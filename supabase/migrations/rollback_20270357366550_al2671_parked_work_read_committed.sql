-- Down for 20270357366550_al2671_parked_work_read_committed.sql. Restores
-- tenant_guard.resolve_parked_provider_work to its exact prior definition,
-- removing only the READ COMMITTED isolation check. Signature, owner,
-- SECURITY DEFINER, search_path and EXECUTE grants are unchanged. No row
-- changes.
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
  IF length(v_body) - length(replace(v_body, v_new, '')) <> length(v_new) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_new, v_old);
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
