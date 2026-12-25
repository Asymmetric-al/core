-- Rollback of 20270357384000_al2671_r66_imported_gift_corrections.sql: puts
-- the three changed functions back as they were before it.
--
-- Roll it back in either order with the application. Without "imported_rows"
-- the person record shows an imported gift as the release before it did.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_crm_person_record(uuid,integer)'::regprocedure;
  before CONSTANT text := $old$           'imported_rows', COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.donation_id)
               FROM public.staff_posted_contribution_rows(v_tenant, ARRAY(
                      SELECT (g.value ->> 'id')::uuid
                        FROM pg_catalog.jsonb_array_elements(v_giving -> 'gifts') AS g(value)
                       WHERE g.value ->> 'donation_id' IS NULL
                    )) AS r
           ), '[]'::jsonb),
           'disputes', COALESCE((
$old$;
  after CONSTANT text := $new$           'disputes', COALESCE((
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
  target CONSTANT regprocedure := 'public.staff_posted_contribution_rows(uuid,uuid[])'::regprocedure;
  before CONSTANT text := $old$       AND g.donation_id = ANY (p_donation_ids)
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
$old$;
  after CONSTANT text := $new$       AND g.donation_id = ANY (p_donation_ids)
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
  target CONSTANT regprocedure := 'public.line_based_gift_lines(uuid,uuid[])'::regprocedure;
  before CONSTANT text := $old$        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
    UNION ALL
    SELECT g.id, g.id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.id
     WHERE g.tenant_id = p_tenant_id
       AND g.donation_id IS NULL
$old$;
  after CONSTANT text := $new$        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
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
