-- Rollback of 20270357384100_al2671_r66_imported_gifts_on_contributions.sql:
-- drops public.staff_gift_list and puts public.staff_giving_report_snapshot
-- back as it was before it.
--
-- Roll it back in either order with the application. Without
-- public.staff_gift_list the application lists the gifts of
-- public.staff_contribution_list, as the release before it did.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.staff_gift_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer);

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_giving_report_snapshot(text,date,date,jsonb,integer)'::regprocedure;
  before CONSTANT text := $old$                      'gifts_without_donation', pg_catalog.count(*) FILTER (WHERE o.donation_id IS NULL),
                      'posted_gift_ids', COALESCE(
                        pg_catalog.json_agg(o.gift_id ORDER BY o.gift_id)
                          FILTER (WHERE o.donation_id IS NULL),
                        '[]'::json)
                    )
               FROM (SELECT DISTINCT k.gift_no, k.id AS gift_id,
                            CASE WHEN k.posted THEN h.donation_id ELSE k.id END AS donation_id
$old$;
  after CONSTANT text := $new$                      'gifts_without_donation', pg_catalog.count(*) FILTER (WHERE o.donation_id IS NULL)
                    )
               FROM (SELECT DISTINCT k.gift_no,
                            CASE WHEN k.posted THEN h.donation_id ELSE k.id END AS donation_id
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

NOTIFY pgrst, 'reload schema';

COMMIT;
