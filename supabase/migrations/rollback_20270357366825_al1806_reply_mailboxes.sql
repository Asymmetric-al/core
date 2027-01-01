-- Down for 20270357366825_al1806_reply_mailboxes.sql (AL-1806). Run it as the migrating role, after
-- every application that offers reply destinations is rolled back, after the down file of
-- 20270357366827, and before that of 20270357366781 (AL-1743). It takes
-- the checks of 20270357366826 with it.
--
-- REPLY_CHECK_SENDING_ENABLED stops this mail without this file, and an unused table does no harm.
--
-- It refuses (55000) while one check is stored: it says who proved which mailbox and when, and nothing
-- else holds the address. It refuses too while one mail record has one of the two purposes: the
-- older checks do not allow it. It then drops the commands, the helpers, the triggers and the empty
-- tables, and takes the text of 20270357366825 out of the functions, the two checks and the trigger that
-- it extended. What other mail added to them before or after stays. If one of them no longer holds that
-- text exactly once, the file stops and changes nothing.
--
-- Lost for good: which mail an incoming copy was, and the Message-IDs of the newsletter check mails. A
-- closed message stays closed, and a code that was replaced in a message stays replaced.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.email_inbound_messages, public.email_send_logs and
-- private.reply_mailbox_checks, so no message, mail or check comes in after the check above, then on the
-- other new tables and public.tenants, whose key goes. The two older checks are put back NOT VALID, so
-- no row is read for them; VALIDATE CONSTRAINT can follow at any time. The search for mail records reads
-- the index email_send_logs_chain_idx. Each wait ends after five seconds (55P03) and changes nothing: run the
-- file again.
--
-- 20270357366825 can run again after this file, and then 20270357366826.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.email_inbound_messages IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.email_send_logs IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.reply_mailbox_checks IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF pg_catalog.to_regclass('private.reply_route_checks') IS NOT NULL THEN
    RAISE EXCEPTION 'reply_mailboxes: roll back 20270357366827 first' USING ERRCODE = '55000';
  ELSIF EXISTS (SELECT FROM private.reply_mailbox_checks)
     OR EXISTS (
       SELECT FROM public.email_send_logs AS l
        WHERE l.purpose IS NOT NULL AND l.purpose IN ('reply_mailbox_check', 'reply_route_check')) THEN
    RAISE EXCEPTION 'reply_checks_still_exist' USING ERRCODE = '55000';
  END IF;
END $check$;

DROP FUNCTION public.try_reply_mailbox_code(uuid, uuid, uuid, jsonb);
DROP FUNCTION public.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb);
DROP FUNCTION public.read_reply_mailboxes(uuid);
DROP FUNCTION public.confirm_reply_mailbox_check(uuid, uuid);
DROP FUNCTION public.request_reply_mailbox_check(uuid, uuid, text, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.try_reply_mailbox_code(uuid, uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.issue_reply_mailbox_check(uuid, uuid, text, bytea, jsonb);
DROP FUNCTION tenant_guard.read_reply_mailboxes(uuid);
DROP FUNCTION tenant_guard.confirm_reply_mailbox_check(uuid, uuid);
DROP FUNCTION tenant_guard.request_reply_mailbox_check(uuid, uuid, text, text);

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef(
    'tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)'::regprocedure);
  added constant text := '''reply_mailbox_check'', ''reply_route_check'', ';
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, added), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)';
  END IF;
  EXECUTE pg_catalog.replace(source, added, '');
END $edit$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP TRIGGER close_reply_check_copy ON public.email_inbound_messages;
DROP FUNCTION private.close_reply_check_copy();
DROP TRIGGER hide_reply_mailbox_code ON public.email_inbound_messages;
DROP FUNCTION private.hide_reply_mailbox_code();

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('authz.assignment_capabilities(uuid)', $added$
      ('tenant_administration', 'system_messages.reply.manage'),$added$),
      ('private.frozen_mail_state(uuid, text, uuid, uuid)',
       $added$'reply_mailbox_check', 'reply_route_check', $added$),
      ('private.mail_open_frozen(uuid, jsonb, jsonb)',
       $added$      WHEN 'reply_mailbox_check' THEN 'typed'
      WHEN 'reply_route_check' THEN 'typed'
$added$),
      ('private.record_mail_communication()',
       $added$    WHEN 'reply_mailbox_check', 'reply_route_check' THEN
      RETURN NULL;
$added$),
      ('public.mail_delivery_apply_event(jsonb)',
       $added$  PERFORM private.keep_reply_check_message_id(v_row, p_event->>'rfc_message_id');

$added$)
    ) AS e(signature, added)
  LOOP
    source := pg_catalog.pg_get_functiondef(edit.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.added), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(source, edit.added, '');
  END LOOP;
END $edit$;

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('email_send_logs_purpose_check',
       $added$, 'reply_mailbox_check'::text, 'reply_route_check'::text$added$),
      ('email_send_logs_gateway_record_check', $added$
    WHEN (purpose = ANY (ARRAY['reply_mailbox_check'::text, 'reply_route_check'::text])) THEN ((source_kind = purpose) AND (recipient_kind = 'typed'::text) AND (staged_gift_id IS NULL) AND (artifact_id IS NULL) AND (resend_of IS NULL))$added$)
    ) AS e(name, added)
  LOOP
    source := (
      SELECT pg_catalog.regexp_replace(pg_catalog.pg_get_constraintdef(c.oid), ' NOT VALID$', '')
        FROM pg_catalog.pg_constraint AS c
       WHERE c.conrelid = 'public.email_send_logs'::regclass AND c.conname = edit.name);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.added), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.name;
    END IF;
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.email_send_logs DROP CONSTRAINT %1$I, ADD CONSTRAINT %1$I %2$s NOT VALID',
      edit.name, pg_catalog.replace(source, edit.added, ''));
  END LOOP;

  source := (
    SELECT pg_catalog.pg_get_triggerdef(t.oid) FROM pg_catalog.pg_trigger AS t
     WHERE t.tgrelid = 'public.email_send_logs'::regclass AND t.tgname = 'purge_frozen_mail');
  IF pg_catalog.array_length(
       pg_catalog.string_to_array(source, '''reply_mailbox_check''::text, ''reply_route_check''::text, '), 1)
     IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of purge_frozen_mail';
  END IF;
  EXECUTE pg_catalog.replace(
    pg_catalog.regexp_replace(source, '^CREATE TRIGGER', 'CREATE OR REPLACE TRIGGER'),
    '''reply_mailbox_check''::text, ''reply_route_check''::text, ', '');
END $edit$;

DROP FUNCTION private.keep_reply_check_message_id(public.email_send_logs, text);
DROP FUNCTION private.mail_source_reply_mailbox_check(uuid, uuid, uuid);
DROP FUNCTION private.reply_mailbox_signals(uuid, uuid, text);
DROP FUNCTION private.reply_mailbox_wait(uuid, uuid, text);
DROP FUNCTION private.reply_address_key(text);
DROP FUNCTION private.reply_mailbox_proof_problem(private.reply_destination_revisions, text);
DROP FUNCTION private.reply_check_mail(uuid, text);
DROP FUNCTION private.reply_mailbox_problem(uuid, text);
DROP FUNCTION private.hold_reply_manager(tenant_guard.command_context);
DROP FUNCTION private.reply_manager_is_live(uuid, uuid);
DROP VIEW tenant_guard.reply_mailbox_check_anchors;
DROP TABLE private.reply_check_copies;
DROP TABLE private.reply_check_message_ids;
DROP TABLE private.reply_mailbox_checks;
DROP TABLE private.reply_destination_revisions;
DROP TABLE private.reply_destinations;
DROP FUNCTION private.reply_address_is_canonical(text);

NOTIFY pgrst, 'reload schema';
COMMIT;
