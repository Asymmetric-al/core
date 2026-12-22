-- EXPAND-EXCEPTION: Adds one private function and replaces private.posts_review_on_write and tenant_guard.submit_profile_revision in place, keeping signature, return type, marks, owner and grants. The REVOKE CREATE statement removes only this transaction's temporary CREATE grant on the tenant_guard schema, and the REVOKE on the new function only clears its default grants before the intended one. issue=AL-2911
-- AL-2911, scope 1: a missionary's update or public profile publishes without
-- staff review only when staff have reviewed the worker as standard.
--
-- ADR-0242, decision 1, and openspec/contracts/platform-boundaries.md: a
-- sensitive, not yet reviewed, restricted, high-risk or do-not-publish worker
-- never bypasses the Phase 10 safety review or withholding. The publication
-- policy (review or automatic) decides only for the workers the rule admits.
--
-- 1. private.worker_may_publish_without_review: the one rule. True only while
--    the worker's Party is standard, by a staff decision (source manual), and
--    not marked do not publish. A Party that is missing or in another
--    organization, or a level the rule does not know, answers false, so the
--    work waits for staff.
-- 2. private.posts_review_on_write: its text from 20261127090500, with the
--    rule added beside the automatic policy. An update the rule does not admit
--    is submitted for review; a restricted, high-risk or do-not-publish
--    worker's update also stays withheld, as before. It asks the rule again
--    when an update stops being withheld, before it returns early on unchanged
--    words: an update the policy approved, which no reviewer read, then waits
--    for review unless the rule admits the worker. An update a reviewer
--    approved returns, as before.
-- 3. tenant_guard.submit_profile_revision: its text from 20261130010100, with
--    the rule added beside the automatic policy and the review hold. It still
--    refuses a restricted, high-risk or do-not-publish worker before that.
--
-- tenant_guard.set_publication_policy is unchanged. The organization's choice
-- of automatic stays stored and takes effect for the next submission once
-- staff review the worker as standard (ADR-0121).
--
-- No row is read or written here. An update or profile that is already public
-- stays public. The next edit of an approved update by a worker the rule does
-- not admit waits for review, and so does an update the policy approved when
-- staff lift its worker's restriction to a level the rule does not admit.
-- Nothing that waits is released when staff confirm a level.
--
-- Limit: under the earlier text a withheld worker's update could be stored as
-- approved by the policy, and a lift to standard makes such a row public. No
-- row is corrected for that, because no database holds live data yet
-- (docs/ops/environments.md).
--
-- Grants: docs/security/function-execute-grants/al-2911-worker-safety-hold.md.
-- Rollback: rollback_20270401010000_al2911_worker_safety_hold.sql.
--
-- Locks at migration time: object locks on the functions; no table lock.
--
-- What the running build does: it reads review_state from the row the command
-- wrote, so it already shows a held update or profile as waiting for review.
--
-- Recovery. CREATE FUNCTION in step 1 stops a second run (42723). This file
-- has committed when this read-only check returns true:
-- Check begins
--   SELECT pg_catalog.to_regprocedure('private.worker_may_publish_without_review(uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270401010000.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.worker_may_publish_without_review(p_tenant_id UUID, p_ministry_assignment_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT party.security_level = 'standard'
             AND party.security_level_source = 'manual'
             AND NOT party.do_not_publish
        FROM public.missionaries AS worker
        JOIN public.parties AS party
          ON party.tenant_id = worker.tenant_id
         AND party.id = worker.party_id
       WHERE worker.tenant_id = p_tenant_id
         AND worker.id = p_ministry_assignment_id
    ),
    false
  );
$$;
COMMENT ON FUNCTION private.worker_may_publish_without_review(UUID, UUID) IS
  'AL-2911 (ADR-0242, decision 1): true only for a worker staff have reviewed as standard and not marked do not publish. Every path that publishes a worker''s update or public profile without staff review must ask it; false means the work waits for staff or is withheld.';
ALTER FUNCTION private.worker_may_publish_without_review(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_may_publish_without_review(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.worker_may_publish_without_review(UUID, UUID) TO tenant_guard;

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
    IF OLD.worker_withheld
       AND NOT NEW.worker_withheld
       AND NEW.review_state = 'approved'
       AND NEW.review_reason = 'automatic'
       AND NOT private.worker_may_publish_without_review(NEW.tenant_id, NEW.ministry_assignment_id) THEN
      NEW.review_state := 'submitted';
      NEW.reviewed_at := NULL;
      NEW.review_reason := NULL;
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
     AND private.ministry_update_mode(NEW.tenant_id, NEW.ministry_assignment_id) = 'automatic'
     AND private.worker_may_publish_without_review(NEW.tenant_id, NEW.ministry_assignment_id) THEN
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

-- Replaced as its owner, which holds CREATE on its schema only for this.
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
    ) AND private.worker_may_publish_without_review(v_ctx.tenant_id,v_ministry) INTO v_automatic;
  IF v_automatic THEN PERFORM private.approve_profile_revision(v_ctx.tenant_id,v_ministry,v_revision,v_ctx.actor_id); END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(v_ctx.tenant_id,v_ctx.actor_id,'profile.submit','profile_revision',v_revision::TEXT,pg_catalog.jsonb_build_object('assignment_id',v_ctx.assignment_id,'automatic',v_automatic));
  RETURN v_revision;
END;
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
