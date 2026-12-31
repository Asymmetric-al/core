-- Undo AL-1354 only before a reviewed publication or its first copy.
-- Earlier editors omit the parent on each new draft version. Pause edits,
-- flatten draft placements first and verify every nested address before resuming.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE public.publish_intents, public.site_releases IN ACCESS EXCLUSIVE MODE;
DO $flat$
BEGIN
  IF EXISTS (SELECT FROM public.publish_intents WHERE branch_digest IS NOT NULL)
     OR EXISTS (SELECT FROM public.site_releases WHERE moved_from_release_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A reviewed move exists. Keep the wider release key and correct forward.';
  END IF;
END;
$flat$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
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
  ) edits(name,replacement,anchor)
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
  RESET lock_timeout;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DROP FUNCTION public.review_site_page_branch(uuid,uuid,uuid,text,text,integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.review_site_page_branch(uuid,uuid,uuid,text,text,integer);
RESET ROLE;
DROP FUNCTION public.web_studio_page_links(uuid,uuid,text[],uuid,uuid);
DROP FUNCTION private.site_page_follows_release(uuid,uuid,uuid,text,uuid,uuid);
DROP FUNCTION private.move_site_page_branch(public.publish_intents,timestamptz);
DROP FUNCTION private.site_page_branch(uuid,uuid,uuid,text);
DROP FUNCTION private.check_site_page_parent(uuid,uuid,uuid,text,text);
DROP FUNCTION private.site_page_branch_base(uuid,uuid,uuid);
DROP TRIGGER move_offline_site_page ON public.site_release_heads;
DROP FUNCTION private.move_offline_site_page();
DELETE FROM public.field_policies
 WHERE tenant_id IS NULL AND (record_type,field_key) IN
   (('publish_intents','branch_digest'),('site_releases','moved_from_release_id'));
DROP INDEX public.site_releases_one_navigation;
DROP INDEX public.site_releases_move_source_idx;
ALTER TABLE public.site_releases
  DROP CONSTRAINT site_releases_intent_kind_key,
  DROP CONSTRAINT site_releases_move_source_fk,
  DROP COLUMN moved_from_release_id;
ALTER TABLE public.site_releases
  ADD CONSTRAINT site_releases_intent_kind_key UNIQUE (tenant_id, intent_id, doc_kind);
ALTER TABLE public.publish_intents DROP COLUMN branch_digest;
NOTIFY pgrst, 'reload schema';
COMMIT;
