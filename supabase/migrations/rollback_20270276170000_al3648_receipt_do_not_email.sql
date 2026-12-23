-- Rollback of 20270276170000_al3648_receipt_do_not_email.sql.
--
-- Restores the earlier body of the staff receipt reader, with its owner, marks
-- and grants unchanged. No row is written. Roll back the application first: while
-- its gate still stops receipts for do-not-email, this reader would offer staff a
-- send that is refused again.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  v_target CONSTANT REGPROCEDURE := 'public.staff_receipt_delivery_states(uuid[], boolean)';
  v_before CONSTANT TEXT := 'AND d.do_not_contact IS NOT TRUE AND d.do_not_email IS NOT TRUE';
  v_after CONSTANT TEXT := 'AND d.do_not_contact IS NOT TRUE';
  v_definition TEXT := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one "%" in %', v_before, v_target;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_before, v_after);
END
$patch$;

COMMIT;
