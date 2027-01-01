-- EXPAND-EXCEPTION: The REVOKE takes one unused read from signed-in people: no page, route, job, function or view of the running release reads these five columns with a signed-in session. Every reader runs as service_role, tenant_guard or the owner, and keeps its right. issue=AL-1806
--
-- AL-1806. The words of arriving mail are read through their Support message (REQ26-D25-R14,
-- REQ26-D25-R30, REQ26-D25-C013). Before a message has a place, nobody has judged it: it can be a
-- request to Member Care, mail for an address that is still being set up, or a one-time code. Until
-- now a signed-in staff member could read its sender, subject and recipients through the Data API,
-- though no page shows them. The text and the headers were already closed.
--
-- Changes: authenticated can no longer read from_email, subject, to_recipients, cc_recipients and
-- bcc_recipients of public.email_inbound_messages.
--
-- It hides no row and asks nothing about an address or a route. Staff still read which messages
-- arrived, when, and what became of each: the state of its text and files, a failed routing, its
-- review, its history and its Support message. Retry and routing work as before, for messages
-- stored earlier too. The words of a message appear with its Support message.
--
-- Locks: ACCESS EXCLUSIVE on public.email_inbound_messages until COMMIT. Nothing is scanned. The
-- wait is at most five seconds (55P03) and changes nothing: run the file again.
--
-- The running release does not read these columns with a signed-in session, so it works as before.
--
-- Recovery. A second run changes nothing. The check is true only once this file has committed.
-- Then follow docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT NOT pg_catalog.has_column_privilege('authenticated', 'public.email_inbound_messages', 'subject', 'SELECT') AS committed;
-- Check ends
-- Version: 20270357366821.
--
-- Grants: no function changes.
-- Down: rollback_20270357366821_al1806_arriving_mail_words.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

REVOKE SELECT (from_email, subject, to_recipients, cc_recipients, bcc_recipients)
  ON public.email_inbound_messages FROM authenticated;

COMMENT ON TABLE public.email_inbound_messages IS
  'Inbound mail as the provider hands it over. Signed-in staff read which messages arrived and what became of each. The sender, subject, recipients, text and headers are read through the Support message only (AL-1806).';

COMMIT;
