-- Rollback of 20270357364000_al2671_gift_labels_and_vacuum.sql: puts the two
-- functions and the two tables' autovacuum setting back as they were before it.
--
-- Roll it back in either order with the application: each release works with
-- either database.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.posted_gift_lines RESET (autovacuum_vacuum_insert_scale_factor);
ALTER TABLE public.posted_gifts RESET (autovacuum_vacuum_insert_scale_factor);

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_posted_contribution_rows(uuid,uuid[])'::regprocedure;
  before CONSTANT text := $old$             (pg_catalog.to_jsonb(l) - 'donation_id')
               || pg_catalog.jsonb_build_object('correction_cents', (
                    SELECT COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)
                      FROM gifts AS g
                      JOIN public.posted_gift_lines AS pl
                        ON pl.tenant_id = g.tenant_id
                       AND pl.posted_gift_id = g.id
                       AND pl.line_number = l.line_number
                      JOIN public.posted_gift_entries AS e
                        ON e.tenant_id = g.tenant_id
                       AND e.posted_gift_id = g.id
                       AND e.entry_kind = 'correction_delta'
                     WHERE g.donation_id = l.donation_id
                       AND (e.posted_gift_line_id = pl.id
                            OR (e.posted_gift_line_id IS NULL
                                AND NOT EXISTS (
                                  SELECT 1
                                    FROM public.posted_gift_lines AS earlier
                                   WHERE earlier.tenant_id = pl.tenant_id
                                     AND earlier.posted_gift_id = pl.posted_gift_id
                                     AND earlier.line_number < pl.line_number
                                )
                                AND NOT EXISTS (
                                  SELECT 1
                                    FROM public.posted_gift_successors AS s
                                   WHERE s.tenant_id = e.tenant_id
                                     AND s.posted_gift_id = e.posted_gift_id
                                     AND s.action = 'imported_void'
                                     AND s.id::text = e.source_key
                                )))
                  ))
$old$;
  after CONSTANT text := $new$             pg_catalog.to_jsonb(l) - 'donation_id'
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.donor_annual_activity(integer)'::regprocedure;
  before CONSTANT text := $old$'No fund'$old$;
  after CONSTANT text := $new$'General fund'$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 3 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

COMMIT;
