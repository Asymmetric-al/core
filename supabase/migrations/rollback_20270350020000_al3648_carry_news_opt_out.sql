-- Rolls back 20270350020000_al3648_carry_news_opt_out.sql.
--
-- This restores the earlier body of
-- private.finish_address_change_request(uuid, uuid, uuid, boolean, timestamptz),
-- with the same signature, owner and grants, and drops the copy. It deletes no
-- row: an opt-out that was carried to a new sign-in address keeps stopping news.
-- After it, a change of sign-in e-mail leaves the opt-out at the old address.
-- No application code calls the dropped function.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  v_target CONSTANT REGPROCEDURE := 'private.finish_address_change_request(uuid, uuid, uuid, boolean, timestamptz)';
  v_before CONSTANT TEXT := $old$  IF p_applied THEN
    PERFORM private.carry_news_opt_outs(
      v_change.user_id, v_change.current_email_normalized, v_change.new_email_normalized);
  END IF;
$old$;
  v_definition TEXT := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one "%" in %', v_before, v_target;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_before, '');
END
$patch$;

DROP FUNCTION private.carry_news_opt_outs(UUID, TEXT, TEXT);

COMMIT;
