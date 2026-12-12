-- AL-2671: a legal entity's receipt counter moves by exactly one.
--
-- Every posting command takes a receipt number inside the posting
-- transaction: it inserts the legal entity's row of
-- public.legal_entity_receipt_sequences or adds exactly one to next_number,
-- and the posted gift's receipt facts carry the number before the step. So a
-- legal entity's receipt numbers are consecutive by design. The trigger
-- function private.receipt_sequence_monotonic refused only an update whose
-- next_number did not increase, and accepted any forward jump (+2 or +1000,
-- as the owner or as tenant_guard), which would leave receipt numbers that no
-- receipt ever carries.
--
-- This replaces the body only: an update must set next_number to the old
-- value plus one, on the same organization and legal entity, and is refused
-- otherwise with 23514 receipt_sequence_must_advance_by_exactly_one. Delete
-- and truncate stay refused as receipt_sequence_immutable. The INSERT's
-- starting value is left open on purpose: an organization that brings its
-- numbering from another system starts its counter above one.
--
-- Same name, owner (postgres), marks (VOLATILE, PARALLEL UNSAFE, SECURITY
-- INVOKER, search_path = ''), grants (EXECUTE for the owner only) and
-- triggers (legal_entity_receipt_sequences_monotonic, BEFORE UPDATE OR
-- DELETE FOR EACH ROW, and legal_entity_receipt_sequences_no_truncate,
-- BEFORE TRUNCATE FOR EACH STATEMENT, both ENABLE ALWAYS): CREATE OR REPLACE
-- keeps the owner, the grants and the triggers. No table, column or caller
-- changes. Locks: the function's catalog row only; a trigger already running
-- keeps the definition it started with.
--
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('private.receipt_sequence_monotonic()'::regprocedure)
--          LIKE '%OLD.next_number + 1%' AS steps_by_one;
-- Check ends
--
-- Down (restores the 20261130051100 definition), run as the migrating
-- postgres role:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- CREATE OR REPLACE FUNCTION private.receipt_sequence_monotonic()
-- RETURNS TRIGGER
-- LANGUAGE plpgsql
-- VOLATILE
-- PARALLEL UNSAFE
-- SECURITY INVOKER
-- SET search_path = ''
-- AS $$
-- BEGIN
--   IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
--     RAISE EXCEPTION 'receipt_sequence_immutable'
--       USING ERRCODE = '23514',
--             DETAIL = 'Receipt sequences are monotonic and never deleted or truncated.';
--   END IF;
--
--   IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
--      OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
--      OR NEW.next_number <= OLD.next_number THEN
--     RAISE EXCEPTION 'receipt_sequence_non_monotonic'
--       USING ERRCODE = '23514',
--             DETAIL = 'Receipt sequence numbers must strictly increase and never reuse a number.';
--   END IF;
--
--   RETURN NEW;
-- END;
-- $$;
--
-- COMMIT;
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.receipt_sequence_monotonic()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'receipt_sequence_immutable'
      USING ERRCODE = '23514',
            DETAIL = 'Receipt sequences are monotonic and never deleted or truncated.';
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.legal_entity_id IS DISTINCT FROM OLD.legal_entity_id
     OR NEW.next_number IS DISTINCT FROM OLD.next_number + 1 THEN
    RAISE EXCEPTION 'receipt_sequence_must_advance_by_exactly_one'
      USING ERRCODE = '23514',
            DETAIL = 'A legal entity''s receipt numbers are consecutive: an update sets next_number to its previous value plus one, for the same organization and legal entity.';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
