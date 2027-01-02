-- AL-1416. Return to version 3 for subsequent releases only.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.site_releases ALTER COLUMN capacity_profile SET DEFAULT 3;
COMMIT;
