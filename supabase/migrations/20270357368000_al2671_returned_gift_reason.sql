-- LOCK-REVIEWED: issue=AL-2671 The last statement updates public.staged_gifts once, only the rows that hold one of two fixed sentences. It reads the table once and locks only the rows it changes; reads and other writes go on.
-- AL-2671 (foundation review FR-162): one sentence for a gift that was returned
-- before posting.
--
-- private.settle_returned_staged_gift closes an unposted gift whose whole
-- amount went back. It stored one of two longer sentences in
-- staged_gifts.review_reason when the gift closed as "voided". It now stores
-- "Full amount returned before posting." for both. The sentence for a gift
-- closed as "refunded" stays. Rows that hold a longer sentence get the new one.
--
-- No screen shows the sentence of a closed gift, and nothing compares it. The
-- status, the amounts and the audit entry, which says what closed the gift, are
-- as before.
--
-- The function keeps its signature, owner, grants, security, volatility and
-- search path. It is changed in place from the definition in force, and the
-- file stops if that is not the one expected.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
--   SELECT pg_catalog.strpos(p.prosrc, 'Full amount returned before posting.') > 0
--       AS committed
--     FROM pg_catalog.pg_proc AS p
--    WHERE p.oid = pg_catalog.to_regprocedure(
--            'private.settle_returned_staged_gift(uuid,uuid,text,uuid)');
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.settle_returned_staged_gift(uuid,uuid,text,uuid)'::regprocedure;
  before CONSTANT text := $old$
      WHEN refunded_total = 0 THEN 'Full amount reversed by a lost payment dispute before posting.'
      ELSE 'Full amount returned by refunds and a lost payment dispute before posting.'
$old$;
  after CONSTANT text := $new$
      ELSE 'Full amount returned before posting.'
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

UPDATE public.staged_gifts
   SET review_reason = 'Full amount returned before posting.'
 WHERE review_reason IN (
         'Full amount reversed by a lost payment dispute before posting.',
         'Full amount returned by refunds and a lost payment dispute before posting.'
       );

COMMIT;
