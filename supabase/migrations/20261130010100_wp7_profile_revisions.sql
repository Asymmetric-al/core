-- WP7 Profile (AL-2680). A ministry's submitted and approved public profile.
-- Release 8 and release 9 continue reading and writing their existing profile
-- fields. Nothing is copied from a login photo, legacy cover or biography. A
-- revision is saved only by the new own-ministry command. The two filtered
-- unique indexes give an assignment at most one candidate and one approval.
--
-- Field-policy rows inserted: 60 rows in public.field_policies (11 columns on
-- ministry_profile_revisions and 1 column profile_revision_id on media_uses,
-- across 5 surfaces: mission_control, donor, missionary, public, export).
--
-- Locks at migration time (observed on PostgreSQL 17, in acquisition order,
-- bounded by SET LOCAL lock_timeout = '5s'; no table is rewritten):
-- 1. CREATE TABLE public.ministry_profile_revisions + indexes + RLS + policies:
--    ACCESS EXCLUSIVE on public.ministry_profile_revisions; SHARE ROW EXCLUSIVE
--    (with ACCESS SHARE) on public.tenants, public.missionaries and
--    public.media_assets for the three foreign keys.
-- 2. CREATE TABLE private.profile_review_holds + RLS + policy + seed insert:
--    ACCESS EXCLUSIVE on private.profile_review_holds; SHARE ROW EXCLUSIVE
--    (with ACCESS SHARE) on public.tenants and public.missionaries for the two
--    foreign keys; ACCESS SHARE on public.parties for the seed scan.
-- 3. ALTER TABLE public.media_uses: ACCESS EXCLUSIVE on public.media_uses
--    (adds nullable profile_revision_id, drops NOT NULL on post_id and
--    content_version, adds FK, check and unique constraints).
-- 4. CREATE TRIGGER parties_withdraw_profile: SHARE ROW EXCLUSIVE on
--    public.parties.
-- 5. Function definitions and comments: ACCESS SHARE on tables referenced by
--    SQL function bodies (public.account_links, public.donors,
--    public.ministry_media_uploads, public.post_comments, public.posts,
--    public.profiles, public.parties) plus catalog/function object locks.
-- 6. INSERT INTO public.field_policies (60 rows): ROW EXCLUSIVE on
--    public.field_policies.
-- Runtime command lock order: tenant and membership, the own-placement key if
-- applicable, the worker's Party, then revisions and profile_review_holds (a
-- restriction already holds the Party lock).
--
-- Recovery. A run lost between COMMIT and its ledger row stops on the next
-- run at CREATE TABLE public.ministry_profile_revisions (42P07), rolling back.
-- This file has committed when this read-only check returns true (false before
-- it, never an error):
-- Check begins
--   SELECT pg_catalog.to_regclass('public.ministry_profile_revisions') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.submit_profile_revision(uuid,text,text,text,uuid)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.withdraw_own_profile_revision(uuid,uuid)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.review_profile_revision(uuid,uuid,text,text)') IS NOT NULL
--     AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261130010100.
--
-- Down (only after the build that calls these commands and projections is
-- rolled back; one transaction): removes profile revisions and profile-only
-- media_uses rows; storage objects and login/worker rows stay.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   -- Restore functions replaced in place (use CREATE OR REPLACE FUNCTION):
--   --   authz.media_asset_candidates: lines 445-502 of 20261129070000_wp7_2a_images.sql
--   --   public.resolve_signed_in_media_access: lines 546-579 of 20261129070000_wp7_2a_images.sql
--   --   authz.post_comment_author_names: lines 1215-1318 of 20261129070000_wp7_2a_images.sql
--   --   private.worker_public_name_for + comment: lines 197-217 of 20261126010000_wp5_2r1_worker_names.sql
--   --   comments on public.worker_public_name and public.post_author_public_name:
--   --     lines 231-232 and 249-250 of 20261126010000_wp5_2r1_worker_names.sql
--   DROP TRIGGER parties_withdraw_profile ON public.parties;
--   DROP FUNCTION
--     public.submit_profile_revision(UUID, TEXT, TEXT, TEXT, UUID),
--     public.withdraw_own_profile_revision(UUID, UUID),
--     public.review_profile_revision(UUID, UUID, TEXT, TEXT),
--     public.worker_public_profile(public.missionaries),
--     public.post_author_photo(public.posts),
--     authz.approved_profile_photo_uses(UUID),
--     private.approved_worker_profile(UUID, UUID),
--     private.approve_profile_revision(UUID, UUID, UUID, UUID),
--     private.lock_profile_party(UUID, UUID),
--     private.withdraw_restricted_profile_revisions();
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION
--     tenant_guard.submit_profile_revision(UUID, TEXT, TEXT, TEXT, UUID),
--     tenant_guard.withdraw_own_profile_revision(UUID, UUID),
--     tenant_guard.review_profile_revision(UUID, UUID, TEXT, TEXT);
--   RESET ROLE;
--   DELETE FROM public.media_uses WHERE profile_revision_id IS NOT NULL;
--   ALTER TABLE public.media_uses
--     DROP CONSTRAINT media_use_subject,
--     DROP CONSTRAINT media_uses_tenant_id_profile_revision_id_asset_id_fkey,
--     DROP CONSTRAINT media_uses_tenant_id_profile_revision_id_asset_id_key,
--     DROP COLUMN profile_revision_id,
--     ALTER COLUMN post_id SET NOT NULL,
--     ALTER COLUMN content_version SET NOT NULL;
--   DELETE FROM public.field_policies
--    WHERE tenant_id IS NULL
--      AND (record_type = 'ministry_profile_revisions'
--        OR (record_type = 'media_uses' AND field_key = 'profile_revision_id'));
--   DROP TABLE private.profile_review_holds;
--   DROP TABLE public.ministry_profile_revisions;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.ministry_profile_revisions (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  ministry_assignment_id UUID NOT NULL,
  author_user_id UUID NOT NULL,
  story TEXT,
  tagline TEXT,
  display_name TEXT,
  photo_asset_id UUID,
  review_state TEXT NOT NULL CHECK (review_state IN ('submitted','approved','rejected','withdrawn')),
  safety_withdrawn BOOLEAN NOT NULL DEFAULT false,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, photo_asset_id),
  FOREIGN KEY (tenant_id, ministry_assignment_id) REFERENCES public.missionaries(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, photo_asset_id) REFERENCES public.media_assets(tenant_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX ministry_profile_candidate ON public.ministry_profile_revisions(tenant_id,ministry_assignment_id) WHERE review_state='submitted';
CREATE UNIQUE INDEX ministry_profile_approved ON public.ministry_profile_revisions(tenant_id,ministry_assignment_id) WHERE review_state='approved';
CREATE INDEX ministry_profile_history ON public.ministry_profile_revisions(tenant_id,ministry_assignment_id,submitted_at DESC);
CREATE INDEX ministry_profile_photos ON public.ministry_profile_revisions(tenant_id,photo_asset_id) WHERE photo_asset_id IS NOT NULL;

ALTER TABLE public.ministry_profile_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ministry_profile_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ministry_profile_revisions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT (id,tenant_id,ministry_assignment_id,story,tagline,display_name,photo_asset_id,review_state,submitted_at) ON public.ministry_profile_revisions TO authenticated;
GRANT SELECT,INSERT,UPDATE ON public.ministry_profile_revisions TO tenant_guard;
CREATE POLICY profile_revision_read ON public.ministry_profile_revisions FOR SELECT TO authenticated USING (
  tenant_id=(SELECT authz.current_tenant_id()) AND (
    (SELECT authz.assignment_holds('updates.review')) OR
    (author_user_id=(SELECT authz.current_user_id())
      AND (SELECT authz.assignment_is('missionary'))
      AND ministry_assignment_id IN (SELECT authz.caller_missionary_ids()))
  )
);
CREATE POLICY tenant_guard_isolation ON public.ministry_profile_revisions FOR ALL TO tenant_guard
USING (tenant_id=tenant_guard.current_tenant_id()) WITH CHECK (tenant_id=tenant_guard.current_tenant_id());

CREATE TABLE private.profile_review_holds (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  worker_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, worker_id),
  FOREIGN KEY (tenant_id, worker_id) REFERENCES public.missionaries(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE private.profile_review_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.profile_review_holds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.profile_review_holds FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,DELETE ON TABLE private.profile_review_holds TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.profile_review_holds FOR ALL TO tenant_guard
USING (tenant_id=tenant_guard.current_tenant_id()) WITH CHECK (tenant_id=tenant_guard.current_tenant_id());
INSERT INTO private.profile_review_holds(tenant_id,worker_id)
SELECT m.tenant_id,m.id FROM public.missionaries m JOIN public.parties p
  ON p.tenant_id=m.tenant_id AND p.id=m.party_id
 WHERE p.security_level IN ('restricted','high_risk') OR p.do_not_publish
ON CONFLICT DO NOTHING;

ALTER TABLE public.media_uses
  ADD COLUMN profile_revision_id UUID,
  ALTER COLUMN post_id DROP NOT NULL,
  ALTER COLUMN content_version DROP NOT NULL,
  ADD FOREIGN KEY (tenant_id,profile_revision_id,asset_id) REFERENCES public.ministry_profile_revisions(tenant_id,id,photo_asset_id) ON DELETE RESTRICT,
  ADD CONSTRAINT media_use_subject CHECK (
    (profile_revision_id IS NULL AND post_id IS NOT NULL AND content_version IS NOT NULL) OR
    (profile_revision_id IS NOT NULL AND post_id IS NULL AND content_version IS NULL)
  ),
  ADD UNIQUE (tenant_id,profile_revision_id,asset_id);

CREATE FUNCTION private.lock_profile_party(p_tenant UUID, p_ministry UUID)
RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE SET search_path='' AS $$
DECLARE
  v_safe BOOLEAN;
BEGIN
  SELECT p.security_level IN ('standard','sensitive') AND NOT p.do_not_publish
    INTO v_safe FROM public.missionaries m JOIN public.parties p
      ON p.tenant_id=m.tenant_id AND p.id=m.party_id
   WHERE m.tenant_id=p_tenant AND m.id=p_ministry FOR UPDATE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Worker unavailable' USING ERRCODE='42501'; END IF;
  RETURN v_safe IS TRUE;
END;
$$;

CREATE FUNCTION private.approve_profile_revision(p_tenant UUID, p_ministry UUID, p_revision UUID, p_actor UUID)
RETURNS VOID LANGUAGE plpgsql VOLATILE SET search_path='' AS $$
BEGIN
  UPDATE public.ministry_profile_revisions SET review_state='withdrawn'
   WHERE tenant_id=p_tenant AND ministry_assignment_id=p_ministry AND review_state='approved';
  UPDATE public.ministry_profile_revisions SET review_state='approved'
   WHERE tenant_id=p_tenant AND ministry_assignment_id=p_ministry AND id=p_revision
     AND review_state='submitted' AND NOT safety_withdrawn;
  IF NOT FOUND THEN RAISE EXCEPTION 'Revision no longer waiting' USING ERRCODE='22023'; END IF;
  INSERT INTO public.media_uses(tenant_id,asset_id,profile_revision_id,created_by)
  SELECT tenant_id,photo_asset_id,id,p_actor FROM public.ministry_profile_revisions
   WHERE tenant_id=p_tenant AND id=p_revision AND photo_asset_id IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.lock_profile_party(UUID,UUID), private.approve_profile_revision(UUID,UUID,UUID,UUID) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.lock_profile_party(UUID,UUID), private.approve_profile_revision(UUID,UUID,UUID,UUID) TO tenant_guard;

CREATE FUNCTION private.withdraw_restricted_profile_revisions()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.security_level IN ('restricted','high_risk') OR NEW.do_not_publish THEN
    UPDATE public.ministry_profile_revisions r SET safety_withdrawn=true,
      review_state=CASE WHEN r.review_state IN ('submitted','approved') THEN 'withdrawn' ELSE r.review_state END
     WHERE r.tenant_id=NEW.tenant_id AND NOT r.safety_withdrawn AND r.ministry_assignment_id IN (
        SELECT m.id FROM public.missionaries m WHERE m.tenant_id=NEW.tenant_id AND m.party_id=NEW.id
     );
  END IF;
  INSERT INTO private.profile_review_holds(tenant_id,worker_id)
  SELECT NEW.tenant_id,m.id FROM public.missionaries m
   WHERE m.tenant_id=NEW.tenant_id AND m.party_id=NEW.id
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.withdraw_restricted_profile_revisions() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER parties_withdraw_profile AFTER UPDATE OF security_level,do_not_publish ON public.parties
FOR EACH ROW WHEN (
  NEW.security_level IN ('restricted','high_risk') OR NEW.do_not_publish
  OR OLD.security_level IN ('restricted','high_risk') OR OLD.do_not_publish
)
EXECUTE FUNCTION private.withdraw_restricted_profile_revisions();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
CREATE FUNCTION tenant_guard.submit_profile_revision(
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

CREATE FUNCTION tenant_guard.withdraw_own_profile_revision(p_tenant_id UUID,p_revision_id UUID)
RETURNS VOID LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx,NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  PERFORM private.lock_profile_party(v_ctx.tenant_id,v_ministry);
  PERFORM 1 FROM public.ministry_profile_revisions WHERE tenant_id=v_ctx.tenant_id AND id=p_revision_id
    AND ministry_assignment_id=v_ministry AND author_user_id=v_ctx.actor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Revision unavailable' USING ERRCODE='42501'; END IF;
  UPDATE public.ministry_profile_revisions SET review_state='withdrawn'
   WHERE tenant_id=v_ctx.tenant_id AND id=p_revision_id AND review_state IN ('submitted','approved');
  IF NOT FOUND THEN RAISE EXCEPTION 'Revision no longer current' USING ERRCODE='22023'; END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(v_ctx.tenant_id,v_ctx.actor_id,'profile.withdraw','profile_revision',p_revision_id::TEXT,pg_catalog.jsonb_build_object('assignment_id',v_ctx.assignment_id));
END;
$$;

CREATE FUNCTION tenant_guard.review_profile_revision(p_tenant_id UUID,p_revision_id UUID,p_decision TEXT,p_reason TEXT)
RETURNS VOID LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_safe BOOLEAN;
  v_revision public.ministry_profile_revisions%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'updates.review');
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'updates.review');
  IF p_decision IS NULL OR p_decision NOT IN ('approve','reject','withdraw') THEN
    RAISE EXCEPTION 'Unknown decision' USING ERRCODE='22023';
  END IF;
  p_reason := private.normalize_safety_text(p_reason);
  IF p_decision <> 'approve' AND (p_reason IS NULL OR pg_catalog.length(p_reason)>500) THEN
    RAISE EXCEPTION 'Give a reason of at most 500 characters' USING ERRCODE='22023';
  END IF;
  SELECT ministry_assignment_id INTO v_ministry FROM public.ministry_profile_revisions
    WHERE id=p_revision_id AND tenant_id=v_ctx.tenant_id;
  v_safe := private.lock_profile_party(v_ctx.tenant_id,v_ministry);
  SELECT * INTO STRICT v_revision FROM public.ministry_profile_revisions
    WHERE id=p_revision_id AND tenant_id=v_ctx.tenant_id AND ministry_assignment_id=v_ministry FOR UPDATE;
  IF v_revision.author_user_id=v_ctx.actor_id THEN RAISE EXCEPTION 'Use your own profile controls' USING ERRCODE='42501'; END IF;
  IF p_decision='approve' THEN
    IF NOT v_safe THEN RAISE EXCEPTION 'This public profile is restricted' USING ERRCODE='42501'; END IF;
    PERFORM private.approve_profile_revision(v_ctx.tenant_id,v_ministry,p_revision_id,v_ctx.actor_id);
    DELETE FROM private.profile_review_holds
     WHERE tenant_id=v_ctx.tenant_id AND worker_id=v_ministry;
  ELSE
    IF v_revision.review_state <> 'submitted' AND NOT (p_decision='withdraw' AND v_revision.review_state='approved') THEN
      RAISE EXCEPTION 'Revision no longer current' USING ERRCODE='22023';
    END IF;
    UPDATE public.ministry_profile_revisions SET review_state=CASE p_decision WHEN 'reject' THEN 'rejected' ELSE 'withdrawn' END
      WHERE id=p_revision_id AND tenant_id=v_ctx.tenant_id;
  END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(v_ctx.tenant_id,v_ctx.actor_id,'profile.'||p_decision,'profile_revision',p_revision_id::TEXT,
    pg_catalog.jsonb_build_object('assignment_id',v_ctx.assignment_id,'reason',p_reason));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.submit_profile_revision(UUID,TEXT,TEXT,TEXT,UUID) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.submit_profile_revision(UUID,TEXT,TEXT,TEXT,UUID) TO authenticated;
ALTER FUNCTION tenant_guard.submit_profile_revision(UUID,TEXT,TEXT,TEXT,UUID) OWNER TO tenant_guard;
CREATE FUNCTION public.submit_profile_revision(p_tenant_id UUID,p_story TEXT,p_tagline TEXT,p_display_name TEXT,p_photo_asset_id UUID)
RETURNS UUID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
  SELECT tenant_guard.submit_profile_revision(p_tenant_id,p_story,p_tagline,p_display_name,p_photo_asset_id);
$$;
REVOKE ALL ON FUNCTION public.submit_profile_revision(UUID,TEXT,TEXT,TEXT,UUID) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_profile_revision(UUID,TEXT,TEXT,TEXT,UUID) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.withdraw_own_profile_revision(UUID,UUID) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.withdraw_own_profile_revision(UUID,UUID) TO authenticated;
ALTER FUNCTION tenant_guard.withdraw_own_profile_revision(UUID,UUID) OWNER TO tenant_guard;
CREATE FUNCTION public.withdraw_own_profile_revision(p_tenant_id UUID,p_revision_id UUID)
RETURNS VOID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
  SELECT tenant_guard.withdraw_own_profile_revision(p_tenant_id,p_revision_id);
$$;
REVOKE ALL ON FUNCTION public.withdraw_own_profile_revision(UUID,UUID) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_own_profile_revision(UUID,UUID) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.review_profile_revision(UUID,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.review_profile_revision(UUID,UUID,TEXT,TEXT) TO authenticated;
ALTER FUNCTION tenant_guard.review_profile_revision(UUID,UUID,TEXT,TEXT) OWNER TO tenant_guard;
CREATE FUNCTION public.review_profile_revision(p_tenant_id UUID,p_revision_id UUID,p_decision TEXT,p_reason TEXT)
RETURNS VOID LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
  SELECT tenant_guard.review_profile_revision(p_tenant_id,p_revision_id,p_decision,p_reason);
$$;
REVOKE ALL ON FUNCTION public.review_profile_revision(UUID,UUID,TEXT,TEXT) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_profile_revision(UUID,UUID,TEXT,TEXT) TO authenticated;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION private.approved_worker_profile(p_tenant UUID,p_ministry UUID)
RETURNS public.ministry_profile_revisions LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT r FROM public.ministry_profile_revisions r JOIN public.missionaries m
    ON m.tenant_id=r.tenant_id AND m.id=r.ministry_assignment_id
    JOIN public.parties p ON p.tenant_id=m.tenant_id AND p.id=m.party_id
   WHERE r.tenant_id=p_tenant AND r.ministry_assignment_id=p_ministry AND r.review_state='approved'
     AND NOT r.safety_withdrawn AND p.security_level IN ('standard','sensitive') AND NOT p.do_not_publish;
$$;
REVOKE ALL ON FUNCTION private.approved_worker_profile(UUID,UUID) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.worker_public_profile(p_worker public.missionaries)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT pg_catalog.jsonb_build_object('story',r.story,'tagline',r.tagline,'photo_url','/api/media/'||r.photo_asset_id::TEXT)
    FROM private.approved_worker_profile(p_worker.tenant_id,p_worker.id) r WHERE r.id IS NOT NULL;
$$;
CREATE FUNCTION public.post_author_photo(p_post public.posts)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT '/api/media/'||r.photo_asset_id::TEXT FROM private.approved_worker_profile(p_post.tenant_id,p_post.ministry_assignment_id) r;
$$;
REVOKE ALL ON FUNCTION public.worker_public_profile(public.missionaries),public.post_author_photo(public.posts) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.worker_public_profile(public.missionaries),public.post_author_photo(public.posts) TO service_role;

CREATE OR REPLACE FUNCTION private.worker_public_name_for(p_tenant_id UUID,p_assignment_id UUID)
RETURNS TEXT LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT CASE WHEN p.security_level IN ('standard','sensitive') AND NOT p.do_not_publish THEN
    private.normalize_safety_text(public.worker_public_display_name(p.public_alias,r.display_name,p.display_name))
    ELSE private.normalize_safety_text(p.public_alias) END
    FROM public.missionaries m JOIN public.parties p ON p.tenant_id=m.tenant_id AND p.id=m.party_id
    LEFT JOIN public.ministry_profile_revisions r ON r.tenant_id=m.tenant_id AND r.ministry_assignment_id=m.id AND r.review_state='approved' AND NOT r.safety_withdrawn
   WHERE m.tenant_id=p_tenant_id AND m.id=p_assignment_id;
$$;
COMMENT ON FUNCTION private.worker_public_name_for(UUID,UUID) IS
  'For a publishable worker, the public alias, approved profile display name, then Party display name. A restricted or do-not-publish worker yields only an alias or NULL.';
COMMENT ON FUNCTION public.worker_public_name(public.missionaries) IS
  'A worker''s public name, a server-only lookup for the service key (AL-2678, AL-2680). For a publishable worker, yields the public alias, approved profile display name, then Party display name; for a restricted, high-risk or do-not-publish worker, yields only the public alias or NULL.';
COMMENT ON FUNCTION public.post_author_public_name(public.posts) IS
  'A post author''s public name, a server-only lookup for the service key (AL-2678, AL-2680): the author''s sole worker row in the post''s tenant, by worker_public_name''s rule (including parties.do_not_publish); NULL for an organization post or an author without a sole worker row.';

CREATE FUNCTION authz.approved_profile_photo_uses(p_asset_id UUID)
RETURNS TABLE(tenant_id UUID,revision_id UUID) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT u.tenant_id,u.profile_revision_id FROM public.media_uses u
    JOIN public.media_assets a ON a.tenant_id=u.tenant_id AND a.id=u.asset_id AND a.status='ready'
    JOIN public.tenants t ON t.id=u.tenant_id AND t.status='active'
    JOIN public.ministry_profile_revisions r ON r.tenant_id=u.tenant_id AND r.id=u.profile_revision_id
    JOIN public.missionaries m ON m.tenant_id=r.tenant_id AND m.id=r.ministry_assignment_id
    JOIN public.parties p ON p.tenant_id=m.tenant_id AND p.id=m.party_id
   WHERE u.tenant_id=(SELECT authz.current_tenant_id()) AND u.asset_id=p_asset_id
     AND r.review_state='approved' AND NOT r.safety_withdrawn
     AND p.security_level IN ('standard','sensitive') AND NOT p.do_not_publish;
$$;
REVOKE ALL ON FUNCTION authz.approved_profile_photo_uses(UUID) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION authz.approved_profile_photo_uses(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION authz.media_asset_candidates(p_asset_id UUID)
RETURNS TABLE (
  tenant_id UUID,
  post_id UUID,
  content_version INTEGER,
  ministry_assignment_id UUID,
  own_pending BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT media_use.tenant_id, media_use.post_id, media_use.content_version,
         NULL::UUID, false
    FROM public.media_uses AS media_use
    JOIN public.media_assets AS asset
      ON asset.tenant_id = media_use.tenant_id
     AND asset.id = media_use.asset_id
     AND asset.status = 'ready'
    JOIN public.tenants AS tenant
      ON tenant.id = asset.tenant_id
     AND tenant.status = 'active'
   WHERE p_asset_id IS NOT NULL
     AND media_use.asset_id = p_asset_id
     AND media_use.tenant_id = (SELECT authz.current_tenant_id())
     AND EXISTS (
       SELECT 1 FROM public.posts AS post
        WHERE post.tenant_id = media_use.tenant_id AND post.id = media_use.post_id
          AND post.content_version = media_use.content_version
          AND private.approved_update_audience(post)
     )
  UNION ALL
  SELECT upload.tenant_id, NULL::UUID, NULL::INTEGER, upload.ministry_assignment_id,
         ownership.own_pending
    FROM public.ministry_media_uploads AS upload
    JOIN public.media_assets AS asset
      ON asset.tenant_id = upload.tenant_id
     AND asset.id = upload.asset_id
     AND asset.status = 'ready'
    JOIN public.tenants AS tenant
      ON tenant.id = asset.tenant_id
     AND tenant.status = 'active'
    CROSS JOIN LATERAL (
      SELECT upload.created_by = (SELECT auth.uid())
         AND (SELECT authz.assignment_is('missionary'))
         AND upload.ministry_assignment_id IN (SELECT authz.caller_missionary_ids())
         AND (NOT EXISTS (SELECT 1 FROM public.ministry_profile_revisions r
                            WHERE r.tenant_id=upload.tenant_id AND r.photo_asset_id=p_asset_id)
              OR EXISTS (SELECT 1 FROM public.ministry_profile_revisions r
                          WHERE r.tenant_id=upload.tenant_id AND r.photo_asset_id=p_asset_id AND NOT r.safety_withdrawn
                            AND r.ministry_assignment_id=upload.ministry_assignment_id AND r.author_user_id=upload.created_by
                            AND r.review_state IN ('submitted','approved','rejected'))
              OR authz.media_in_readable_update(upload.tenant_id,upload.ministry_assignment_id,p_asset_id))
         AS own_pending
    ) AS ownership
   WHERE p_asset_id IS NOT NULL
     AND upload.asset_id = p_asset_id
     AND upload.tenant_id = (SELECT authz.current_tenant_id())
     AND (
       ownership.own_pending
       OR ((SELECT authz.assignment_holds('updates.review'))
           AND (authz.media_in_readable_update(upload.tenant_id, upload.ministry_assignment_id, p_asset_id) OR EXISTS (
             SELECT 1 FROM public.ministry_profile_revisions r
             WHERE r.tenant_id=upload.tenant_id AND r.ministry_assignment_id=upload.ministry_assignment_id AND r.photo_asset_id=p_asset_id)))
     );
$$;

CREATE OR REPLACE FUNCTION public.resolve_signed_in_media_access(p_asset_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM authz.approved_profile_photo_uses(p_asset_id)
  ) OR COALESCE(
           pg_catalog.bool_or(
             candidate.own_pending
             OR (
               candidate.post_id IS NOT NULL
               AND authz.media_use_is_live(
                 candidate.tenant_id,
                 candidate.post_id,
                 candidate.content_version
               )
             )
             OR (
               candidate.ministry_assignment_id IS NOT NULL
               AND (SELECT authz.assignment_holds('updates.review'))
               AND (authz.media_in_readable_update(
                 candidate.tenant_id,
                 candidate.ministry_assignment_id,
                 p_asset_id
               ) OR EXISTS (
                 SELECT 1 FROM public.ministry_profile_revisions r
                  WHERE r.tenant_id=candidate.tenant_id AND r.photo_asset_id=p_asset_id
                    AND r.ministry_assignment_id=candidate.ministry_assignment_id))
             )
           ),
           false
         )
    FROM authz.media_asset_candidates(p_asset_id) AS candidate
   WHERE candidate.tenant_id = (SELECT authz.current_tenant_id());
$$;

CREATE OR REPLACE FUNCTION authz.post_comment_author_names(p_post_id UUID)
RETURNS TABLE(user_id UUID, display_name TEXT, avatar_url TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH post_row AS (
    SELECT post.id,
           post.tenant_id,
           (post.tenant_id IN (SELECT authz.caller_tenant_ids())) AS member_ok
      FROM public.posts AS post
     WHERE post.id = p_post_id
       AND post.tenant_id = (SELECT authz.current_tenant_id())
       AND private.approved_update_audience(post)
       AND post.status = 'published'
       AND post.visibility IN ('public', 'partners_only')
       AND post.review_state = 'approved'
       AND NOT post.worker_withheld
  ),
  commenters AS (
    SELECT DISTINCT ON (c.user_id)
           c.user_id,
           pr.tenant_id,
           pr.member_ok,
           p.id AS profile_id,
           p.display_name AS profile_display_name,
           p.avatar_url AS profile_avatar_url
      FROM post_row AS pr
      JOIN public.post_comments AS c ON c.post_id = pr.id
      LEFT JOIN public.profiles AS p ON p.user_id = c.user_id OR p.id = c.user_id
     WHERE c.user_id IS NOT NULL
     ORDER BY c.user_id, (p.user_id IS NOT DISTINCT FROM c.user_id) DESC
  )
  SELECT cm.user_id,
         CASE
           WHEN cm.member_ok IS NOT TRUE OR cm.profile_id IS NULL THEN NULL
           WHEN lp.ta_restricted AND lp.ta_party_count > 1 THEN NULL
           WHEN lp.ta_restricted THEN
             lp.ta_sole_party_alias
           WHEN lp.any_worker THEN
             private.worker_public_name_for(cm.tenant_id, lp.ta_sole_assignment_id)
           WHEN lp.any_restricted THEN NULL
           WHEN lp.ta_party_count = 1 AND lp.ta_sole_party_alias IS NOT NULL THEN
             lp.ta_sole_party_alias
           ELSE NULLIF(pg_catalog.btrim(cm.profile_display_name), '')
         END AS display_name,
         CASE
           WHEN cm.member_ok IS NOT TRUE OR cm.profile_id IS NULL THEN NULL
           WHEN lp.any_restricted THEN NULL
           WHEN lp.any_worker AND lp.ta_sole_assignment_id IS NULL THEN NULL
           WHEN lp.any_worker THEN '/api/media/'||(private.approved_worker_profile(cm.tenant_id,lp.ta_sole_assignment_id)).photo_asset_id::TEXT
           ELSE cm.profile_avatar_url
         END AS avatar_url
    FROM commenters AS cm
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(DISTINCT m.id) > 0 AS any_worker,
             CASE
               WHEN pg_catalog.count(DISTINCT m.id) FILTER (WHERE m.tenant_id = cm.tenant_id) = 1
                 THEN (pg_catalog.array_agg(DISTINCT m.id) FILTER (WHERE m.tenant_id = cm.tenant_id))[1]
             END AS ta_sole_assignment_id,
             COALESCE(
               pg_catalog.bool_or(
                 (pt.security_level IN ('standard', 'sensitive') AND NOT pt.do_not_publish) IS NOT TRUE
               ),
               false
             ) AS any_restricted,
             COALESCE(
               pg_catalog.bool_or(
                 (pt.security_level IN ('standard', 'sensitive') AND NOT pt.do_not_publish) IS NOT TRUE
               ) FILTER (WHERE pt.tenant_id = cm.tenant_id),
               false
             ) AS ta_restricted,
             pg_catalog.count(DISTINCT pt.id)
               FILTER (WHERE pt.tenant_id = cm.tenant_id) AS ta_party_count,
             CASE
               WHEN pg_catalog.count(DISTINCT pt.id) FILTER (WHERE pt.tenant_id = cm.tenant_id) = 1
                 THEN private.normalize_safety_text(
                        pg_catalog.max(pt.public_alias) FILTER (WHERE pt.tenant_id = cm.tenant_id)
                      )
             END AS ta_sole_party_alias
        FROM (
          SELECT al.tenant_id, al.party_id
            FROM public.account_links AS al
           WHERE al.user_id = cm.user_id
          UNION
          SELECT m0.tenant_id, m0.party_id
            FROM public.missionaries AS m0
           WHERE m0.profile_id = cm.profile_id
          UNION
          SELECT d.tenant_id, d.party_id
            FROM public.donors AS d
           WHERE d.profile_id = cm.profile_id
             AND d.party_id IS NOT NULL
        ) AS linked
        JOIN public.parties AS pt
          ON pt.tenant_id = linked.tenant_id
         AND pt.id = linked.party_id
        LEFT JOIN public.missionaries AS m
          ON m.tenant_id = pt.tenant_id
         AND m.party_id = pt.id
    ) AS lp
   ORDER BY cm.user_id;
$$;

INSERT INTO public.field_policies(record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT v.record_type,v.field_key,s,
  s='mission_control' OR (v.projected AND s IN ('donor','missionary','public')),
  false,false,v.category::public.field_sensitivity_category
  FROM (VALUES
    ('ministry_profile_revisions', 'id', 'internal', false),
    ('ministry_profile_revisions', 'tenant_id', 'internal', false),
    ('ministry_profile_revisions', 'ministry_assignment_id', 'internal', false),
    ('ministry_profile_revisions', 'author_user_id', 'care', false),
    ('ministry_profile_revisions', 'story', 'public', true),
    ('ministry_profile_revisions', 'tagline', 'public', true),
    ('ministry_profile_revisions', 'display_name', 'contact', true),
    ('ministry_profile_revisions', 'photo_asset_id', 'public', true),
    ('ministry_profile_revisions', 'review_state', 'care', false),
    ('ministry_profile_revisions', 'safety_withdrawn', 'security', false),
    ('ministry_profile_revisions', 'submitted_at', 'internal', false),
    ('media_uses', 'profile_revision_id', 'internal', false)
  ) v(record_type,field_key,category,projected)
  CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) s;

COMMIT;
SELECT pg_notify('pgrst','reload schema');
