-- AL-555. public.mail_delivery_claim keeps the answer that let a later first call
-- go, as it already kept a refusal. One at_open never holds another.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  v_edit RECORD;
  v_definition TEXT;
BEGIN
  FOR v_edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        (1, 'public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)',
         'consent = p_consent || pg_catalog.jsonb_build_object(''at_open'', l.consent)',
         'consent = p_consent || pg_catalog.jsonb_build_object(''at_open'', COALESCE(l.consent->''at_open'', l.consent))'),
        (2, 'public.mail_delivery_claim(uuid, uuid, text, jsonb, text, text, boolean)',
         '         claimed_at = v_now,',
         '         claimed_at = v_now,
         consent = CASE
           WHEN NOT v_repeat AND p_consent <> l.consent - ''at_open''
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

COMMIT;
