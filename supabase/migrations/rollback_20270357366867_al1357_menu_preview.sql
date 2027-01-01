-- Rollback for 20270357366867_al1357_menu_preview.sql. The lookup of old
-- addresses then answers only people who may publish.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $restore$
DECLARE
  links constant regprocedure := 'public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure;
  definition constant text := pg_catalog.pg_get_functiondef(links);
  editors constant text := $old$(authz.assignment_holds('web_studio.publish') OR authz.assignment_holds('web_studio.edit')) IS NOT TRUE$old$;
  publishers constant text := $new$authz.assignment_holds('web_studio.publish') IS NOT TRUE$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, editors)) <> 2 THEN
    RAISE EXCEPTION 'Expected one matching section in %', links;
  END IF;
  EXECUTE pg_catalog.replace(definition, editors, publishers);
END;
$restore$;

DROP FUNCTION IF EXISTS public.web_studio_menu_preview(uuid, uuid, jsonb);

NOTIFY pgrst, 'reload schema';
COMMIT;
