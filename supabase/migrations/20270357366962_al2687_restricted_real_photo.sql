-- AL-2687 (WP14; Phase 10 PRD A7 and D; target architecture section 9): a
-- worker's real photo, kept as a private image and opened only through the
-- clearance that opens the legal identity.
--
-- 1. public.media_assets.restricted_identity_photo marks such an image. It is
--    set when the upload starts and never changes. The image has no row in
--    media_uses, ministry_media_uploads, donor_avatar_uploads,
--    private.cms_media_site_uses or private.cms_media_intakes, and a trigger on
--    each refuses one. private.party_restricted.real_photo_ref holds the
--    image's id as text; an index keeps one image to one worker.
-- 2. private.restricted_photo_uploads: whose photo an upload is and who started
--    it, so an upload for one worker cannot become another's. Erasing the
--    worker removes the rows.
-- 3. Restrictive read policies hide the image from signed-in reads and from
--    the tenant_guard commands, so Web Studio neither lists, contains nor
--    deletes it. Functions postgres owns pass row security, so those that
--    decide about an image exclude it by name.
-- 4. Commands: start an upload, admit its finishing, set or remove the photo
--    (all three with safety.restrict_publication), and admit one opening.
-- 5. public.admit_worker_restricted_photo answers true only to live staff with
--    Security Clearance or a live grant for that worker, and writes the
--    sensitive-read row in the same call. It answers false, and writes
--    nothing, to everybody else and for a size the photo does not have. A
--    platform operator has no staff membership in the organization and so
--    never passes.
-- 6. The purge keeps the current photo, and retires a replaced, removed, unused
--    or erased one whose row last changed more than 24 hours ago, as it does
--    care images.
-- 7. tenant_guard.reveal_worker_identity_with_photo answers what
--    reveal_worker_identity answers and the image's id, never a storage key or
--    an address. It is a new function because the running release refuses an
--    unknown key in the answer of reveal_worker_identity, which does not change.
--
-- Nothing is backfilled and no existing row changes. No row has a
-- real_photo_ref before this file: no command wrote one.
--
-- Locks: ACCESS EXCLUSIVE on public.media_assets for a column with a constant
-- default and a check over the existing rows, and SHARE ROW EXCLUSIVE on the
-- five use tables, private.party_restricted, private.erased_parties,
-- public.tenants and public.parties for triggers, the index and foreign keys.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. The file is one transaction. A second run stops at the definition
-- check and changes nothing. This file has committed when this read-only check
-- is true:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.restricted_photo_uploads') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version in place of the section's own.
--
-- Down: the rollback_ file of the same name, which refuses while a private
-- photo or a reference to one exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_signature TEXT;
BEGIN
  SELECT expected.signature INTO v_signature
    FROM (VALUES
      ('public.resolve_staff_media_access(uuid)', '194ab116e11354220e3ca727d43e8ad7'),
      ('authz.media_asset_candidates(uuid)', '48420837d17c43e54ef9bb8644ff5be3'),
      ('authz.approved_profile_photo_uses(uuid)', 'd4a31721943c7b1e9984bc180e16073e'),
      ('public.admit_public_media(text,uuid)', 'b30de7780d1bd7bfbc57629aae37e3fb'),
      ('public.check_cms_media_source(uuid,uuid,uuid,uuid,bigint,text,text)', '54e52e88c1d89889bea27e67007acd84'),
      ('public.resolve_signed_in_media_tenant(uuid)', '608ae15418675c508d87238a65516ec3'),
      ('private.media_asset_has_live_or_unknown_use(uuid,uuid)', 'e02bab92788685f46146cea9adc07ae0'),
      ('public.fail_abandoned_media_uploads(uuid,integer,uuid)', '91cc46431cd340e4f8ae8444a49b8463'),
      ('private.cms_picture_decision(uuid,uuid,text,uuid)', '7871bb12dac0ab810477ea56e45386c7')
    ) AS expected (signature, body_md5)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = pg_catalog.to_regprocedure(expected.signature)
   WHERE pg_catalog.md5(p.prosrc) IS DISTINCT FROM expected.body_md5
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_signature;
  END IF;
END
$check$;

ALTER TABLE public.media_assets
  ADD COLUMN restricted_identity_photo BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT media_assets_restricted_identity_photo_check
    CHECK (NOT restricted_identity_photo OR care_purpose IS NULL);
COMMENT ON COLUMN public.media_assets.restricted_identity_photo IS
  'AL-2687: true for a worker''s real photo. Set when the upload starts and never changed; the image has no uses and opens only through admit_worker_restricted_photo.';
GRANT INSERT (restricted_identity_photo) ON public.media_assets TO tenant_guard;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'media_assets', 'restricted_identity_photo', surfaces.surface, false, false, false,
       'security'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE POLICY exclude_restricted_identity_photos ON public.media_assets
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND NOT restricted_identity_photo);
CREATE POLICY restricted_photos_excluded_from_commands ON public.media_assets
  AS RESTRICTIVE FOR SELECT TO tenant_guard
  USING (NOT restricted_identity_photo);

CREATE UNIQUE INDEX party_restricted_real_photo_idx
  ON private.party_restricted (tenant_id, real_photo_ref)
  WHERE real_photo_ref IS NOT NULL;
GRANT UPDATE (real_photo_ref) ON private.party_restricted TO tenant_guard;

CREATE TABLE private.restricted_photo_uploads (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  asset_id UUID NOT NULL,
  party_id UUID NOT NULL,
  created_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, asset_id),
  CONSTRAINT restricted_photo_uploads_asset_fkey
    FOREIGN KEY (tenant_id, asset_id) REFERENCES public.media_assets (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT restricted_photo_uploads_party_fkey
    FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX restricted_photo_uploads_party_idx
  ON private.restricted_photo_uploads (tenant_id, party_id);
COMMENT ON TABLE private.restricted_photo_uploads IS
  'AL-2687: which worker an uploaded real photo is of, and who started the upload. Erasing the worker removes the rows.';
ALTER TABLE private.restricted_photo_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.restricted_photo_uploads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.restricted_photo_uploads FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON private.restricted_photo_uploads TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.restricted_photo_uploads
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.refuse_restricted_photo_use()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.media_assets AS a
     WHERE a.tenant_id = NEW.tenant_id
       AND a.id = NEW.asset_id
       AND a.restricted_identity_photo
  ) THEN
    RAISE EXCEPTION 'restricted_identity_photo_has_no_uses' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER refuse_restricted_photo_use
  BEFORE INSERT OR UPDATE OF tenant_id, asset_id ON public.media_uses
  FOR EACH ROW EXECUTE FUNCTION private.refuse_restricted_photo_use();
CREATE TRIGGER refuse_restricted_photo_use
  BEFORE INSERT OR UPDATE OF tenant_id, asset_id ON public.ministry_media_uploads
  FOR EACH ROW EXECUTE FUNCTION private.refuse_restricted_photo_use();
CREATE TRIGGER refuse_restricted_photo_use
  BEFORE INSERT OR UPDATE OF tenant_id, asset_id ON public.donor_avatar_uploads
  FOR EACH ROW EXECUTE FUNCTION private.refuse_restricted_photo_use();
CREATE TRIGGER refuse_restricted_photo_use
  BEFORE INSERT OR UPDATE OF tenant_id, asset_id ON private.cms_media_site_uses
  FOR EACH ROW EXECUTE FUNCTION private.refuse_restricted_photo_use();
CREATE TRIGGER refuse_restricted_photo_use
  BEFORE INSERT OR UPDATE OF tenant_id, asset_id ON private.cms_media_intakes
  FOR EACH ROW EXECUTE FUNCTION private.refuse_restricted_photo_use();

CREATE FUNCTION private.keep_restricted_photo_mark()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'restricted_identity_photo_is_final' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER keep_restricted_photo_mark
  BEFORE UPDATE OF restricted_identity_photo ON public.media_assets
  FOR EACH ROW WHEN (NEW.restricted_identity_photo IS DISTINCT FROM OLD.restricted_identity_photo)
  EXECUTE FUNCTION private.keep_restricted_photo_mark();

CREATE FUNCTION private.forget_erased_photo_uploads()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.restricted_photo_uploads AS u
   WHERE u.tenant_id = NEW.tenant_id
     AND u.party_id = NEW.party_id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER forget_erased_photo_uploads
  AFTER INSERT ON private.erased_parties
  FOR EACH ROW EXECUTE FUNCTION private.forget_erased_photo_uploads();

-- The commands cannot see a private photo through row security. This is the one
-- question they may ask about it, in the organization they entered. The share
-- lock holds the purge off until the command ends.
CREATE FUNCTION private.hold_ready_restricted_photo(p_tenant_id UUID, p_asset_id UUID, p_variant TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1
     FROM public.media_assets AS a
    WHERE a.tenant_id = p_tenant_id
      AND a.id = p_asset_id
      AND a.restricted_identity_photo
      AND a.status = 'ready'
      AND CASE WHEN p_variant IS NULL THEN a.variants <> '{}'::JSONB ELSE a.variants ? p_variant END
      FOR SHARE;
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION private.hold_ready_restricted_photo(UUID, UUID, TEXT) IS
  'AL-2687: whether an image is a ready real photo of an organization and has the named size, or any size when none is named; locks it until the command ends. For the tenant_guard commands only.';

REVOKE ALL ON FUNCTION private.refuse_restricted_photo_use() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.keep_restricted_photo_mark() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.forget_erased_photo_uploads() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.hold_ready_restricted_photo(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.hold_ready_restricted_photo(UUID, UUID, TEXT) TO tenant_guard;

-- The functions below are the live definitions with the private photo taken
-- out, or, in the last three, with its one path and its keeping added.
CREATE OR REPLACE FUNCTION public.resolve_staff_media_access(p_asset_id uuid)
 RETURNS TABLE(tenant_id uuid, assignment_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT a.tenant_id, m.id AS assignment_id
    FROM public.media_assets AS a
    JOIN public.tenants AS t
      ON t.id = a.tenant_id
     AND t.status = 'active'
    JOIN authz.memberships AS m
      ON m.tenant_id = a.tenant_id
     AND m.user_id = auth.uid()
     AND m.role = 'staff'::authz.membership_role
     AND m.is_active
     AND m.revoked_at IS NULL
   WHERE p_asset_id IS NOT NULL
     AND a.id = p_asset_id
     AND a.care_purpose IS NULL
     AND NOT a.restricted_identity_photo
     AND a.status = 'ready'
     AND 'web_studio.edit' = ANY (authz.assignment_capabilities(m.id))
     AND NOT EXISTS (
       SELECT 1
         FROM public.ministry_media_uploads AS upload
        WHERE upload.tenant_id = a.tenant_id
          AND upload.asset_id = a.id
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.donor_avatar_uploads AS da
        WHERE da.tenant_id = a.tenant_id
          AND da.asset_id = a.id
     )
   ORDER BY m.id
   LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION authz.media_asset_candidates(p_asset_id uuid)
 RETURNS TABLE(tenant_id uuid, post_id uuid, content_version integer, ministry_assignment_id uuid, own_pending boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT media_use.tenant_id, media_use.post_id, media_use.content_version,
         NULL::UUID, false
    FROM public.media_uses AS media_use
    JOIN public.media_assets AS asset
      ON asset.tenant_id = media_use.tenant_id
     AND asset.id = media_use.asset_id
     AND asset.status = 'ready'
     AND asset.care_purpose IS NULL
     AND NOT asset.restricted_identity_photo
    JOIN public.tenants AS tenant
      ON tenant.id = asset.tenant_id
     AND tenant.status = 'active'
   WHERE p_asset_id IS NOT NULL
     AND media_use.asset_id = p_asset_id
     AND media_use.tenant_id = (SELECT authz.current_tenant_id())
     AND media_use.post_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.donor_avatar_uploads AS da
        WHERE da.tenant_id = asset.tenant_id
          AND da.asset_id = asset.id
     )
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
     AND asset.care_purpose IS NULL
     AND NOT asset.restricted_identity_photo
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
     AND NOT EXISTS (
       SELECT 1
         FROM public.donor_avatar_uploads AS da
        WHERE da.tenant_id = asset.tenant_id
          AND da.asset_id = asset.id
     )
     AND (
       ownership.own_pending
       OR ((SELECT authz.assignment_holds('updates.review'))
           AND (authz.media_in_readable_update(upload.tenant_id, upload.ministry_assignment_id, p_asset_id) OR EXISTS (
             SELECT 1 FROM public.ministry_profile_revisions r
             WHERE r.tenant_id=upload.tenant_id AND r.ministry_assignment_id=upload.ministry_assignment_id AND r.photo_asset_id=p_asset_id)))
     )
  UNION ALL
  SELECT asset.tenant_id, NULL::UUID, NULL::INTEGER, NULL::UUID, true
    FROM public.media_assets AS asset
   WHERE p_asset_id IS NOT NULL
     AND asset.id = p_asset_id
     AND asset.care_purpose IS NOT NULL
     AND NOT asset.restricted_identity_photo
     AND private.care_image_access(p_asset_id, false) IS TRUE
  UNION ALL
  SELECT da.tenant_id, NULL::UUID, NULL::INTEGER, NULL::UUID, TRUE
    FROM public.donor_avatar_uploads AS da
    JOIN public.media_assets AS asset
      ON asset.tenant_id = da.tenant_id
     AND asset.id = da.asset_id
     AND asset.status = 'ready'
     AND asset.care_purpose IS NULL
     AND NOT asset.restricted_identity_photo
    JOIN public.tenants AS tenant
      ON tenant.id = asset.tenant_id
     AND tenant.status = 'active'
   WHERE p_asset_id IS NOT NULL
     AND da.asset_id = p_asset_id
     AND da.tenant_id = (SELECT authz.current_tenant_id())
     AND da.user_id = (SELECT auth.uid())
     AND (SELECT authz.assignment_is('donor'))
     AND EXISTS (
       SELECT 1
         FROM public.donors AS donor
         JOIN public.account_links AS link
           ON link.tenant_id = donor.tenant_id
          AND link.party_id = donor.party_id
        WHERE donor.tenant_id = da.tenant_id
          AND donor.id = da.donor_id
          AND link.user_id = (SELECT auth.uid())
     );
$function$;

CREATE OR REPLACE FUNCTION authz.approved_profile_photo_uses(p_asset_id uuid)
 RETURNS TABLE(tenant_id uuid, revision_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT u.tenant_id,u.profile_revision_id FROM public.media_uses u
    JOIN public.media_assets a ON a.tenant_id=u.tenant_id AND a.id=u.asset_id AND a.status='ready' AND NOT a.restricted_identity_photo
    JOIN public.tenants t ON t.id=u.tenant_id AND t.status='active'
    JOIN public.ministry_profile_revisions r ON r.tenant_id=u.tenant_id AND r.id=u.profile_revision_id
    JOIN public.missionaries m ON m.tenant_id=r.tenant_id AND m.id=r.ministry_assignment_id
    JOIN public.parties p ON p.tenant_id=m.tenant_id AND p.id=m.party_id
   WHERE u.tenant_id=(SELECT authz.current_tenant_id()) AND u.asset_id=p_asset_id
     AND r.review_state='approved' AND NOT r.safety_withdrawn
     AND p.security_level IN ('standard','sensitive') AND NOT p.do_not_publish;
$function$;

CREATE OR REPLACE FUNCTION public.admit_public_media(p_host text, p_asset_id uuid)
 RETURNS TABLE(tenant_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH image AS MATERIALIZED (
    SELECT d.tenant_id, d.site_id, a.id AS asset_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t ON t.id = d.tenant_id AND t.status = 'active'
      JOIN public.sites AS s
        ON s.tenant_id = d.tenant_id AND s.id = d.site_id AND s.status = 'active'
      JOIN public.media_assets AS a
        ON a.tenant_id = d.tenant_id AND a.id = p_asset_id AND a.status = 'ready'
       AND NOT a.restricted_identity_photo
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  ),
  image_uses AS MATERIALIZED (
    SELECT i.tenant_id, i.site_id, i.asset_id,
           u.release_id, u.post_id, u.content_version, u.profile_revision_id
      FROM image AS i
      JOIN public.media_uses AS u
        ON u.tenant_id = i.tenant_id
       AND u.asset_id = i.asset_id
  ),
  shown_workers AS MATERIALIZED (
    SELECT u.tenant_id, u.site_id, m.id AS worker_id
      FROM image_uses AS u
      JOIN public.posts AS post
        ON post.tenant_id = u.tenant_id
       AND post.id = u.post_id
       AND post.content_version = u.content_version
      JOIN public.missionaries AS m
        ON m.tenant_id = post.tenant_id
       AND m.id = post.ministry_assignment_id
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE post.review_state = 'approved'
       AND post.status = 'published'
       AND post.visibility = 'public'
       AND post.worker_withheld IS FALSE
       AND p.security_level IN ('standard', 'sensitive')
       AND p.do_not_publish IS FALSE
    UNION
    SELECT u.tenant_id, u.site_id, prof.ministry_assignment_id
      FROM image_uses AS u
      JOIN public.ministry_profile_revisions AS revision
        ON revision.tenant_id = u.tenant_id
       AND revision.id = u.profile_revision_id
      JOIN LATERAL private.approved_worker_profile(revision.tenant_id, revision.ministry_assignment_id) AS prof
        ON prof.id = revision.id
       AND prof.photo_asset_id = u.asset_id
  ),
  live_pages AS MATERIALIZED (
    SELECT h.tenant_id, h.release_id, h.path
      FROM image_uses AS u
      JOIN public.site_release_heads AS h
        ON h.tenant_id = u.tenant_id
       AND h.site_id = u.site_id
       AND h.release_id = u.release_id
       AND h.doc_kind = 'page'
       AND h.locale = 'en'
       AND h.status = 'live'
       AND private.cms_picture_served(u.tenant_id, u.site_id, h.locale, u.asset_id, h.release_id)
    UNION ALL
    SELECT h.tenant_id, h.release_id, h.path
      FROM shown_workers AS w
      JOIN public.site_releases AS r
        ON r.tenant_id = w.tenant_id
       AND r.ministry_assignment_id = w.worker_id
       AND r.subject_kind = 'missionary'
      JOIN public.site_release_heads AS h
        ON h.tenant_id = r.tenant_id
       AND h.site_id = w.site_id
       AND h.release_id = r.id
       AND h.doc_kind = 'page'
       AND h.locale = 'en'
       AND h.status = 'live'
  )
  SELECT i.tenant_id
    FROM image AS i
   WHERE EXISTS (
           SELECT 1
             FROM live_pages AS page
             JOIN public.site_releases AS r
               ON r.tenant_id = page.tenant_id
              AND r.id = page.release_id
            WHERE pg_catalog.left(page.path, 1) = '/'
              AND private.normalize_site_page_path(
                    CASE WHEN page.path = '/' THEN 'home' ELSE pg_catalog.substr(page.path, 2) END
                  ) = (page.path COLLATE "C")
              AND private.site_release_servable(
                    page.tenant_id,
                    r.referenced_worker_ids || r.ministry_assignment_id,
                    r.referenced_fund_ids || r.fund_id,
                    r.reach
                  )
         );
$function$;

CREATE OR REPLACE FUNCTION public.check_cms_media_source(p_tenant_id uuid, p_asset_id uuid, p_actor_id uuid, p_assignment_id uuid, p_byte_size bigint, p_mime_type text, p_sha256 text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  a public.media_assets;
  r private.cms_media_intakes;
  reason text;
BEGIN
  PERFORM 1 FROM public.tenants t JOIN authz.memberships m ON t.id = m.tenant_id
   WHERE t.id = p_tenant_id AND t.status = 'active' AND m.id = p_assignment_id AND m.user_id = p_actor_id
     AND m.is_active AND m.revoked_at IS NULL AND 'web_studio.edit' = ANY(authz.assignment_capabilities(m.id))
   FOR SHARE OF t, m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO STRICT a FROM public.media_assets AS asset
   WHERE asset.tenant_id = p_tenant_id AND asset.id = p_asset_id AND asset.created_by = p_actor_id
     AND asset.care_purpose IS NULL AND NOT asset.restricted_identity_photo
     AND NOT EXISTS (SELECT 1 FROM public.ministry_media_uploads x WHERE x.tenant_id = p_tenant_id AND x.asset_id = p_asset_id)
     AND NOT EXISTS (SELECT 1 FROM public.donor_avatar_uploads x WHERE x.tenant_id = p_tenant_id AND x.asset_id = p_asset_id)
   FOR UPDATE;
  SELECT * INTO r FROM private.cms_media_intakes
   WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = a.id FOR UPDATE;
  IF FOUND AND (r.actor_id IS DISTINCT FROM p_actor_id OR r.assignment_id IS DISTINCT FROM p_assignment_id) THEN
    RAISE NO_DATA_FOUND;
  END IF;
  IF a.status <> 'uploading' THEN RETURN a.status; END IF;
  IF coalesce(r.resume_until, a.created_at + interval '24 hours') <= pg_catalog.clock_timestamp() THEN
    RETURN 'expired';
  END IF;
  IF p_byte_size IS NULL AND p_mime_type IS NULL AND p_sha256 IS NULL THEN RETURN 'uploading'; END IF;
  reason := CASE WHEN a.declared_byte_size IS DISTINCT FROM p_byte_size THEN 'size'
    WHEN p_mime_type IS NULL THEN 'invalid'
    WHEN a.declared_mime_type IS DISTINCT FROM p_mime_type THEN 'type'
    WHEN r.asset_id IS NOT NULL AND r.expected_source_sha256 IS DISTINCT FROM p_sha256 THEN 'source' END;
  UPDATE private.cms_media_intakes SET failure_code = reason,
    source_checked_at = CASE WHEN reason IS NULL THEN pg_catalog.clock_timestamp() END
    WHERE tenant_id = p_tenant_id AND locale = 'en' AND asset_id = p_asset_id;
  IF reason IS NOT NULL THEN
    UPDATE public.media_assets SET status = 'failed', updated_at = pg_catalog.clock_timestamp()
      WHERE tenant_id = p_tenant_id AND id = a.id;
  END IF;
  RETURN coalesce(reason, 'verified');
END $function$;

CREATE OR REPLACE FUNCTION private.cms_picture_decision(p_tenant_id uuid,p_site_id uuid,p_locale text,p_asset_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'siteId',s.id, 'website',s.name, 'assetId',a.id, 'revision',coalesce(q.revision,0),
    'source',q.source, 'lastDay',to_char(q.last_day,'YYYY-MM-DD'), 'safety',q.safety,
    'continuousFromRevision',q.continuous_from_revision,
    'safetyWithdrawal',EXISTS (
      SELECT FROM private.cms_media_site_uses w
       WHERE w.tenant_id = p_tenant_id AND w.site_id = p_site_id
         AND w.locale = p_locale AND w.asset_id = p_asset_id AND w.withdrawal_reason = 'safety'
         AND NOT EXISTS (
           SELECT FROM private.cms_media_site_uses c
            WHERE c.tenant_id = w.tenant_id AND c.site_id = w.site_id
              AND c.locale = w.locale AND c.asset_id = w.asset_id
              AND c.revision > w.revision AND c.action = 'confirm' AND c.safety = 'no')),
    'reason',d.reason, 'state',CASE
      WHEN d.reason = 'confirmed' THEN 'allowed'
      WHEN d.reason IN ('not_ready','withdrawn','consent','expired') THEN 'blocked'
      ELSE 'needs_review' END)
    FROM public.sites s
    JOIN public.media_assets a ON a.tenant_id = s.tenant_id AND a.id = p_asset_id
    LEFT JOIN LATERAL (
      SELECT u.* FROM private.cms_media_site_uses u
       WHERE u.tenant_id = p_tenant_id AND u.site_id = p_site_id
         AND u.locale = p_locale AND u.asset_id = p_asset_id
       ORDER BY u.revision DESC LIMIT 1
    ) q ON true
    CROSS JOIN LATERAL (SELECT CASE
      WHEN a.status <> 'ready' THEN 'not_ready'
      WHEN q.revision IS NULL THEN 'unanswered'
      WHEN q.action = 'withdraw' THEN 'withdrawn'
      WHEN q.safety = 'yes' THEN 'consent'
      WHEN q.last_day < (clock_timestamp() AT TIME ZONE 'UTC')::date THEN 'expired'
      WHEN q.safety IS DISTINCT FROM 'no' THEN 'safety'
      WHEN q.source NOT IN ('own','licensed','given') THEN 'source'
      WHEN q.action <> 'confirm' THEN 'confirmation'
      ELSE 'confirmed' END AS reason) d
   WHERE s.tenant_id = p_tenant_id AND s.id = p_site_id AND s.status = 'active'
     AND p_locale = 'en' AND a.care_purpose IS NULL AND NOT a.restricted_identity_photo
     AND NOT EXISTS (SELECT FROM public.ministry_media_uploads m WHERE m.tenant_id = a.tenant_id AND m.asset_id = a.id)
     AND NOT EXISTS (SELECT FROM public.donor_avatar_uploads v WHERE v.tenant_id = a.tenant_id AND v.asset_id = a.id);
$$;

CREATE OR REPLACE FUNCTION public.resolve_signed_in_media_tenant(p_asset_id uuid)
 RETURNS TABLE(tenant_id uuid, reviewer_assignment_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT asset.tenant_id, (
    SELECT m.id FROM authz.memberships AS m
     WHERE m.tenant_id = asset.tenant_id AND m.user_id = (SELECT auth.uid())
       AND m.is_active AND m.revoked_at IS NULL AND m.role = 'staff'
       AND CASE WHEN asset.care_purpose IS NULL THEN 'updates.review' = ANY (authz.assignment_capabilities(m.id))
                ELSE m.staff_role='member_care' AND 'care.access'=ANY(authz.assignment_capabilities(m.id)) END
     ORDER BY m.id LIMIT 1
  )
    FROM public.media_assets AS asset
    JOIN public.tenants AS tenant
      ON tenant.id = asset.tenant_id
     AND tenant.status = 'active'
   WHERE p_asset_id IS NOT NULL
     AND asset.id = p_asset_id
     AND asset.status = 'ready'
     AND NOT asset.restricted_identity_photo
     AND EXISTS (
       SELECT 1
         FROM authz.memberships AS member
        WHERE member.tenant_id = asset.tenant_id
          AND member.user_id = auth.uid()
          AND member.is_active
          AND member.revoked_at IS NULL
          AND (asset.care_purpose IS NULL OR (member.role='staff' AND member.staff_role='member_care'
               AND 'care.access'=ANY(authz.assignment_capabilities(member.id)) AND (asset.created_by=auth.uid() OR
                   (asset.care_purpose='care-thread' AND EXISTS (SELECT 1 FROM public.media_uses u WHERE u.tenant_id=asset.tenant_id AND u.asset_id=asset.id AND u.care_activity_id IS NOT NULL)))))
     )
  UNION ALL
  SELECT asset.tenant_id, viewer.id
    FROM public.media_assets AS asset
    JOIN public.tenants AS tenant
      ON tenant.id = asset.tenant_id
     AND tenant.status = 'active'
    JOIN private.party_restricted AS r
      ON r.tenant_id = asset.tenant_id
     AND r.real_photo_ref = asset.id::TEXT
   CROSS JOIN LATERAL (
     SELECT m.id
       FROM authz.memberships AS m
      WHERE m.tenant_id = asset.tenant_id
        AND m.user_id = (SELECT auth.uid())
        AND m.role = 'staff'
        AND m.is_active
        AND m.revoked_at IS NULL
        AND (
          authz.assignment_has_security_clearance(m.id)
          OR EXISTS (
            SELECT 1
              FROM authz.identity_access_grants AS g
             WHERE g.tenant_id = m.tenant_id
               AND g.membership_id = m.id
               AND g.party_id = r.party_id
               AND g.state = 'granted'
               AND (g.expires_at IS NULL OR g.expires_at > pg_catalog.clock_timestamp())
          )
        )
      ORDER BY m.id
      LIMIT 1
   ) AS viewer
   WHERE asset.id = p_asset_id
     AND asset.status = 'ready'
     AND asset.restricted_identity_photo;
$function$;

CREATE OR REPLACE FUNCTION private.media_asset_has_live_or_unknown_use(p_tenant_id uuid, p_asset_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT private.media_asset_has_live_use(p_tenant_id, p_asset_id)
    OR EXISTS (
      SELECT 1
        FROM public.media_uses AS u
       WHERE u.tenant_id = p_tenant_id
         AND u.asset_id = p_asset_id
         AND u.post_id IS NULL
         AND u.profile_revision_id IS NULL
         AND u.release_id IS NULL
         AND u.care_activity_id IS NULL
         AND u.care_private_note_id IS NULL
         AND u.donor_avatar_donor_id IS NULL
    )
    OR EXISTS (
      SELECT 1
        FROM private.party_restricted AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.real_photo_ref = p_asset_id::TEXT
    );
$function$;

CREATE OR REPLACE FUNCTION public.fail_abandoned_media_uploads(p_fencing_token uuid, p_limit integer DEFAULT 100, p_disposable_tenant_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 100), 500));
  v_abandoned INTEGER := 0;
  orphan_id UUID;
BEGIN
  v_run := private.require_active_media_purge_run(p_fencing_token);

  IF p_disposable_tenant_id IS NOT NULL THEN
    IF NOT private.is_disposable_environment() THEN
      RAISE EXCEPTION 'media_purge_disposable_scope_refused'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  WITH candidates AS (
    SELECT a.id
      FROM public.media_assets AS a
     WHERE a.status = 'uploading'
       AND (p_disposable_tenant_id IS NULL OR a.tenant_id = p_disposable_tenant_id)
       AND v_now > GREATEST(
             a.created_at + INTERVAL '24 hours',
             COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz)
           )
     ORDER BY a.created_at ASC, a.id ASC
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE public.media_assets AS a
       SET status = 'failed',
           failed_at = COALESCE(a.failed_at, v_now),
           updated_at = v_now
      FROM candidates AS c
     WHERE a.id = c.id
       AND a.status = 'uploading'
       AND v_now > GREATEST(
             a.created_at + INTERVAL '24 hours',
             COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz)
           )
    RETURNING a.id
  )
  SELECT pg_catalog.count(*)::integer INTO v_abandoned FROM updated;

  FOR orphan_id IN
    SELECT a.id
      FROM public.media_assets AS a
     WHERE a.care_purpose IS NOT NULL
       AND a.status = 'ready'
       AND (p_disposable_tenant_id IS NULL OR a.tenant_id = p_disposable_tenant_id)
       AND a.updated_at < v_now - INTERVAL '24 hours'
       AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id)
     ORDER BY a.updated_at, a.id
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.media_assets AS a
       SET status = 'deleted',
           deleted_at = v_now,
           purge_after = v_now + INTERVAL '35 days',
           updated_at = v_now
     WHERE a.id = orphan_id
       AND a.status = 'ready'
       AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id);
  END LOOP;

  FOR orphan_id IN
    SELECT a.id
      FROM public.media_assets AS a
     WHERE a.status = 'ready'
       AND (p_disposable_tenant_id IS NULL OR a.tenant_id = p_disposable_tenant_id)
       AND a.updated_at < v_now - INTERVAL '24 hours'
       AND EXISTS (
         SELECT 1
           FROM public.donor_avatar_uploads AS da
          WHERE da.tenant_id = a.tenant_id
            AND da.asset_id = a.id
            AND NOT da.is_current
       )
       AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id)
     ORDER BY a.updated_at, a.id
     LIMIT v_limit
     FOR UPDATE OF a SKIP LOCKED
  LOOP
    UPDATE public.media_assets AS a
       SET status = 'deleted',
           deleted_at = COALESCE(a.deleted_at, v_now),
           purge_after = COALESCE(a.purge_after, v_now + INTERVAL '35 days'),
           updated_at = v_now
     WHERE a.id = orphan_id
       AND a.status = 'ready'
       AND EXISTS (
         SELECT 1
           FROM public.donor_avatar_uploads AS da
          WHERE da.tenant_id = a.tenant_id
            AND da.asset_id = a.id
            AND NOT da.is_current
       )
       AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id);

    IF FOUND THEN
      UPDATE public.donor_avatar_uploads AS da
         SET detached_at = COALESCE(da.detached_at, v_now)
       WHERE da.asset_id = orphan_id
         AND NOT da.is_current;
    END IF;
  END LOOP;

  FOR orphan_id IN
    SELECT a.id
      FROM public.media_assets AS a
     WHERE a.restricted_identity_photo
       AND a.status = 'ready'
       AND (p_disposable_tenant_id IS NULL OR a.tenant_id = p_disposable_tenant_id)
       AND a.updated_at < v_now - INTERVAL '24 hours'
       AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id)
     ORDER BY a.updated_at, a.id
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.media_assets AS a
       SET status = 'deleted',
           deleted_at = v_now,
           purge_after = v_now + INTERVAL '35 days',
           updated_at = v_now
     WHERE a.id = orphan_id
       AND a.status = 'ready'
       AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id);
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('abandoned_count', v_abandoned);
END;
$function$;

CREATE FUNCTION public.admit_restricted_photo_finalize(p_asset_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT a.role = 'staff'
           AND 'safety.restrict_publication' = ANY (authz.assignment_capabilities(a.membership_id))
           AND EXISTS (
             SELECT 1
               FROM private.restricted_photo_uploads AS u
               JOIN public.media_assets AS asset
                 ON asset.tenant_id = u.tenant_id
                AND asset.id = u.asset_id
              WHERE u.tenant_id = a.tenant_id
                AND u.asset_id = p_asset_id
                AND u.created_by = auth.uid()
                AND asset.created_by = auth.uid()
                AND asset.restricted_identity_photo
                AND asset.status IN ('uploading', 'ready')
           )
      FROM authz.request_assignment() AS a
     WHERE a.membership_id IS NOT NULL
  ), false);
$$;
COMMENT ON FUNCTION public.admit_restricted_photo_finalize(UUID) IS
  'AL-2687: whether the caller may finish this real-photo upload: they started it and still restrict publication in the request''s organization. EXECUTE for authenticated only.';
REVOKE ALL ON FUNCTION public.admit_restricted_photo_finalize(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_restricted_photo_finalize(UUID) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_worker_real_photo_upload(
  p_tenant_id UUID,
  p_party_id UUID,
  p_byte_size BIGINT,
  p_mime_type TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_asset_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');

  IF (p_byte_size BETWEEN 1 AND 4000000) IS NOT TRUE
     OR (p_mime_type IN ('image/jpeg', 'image/png', 'image/webp')) IS NOT TRUE THEN
    RAISE EXCEPTION 'The photo must be a JPEG, PNG or WebP of at most 4 MB' USING ERRCODE = '22023';
  END IF;

  -- Erasing the worker locks the Party first, so it waits for this upload and
  -- then removes its record, or this finds the private identity gone.
  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id = p_party_id
      FOR SHARE;
  PERFORM 1
     FROM private.party_restricted AS r
    WHERE r.tenant_id = v_ctx.tenant_id
      AND r.party_id = p_party_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No private identity for that worker' USING ERRCODE = 'P0002';
  END IF;

  v_asset_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.media_assets (
    id, tenant_id, status, declared_byte_size, declared_mime_type, created_by, restricted_identity_photo
  )
  VALUES (v_asset_id, v_ctx.tenant_id, 'uploading', p_byte_size, p_mime_type, v_ctx.actor_id, true);
  INSERT INTO private.restricted_photo_uploads (tenant_id, asset_id, party_id, created_by)
  VALUES (v_ctx.tenant_id, v_asset_id, p_party_id, v_ctx.actor_id);

  RETURN v_asset_id;
END;
$$;
COMMENT ON FUNCTION tenant_guard.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT) IS
  'Human command (AL-2687): starts the upload of a worker''s real photo and records whose it is. Needs safety.restrict_publication.';

CREATE FUNCTION tenant_guard.set_worker_real_photo(
  p_tenant_id UUID,
  p_party_id UUID,
  p_asset_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_before TEXT;
  v_after TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');

  v_after := p_asset_id::TEXT;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id = p_party_id
      FOR UPDATE;
  SELECT r.real_photo_ref
    INTO v_before
    FROM private.party_restricted AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.party_id = p_party_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No private identity for that worker' USING ERRCODE = 'P0002';
  END IF;

  IF p_asset_id IS NOT NULL AND (
    NOT private.hold_ready_restricted_photo(v_ctx.tenant_id, p_asset_id, NULL)
    OR NOT EXISTS (
      SELECT 1
        FROM private.restricted_photo_uploads AS u
       WHERE u.tenant_id = v_ctx.tenant_id
         AND u.asset_id = p_asset_id
         AND u.party_id = p_party_id
         AND u.created_by = v_ctx.actor_id
    )
    OR EXISTS (
      SELECT 1
        FROM public.media_uses AS m
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.asset_id = p_asset_id
    )
  ) THEN
    RAISE EXCEPTION 'No uploaded photo with that id for that worker' USING ERRCODE = 'P0002';
  END IF;

  IF v_after IS DISTINCT FROM v_before THEN
    UPDATE private.party_restricted AS r
       SET real_photo_ref = v_after,
           updated_at = pg_catalog.now()
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.party_id = p_party_id;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      CASE WHEN v_after IS NULL THEN 'worker_real_photo_cleared' ELSE 'worker_real_photo_set' END,
      'party',
      p_party_id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'assignment_id', v_ctx.assignment_id,
        'replaced', v_before IS NOT NULL
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id,
    'party_id', p_party_id,
    'has_real_photo', v_after IS NOT NULL,
    'changed', v_after IS DISTINCT FROM v_before
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.set_worker_real_photo(UUID, UUID, UUID, TEXT) IS
  'Human command (AL-2687): sets a worker''s real photo to an image the caller uploaded for that worker, or removes it when the image is null, and writes one audit row without the image''s id. Needs safety.restrict_publication and a reason.';

CREATE FUNCTION tenant_guard.admit_worker_restricted_photo(p_tenant_id UUID, p_asset_id UUID, p_variant TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_party_id UUID;
  v_grant_id UUID;
  v_expires_at TIMESTAMPTZ;
  v_basis TEXT;
  v_read_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  SELECT r.party_id
    INTO v_party_id
    FROM private.party_restricted AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.real_photo_ref = p_asset_id::TEXT;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- As in reveal_worker_identity: taking clearance from a role, and ending a
  -- grant, wait for an opening that has begun.
  IF authz.assignment_has_security_clearance(v_ctx.assignment_id) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
    );
    IF authz.assignment_has_security_clearance(v_ctx.assignment_id) IS NOT TRUE THEN
      RETURN false;
    END IF;
    v_basis := 'clearance';
  ELSE
    v_grant_id := tenant_guard.live_identity_grant(v_ctx.tenant_id, v_ctx.assignment_id, v_party_id);
    SELECT g.grant_type, g.expires_at INTO v_basis, v_expires_at
      FROM authz.identity_access_grants AS g
     WHERE g.tenant_id = v_ctx.tenant_id
       AND g.id = v_grant_id
       AND g.membership_id = v_ctx.assignment_id
       AND g.party_id = v_party_id
       AND g.state = 'granted'
       FOR SHARE OF g;
    IF NOT FOUND OR v_expires_at <= pg_catalog.clock_timestamp() THEN
      RETURN false;
    END IF;
  END IF;

  -- The photo may have been replaced, removed or erased while this waited,
  -- or not have the size that was asked for.
  PERFORM 1
     FROM private.party_restricted AS r
    WHERE r.tenant_id = v_ctx.tenant_id
      AND r.party_id = v_party_id
      AND r.real_photo_ref = p_asset_id::TEXT;
  IF NOT FOUND OR NOT private.hold_ready_restricted_photo(v_ctx.tenant_id, p_asset_id, p_variant) THEN
    RETURN false;
  END IF;

  -- And the grant may have run out. Clearance and a grant until revoked have no
  -- end, so v_expires_at is null for them.
  v_read_at := pg_catalog.clock_timestamp();
  IF v_expires_at <= v_read_at THEN
    RETURN false;
  END IF;

  INSERT INTO private.sensitive_read_audit (
    tenant_id, sensitivity_category, actor_user_id, membership_id, record_ref,
    action, access_basis, grant_id, reason, origin, read_at
  )
  VALUES (
    v_ctx.tenant_id, 'security', v_ctx.actor_id, v_ctx.assignment_id, v_party_id,
    'view', v_basis, v_grant_id, 'Opened the real photo', 'media_real_photo', v_read_at
  );

  RETURN true;
END;
$$;
COMMENT ON FUNCTION tenant_guard.admit_worker_restricted_photo(UUID, UUID, TEXT) IS
  'AL-2687: admits one opening of a worker''s current real photo by live staff with Security Clearance or a live grant for that worker, and writes its sensitive-read row. For a size the photo does not have, and otherwise, it answers false or refuses with 42501, and writes nothing.';

CREATE FUNCTION tenant_guard.reveal_worker_identity_with_photo(p_tenant_id UUID, p_party_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_identity JSONB;
  v_photo TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');

  -- This decides on clearance or a grant and writes the records, or raises.
  -- Nothing is read here until it has answered.
  v_identity := tenant_guard.reveal_worker_identity(v_ctx.tenant_id, p_party_id, p_reason);

  SELECT r.real_photo_ref
    INTO v_photo
    FROM private.party_restricted AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.party_id = p_party_id;

  RETURN v_identity || pg_catalog.jsonb_build_object('real_photo_asset_id', v_photo);
END;
$$;
COMMENT ON FUNCTION tenant_guard.reveal_worker_identity_with_photo(UUID, UUID, TEXT) IS
  'Human command (AL-2687): tenant_guard.reveal_worker_identity, with its one decision on clearance or a grant and its records, and the image id of the worker''s real photo or null. The id opens nothing by itself.';

REVOKE ALL ON FUNCTION tenant_guard.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.set_worker_real_photo(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.admit_worker_restricted_photo(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.reveal_worker_identity_with_photo(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reveal_worker_identity_with_photo(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.set_worker_real_photo(UUID, UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.admit_worker_restricted_photo(UUID, UUID, TEXT) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_worker_real_photo_upload(
  p_tenant_id UUID,
  p_party_id UUID,
  p_byte_size BIGINT,
  p_mime_type TEXT
)
RETURNS UUID
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_worker_real_photo_upload(p_tenant_id, p_party_id, p_byte_size, p_mime_type);
$$;
COMMENT ON FUNCTION public.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT) IS
  'AL-2687 wrapper: tenant_guard.start_worker_real_photo_upload.';

CREATE FUNCTION public.set_worker_real_photo(
  p_tenant_id UUID,
  p_party_id UUID,
  p_asset_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_worker_real_photo(p_tenant_id, p_party_id, p_asset_id, p_reason);
$$;
COMMENT ON FUNCTION public.set_worker_real_photo(UUID, UUID, UUID, TEXT) IS
  'AL-2687 wrapper: tenant_guard.set_worker_real_photo.';

CREATE FUNCTION public.admit_worker_restricted_photo(p_asset_id UUID, p_variant TEXT DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID := authz.current_tenant_id();
BEGIN
  IF v_tenant_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.admit_worker_restricted_photo(v_tenant_id, p_asset_id, p_variant);
EXCEPTION WHEN insufficient_privilege THEN
  RETURN false;
END;
$$;
COMMENT ON FUNCTION public.admit_worker_restricted_photo(UUID, TEXT) IS
  'AL-2687 wrapper for /api/media/[assetId]: tenant_guard.admit_worker_restricted_photo in the request''s organization. Each true answer is one recorded opening.';

CREATE FUNCTION public.reveal_worker_identity_with_photo(p_tenant_id UUID, p_party_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.reveal_worker_identity_with_photo(p_tenant_id, p_party_id, p_reason);
$$;
COMMENT ON FUNCTION public.reveal_worker_identity_with_photo(UUID, UUID, TEXT) IS
  'AL-2687 wrapper: tenant_guard.reveal_worker_identity_with_photo.';

REVOKE ALL ON FUNCTION public.reveal_worker_identity_with_photo(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reveal_worker_identity_with_photo(UUID, UUID, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_worker_real_photo(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admit_worker_restricted_photo(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_worker_real_photo(UUID, UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admit_worker_restricted_photo(UUID, TEXT) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
