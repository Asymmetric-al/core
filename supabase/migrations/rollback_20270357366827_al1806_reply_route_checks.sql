-- Down for 20270357366827_al1806_reply_route_checks.sql (AL-1806). Run it as the migrating role, after
-- every application that offers reply destinations is rolled back, after the down files of
-- 20270357366828 and later, which ask what is proved here, and before that of 20270357366825. It refuses
-- (55000) while 20270357366828 is installed.
--
-- REPLY_CHECK_SENDING_ENABLED stops this mail without this file, and an unused table does no harm.
--
-- It also refuses (55000) while one check is stored: it says who accepted which public address, over which
-- connection and when, and nothing else holds that. It then drops the commands, the helpers and the
-- empty table. It changes nothing of 20270357366825.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on private.reply_route_checks, so no check comes in after the
-- test below, and on the tables of its keys, public.tenants among them. No row of theirs is read. Each
-- wait ends after five seconds (55P03) and changes nothing: run the file again.
--
-- 20270357366827 can run again after this file.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.reply_route_checks IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF pg_catalog.to_regclass('private.support_address_setups') IS NOT NULL THEN
    RAISE EXCEPTION 'reply_route_checks: roll back 20270357366828 first' USING ERRCODE = '55000';
  ELSIF EXISTS (SELECT FROM private.reply_route_checks) THEN
    RAISE EXCEPTION 'reply_route_checks_still_exist' USING ERRCODE = '55000';
  END IF;
END $check$;

DROP FUNCTION public.issue_reply_route_check(uuid, uuid, jsonb);
DROP FUNCTION public.read_reply_route_check(uuid, uuid);
DROP FUNCTION public.accept_reply_route_check(uuid, uuid, uuid, uuid);
DROP FUNCTION public.request_reply_route_check(uuid, uuid, uuid, integer, uuid);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.issue_reply_route_check(uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.read_reply_route_check(uuid, uuid);
DROP FUNCTION tenant_guard.accept_reply_route_check(uuid, uuid, uuid, uuid);
DROP FUNCTION tenant_guard.request_reply_route_check(uuid, uuid, uuid, integer, uuid);
RESET ROLE;

DROP FUNCTION private.mail_reply_proof_current(uuid, uuid);
DROP FUNCTION private.mail_reply_destination_state(uuid, text, text, uuid, integer);
DROP FUNCTION private.mail_reply_check_match(uuid, uuid);
DROP FUNCTION private.reply_check_mail_is_unnamed(uuid, text, uuid);
DROP FUNCTION private.mail_source_reply_route_check(uuid, uuid, uuid);
DROP FUNCTION private.reply_mailbox_proof(uuid, uuid, uuid);
DROP FUNCTION private.reply_route_wait(uuid, uuid, text, uuid);
DROP FUNCTION private.reply_route_unmet(private.reply_route_checks);
DROP FUNCTION private.reply_route_problem(private.reply_route_checks, boolean);
DROP FUNCTION private.hold_reply_route_receiving(uuid);
DROP FUNCTION private.reply_route_receiving(uuid);
DROP FUNCTION private.reply_route_is_set_up(private.reply_route_checks);
DROP FUNCTION private.reply_route_setup(uuid, uuid);
DROP VIEW tenant_guard.reply_route_check_anchors;
DROP TABLE private.reply_route_checks;

NOTIFY pgrst, 'reload schema';
COMMIT;
