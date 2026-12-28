-- Rollback of 20270357364352_al2671_staff_session_end_reason.sql: the staff
-- session check no longer says why a session expired.
--
-- Roll it back in either order with the application: each release works with
-- either database. With the new release and the old answer, a page is wiped
-- when Core's time limit ends its session, also when something was typed on it.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.staff_session_state(uuid,uuid,uuid,boolean)'::regprocedure;
  before CONSTANT text := $old$    IF coalesce(v_ended, v_now) >= least(v_started + interval '12 hours', v_seen + interval '60 minutes') THEN
      RETURN '{"state":"expired","reason":"time_limit"}';
    END IF;
$old$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, '');
END
$patch$;

COMMIT;
