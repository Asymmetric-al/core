-- Rollback of 20270357364354_al2671_donor_gift_not_dated.sql: puts
-- public.donor_portal_gift_page back as it was before it.
--
-- Roll it back in either order with the application: each release works with
-- either database. A voided gift then reads $0.00 again on the donor's list.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure;
  edits CONSTANT text[] := ARRAY[
    [$old$jsonb_build_object('status',s.status,'gift_date',s.gift_date)$old$,
     $new$jsonb_build_object('status',s.status)$new$],
    [$old$NOT IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement','void')$old$,
     $new$NOT IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement')$new$]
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
