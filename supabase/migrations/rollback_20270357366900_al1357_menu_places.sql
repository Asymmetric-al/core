-- AL-1357. Drop both functions. The release before this one still asks
-- web_studio_menu_placements, which was never changed. An editor that asks for
-- places gets no answer and says that the check failed.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.web_studio_links_to_page(uuid, uuid, uuid, text[]);
DROP FUNCTION public.web_studio_menu_placements_v2(uuid, uuid, uuid);

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
