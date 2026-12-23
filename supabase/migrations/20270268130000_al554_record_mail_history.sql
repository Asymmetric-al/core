-- AL-554. A mail record and its communication history commit together. When the
-- gateway opens a record in email_send_logs, this trigger writes the one header
-- and its gift relation, when the record names a gift, in the same transaction, so
-- no caller can forget it. An error here refuses the open, and no mail goes out
-- without its row. The receipt version is reachable through the mail record until
-- #558 adds that relation. The status stays at its first value until #556.
--
-- The history names the donor's Party. For account-access mail it names the
-- login's Party in the organization, or the login itself while it is a live
-- member. A staff alert always names the login, never its Party, because it must
-- not show on a CRM person (Phase 8 A4). No address is held.
--
-- These mails leave no row, and are sent as before:
--   test_send: a test is not history (ADR-0218).
--   auth_registration, auth_invitation, auth_account_claim: the record names no
--     recipient that the history accepts.
--   auth_recovery and the auth_address_* mails to a login with neither a Party
--     nor a live membership here.
--   operator_notification and approval_notice to a login without a live
--     membership here, whatever its Party.
-- A purpose in neither list raises case_not_found.
--
-- The gateway opens a record as pending, suppressed or not_sent. The trigger
-- covers those three. A record copied in with a later status is not an open.
--
-- The lookups lock the link or membership they rely on, so a change made at the
-- same moment waits and cannot fail the send between the lookup and the insert.
--
-- Rights: the function runs as its owner and nobody may call it. No role gains a
-- right on the history tables. Existing mail records are not read or changed.
--
-- Lock: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on email_send_logs until COMMIT,
-- without a scan. Wait at most five seconds for it.
--
-- Read-only check:
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_trigger
--                 WHERE tgrelid = 'public.email_send_logs'::regclass
--                   AND tgname = 'record_mail_communication' AND tgenabled = 'O')
--   AND NOT has_function_privilege('service_role', 'private.record_mail_communication()', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270268130000_al554_record_mail_history.sql. It stops the
-- capture and keeps every row already written.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.record_mail_communication()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_kind text;
  v_retention text;
  v_party uuid;
  v_login uuid;
  v_event uuid;
BEGIN
  CASE NEW.purpose
    WHEN 'receipt', 'updated_receipt', 'correction_notice' THEN
      v_kind := NEW.purpose;
      v_retention := 'official';
    WHEN 'approval_notice', 'operator_notification' THEN
      v_kind := 'crm_alert';
      v_retention := 'operational';
    WHEN 'auth_recovery', 'auth_address_change_current', 'auth_address_change_new', 'auth_address_changed' THEN
      v_kind := 'account_access';
      v_retention := 'operational';
    WHEN 'test_send', 'auth_registration', 'auth_invitation', 'auth_account_claim' THEN
      RETURN NULL;
  END CASE;

  IF NEW.recipient_kind = 'donor' THEN
    SELECT d.party_id INTO v_party
      FROM public.donors AS d
     WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.recipient_id;
  ELSE
    v_login := NEW.recipient_id;
    IF NEW.recipient_kind = 'profile' THEN
      SELECT p.user_id INTO v_login FROM public.profiles AS p WHERE p.id = NEW.recipient_id;
    END IF;

    IF v_kind = 'account_access' THEN
      SELECT a.party_id INTO v_party
        FROM public.account_links AS a
       WHERE a.tenant_id = NEW.tenant_id AND a.user_id = v_login
         FOR KEY SHARE;
    END IF;
    IF v_party IS NULL THEN
      PERFORM FROM authz.memberships AS m
        WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_login AND m.is_active
        ORDER BY m.id
        LIMIT 1
          FOR SHARE;
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.communication_events (
    tenant_id, recipient_kind, recipient_party_id, recipient_user_id, direction, channel, kind,
    reason, status, occurred_at, email_send_log_id, retention_class, actor_kind, correlation_id,
    idempotency_key
  ) VALUES (
    NEW.tenant_id,
    CASE WHEN v_party IS NULL AND v_login IS NOT NULL THEN 'login' ELSE 'party' END,
    v_party,
    CASE WHEN v_party IS NULL THEN v_login END,
    'outbound', 'email', v_kind, NEW.purpose,
    CASE NEW.status WHEN 'pending' THEN 'queued' ELSE NEW.status END,
    NEW.requested_at, NEW.id, v_retention, 'system', NEW.correlation_id::uuid,
    'email/' || NEW.id::text
  )
  RETURNING id INTO v_event;

  IF NEW.staged_gift_id IS NOT NULL THEN
    INSERT INTO public.communication_event_relations (tenant_id, event_id, related_type, related_id)
    VALUES (NEW.tenant_id, v_event, 'gift', NEW.staged_gift_id);
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.record_mail_communication()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER record_mail_communication
  AFTER INSERT ON public.email_send_logs
  FOR EACH ROW WHEN (NEW.purpose IS NOT NULL AND NEW.status IN ('pending', 'suppressed', 'not_sent'))
  EXECUTE FUNCTION private.record_mail_communication();

COMMIT;
