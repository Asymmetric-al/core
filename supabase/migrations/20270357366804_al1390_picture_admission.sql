-- AL-1390. Bind each new page's use to the exact answer. The existing
-- picture route still admits independent profile and update uses.
-- Order. Until the admin app of this release runs, a page with a picture can't be published, because
-- the older app can't answer for the picture. Live pages keep their pictures.
-- Recovery. A second run after commit fails at CREATE TABLE. Check all three functions and the
-- binding trigger before repairing a missing ledger entry.
-- Check begins
-- SELECT (SELECT count(*) FROM pg_proc WHERE proname IN ('fulfil_site_publish','admit_public_media','review_site_page_branch')
--        AND strpos(prosrc,'cms_picture') > 0) = 3
--   AND EXISTS (SELECT FROM pg_trigger WHERE tgname='bind_cms_picture_answer');
-- Check ends
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.cms_media_release_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  locale text NOT NULL CHECK (locale='en'),
  asset_id uuid NOT NULL,
  release_id uuid NOT NULL,
  revision integer NOT NULL,
  UNIQUE (tenant_id,site_id,locale,asset_id,release_id),
  FOREIGN KEY (tenant_id,site_id,locale,asset_id,revision)
    REFERENCES private.cms_media_site_uses(tenant_id,site_id,locale,asset_id,revision),
  FOREIGN KEY (tenant_id,release_id,asset_id)
    REFERENCES public.media_uses(tenant_id,release_id,asset_id)
);
CREATE INDEX cms_media_release_answers_release ON private.cms_media_release_answers(tenant_id,release_id,asset_id);
ALTER TABLE private.cms_media_release_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cms_media_release_answers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.cms_media_release_answers FROM PUBLIC,anon,authenticated,service_role,tenant_guard,cms_runtime;
CREATE TRIGGER keep_release_answers BEFORE UPDATE OR DELETE ON private.cms_media_release_answers
  FOR EACH ROW EXECUTE FUNCTION private.keep_picture_evidence();

CREATE FUNCTION private.require_cms_picture(
  p_tenant_id uuid,p_site_id uuid,p_locale text,p_asset_id uuid,p_page_id uuid DEFAULT NULL
)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE d jsonb := private.cms_picture_decision(p_tenant_id,p_site_id,p_locale,p_asset_id);
BEGIN
  IF d->>'state' IS DISTINCT FROM 'allowed' THEN
    RAISE EXCEPTION '%' , coalesce(d->>'reason','not_ready')
      USING ERRCODE='42501', HINT='picture_not_allowed', DETAIL=pg_catalog.concat_ws(':',p_asset_id,p_page_id);
  END IF;
  RETURN (d->>'revision')::integer;
END $$;
REVOKE ALL ON FUNCTION private.require_cms_picture(uuid,uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.require_cms_picture(uuid,uuid,text,uuid,uuid) TO tenant_guard;

-- Check again at the write, including pictures carried by a branch move.
CREATE FUNCTION private.bind_cms_picture_answer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE page record;
BEGIN
  SELECT site_id,locale,doc_id INTO STRICT page FROM public.site_releases
    WHERE tenant_id=NEW.tenant_id AND id=NEW.release_id AND doc_kind='page';
  INSERT INTO private.cms_media_release_answers(tenant_id,site_id,locale,asset_id,release_id,revision)
    VALUES (NEW.tenant_id,page.site_id,page.locale,NEW.asset_id,NEW.release_id,
      private.require_cms_picture(NEW.tenant_id,page.site_id,page.locale,NEW.asset_id,page.doc_id));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.bind_cms_picture_answer() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER bind_cms_picture_answer AFTER INSERT ON public.media_uses
  FOR EACH ROW WHEN (NEW.release_id IS NOT NULL AND current_user='tenant_guard')
  EXECUTE FUNCTION private.bind_cms_picture_answer();

CREATE FUNCTION private.cms_picture_served(p_tenant_id uuid,p_site_id uuid,p_locale text,p_asset_id uuid,p_release_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE d jsonb := private.cms_picture_decision(p_tenant_id,p_site_id,p_locale,p_asset_id);
BEGIN
  IF d->>'reason' = 'unanswered' THEN
    RETURN true;
  END IF;
  IF d->>'state' IS DISTINCT FROM 'allowed' THEN
    RETURN false;
  END IF;
  -- New releases always have a binding. Older live uses count as revision zero.
  RETURN coalesce((
    SELECT revision FROM private.cms_media_release_answers
    WHERE tenant_id=p_tenant_id AND site_id=p_site_id AND locale=p_locale
      AND asset_id=p_asset_id AND release_id=p_release_id
  ),0) BETWEEN (d->>'continuousFromRevision')::integer AND (d->>'revision')::integer;
END $$;
REVOKE ALL ON FUNCTION private.cms_picture_served(uuid,uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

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
  IF cardinality(string_to_array(definition,anchor)) <> 2 OR strpos(definition,guard)>0 THEN
    RAISE EXCEPTION 'Unexpected definition of %',target;
  END IF;
  EXECUTE replace(definition,anchor,anchor || guard);
END $patch$;

-- The review before a branch moves also names pages whose pictures would stop it.
CREATE OR REPLACE FUNCTION tenant_guard.review_site_page_branch(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text,p_search text DEFAULT '',p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $review$
DECLARE
  v_ctx tenant_guard.command_context;
  v_branch jsonb;
  v_rows jsonb;
  v_matches integer;
  v_blockers integer;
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
  WITH checked AS MATERIALIZED (
    SELECT ord,CASE
      WHEN item->>'blocker' IS NULL AND EXISTS (
        SELECT FROM public.media_uses u
         WHERE u.tenant_id=v_ctx.tenant_id AND u.release_id=(item->>'releaseId')::uuid
           AND private.cms_picture_decision(v_ctx.tenant_id,p_site_id,'en',u.asset_id)->>'state'
               IS DISTINCT FROM 'allowed'
      ) THEN item || pg_catalog.jsonb_build_object(
        'blocker','Check the pictures on this page before moving it.','pictureBlocked',true
      )
      ELSE item END AS item
      FROM pg_catalog.jsonb_array_elements(v_branch->'rows') WITH ORDINALITY AS items(item,ord)
  ), matches AS (
    SELECT item,ord FROM checked
     WHERE pg_catalog.strpos(pg_catalog.lower(pg_catalog.concat_ws(' ',item->>'title',item->>'oldPath',item->>'newPath')),
           pg_catalog.lower(COALESCE(p_search,'')))>0
  )
  SELECT (SELECT count(*) FROM matches),(SELECT count(item->>'blocker') FROM checked),
         COALESCE(pg_catalog.jsonb_agg(item - 'releaseId' - 'revision' - 'lines'
           ORDER BY (item->>'blocker') IS NULL,ord),'[]'::jsonb)
    INTO v_matches,v_blockers,v_rows
    FROM (SELECT * FROM matches ORDER BY (item->>'blocker') IS NULL,ord LIMIT 100 OFFSET p_offset) AS chunk;
  RETURN v_branch || pg_catalog.jsonb_build_object('rows',v_rows,'matches',v_matches,
    'blockerCount',v_blockers,'tooLarge',(v_branch->>'count')::integer>1000);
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
  IF cardinality(string_to_array(definition,anchor)) <> 2 OR strpos(definition,guard)>0 THEN
    RAISE EXCEPTION 'Unexpected definition of %',target;
  END IF;
  EXECUTE replace(definition,anchor,anchor || guard);
END $patch$;
COMMIT;
