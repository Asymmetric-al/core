-- AL-1354. Compile a large move privately, in order, before one ordinary confirmation.
-- LOCK-REVIEWED: issue=AL-1354 The first DO block replaces the functions private.site_page_branch and private.move_site_page_branch, whose text reads and writes public.media_uses when they are called. The block itself reads and locks no table.
-- Recovery. A second run fails at CREATE TABLE site_branch_preparations. If the ledger row is missing,
-- verify the command patches and grants before repairing that row.
-- Check begins
-- SELECT to_regclass('private.site_branch_preparations') IS NOT NULL
--  AND has_function_privilege('authenticated','public.prepare_site_page_branch(uuid,uuid,uuid,text,text,integer,text,integer)','EXECUTE')
--  AND (SELECT count(*) FROM pg_proc WHERE pronamespace='tenant_guard'::regnamespace AND
--    ((proname='review_site_page_branch' AND strpos(prosrc,'branch_review_position')>0)
--     OR (proname='request_site_publish' AND strpos(prosrc,'check_branch_size')>0)
--     OR (proname='fulfil_site_publish' AND strpos(prosrc,'v_intent.branch_digest')>0)))=3;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.site_releases ALTER COLUMN capacity_profile SET DEFAULT 2;

CREATE TABLE private.site_branch_preparations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  locale text NOT NULL CHECK (locale='en'),
  actor_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  page_id uuid NOT NULL,
  destination text NOT NULL,
  digest text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
  members jsonb NOT NULL,
  compiled jsonb NOT NULL DEFAULT '[]',
  prepared integer NOT NULL DEFAULT 0 CHECK (prepared BETWEEN 0 AND 2000),
  search text NOT NULL DEFAULT '' CHECK (length(search)<=200),
  list_offset integer NOT NULL DEFAULT 0 CHECK (list_offset BETWEEN 0 AND 2000),
  used_at timestamptz,
  FOREIGN KEY (tenant_id,site_id) REFERENCES public.sites(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,assignment_id) REFERENCES authz.memberships(tenant_id,id)
);
CREATE UNIQUE INDEX site_branch_preparations_open ON private.site_branch_preparations
  (tenant_id,site_id,locale,actor_id,assignment_id,page_id) WHERE used_at IS NULL;
CREATE INDEX site_branch_preparations_expiry ON private.site_branch_preparations
  (tenant_id,site_id,locale,expires_at) WHERE used_at IS NULL;
CREATE INDEX site_branch_preparations_assignment ON private.site_branch_preparations(tenant_id,assignment_id);
ALTER TABLE private.site_branch_preparations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.site_branch_preparations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.site_branch_preparations FROM PUBLIC,anon,authenticated,service_role,tenant_guard,cms_runtime;

CREATE FUNCTION private.check_branch_size(p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $size$
DECLARE
  base text := private.site_page_branch_base(p_tenant_id,p_site_id,p_page_doc_id);
BEGIN
  IF base IS NOT NULL AND base<>'/' AND base<>p_path AND EXISTS (
    SELECT FROM public.site_release_heads h WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id
      AND h.locale='en' AND h.doc_kind='page' AND h.doc_id<>p_page_doc_id AND starts_with(h.path,base||'/')
      AND (h.status='live' OR private.site_page_branch_base(h.tenant_id,h.site_id,h.doc_id) IS NOT NULL)
      OFFSET 2000
  ) THEN
    RAISE EXCEPTION 'This would move more than 2,000 pages at once. Move a smaller part first.'
      USING ERRCODE='22023',HINT='branch_blocked';
  END IF;
END;
$size$;

CREATE FUNCTION private.branch_review_position(
  p_ctx tenant_guard.command_context,p_site_id uuid,p_page_doc_id uuid,p_branch jsonb
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $position$
DECLARE
  saved record;
  changed boolean;
  checked_at timestamptz := statement_timestamp();
  total integer := (p_branch->>'count')::integer;
BEGIN
  IF p_ctx.tenant_id IS DISTINCT FROM nullif(current_setting('app.current_tenant_id',true),'')::uuid THEN
    RAISE EXCEPTION 'Website unavailable.' USING ERRCODE='42501';
  END IF;
  SELECT digest,prepared,search,list_offset,expires_at INTO saved FROM private.site_branch_preparations
   WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en' AND actor_id=p_ctx.actor_id
     AND assignment_id=p_ctx.assignment_id AND page_id=p_page_doc_id AND used_at IS NULL
     AND destination=p_branch->>'destination' AND (total>250 OR expires_at>checked_at);
  changed := FOUND AND (saved.digest<>p_branch->>'digest' OR saved.expires_at<=checked_at);
  IF total<=250 OR total>2000 THEN
    RETURN CASE WHEN changed THEN '{"changed":true}' ELSE '{}' END::jsonb;
  END IF;
  IF changed OR saved.digest IS NULL THEN
    RETURN jsonb_build_object('changed',changed,'prepared',0,'search','','offset',0);
  END IF;
  RETURN jsonb_build_object('prepared',saved.prepared,'search',saved.search,'offset',saved.list_offset);
END;
$position$;

CREATE FUNCTION private.stage_site_branch(
  p_ctx tenant_guard.command_context,p_site_id uuid,p_page_doc_id uuid,p_path text,
  p_digest text,p_prepared integer,p_search text,p_offset integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $stage$
DECLARE
  work private.site_branch_preparations;
  branch jsonb;
  batch jsonb;
  finish integer;
BEGIN
  IF p_ctx.tenant_id IS DISTINCT FROM nullif(current_setting('app.current_tenant_id',true),'')::uuid THEN
    RAISE EXCEPTION 'Website unavailable.' USING ERRCODE='42501';
  END IF;
  IF p_prepared=0 THEN
    DELETE FROM private.site_branch_preparations WHERE id IN (
      SELECT id FROM private.site_branch_preparations
       WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en'
         AND expires_at<=statement_timestamp() AND used_at IS NULL
       ORDER BY expires_at LIMIT 8 FOR UPDATE SKIP LOCKED
    );
  END IF;
  SELECT * INTO work FROM private.site_branch_preparations
   WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en' AND actor_id=p_ctx.actor_id
     AND assignment_id=p_ctx.assignment_id AND page_id=p_page_doc_id AND used_at IS NULL FOR UPDATE;

  IF p_prepared=0 AND (work.digest IS DISTINCT FROM p_digest OR work.expires_at<=clock_timestamp()) THEN
    PERFORM private.check_site_page_parent(p_ctx.tenant_id,p_site_id,p_page_doc_id,p_path,'standard');
    branch := private.site_page_branch(p_ctx.tenant_id,p_site_id,p_page_doc_id,p_path);
    IF (branch->>'count')::integer NOT BETWEEN 251 AND 2000 OR branch->>'digest' IS DISTINCT FROM p_digest
       OR branch->>'rootBlocker' IS NOT NULL OR (branch->>'blockerCount')::integer<>0
       OR (branch->>'picturesAllowed')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
        USING ERRCODE='40001',HINT='branch_changed';
    END IF;
    DELETE FROM private.site_branch_preparations WHERE id=work.id;
    INSERT INTO private.site_branch_preparations
      (tenant_id,site_id,locale,actor_id,assignment_id,page_id,destination,digest,members)
    SELECT p_ctx.tenant_id,p_site_id,'en',p_ctx.actor_id,p_ctx.assignment_id,p_page_doc_id,p_path,p_digest,
           jsonb_agg(jsonb_build_array(item->>'releaseId',item->>'newPath') ORDER BY ord)
      FROM jsonb_array_elements(branch->'rows') WITH ORDINALITY AS rows(item,ord)
    ON CONFLICT (tenant_id,site_id,locale,actor_id,assignment_id,page_id) WHERE used_at IS NULL DO NOTHING;
    SELECT * INTO work FROM private.site_branch_preparations
     WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en' AND actor_id=p_ctx.actor_id
       AND assignment_id=p_ctx.assignment_id AND page_id=p_page_doc_id AND used_at IS NULL FOR UPDATE;
  END IF;

  IF work.id IS NULL OR work.digest IS DISTINCT FROM p_digest OR work.destination IS DISTINCT FROM p_path
     OR work.expires_at<=clock_timestamp() OR p_prepared>work.prepared THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;
  IF p_prepared<work.prepared THEN
    RETURN jsonb_build_object('prepared',work.prepared);
  END IF;

  finish := least(work.prepared+250,jsonb_array_length(work.members));
  IF finish>work.prepared THEN
    WITH copies AS MATERIALIZED (
      SELECT r.id, item->>1 AS path, r.body || jsonb_build_object('path',item->>1,'slug',substr(item->>1,2)) AS body
        FROM generate_series(work.prepared,finish-1) AS n
        CROSS JOIN LATERAL (SELECT work.members->n AS item) m
        JOIN public.site_releases r ON r.tenant_id=p_ctx.tenant_id AND r.site_id=p_site_id
          AND r.locale='en' AND r.doc_kind='page' AND r.id=(item->>0)::uuid
    )
    SELECT jsonb_agg(jsonb_build_object('source',id,'path',path,
      'digest',encode(sha256(convert_to(body::text,'UTF8')),'hex'),
      'screened',private.extract_release_screened_text(path,body))) INTO batch FROM copies;
  END IF;
  IF finish>work.prepared OR work.search<>p_search OR work.list_offset<>p_offset THEN
    UPDATE private.site_branch_preparations
       SET prepared=finish,compiled=compiled || coalesce(batch,'[]'::jsonb),search=p_search,list_offset=p_offset
     WHERE id=work.id;
  END IF;
  RETURN jsonb_build_object('prepared',finish);
END;
$stage$;

CREATE FUNCTION private.take_site_branch(p_intent public.publish_intents,p_count integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $take$
DECLARE
  work private.site_branch_preparations;
  names text[];
BEGIN
  IF p_intent.tenant_id IS DISTINCT FROM nullif(current_setting('app.current_tenant_id',true),'')::uuid THEN
    RAISE EXCEPTION 'Website unavailable.' USING ERRCODE='42501';
  END IF;
  IF p_count>250 THEN
    SELECT * INTO work FROM private.site_branch_preparations
     WHERE tenant_id=p_intent.tenant_id AND site_id=p_intent.site_id AND locale=p_intent.locale
       AND actor_id=p_intent.requested_by AND assignment_id=p_intent.assignment_id AND page_id=p_intent.page_doc_id
       AND digest=p_intent.branch_digest AND destination=p_intent.page_path AND prepared=p_count
       AND started_at<=p_intent.created_at AND expires_at>clock_timestamp() AND used_at IS NULL FOR UPDATE;
  END IF;
  -- The release before this one confirms up to 1,000 pages without preparing them. It may run
  -- beside this schema, or again after the application was taken back. No answer means: the
  -- command copies the reviewed pages itself, as before.
  IF work.id IS NULL AND p_count<=1000 THEN
    DELETE FROM private.site_branch_preparations
     WHERE tenant_id=p_intent.tenant_id AND site_id=p_intent.site_id AND locale=p_intent.locale
       AND actor_id=p_intent.requested_by AND assignment_id=p_intent.assignment_id
       AND page_id=p_intent.page_doc_id AND used_at IS NULL;
    RETURN NULL;
  END IF;
  IF work.id IS NULL THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;
  names := private.withheld_folded_names_for_parties(p_intent.tenant_id,NULL);
  IF EXISTS (
    SELECT FROM jsonb_to_recordset(work.compiled) c(source uuid,screened text)
    JOIN public.site_releases r ON r.id=c.source AND r.tenant_id=work.tenant_id AND r.site_id=work.site_id
     AND r.locale=work.locale AND r.doc_kind='page'
    WHERE (cardinality(names)>0 AND EXISTS (SELECT FROM unnest(names) n WHERE strpos(c.screened,n)>0))
      OR ((cardinality(r.referenced_worker_ids)>0 OR cardinality(r.referenced_fund_ids)>0)
        AND NOT private.site_release_servable(r.tenant_id,r.referenced_worker_ids,r.referenced_fund_ids,r.reach))
  ) THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;
  UPDATE private.site_branch_preparations SET used_at=clock_timestamp(),members='[]',compiled='[]',search='',list_offset=0
   WHERE id=work.id;
  RETURN work.compiled;
END;
$take$;

-- Use the same admission command as bind_cms_picture_answer. The website lock
-- serializes permission changes. Bind every new use to the checked revision,
-- including repeated uses of a picture on different pages.
CREATE FUNCTION private.copy_branch_pictures(p_intent_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $pictures$
DECLARE
  intent public.publish_intents;
  moved jsonb;
BEGIN
  SELECT * INTO STRICT intent FROM public.publish_intents
   WHERE id=p_intent_id AND tenant_id=nullif(current_setting('app.current_tenant_id',true),'')::uuid
     AND status='fulfilled' AND locale='en' AND branch_digest IS NOT NULL;
  SELECT jsonb_object_agg(moved_from_release_id,id) INTO moved
    FROM public.site_releases
   WHERE tenant_id=intent.tenant_id AND site_id=intent.site_id AND locale=intent.locale
     AND intent_id=intent.id AND doc_kind='page' AND moved_from_release_id IS NOT NULL;
  WITH copies AS (
    INSERT INTO public.media_uses (tenant_id,asset_id,release_id,created_by)
    SELECT u.tenant_id,u.asset_id,(moved->>u.release_id::text)::uuid,intent.requested_by
      FROM public.media_uses u
     WHERE u.tenant_id=intent.tenant_id
       AND u.release_id=ANY(ARRAY(SELECT jsonb_object_keys(moved)::uuid))
    RETURNING asset_id,release_id
  ), decisions AS MATERIALIZED (
    SELECT asset_id,private.require_cms_picture(intent.tenant_id,intent.site_id,intent.locale,asset_id) AS revision
      FROM (SELECT DISTINCT asset_id FROM copies) pictures
  )
  INSERT INTO private.cms_media_release_answers(tenant_id,site_id,locale,asset_id,release_id,revision)
  SELECT intent.tenant_id,intent.site_id,intent.locale,c.asset_id,c.release_id,d.revision
    FROM copies c JOIN decisions d USING (asset_id);
EXCEPTION WHEN insufficient_privilege THEN
  RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
    USING ERRCODE='40001',HINT='branch_changed';
END;
$pictures$;

REVOKE ALL ON FUNCTION private.check_branch_size(uuid,uuid,uuid,text),
 private.branch_review_position(tenant_guard.command_context,uuid,uuid,jsonb),
 private.stage_site_branch(tenant_guard.command_context,uuid,uuid,text,text,integer,text,integer),
 private.copy_branch_pictures(uuid),
 private.take_site_branch(public.publish_intents,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.check_branch_size(uuid,uuid,uuid,text),
 private.branch_review_position(tenant_guard.command_context,uuid,uuid,jsonb),
 private.stage_site_branch(tenant_guard.command_context,uuid,uuid,text,text,integer,text,integer),
 private.copy_branch_pictures(uuid),
 private.take_site_branch(public.publish_intents,integer) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.prepare_site_page_branch(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text,p_digest text,p_prepared integer,p_search text,p_offset integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s' AS $prepare$
DECLARE
  ctx tenant_guard.command_context;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id,'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(ctx,'web_studio.publish');
  IF NOT EXISTS (SELECT FROM public.sites WHERE tenant_id=ctx.tenant_id AND id=p_site_id AND status='active' FOR SHARE) THEN
    RAISE EXCEPTION 'Website unavailable.' USING ERRCODE='42501';
  END IF;
  IF p_page_doc_id IS NULL OR p_path IS NULL OR p_path='/' OR private.normalize_site_page_path(substr(p_path,2)) IS DISTINCT FROM p_path
     OR p_digest IS NULL OR p_digest COLLATE "C" !~ '^[a-f0-9]{64}$' OR p_prepared IS NULL OR p_prepared NOT BETWEEN 0 AND 2000
     OR p_search IS NULL OR length(p_search)>200 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 2000 THEN
    RAISE EXCEPTION 'Check the list of pages again.' USING ERRCODE='22023',HINT='branch_blocked';
  END IF;
  RETURN private.stage_site_branch(ctx,p_site_id,p_page_doc_id,p_path,p_digest,p_prepared,p_search,p_offset);
END;
$prepare$;
REVOKE ALL ON FUNCTION tenant_guard.prepare_site_page_branch(uuid,uuid,uuid,text,text,integer,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_site_page_branch(uuid,uuid,uuid,text,text,integer,text,integer) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.prepare_site_page_branch(
  p_tenant_id uuid,p_site_id uuid,p_page_doc_id uuid,p_path text,p_digest text,p_prepared integer,p_search text,p_offset integer
) RETURNS jsonb LANGUAGE sql SET search_path = '' AS $prepare$
  SELECT tenant_guard.prepare_site_page_branch(p_tenant_id,p_site_id,p_page_doc_id,p_path,p_digest,p_prepared,p_search,p_offset);
$prepare$;
REVOKE ALL ON FUNCTION public.prepare_site_page_branch(uuid,uuid,uuid,text,text,integer,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.prepare_site_page_branch(uuid,uuid,uuid,text,text,integer,text,integer) TO authenticated;

-- Patch the running commands.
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
     $old$ORDER BY h.path LIMIT 1001$old$,
     $new$ORDER BY h.path LIMIT 2001$new$),
    ('site_page_branch',
     $old$      SELECT h.id FROM public.site_release_heads h
       WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.doc_kind='page'
         AND h.status='live' AND h.locale='en' AND h.path=c.destination LIMIT 1
    ) taken ON true$old$,
     $new$      SELECT h.id,h.tenant_id FROM public.site_release_heads h
       WHERE h.site_id=p_site_id AND h.doc_kind='page' AND h.status='live'
         AND h.locale='en' AND h.path=c.destination LIMIT 1
    ) taken ON taken.tenant_id=p_tenant_id$new$),
    ('site_page_branch',
     $old$SELECT r.subject_kind,r.body FROM public.site_releases r$old$,
     $new$SELECT r.subject_kind,r.body,r.referenced_worker_ids,r.referenced_fund_ids,r.reach,r.screened_text FROM public.site_releases r$new$),
    ('site_page_branch',
     $old$SELECT h.doc_id,h.release_id,h.head_revision,h.path,$old$,
     $new$SELECT h.doc_id,h.release_id,h.head_revision,h.path,
           r.referenced_worker_ids,r.referenced_fund_ids,r.reach,r.screened_text,$new$),
    ('site_page_branch',
     $old$WHEN c.subject_kind IS NULL$old$,
     $new$WHEN (SELECT count(*) FROM candidates)>250 AND (
          ((cardinality(c.referenced_worker_ids)>0 OR cardinality(c.referenced_fund_ids)>0)
            AND NOT private.site_release_servable(p_tenant_id,c.referenced_worker_ids,c.referenced_fund_ids,c.reach))
          OR (cardinality(v_names)>0 AND EXISTS (
            SELECT FROM unnest(v_names) n WHERE strpos(c.screened_text,n)>0
          ))
        ) THEN 'Check who can see this page before moving it.'
        WHEN c.subject_kind IS NULL$new$),
    ('site_page_branch',
     $old$  RETURN v_result;$old$,
     $new$  IF (v_result->>'count')::integer BETWEEN 251 AND 2000 THEN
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
  RETURN v_result;$new$),
    ('move_site_page_branch',
     $old$  IF v_count=0 THEN$old$,
     $new$  IF v_count<=250 AND v_base<>p_intent.page_path THEN
    PERFORM private.take_site_branch(p_intent,v_count);
  END IF;
  IF v_count=0 THEN$new$),
    ('move_site_page_branch',
     $old$  v_blockers text;$old$,
     $new$  v_blockers text;
  v_moved jsonb;
  v_prepared jsonb;$new$),
    ('move_site_page_branch',
     $old$  -- Keep the batch on the outer side of each lookup even when the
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
$old$,
     $new$  -- Read the batch once even when statistics still describe one release per intent.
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
$new$),
    ('move_site_page_branch',
     $old$v_count > 1000$old$,
     $new$v_count > 2000$new$),
    ('move_site_page_branch',
     $old$more than 1,000 pages$old$,
     $new$more than 2,000 pages$new$),
    ('move_site_page_branch',
     $old$  IF (v_branch->>'blockerCount')::integer>0 THEN$old$,
     $new$  IF v_count>250 AND ((v_branch->>'picturesAllowed')::boolean IS NOT TRUE
     OR (v_branch->>'blockerCount')::integer>0 OR v_branch->>'rootBlocker' IS NOT NULL) THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
  END IF;
  IF (v_branch->>'blockerCount')::integer>0 THEN$new$),
    ('move_site_page_branch',
     $old$  WITH copies AS MATERIALIZED ($old$,
     $new$  IF v_count>250 THEN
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
  WITH copies AS MATERIALIZED ($new$),
    ('move_site_page_branch',
     $old$    FROM copies c;
  GET DIAGNOSTICS v_written = ROW_COUNT;$old$,
     $new$    FROM copies c;
  GET DIAGNOSTICS v_written = ROW_COUNT;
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
  IF patched <> 2 THEN
    RAISE EXCEPTION 'Missing or overloaded publication command';
  END IF;
END;
$patch$;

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
     $old$  v_rows jsonb;
  v_matches integer;
  v_blockers integer;$old$,
     $new$  v_position jsonb;
  v_views jsonb;$new$),
    ('review_site_page_branch',
     $old$  WITH checked AS MATERIALIZED (
    SELECT ord,CASE$old$,
     $new$  v_position := private.branch_review_position(v_ctx,p_site_id,p_page_doc_id,
    jsonb_build_object('destination',p_path,'count',v_branch->'count','digest',v_branch->'digest'));
  IF p_search IS NULL THEN
    p_search := coalesce(v_position->>'search','');
    p_offset := coalesce((v_position->>'offset')::integer,0);
  END IF;
  WITH checked AS MATERIALIZED (
    SELECT ord,row_number() OVER (ORDER BY (item->>'oldPath') COLLATE "C") AS place,CASE$new$),
    ('review_site_page_branch',
     $old$WHEN item->>'blocker' IS NULL AND EXISTS ($old$,
     $new$WHEN (v_branch->>'picturesAllowed')::boolean IS NOT TRUE AND item->>'blocker' IS NULL AND EXISTS ($new$),
    ('review_site_page_branch',
     $old$    SELECT item,ord FROM checked$old$,
     $new$    SELECT item,ord,place FROM checked$new$),
    -- The release before this one can't prepare a move. It keeps its limit of 1,000 pages, and its list
    -- and every count come from the first 1,001 addresses. An editor that prepares reads withPreparation.
    ('review_site_page_branch',
     $old$  SELECT (SELECT count(*) FROM matches),(SELECT count(item->>'blocker') FROM checked),
         COALESCE(pg_catalog.jsonb_agg(item - 'releaseId' - 'revision' - 'lines'
           ORDER BY (item->>'blocker') IS NULL,ord),'[]'::jsonb)
    INTO v_matches,v_blockers,v_rows
    FROM (SELECT * FROM matches ORDER BY (item->>'blocker') IS NULL,ord LIMIT 100 OFFSET p_offset) AS chunk;
  RETURN v_branch || pg_catalog.jsonb_build_object('rows',v_rows,'matches',v_matches,
    'blockerCount',v_blockers,'tooLarge',(v_branch->>'count')::integer>1000);$old$,
     $new$  SELECT pg_catalog.jsonb_object_agg(reader,pg_catalog.jsonb_build_object(
           'count',LEAST((v_branch->>'count')::integer,pages+1),'tooLarge',(v_branch->>'count')::integer>pages,
           'matches',(SELECT count(*) FROM matches WHERE place<=pages+1),
           'blockerCount',(SELECT count(item->>'blocker') FROM checked WHERE place<=pages+1),
           'rows',(SELECT COALESCE(pg_catalog.jsonb_agg(item - 'releaseId' - 'revision' - 'lines'
               ORDER BY (item->>'blocker') IS NULL,ord),'[]'::jsonb)
             FROM (SELECT * FROM matches WHERE place<=pages+1
                    ORDER BY (item->>'blocker') IS NULL,ord LIMIT 100 OFFSET p_offset) AS chunk)))
    INTO v_views
    FROM (VALUES ('unprepared',1000),('withPreparation',2000)) AS limits(reader,pages);
  RETURN (v_branch - 'picturesAllowed') || v_position || (v_views->'unprepared') || (v_views - 'unprepared');$new$),
    ('request_site_publish',
     $old$    PERFORM private.check_site_page_parent(v_ctx.tenant_id,p_site_id,p_page_doc_id,v_path,p_subject_kind);$old$,
     $new$    PERFORM private.check_site_page_parent(v_ctx.tenant_id,p_site_id,p_page_doc_id,v_path,p_subject_kind);
    PERFORM private.check_branch_size(v_ctx.tenant_id,p_site_id,p_page_doc_id,v_path);$new$),
    ('fulfil_site_publish',
     $old$        v_page_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_page_rev;
    END IF;
  END IF;$old$,
     $new$        v_page_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_page_rev;
    END IF;
  END IF;
  IF v_intent.branch_digest IS NOT NULL AND v_intent.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'The website changed while you were looking. Check the list again.'
      USING ERRCODE='40001',HINT='branch_changed';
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
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
