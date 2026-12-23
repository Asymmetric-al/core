-- AL-555. The communication history keeps why each message was allowed or
-- stopped. The consent gate runs once in each delivery attempt and its answer
-- is stored in email_send_logs.consent. This migration copies that answer to
-- communication_events.consent_snapshot in the same transaction. It decides
-- nothing and does not read suppressions again (ADR-0220).
--
--   1. private.mail_consent_snapshot builds version 1: the gate's fields under
--      the gate's names, snapshot_version, and the donor's preferred language
--      if it reads as a language tag. Other recipients have no language.
--   2. private.record_mail_communication, from AL-554, writes it with the row.
--   3. A new trigger carries a later answer over while the mail record was
--      still pending. A mail stopped at a later attempt then reads suppressed
--      in the history too. An attempt that may have reached the provider keeps
--      its first snapshot, and a mail record without a history row gets none.
--   4. public.mail_delivery_claim keeps the answer that let a later attempt go,
--      as it already kept a refusal. The answer from the open stays under
--      at_open, and one at_open never holds another. A mail record accepts no
--      address, so an answer that holds an at sign is not kept.
--
-- A snapshot must never stop a mail. Only named fields are copied. Text the
-- history does not accept becomes null, or 'other' for a suppression type.
--
-- The two existing functions are patched from their definition in the database.
-- The migration stops if a line it replaces is not there exactly once. Their
-- signatures, owners, marks and grants do not change. Nobody may call the new functions,
-- and no role gains a right on the history tables. No row is rewritten.
--
-- Lock: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on email_send_logs until
-- COMMIT, without a scan. Wait at most five seconds for it.
--
-- Read-only check:
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_trigger
--                 WHERE tgrelid = 'public.email_send_logs'::regclass
--                   AND tgname = 'refresh_mail_communication' AND tgenabled = 'O')
--   AND NOT has_function_privilege('service_role', 'private.refresh_mail_communication()', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270277040000_al555_consent_snapshot.sql. It keeps every
-- snapshot already written.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.mail_consent_fields(p_value jsonb, p_fields text[])
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'object' THEN
    RETURN 'null';
  END IF;

  RETURN (
    SELECT coalesce(jsonb_object_agg(f.key, CASE
      WHEN f.key = 'flags' THEN
        private.mail_consent_fields(f.value, '{donor_found,do_not_contact,do_not_email}')
      WHEN f.key = 'at_open' THEN
        private.mail_consent_fields(f.value, array_remove(p_fields, 'at_open'))
      WHEN f.key = 'suppressions' AND jsonb_typeof(f.value) = 'array' THEN (
        SELECT coalesce(
          jsonb_agg(private.mail_consent_fields(s.value, '{id,type,group_id}') ORDER BY s.position), '[]')
          FROM jsonb_array_elements(f.value) WITH ORDINALITY AS s(value, position))
      WHEN jsonb_typeof(f.value) IN ('object', 'array') THEN 'null'
      WHEN jsonb_typeof(f.value) = 'string'
           AND (f.value #>> '{}') !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$' THEN
        CASE WHEN f.key IN ('suppression_type', 'type') THEN '"other"'::jsonb ELSE 'null' END
      ELSE f.value
    END), '{}')
      FROM jsonb_each(p_value) AS f
     WHERE f.key = ANY (p_fields)
  );
END;
$$;

CREATE FUNCTION private.mail_consent_snapshot(p_record public.email_send_logs)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN jsonb_typeof(p_record.consent) = 'object' THEN
    private.mail_consent_fields(p_record.consent, '{allowed,reason,suppression_type,flags,suppressions,suppression_group_id,message_type,rule_version,at_open}')
    || jsonb_build_object('snapshot_version', 1)
    || private.mail_consent_fields(
         jsonb_build_object('preferred_language', (
           SELECT d.preferred_language
             FROM public.donors AS d
            WHERE p_record.recipient_kind = 'donor'
              AND d.tenant_id = p_record.tenant_id AND d.id = p_record.recipient_id
              AND d.preferred_language ~ '^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8}){0,3}$')),
         '{preferred_language}')
  END;
$$;

DO $patch$
DECLARE
  v_edit RECORD;
  v_definition TEXT;
BEGIN
  FOR v_edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        (1, 'private.record_mail_communication()',
         '    idempotency_key
  ) VALUES (',
         '    idempotency_key, consent_snapshot
  ) VALUES ('),
        (2, 'private.record_mail_communication()',
         '    ''email/'' || NEW.id::text',
         '    ''email/'' || NEW.id::text, private.mail_consent_snapshot(NEW)'),
        (3, 'public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)',
         'consent = p_consent || pg_catalog.jsonb_build_object(''at_open'', l.consent)',
         'consent = p_consent || pg_catalog.jsonb_build_object(''at_open'', COALESCE(l.consent->''at_open'', l.consent))'),
        (4, 'public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)',
         '         claimed_at = v_now,',
         '         claimed_at = v_now,
         consent = CASE
           WHEN p_consent <> l.consent - ''at_open'' AND pg_catalog.strpos(p_consent::text, ''@'') = 0
             THEN p_consent || pg_catalog.jsonb_build_object(''at_open'', COALESCE(l.consent->''at_open'', l.consent))
           ELSE l.consent
         END,')
      ) AS e(step, target, before, after)
     ORDER BY e.step
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(v_edit.target::REGPROCEDURE);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_edit.before)) <> 2 THEN
      RAISE EXCEPTION 'Expected exactly one "%" in %', v_edit.before, v_edit.target;
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_edit.before, v_edit.after);
  END LOOP;
END
$patch$;

CREATE FUNCTION private.refresh_mail_communication()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.communication_events AS e
     SET consent_snapshot = private.mail_consent_snapshot(NEW),
         status = CASE NEW.status WHEN 'suppressed' THEN 'suppressed' ELSE e.status END,
         updated_at = now()
   WHERE e.tenant_id = NEW.tenant_id AND e.email_send_log_id = NEW.id AND e.status = 'queued';
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.mail_consent_fields(jsonb, text[]),
  private.mail_consent_snapshot(public.email_send_logs), private.refresh_mail_communication()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER refresh_mail_communication
  AFTER UPDATE OF consent ON public.email_send_logs
  FOR EACH ROW WHEN (OLD.status = 'pending' AND NEW.purpose IS NOT NULL
    AND NEW.consent IS DISTINCT FROM OLD.consent)
  EXECUTE FUNCTION private.refresh_mail_communication();

COMMIT;
