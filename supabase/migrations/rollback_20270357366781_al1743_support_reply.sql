-- Down for 20270357366781_al1743_support_reply.sql (AL-1743). Run it as the migrating role, after
-- every application that offers replies by email is rolled back, and before the down files of
-- 20270357366658 (AL-897) and 20270357366540 (AL-2113). A mail worker of the newer release that
-- still runs goes on receiving messages; it stores them without their Reply-To, so nobody can
-- answer those by email later, and it goes by the address when somebody answers our reply. If that
-- conversation has moved to another inbox, the answer then starts a new one.
--
-- Undo 20270357366802 and 20270357366801 (AL-2671) first where they are applied. 20270357366801
-- changes private.support_reply_author and private.hold_support_reply_author in place: without that
-- order its own down file fails, and running 20270357366781 again brings them back without the
-- change. If donor accounts have been moved, repair forward instead.
--
-- It refuses (55000) until three later down files of AL-1806 have run: that of 20270357366830, because
-- removing the words of kept mail clears reply_to_addresses too, that of 20270357366825, whose trigger
-- on public.email_inbound_messages writes reply_to_addresses, and that of 20270357366824, which gives
-- private.mail_return_address_proved(uuid, text) its text back. It also refuses while a reply is still
-- waiting or being sent: without its source the mail gateway could neither send nor withhold it. Let
-- those replies end, or run the mail sweep after their 23 hours. It then drops the commands, the
-- helpers, the triggers, the index, the two tables and reply_to_addresses, and restores
-- private.record_mail_communication(), public.mail_delivery_apply_event(jsonb),
-- private.withdraw_sealed_mail(uuid, uuid), private.open_care_senders(uuid),
-- tenant_guard.transfer_support_conversation(uuid, text) and tenant_guard.sealed_care_intake(uuid, uuid, integer). The down files of 20270357366577
-- (AL-2899) and 20270357366583 (AL-2671) refuse until this one has run.
--
-- After it, what the provider says about a reply that was handed to Member Care no longer reaches
-- its sealed copy. An answer from an address that only our reply had reached goes to Support, not
-- to Member Care, unless it names a message of the sealed conversation.
--
-- Before you roll the application back, count the replies that the older release cannot read. It
-- does not know the states delayed, not_sent, unknown and suppressed, and one message in such a
-- state hides its whole conversation there. This file keeps those states, because they are what
-- became of the reply. If the count is not zero, keep the newer application with its switch off,
-- or go back in the knowledge that staff cannot open those conversations until it returns.
-- Count begins
-- SELECT pg_catalog.count(*) AS messages,
--        pg_catalog.count(DISTINCT (m.tenant_id, m.conversation_id)) AS conversations
--   FROM public.support_messages AS m
--  WHERE m.delivery_state IN ('delayed', 'not_sent', 'unknown', 'suppressed');
-- Count ends
--
-- Lost for good: unsent drafts, the Reply-To of messages received since, and which draft and
-- message a sent reply came from. Sent replies stay in their conversations, with their mail
-- records and history. It keeps the wider checks on public.communication_events and
-- public.support_messages, because rows with the new values may exist; every other row passes
-- them as before.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.email_inbound_messages,
-- public.support_messages, public.support_conversations, public.email_events, public.email_send_logs and
-- public.communication_events, in the order an incoming message takes them, then on
-- private.mail_frozen_messages, private.sealed_care_intake_messages, the two private tables and the
-- other tables their keys name. Nothing large is scanned. Each wait ends after five seconds (55P03)
-- and changes nothing: run the file again.
--
-- 20270357366781 can run again after this file. It adds the two wider checks again as NOT
-- VALID, so run 20270357366782 again after it.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.email_inbound_messages IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.support_messages IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.support_conversations IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.email_events IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.email_send_logs IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.communication_events IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF pg_catalog.to_regprocedure('private.forget_sealed_support_mail()') IS NOT NULL THEN
    RAISE EXCEPTION 'al1743: roll back 20270357366830 first' USING ERRCODE = '55000';
  END IF;
  IF pg_catalog.to_regprocedure('private.close_reply_check_copy()') IS NOT NULL THEN
    RAISE EXCEPTION 'al1743: roll back 20270357366825 first' USING ERRCODE = '55000';
  END IF;
  IF pg_catalog.to_regprocedure('private.mail_domain_comes_in(uuid, text)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1743: roll back 20270357366824 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT FROM private.mail_frozen_messages AS f
      JOIN public.email_send_logs AS l ON l.id = f.send_log_id
     WHERE f.sealed IS NOT NULL AND l.purpose = 'support_reply'
  ) THEN
    RAISE EXCEPTION 'support_reply_still_live'
      USING ERRCODE = '55000', HINT = 'Let each reply end, or run public.mail_delivery_sweep after its deadline.';
  END IF;
END $check$;

DROP FUNCTION public.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb);
DROP FUNCTION public.support_prepare_reply(uuid, text, uuid, integer, text);
DROP FUNCTION public.support_save_reply_draft(uuid, text, uuid, integer, text, integer, text, jsonb, boolean);
DROP FUNCTION public.support_reply_desk(uuid, text);
DROP FUNCTION public.inbound_email_answered_inbox(uuid, uuid);
DROP FUNCTION public.inbound_email_record_reply_to(uuid, uuid, text[]);
DROP FUNCTION public.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[]);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.support_admit_reply(uuid, text, uuid, integer, text, jsonb, jsonb);
DROP FUNCTION tenant_guard.support_prepare_reply(uuid, text, uuid, integer, text);
DROP FUNCTION tenant_guard.support_save_reply_draft(uuid, text, uuid, integer, text, integer, text, jsonb, boolean);
DROP FUNCTION tenant_guard.support_reply_desk(uuid, text);
DROP FUNCTION tenant_guard.inbound_email_answered_inbox(uuid, uuid);
DROP FUNCTION tenant_guard.inbound_email_record_reply_to(uuid, uuid, text[]);
DROP FUNCTION tenant_guard.inbound_email_record_dispatch_reply_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text, text[]);

DO $edit$
DECLARE
  edit record;
  source text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      ('tenant_guard.transfer_support_conversation(uuid, text)',
       $old$  PERFORM private.end_replies_before_handover(v_ctx.tenant_id, p_conversation_id);

$old$, ''),
      ('tenant_guard.transfer_support_conversation(uuid, text)',
       $old$      'reply_drafts', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d) ORDER BY d.created_at, d.id), '[]'::JSONB)
          FROM private.support_reply_drafts AS d
         WHERE d.tenant_id = v_ctx.tenant_id AND d.conversation_id = v_conversation.id
      ),
$old$, ''),
      ('tenant_guard.sealed_care_intake(uuid, uuid, integer)',
       $old$IN ('sent', 'delayed', 'delivered')$old$,
       $new$IN ('sent', 'delivered')$new$)
    ) AS e(signature, before_text, after_text)
  LOOP
    source := pg_catalog.pg_get_functiondef(edit.signature::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(source, edit.before_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.signature;
    END IF;
    EXECUTE pg_catalog.replace(source, edit.before_text, edit.after_text);
  END LOOP;
END $edit$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.open_care_senders(uuid)'::regprocedure);
  before_text constant text := $old$ AND i.closed_at IS NULL AND c.closed_at IS NULL
  UNION ALL
  SELECT private.mail_sender(written_to.email),
         CASE WHEN i.closed_at IS NULL AND c.closed_at IS NULL THEN i.subject END
    FROM private.sealed_care_intake_messages AS m
    JOIN private.sealed_care_intakes AS i ON i.tenant_id = m.tenant_id AND i.id = m.intake_id
    LEFT JOIN private.sealed_care_cases AS c ON c.tenant_id = i.tenant_id AND c.id = i.case_id
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(
      CASE pg_catalog.jsonb_typeof(m.original #> '{message,email_headers,to}')
        WHEN 'array' THEN m.original #> '{message,email_headers,to}' ELSE '[]'::jsonb END) AS written_to(email)
   WHERE m.tenant_id = p_tenant_id AND m.kind = 'reply'
     AND m.original #>> '{message,outbound_send_log_id}' IS NOT NULL
     AND m.original #>> '{message,delivery_state}' NOT IN ('not_sent', 'failed', 'suppressed')
     AND (m.message_id_header IS NULL OR (i.closed_at IS NULL AND c.closed_at IS NULL));
$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.open_care_senders(uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, $new$ AND i.closed_at IS NULL AND c.closed_at IS NULL;
$new$);
END $edit$;

DROP TRIGGER follow_support_reply_call ON private.mail_frozen_messages;
DROP FUNCTION private.follow_support_reply_call();
DROP TRIGGER follow_support_reply ON public.communication_events;
DROP FUNCTION private.follow_support_reply();
DROP TRIGGER follow_sealed_reply_event ON public.email_events;
DROP TRIGGER follow_sealed_reply ON public.email_send_logs;
DROP FUNCTION private.follow_sealed_reply();
DROP FUNCTION private.support_reply_delivery_state(text, text);
DROP INDEX private.sealed_care_intake_messages_reply_mail;
DROP FUNCTION private.end_replies_before_handover(uuid, text);

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_apply_event(jsonb)'::regprocedure);
  before_text constant text := $old$  PERFORM private.keep_support_reply_id(v_row, p_event->>'rfc_message_id');

$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_apply_event(jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, '');
END $edit$;
DROP FUNCTION private.keep_support_reply_id(public.email_send_logs, text);

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.withdraw_sealed_mail(uuid, uuid)'::regprocedure);
  before_text constant text := $old$         reply_to_addresses = NULL,
$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.withdraw_sealed_mail(uuid, uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, '');
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.record_mail_communication()'::regprocedure);
  before_text constant text := $old$    WHEN 'support_reply' THEN
      PERFORM private.record_support_reply_mail(NEW);
      RETURN NULL;
$old$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.record_mail_communication()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, '');
END $edit$;

DROP FUNCTION private.record_support_reply_mail(public.email_send_logs);
DROP FUNCTION private.support_reply_ready(uuid, uuid, text, uuid, integer, text);
DROP FUNCTION private.support_reply_answer(uuid, uuid);
DROP FUNCTION private.support_reply_refused(text);
DROP FUNCTION private.support_reply_target(uuid, text);
DROP FUNCTION private.mail_source_support_reply(uuid, uuid, uuid);
DROP FUNCTION private.hold_support_reply_author(uuid, uuid);
DROP FUNCTION private.support_reply_author(uuid, uuid);
DROP FUNCTION private.support_return_address(uuid, text);
DROP FUNCTION private.support_response_address(uuid, uuid);
DROP FUNCTION private.mail_only_address(text);
DROP FUNCTION private.mail_return_address_proved(uuid, text);
DROP TABLE private.support_reply_sends;
DROP TABLE private.support_reply_drafts;
ALTER TABLE public.email_inbound_messages DROP COLUMN reply_to_addresses;

NOTIFY pgrst, 'reload schema';
COMMIT;
