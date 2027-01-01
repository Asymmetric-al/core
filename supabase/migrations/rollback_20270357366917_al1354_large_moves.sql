-- AL-1354. Refuse to lose unfinished work or its publication receipts.
-- After the first preparation, keep the schema and correct forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE private.site_branch_preparations IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
  IF EXISTS (SELECT FROM private.site_branch_preparations) THEN
    RAISE EXCEPTION 'A branch preparation exists. Keep the preparation and correct forward.';
  END IF;
END;
$check$;
DROP FUNCTION public.prepare_site_page_branch(uuid,uuid,uuid,text,text,integer,text,integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  target regprocedure;
  definition text;
  part record;
  patched integer := 0;
BEGIN
  FOR target IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='tenant_guard'::regnamespace AND proname IN ('review_site_page_branch','request_site_publish','fulfil_site_publish') LOOP
  definition := pg_get_functiondef(target);
  FOR part IN SELECT * FROM (VALUES
    ('review_site_page_branch',
     $old$  SELECT pg_catalog.jsonb_object_agg(reader,pg_catalog.jsonb_build_object(
           'count',LEAST((v_branch->>'count')::integer,pages+1),'tooLarge',(v_branch->>'count')::integer>pages,
           'matches',(SELECT count(*) FROM matches WHERE place<=pages+1),
           'blockerCount',(SELECT count(item->>'blocker') FROM checked WHERE place<=pages+1),
           'rows',(SELECT COALESCE(pg_catalog.jsonb_agg(item - 'releaseId' - 'revision' - 'lines'
               ORDER BY (item->>'blocker') IS NULL,ord),'[]'::jsonb)
             FROM (SELECT * FROM matches WHERE place<=pages+1
                    ORDER BY (item->>'blocker') IS NULL,ord LIMIT 100 OFFSET p_offset) AS chunk)))
    INTO v_views
    FROM (VALUES ('unprepared',1000),('withPreparation',2000)) AS limits(reader,pages);
  RETURN (v_branch - 'picturesAllowed') || v_position || (v_views->'unprepared') || (v_views - 'unprepared');$old$,
     $new$  SELECT (SELECT count(*) FROM matches),(SELECT count(item->>'blocker') FROM checked),
         COALESCE(pg_catalog.jsonb_agg(item - 'releaseId' - 'revision' - 'lines'
           ORDER BY (item->>'blocker') IS NULL,ord),'[]'::jsonb)
    INTO v_matches,v_blockers,v_rows
    FROM (SELECT * FROM matches ORDER BY (item->>'blocker') IS NULL,ord LIMIT 100 OFFSET p_offset) AS chunk;
  RETURN v_branch || pg_catalog.jsonb_build_object('rows',v_rows,'matches',v_matches,
    'blockerCount',v_blockers,'tooLarge',(v_branch->>'count')::integer>1000);$new$),
    ('review_site_page_branch',
     $old$    SELECT item,ord,place FROM checked$old$,
     $new$    SELECT item,ord FROM checked$new$),
    ('review_site_page_branch',
     $old$WHEN (v_branch->>'picturesAllowed')::boolean IS NOT TRUE AND item->>'blocker' IS NULL AND EXISTS ($old$,
     $new$WHEN item->>'blocker' IS NULL AND EXISTS ($new$),
    ('review_site_page_branch',
     $old$  v_position := private.branch_review_position(v_ctx,p_site_id,p_page_doc_id,
    jsonb_build_object('destination',p_path,'count',v_branch->'count','digest',v_branch->'digest'));
  IF p_search IS NULL THEN
    p_search := coalesce(v_position->>'search','');
    p_offset := coalesce((v_position->>'offset')::integer,0);
  END IF;
  WITH checked AS MATERIALIZED (
    SELECT ord,row_number() OVER (ORDER BY (item->>'oldPath') COLLATE "C") AS place,CASE$old$,
     $new$  WITH checked AS MATERIALIZED (
    SELECT ord,CASE$new$),
    ('review_site_page_branch',
     $old$  v_position jsonb;
  v_views jsonb;$old$,
     $new$  v_rows jsonb;
  v_matches integer;
  v_blockers integer;$new$),
    ('request_site_publish',
     $old$    PERFORM private.check_site_page_parent(v_ctx.tenant_id,p_site_id,p_page_doc_id,v_path,p_subject_kind);
    PERFORM private.check_branch_size(v_ctx.tenant_id,p_site_id,p_page_doc_id,v_path);$old$,
     $new$    PERFORM private.check_site_page_parent(v_ctx.tenant_id,p_site_id,p_page_doc_id,v_path,p_subject_kind);$new$),
    ('fulfil_site_publish',
     $old$        v_page_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_page_rev;
    END IF;
  END IF;
  IF v_intent.branch_digest IS NOT NULL AND v_intent.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;$old$,
     $new$        v_page_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_page_rev;
    END IF;
  END IF;$new$)
  ) AS changes(name,anchor,replacement)
    WHERE name=(SELECT proname FROM pg_proc WHERE oid=target)
  LOOP
    IF cardinality(string_to_array(definition,part.anchor))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at %',target,part.anchor;
    END IF;
    definition := replace(definition,part.anchor,part.replacement);
  END LOOP;
  EXECUTE definition;
  patched := patched + 1;
  END LOOP;
  IF patched <> 3 THEN
    RAISE EXCEPTION 'Missing or overloaded publication command';
  END IF;
END;
$patch$;
DROP FUNCTION tenant_guard.prepare_site_page_branch(uuid,uuid,uuid,text,text,integer,text,integer);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DO $patch$
DECLARE
  target regprocedure;
  definition text;
  part record;
  patched integer := 0;
BEGIN
  FOR target IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='private'::regnamespace AND proname IN ('site_page_branch','move_site_page_branch') LOOP
  definition := pg_get_functiondef(target);
  FOR part IN SELECT * FROM (VALUES
    ('site_page_branch',
     $old$  IF (v_result->>'count')::integer BETWEEN 251 AND 2000 THEN
    WITH uses AS MATERIALIZED (
      SELECT u.release_id,u.asset_id FROM public.media_uses u
       WHERE u.tenant_id=p_tenant_id AND u.release_id=ANY(ARRAY(
         SELECT (item->>'releaseId')::uuid FROM jsonb_array_elements(v_result->'rows') item
       ))
    ), decisions AS MATERIALIZED (
      SELECT asset_id,private.cms_picture_decision(p_tenant_id,p_site_id,'en',asset_id) AS answer
        FROM (SELECT DISTINCT asset_id FROM uses) assets
    )
    SELECT v_result || jsonb_build_object(
      'picturesAllowed',coalesce(bool_and((answer->>'state'='allowed') IS TRUE),true),
      'digest',encode(sha256(convert_to((v_result->>'digest') || (v_result->>'blockerCount') || coalesce(v_result->>'rootBlocker','') ||
         coalesce(string_agg(u.release_id::text||u.asset_id::text||coalesce(answer->>'revision','-')||coalesce(answer->>'state','-'),
           ',' ORDER BY u.release_id,u.asset_id),''),'UTF8')),'hex')
    ) INTO v_result FROM uses u JOIN decisions USING(asset_id);
  END IF;
  RETURN v_result;$old$,
     $new$  RETURN v_result;$new$),
    ('site_page_branch',
     $old$WHEN (SELECT count(*) FROM candidates)>250 AND (
          ((cardinality(c.referenced_worker_ids)>0 OR cardinality(c.referenced_fund_ids)>0)
            AND NOT private.site_release_servable(p_tenant_id,c.referenced_worker_ids,c.referenced_fund_ids,c.reach))
          OR (cardinality(v_names)>0 AND EXISTS (
            SELECT FROM unnest(v_names) n WHERE strpos(c.screened_text,n)>0
          ))
        ) THEN 'Check who can see this page before moving it.'
        WHEN c.subject_kind IS NULL$old$,
     $new$WHEN c.subject_kind IS NULL$new$),
    ('site_page_branch',
     $old$SELECT h.doc_id,h.release_id,h.head_revision,h.path,
           r.referenced_worker_ids,r.referenced_fund_ids,r.reach,r.screened_text,$old$,
     $new$SELECT h.doc_id,h.release_id,h.head_revision,h.path,$new$),
    ('site_page_branch',
     $old$SELECT r.subject_kind,r.body,r.referenced_worker_ids,r.referenced_fund_ids,r.reach,r.screened_text FROM public.site_releases r$old$,
     $new$SELECT r.subject_kind,r.body FROM public.site_releases r$new$),
    ('site_page_branch',
     $old$      SELECT h.id,h.tenant_id FROM public.site_release_heads h
       WHERE h.site_id=p_site_id AND h.doc_kind='page' AND h.status='live'
         AND h.locale='en' AND h.path=c.destination LIMIT 1
    ) taken ON taken.tenant_id=p_tenant_id$old$,
     $new$      SELECT h.id FROM public.site_release_heads h
       WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.doc_kind='page'
         AND h.status='live' AND h.locale='en' AND h.path=c.destination LIMIT 1
    ) taken ON true$new$),
    ('site_page_branch',
     $old$ORDER BY h.path LIMIT 2001$old$,
     $new$ORDER BY h.path LIMIT 1001$new$),
    ('move_site_page_branch',
     $old$  IF v_count<=250 AND v_base<>p_intent.page_path THEN
    PERFORM private.take_site_branch(p_intent,v_count);
  END IF;
  IF v_count=0 THEN$old$,
     $new$  IF v_count=0 THEN$new$),
    ('move_site_page_branch',
     $old$    FROM copies c;
  GET DIAGNOSTICS v_written = ROW_COUNT;
  END IF;$old$,
     $new$    FROM copies c;
  GET DIAGNOSTICS v_written = ROW_COUNT;$new$),
    ('move_site_page_branch',
     $old$  IF v_count>250 THEN
    SELECT jsonb_object_agg(entry->>'source',entry) INTO v_prepared
      FROM jsonb_array_elements(private.take_site_branch(p_intent,v_count)) entry;
  END IF;
  IF v_prepared IS NOT NULL THEN
    INSERT INTO public.site_releases (
      tenant_id,site_id,intent_id,doc_kind,doc_id,doc_version_id,doc_updated_at,locale,path,
      subject_kind,ministry_assignment_id,fund_id,referenced_worker_ids,referenced_fund_ids,referenced_page_paths,
      reach,content_digest,body,screened_text,published_by,published_by_assignment_id,published_at,moved_from_release_id
    )
    SELECT r.tenant_id,r.site_id,p_intent.id,r.doc_kind,r.doc_id,r.doc_version_id,coalesce(r.doc_updated_at,r.published_at),r.locale,c.path,
           r.subject_kind,r.ministry_assignment_id,r.fund_id,r.referenced_worker_ids,r.referenced_fund_ids,r.referenced_page_paths,
           r.reach,c.digest,r.body || jsonb_build_object('path',c.path,'slug',substr(c.path,2)),c.screened,
           p_intent.requested_by,p_intent.assignment_id,p_now,r.id
      FROM public.site_releases r
      CROSS JOIN LATERAL jsonb_to_record(v_prepared->r.id::text) c(path text,digest text,screened text)
     WHERE r.id=ANY(ARRAY(SELECT jsonb_object_keys(v_prepared)::uuid))
            AND r.tenant_id=p_intent.tenant_id AND r.site_id=p_intent.site_id AND r.locale='en'
            AND r.doc_kind='page' AND r.subject_kind IN ('standard','article');
    GET DIAGNOSTICS v_written = ROW_COUNT;
  ELSE
  WITH copies AS MATERIALIZED ($old$,
     $new$  WITH copies AS MATERIALIZED ($new$),
    ('move_site_page_branch',
     $old$  IF v_count>250 AND ((v_branch->>'picturesAllowed')::boolean IS NOT TRUE
     OR (v_branch->>'blockerCount')::integer>0 OR v_branch->>'rootBlocker' IS NOT NULL) THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;
  IF (v_branch->>'blockerCount')::integer>0 THEN$old$,
     $new$  IF (v_branch->>'blockerCount')::integer>0 THEN$new$),
    ('move_site_page_branch',
     $old$more than 2,000 pages$old$,
     $new$more than 1,000 pages$new$),
    ('move_site_page_branch',
     $old$v_count > 2000$old$,
     $new$v_count > 1000$new$),
    ('move_site_page_branch',
     $old$  -- Read the batch once even when statistics still describe one release per intent.
  SELECT jsonb_object_agg(moved_from_release_id,jsonb_build_array(id,path,doc_id)) INTO v_moved
    FROM public.site_releases
   WHERE tenant_id=p_intent.tenant_id AND site_id=p_intent.site_id AND locale='en'
     AND intent_id=p_intent.id AND doc_kind='page' AND moved_from_release_id IS NOT NULL;
  IF v_count>250 THEN
    PERFORM private.copy_branch_pictures(p_intent.id);
  ELSE
    INSERT INTO public.media_uses (tenant_id,asset_id,release_id,created_by)
    SELECT u.tenant_id,u.asset_id,(v_moved->u.release_id::text->>0)::uuid,p_intent.requested_by
      FROM public.media_uses u
     WHERE u.tenant_id=p_intent.tenant_id
       AND u.release_id=ANY(ARRAY(SELECT jsonb_object_keys(v_moved)::uuid));
  END IF;

  UPDATE public.site_release_heads h
     SET path=v_moved->h.release_id::text->>1,release_id=(v_moved->h.release_id::text->>0)::uuid,
         head_revision=h.head_revision+1,updated_at=p_now
   WHERE h.tenant_id=p_intent.tenant_id AND h.site_id=p_intent.site_id AND h.locale='en'
     AND h.doc_kind='page' AND h.status='live' AND starts_with(h.path,v_base || '/')
     AND (v_moved->h.release_id::text->>2)::uuid=h.doc_id;
$old$,
     $new$  -- Keep the batch on the outer side of each lookup even when the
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
$new$),
    ('move_site_page_branch',
     $old$  v_blockers text;
  v_moved jsonb;
  v_prepared jsonb;$old$,
     $new$  v_blockers text;$new$)
  ) AS changes(name,anchor,replacement)
    WHERE name=(SELECT proname FROM pg_proc WHERE oid=target)
  LOOP
    IF cardinality(string_to_array(definition,part.anchor))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at %',target,part.anchor;
    END IF;
    definition := replace(definition,part.anchor,part.replacement);
  END LOOP;
  EXECUTE definition;
  patched := patched + 1;
  END LOOP;
  IF patched <> 2 THEN
    RAISE EXCEPTION 'Missing or overloaded publication command';
  END IF;
END;
$patch$;

DROP FUNCTION private.copy_branch_pictures(uuid);
DROP FUNCTION private.take_site_branch(public.publish_intents,integer);
DROP FUNCTION private.stage_site_branch(tenant_guard.command_context,uuid,uuid,text,text,integer,text,integer);
DROP FUNCTION private.branch_review_position(tenant_guard.command_context,uuid,uuid,jsonb);
DROP FUNCTION private.check_branch_size(uuid,uuid,uuid,text);
DROP TABLE private.site_branch_preparations;
ALTER TABLE public.site_releases ALTER COLUMN capacity_profile SET DEFAULT 1;

NOTIFY pgrst, 'reload schema';
COMMIT;
