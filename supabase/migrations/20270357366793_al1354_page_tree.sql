-- AL-1354. Widen the release key in place. Existing single-page commands keep their arguments.
-- Delete copies before their sources. Immutable releases cannot null a reference.
-- Neither release table is in LARGE_TABLES. Keep the wider key after activation.
-- Recovery. A second run fails at ADD COLUMN branch_digest. If the ledger row is absent,
-- confirm all four command patches and the new key before repairing the row.
-- Check begins
-- SELECT to_regprocedure('public.review_site_page_branch(uuid,uuid,uuid,text,text,integer)') IS NOT NULL
--   AND (SELECT count(*) FROM pg_proc WHERE pronamespace='tenant_guard'::regnamespace
--        AND ((proname='request_site_publish' AND strpos(prosrc,'branch_digest')>0)
--          OR (proname='fulfil_site_publish' AND strpos(prosrc,'move_site_page_branch')>0)
--          OR (proname='read_site_publish_result' AND strpos(prosrc,'movedToReleaseId')>0)
--          OR (proname='withdraw_site_release' AND strpos(prosrc,'site_page_follows_release')>0))) = 4
--   AND EXISTS (SELECT FROM pg_constraint WHERE conname='site_releases_intent_kind_key' AND cardinality(conkey)=4);
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Main rows on older installations still have the address used at creation.
-- Resolve competing live claims before the CMS upgrade ranks the remaining drafts.
DO $live_claims$
DECLARE
  live record;
  other record;
  candidate text;
  suffix text;
  attempt integer;
BEGIN
  IF pg_catalog.to_regclass('cms.pages') IS NULL THEN
    RETURN;
  END IF;
  LOCK TABLE cms.pages, cms._pages_v IN SHARE ROW EXCLUSIVE MODE;
  FOR live IN
    WITH drafts AS MATERIALIZED (
      SELECT p.id,p.tenant,p.site_id,COALESCE(v.version_slug,p.slug) AS slug
        FROM cms.pages p LEFT JOIN LATERAL (
          SELECT version_slug FROM cms._pages_v
           WHERE parent_id=p.id AND latest AND version_tenant=p.tenant AND version_site_id=p.site_id
           ORDER BY updated_at DESC,id DESC LIMIT 1
        ) v ON true
    )
    SELECT d.* FROM drafts d JOIN public.site_release_heads h
      ON h.tenant_id::text=d.tenant AND h.site_id=d.site_id AND h.doc_id=d.id
     AND h.doc_kind='page' AND h.locale='en' AND h.status='live'
     AND h.path=CASE WHEN d.slug='home' THEN '/' ELSE '/' || d.slug END
     WHERE EXISTS (SELECT FROM drafts r WHERE r.tenant=d.tenant AND r.site_id=d.site_id
                    AND r.slug=d.slug AND r.id<>d.id)
     ORDER BY d.id
  LOOP
    -- A page that has already renamed its draft can still hold the old
    -- unique key. Free that row without changing the new draft.
    FOR other IN
      SELECT p.id,v.id AS version_id FROM cms.pages p LEFT JOIN LATERAL (
        SELECT id,version_slug FROM cms._pages_v
         WHERE parent_id=p.id AND latest AND version_tenant=p.tenant AND version_site_id=p.site_id
         ORDER BY updated_at DESC,id DESC LIMIT 1
      ) v ON true
       WHERE p.tenant=live.tenant AND p.site_id=live.site_id AND p.id<>live.id
         AND (p.slug=live.slug OR v.version_slug=live.slug)
       ORDER BY p.id
    LOOP
      attempt := 0;
      LOOP
        suffix := '-' || left(other.id::text,8) || CASE WHEN attempt=0 THEN '' ELSE '-' || attempt END;
        candidate := rtrim(left(live.slug,80-length(suffix)),'-') || suffix;
        EXIT WHEN NOT EXISTS (
          SELECT FROM cms.pages WHERE tenant=live.tenant AND site_id=live.site_id AND slug=candidate
          UNION ALL
          SELECT FROM cms._pages_v WHERE latest AND version_tenant=live.tenant
            AND version_site_id=live.site_id AND version_slug=candidate
        );
        attempt := attempt + 1;
      END LOOP;
      UPDATE cms._pages_v SET version_slug=candidate WHERE id=other.version_id AND version_slug=live.slug;
      UPDATE cms.pages SET slug=candidate WHERE id=other.id;
    END LOOP;
    UPDATE cms.pages SET slug=live.slug WHERE id=live.id AND slug IS DISTINCT FROM live.slug;
  END LOOP;
END;
$live_claims$;

ALTER TABLE public.publish_intents ADD COLUMN branch_digest text;
ALTER TABLE public.site_releases
  ADD COLUMN moved_from_release_id uuid,
  DROP CONSTRAINT site_releases_intent_kind_key;
ALTER TABLE public.site_releases
  ADD CONSTRAINT site_releases_intent_kind_key UNIQUE (tenant_id, intent_id, doc_kind, doc_id),
  ADD CONSTRAINT site_releases_move_source_fk FOREIGN KEY (tenant_id, moved_from_release_id)
    REFERENCES public.site_releases(tenant_id,id) NOT VALID;
CREATE INDEX site_releases_move_source_idx ON public.site_releases(tenant_id,moved_from_release_id)
  WHERE moved_from_release_id IS NOT NULL;
CREATE UNIQUE INDEX site_releases_one_navigation ON public.site_releases(tenant_id,intent_id)
  WHERE doc_kind = 'navigation';

INSERT INTO public.field_policies
  (record_type,field_key,surface,tenant_id,visible,editable,exportable,sensitivity_category)
SELECT record_type,field_key,surface,NULL,surface='mission_control',false,false,'internal'
  FROM (VALUES ('publish_intents','branch_digest'),('site_releases','moved_from_release_id')) AS fields(record_type,field_key)
 CROSS JOIN (VALUES ('mission_control'),('donor'),('missionary'),('public'),('export')) AS surfaces(surface);

-- A manual withdrawal keeps its reservation. Moving it leaves the head
-- withdrawn and the revision and last published version alone.
CREATE FUNCTION private.move_offline_site_page() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $offline$
DECLARE
  v_reach text;
BEGIN
  UPDATE private.site_page_addresses SET left_at=pg_catalog.now()
   WHERE tenant_id=OLD.tenant_id AND site_id=OLD.site_id AND locale=OLD.locale
     AND kind='page' AND page_id=OLD.doc_id AND left_at IS NULL AND path=OLD.path
  RETURNING reach INTO STRICT v_reach;

  INSERT INTO private.site_page_addresses (tenant_id,site_id,locale,path_key,path,page_id,reach)
  VALUES (NEW.tenant_id,NEW.site_id,NEW.locale,pg_catalog.sha256(pg_catalog.convert_to(NEW.path,'UTF8')),
          NEW.path,NEW.doc_id,v_reach);
  RETURN NULL;
END;
$offline$;
REVOKE ALL ON FUNCTION private.move_offline_site_page() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER move_offline_site_page AFTER UPDATE OF path ON public.site_release_heads
  FOR EACH ROW WHEN (NEW.doc_kind='page' AND NEW.locale='en' AND OLD.status='withdrawn'
    AND NEW.status='withdrawn' AND OLD.path IS NOT NULL AND NEW.path IS NOT NULL AND NEW.path<>OLD.path)
  EXECUTE FUNCTION private.move_offline_site_page();

-- A cleared address stays cleared. Derive its current prefix only for
-- comparison, using its last release and the closest ancestor that moved.
CREATE FUNCTION private.site_page_branch_base(p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $base$
DECLARE
  v_path text;
  v_base text;
  v_offline boolean;
BEGIN
  IF p_tenant_id IS DISTINCT FROM COALESCE(
    NULLIF(pg_catalog.current_setting('app.current_tenant_id',true),'')::uuid,
    authz.current_tenant_id()
  ) THEN
    RETURN NULL;
  END IF;
  SELECT path,status='withdrawn' INTO v_path,v_offline FROM public.site_release_heads
   WHERE tenant_id=p_tenant_id AND site_id=p_site_id AND locale='en'
     AND doc_kind='page' AND doc_id=p_page_doc_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- A deleted page keeps its old reservations but has no new address.
  IF v_offline AND pg_catalog.to_regclass('cms.pages') IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM cms.pages WHERE tenant=p_tenant_id::text AND site_id=p_site_id AND id=p_page_doc_id) THEN
      RETURN NULL;
    END IF;
  END IF;
  IF v_path IS NOT NULL THEN
    RETURN v_path;
  END IF;

  SELECT r.path INTO v_path
    FROM private.site_page_addresses a JOIN public.site_releases r
      ON r.tenant_id=a.tenant_id AND r.site_id=a.site_id AND r.locale=a.locale
     AND r.doc_kind='page' AND r.doc_id=a.page_id AND r.subject_kind IN ('standard','article')
   WHERE a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
     AND a.page_id=p_page_doc_id AND a.kind='page' AND a.left_at IS NULL
   ORDER BY (pg_catalog.sha256(pg_catalog.convert_to(r.path,'UTF8'))=a.path_key) DESC,
            r.published_at DESC,r.id DESC LIMIT 1;

  WITH RECURSIVE parents(path) AS (
    SELECT pg_catalog.regexp_replace(v_path,'/[^/]+$','')
    UNION ALL
    SELECT pg_catalog.regexp_replace(path,'/[^/]+$','') FROM parents WHERE path ~ '^/.+/'
  )
  SELECT present.path || pg_catalog.substr(v_path,pg_catalog.length(p.path)+1) INTO v_base
    FROM parents p JOIN private.site_page_addresses a
      ON a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en' AND a.kind='page'
     AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(p.path,'UTF8'))
    JOIN private.site_page_addresses present
      ON present.tenant_id=a.tenant_id AND present.site_id=a.site_id AND present.locale=a.locale
     AND present.page_id=a.page_id AND present.kind='page' AND present.left_at IS NULL AND present.path IS NOT NULL
   WHERE p.path<>'' ORDER BY pg_catalog.length(p.path) DESC LIMIT 1;
  RETURN COALESCE(v_base,v_path);
END;
$base$;

CREATE FUNCTION private.check_site_page_parent(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text,p_kind text
) RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $parent$
DECLARE
  v_parent text;
  v_title text;
  v_base text;
BEGIN
  IF p_kind = 'article' THEN
    v_base := private.site_page_branch_base(p_tenant_id,p_site_id,p_page_doc_id);
    IF EXISTS (
      SELECT FROM public.site_release_heads h
       WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
         AND h.doc_kind='page' AND h.doc_id<>p_page_doc_id
         AND (pg_catalog.starts_with(h.path,p_path || '/') OR pg_catalog.starts_with(h.path,v_base || '/'))
    ) THEN
      RAISE EXCEPTION 'Move the pages below this page first.' USING ERRCODE='22023',HINT='branch_blocked';
    END IF;
  END IF;

  IF p_path !~ '^/.+/' OR EXISTS (
    SELECT FROM public.site_release_heads h
     WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
       AND h.doc_kind='page' AND h.doc_id=p_page_doc_id AND h.status='live' AND h.path=p_path
  ) THEN
    RETURN;
  END IF;

  v_parent := pg_catalog.regexp_replace(p_path,'/[^/]+$','');
  SELECT COALESCE(NULLIF(r.body->>'title',''),'the parent page') INTO v_title
    FROM public.site_release_heads h JOIN public.site_releases r
      ON r.tenant_id=h.tenant_id AND r.site_id=h.site_id AND r.id=h.release_id
     AND r.doc_id=h.doc_id AND r.locale=h.locale AND r.doc_kind=h.doc_kind
   WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
     AND h.doc_kind='page' AND h.status='live' AND h.path=v_parent AND r.subject_kind='standard';
  IF NOT FOUND OR p_kind NOT IN ('standard','article') THEN
    RAISE EXCEPTION 'Publish an ordinary page at the parent address first.'
      USING ERRCODE='22023', HINT='page_parent_required';
  END IF;

  v_base := private.site_page_branch_base(p_tenant_id,p_site_id,p_page_doc_id);
  IF v_base <> '/' AND pg_catalog.starts_with(p_path,v_base || '/') THEN
    RAISE EXCEPTION 'Publish “%” first.',v_title USING ERRCODE='22023', HINT='page_parent_required';
  END IF;
END;
$parent$;

-- Read the entire live cohort in one snapshot. The private result includes
-- the immutable source IDs used for the compare-and-swap, never draft data.
CREATE FUNCTION private.site_page_branch(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $branch$
DECLARE
  v_base text;
  v_revision bigint;
  v_names text[];
  v_result jsonb;
BEGIN
  IF p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id',true),'')::uuid OR p_page_doc_id IS NULL THEN
    RAISE EXCEPTION 'Invalid website.' USING ERRCODE='42501';
  END IF;
  v_base := private.site_page_branch_base(p_tenant_id,p_site_id,p_page_doc_id);
  SELECT h.head_revision INTO v_revision FROM public.site_release_heads h
   WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
     AND h.doc_kind='page' AND h.doc_id=p_page_doc_id;

  v_names := private.withheld_folded_names_for_parties(p_tenant_id,NULL);
  WITH cleared AS MATERIALIZED (
    SELECT h.doc_id,private.site_page_branch_base(h.tenant_id,h.site_id,h.doc_id) AS path
      FROM public.site_release_heads h
     WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
       AND h.doc_kind='page' AND h.status='withdrawn' AND h.path IS NULL
  ), candidates AS MATERIALIZED (
    SELECT h.doc_id,h.release_id,h.head_revision,h.path,
           (pg_catalog.rtrim(p_path,'/') || pg_catalog.substr(h.path,pg_catalog.length(v_base)+1)) COLLATE "C" AS destination,
           CASE WHEN h.status='withdrawn' AND EXISTS (
             SELECT FROM private.site_page_addresses a
              WHERE a.tenant_id=h.tenant_id AND a.site_id=h.site_id AND a.locale=h.locale
                AND a.page_id=h.doc_id AND a.kind='page' AND a.path=h.path AND a.left_at IS NULL
           ) THEN 'standard' ELSE r.subject_kind END AS subject_kind,
           CASE WHEN h.status='withdrawn' THEN 'Offline page'
                ELSE COALESCE(NULLIF(r.body->>'title',''),'Untitled page') END AS title
      FROM public.site_release_heads h
      LEFT JOIN LATERAL (
        SELECT r.subject_kind,r.body FROM public.site_releases r
         WHERE r.id=h.release_id AND r.tenant_id=h.tenant_id
           AND r.site_id=h.site_id AND r.doc_id=h.doc_id AND r.doc_kind=h.doc_kind AND r.locale=h.locale
         LIMIT 1
      ) r ON true
     WHERE v_base <> '/' AND v_base <> p_path
       AND h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
       AND h.doc_kind='page' AND h.path IS NOT NULL AND h.doc_id<>p_page_doc_id
       AND pg_catalog.starts_with(h.path,v_base || '/')
       AND (h.status='live' OR private.site_page_branch_base(h.tenant_id,h.site_id,h.doc_id) IS NOT NULL)
     ORDER BY h.path LIMIT 1001
  ), addresses AS MATERIALIZED (
    SELECT c.*,ARRAY(SELECT private.screened_address_lines(c.destination)) AS lines FROM candidates c
  ), assessed AS (
    SELECT c.*,
      CASE
        WHEN c.subject_kind IS NULL OR c.subject_kind NOT IN ('standard','article')
          THEN 'Move only ordinary pages and articles.'
        WHEN p_path='/' OR private.normalize_site_page_path(pg_catalog.substr(c.destination,2)) IS DISTINCT FROM c.destination
          THEN 'Choose a shorter or different address.'
        WHEN pg_catalog.cardinality(v_names)>0 AND EXISTS (
          SELECT FROM pg_catalog.unnest(c.lines) AS l(line)
          CROSS JOIN pg_catalog.unnest(v_names) AS n(pattern)
          WHERE pg_catalog.strpos(l.line,n.pattern)>0
        ) THEN 'Choose another address to protect a worker.'
        WHEN a.path_key IS NOT NULL OR taken.id IS NOT NULL
          OR EXISTS (SELECT FROM cleared WHERE path=c.destination) THEN 'This address is already in use or reserved.'
      END AS blocker
    FROM addresses c
    LEFT JOIN LATERAL (
      SELECT a.path_key FROM private.site_page_addresses a
       WHERE a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
         AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(c.destination,'UTF8')) LIMIT 1
    ) a ON true
    LEFT JOIN LATERAL (
      SELECT h.id FROM public.site_release_heads h
       WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.doc_kind='page'
         AND h.status='live' AND h.locale='en' AND h.path=c.destination LIMIT 1
    ) taken ON true
  )
  SELECT pg_catalog.jsonb_build_object(
    'count',count(*),'blockerCount',count(blocker),
    'rootBlocker',CASE
      WHEN EXISTS (SELECT FROM cleared WHERE doc_id<>p_page_doc_id AND path=p_path) OR EXISTS (
        SELECT FROM private.site_page_addresses a
         WHERE a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
           AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(p_path,'UTF8'))
           AND (a.page_id IS DISTINCT FROM p_page_doc_id OR a.left_at IS NOT NULL)
      ) OR EXISTS (
        SELECT FROM public.site_release_heads h
         WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
           AND h.doc_kind='page' AND h.doc_id<>p_page_doc_id AND h.status='live' AND h.path=p_path
      ) THEN 'This address is already in use or reserved.'
      WHEN pg_catalog.cardinality(v_names)>0 AND EXISTS (
        SELECT FROM private.screened_address_lines(p_path) AS l(line)
        CROSS JOIN pg_catalog.unnest(v_names) AS n(pattern)
        WHERE pg_catalog.strpos(l.line,n.pattern)>0
      ) THEN 'Choose another address to protect a worker.'
    END,
    'digest',pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      pg_catalog.jsonb_build_array(p_page_doc_id,v_revision,v_base,p_path,
        pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(doc_id,head_revision,release_id,path,destination) ORDER BY doc_id)
      )::text,'UTF8')),'hex'),
    'rows',COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'pageId',doc_id,'releaseId',release_id,'revision',head_revision,
      'title',title,'oldPath',path,'newPath',destination,'blocker',blocker,'lines',lines
    ) ORDER BY blocker IS NULL,path),'[]'::jsonb)
  ) INTO v_result FROM assessed;
  RETURN v_result;
END;
$branch$;

REVOKE ALL ON FUNCTION private.site_page_branch_base(uuid,uuid,uuid),
  private.check_site_page_parent(uuid,uuid,uuid,text,text),private.site_page_branch(uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.site_page_branch_base(uuid,uuid,uuid),
  private.check_site_page_parent(uuid,uuid,uuid,text,text),private.site_page_branch(uuid,uuid,uuid,text)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.review_site_page_branch(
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
REVOKE ALL ON FUNCTION tenant_guard.review_site_page_branch(uuid,uuid,uuid,text,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.review_site_page_branch(uuid,uuid,uuid,text,text,integer) TO authenticated;
RESET ROLE;

CREATE FUNCTION public.review_site_page_branch(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text,p_search text DEFAULT '',p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE sql SET search_path = '' AS $review$
  SELECT tenant_guard.review_site_page_branch(p_tenant_id,p_site_id,p_page_doc_id,p_path,p_search,p_offset);
$review$;
REVOKE ALL ON FUNCTION public.review_site_page_branch(uuid,uuid,uuid,text,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_site_page_branch(uuid,uuid,uuid,text,text,integer) TO authenticated;

-- Only look up spellings already supplied by the editor. A withdrawn parent
-- can prove that a live child is staying put without disclosing its history.
CREATE FUNCTION public.web_studio_page_links(
  p_tenant_id uuid,p_site_id uuid,p_paths text[],p_page_doc_id uuid DEFAULT NULL,p_parent_page_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = '' AS $links$
DECLARE
  v_names text[];
  v_links jsonb;
  v_parent text;
BEGIN
  BEGIN
    IF p_tenant_id IS NULL OR p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
       OR authz.assignment_holds('web_studio.publish') IS NOT TRUE THEN
      RETURN NULL;
    END IF;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN NULL;
  END;
  IF pg_catalog.cardinality(p_paths)>500 OR NOT EXISTS (
    SELECT FROM public.sites WHERE tenant_id=p_tenant_id AND id=p_site_id AND status='active'
  ) THEN
    RETURN NULL;
  END IF;

  IF p_parent_page_id IS NOT NULL AND p_page_doc_id IS NOT NULL THEN
    v_parent := private.site_page_branch_base(p_tenant_id,p_site_id,p_parent_page_id);
  END IF;
  v_names := private.withheld_folded_names_for_parties(p_tenant_id,NULL);
  WITH matched AS MATERIALIZED (
    SELECT source.path AS spelling,h.path AS destination
      FROM (SELECT DISTINCT path FROM pg_catalog.unnest(p_paths) AS paths(path)) source
      JOIN private.site_page_addresses a
        ON a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en' AND a.kind='page'
       AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(source.path,'UTF8')) AND a.left_at IS NOT NULL
      JOIN public.site_release_heads h
        ON h.tenant_id=a.tenant_id AND h.site_id=a.site_id AND h.locale=a.locale
       AND h.doc_kind='page' AND h.doc_id=a.page_id AND h.status='live' AND h.path<>'/'
      JOIN public.site_releases r
        ON r.tenant_id=h.tenant_id AND r.site_id=h.site_id AND r.locale=h.locale AND r.id=h.release_id
       AND r.doc_kind=h.doc_kind AND r.doc_id=h.doc_id AND r.path=h.path AND r.subject_kind IN ('standard','article')
       AND (r.reach='listed' OR a.reach='link_only')
     WHERE private.site_release_servable(r.tenant_id,r.referenced_worker_ids,r.referenced_fund_ids,r.reach)
  )
  SELECT pg_catalog.jsonb_object_agg(m.spelling,m.destination) INTO v_links
    FROM matched m
   WHERE pg_catalog.cardinality(v_names)=0 OR NOT EXISTS (
     SELECT FROM private.screened_address_lines(m.spelling) AS l(line)
      WHERE EXISTS (SELECT FROM pg_catalog.unnest(v_names) n(pattern) WHERE pg_catalog.strpos(l.line,n.pattern)>0)
   );

  RETURN pg_catalog.jsonb_build_object(
    'links',COALESCE(v_links,'{}'::jsonb),
    'unchangedParent',v_parent IS NOT NULL AND EXISTS (
      SELECT FROM public.site_release_heads child
       WHERE child.tenant_id=p_tenant_id AND child.site_id=p_site_id AND child.locale='en'
         AND child.doc_kind='page' AND child.doc_id=p_page_doc_id AND child.status='live'
         AND pg_catalog.regexp_replace(child.path,'/[^/]+$','')=v_parent
    )
  );
END;
$links$;
REVOKE ALL ON FUNCTION public.web_studio_page_links(uuid,uuid,text[],uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_page_links(uuid,uuid,text[],uuid,uuid) TO authenticated;

CREATE FUNCTION private.move_site_page_branch(p_intent public.publish_intents,p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $move$
DECLARE
  v_base text;
  v_branch jsonb;
  v_count integer := 0;
  v_written integer;
  v_offline integer;
  v_blockers text;
BEGIN
  IF p_intent.locale <> 'en' THEN
    RETURN;
  END IF;

  v_base := private.site_page_branch_base(p_intent.tenant_id,p_intent.site_id,p_intent.page_doc_id);
  -- Withdrawals lock individual heads. Lock those in the reviewed set and
  -- the new parent before taking the snapshot that decides the move.
  PERFORM h.id FROM public.site_release_heads h
   WHERE h.tenant_id=p_intent.tenant_id AND h.site_id=p_intent.site_id
     AND h.locale='en' AND h.doc_kind='page'
     AND (h.doc_id=p_intent.page_doc_id
       OR (h.path IS NOT NULL AND (
           h.path=pg_catalog.regexp_replace(p_intent.page_path,'/[^/]+$','')
           OR (v_base<>'/' AND v_base<>p_intent.page_path AND pg_catalog.starts_with(h.path,v_base || '/'))
       )))
   ORDER BY h.doc_id FOR UPDATE;

  IF COALESCE((
    SELECT head_revision FROM public.site_release_heads
     WHERE tenant_id=p_intent.tenant_id AND site_id=p_intent.site_id
       AND doc_kind='page' AND doc_id=p_intent.page_doc_id AND locale='en'
  ),0) IS DISTINCT FROM p_intent.expected_page_head_revision THEN
    RAISE EXCEPTION 'Page head changed while publishing'
      USING ERRCODE='40001',HINT='head_cas_conflict';
  END IF;
  IF p_intent.branch_digest IS NULL AND v_base ~ '^/.+/' AND v_base<>p_intent.page_path THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;

  IF p_intent.branch_digest IS NOT NULL OR (v_base IS NOT NULL AND v_base<>'/' AND v_base<>p_intent.page_path) THEN
    v_branch := private.site_page_branch(p_intent.tenant_id,p_intent.site_id,p_intent.page_doc_id,p_intent.page_path);
    v_count := (v_branch->>'count')::integer;
    IF v_count > 1000 THEN
      RAISE EXCEPTION 'This would move more than 1,000 pages at once. Move a smaller part first.'
        USING ERRCODE='22023',HINT='branch_blocked';
    END IF;
    IF (p_intent.branch_digest IS NOT NULL OR v_count>0)
       AND p_intent.branch_digest IS DISTINCT FROM (v_branch->>'digest') THEN
      RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
        USING ERRCODE='40001',HINT='branch_changed';
    END IF;
  END IF;

  BEGIN
    PERFORM private.check_site_page_parent(p_intent.tenant_id,p_intent.site_id,p_intent.page_doc_id,
                                           p_intent.page_path,p_intent.subject_kind);
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END;
  IF EXISTS (
    SELECT FROM public.site_release_heads h
     WHERE h.tenant_id=p_intent.tenant_id AND h.site_id=p_intent.site_id AND h.locale='en'
       AND h.doc_kind='page' AND h.status='withdrawn' AND h.path IS NULL AND h.doc_id<>p_intent.page_doc_id
       AND private.site_page_branch_base(h.tenant_id,h.site_id,h.doc_id)=p_intent.page_path
  ) THEN
    RAISE EXCEPTION 'This address is already in use or reserved.' USING ERRCODE='23505',HINT='address_reserved';
  END IF;
  IF v_count=0 THEN
    RETURN;
  END IF;
  IF p_intent.subject_kind <> 'standard' THEN
    RAISE EXCEPTION 'Move the pages below this page first.' USING ERRCODE='22023',HINT='branch_blocked';
  END IF;
  IF (v_branch->>'blockerCount')::integer>0 THEN
    SELECT pg_catalog.string_agg(item->>'title' || ': ' || (item->>'blocker'),' ' ORDER BY ord)
      INTO v_blockers FROM pg_catalog.jsonb_array_elements(v_branch->'rows') WITH ORDINALITY AS items(item,ord)
     WHERE ord<=10 AND item->>'blocker' IS NOT NULL;
    RAISE EXCEPTION 'Pages to check before moving (%). %',v_branch->>'blockerCount',v_blockers
      USING ERRCODE='22023',HINT='branch_blocked';
  END IF;

  UPDATE public.site_release_heads h SET path=m."newPath"
    FROM pg_catalog.jsonb_to_recordset(v_branch->'rows') AS m("releaseId" uuid,"pageId" uuid,"oldPath" text,"newPath" text)
   WHERE m."releaseId" IS NULL AND h.tenant_id=p_intent.tenant_id AND h.site_id=p_intent.site_id
     AND h.locale='en' AND h.doc_kind='page' AND h.doc_id=m."pageId"
     AND h.status='withdrawn' AND h.path=m."oldPath";
  GET DIAGNOSTICS v_offline = ROW_COUNT;

  WITH copies AS MATERIALIZED (
    SELECT r.*,m."newPath" AS destination,m.lines,
           ARRAY(SELECT private.screened_address_lines(r.path)) AS old_lines,
           r.body || pg_catalog.jsonb_build_object('path',m."newPath",'slug',pg_catalog.substr(m."newPath",2)) AS new_body
      FROM pg_catalog.jsonb_to_recordset(v_branch->'rows') AS m("releaseId" uuid,"pageId" uuid,"newPath" text,lines text[])
      CROSS JOIN LATERAL (
        SELECT r.* FROM public.site_releases r
         WHERE r.id=m."releaseId" AND r.doc_id=m."pageId"
           AND r.tenant_id=p_intent.tenant_id AND r.site_id=p_intent.site_id
           AND r.locale='en' AND r.doc_kind='page' AND r.subject_kind IN ('standard','article')
         LIMIT 1
      ) r
  )
  INSERT INTO public.site_releases (
    tenant_id,site_id,intent_id,doc_kind,doc_id,doc_version_id,doc_updated_at,locale,path,
    subject_kind,ministry_assignment_id,fund_id,referenced_worker_ids,referenced_fund_ids,referenced_page_paths,
    reach,content_digest,body,screened_text,published_by,published_by_assignment_id,published_at,moved_from_release_id
  )
  SELECT tenant_id,site_id,p_intent.id,doc_kind,doc_id,doc_version_id,COALESCE(doc_updated_at,published_at),locale,destination,
         subject_kind,ministry_assignment_id,fund_id,referenced_worker_ids,referenced_fund_ids,referenced_page_paths,
         reach,pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(new_body::text,'UTF8')),'hex'),
         new_body,(
           SELECT pg_catalog.string_agg(line,E'\n' ORDER BY line)
             FROM (
               SELECT line FROM pg_catalog.unnest(pg_catalog.string_to_array(c.screened_text,E'\n')) s(line)
                WHERE line<>ALL(c.old_lines)
               UNION
               SELECT e.line FROM private.extract_screened_entries('page',NULL,c.body-'path'-'slug') e
                WHERE c.screened_text='' OR e.line=ANY(c.old_lines)
               UNION
               SELECT pg_catalog.unnest(c.lines)
             ) screened
         ),
         p_intent.requested_by,p_intent.assignment_id,p_now,id
    FROM copies c;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  IF v_written+v_offline<>v_count THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;

  -- Keep the batch on the outer side of each lookup even when the
  -- statistics still describe one release per intent.
  WITH moved AS MATERIALIZED (
    SELECT tenant_id,id,moved_from_release_id FROM public.site_releases
     WHERE tenant_id=p_intent.tenant_id AND intent_id=p_intent.id AND doc_kind='page'
  )
  INSERT INTO public.media_uses (tenant_id,asset_id,release_id,created_by)
  SELECT r.tenant_id,u.asset_id,r.id,p_intent.requested_by
    FROM moved r JOIN public.media_uses u
      ON u.tenant_id=r.tenant_id AND u.release_id=r.moved_from_release_id;

  WITH moved AS MATERIALIZED (
    SELECT tenant_id,site_id,locale,doc_id,path,id,moved_from_release_id FROM public.site_releases
     WHERE tenant_id=p_intent.tenant_id AND intent_id=p_intent.id AND doc_kind='page'
  )
  UPDATE public.site_release_heads h
     SET path=r.path,release_id=r.id,head_revision=h.head_revision+1,updated_at=p_now
    FROM moved r
   WHERE h.tenant_id=r.tenant_id AND h.site_id=r.site_id AND h.locale=r.locale
     AND h.doc_kind='page' AND h.doc_id=r.doc_id AND h.status='live' AND h.release_id=r.moved_from_release_id;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  IF v_written+v_offline<>v_count OR p_intent.expires_at<=pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;
END;
$move$;
REVOKE ALL ON FUNCTION private.move_site_page_branch(public.publish_intents,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.move_site_page_branch(public.publish_intents,timestamptz) TO tenant_guard;

CREATE FUNCTION private.site_page_follows_release(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_locale text,p_release_id uuid,p_source_id uuid
) RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path = '' AS $chain$
  WITH RECURSIVE copies AS (
    SELECT id,moved_from_release_id FROM public.site_releases
     WHERE tenant_id=p_tenant_id AND site_id=p_site_id AND id=p_release_id
       AND doc_kind='page' AND doc_id=p_page_doc_id AND locale=p_locale
    UNION
    SELECT r.id,r.moved_from_release_id FROM copies c
      JOIN public.site_releases r ON r.tenant_id=p_tenant_id AND r.id=c.moved_from_release_id
       AND r.site_id=p_site_id AND r.doc_kind='page' AND r.doc_id=p_page_doc_id AND r.locale=p_locale
  )
  SELECT EXISTS (SELECT FROM copies WHERE id=p_source_id);
$chain$;
REVOKE ALL ON FUNCTION private.site_page_follows_release(uuid,uuid,uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.site_page_follows_release(uuid,uuid,uuid,text,uuid,uuid) TO tenant_guard;

-- Keep both public signatures intact. The review digest travels only in the
-- request's page metadata. Fulfilment receives the ordinary serialized body.
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  target regprocedure;
  definition text;
  part record;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('request_site_publish',
     $old$OR v_existing.site_id <> p_site_id OR v_existing.request_fingerprint <> p_request_fingerprint THEN$old$,
     $new$OR v_existing.site_id <> p_site_id OR v_existing.request_fingerprint <> p_request_fingerprint
         OR v_existing.branch_digest IS DISTINCT FROM (p_page_body->>'branchDigest') THEN$new$),
    ('request_site_publish',
     $old$  v_expires_at := pg_catalog.now() + INTERVAL '5 minutes';$old$,
     $new$  IF p_page_doc_id IS NOT NULL AND v_locale='en' THEN
    PERFORM private.check_site_page_parent(v_ctx.tenant_id,p_site_id,p_page_doc_id,v_path,p_subject_kind);
  END IF;
  IF p_page_body->>'branchDigest' IS NOT NULL AND
     (p_page_doc_id IS NULL OR v_locale<>'en' OR (p_page_body->>'branchDigest') COLLATE "C" !~ '^[a-f0-9]{64}$') THEN
    RAISE EXCEPTION 'Check the list of pages again.' USING ERRCODE='22023',HINT='branch_blocked';
  END IF;
  v_expires_at := pg_catalog.now() + INTERVAL '5 minutes';$new$),
    ('request_site_publish',
     $old$expires_at, request_key, request_fingerprint$old$,
     $new$expires_at, request_key, request_fingerprint, branch_digest$new$),
    ('request_site_publish',
     $old$v_expires_at, p_request_key, p_request_fingerprint$old$,
     $new$v_expires_at, p_request_key, p_request_fingerprint, p_page_body->>'branchDigest'$new$),
    ('fulfil_site_publish',
     $old$FILTER (WHERE r.doc_kind = 'page')$old$,
     $new$FILTER (WHERE r.doc_kind = 'page' AND r.doc_id = v_intent.page_doc_id)$new$),
    ('fulfil_site_publish',
     $old$  IF v_intent.page_doc_id IS NOT NULL THEN
    INSERT INTO public.site_releases ($old$,
     $new$  IF v_intent.page_doc_id IS NOT NULL THEN
    PERFORM private.move_site_page_branch(v_intent,v_now);
    INSERT INTO public.site_releases ($new$),
    ('read_site_publish_result',
     $old$AND r.intent_id = v_intent.id$old$,
     $new$AND r.intent_id = v_intent.id
       AND ((r.doc_kind = 'page' AND r.doc_id = v_intent.page_doc_id)
         OR (r.doc_kind = 'navigation' AND r.doc_id = v_intent.navigation_doc_id))$new$),
    ('read_site_publish_result',
     $old$SELECT h.id, h.head_revision INTO v_head$old$,
     $new$SELECT h.id, h.head_revision, h.doc_kind, h.doc_id, h.locale, h.release_id INTO v_head$new$),
    ('read_site_publish_result',
     $old$    END IF;
    RETURN '{"status":"not_withdrawn"}'::jsonb;$old$,
     $new$      IF v_head.doc_kind='page' AND v_head.release_id<>p_request_key AND
         private.site_page_follows_release(v_ctx.tenant_id,p_site_id,v_head.doc_id,v_head.locale,v_head.release_id,p_request_key) THEN
        RETURN pg_catalog.jsonb_build_object('status','not_withdrawn','movedToReleaseId',v_head.release_id);
      END IF;
    END IF;
    RETURN '{"status":"not_withdrawn"}'::jsonb;$new$),
    ('read_site_publish_result',
     $old$WHEN v_head.release_id = v_page THEN 'current'$old$,
     $new$WHEN v_head.release_id = v_page OR private.site_page_follows_release(
                             v_ctx.tenant_id,p_site_id,v_intent.page_doc_id,v_intent.locale,v_head.release_id,v_page
                           ) THEN 'current'$new$),
    ('withdraw_site_release',
     $old$  IF v_head.release_id IS DISTINCT FROM p_expected_release_id THEN$old$,
     $new$  IF v_head.release_id IS DISTINCT FROM p_expected_release_id AND
     (p_doc_kind<>'page' OR private.site_page_follows_release(
       v_ctx.tenant_id,p_site_id,p_doc_id,v_locale,v_head.release_id,p_expected_release_id
     ) IS NOT TRUE) THEN$new$),
    ('withdraw_site_release',
     $old$      'withdrawn_release_id', v_head.release_id,$old$,
     $new$      'withdrawn_release_id', p_expected_release_id,$new$),
    ('withdraw_site_release',
     $old$    'withdrawn_release_id', v_head.release_id,
    'head_revision'$old$,
     $new$    'withdrawn_release_id', p_expected_release_id,
    'head_revision'$new$)
  ) edits(name,anchor,replacement)
  LOOP
    SELECT p.oid INTO STRICT target FROM pg_catalog.pg_proc p
     WHERE p.pronamespace='tenant_guard'::regnamespace AND p.proname=part.name;
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,part.anchor))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of %',target;
    END IF;
    EXECUTE pg_catalog.replace(definition,part.anchor,part.replacement);
  END LOOP;
END;
$patch$;
ALTER FUNCTION tenant_guard.fulfil_site_publish(uuid,uuid,uuid,uuid,text,jsonb,uuid[],uuid[],uuid[],uuid,timestamptz,jsonb,text,uuid[],uuid[],text[],text[],timestamptz)
  SET lock_timeout TO '5s';
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
NOTIFY pgrst, 'reload schema';
COMMIT;
