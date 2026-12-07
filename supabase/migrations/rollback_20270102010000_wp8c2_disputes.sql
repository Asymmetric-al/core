-- Pause dispute processing. Retain financial entries, evidence, reservations,
-- receipt versions and all posting and refund guards. Reapply the forward
-- migration to restore execution and make deferred work eligible again.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL ROLE tenant_guard;
REVOKE EXECUTE ON FUNCTION tenant_guard.claim_deferred_dispute(uuid,uuid),tenant_guard.reduce_deferred_dispute(uuid,uuid,integer) FROM service_role;
RESET ROLE;
REVOKE EXECUTE ON FUNCTION public.claim_deferred_dispute(uuid),public.reduce_deferred_dispute(uuid,integer) FROM service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
