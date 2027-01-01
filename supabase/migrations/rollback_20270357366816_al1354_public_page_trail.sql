-- Rollback for 20270357366816_al1354_public_page_trail.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION IF EXISTS public.read_public_page_trail(text, text);

NOTIFY pgrst, 'reload schema';
COMMIT;
