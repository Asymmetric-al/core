-- Down for 20270271140000_al555_consent_snapshot.sql. New mail stops writing
-- snapshots. The snapshots already written stay.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP TRIGGER refresh_mail_communication ON public.email_send_logs;
DROP FUNCTION private.refresh_mail_communication();

DO $patch$
DECLARE
  v_edit RECORD;
  v_definition TEXT;
BEGIN
  FOR v_edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        (1, 'private.record_mail_communication()',
         '    idempotency_key, consent_snapshot
  ) VALUES (',
         '    idempotency_key
  ) VALUES ('),
        (2, 'private.record_mail_communication()',
         '    ''email/'' || NEW.id::text, private.mail_consent_snapshot(NEW)',
         '    ''email/'' || NEW.id::text'),
        (3, 'public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)',
         'consent = p_consent || pg_catalog.jsonb_build_object(''at_open'', COALESCE(l.consent->''at_open'', l.consent))',
         'consent = p_consent || pg_catalog.jsonb_build_object(''at_open'', l.consent)'),
        (4, 'public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)',
         '         claimed_at = v_now,
         consent = CASE
           WHEN p_consent <> l.consent - ''at_open'' AND pg_catalog.strpos(p_consent::text, ''@'') = 0
             THEN p_consent || pg_catalog.jsonb_build_object(''at_open'', COALESCE(l.consent->''at_open'', l.consent))
           ELSE l.consent
         END,',
         '         claimed_at = v_now,')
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

DROP FUNCTION private.mail_consent_snapshot(public.email_send_logs);
DROP FUNCTION private.mail_consent_fields(jsonb, text[]);
COMMIT;
