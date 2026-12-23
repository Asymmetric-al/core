-- Rollback for 20270268210000_al2899_own_member_care_access.sql
-- Run only after rolling back application builds that call
-- public.set_own_member_care(uuid, boolean, text). Memberships given and the
-- audit rows written stay. A person who gave themselves the role can then only
-- lose it through revoke_membership, called by another administrator.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.set_own_member_care(UUID, BOOLEAN, TEXT);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION IF EXISTS tenant_guard.set_own_member_care(UUID, BOOLEAN, TEXT);
RESET ROLE;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
