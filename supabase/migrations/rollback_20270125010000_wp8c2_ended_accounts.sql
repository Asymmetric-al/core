-- Pause ended-binding reads before reverting the worker. Retain the frozen cursor,
-- the loss marker and every finance handoff. The scheduler checks this grant;
-- active bindings and signed event settlement continue. Reapply the forward file to resume.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL ROLE tenant_guard;
REVOKE EXECUTE ON FUNCTION tenant_guard.ended_payment_comparison(uuid,uuid,jsonb) FROM service_role;
RESET ROLE;
REVOKE EXECUTE ON FUNCTION public.ended_payment_comparison(uuid,jsonb) FROM service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
