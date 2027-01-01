-- Down for 20270357366821_al1806_arriving_mail_words.sql (AL-1806). Run it as the migrating role,
-- after the down files of the later AL-1806 migrations.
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

GRANT SELECT (from_email, subject, to_recipients, cc_recipients, bcc_recipients)
  ON public.email_inbound_messages TO authenticated;

COMMENT ON TABLE public.email_inbound_messages IS
  'Server-only inbound email metadata and parsed content. RLS enabled with no anon/authenticated access.';

COMMIT;
