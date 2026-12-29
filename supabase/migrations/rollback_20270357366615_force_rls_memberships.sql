-- Down for AL-2266. Leave RLS enabled and preserve every policy and grant.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE authz.memberships NO FORCE ROW LEVEL SECURITY;
COMMIT;
