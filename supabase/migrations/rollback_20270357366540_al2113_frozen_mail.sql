-- Down for 20270357366540_al2113_frozen_mail.sql (AL-2113). Run it as the migrating role, after
-- every application that opens or sends a frozen message is rolled back, and after the down
-- files of the migrations that add a private.mail_source_<purpose> function.
--
-- It refuses (55000) while a message is still waiting or being sent: its text exists nowhere
-- else, and a call may have begun. Let those messages end, or run the mail sweep after their
-- 23 hours. It then drops the commands, the helpers, the trigger and the table, and restores
-- private.record_mail_communication() and public.mail_delivery_sweep as they were.
--
-- Lost for good: versions, digests and call counts of ended messages. Their mail records stay,
-- with outcome and reason. It keeps the wider checks on public.email_send_logs, because records
-- with the new purposes may exist; every other record passes them as before.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.email_send_logs, then on
-- private.mail_frozen_messages and public.tenants, whose key goes. Nothing large is scanned. Each wait ends after five seconds
-- (55P03) and changes nothing: run the file again.
--
-- 20270357366540 can run again after this file. It adds the two wider checks again as NOT
-- VALID, so run 20270357424011 again after it.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.email_send_logs IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF EXISTS (SELECT FROM private.mail_frozen_messages AS f WHERE f.sealed IS NOT NULL) THEN
    RAISE EXCEPTION 'frozen_mail_still_live'
      USING ERRCODE = '55000', HINT = 'Let each message end, or run public.mail_delivery_sweep after its deadline.';
  END IF;
END $check$;

DROP FUNCTION public.mail_frozen_claim(uuid, uuid, text, text[], text);
DROP FUNCTION public.mail_frozen_settle(uuid, uuid, integer, text, text, text, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text);
DROP FUNCTION tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure);
  before_text constant text := $old$  v_rows JSONB;
BEGIN
  PERFORM private.expire_frozen_mail(v_now);

$old$;
  after_text constant text := $new$  v_rows JSONB;
BEGIN
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_sweep(integer,text,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'test_send', 'auth_registration', 'auth_invitation', 'auth_account_claim',
         'newsletter_test', 'newsletter_confirmation', 'newsletter_reply_check' THEN
      RETURN NULL;$old$;
  after_text constant text := $new$    WHEN 'test_send', 'auth_registration', 'auth_invitation', 'auth_account_claim' THEN
      RETURN NULL;$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DROP TRIGGER purge_frozen_mail ON public.email_send_logs;
DROP FUNCTION private.purge_frozen_mail();
DROP FUNCTION private.expire_frozen_mail(timestamptz);
DROP FUNCTION private.mail_open_frozen(uuid, jsonb, jsonb);
DROP FUNCTION private.frozen_mail_state(uuid, text, uuid, uuid);
DROP FUNCTION private.mail_sender_refs(uuid);
DROP FUNCTION private.mail_restriction(uuid, text, boolean, uuid);
DROP TABLE private.mail_frozen_messages;

NOTIFY pgrst, 'reload schema';
COMMIT;
