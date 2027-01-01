-- Down for 20270357366836_al2683_identity_image_keys.sql (AL-2683).
-- Stop the worker first. Keep the ledger, including every unfinished entry.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
DROP FUNCTION public.identity_image_keys(uuid, uuid);
COMMIT;
