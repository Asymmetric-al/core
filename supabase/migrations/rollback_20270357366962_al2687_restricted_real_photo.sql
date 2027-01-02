-- Rollback of 20270357366962_al2687_restricted_real_photo.sql. It refuses while
-- a private photo or a reference to one exists: without the mark and the
-- policies, Web Studio would list the photo and could open or delete it.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.media_assets, private.party_restricted, private.restricted_photo_uploads
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.media_assets AS a WHERE a.restricted_identity_photo)
     OR EXISTS (SELECT 1 FROM private.party_restricted AS r WHERE r.real_photo_ref IS NOT NULL) THEN
    RAISE EXCEPTION 'A worker''s real photo is on record: this migration cannot be rolled back'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DO $check$
DECLARE
  v_signature TEXT;
BEGIN
  SELECT expected.signature INTO v_signature
    FROM (VALUES
      ('public.resolve_staff_media_access(uuid)', 'c99e2ea7e95ef8098096d277630d9bfd'),
      ('authz.media_asset_candidates(uuid)', '38e73f7e55f571fce0aa5bc4736b1681'),
      ('authz.approved_profile_photo_uses(uuid)', '1eb26755167a1878c3c364fc1797c06d'),
      ('public.admit_public_media(text,uuid)', '92f813303a0e1c06a111fed307bcb58a'),
      ('public.check_cms_media_source(uuid,uuid,uuid,uuid,bigint,text,text)', '9282448d442b9aca79eeaf695434cd1c'),
      ('public.resolve_signed_in_media_tenant(uuid)', '9e1b944927aa9047a1ba699df4a19c28'),
      ('private.media_asset_has_live_or_unknown_use(uuid,uuid)', '1af53d3d21888371d21cf28bbbe81ec7'),
      ('public.fail_abandoned_media_uploads(uuid,integer,uuid)', 'a121fd214ecfc6539e911f71eddbaf41'),
      ('tenant_guard.reveal_worker_identity(uuid,uuid,text)', 'bfad7383c8a5bbcf0dbeb9e9f41f3038')
    ) AS expected (signature, body_md5)
    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = pg_catalog.to_regprocedure(expected.signature)
   WHERE pg_catalog.md5(p.prosrc) IS DISTINCT FROM expected.body_md5
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_signature;
  END IF;
END
$check$;

DROP FUNCTION public.admit_worker_restricted_photo(UUID);
DROP FUNCTION public.set_worker_real_photo(UUID, UUID, UUID, TEXT);
DROP FUNCTION public.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.reveal_worker_identity(p_tenant_id uuid, p_party_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_grant_id UUID;
  v_expires_at TIMESTAMPTZ;
  v_basis TEXT;
  v_reason TEXT;
  v_party_id UUID;
  v_identity RECORD;
  v_read_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  IF authz.assignment_has_security_clearance(v_ctx.assignment_id) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
    );
    PERFORM tenant_guard.require_security_clearance(v_ctx);
    v_basis := 'clearance';
  ELSE
    v_grant_id := tenant_guard.live_identity_grant(v_ctx.tenant_id, v_ctx.assignment_id, p_party_id);
    SELECT g.grant_type, g.expires_at INTO v_basis, v_expires_at
      FROM authz.identity_access_grants AS g
     WHERE g.tenant_id = v_ctx.tenant_id
       AND g.id = v_grant_id
       AND g.membership_id = v_ctx.assignment_id
       AND g.party_id = p_party_id
       AND g.state = 'granted'
       FOR SHARE OF g;
    IF NOT FOUND OR v_expires_at <= pg_catalog.clock_timestamp() THEN
      PERFORM tenant_guard.require_security_clearance(v_ctx);
      RAISE EXCEPTION 'tenant_guard: the access to this identity has just changed' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT p.id
    INTO v_party_id
    FROM public.parties AS p
   WHERE p.id = p_party_id
     AND p.tenant_id = v_ctx.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.legal_name, r.real_country, r.precise_location
    INTO v_identity
    FROM private.party_restricted AS r
   WHERE r.party_id = v_party_id
     AND r.tenant_id = v_ctx.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No private identity for that worker' USING ERRCODE = 'P0002';
  END IF;

  -- The grant may have run out while the identity read waited. Clearance and a
  -- grant until revoked have no end, so v_expires_at is null for them.
  v_read_at := pg_catalog.clock_timestamp();
  IF v_expires_at <= v_read_at THEN
    RAISE EXCEPTION 'tenant_guard: the access to this identity has just changed' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.sensitive_read_audit (
    tenant_id, sensitivity_category, actor_user_id, membership_id, record_ref,
    action, access_basis, grant_id, reason, origin, read_at
  )
  VALUES (
    v_ctx.tenant_id, 'security', v_ctx.actor_id, v_ctx.assignment_id, v_party_id,
    'view', v_basis, v_grant_id, v_reason, 'reveal_worker_identity', v_read_at
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_identity_revealed',
    'party',
    v_party_id::TEXT,
    pg_catalog.jsonb_build_object('reason', v_reason, 'assignment_id', v_ctx.assignment_id)
  );

  RETURN pg_catalog.jsonb_build_object(
    'party_id', v_party_id,
    'legal_name', v_identity.legal_name,
    'real_country', v_identity.real_country,
    'precise_location', v_identity.precise_location
  );
END;
$function$;
COMMENT ON FUNCTION tenant_guard.reveal_worker_identity(UUID, UUID, TEXT) IS
  'Human command (AL-2678, narrowed by AL-2687): returns a worker''s legal name, country and location to staff with Security Clearance or a live grant for that worker, and writes one sensitive-read row and one worker_identity_revealed audit row, never the values. Needs a reason.';

DROP FUNCTION tenant_guard.admit_worker_restricted_photo(UUID, UUID);
DROP FUNCTION tenant_guard.set_worker_real_photo(UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.start_worker_real_photo_upload(UUID, UUID, BIGINT, TEXT);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.admit_restricted_photo_finalize(UUID);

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
     AND private.care_image_access(p_asset_id, false) IS TRUE
  UNION ALL
  SELECT da.tenant_id, NULL::UUID, NULL::INTEGER, NULL::UUID, TRUE
    FROM public.donor_avatar_uploads AS da
    JOIN public.media_assets AS asset
      ON asset.tenant_id = da.tenant_id
     AND asset.id = da.asset_id
     AND asset.status = 'ready'
     AND asset.care_purpose IS NULL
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
    JOIN public.media_assets a ON a.tenant_id=u.tenant_id AND a.id=u.asset_id AND a.status='ready'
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
     AND asset.care_purpose IS NULL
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
     );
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

  RETURN pg_catalog.jsonb_build_object('abandoned_count', v_abandoned);
END;
$function$;

DROP TRIGGER forget_erased_photo_uploads ON private.erased_parties;
DROP TRIGGER keep_restricted_photo_mark ON public.media_assets;
DROP TRIGGER refuse_restricted_photo_use ON public.donor_avatar_uploads;
DROP TRIGGER refuse_restricted_photo_use ON public.ministry_media_uploads;
DROP TRIGGER refuse_restricted_photo_use ON public.media_uses;
DROP FUNCTION private.hold_ready_restricted_photo(UUID, UUID);
DROP FUNCTION private.forget_erased_photo_uploads();
DROP FUNCTION private.keep_restricted_photo_mark();
DROP FUNCTION private.refuse_restricted_photo_use();

DROP TABLE private.restricted_photo_uploads;

REVOKE UPDATE (real_photo_ref) ON private.party_restricted FROM tenant_guard;
DROP INDEX private.party_restricted_real_photo_idx;

DELETE FROM public.field_policies
 WHERE record_type = 'media_assets' AND field_key = 'restricted_identity_photo';
DROP POLICY restricted_photos_excluded_from_commands ON public.media_assets;
DROP POLICY exclude_restricted_identity_photos ON public.media_assets;
ALTER TABLE public.media_assets
  DROP CONSTRAINT media_assets_restricted_identity_photo_check,
  DROP COLUMN restricted_identity_photo;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
