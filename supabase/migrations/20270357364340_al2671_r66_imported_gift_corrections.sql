-- LOCK-REVIEWED: issue=AL-2671 The three DO blocks replace functions whose text reads public.posted_gifts and their lines. The blocks themselves read and lock no table.
-- AL-2671 (foundation review FR-34, R66): the corrected designation and the
-- correction state of a gift recorded outside Asym.
--
-- An imported gift is a posted gift without an intake row. The readers of
-- posted lines are asked by intake row, so the person record showed such a gift
-- with the designation it had before a correction, and never said that a
-- correction was applied or waits.
--
-- 1. public.staff_posted_contribution_rows and public.line_based_gift_lines
--    also answer for a posted gift without an intake row when they are asked
--    for its id. That gives such a gift the same lines, names and correction
--    state as any other. Nothing asks for such an id today.
-- 2. public.staff_crm_person_record gets the key "imported_rows": those lines
--    and that state for the listed gifts without an intake row. The running
--    release passes over a key it does not know.
--
-- The three functions keep their signature, result columns, owner, grants,
-- security, volatility and settings. They are changed in place from the
-- definition in force, and the file stops if that is not the one expected.
--
-- Locks: catalog only. No table is read, rewritten or locked.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.staff_crm_person_record(uuid,integer)'::regprocedure),
--          'imported_rows') > 0 AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.line_based_gift_lines(uuid,uuid[])'::regprocedure;
  before CONSTANT text := $old$        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
$old$;
  after CONSTANT text := $new$        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
    UNION ALL
    SELECT g.id, g.id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.id
     WHERE g.tenant_id = p_tenant_id
       AND g.donation_id IS NULL
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2
     OR pg_catalog.strpos(definition, after) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_posted_contribution_rows(uuid,uuid[])'::regprocedure;
  before CONSTANT text := $old$       AND g.donation_id = ANY (p_donation_ids)
$old$;
  after CONSTANT text := $new$       AND g.donation_id = ANY (p_donation_ids)
    UNION ALL
    SELECT g.tenant_id,
           g.id,
           g.id,
           c.user_id,
           c.approver,
           c.requester
      FROM caller AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = c.tenant_id
     WHERE c.tenant_id = p_tenant_id
       AND g.donation_id IS NULL
       AND g.id = ANY (p_donation_ids)
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2
     OR pg_catalog.strpos(definition, after) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_crm_person_record(uuid,integer)'::regprocedure;
  before CONSTANT text := $old$           'disputes', COALESCE((
$old$;
  after CONSTANT text := $new$           'imported_rows', COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.donation_id)
               FROM public.staff_posted_contribution_rows(v_tenant, ARRAY(
                      SELECT (g.value ->> 'id')::uuid
                        FROM pg_catalog.jsonb_array_elements(v_giving -> 'gifts') AS g(value)
                       WHERE g.value ->> 'donation_id' IS NULL
                    )) AS r
           ), '[]'::jsonb),
           'disputes', COALESCE((
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2
     OR pg_catalog.strpos(definition, after) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

NOTIFY pgrst, 'reload schema';

COMMIT;
