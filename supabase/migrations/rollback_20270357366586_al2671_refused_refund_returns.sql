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

COMMIT;
