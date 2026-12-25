-- Rollback of 20270357368000_al2671_returned_gift_reason.sql: puts the function
-- back as it was before it. Stored sentences stay as they are: "Full amount
-- returned before posting." is true of each of those gifts, and the audit entry
-- of the closing still says what closed it.
--
-- Roll it back in either order with the application: each release works with
-- either database.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.settle_returned_staged_gift(uuid,uuid,text,uuid)'::regprocedure;
  before CONSTANT text := $old$
      ELSE 'Full amount returned before posting.'
$old$;
  after CONSTANT text := $new$
      WHEN refunded_total = 0 THEN 'Full amount reversed by a lost payment dispute before posting.'
      ELSE 'Full amount returned by refunds and a lost payment dispute before posting.'
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

COMMIT;
