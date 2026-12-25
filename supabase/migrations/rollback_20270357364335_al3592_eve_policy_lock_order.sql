-- Rollback of 20270357364335_al3592_eve_policy_lock_order.sql: activating and
-- rolling back an Eve model policy read the governance row with a shared lock
-- again, so two of them at the same moment can deadlock again.
--
-- It writes no row. Roll it back in either order with the application: each
-- release works with either database.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  before CONSTANT text := $old$
    SELECT * INTO governance
    FROM public.eve_governance_state
    WHERE id = 'global'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'missing_eve_governance_state';
    END IF;
$old$;
  after CONSTANT text := $new$
    governance := public.assert_eve_model_policy_change_allowed();
$new$;
  target regprocedure;
  definition text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.activate_eve_model_policy(uuid,uuid,uuid,text,uuid,text,uuid,text,text)'::regprocedure,
    'public.rollback_eve_model_policy(uuid,uuid,text,uuid,text,uuid,text,text)'::regprocedure
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, before, after);
  END LOOP;
END
$patch$;

COMMIT;
