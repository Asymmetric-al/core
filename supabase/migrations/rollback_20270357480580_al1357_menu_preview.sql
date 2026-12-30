-- Rollback for 20270357480580_al1357_menu_preview.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION IF EXISTS public.web_studio_menu_preview(uuid, uuid, jsonb);

NOTIFY pgrst, 'reload schema';
COMMIT;
