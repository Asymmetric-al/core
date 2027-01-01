-- Retain both guards once staff have supplied answers. Fix forward instead.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE private.cms_media_site_uses IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM private.cms_media_site_uses) THEN
    RAISE EXCEPTION 'Keep recorded answers and their admission guards. Fix forward.';
  END IF;
END $$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.fulfil_site_publish(uuid,uuid,uuid,uuid,text,jsonb,uuid[],uuid[],uuid[],uuid,timestamptz,jsonb,text,uuid[],uuid[],text[],text[],timestamptz)'::regprocedure;
  definition CONSTANT text := pg_get_functiondef(target);
  anchor CONSTANT text := $anchor$          USING ERRCODE = '42501', HINT = 'media_asset_unavailable';
      END IF;$anchor$;
  guard CONSTANT text := $guard$
      PERFORM private.require_cms_picture(p_tenant_id, v_intent.site_id, v_intent.locale, a.id)
        FROM pg_catalog.unnest(v_clean_media) AS a(id);$guard$;
BEGIN
  IF cardinality(string_to_array(definition,anchor || guard)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',target;
  END IF;
  EXECUTE replace(definition,anchor || guard,anchor);
END $patch$;
CREATE OR REPLACE FUNCTION tenant_guard.review_site_page_branch(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text,p_search text DEFAULT '',p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $review$
DECLARE
  v_ctx tenant_guard.command_context;
  v_branch jsonb;
  v_rows jsonb;
  v_matches integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'web_studio.publish');
  IF NOT EXISTS (SELECT FROM public.sites s WHERE s.tenant_id=v_ctx.tenant_id AND s.id=p_site_id AND s.status='active') THEN
    RAISE EXCEPTION 'Website unavailable.' USING ERRCODE='42501';
  END IF;
  IF p_path IS NULL OR (p_path<>'/' AND private.normalize_site_page_path(pg_catalog.substr(p_path,2)) IS DISTINCT FROM p_path)
     OR p_offset IS NULL OR p_offset<0 THEN
    RAISE EXCEPTION 'Choose another address.' USING ERRCODE='22023';
  END IF;
  PERFORM private.check_site_page_parent(v_ctx.tenant_id,p_site_id,p_page_doc_id,p_path,'standard');
  v_branch := private.site_page_branch(v_ctx.tenant_id,p_site_id,p_page_doc_id,p_path);
  WITH matches AS (
    SELECT item,ord FROM pg_catalog.jsonb_array_elements(v_branch->'rows') WITH ORDINALITY AS items(item,ord)
     WHERE pg_catalog.strpos(pg_catalog.lower(pg_catalog.concat_ws(' ',item->>'title',item->>'oldPath',item->>'newPath')),
           pg_catalog.lower(COALESCE(p_search,'')))>0
  )
  SELECT (SELECT count(*) FROM matches),
         COALESCE(pg_catalog.jsonb_agg(item - 'releaseId' - 'revision' - 'lines' ORDER BY ord),'[]'::jsonb)
    INTO v_matches,v_rows
    FROM (SELECT * FROM matches ORDER BY ord LIMIT 100 OFFSET p_offset) AS chunk;
  RETURN v_branch || pg_catalog.jsonb_build_object('rows',v_rows,'matches',v_matches,'tooLarge',(v_branch->>'count')::integer>1000);
END;
$review$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.admit_public_media(text,uuid)'::regprocedure;
  definition CONSTANT text := pg_get_functiondef(target);
  anchor CONSTANT text := $anchor$       AND h.release_id = u.release_id
       AND h.doc_kind = 'page'
       AND h.locale = 'en'
       AND h.status = 'live'$anchor$;
  guard CONSTANT text := $guard$
       AND private.cms_picture_served(u.tenant_id, u.site_id, h.locale, u.asset_id, h.release_id)$guard$;
BEGIN
  IF cardinality(string_to_array(definition,anchor || guard)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',target;
  END IF;
  EXECUTE replace(definition,anchor || guard,anchor);
END $patch$;
DROP TRIGGER bind_cms_picture_answer ON public.media_uses;
DROP FUNCTION private.bind_cms_picture_answer(), private.cms_picture_served(uuid,uuid,text,uuid,uuid),
  private.require_cms_picture(uuid,uuid,text,uuid,uuid);
DROP TABLE private.cms_media_release_answers;
COMMIT;
