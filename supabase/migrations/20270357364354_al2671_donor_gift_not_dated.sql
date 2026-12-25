-- AL-2671 (foundation review, final check A-5): the donor's giving history can
-- tell a paid gift that has no gift date yet.
--
-- The organization dates a gift. Until it has, donations.gift_date holds the
-- day of the intake, and the donor read that day as the date of the gift while
-- staff read "No gift date yet, Started ...". public.donor_portal_gift_page now
-- gives the date of the staged gift beside its status, so the portal can say
-- "Started" as well. public.donor_own_gift_page passes it on and does not
-- change.
--
-- Who may read what does not change: the same donor, the same gifts. The
-- running release ignores a key it does not know, and the new release keeps the
-- date it shows today when the key is absent.
--
-- The function keeps its signature, result columns, owner, grants, security,
-- volatility and search path. It is changed in place from the definition in
-- force, and the file stops if that is not the one expected.
--
-- Locks: catalog only, on one function. No table is locked and no row is read
-- or written.
--
-- Recovery. This file runs in one transaction. A second run stops at its block
-- ("Unexpected definition") and changes nothing. It has committed when this
-- read-only check is true:
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure),
--          '''gift_date'',s.gift_date') > 0 AS committed;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-gift-not-dated.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure;
  before CONSTANT text := $old$jsonb_build_object('status',s.status)$old$;
  after CONSTANT text := $new$jsonb_build_object('status',s.status,'gift_date',s.gift_date)$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

COMMIT;
