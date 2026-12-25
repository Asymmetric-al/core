-- AL-2671 (foundation review FR-193): the staff session check says when Core's
-- own time limit ended a session.
--
-- private.staff_session_state answered {"state":"expired"} both for a session
-- that reached a limit and for one whose record is gone from the sign-in
-- service. A page covers what was typed for the first and wipes it for the
-- second, so the answer now carries "reason": "time_limit" when the session
-- had reached 12 hours or 60 minutes without activity by the time its end was
-- recorded. Every other expired answer stays as it was and names no reason: a
-- session that is gone, a caller without one, and a session that only the
-- sign-in service's own end time stopped.
--
-- What it checks, writes and refuses is unchanged. The running release reads
-- "state" alone and passes over the new key. The new release reads an answer
-- without the key as not saying which, and wipes the page.
--
-- The function keeps its signature, owner, grants, security, volatility and
-- search path. It is changed in place from the definition in force, and the
-- file stops if that is not the one expected.
--
-- Locks: catalog only. No row is read or written.
--
-- Recovery. This file runs in one transaction. A second run stops at its block
-- ("Unexpected definition") and changes nothing. It has committed when this
-- read-only check is true:
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
--                 WHERE oid = pg_catalog.to_regprocedure('private.staff_session_state(uuid,uuid,uuid,boolean)')
--                   AND pg_catalog.strpos(prosrc, '"reason":"time_limit"') > 0)
--     AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.staff_session_state(uuid,uuid,uuid,boolean)'::regprocedure;
  before CONSTANT text := $old$    END IF;
    RETURN '{"state":"expired"}';
$old$;
  after CONSTANT text := $new$    END IF;
    IF coalesce(v_ended, v_now) >= least(v_started + interval '12 hours', v_seen + interval '60 minutes') THEN
      RETURN '{"state":"expired","reason":"time_limit"}';
    END IF;
    RETURN '{"state":"expired"}';
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.strpos(definition, 'time_limit') > 0
     OR pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

COMMIT;
