BEGIN;
DO $$
BEGIN
  IF position('private.staff_session_is_current' in pg_get_functiondef('authz.request_assignment()'::regprocedure))=0
      OR to_regprocedure('private.require_fresh_staff_proof(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'The staff database gate must be installed';
  END IF;
END $$;
ROLLBACK;
