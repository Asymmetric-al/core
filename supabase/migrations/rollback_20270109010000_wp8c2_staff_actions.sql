-- Stop enqueue and financial approvals first. Keep the refund-aware worker and
-- signed reducers deployed until linked, pending and unknown refunds settle.
-- The decision, reservation, ledger and receipt evidence survives reapplication.
BEGIN;
SET LOCAL lock_timeout = '5s';
DELETE FROM private.staff_refund_activation;
SET LOCAL ROLE tenant_guard;
REVOKE EXECUTE ON FUNCTION tenant_guard.correct_posted_gift(uuid,uuid,integer,uuid,text,jsonb,text,boolean),
 tenant_guard.request_gift_refund(uuid,uuid,bigint,jsonb,uuid,text,boolean),
 tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean),
 tenant_guard.decide_contribution_change_request(uuid,uuid,text,text,boolean) FROM authenticated;
RESET ROLE;
REVOKE EXECUTE ON FUNCTION public.correct_posted_gift(uuid,integer,uuid,text,jsonb,text,boolean),
 public.request_gift_refund(uuid,bigint,jsonb,uuid,text,boolean),
 public.apply_posted_gift_item(uuid,uuid,text,jsonb,integer,text,boolean),
 public.decide_contribution_change_request(uuid,text,text,boolean) FROM authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
