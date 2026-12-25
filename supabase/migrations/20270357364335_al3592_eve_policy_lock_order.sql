-- AL-3592: two activations or rollbacks of an Eve model policy at the same
-- moment end as one success and one "stale" answer, never as a deadlock.
--
-- public.activate_eve_model_policy and public.rollback_eve_model_policy read the
-- row of public.eve_governance_state FOR SHARE, locked the policies, and only
-- then updated that row. Two calls could both hold the shared lock, so the one
-- that got the policies could not update the row, and the other could not get
-- the policies. PostgreSQL stopped one of them with 40P01. Evaluating the same
-- policy, adding a budget override to the active one, or saving a draft during
-- an activation could end the same way.
--
-- Both functions now take the governance row FOR UPDATE at the start, as every
-- other function that changes that row does. The second call waits there while
-- it holds none of these locks, then reads the new state and answers
-- stale_eve_active_model_policy. The order for all of them is: the governance
-- row, the advisory lock eve_model_policy:platform, the policy rows. Draft,
-- evaluate and budget override keep their shared lock, because they do not
-- update the governance row.
--
-- Each function is changed in place from the definition in force, so its
-- signature, owner, grants, SECURITY DEFINER and search_path stay the same, and
-- the file stops if a definition is not the one expected. No table changes.
-- Locks: catalog only.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT pg_catalog.count(*) = 2 AS committed
--   FROM pg_catalog.pg_proc
--  WHERE oid IN (
--          pg_catalog.to_regprocedure('public.activate_eve_model_policy(uuid,uuid,uuid,text,uuid,text,uuid,text,text)'),
--          pg_catalog.to_regprocedure('public.rollback_eve_model_policy(uuid,uuid,text,uuid,text,uuid,text,text)'))
--    AND pg_catalog.strpos(prosrc, 'assert_eve_model_policy_change_allowed') = 0;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  before CONSTANT text := $old$
    governance := public.assert_eve_model_policy_change_allowed();
$old$;
  after CONSTANT text := $new$
    SELECT * INTO governance
    FROM public.eve_governance_state
    WHERE id = 'global'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'missing_eve_governance_state';
    END IF;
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
