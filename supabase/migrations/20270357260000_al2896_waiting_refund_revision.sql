-- EXPAND-EXCEPTION: replaces the bodies of two private functions, keeping signature, owner, mark and grants. issue=AL-2896
-- AL-2896: two corrections to the amount above which a second person approves a
-- refund (20270356710000).
--
-- 1. private.posted_gift_refunded_cents counted a waiting refund request also
--    after the gift had moved to a later revision. Such a request cannot be
--    approved any more: private.reserve_posted_refund refuses its revision. It
--    now counts only while its revision is the present one, so it no longer
--    makes another refund wait for a second person.
-- 2. private.reserve_direct_refund judges the total again after it reserved a
--    refund. The same command sent twice waits for its own first run, gets that
--    run's refund, and was then judged as a new one. When another request had
--    come in meanwhile it answered 40001 instead of the first answer. A refund
--    that another transaction wrote is not judged again. The outbox row takes
--    its time from the transaction that writes it, which tells the two apart.
--
-- No table, row or grant changes. Locks: none beyond the function rows.
-- Recovery. One transaction that runs again unchanged. This file has committed
-- when this read-only check is true:
--   SELECT pg_get_functiondef('private.posted_gift_refunded_cents(uuid,uuid)'::regprocedure) LIKE '%expected_revision%';
-- Down: rollback_20270357260000_al2896_waiting_refund_revision.sql.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE OR REPLACE FUNCTION private.posted_gift_refunded_cents(p_tenant uuid,p_gift uuid)
RETURNS bigint LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT (coalesce((SELECT pg_catalog.sum(f.amount) FROM public.posted_gifts g
     JOIN private.gift_refunds f ON f.tenant_id=g.tenant_id AND f.donation_id=g.donation_id
     WHERE g.tenant_id=p_tenant AND g.id=p_gift AND f.state IN ('pending','confirmed')),0)
  +coalesce((SELECT pg_catalog.sum(r.amount) FROM private.posted_refund_reservations r
     WHERE r.tenant_id=p_tenant AND r.posted_gift_id=p_gift AND r.state<>'released'
       AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=r.tenant_id
         AND f.donation_id=r.donation_id AND f.refund_id=r.refund_id)),0)
  +coalesce((SELECT pg_catalog.sum(private.proposed_cents(c.payload)) FROM public.contribution_correction_requests c
     WHERE c.tenant_id=p_tenant AND c.posted_gift_id=p_gift AND c.action_type='refund' AND c.status='decision_pending'
       AND c.expected_revision=private.posted_action_revision(p_tenant,p_gift)::text
       AND private.proposed_cents(c.payload)<=(SELECT private.available_dispute_cents(g.tenant_id,g.donation_id,NULL,NULL,NULL)
         FROM public.posted_gifts g WHERE g.tenant_id=p_tenant AND g.id=p_gift)),0))::bigint
$$;

CREATE OR REPLACE FUNCTION private.reserve_direct_refund(ctx tenant_guard.command_context,p_gift uuid,p_amount bigint,p_lines jsonb,p_command uuid,p_reason text,p_revision integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_repeated boolean; v_result jsonb;
BEGIN
 v_repeated:=EXISTS (SELECT 1 FROM private.posted_refund_reservations r
   WHERE r.tenant_id=ctx.tenant_id AND r.posted_gift_id=p_gift AND r.command_id=p_command);
 v_result:=private.reserve_posted_refund(ctx,p_gift,p_amount,p_lines,p_command,p_reason,p_revision);
 -- A command that waited here for its own first run finds that run's refund.
 IF NOT v_repeated AND NOT EXISTS (SELECT 1 FROM public.donation_saga_outbox o
     WHERE o.tenant_id=ctx.tenant_id AND o.id=(v_result->>'id')::uuid AND o.created_at<>pg_catalog.transaction_timestamp())
   AND private.posted_change_needs_approval(ctx.tenant_id,'refund',p_gift,0,NULL) THEN
   RAISE EXCEPTION 'Gift changed' USING ERRCODE='40001';
 END IF;
 RETURN v_result;
END $$;
COMMIT;
