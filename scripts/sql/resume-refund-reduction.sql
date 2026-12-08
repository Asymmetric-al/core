-- Resume the four service-role entrypoints paused by the refund-event rollback.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL ROLE tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_deferred_refund(uuid,uuid),
 tenant_guard.reduce_deferred_refund(uuid,uuid,integer) TO service_role;
RESET ROLE;
GRANT EXECUTE ON FUNCTION public.claim_deferred_refund(uuid),
 public.reduce_deferred_refund(uuid,integer) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
