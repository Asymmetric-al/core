-- Rollback of 20270357368000_al2671_donor_gift_not_dated.sql: puts
-- public.donor_portal_gift_page back as it was before it.
--
-- Roll it back in either order with the application: each release works with
-- either database.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure;
  before CONSTANT text := $old$jsonb_build_object('status',s.status,'gift_date',s.gift_date)$old$;
  after CONSTANT text := $new$jsonb_build_object('status',s.status)$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

COMMIT;
