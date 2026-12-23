-- Rolls back 20270313020000_al3648_receipt_do_not_email.sql.
--
-- Roll the application back first: its settings page reads
-- public.donor_own_news_opt_out(). This restores the earlier bodies of
-- public.staff_receipt_delivery_states(uuid[], boolean) and
-- public.update_donor_portal_profile(uuid, jsonb, jsonb), with the same
-- signatures, owner and grants, and drops the reader and the address helper. It
-- deletes no row and sets no flag. An opt-out from news that a donor recorded
-- keeps stopping news. The choices the migration converted from do_not_email
-- stay opt-outs from news too, so those donors keep their receipts.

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
        (1, 'public.update_donor_portal_profile(uuid, jsonb, jsonb)',
$old$  IF v_news_opt_out IS NOT NULL THEN
    v_news_key := private.donor_mail_key(p_tenant_id, v_donor_id);
    IF v_news_opt_out AND v_news_key IS NULL THEN
      RAISE EXCEPTION 'update_donor_portal_profile: no email address for this donor'
        USING ERRCODE = '22023', HINT = 'no_email_address';
    END IF;
    IF v_news_opt_out THEN
      INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
      VALUES (p_tenant_id, v_news_key, 'unsubscribe', 'user')
      ON CONFLICT (tenant_id, email, suppression_type, group_id) DO NOTHING;
    ELSE
      DELETE FROM public.email_suppressions AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.email = v_news_key
         AND s.suppression_type = 'unsubscribe'
         AND s.group_id IS NULL;
    END IF;
  END IF;

  IF v_avatar_requested THEN
$old$,
$new$  IF v_avatar_requested THEN
$new$),
        (2, 'public.update_donor_portal_profile(uuid, jsonb, jsonb)',
$old$CASE WHEN v_news_opt_out IS FALSE THEN FALSE ELSE d.do_not_email END$old$,
$new$CASE WHEN v_donor_fields ? 'do_not_email' THEN (v_donor_fields->>'do_not_email')::BOOLEAN ELSE d.do_not_email END$new$),
        (3, 'public.update_donor_portal_profile(uuid, jsonb, jsonb)',
$old$  v_news_choice := COALESCE(v_donor_fields -> 'news_opt_out', v_donor_fields -> 'do_not_email');
  IF v_news_choice IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(v_news_choice) IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'update_donor_portal_profile: the news choice is on or off'
        USING ERRCODE = '22023', HINT = 'invalid_news_choice';
    END IF;
    v_news_opt_out := v_news_choice::BOOLEAN;
  END IF;

  IF v_donor_patch ? 'avatar_asset_id' THEN
$old$,
$new$  IF v_donor_patch ? 'avatar_asset_id' THEN
$new$),
        (4, 'public.update_donor_portal_profile(uuid, jsonb, jsonb)',
$old$  v_rows INTEGER;
  v_news_choice JSONB;
  v_news_opt_out BOOLEAN;
  v_news_key TEXT;
$old$,
$new$  v_rows INTEGER;
$new$),
        (5, 'public.staff_receipt_delivery_states(uuid[], boolean)',
$old$AND d.do_not_contact IS NOT TRUE AND d.do_not_email IS NOT TRUE$old$,
$new$AND d.do_not_contact IS NOT TRUE$new$)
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

DROP FUNCTION public.donor_own_news_opt_out();
DROP FUNCTION private.donor_mail_key(UUID, UUID);

COMMIT;
