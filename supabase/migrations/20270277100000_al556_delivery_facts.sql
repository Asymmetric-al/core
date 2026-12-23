-- AL-556. Later delivery facts reach the communication history. The mail
-- gateway already records them in email_events and email_send_logs. This
-- migration carries them to communication_events in the same transaction.
-- It replaces no gateway function and never writes a new history row.
--
--   1. private.communication_delivery_step follows the accepted reducer table
--      (ADR-0219 and Phase 17). From the present status and a new fact it
--      answers the next status, 'keep' or 'conflict'. It knows no provider.
--      The rows and columns for unknown and not_sent are added here, for
--      outcomes Core sets itself; the Phase 17 table has only provider events.
--      unknown gives way to any other fact and replaces only queued. not_sent
--      replaces only queued and unknown; with any other fact it is a conflict,
--      in either order.
--   2. private.advance_mail_communication applies it, from two triggers:
--      email_events, after insert: what the provider reported. That table
--        admits each event once. Opens, clicks and unknown types are no
--        delivery fact and stay there only.
--      email_send_logs, after a change of status: what Core learned by itself
--        when it claimed, settled or swept the mail, or replaced its receipt.
--        The record has no provider message id until Core knows the answer.
--        Every later change follows an event, which the first trigger took.
--   3. communication_events keeps the facts that are not the status:
--      complained_at: the provider's time of the complaint that Core received
--        first.
--      delivery_conflict: the first fact that contradicts the status. The status
--        keeps the fact that came first. This is the one repair case of the
--        message, opened at delivery_conflict_at. #898 owns the work on it.
--
-- For a receipt, the mail record may say sent after failed and then delivered.
-- The history says failed, with delivered as its conflict. Both are meant.
--
-- A mail with no history row changes nothing here. Its evidence stays in
-- email_events. A mail with more than one history row changes none of them: the
-- evidence does not say which person it is about (ADR-0219).
--
-- Facts recorded before this migration are not applied to rows that #554 wrote.
-- Such a row can stay queued, and a later fact is judged without the earlier
-- ones, so a contradiction across the gap opens no case. #563 owns the backfill.
--
-- The second trigger must run after refresh_mail_communication, which writes the
-- consent snapshot while the status is still queued. Triggers run by name.
--
-- Rights: nobody may call the two functions, and no role gains a right on the
-- history tables.
--
-- Locks: SHARE ROW EXCLUSIVE on email_events, then on email_send_logs, then
-- ACCESS EXCLUSIVE on communication_events, until COMMIT. A live webhook writes
-- the first two in that order, so the other order could deadlock with it. The
-- new checks scan communication_events once. Wait at most five seconds for each
-- lock.
--
-- Read-only check:
-- Check begins
-- SELECT (SELECT count(*) = 2 FROM pg_catalog.pg_trigger
--          WHERE tgfoid = to_regprocedure('private.advance_mail_communication()')
--            AND tgenabled = 'O')
--   AND NOT has_function_privilege('service_role', 'private.advance_mail_communication()', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270277100000_al556_delivery_facts.sql. The history stops
-- moving and keeps every fact, so the columns stay. This file can run again.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.communication_delivery_step(p_status text, p_fact text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN f.fact = p_status THEN 'keep'
    WHEN p_status = 'queued' THEN f.fact
    WHEN f.fact = 'unknown' THEN 'keep'
    WHEN p_status = 'unknown' THEN f.fact
    WHEN 'not_sent' IN (p_status, f.fact) THEN 'conflict'
    WHEN f.fact = 'sent' THEN 'keep'
    WHEN p_status IN ('sent', 'delayed') THEN f.fact
    WHEN f.fact = 'delayed' THEN 'keep'
    ELSE 'conflict'
  END
  FROM (SELECT CASE p_fact WHEN 'complained' THEN 'delivered' ELSE p_fact END AS fact) AS f;
$$;

CREATE FUNCTION private.advance_mail_communication()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_mail uuid;
  v_fact text;
  v_complained_at timestamptz;
  v_event record;
BEGIN
  IF TG_TABLE_NAME = 'email_events' THEN
    v_fact := CASE NEW.event_type
      WHEN 'email.sent' THEN 'sent'
      WHEN 'email.delivery_delayed' THEN 'delayed'
      WHEN 'email.delivered' THEN 'delivered'
      WHEN 'email.failed' THEN 'failed'
      WHEN 'email.bounced' THEN 'bounced'
      WHEN 'email.suppressed' THEN 'suppressed'
      WHEN 'email.complained' THEN 'complained'
    END;
    IF v_fact IS NULL THEN
      RETURN NULL;
    END IF;
    IF v_fact = 'complained' THEN
      v_complained_at := NEW.occurred_at;
    END IF;
    SELECT l.id INTO v_mail
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = NEW.tenant_id AND l.resend_message_id = NEW.resend_message_id;
  ELSE
    v_mail := NEW.id;
    v_fact := NEW.status;
  END IF;

  FOR v_event IN
    SELECT e.id, private.communication_delivery_step(e.status, v_fact) AS step
      FROM public.communication_events AS e
     WHERE e.tenant_id = NEW.tenant_id AND e.email_send_log_id = v_mail
       AND e.channel = 'email' AND e.direction = 'outbound'
       AND NOT EXISTS (SELECT FROM public.communication_events AS o
         WHERE o.tenant_id = e.tenant_id AND o.email_send_log_id = e.email_send_log_id
           AND o.id <> e.id)
     ORDER BY e.id
       FOR NO KEY UPDATE OF e
  LOOP
    UPDATE public.communication_events AS e
       SET status = CASE WHEN v_event.step IN ('keep', 'conflict') THEN e.status ELSE v_event.step END,
           complained_at = COALESCE(e.complained_at, v_complained_at),
           delivery_conflict = CASE WHEN v_event.step = 'conflict'
             THEN COALESCE(e.delivery_conflict, v_fact) ELSE e.delivery_conflict END,
           delivery_conflict_at = CASE WHEN v_event.step = 'conflict'
             THEN COALESCE(e.delivery_conflict_at, now()) ELSE e.delivery_conflict_at END,
           updated_at = now()
     WHERE e.id = v_event.id
       AND (v_event.step NOT IN ('keep', 'conflict')
         OR (v_event.step = 'conflict' AND e.delivery_conflict IS NULL)
         OR (v_complained_at IS NOT NULL AND e.complained_at IS NULL));
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.communication_delivery_step(text, text),
  private.advance_mail_communication()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER advance_mail_communication
  AFTER INSERT ON public.email_events
  FOR EACH ROW EXECUTE FUNCTION private.advance_mail_communication();

CREATE TRIGGER settle_mail_communication
  AFTER UPDATE OF status ON public.email_send_logs
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status
    AND NEW.status IN ('sent', 'failed', 'unknown', 'not_sent', 'suppressed')
    AND NEW.purpose IS NOT NULL AND OLD.resend_message_id IS NULL)
  EXECUTE FUNCTION private.advance_mail_communication();

ALTER TABLE public.communication_events
  ADD COLUMN IF NOT EXISTS complained_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_conflict text
    CONSTRAINT communication_events_delivery_conflict_check CHECK (delivery_conflict IN (
      'sent', 'delayed', 'delivered', 'failed', 'bounced', 'suppressed', 'complained', 'not_sent')),
  ADD COLUMN IF NOT EXISTS delivery_conflict_at timestamptz
    CONSTRAINT communication_events_delivery_conflict_time_check
      CHECK ((delivery_conflict IS NULL) = (delivery_conflict_at IS NULL));

CREATE OR REPLACE TRIGGER communication_events_delivery_facts
  BEFORE UPDATE OF complained_at, delivery_conflict, delivery_conflict_at ON public.communication_events
  FOR EACH ROW WHEN (
    (OLD.complained_at IS NOT NULL AND NEW.complained_at IS DISTINCT FROM OLD.complained_at)
    OR (OLD.delivery_conflict IS NOT NULL
      AND (NEW.delivery_conflict, NEW.delivery_conflict_at)
        IS DISTINCT FROM (OLD.delivery_conflict, OLD.delivery_conflict_at)))
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.communication_events ENABLE ALWAYS TRIGGER communication_events_delivery_facts;

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'communication_events', field_key, surface, false, false, false, 'care'
FROM unnest(ARRAY['complained_at', 'delivery_conflict', 'delivery_conflict_at']) AS field(field_key)
CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS surfaces(surface)
ON CONFLICT (record_type, field_key, surface, tenant_id) DO NOTHING;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
