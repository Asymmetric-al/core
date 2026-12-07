-- Pause reduction, keeping all signed evidence, financial entries, reservations
-- and receipt protections. To resume, restore EXECUTE TO service_role on the
-- four functions revoked below (the tenant_guard pair as role tenant_guard), or
-- replay every forward migration in order. Never reapply 20261231030000 by itself
-- after 20270102010000: it would replace that file's later definitions.
-- See docs/ops/release-job.md, "Pausing refund reduction".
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
