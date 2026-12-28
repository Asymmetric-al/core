-- AL-2671 FR-219. Refused refund and dispute messages wait for a person again.
-- Messages that already returned keep their turn with the worker.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS return_refused_messages_message ON public.stripe_connect_events;
DROP TRIGGER IF EXISTS return_refused_messages_correction ON public.posted_gift_entries;
DROP TRIGGER IF EXISTS return_refused_messages_claim ON public.contribution_refund_attempts;
DROP TRIGGER IF EXISTS return_refused_messages_attempt ON public.contribution_refund_attempts;
DROP TRIGGER IF EXISTS return_refused_messages_request ON private.posted_refund_reservations;
DROP TRIGGER IF EXISTS return_refused_messages_refund ON private.gift_refunds;
DROP TRIGGER IF EXISTS return_refused_messages_dispute ON public.gift_disputes;
DROP FUNCTION IF EXISTS private.return_refused_messages();

CREATE OR REPLACE FUNCTION public.reduce_deferred_refund(p_event_id uuid,p_attempt integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE tenant uuid;
BEGIN
 SELECT e.tenant_id INTO tenant FROM public.stripe_connect_events e WHERE e.id=p_event_id;
 IF tenant IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome','unknown_anchor'); END IF;
 RETURN tenant_guard.reduce_deferred_refund(tenant,p_event_id,p_attempt);
END $$;

CREATE OR REPLACE FUNCTION public.reduce_deferred_dispute(p_event_id uuid, p_attempt integer)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE tenant uuid;
BEGIN
 SELECT e.tenant_id INTO tenant FROM public.stripe_connect_events e WHERE e.id=p_event_id;
 IF tenant IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome','unknown_anchor'); END IF;
 RETURN tenant_guard.reduce_deferred_dispute(tenant,p_event_id,p_attempt);
END $function$;

SET LOCAL ROLE tenant_guard;
DROP FUNCTION IF EXISTS tenant_guard.return_blocked_attempt(uuid, uuid, integer);
RESET ROLE;

COMMIT;
