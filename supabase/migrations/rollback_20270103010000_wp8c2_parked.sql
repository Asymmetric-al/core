-- Pause new staff decisions and queue reads. Keep past decisions, the sealed
-- evidence and late-contradiction processing. Reapply the forward migration to resume.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL ROLE tenant_guard;
REVOKE EXECUTE ON FUNCTION tenant_guard.parked_provider_work(uuid,timestamptz,uuid,integer),
 tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb) FROM authenticated;
RESET ROLE;
REVOKE EXECUTE ON FUNCTION public.parked_provider_work(timestamptz,uuid,integer),
 public.resolve_parked_provider_work(text,uuid,integer,text,text,boolean,uuid,jsonb) FROM authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
