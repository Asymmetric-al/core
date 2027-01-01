-- Down for 20270357366830 (AL-1806). It refuses until the down files of 20270357366845, which changes its
-- commands, and of 20270357366831 have run, because a live address needs it. It refuses too while Support keeps mail, because nothing would let that mail in or remove
-- its words any more. End the setups, or let the mail go, first. What became of earlier test mail, copies,
-- confirmations of a forwarding and expired mail is deleted with the table; the messages stay as they are.
-- Older mail that waits for a setup waits as mail without a route.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.support_address_mail IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('tenant_guard.support_place_inbound_mail(uuid, uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1806: roll back 20270357366845 first' USING ERRCODE = '55000';
  ELSIF pg_catalog.to_regprocedure('public.activate_support_address_setup(uuid, uuid, uuid, integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1806: roll back 20270357366831 first' USING ERRCODE = '55000';
  ELSIF EXISTS (SELECT FROM private.support_address_mail WHERE state IN ('held', 'waiting')) THEN
    RAISE EXCEPTION 'support_mail_is_still_kept' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.expire_support_mail(integer);
DROP FUNCTION public.support_mail_due(integer, uuid[]);
DROP FUNCTION public.read_support_forwarding_confirmation(uuid, uuid);
DROP FUNCTION public.read_support_mail_status(uuid, uuid[]);
DROP FUNCTION public.read_support_held_mail(uuid);
DROP FUNCTION public.support_take_inbound_mail(uuid, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_support_forwarding_confirmation(uuid, uuid);
DROP FUNCTION tenant_guard.read_support_mail_status(uuid, uuid[]);
DROP FUNCTION tenant_guard.read_support_held_mail(uuid);
DROP FUNCTION tenant_guard.support_take_inbound_mail(uuid, uuid);
RESET ROLE;
DROP TRIGGER free_support_address_reviews ON private.support_address_setups;
DROP FUNCTION private.free_support_address_reviews();
DROP TRIGGER forget_sealed_support_mail ON public.email_inbound_messages;
DROP FUNCTION private.forget_sealed_support_mail();
DROP TRIGGER support_review_was_released ON public.support_inbound_routing_reviews;
DROP TRIGGER support_message_was_released ON public.support_messages;
DROP FUNCTION private.support_message_was_released();
DROP FUNCTION private.support_held_mail(uuid);
DROP FUNCTION private.support_mail_repeats(public.email_inbound_messages, text);
DROP FUNCTION private.support_kept_address(private.support_address_mail);
DROP FUNCTION private.support_address_inbox(uuid, text);
DROP FUNCTION private.support_older_mail_inboxes(uuid, text[], timestamptz, text[]);
DROP FUNCTION private.support_older_addresses(uuid);
DROP FUNCTION private.support_mail_check(uuid, uuid);
DROP FUNCTION private.support_mail_evidence(uuid, uuid);
DROP TABLE private.support_address_mail;

UPDATE public.support_inbound_routing_reviews
   SET reason = 'no_route', candidate_inbox_ids = '{}'
 WHERE reason = 'address_in_setup';
ALTER TABLE public.support_inbound_routing_reviews
  DROP CONSTRAINT support_inbound_routing_reviews_reason_check,
  ADD CONSTRAINT support_inbound_routing_reviews_reason_check CHECK (reason IN ('no_route', 'ambiguous'));

NOTIFY pgrst, 'reload schema';
COMMIT;
