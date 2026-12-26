-- AL-559, support part. A support message and its line in the communication
-- history commit together (ADR-0221). A trigger on support_messages writes the
-- line, so the four functions that store a message today, and any later one,
-- cannot forget it. An error here refuses the message.
--
--   message                          direction  status    actor
--   a mail that came in              inbound    recorded  recipient
--   a reply that staff recorded      outbound   not_sent  staff
--   a note                           internal   recorded  staff
--   a message of type system         internal   recorded  system
--
-- Only a message of type email that is not private keeps its own direction. A
-- note is stored as outbound, and its type alone makes it internal, also when
-- is_private was forgotten. A draft leaves no line. No function turns a draft
-- into a reply: sending stores a new message.
--
-- The message row says queued for a recorded reply, but nothing goes out
-- (20270311190000). The history says not_sent, and that line never becomes
-- sent. A reply that is mailed later is a new message.
--
-- One line for a reply that is really mailed. A message with
-- outbound_send_log_id gets no line here: its mail record writes it, because
-- only that line receives the delivery facts. Nothing sets the column yet. For
-- the function that will (#1743):
--   1. It opens the mail record first and stores the message with its ID in the
--      same transaction. A message linked to its mail record afterwards has two
--      lines, and the one written here stays not_sent.
--   2. private.record_mail_communication must know the purpose of that mail and
--      accept the support conversation as recipient. For a recipient it cannot
--      place it writes no line and raises no error, so the reply would have none.
--
-- The line names the conversation and the message. Staff are named by login,
-- through the agent of the same organization. An agent without a login is
-- recorded as system. No subject, address, name, text or file name is held,
-- and nobody is matched to a donor by address.
--
-- Older messages get no line. #559 asks #563 to add them, with the same key and
-- the same mapping. An update never writes one.
--
-- From now on a message, its conversation and the login of its author cannot be
-- deleted while the line exists. No product code deletes one.
--
-- Rights: the function runs as its owner and nobody may call it. No role gains a
-- right on the history tables.
--
-- Lock: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on support_messages until
-- COMMIT, without a scan. Wait at most five seconds for it.
--
-- Recovery. This file runs in one transaction. A second run stops at CREATE
-- FUNCTION (42723) and changes nothing. It has committed when this read-only
-- check is true:
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_trigger
--                 WHERE tgrelid = 'public.support_messages'::regclass
--                   AND tgname = 'record_support_communication' AND tgenabled = 'O');
-- Check ends
--
-- Down: the rollback_ file of the same name. It stops the capture and keeps
-- every line already written.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.record_support_communication()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_direction text := CASE
    WHEN NEW.is_private OR NEW.type <> 'email' THEN 'internal'
    ELSE NEW.direction
  END;
  v_login uuid;
BEGIN
  IF v_direction <> 'inbound' AND NEW.type <> 'system' THEN
    SELECT a.user_id INTO v_login
      FROM public.support_agents AS a
     WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.author ->> 'id';
  END IF;

  INSERT INTO public.communication_events (
    tenant_id, recipient_kind, recipient_conversation_id, direction, channel, kind, status,
    occurred_at, support_message_id, retention_class, actor_kind, actor_user_id, idempotency_key
  ) VALUES (
    NEW.tenant_id, 'support_conversation', NEW.conversation_id, v_direction, 'support', 'support_message',
    CASE v_direction WHEN 'outbound' THEN 'not_sent' ELSE 'recorded' END,
    NEW.posted_at, NEW.id, 'operational',
    CASE
      WHEN v_direction = 'inbound' THEN 'recipient'
      WHEN v_login IS NULL THEN 'system'
      ELSE 'staff'
    END,
    v_login,
    'support/' || NEW.id
  );

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.record_support_communication()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER record_support_communication
  AFTER INSERT ON public.support_messages
  FOR EACH ROW WHEN (NEW.delivery_state <> 'draft' AND NEW.outbound_send_log_id IS NULL)
  EXECUTE FUNCTION private.record_support_communication();

COMMIT;
