-- Remove the additive reader only after reverting the contract (if applied)
-- and draining every application and rollback target that requires this RPC.
-- An application rollback alone needs no database change.
BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.post_comments_for_reader(uuid);

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
