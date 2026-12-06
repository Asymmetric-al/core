-- AL-2671 N6 tie-off: authz.assignment_capabilities is marked PARALLEL SAFE.
--
-- authz.assignment_holds, marked PARALLEL SAFE and reaching the staff session
-- leaf, calls authz.assignment_capabilities, which carried the default mark,
-- PARALLEL UNSAFE. The catalog gate's staff session rule now compares the
-- parallel marks of every function in the reach with those of the functions
-- it calls, and fails that pair. The new mark is true: the function
-- (20261117160100) is one STABLE SQL statement that reads one permanent
-- table, authz.memberships, and constant lists. It writes nothing, uses no
-- sequence, temporary table, cursor or prepared statement, and changes no
-- setting other than its own search_path for the call, so a parallel worker
-- reads it as the leader does. Its body, owner and grants are unchanged.
BEGIN;

ALTER FUNCTION authz.assignment_capabilities(uuid) PARALLEL SAFE;

COMMIT;
