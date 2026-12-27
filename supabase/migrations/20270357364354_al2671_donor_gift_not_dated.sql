-- AL-2671 (foundation review, final check A-5 and A-7): the donor's giving
-- history can tell a paid gift that has no gift date yet, and a voided gift
-- keeps the amount that was given.
--
--   * The organization dates a gift. Until it has, donations.gift_date holds
--     the day of the intake, and the donor read that day as the date of the
--     gift while staff read "No gift date yet, Started ...".
--     public.donor_portal_gift_page now gives the date of the staged gift
--     beside its status, so the portal can say "Started" as well.
--   * given_amount_cents and fee_cover_given_cents are what was given for a
--     line, before refunds and disputes. A void writes an entry over what is
--     left of each line, and that entry was counted, so a voided gift read as
--     nothing given, or as its refunded part. The void entry is left out now.
--     Only an imported gift can be voided, so no other gift reads differently.
--     Corrections and write-offs count as before.
--
-- public.donor_own_gift_page passes both on and does not change.
--
-- Who may read what does not change: the same donor, the same gifts. The
-- running release ignores a key it does not know, and the new release keeps the
-- date it shows today when the key is absent.
--
-- The function keeps its signature, result columns, owner, grants, security,
-- volatility and search path. It is changed in place from the definition in
-- force, at two places, and the file stops if either is not the one expected.
--
-- Locks: catalog only, on one function. No table is locked and no row is read
-- or written.
--
-- Recovery. This file runs in one transaction. A second run stops at its block
-- ("Unexpected definition") and changes nothing. It has committed when this
-- read-only check is true:
-- Check begins
-- SELECT pg_catalog.strpos(d.definition, '''gift_date'',s.gift_date') > 0
--    AND pg_catalog.strpos(d.definition, '''dispute_reinstatement'',''void'')') > 0 AS committed
--   FROM (SELECT pg_catalog.pg_get_functiondef(
--          'public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure) AS definition) AS d;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-gift-not-dated.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure;
  edits CONSTANT text[] := ARRAY[
    [$old$jsonb_build_object('status',s.status)$old$,
     $new$jsonb_build_object('status',s.status,'gift_date',s.gift_date)$new$],
    [$old$NOT IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement')$old$,
     $new$NOT IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement','void')$new$]
  ];
  edit text[];
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  FOREACH edit SLICE 1 IN ARRAY edits LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, edit[1])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    definition := pg_catalog.replace(definition, edit[1], edit[2]);
  END LOOP;
  EXECUTE definition;
END
$patch$;

COMMIT;
