-- AL-3648. A receipt is not emailed to a donor marked do-not-email.
--
-- The email consent gate decides that, in packages/api/src/email/consent.ts.
-- This migration makes the staff reader agree with it. A stopped receipt can be
-- sent again when public.staff_receipt_delivery_states(uuid[], boolean) says the
-- block is gone. It looked at do-not-contact and the hard suppressions only, so
-- it would offer staff a send that the gate refuses again. It now also asks that
-- do-not-email is off.
--
-- The function is patched from its definition in the database. The migration
-- stops if the line it replaces is not there exactly once. Signature, owner,
-- marks and grants do not change. No row is read or written, nothing is sent,
-- and a receipt that was stopped or sent before stays as it is.
--
-- The release before this one keeps working: its reader is stricter for a donor
-- marked do-not-email whose receipt was already stopped for another reason.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('public.staff_receipt_delivery_states(uuid[], boolean)'::regprocedure)
--   LIKE '%d.do_not_email IS NOT TRUE%';
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270271170000_al3648_receipt_do_not_email.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  v_target CONSTANT REGPROCEDURE := 'public.staff_receipt_delivery_states(uuid[], boolean)';
  v_before CONSTANT TEXT := 'AND d.do_not_contact IS NOT TRUE';
  v_after CONSTANT TEXT := 'AND d.do_not_contact IS NOT TRUE AND d.do_not_email IS NOT TRUE';
  v_definition TEXT := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one "%" in %', v_before, v_target;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_before, v_after);
END
$patch$;

COMMIT;
