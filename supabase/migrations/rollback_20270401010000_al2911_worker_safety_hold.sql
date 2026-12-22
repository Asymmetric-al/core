-- Rollback of 20270401010000_al2911_worker_safety_hold.sql:
-- private.posts_review_on_write returns to the definition 20261127090500
-- wrote and tenant_guard.submit_profile_revision to the one 20261130010100
-- wrote, with their owners and grants unchanged, and the rule they called is
-- dropped. An automatic policy then publishes without staff review for every
-- worker who is not restricted, high risk or marked do not publish. Updates
-- and profiles that waited for staff meanwhile keep waiting.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.posts_review_on_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_withheld BOOLEAN;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_withheld := false;
    IF NEW.ministry_assignment_id IS NOT NULL THEN
      SELECT party.security_level IN ('restricted', 'high_risk') OR party.do_not_publish
        INTO v_withheld
        FROM public.missionaries AS worker
        JOIN public.parties AS party
          ON party.tenant_id = worker.tenant_id
         AND party.id = worker.party_id
       WHERE worker.tenant_id = NEW.tenant_id
         AND worker.id = NEW.ministry_assignment_id
         FOR SHARE OF party;
    END IF;
    NEW.worker_withheld := COALESCE(v_withheld, false);
    IF NEW.author_user_id IS NULL THEN
      SELECT profile.user_id
        INTO NEW.author_user_id
        FROM public.profiles AS profile
       WHERE profile.id = NEW.missionary_id;
    END IF;
    NEW.content_version := 1;
  ELSE
    NEW.author_user_id := OLD.author_user_id;
    NEW.content_version := OLD.content_version;
    IF NEW.ministry_assignment_id IS NOT NULL
       AND (NEW.tenant_id, NEW.ministry_assignment_id)
           IS DISTINCT FROM (OLD.tenant_id, OLD.ministry_assignment_id) THEN
      v_withheld := false;
      SELECT party.security_level IN ('restricted', 'high_risk') OR party.do_not_publish
        INTO v_withheld
        FROM public.missionaries AS worker
        JOIN public.parties AS party
          ON party.tenant_id = worker.tenant_id
         AND party.id = worker.party_id
       WHERE worker.tenant_id = NEW.tenant_id
         AND worker.id = NEW.ministry_assignment_id
         FOR SHARE OF party;
      NEW.worker_withheld := COALESCE(v_withheld, false);
    ELSE
      NEW.worker_withheld := private.ministry_assignment_withheld(NEW.tenant_id, NEW.ministry_assignment_id);
    END IF;
    IF NEW.title IS NOT DISTINCT FROM OLD.title
       AND NEW.content IS NOT DISTINCT FROM OLD.content
       AND NEW.media IS NOT DISTINCT FROM OLD.media
       AND NEW.image_url IS NOT DISTINCT FROM OLD.image_url
       AND NEW.visibility IS NOT DISTINCT FROM OLD.visibility
       AND NEW.post_type IS NOT DISTINCT FROM OLD.post_type
       AND NEW.type IS NOT DISTINCT FROM OLD.type
       AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NEW;
    END IF;
    NEW.content_version := OLD.content_version + 1;
  END IF;
  IF NEW.ministry_assignment_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.review_state = 'approved')
     AND private.ministry_update_mode(NEW.tenant_id, NEW.ministry_assignment_id) = 'automatic' THEN
    NEW.review_state := 'approved';
    NEW.reviewed_at := pg_catalog.now();
    NEW.review_reason := 'automatic';
  ELSE
    NEW.review_state := 'submitted';
    NEW.reviewed_at := NULL;
    NEW.review_reason := NULL;
  END IF;
  NEW.reviewed_by := NULL;
  NEW.reviewed_by_assignment_id := NULL;
  RETURN NEW;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.submit_profile_revision(
  p_tenant_id UUID, p_story TEXT, p_tagline TEXT, p_display_name TEXT, p_photo_asset_id UUID
)
RETURNS UUID LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_revision UUID;
  v_automatic BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx,NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF NOT private.lock_profile_party(v_ctx.tenant_id,v_ministry) THEN
    RAISE EXCEPTION 'This public profile is restricted' USING ERRCODE='42501', HINT='profile_restricted';
  END IF;
  IF pg_catalog.length(p_story)>5000 OR pg_catalog.length(p_tagline)>280 OR pg_catalog.length(p_display_name)>240 THEN
    RAISE EXCEPTION 'Profile text is too long' USING ERRCODE='22023';
  END IF;
  p_story := NULLIF(pg_catalog.btrim(p_story),'');
  p_tagline := NULLIF(pg_catalog.btrim(p_tagline),'');
  p_display_name := private.normalize_safety_text(p_display_name);
  IF p_photo_asset_id IS NOT NULL THEN
    PERFORM 1 FROM public.ministry_media_uploads u JOIN public.media_assets a ON a.tenant_id=u.tenant_id AND a.id=u.asset_id
     WHERE u.tenant_id=v_ctx.tenant_id AND u.ministry_assignment_id=v_ministry AND u.created_by=v_ctx.actor_id
       AND u.asset_id=p_photo_asset_id AND a.status='ready' FOR SHARE OF a;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose a ready photo you uploaded' USING ERRCODE='22023'; END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ministry_profile_revisions
     WHERE tenant_id=v_ctx.tenant_id AND ministry_assignment_id=v_ministry
       AND review_state='submitted' AND author_user_id <> v_ctx.actor_id
  ) THEN
    RAISE EXCEPTION 'Another sign-in has a profile revision waiting for review' USING ERRCODE='42501', HINT='profile_revision_pending_other_author';
  END IF;
  UPDATE public.ministry_profile_revisions SET review_state='withdrawn'
   WHERE tenant_id=v_ctx.tenant_id AND ministry_assignment_id=v_ministry
     AND review_state='submitted' AND author_user_id=v_ctx.actor_id;
  INSERT INTO public.ministry_profile_revisions(tenant_id,ministry_assignment_id,author_user_id,story,tagline,display_name,photo_asset_id,review_state)
  VALUES(v_ctx.tenant_id,v_ministry,v_ctx.actor_id,p_story,p_tagline,p_display_name,p_photo_asset_id,'submitted') RETURNING id INTO v_revision;
  SELECT EXISTS (
      SELECT 1 FROM public.publication_policies
       WHERE tenant_id=v_ctx.tenant_id AND ministry_assignment_id=v_ministry AND path='profile' AND mode='automatic'
    ) AND NOT EXISTS (
      SELECT 1 FROM private.profile_review_holds
       WHERE tenant_id=v_ctx.tenant_id AND worker_id=v_ministry
    ) INTO v_automatic;
  IF v_automatic THEN PERFORM private.approve_profile_revision(v_ctx.tenant_id,v_ministry,v_revision,v_ctx.actor_id); END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(v_ctx.tenant_id,v_ctx.actor_id,'profile.submit','profile_revision',v_revision::TEXT,pg_catalog.jsonb_build_object('assignment_id',v_ctx.assignment_id,'automatic',v_automatic));
  RETURN v_revision;
END;
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.worker_may_publish_without_review(UUID, UUID);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
