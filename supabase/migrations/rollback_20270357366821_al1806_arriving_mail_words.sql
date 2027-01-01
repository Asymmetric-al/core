-- Down for 20270357366821_al1806_arriving_mail_words.sql (AL-1806). Run it as the migrating role,
-- after the down files of the later AL-1806 migrations. It refuses (55000) while 20270357366830 is
-- installed: Support then keeps mail that nobody has judged, and its subject must stay unread. It also
-- refuses while 20270357366822 is installed: mail that an organization receives through its own account
-- would be open to all its staff.
--
-- Signed-in staff can again read the sender, subject and recipients of arriving mail through the
-- Data API, before the message has a place in Support. While an address is being set up, that can
-- show them the subject of a message nobody has judged. No page needs this right.
--
-- Lock: ACCESS EXCLUSIVE on public.email_inbound_messages until COMMIT. Nothing is scanned. The
-- wait ends after five seconds (55P03) and changes nothing: run the file again. A second run
-- changes nothing. Nothing is lost.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF pg_catalog.to_regclass('private.support_address_mail') IS NOT NULL THEN
    RAISE EXCEPTION 'arriving_mail_words: roll back 20270357366830 first' USING ERRCODE = '55000';
  END IF;
  IF pg_catalog.to_regclass('private.tenant_resend_receiving') IS NOT NULL THEN
    RAISE EXCEPTION 'al1806: roll back 20270357366822 first' USING ERRCODE = '55000';
  END IF;
END;
$check$;

GRANT SELECT (from_email, subject, to_recipients, cc_recipients, bcc_recipients)
  ON public.email_inbound_messages TO authenticated;

COMMENT ON TABLE public.email_inbound_messages IS
  'Server-only inbound email metadata and parsed content. RLS enabled with no anon/authenticated access.';

COMMIT;
