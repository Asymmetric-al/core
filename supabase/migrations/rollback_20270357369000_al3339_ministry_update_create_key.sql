-- Rollback of 20270357369000_al3339_ministry_update_create_key.sql.
--
-- Roll the app back first: a build that calls create_ministry_update cannot save a
-- new update without it. This drops the two functions and the key table. Only keys
-- are lost; every update stays. save_ministry_update was never changed.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.create_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.create_ministry_update(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN);
RESET ROLE;

DROP TABLE private.ministry_update_create_keys;

NOTIFY pgrst, 'reload schema';

COMMIT;
