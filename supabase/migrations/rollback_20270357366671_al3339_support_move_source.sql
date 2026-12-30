-- Roll back the dialog and API first. Keep all committed moves and audit
-- records, and the original five-argument command used by older clients.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT);

DO $moves$
DECLARE
  target regprocedure;
  definition text;
  prior constant text := 'AND a.id = v_conv.assignee_agent_id;';
  revised constant text := $check$AND a.id = v_conv.assignee_agent_id
       AND EXISTS (
         SELECT 1
           FROM authz.memberships AS m
          WHERE m.tenant_id = a.tenant_id AND m.user_id = a.user_id
            AND m.role = 'staff' AND m.is_active AND m.revoked_at IS NULL
          FOR SHARE OF m
       );$check$;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'tenant_guard.support_move_conversation(uuid,text,text,text,boolean)'::regprocedure,
    'tenant_guard.support_bulk_move_conversations(uuid,text[],text,text,boolean)'::regprocedure,
    'tenant_guard.support_retry_bulk_move(uuid,uuid,boolean)'::regprocedure
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, revised)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected assignee check in %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, revised, prior);
  END LOOP;
END;
$moves$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
