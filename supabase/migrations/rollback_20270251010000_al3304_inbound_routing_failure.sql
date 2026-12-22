BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.support_retry_inbound_routing(uuid, uuid, uuid);
DROP FUNCTION public.inbound_email_record_routing_failure(uuid, uuid, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.support_retry_inbound_routing(uuid, uuid, uuid);
DROP FUNCTION tenant_guard.inbound_email_record_routing_failure(uuid, uuid, uuid);
RESET ROLE;
REVOKE SELECT (routing_failure_dispatch_id) ON public.email_inbound_messages FROM authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
