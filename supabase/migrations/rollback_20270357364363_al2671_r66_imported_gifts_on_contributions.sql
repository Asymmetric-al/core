-- Rollback of 20270357364363_al2671_r66_imported_gifts_on_contributions.sql:
-- drops public.staff_gift_list and puts public.staff_giving_report_snapshot and
-- tenant_guard.request_contribution_change back as they were before it.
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

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure;
  before CONSTANT text := $old$  IF private.posted_gift_present_cents(v_ctx.tenant_id,p_gift_id)<=0 THEN
    RAISE EXCEPTION 'Gift already voided.' USING ERRCODE='55000';
  END IF;
  IF p_action='refund' AND NOT EXISTS(SELECT 1 FROM private.staff_refund_activation a WHERE a.tenant_id=v_ctx.tenant_id) THEN
    RAISE EXCEPTION 'Refund unavailable' USING ERRCODE='55000';
$old$;
  after CONSTANT text := $new$  IF p_action='refund' AND NOT EXISTS(SELECT 1 FROM private.staff_refund_activation a WHERE a.tenant_id=v_ctx.tenant_id) THEN
    RAISE EXCEPTION 'Refund unavailable' USING ERRCODE='55000';
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
