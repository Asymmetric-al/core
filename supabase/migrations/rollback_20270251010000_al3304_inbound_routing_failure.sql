-- Rollback of 20270251010000_al3304_inbound_routing_failure.sql: drops its
-- four functions (their grants go with them) and revokes authenticated's
-- SELECT on public.email_inbound_messages.routing_failure_dispatch_id. The
-- column itself stays, with the values already written to it: dropping it
-- would break a build that still reads it. Applying 20270251010000 again
-- keeps it (ADD COLUMN IF NOT EXISTS) and grants the SELECT again.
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
