-- Pause reduction, keeping all signed evidence, financial entries, reservations
-- and receipt protections. Reapply 20261231030000_wp8c2_refund_events.sql to resume.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL ROLE tenant_guard;
REVOKE EXECUTE ON FUNCTION tenant_guard.claim_deferred_refund(uuid,uuid),
 tenant_guard.reduce_deferred_refund(uuid,uuid,integer) FROM service_role;
RESET ROLE;
REVOKE EXECUTE ON FUNCTION public.claim_deferred_refund(uuid),
 public.reduce_deferred_refund(uuid,integer) FROM service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
