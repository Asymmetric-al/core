-- LOCK-REVIEWED: issue=AL-2671 The second DO block replaces the function public.staff_posted_contribution_rows, whose text reads public.posted_gift_lines, public.posted_gift_entries and public.posted_gift_successors. The block itself reads and locks no table.
-- AL-2671 (foundation review FR-140, FR-144 and FR-147): labels of a gift, and
-- when the posted gift tables are vacuumed.
--
-- 1. public.donor_annual_activity calls a gift without a fund or a worker
--    "No fund", as the rest of the product does. It said "General fund", which
--    is also a name an organization can give a real fund. A fund with that name
--    keeps it. The answer is computed for each download and stored nowhere, so
--    no statement, receipt or receipt file that exists changes.
-- 2. public.staff_posted_contribution_rows gives each line of a posted gift
--    "correction_cents": what staff corrections added to or took from it. With
--    it a staff screen judges a refund by the corrected amount. A gift lowered
--    from 100.00 to 80.00 and refunded 80.00 read "Reversed" and "Partially
--    refunded", and one raised to 120.00 and refunded 100.00 read "Refunded".
--    An older correction names no line and changed the gift as a whole: it
--    counts once, with the first line. An older void was stored the same way
--    and is left out, as a void of today is: it does not correct the amount.
--    The running release reads the lines by name and passes over the new one.
-- 3. public.posted_gifts and public.posted_gift_lines are vacuumed after the
--    server's fixed number of new rows (1,000 by default), whatever their size.
--    The default adds a fifth of the table to that number, so after a large
--    import a staff report kept reading the new pages one by one until then.
--    Such a vacuum reads only the pages that changed, and both tables have
--    B-tree indexes only, which it need not scan when no row is dead.
--
-- Both functions keep their signature, result columns, owner, grants, security,
-- volatility and search path. They are changed in place from the definition in
-- force, and the file stops if that is not the one expected.
--
-- Locks: catalog only for the functions. ALTER TABLE ... SET of an autovacuum
-- option takes SHARE UPDATE EXCLUSIVE on each of the two tables until this
-- transaction commits. That lock blocks neither reads nor writes. It waits for,
-- and holds up, only a vacuum, an analyze, an index build or another ALTER
-- TABLE of the same table, at most five seconds. No row is read or rewritten.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class
--                 WHERE oid = pg_catalog.to_regclass('public.posted_gift_lines')
--                   AND 'autovacuum_vacuum_insert_scale_factor=0' = ANY (reloptions))
--     AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.donor_annual_activity(integer)'::regprocedure;
  before CONSTANT text := $old$'General fund'$old$;
  after CONSTANT text := $new$'No fund'$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 3 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_posted_contribution_rows(uuid,uuid[])'::regprocedure;
  before CONSTANT text := $old$             pg_catalog.to_jsonb(l) - 'donation_id'
$old$;
  after CONSTANT text := $new$             (pg_catalog.to_jsonb(l) - 'donation_id')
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
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

ALTER TABLE public.posted_gifts SET (autovacuum_vacuum_insert_scale_factor = 0);
ALTER TABLE public.posted_gift_lines SET (autovacuum_vacuum_insert_scale_factor = 0);

COMMIT;
