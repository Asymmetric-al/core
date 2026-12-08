-- AL-2678 (Media Purge PR 2a): Donor avatar custody, owner-only read boundary,
-- typed live-use tracking, CMS exclusions, comment-author non-leak, and signup
-- avatar metadata hardening.
--
-- Expand-only:
--   1. Creates public.donor_avatar_uploads with forced RLS and staff-read
--      exclusion policy matching public.ministry_media_uploads.
--   2. Adds nullable public.media_uses.donor_avatar_donor_id and widens
--      media_use_subject to 6-way XOR (post, profile revision, release, care
--      activity, care private note, donor avatar), with 45 baseline
--      public.field_policies rows (8 columns x 5 surfaces for
--      donor_avatar_uploads + 1 column x 5 surfaces for media_uses).
--   3. Updates private.media_asset_has_live_use and
--      private.media_asset_has_live_or_unknown_use so live donor avatars are
--      protected and replaced/cleared orphans are reaped cleanly by PR 1 purge.
--   4. Updates authz.media_asset_candidates (owner-only donor avatar read
--      admission), public.resolve_staff_media_access (exclude donor avatars),
--      authz.post_comment_author_names (stop leaking donor photos to other
--      readers), and public.handle_new_user (ignore raw_user_meta_data avatar_url).
--   5. Adds donor avatar custody RPCs (start_donor_avatar_upload,
--      admit_donor_avatar_finalize, set_donor_avatar) and service_role backfill
--      RPCs (start_backfill_donor_avatar, attach_backfilled_donor_avatar,
--      discard_backfilled_donor_avatar).
--   6. Excludes donor_avatar_uploads (and preserves WP4b care_purpose
--      exclusions) in tenant_guard.contain_media_asset,
--      tenant_guard.delete_media_asset, and tenant_guard.fulfil_site_publish.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE on new public.donor_avatar_uploads and altered
--     public.media_uses
--   - SHARE ROW EXCLUSIVE on FK targets (public.tenants, public.media_assets,
--     public.donors)
--   - ROW EXCLUSIVE on public.field_policies
--
-- Forward-only / manual rollback guidance (no executable rollback .sql file):
--   Once any row exists in public.donor_avatar_uploads,
--   public.donor_avatar_clears, or public.media_uses
--   with donor_avatar_donor_id IS NOT NULL, this migration is forward-only
--   (restoring the 5-way media_use_subject constraint would fail with 23514).
--   Before any donor avatar custody row is written, rolling back requires
--   dropping the 6 new functions, restoring the 10 replaced functions from
--   20261129070000 / 20261130010100 / 20261202011100 / 20261204010000 /
--   20270108010000 / 20270113010000 / 20270128010000, deleting the 45
--   field_policies rows, dropping donor_avatar_donor_id from public.media_uses
--   with the 5-way media_use_subject restored, dropping
--   public.donor_avatar_clears, and dropping public.donor_avatar_uploads.
--
-- Read-only completion check:
-- Check begins
--   SELECT to_regclass('public.donor_avatar_uploads') IS NOT NULL
--      AND to_regclass('public.donor_avatar_clears') IS NOT NULL
--      AND EXISTS (
--        SELECT 1 FROM information_schema.columns
--         WHERE table_schema = 'public'
--           AND table_name = 'media_uses'
--           AND column_name = 'donor_avatar_donor_id'
--      )
--      AND to_regprocedure('public.start_donor_avatar_upload(uuid,bigint,text)') IS NOT NULL
--      AND to_regprocedure('public.admit_donor_avatar_finalize(uuid,uuid)') IS NOT NULL
--      AND to_regprocedure('public.set_donor_avatar(uuid,uuid)') IS NOT NULL
--      AND to_regprocedure('public.start_backfill_donor_avatar(uuid,uuid,uuid,bigint,text)') IS NOT NULL
--      AND to_regprocedure('public.attach_backfilled_donor_avatar(uuid,uuid,uuid,uuid,text)') IS NOT NULL
--      AND to_regprocedure('public.discard_backfilled_donor_avatar(uuid,uuid,uuid,uuid)') IS NOT NULL
--      AS committed;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.media_uses IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_assets IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donors IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.field_policies IN ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'media_purge_2a_donor_avatars_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this migration needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Retry the migration.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

-- 1. Donor avatar custody table.
CREATE TABLE public.donor_avatar_uploads (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  asset_id UUID NOT NULL,
  donor_id UUID NOT NULL,
  user_id UUID NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  attached_at TIMESTAMPTZ,
  detached_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT donor_avatar_uploads_pkey PRIMARY KEY (tenant_id, asset_id),
  CONSTRAINT donor_avatar_uploads_asset_fkey
    FOREIGN KEY (tenant_id, asset_id)
    REFERENCES public.media_assets (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT donor_avatar_uploads_donor_fkey
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT donor_avatar_uploads_current_attached_chk
    CHECK (NOT is_current OR (attached_at IS NOT NULL AND detached_at IS NULL))
);

CREATE UNIQUE INDEX donor_avatar_uploads_current_donor_uidx
  ON public.donor_avatar_uploads (tenant_id, donor_id, user_id)
  WHERE is_current;

CREATE UNIQUE INDEX donor_avatar_uploads_current_user_uidx
  ON public.donor_avatar_uploads (tenant_id, user_id)
  WHERE is_current;

CREATE INDEX donor_avatar_uploads_owner_idx
  ON public.donor_avatar_uploads (tenant_id, user_id, created_at DESC);

ALTER TABLE public.donor_avatar_uploads OWNER TO postgres;
ALTER TABLE public.donor_avatar_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donor_avatar_uploads FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE public.donor_avatar_uploads IS
  'AL-2678 (Media Purge PR 2a): custody record binding a donor avatar media asset to its tenant, donor record, and owning login. Excluded from CMS/Web Studio; served owner-only.';

REVOKE ALL ON TABLE public.donor_avatar_uploads FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.donor_avatar_uploads TO authenticated;
GRANT SELECT ON TABLE public.donor_avatar_uploads TO tenant_guard;
GRANT SELECT ON TABLE public.donor_avatar_uploads TO service_role;

CREATE POLICY donor_avatar_uploads_staff_read
  ON public.donor_avatar_uploads
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.donor_avatar_uploads
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE TABLE public.donor_avatar_clears (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  donor_id UUID NOT NULL,
  user_id UUID NOT NULL,
  cleared_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT donor_avatar_clears_pkey PRIMARY KEY (tenant_id, donor_id, user_id),
  CONSTRAINT donor_avatar_clears_donor_fkey
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX donor_avatar_clears_owner_idx
  ON public.donor_avatar_clears (tenant_id, user_id);

ALTER TABLE public.donor_avatar_clears OWNER TO postgres;
ALTER TABLE public.donor_avatar_clears ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donor_avatar_clears FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE public.donor_avatar_clears IS
  'AL-2678 (Media Purge PR 2a): tenant-scoped explicit donor avatar clear marker suppressing global profiles.avatar_url legacy fallback in the cleared tenant without affecting other tenants. Written exclusively by postgres-owned SECURITY DEFINER RPCs; SELECT granted to service_role only.';

REVOKE ALL ON TABLE public.donor_avatar_clears FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE public.donor_avatar_clears TO service_role;

CREATE POLICY tenant_guard_isolation
  ON public.donor_avatar_clears
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

-- 2. Typed donor avatar uses on public.media_uses.
ALTER TABLE public.media_uses
  ADD COLUMN donor_avatar_donor_id UUID,
  ADD CONSTRAINT media_uses_donor_avatar_fkey
    FOREIGN KEY (tenant_id, donor_avatar_donor_id)
    REFERENCES public.donors (tenant_id, id) ON DELETE RESTRICT,
  DROP CONSTRAINT media_use_subject,
  ADD CONSTRAINT media_use_subject CHECK (
    (post_id IS NOT NULL) = (content_version IS NOT NULL)
    AND pg_catalog.num_nonnulls(
      post_id,
      profile_revision_id,
      release_id,
      care_activity_id,
      care_private_note_id,
      donor_avatar_donor_id
    ) = 1
  );

CREATE UNIQUE INDEX media_uses_donor_avatar_once
  ON public.media_uses (tenant_id, donor_avatar_donor_id, asset_id)
  WHERE donor_avatar_donor_id IS NOT NULL;

CREATE INDEX media_uses_donor_avatar_idx
  ON public.media_uses (tenant_id, donor_avatar_donor_id)
  WHERE donor_avatar_donor_id IS NOT NULL;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT
  fields.record_type,
  fields.field_key,
  surface,
  surface = 'mission_control',
  false,
  false,
  fields.category::public.field_sensitivity_category
FROM (
  VALUES
    ('donor_avatar_uploads', 'tenant_id', 'internal'),
    ('donor_avatar_uploads', 'asset_id', 'internal'),
    ('donor_avatar_uploads', 'donor_id', 'internal'),
    ('donor_avatar_uploads', 'user_id', 'security'),
    ('donor_avatar_uploads', 'is_current', 'internal'),
    ('donor_avatar_uploads', 'attached_at', 'security'),
    ('donor_avatar_uploads', 'detached_at', 'internal'),
    ('donor_avatar_uploads', 'created_at', 'internal'),
    ('media_uses', 'donor_avatar_donor_id', 'internal')
) AS fields (record_type, field_key, category)
CROSS JOIN pg_catalog.unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS surface;

-- 3. Typed live-use and PR 1 unknown-use guards.
CREATE OR REPLACE FUNCTION private.media_asset_has_live_use(p_tenant_id UUID, p_asset_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.media_uses AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.asset_id = p_asset_id
       AND (
         u.care_activity_id IS NOT NULL
         OR u.care_private_note_id IS NOT NULL
         OR (u.post_id IS NOT NULL AND EXISTS (
           SELECT 1
             FROM public.posts AS p
            WHERE p.tenant_id = u.tenant_id
              AND p.id = u.post_id
              AND p.status = 'published'
              AND p.review_state = 'approved'
              AND p.content_version = u.content_version
         ))
         OR (u.profile_revision_id IS NOT NULL AND EXISTS (
           SELECT 1
             FROM public.ministry_profile_revisions AS r
            WHERE r.tenant_id = u.tenant_id
              AND r.id = u.profile_revision_id
              AND r.review_state = 'approved'
              AND NOT r.safety_withdrawn
         ))
         OR (u.release_id IS NOT NULL AND EXISTS (
           SELECT 1
             FROM public.site_release_heads AS h
            WHERE h.tenant_id = u.tenant_id
              AND h.release_id = u.release_id
              AND h.status = 'live'
         ))
         OR (u.donor_avatar_donor_id IS NOT NULL AND EXISTS (
           SELECT 1
             FROM public.donor_avatar_uploads AS da
            WHERE da.tenant_id = u.tenant_id
              AND da.asset_id = u.asset_id
              AND da.donor_id = u.donor_avatar_donor_id
              AND da.is_current
         ))
       )
  );
$$;

ALTER FUNCTION private.media_asset_has_live_use(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.media_asset_has_live_use(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.media_asset_has_live_use(UUID, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.media_asset_has_live_or_unknown_use(
  p_tenant_id UUID,
  p_asset_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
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
$$;

ALTER FUNCTION private.media_asset_has_live_or_unknown_use(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.media_asset_has_live_or_unknown_use(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- 4. Owner-only read boundary for donor avatars and staff CMS read exclusion.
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
$$;

ALTER FUNCTION authz.media_asset_candidates(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.media_asset_candidates(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.media_asset_candidates(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.resolve_staff_media_access(p_asset_id UUID)
RETURNS TABLE (
  tenant_id UUID,
  assignment_id UUID
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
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
$$;

COMMENT ON FUNCTION public.resolve_staff_media_access(UUID) IS
  'Silent staff admission lookup for /api/media/[assetId] (AL-2679, WP6 part 1, ruling W6-R4). Returns (tenant_id, assignment_id) for a ready Web Studio asset in an active tenant when the signed-in caller holds a live staff assignment with web_studio.edit; returns zero rows otherwise. Excludes ministry uploads (AL-2680) and donor avatars (AL-2678). EXECUTE for authenticated only.';

ALTER FUNCTION public.resolve_staff_media_access(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resolve_staff_media_access(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_staff_media_access(UUID) TO authenticated;

-- 5. Comment-author SQL: stop returning a donor's photo to another reader.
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
           WHEN cm.user_id = (SELECT auth.uid()) THEN COALESCE(
             (
               SELECT '/api/media/' || da.asset_id::TEXT
                 FROM public.donor_avatar_uploads AS da
                WHERE da.tenant_id = cm.tenant_id
                  AND da.user_id = cm.user_id
                  AND da.is_current
                LIMIT 1
             ),
             CASE
               WHEN EXISTS (
                 SELECT 1
                   FROM public.donor_avatar_clears AS dc
                  WHERE dc.tenant_id = cm.tenant_id
                    AND dc.user_id = cm.user_id
               ) THEN NULL
               WHEN cm.profile_avatar_url ~* '^/(?:(?:admin|missionary)/)?api/media/[0-9a-f-]{36}' THEN NULL
               ELSE cm.profile_avatar_url
             END
           )
           WHEN lp.is_donor
             OR EXISTS (
               SELECT 1
                 FROM public.donor_avatar_uploads AS da
                WHERE da.tenant_id = cm.tenant_id
                  AND da.user_id = cm.user_id
                  AND da.is_current
             )
             OR cm.profile_avatar_url ~* '^/(?:(?:admin|missionary)/)?api/media/[0-9a-f-]{36}'
           THEN NULL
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
             END AS ta_sole_party_alias,
             (
               EXISTS (
                 SELECT 1
                   FROM authz.memberships AS dm
                  WHERE dm.tenant_id = cm.tenant_id
                    AND dm.user_id = cm.user_id
                    AND dm.role = 'donor'::authz.membership_role
               )
               OR EXISTS (
                 SELECT 1
                   FROM public.donors AS dd
                  WHERE dd.tenant_id = cm.tenant_id
                    AND (
                      dd.profile_id = cm.profile_id
                      OR dd.party_id IN (
                        SELECT al2.party_id
                          FROM public.account_links AS al2
                         WHERE al2.tenant_id = cm.tenant_id
                           AND al2.user_id = cm.user_id
                      )
                    )
               )
             ) AS is_donor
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

ALTER FUNCTION authz.post_comment_author_names(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.post_comment_author_names(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.post_comment_author_names(UUID) TO authenticated;

-- 6. Signup trigger: ignore client-supplied avatar_url metadata.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE PARALLEL UNSAFE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_tenant UUID := COALESCE(
    (new.raw_app_meta_data->>'tenant_id')::uuid,
    '00000000-0000-0000-0000-000000000001'::uuid
  );
BEGIN
  INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, avatar_url, role, tenant_id)
  VALUES (
    new.id,
    new.id,
    new.email,
    new.raw_user_meta_data->>'first_name',
    new.raw_user_meta_data->>'last_name',
    COALESCE(
      new.raw_user_meta_data->>'full_name',
      TRIM(CONCAT(new.raw_user_meta_data->>'first_name', ' ', new.raw_user_meta_data->>'last_name'))
    ),
    NULL,
    'donor',
    v_tenant
  );

  RETURN new;
END;
$function$;

ALTER FUNCTION public.handle_new_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated, service_role;

-- 7. Donor avatar custody commands (authenticated donor lane).
CREATE OR REPLACE FUNCTION public.start_donor_avatar_upload(
  p_tenant_id UUID,
  p_byte_size BIGINT,
  p_mime_type TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_donor_ids UUID[];
  v_donor_id UUID;
  v_asset_id UUID;
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'donor_avatar_upload: authentication and tenant are required'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_req_tenant_id IS DISTINCT FROM p_tenant_id
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'donor_avatar_upload: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'donor_avatar_upload: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.role = 'donor'::authz.membership_role
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_avatar_upload: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
    INTO v_donor_ids
    FROM public.account_links AS l
    JOIN public.donors AS d
      ON d.tenant_id = l.tenant_id
     AND d.party_id = l.party_id
   WHERE l.tenant_id = p_tenant_id
     AND l.user_id = v_user_id;

  IF pg_catalog.cardinality(v_donor_ids) <> 1 THEN
    RAISE EXCEPTION 'donor_avatar_upload: linked donor record required'
      USING ERRCODE = '42501';
  END IF;
  v_donor_id := v_donor_ids[1];

  IF p_byte_size IS NULL OR p_byte_size <= 0 OR p_byte_size > 15728640 THEN
    RAISE EXCEPTION 'donor_avatar_upload: declared byte size must be between 1 and 15728640 bytes'
      USING ERRCODE = '22023';
  END IF;
  IF p_mime_type IS NULL OR p_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'donor_avatar_upload: mime type must be image/jpeg, image/png, or image/webp'
      USING ERRCODE = '22023';
  END IF;

  v_asset_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.media_assets (
    id, tenant_id, status, declared_byte_size, declared_mime_type, created_by
  )
  VALUES (
    v_asset_id, p_tenant_id, 'uploading', p_byte_size, p_mime_type, v_user_id
  );

  INSERT INTO public.donor_avatar_uploads (
    tenant_id, asset_id, donor_id, user_id, is_current
  )
  VALUES (
    p_tenant_id, v_asset_id, v_donor_id, v_user_id, FALSE
  );

  RETURN pg_catalog.jsonb_build_object(
    'asset_id', v_asset_id,
    'tenant_id', p_tenant_id,
    'donor_id', v_donor_id,
    'status', 'uploading',
    'declared_byte_size', p_byte_size,
    'declared_mime_type', p_mime_type
  );
END;
$$;

ALTER FUNCTION public.start_donor_avatar_upload(UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_donor_avatar_upload(UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.start_donor_avatar_upload(UUID, BIGINT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admit_donor_avatar_finalize(
  p_tenant_id UUID,
  p_asset_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_donor_ids UUID[];
  v_donor_id UUID;
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL OR p_asset_id IS NULL THEN
    RAISE EXCEPTION 'donor_avatar_finalize: authentication, tenant, and asset are required'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_req_tenant_id IS DISTINCT FROM p_tenant_id
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'donor_avatar_finalize: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'donor_avatar_finalize: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.role = 'donor'::authz.membership_role
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_avatar_finalize: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
    INTO v_donor_ids
    FROM public.account_links AS l
    JOIN public.donors AS d
      ON d.tenant_id = l.tenant_id
     AND d.party_id = l.party_id
   WHERE l.tenant_id = p_tenant_id
     AND l.user_id = v_user_id;

  IF pg_catalog.cardinality(v_donor_ids) <> 1 THEN
    RAISE EXCEPTION 'donor_avatar_finalize: linked donor record required'
      USING ERRCODE = '42501';
  END IF;
  v_donor_id := v_donor_ids[1];

  PERFORM 1
     FROM public.donor_avatar_uploads AS da
     JOIN public.media_assets AS asset
       ON asset.tenant_id = da.tenant_id
      AND asset.id = da.asset_id
      AND asset.status IN ('uploading', 'ready')
    WHERE da.tenant_id = p_tenant_id
      AND da.asset_id = p_asset_id
      AND da.donor_id = v_donor_id
      AND da.user_id = v_user_id
      FOR SHARE OF asset;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_avatar_finalize: the upload is not the caller''s own'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

ALTER FUNCTION public.admit_donor_avatar_finalize(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admit_donor_avatar_finalize(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.admit_donor_avatar_finalize(UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_donor_avatar(
  p_tenant_id UUID,
  p_asset_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_donor_ids UUID[];
  v_donor_id UUID;
  v_profile_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_purge_after TIMESTAMPTZ := v_now + INTERVAL '35 days';
  v_avatar_url TEXT;
  v_retired_asset_ids UUID[];
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'set_donor_avatar: authentication and tenant are required'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_req_tenant_id IS DISTINCT FROM p_tenant_id
     OR v_role IS DISTINCT FROM 'donor'::authz.membership_role THEN
    RAISE EXCEPTION 'set_donor_avatar: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'set_donor_avatar: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.role = 'donor'::authz.membership_role
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'set_donor_avatar: active donor assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(d.id ORDER BY d.id), '{}'::UUID[])
    INTO v_donor_ids
    FROM public.account_links AS l
    JOIN public.donors AS d
      ON d.tenant_id = l.tenant_id
     AND d.party_id = l.party_id
   WHERE l.tenant_id = p_tenant_id
     AND l.user_id = v_user_id;

  IF pg_catalog.cardinality(v_donor_ids) <> 1 THEN
    RAISE EXCEPTION 'set_donor_avatar: linked donor record required'
      USING ERRCODE = '42501';
  END IF;
  v_donor_id := v_donor_ids[1];

  PERFORM 1
     FROM public.donors AS d
    WHERE d.tenant_id = p_tenant_id
      AND d.id = v_donor_id
      FOR UPDATE;

  SELECT p.id
    INTO v_profile_id
    FROM public.profiles AS p
   WHERE p.user_id = v_user_id OR p.id = v_user_id
   ORDER BY (p.user_id IS NOT DISTINCT FROM v_user_id) DESC
   LIMIT 1
     FOR UPDATE;

  PERFORM a.id
     FROM public.media_assets AS a
    WHERE a.tenant_id = p_tenant_id
      AND a.id IN (
        SELECT da.asset_id
          FROM public.donor_avatar_uploads AS da
         WHERE da.tenant_id = p_tenant_id
           AND da.donor_id = v_donor_id
           AND da.user_id = v_user_id
      )
    ORDER BY a.id
      FOR UPDATE;

  IF p_asset_id IS NOT NULL THEN
    PERFORM 1
       FROM public.donor_avatar_uploads AS da
       JOIN public.media_assets AS a
         ON a.tenant_id = da.tenant_id
        AND a.id = da.asset_id
      WHERE da.tenant_id = p_tenant_id
        AND da.asset_id = p_asset_id
        AND da.donor_id = v_donor_id
        AND da.user_id = v_user_id
        AND a.status IN ('ready')
        AND a.purged_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'set_donor_avatar: avatar asset is not a ready upload owned by this donor'
        USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.media_uses (
      tenant_id, asset_id, donor_avatar_donor_id, created_by
    )
    VALUES (
      p_tenant_id, p_asset_id, v_donor_id, v_user_id
    )
    ON CONFLICT (tenant_id, donor_avatar_donor_id, asset_id)
      WHERE donor_avatar_donor_id IS NOT NULL
      DO NOTHING;

    DELETE FROM public.donor_avatar_clears AS dc
     WHERE dc.tenant_id = p_tenant_id
       AND dc.donor_id = v_donor_id
       AND dc.user_id = v_user_id;

    WITH retired AS (
      UPDATE public.donor_avatar_uploads AS da
         SET is_current = FALSE,
             detached_at = COALESCE(da.detached_at, v_now)
       WHERE da.tenant_id = p_tenant_id
         AND da.donor_id = v_donor_id
         AND da.user_id = v_user_id
         AND da.asset_id <> p_asset_id
         AND da.is_current
      RETURNING da.asset_id
    )
    SELECT COALESCE(pg_catalog.array_agg(asset_id), '{}'::UUID[])
      INTO v_retired_asset_ids
      FROM retired;

    UPDATE public.donor_avatar_uploads AS da
       SET is_current = TRUE,
           attached_at = COALESCE(da.attached_at, v_now),
           detached_at = NULL
     WHERE da.tenant_id = p_tenant_id
       AND da.asset_id = p_asset_id;

    IF pg_catalog.cardinality(v_retired_asset_ids) > 0 THEN
      UPDATE public.media_assets AS a
         SET status = 'deleted',
             deleted_at = COALESCE(a.deleted_at, v_now),
             purge_after = COALESCE(a.purge_after, v_purge_after),
             updated_at = v_now
       WHERE a.tenant_id = p_tenant_id
         AND a.status IN ('ready')
         AND a.id = ANY(v_retired_asset_ids)
         AND NOT private.media_asset_has_live_use(a.tenant_id, a.id);
    END IF;

    v_avatar_url := '/api/media/' || p_asset_id::TEXT;
  ELSE
    INSERT INTO public.donor_avatar_clears (
      tenant_id, donor_id, user_id, cleared_at
    )
    VALUES (
      p_tenant_id, v_donor_id, v_user_id, v_now
    )
    ON CONFLICT (tenant_id, donor_id, user_id)
    DO UPDATE SET cleared_at = EXCLUDED.cleared_at;

    WITH retired AS (
      UPDATE public.donor_avatar_uploads AS da
         SET is_current = FALSE,
             detached_at = COALESCE(da.detached_at, v_now)
       WHERE da.tenant_id = p_tenant_id
         AND da.donor_id = v_donor_id
         AND da.user_id = v_user_id
         AND da.is_current
      RETURNING da.asset_id
    )
    SELECT COALESCE(pg_catalog.array_agg(asset_id), '{}'::UUID[])
      INTO v_retired_asset_ids
      FROM retired;

    IF pg_catalog.cardinality(v_retired_asset_ids) > 0 THEN
      UPDATE public.media_assets AS a
         SET status = 'deleted',
             deleted_at = COALESCE(a.deleted_at, v_now),
             purge_after = COALESCE(a.purge_after, v_purge_after),
             updated_at = v_now
       WHERE a.tenant_id = p_tenant_id
         AND a.status IN ('ready')
         AND a.id = ANY(v_retired_asset_ids)
         AND NOT private.media_asset_has_live_use(a.tenant_id, a.id);
    END IF;

    v_avatar_url := NULL;
  END IF;

  UPDATE public.donors AS d
     SET avatar_url = CASE
           WHEN v_avatar_url IS NOT NULL THEN v_avatar_url
           WHEN EXISTS (
             SELECT 1
               FROM public.donor_avatar_uploads AS other_da
              WHERE other_da.tenant_id = p_tenant_id
                AND other_da.donor_id = v_donor_id
                AND other_da.user_id <> v_user_id
                AND other_da.is_current
                AND d.avatar_url = '/api/media/' || other_da.asset_id::TEXT
           ) THEN d.avatar_url
           ELSE NULL
         END,
         updated_at = v_now
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_donor_id;

  IF v_profile_id IS NOT NULL THEN
    UPDATE public.profiles AS p
       SET avatar_url = NULL,
           updated_at = v_now
     WHERE p.id = v_profile_id
       AND p.avatar_url IS NOT NULL
       AND (
         (
           p.avatar_url ~* '/storage/v1/object/public/profiles/'
           AND NOT EXISTS (
             SELECT 1
               FROM public.account_links AS other_link
               JOIN public.donors AS other_donor
                 ON other_donor.tenant_id = other_link.tenant_id
                AND other_donor.party_id = other_link.party_id
              WHERE other_link.user_id = v_user_id
                AND (other_donor.tenant_id <> p_tenant_id OR other_donor.id <> v_donor_id)
                AND (
                  other_donor.avatar_url = p.avatar_url
                  OR (
                    NULLIF(other_donor.avatar_url, '') IS NULL
                    AND NOT EXISTS (
                      SELECT 1
                        FROM public.donor_avatar_uploads AS other_da
                       WHERE other_da.tenant_id = other_donor.tenant_id
                         AND other_da.donor_id = other_donor.id
                         AND other_da.user_id = v_user_id
                         AND other_da.is_current
                    )
                    AND NOT EXISTS (
                      SELECT 1
                        FROM public.donor_avatar_clears AS other_dc
                       WHERE other_dc.tenant_id = other_donor.tenant_id
                         AND other_dc.donor_id = other_donor.id
                         AND other_dc.user_id = v_user_id
                    )
                  )
                )
           )
         )
         OR EXISTS (
           SELECT 1
             FROM public.donor_avatar_uploads AS da
            WHERE da.tenant_id = p_tenant_id
              AND da.donor_id = v_donor_id
              AND da.user_id = v_user_id
              AND p.avatar_url = '/api/media/' || da.asset_id::TEXT
         )
       );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', p_tenant_id,
    'donor_id', v_donor_id,
    'asset_id', p_asset_id,
    'avatar_url', v_avatar_url
  );
END;
$$;

ALTER FUNCTION public.set_donor_avatar(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_donor_avatar(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.set_donor_avatar(UUID, UUID) TO authenticated;

-- 8. Verified legacy backfill helpers (service_role only).
CREATE OR REPLACE FUNCTION public.start_backfill_donor_avatar(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_user_id UUID,
  p_byte_size BIGINT,
  p_mime_type TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_asset_id UUID;
BEGIN
  IF p_tenant_id IS NULL OR p_donor_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'start_backfill_donor_avatar: tenant, donor, and user are required'
      USING ERRCODE = '22004';
  END IF;
  IF p_byte_size IS NULL OR p_byte_size <= 0 OR p_byte_size > 15728640 THEN
    RAISE EXCEPTION 'start_backfill_donor_avatar: invalid byte size'
      USING ERRCODE = '22023';
  END IF;
  IF p_mime_type IS NULL OR p_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'start_backfill_donor_avatar: invalid mime type'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.tenants AS t
     JOIN public.donors AS d
       ON d.tenant_id = t.id
      AND d.id = p_donor_id
     JOIN public.account_links AS l
       ON l.tenant_id = d.tenant_id
      AND l.party_id = d.party_id
      AND l.user_id = p_user_id
    WHERE t.id = p_tenant_id
      AND t.status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'start_backfill_donor_avatar: verified donor ownership not found'
      USING ERRCODE = '42501';
  END IF;

  v_asset_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.media_assets (
    id, tenant_id, status, declared_byte_size, declared_mime_type, created_by
  )
  VALUES (
    v_asset_id, p_tenant_id, 'uploading', p_byte_size, p_mime_type, p_user_id
  );

  INSERT INTO public.donor_avatar_uploads (
    tenant_id, asset_id, donor_id, user_id, is_current
  )
  VALUES (
    p_tenant_id, v_asset_id, p_donor_id, p_user_id, FALSE
  );

  RETURN pg_catalog.jsonb_build_object(
    'asset_id', v_asset_id,
    'tenant_id', p_tenant_id,
    'donor_id', p_donor_id
  );
END;
$$;

ALTER FUNCTION public.start_backfill_donor_avatar(UUID, UUID, UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_backfill_donor_avatar(UUID, UUID, UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.start_backfill_donor_avatar(UUID, UUID, UUID, BIGINT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.attach_backfilled_donor_avatar(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_user_id UUID,
  p_asset_id UUID,
  p_expected_legacy_url TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_donor_avatar TEXT;
  v_profile_id UUID;
  v_profile_avatar TEXT;
  v_avatar_url TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_donor_id IS NULL OR p_user_id IS NULL OR p_asset_id IS NULL OR p_expected_legacy_url IS NULL THEN
    RAISE EXCEPTION 'attach_backfilled_donor_avatar: required arguments missing'
      USING ERRCODE = '22004';
  END IF;

  SELECT d.avatar_url
    INTO v_donor_avatar
    FROM public.tenants AS t
    JOIN public.donors AS d
      ON d.tenant_id = t.id
     AND d.id = p_donor_id
    JOIN public.account_links AS l
      ON l.tenant_id = d.tenant_id
     AND l.party_id = d.party_id
     AND l.user_id = p_user_id
   WHERE t.id = p_tenant_id
     AND t.status = 'active'
     FOR UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attach_backfilled_donor_avatar: verified donor ownership not found'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.id, p.avatar_url
    INTO v_profile_id, v_profile_avatar
    FROM public.profiles AS p
   WHERE p.user_id = p_user_id OR p.id = p_user_id
   ORDER BY (p.user_id IS NOT DISTINCT FROM p_user_id) DESC
   LIMIT 1
     FOR UPDATE;

  IF COALESCE(NULLIF(v_donor_avatar, ''), NULLIF(v_profile_avatar, '')) IS DISTINCT FROM p_expected_legacy_url
     OR EXISTS (
       SELECT 1
         FROM public.donor_avatar_uploads AS cur_da
        WHERE cur_da.tenant_id = p_tenant_id
          AND cur_da.donor_id = p_donor_id
          AND cur_da.user_id = p_user_id
          AND cur_da.is_current
     )
     OR EXISTS (
       SELECT 1
         FROM public.donor_avatar_clears AS dc
        WHERE dc.tenant_id = p_tenant_id
          AND dc.donor_id = p_donor_id
          AND dc.user_id = p_user_id
     ) THEN
    PERFORM 1
       FROM public.media_assets AS a
      WHERE a.tenant_id = p_tenant_id
        AND a.id = p_asset_id
        FOR UPDATE;

    UPDATE public.media_assets AS a
       SET status = 'deleted',
           deleted_at = COALESCE(a.deleted_at, v_now),
           purge_after = COALESCE(a.purge_after, v_now + INTERVAL '35 days'),
           updated_at = v_now
     WHERE a.tenant_id = p_tenant_id
       AND a.id = p_asset_id
       AND a.status = 'ready'
       AND EXISTS (
         SELECT 1
           FROM public.donor_avatar_uploads AS da
          WHERE da.tenant_id = a.tenant_id
            AND da.asset_id = a.id
            AND da.donor_id = p_donor_id
            AND da.user_id = p_user_id
            AND NOT da.is_current
       )
       AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id);

    UPDATE public.donor_avatar_uploads AS da
       SET detached_at = COALESCE(da.detached_at, v_now)
     WHERE da.tenant_id = p_tenant_id
       AND da.asset_id = p_asset_id
       AND da.donor_id = p_donor_id
       AND da.user_id = p_user_id
       AND NOT da.is_current;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'skipped_changed',
      'avatar_url', COALESCE(v_donor_avatar, v_profile_avatar)
    );
  END IF;

  PERFORM 1
     FROM public.donor_avatar_uploads AS da
     JOIN public.media_assets AS a
       ON a.tenant_id = da.tenant_id
      AND a.id = da.asset_id
    WHERE da.tenant_id = p_tenant_id
      AND da.asset_id = p_asset_id
      AND da.donor_id = p_donor_id
      AND da.user_id = p_user_id
      AND a.status = 'ready'
      AND a.purged_at IS NULL
      FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'attach_backfilled_donor_avatar: asset not ready or not owned'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.media_uses (
    tenant_id, asset_id, donor_avatar_donor_id, created_by
  )
  VALUES (
    p_tenant_id, p_asset_id, p_donor_id, p_user_id
  )
  ON CONFLICT (tenant_id, donor_avatar_donor_id, asset_id)
    WHERE donor_avatar_donor_id IS NOT NULL
    DO NOTHING;

  DELETE FROM public.donor_avatar_clears AS dc
   WHERE dc.tenant_id = p_tenant_id
     AND dc.donor_id = p_donor_id
     AND dc.user_id = p_user_id;

  UPDATE public.donor_avatar_uploads AS da
     SET is_current = FALSE,
         detached_at = COALESCE(da.detached_at, v_now)
   WHERE da.tenant_id = p_tenant_id
     AND da.donor_id = p_donor_id
     AND da.user_id = p_user_id
     AND da.asset_id <> p_asset_id
     AND da.is_current;

  UPDATE public.donor_avatar_uploads AS da
     SET is_current = TRUE,
         attached_at = COALESCE(da.attached_at, v_now),
         detached_at = NULL
   WHERE da.tenant_id = p_tenant_id
     AND da.asset_id = p_asset_id;

  v_avatar_url := '/api/media/' || p_asset_id::TEXT;

  IF v_donor_avatar = p_expected_legacy_url OR NULLIF(v_donor_avatar, '') IS NULL THEN
    UPDATE public.donors
       SET avatar_url = v_avatar_url,
           updated_at = v_now
     WHERE tenant_id = p_tenant_id
       AND id = p_donor_id;
  END IF;

  IF v_profile_id IS NOT NULL
     AND v_profile_avatar = p_expected_legacy_url
     AND NOT EXISTS (
       SELECT 1
         FROM public.account_links AS other_link
         JOIN public.donors AS other_donor
           ON other_donor.tenant_id = other_link.tenant_id
          AND other_donor.party_id = other_link.party_id
        WHERE other_link.user_id = p_user_id
          AND (other_donor.tenant_id <> p_tenant_id OR other_donor.id <> p_donor_id)
          AND (
            other_donor.avatar_url = p_expected_legacy_url
            OR (
              NULLIF(other_donor.avatar_url, '') IS NULL
              AND NOT EXISTS (
                SELECT 1
                  FROM public.donor_avatar_uploads AS other_da
                 WHERE other_da.tenant_id = other_donor.tenant_id
                   AND other_da.donor_id = other_donor.id
                   AND other_da.user_id = p_user_id
                   AND other_da.is_current
              )
              AND NOT EXISTS (
                SELECT 1
                  FROM public.donor_avatar_clears AS other_dc
                 WHERE other_dc.tenant_id = other_donor.tenant_id
                   AND other_dc.donor_id = other_donor.id
                   AND other_dc.user_id = p_user_id
              )
            )
          )
     ) THEN
    UPDATE public.profiles
       SET avatar_url = NULL,
           updated_at = v_now
     WHERE id = v_profile_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'migrated',
    'asset_id', p_asset_id,
    'avatar_url', v_avatar_url
  );
END;
$$;

ALTER FUNCTION public.attach_backfilled_donor_avatar(UUID, UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.attach_backfilled_donor_avatar(UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.attach_backfilled_donor_avatar(UUID, UUID, UUID, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.discard_backfilled_donor_avatar(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_user_id UUID,
  p_asset_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_discarded BOOLEAN := FALSE;
BEGIN
  IF p_tenant_id IS NULL OR p_donor_id IS NULL OR p_user_id IS NULL OR p_asset_id IS NULL THEN
    RAISE EXCEPTION 'discard_backfilled_donor_avatar: required arguments missing'
      USING ERRCODE = '22004';
  END IF;

  PERFORM 1
     FROM public.media_assets AS a
    WHERE a.tenant_id = p_tenant_id
      AND a.id = p_asset_id
      FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'unchanged',
      'asset_id', p_asset_id
    );
  END IF;

  UPDATE public.media_assets AS a
     SET status = 'deleted',
         deleted_at = COALESCE(a.deleted_at, v_now),
         purge_after = COALESCE(a.purge_after, v_now + INTERVAL '35 days'),
         updated_at = v_now
   WHERE a.tenant_id = p_tenant_id
     AND a.id = p_asset_id
     AND a.status = 'ready'
     AND EXISTS (
       SELECT 1
         FROM public.donor_avatar_uploads AS da
        WHERE da.tenant_id = a.tenant_id
          AND da.asset_id = a.id
          AND da.donor_id = p_donor_id
          AND da.user_id = p_user_id
          AND NOT da.is_current
     )
     AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id);

  v_discarded := FOUND;

  IF v_discarded THEN
    UPDATE public.donor_avatar_uploads AS da
       SET detached_at = COALESCE(da.detached_at, v_now)
     WHERE da.tenant_id = p_tenant_id
       AND da.asset_id = p_asset_id
       AND da.donor_id = p_donor_id
       AND da.user_id = p_user_id
       AND NOT da.is_current;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_discarded THEN 'discarded' ELSE 'unchanged' END,
    'asset_id', p_asset_id
  );
END;
$$;

ALTER FUNCTION public.discard_backfilled_donor_avatar(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.discard_backfilled_donor_avatar(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.discard_backfilled_donor_avatar(UUID, UUID, UUID, UUID) TO service_role;

-- 9. CMS exclusions in tenant_guard.contain_media_asset, delete_media_asset,
--    and fulfil_site_publish (replaced as their owner, tenant_guard).
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.contain_media_asset(
  p_tenant_id UUID,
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
  v_asset RECORD;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'web_studio.publish');

  IF p_asset_id IS NULL THEN
    RAISE EXCEPTION 'Asset ID is required' USING ERRCODE = '22004';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of at most 500 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.status, a.updated_at
    INTO v_asset
    FROM public.media_assets AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_asset_id
     AND a.care_purpose IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.donor_avatar_uploads AS da
        WHERE da.tenant_id = a.tenant_id AND da.asset_id = a.id
     )
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Media asset not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_asset.status = 'contained' THEN
    RETURN pg_catalog.jsonb_build_object(
      'asset_id', p_asset_id,
      'tenant_id', v_ctx.tenant_id,
      'status', 'contained',
      'contained_at', v_asset.updated_at,
      'already_contained', true
    );
  END IF;
  IF v_asset.status IS DISTINCT FROM 'ready' THEN
    RAISE EXCEPTION 'Only a ready media asset can be contained' USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.media_assets
     SET status = 'contained',
         updated_at = v_now
   WHERE tenant_id = v_ctx.tenant_id
     AND id = p_asset_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'media_asset.contained',
    'media_asset',
    p_asset_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'reason', v_reason,
      'contained_at', v_now
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'asset_id', p_asset_id,
    'tenant_id', v_ctx.tenant_id,
    'status', 'contained',
    'contained_at', v_now,
    'already_contained', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_media_asset(
  p_tenant_id UUID,
  p_asset_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_member_user_id UUID;
  v_member_tenant_id UUID;
  v_member_active BOOLEAN;
  v_member_revoked_at TIMESTAMPTZ;
  v_member_found BOOLEAN;
  v_asset_found BOOLEAN;
  v_now TIMESTAMPTZ;
  v_purge_after TIMESTAMPTZ;
  v_existing_id UUID;
  v_existing_status TEXT;
  v_existing_deleted_at TIMESTAMPTZ;
  v_existing_purge_after TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.edit');

  IF p_asset_id IS NULL THEN
    RAISE EXCEPTION 'media_delete: asset id is required'
      USING ERRCODE = '22004';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_member_user_id, v_member_tenant_id, v_member_active, v_member_revoked_at
    FROM authz.memberships AS m
   WHERE m.id = v_ctx.assignment_id
     AND m.tenant_id = v_ctx.tenant_id
     FOR SHARE;
  v_member_found := FOUND;

  SELECT a.id, a.status, a.deleted_at, a.purge_after
    INTO v_existing_id, v_existing_status, v_existing_deleted_at, v_existing_purge_after
    FROM public.media_assets AS a
   WHERE a.id = p_asset_id
     AND a.tenant_id = v_ctx.tenant_id
     AND a.care_purpose IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.ministry_media_uploads AS upload
        WHERE upload.tenant_id = a.tenant_id AND upload.asset_id = a.id
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.donor_avatar_uploads AS da
        WHERE da.tenant_id = a.tenant_id AND da.asset_id = a.id
     )
     FOR UPDATE;
  v_asset_found := FOUND;

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_member_found
     OR v_member_user_id IS DISTINCT FROM v_ctx.actor_id
     OR v_member_tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR NOT COALESCE(v_member_active, false)
     OR v_member_revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment is not a live assignment of the caller in this tenant'
      USING ERRCODE = '42501';
  END IF;

  IF NOT ('web_studio.edit' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_asset_found THEN
    RAISE EXCEPTION 'media_delete: media asset not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_existing_status = 'deleted' THEN
    RETURN pg_catalog.jsonb_build_object(
      'asset_id', v_existing_id,
      'tenant_id', v_ctx.tenant_id,
      'status', 'deleted',
      'deleted_at', v_existing_deleted_at,
      'purge_after', v_existing_purge_after,
      'already_deleted', true
    );
  END IF;

  IF private.media_asset_has_live_use(v_ctx.tenant_id, p_asset_id) THEN
    RAISE EXCEPTION 'media_delete: media asset is in live use'
      USING ERRCODE = '55006', HINT = 'media_in_live_use';
  END IF;

  v_now := pg_catalog.now();
  v_purge_after := v_now + INTERVAL '35 days';

  UPDATE public.media_assets AS a
     SET status = 'deleted',
         deleted_at = v_now,
         purge_after = v_purge_after,
         updated_at = v_now
   WHERE a.id = p_asset_id
     AND a.tenant_id = v_ctx.tenant_id;

  RETURN pg_catalog.jsonb_build_object(
    'asset_id', p_asset_id,
    'tenant_id', v_ctx.tenant_id,
    'status', 'deleted',
    'deleted_at', v_now,
    'purge_after', v_purge_after,
    'already_deleted', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.fulfil_site_publish(
  p_tenant_id UUID,
  p_intent_id UUID,
  p_page_doc_id UUID,
  p_page_version_id UUID,
  p_page_slug TEXT,
  p_page_body JSONB,
  p_page_media_asset_ids UUID[],
  p_page_referenced_worker_ids UUID[],
  p_page_referenced_fund_ids UUID[],
  p_navigation_doc_id UUID,
  p_navigation_updated_at TIMESTAMPTZ,
  p_navigation_body JSONB,
  p_content_digest TEXT,
  p_navigation_referenced_worker_ids UUID[] DEFAULT '{}'::UUID[],
  p_navigation_referenced_fund_ids UUID[] DEFAULT '{}'::UUID[],
  p_page_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_navigation_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_intent_peek RECORD;
  v_member RECORD;
  v_site_status TEXT;
  v_intent public.publish_intents%ROWTYPE;
  v_reach TEXT;
  v_path TEXT;
  v_page_body_links RECORD;
  v_page_ref_paths TEXT[];
  v_page_path_targets RECORD;
  v_worker_ids UUID[];
  v_fund_ids UUID[];
  v_clean_page_funds UUID[];
  v_checked_workers UUID[];
  v_nav_body_links RECORD;
  v_nav_ref_paths TEXT[];
  v_nav_path_targets RECORD;
  v_nav_worker_ids UUID[];
  v_nav_fund_ids UUID[];
  v_nav_clean_funds UUID[];
  v_nav_checked_workers UUID[];
  v_offending_fields TEXT[];
  v_clean_media UUID[];
  v_ready_media BIGINT;
  v_now TIMESTAMPTZ;
  v_nav_release_id UUID;
  v_page_release_id UUID;
  v_head RECORD;
  v_nav_rev BIGINT;
  v_page_rev BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_intent_id IS NULL THEN
    RAISE EXCEPTION 'Publish intent is required' USING ERRCODE = '22004';
  END IF;
  IF p_content_digest IS NULL OR (p_content_digest COLLATE "C") !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Valid SHA-256 content digest is required' USING ERRCODE = '22023';
  END IF;

  SELECT i.site_id, i.assignment_id, i.requested_by
    INTO v_intent_peek
    FROM public.publish_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_intent_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Publish intent not found' USING ERRCODE = 'P0002';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_member
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = v_intent_peek.assignment_id
     FOR SHARE;

  SELECT s.status
    INTO v_site_status
    FROM public.sites AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.id = v_intent_peek.site_id
     FOR SHARE;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('site_publish:' || v_intent_peek.site_id::TEXT, 0)
  );

  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;
  IF v_member.user_id IS DISTINCT FROM v_intent_peek.requested_by
     OR v_member.tenant_id IS DISTINCT FROM p_tenant_id
     OR v_member.is_active IS NOT TRUE
     OR v_member.revoked_at IS NOT NULL
     OR NOT ('web_studio.publish' = ANY (authz.assignment_capabilities(v_intent_peek.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: publishing assignment is no longer live or authorized'
      USING ERRCODE = '42501';
  END IF;
  IF v_site_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Site is not active' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_intent
    FROM public.publish_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.id = p_intent_id
     FOR UPDATE;

  IF v_intent.page_doc_id IS DISTINCT FROM p_page_doc_id
     OR v_intent.page_version_id IS DISTINCT FROM p_page_version_id
     OR v_intent.navigation_doc_id IS DISTINCT FROM p_navigation_doc_id
     OR v_intent.navigation_updated_at IS DISTINCT FROM p_navigation_updated_at THEN
    RAISE EXCEPTION 'Publish payload does not match intent pairs'
      USING ERRCODE = '22023', HINT = 'intent_pair_mismatch';
  END IF;

  IF v_intent.status = 'fulfilled' THEN
    IF v_intent.fulfil_digest = p_content_digest THEN
      SELECT
        pg_catalog.max(r.id::TEXT) FILTER (WHERE r.doc_kind = 'page')::UUID,
        pg_catalog.max(r.id::TEXT) FILTER (WHERE r.doc_kind = 'navigation')::UUID
        INTO v_page_release_id, v_nav_release_id
        FROM public.site_releases AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.intent_id = p_intent_id;
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(),
        'intent_id', p_intent_id,
        'site_id', v_intent.site_id,
        'page_release_id', v_page_release_id,
        'navigation_release_id', v_nav_release_id,
        'reach', v_intent.resolved_reach,
        'path', v_intent.page_path,
        'already_fulfilled', true
      );
    END IF;
    RAISE EXCEPTION 'Publish intent was already fulfilled with different content'
      USING ERRCODE = '22023', HINT = 'intent_already_fulfilled';
  END IF;

  v_now := pg_catalog.now();
  IF v_intent.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Publish intent has expired'
      USING ERRCODE = '22023', HINT = 'intent_expired';
  END IF;

  PERFORM p.id
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.id IN (
       SELECT m.party_id
         FROM public.missionaries AS m
        WHERE m.tenant_id = p_tenant_id
          AND m.party_id IS NOT NULL
     )
   ORDER BY p.id
     FOR SHARE;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('site_publish_screen:' || p_tenant_id::TEXT, 0)
  );

  IF v_intent.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Publish intent has expired'
      USING ERRCODE = '22023', HINT = 'intent_expired';
  END IF;

  IF v_intent.navigation_doc_id IS NOT NULL THEN
    IF p_navigation_body IS NULL OR pg_catalog.jsonb_typeof(p_navigation_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Serialized navigation body is required' USING ERRCODE = '22023';
    END IF;
    SELECT l.worker_ids, l.fund_ids, l.page_paths, l.unreadable_links
      INTO v_nav_body_links
      FROM private.extract_core_links_from_body(p_tenant_id, p_navigation_body) AS l;
    IF pg_catalog.cardinality(v_nav_body_links.unreadable_links) > 0 THEN
      RAISE EXCEPTION 'Cannot publish: the menu links to %, an address Web Studio cannot read. Write it as https://name.example/path, with no user name, empty port or encoded character in the name.',
        v_nav_body_links.unreadable_links[1]
        USING ERRCODE = '22023', HINT = 'link_unreadable';
    END IF;
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_nav_ref_paths
      FROM pg_catalog.unnest(
        COALESCE(v_intent.navigation_referenced_page_paths, '{}'::TEXT[])
        || COALESCE(p_navigation_referenced_page_paths, '{}'::TEXT[])
        || COALESCE(v_nav_body_links.page_paths, '{}'::TEXT[])
      ) AS u(p_item)
     WHERE p_item IS NOT NULL AND pg_catalog.btrim(p_item) <> '';
    SELECT t.worker_ids, t.fund_ids
      INTO v_nav_path_targets
      FROM private.resolve_referenced_page_targets(p_tenant_id, v_intent.site_id, v_intent.locale, v_nav_ref_paths) AS t;
    v_nav_worker_ids := COALESCE(v_intent.navigation_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(p_navigation_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_nav_body_links.worker_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.worker_ids, '{}'::UUID[]);
    v_nav_fund_ids := COALESCE(v_intent.navigation_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(p_navigation_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_nav_body_links.fund_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.fund_ids, '{}'::UUID[]);
  ELSE
    v_nav_ref_paths := '{}'::TEXT[];
    v_nav_worker_ids := '{}'::UUID[];
    v_nav_fund_ids := '{}'::UUID[];
  END IF;

  IF v_intent.page_doc_id IS NOT NULL THEN
    v_reach := v_intent.resolved_reach;

    v_path := private.normalize_site_page_path(p_page_slug);
    IF v_path IS NULL OR v_path IS DISTINCT FROM v_intent.page_path THEN
      RAISE EXCEPTION 'Page address is invalid, altered, or reserved'
        USING ERRCODE = '22023', HINT = 'invalid_page_path';
    END IF;

    IF p_page_body IS NULL OR pg_catalog.jsonb_typeof(p_page_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Serialized page body is required' USING ERRCODE = '22023';
    END IF;

    SELECT l.worker_ids, l.fund_ids, l.page_paths, l.unreadable_links
      INTO v_page_body_links
      FROM private.extract_core_links_from_body(p_tenant_id, p_page_body) AS l;
    IF pg_catalog.cardinality(v_page_body_links.unreadable_links) > 0 THEN
      RAISE EXCEPTION 'Cannot publish: the page links to %, an address Web Studio cannot read. Write it as https://name.example/path, with no user name, empty port or encoded character in the name.',
        v_page_body_links.unreadable_links[1]
        USING ERRCODE = '22023', HINT = 'link_unreadable';
    END IF;
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_page_ref_paths
      FROM pg_catalog.unnest(
        COALESCE(v_intent.referenced_page_paths, '{}'::TEXT[])
        || COALESCE(p_page_referenced_page_paths, '{}'::TEXT[])
        || COALESCE(v_page_body_links.page_paths, '{}'::TEXT[])
      ) AS u(p_item)
     WHERE p_item IS NOT NULL
       AND pg_catalog.btrim(p_item) <> ''
       AND pg_catalog.lower(pg_catalog.btrim(p_item)) <> v_path;
    SELECT t.worker_ids, t.fund_ids
      INTO v_page_path_targets
      FROM private.resolve_referenced_page_targets(p_tenant_id, v_intent.site_id, v_intent.locale, v_page_ref_paths) AS t;

    v_worker_ids := COALESCE(v_intent.referenced_worker_ids, '{}'::UUID[])
      || COALESCE(p_page_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_page_body_links.worker_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.worker_ids, '{}'::UUID[]);
    IF v_intent.ministry_assignment_id IS NOT NULL THEN
      v_worker_ids := v_worker_ids || v_intent.ministry_assignment_id;
    END IF;
    v_fund_ids := COALESCE(v_intent.referenced_fund_ids, '{}'::UUID[])
      || COALESCE(p_page_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_page_body_links.fund_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.fund_ids, '{}'::UUID[]);
    IF v_intent.fund_id IS NOT NULL THEN
      v_fund_ids := v_fund_ids || v_intent.fund_id;
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_clean_page_funds
      FROM pg_catalog.unnest(v_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    IF v_intent.navigation_doc_id IS NOT NULL AND v_path = ANY (v_nav_ref_paths) THEN
      IF v_intent.ministry_assignment_id IS NOT NULL THEN
        v_nav_worker_ids := v_nav_worker_ids || v_intent.ministry_assignment_id;
      END IF;
      IF v_intent.fund_id IS NOT NULL THEN
        v_nav_fund_ids := v_nav_fund_ids || v_intent.fund_id;
      END IF;
    END IF;

    IF v_intent.navigation_doc_id IS NOT NULL THEN
      PERFORM p.id
        FROM public.parties AS p
       WHERE p.tenant_id = p_tenant_id
         AND p.id IN (
           SELECT m.party_id
             FROM public.missionaries AS m
            WHERE m.tenant_id = p_tenant_id
              AND m.party_id IS NOT NULL
              AND (
                m.id = ANY (v_worker_ids || v_nav_worker_ids)
                OR m.id IN (
                  SELECT f.missionary_id
                    FROM public.funds AS f
                   WHERE f.tenant_id = p_tenant_id
                     AND f.id = ANY (v_clean_page_funds || v_nav_fund_ids)
                     AND f.missionary_id IS NOT NULL
                )
              )
         )
       ORDER BY p.id
         FOR SHARE;
    END IF;

    v_checked_workers := private.check_publish_worker_safety(
      p_tenant_id,
      v_worker_ids,
      v_clean_page_funds,
      v_reach
    );

    IF EXISTS (
         SELECT 1
           FROM public.missionaries AS m
           JOIN public.parties AS p
             ON p.tenant_id = m.tenant_id
            AND p.id = m.party_id
          WHERE m.tenant_id = p_tenant_id
            AND p.security_level IN ('restricted', 'high_risk')
            AND (
              m.id = v_intent.ministry_assignment_id
              OR m.id IN (
                SELECT f.missionary_id
                  FROM public.funds AS f
                 WHERE f.tenant_id = p_tenant_id
                   AND f.id = v_intent.fund_id
              )
            )
       )
       AND EXISTS (
         SELECT 1
           FROM public.site_release_heads AS h
           JOIN public.site_releases AS r
             ON r.tenant_id = h.tenant_id
            AND r.id = h.release_id
          WHERE h.tenant_id = p_tenant_id
            AND h.site_id = v_intent.site_id
            AND h.locale = v_intent.locale
            AND h.status = 'live'
            AND r.reach = 'listed'
            AND NOT (h.doc_kind = 'page' AND h.doc_id = v_intent.page_doc_id)
            AND NOT (h.doc_kind = 'navigation' AND h.doc_id IS NOT DISTINCT FROM v_intent.navigation_doc_id)
            AND (
              v_path = ANY (r.referenced_page_paths)
              OR EXISTS (
                SELECT 1
                  FROM private.extract_core_links_from_body(h.tenant_id, r.body) AS l
                 WHERE v_path = ANY (l.page_paths)
              )
            )
       ) THEN
      RAISE EXCEPTION 'A live listed page or navigation already links to this address; update or withdraw it before publishing a restricted worker here'
        USING ERRCODE = '42501', HINT = 'worker_listed_restricted';
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT a_id ORDER BY a_id), '{}'::UUID[])
      INTO v_clean_media
      FROM pg_catalog.unnest(COALESCE(p_page_media_asset_ids, '{}'::UUID[])) AS u(a_id)
     WHERE a_id IS NOT NULL;

    IF pg_catalog.cardinality(v_clean_media) > 0 THEN
      SELECT pg_catalog.count(*)
        INTO v_ready_media
        FROM (
          SELECT a.id
            FROM public.media_assets AS a
           WHERE a.tenant_id = p_tenant_id
             AND a.id = ANY (v_clean_media)
             AND a.care_purpose IS NULL
             AND a.status = 'ready'
             AND NOT EXISTS (
               SELECT 1
                 FROM public.ministry_media_uploads AS u
                WHERE u.tenant_id = a.tenant_id
                  AND u.asset_id = a.id
             )
             AND NOT EXISTS (
               SELECT 1
                 FROM public.donor_avatar_uploads AS da
                WHERE da.tenant_id = a.tenant_id
                  AND da.asset_id = a.id
             )
           ORDER BY a.id
             FOR SHARE
        ) AS checked_media;
      IF v_ready_media <> pg_catalog.cardinality(v_clean_media) THEN
        RAISE EXCEPTION 'Referenced media asset is missing, foreign, or unavailable'
          USING ERRCODE = '42501', HINT = 'media_asset_unavailable';
      END IF;
    END IF;
  ELSE
    v_reach := 'listed';
    v_path := NULL;
    v_checked_workers := '{}'::UUID[];
    v_clean_page_funds := '{}'::UUID[];
    v_page_ref_paths := '{}'::TEXT[];
    v_clean_media := '{}'::UUID[];
  END IF;

  IF v_intent.navigation_doc_id IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_nav_clean_funds
      FROM pg_catalog.unnest(v_nav_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    v_nav_checked_workers := private.check_publish_worker_safety(
      p_tenant_id,
      v_nav_worker_ids,
      v_nav_clean_funds,
      'listed'
    );
  ELSE
    v_nav_checked_workers := '{}'::UUID[];
    v_nav_clean_funds := '{}'::UUID[];
  END IF;

  v_offending_fields := private.screen_publish_withheld_names(
    p_tenant_id,
    CASE WHEN v_intent.page_doc_id IS NOT NULL THEN p_page_slug ELSE NULL END,
    CASE WHEN v_intent.page_doc_id IS NOT NULL THEN p_page_body ELSE NULL END,
    CASE WHEN v_intent.navigation_doc_id IS NOT NULL THEN p_navigation_body ELSE NULL END
  );
  IF pg_catalog.cardinality(v_offending_fields) > 0 THEN
    RAISE EXCEPTION 'Cannot publish: withheld worker name found in %. Update those fields before publishing.',
      pg_catalog.array_to_string(v_offending_fields, ', ')
      USING ERRCODE = '42501', HINT = 'withheld_name_in_content';
  END IF;

  IF v_intent.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Publish intent has expired'
      USING ERRCODE = '22023', HINT = 'intent_expired';
  END IF;

  UPDATE public.publish_intents
     SET status = 'fulfilled',
         fulfilled_at = v_now,
         fulfil_digest = p_content_digest
   WHERE tenant_id = p_tenant_id
     AND id = p_intent_id;

  IF v_intent.navigation_doc_id IS NOT NULL THEN
    INSERT INTO public.site_releases (
      tenant_id, site_id, intent_id, doc_kind, doc_id,
      doc_version_id, doc_updated_at, locale, path,
      subject_kind, ministry_assignment_id, fund_id, referenced_worker_ids, referenced_fund_ids, referenced_page_paths,
      reach, content_digest, body, screened_text,
      published_by, published_by_assignment_id, published_at
    )
    VALUES (
      p_tenant_id, v_intent.site_id, p_intent_id, 'navigation', v_intent.navigation_doc_id,
      NULL, v_intent.navigation_updated_at, v_intent.locale, NULL,
      NULL, NULL, NULL, v_nav_checked_workers, v_nav_clean_funds, v_nav_ref_paths,
      'listed', p_content_digest, p_navigation_body,
      private.extract_release_screened_text(NULL, p_navigation_body),
      v_intent.requested_by, v_intent.assignment_id, v_now
    )
    RETURNING id INTO v_nav_release_id;

    SELECT h.id, h.head_revision
      INTO v_head
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.site_id = v_intent.site_id
       AND h.doc_kind = 'navigation'
       AND h.doc_id = v_intent.navigation_doc_id
       AND h.locale = v_intent.locale
       FOR UPDATE;
    IF FOUND THEN
      IF v_head.head_revision IS DISTINCT FROM v_intent.expected_nav_head_revision THEN
        RAISE EXCEPTION 'Navigation head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      UPDATE public.site_release_heads
         SET release_id = v_nav_release_id,
             status = 'live',
             withdrawal_cause = NULL,
             head_revision = head_revision + 1,
             updated_at = v_now
       WHERE id = v_head.id
      RETURNING head_revision INTO v_nav_rev;
    ELSE
      IF v_intent.expected_nav_head_revision <> 0 THEN
        RAISE EXCEPTION 'Navigation head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      INSERT INTO public.site_release_heads (
        tenant_id, site_id, doc_kind, doc_id, locale, path,
        release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'navigation', v_intent.navigation_doc_id, v_intent.locale, NULL,
        v_nav_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_nav_rev;
    END IF;
  END IF;

  IF v_intent.page_doc_id IS NOT NULL THEN
    INSERT INTO public.site_releases (
      tenant_id, site_id, intent_id, doc_kind, doc_id,
      doc_version_id, doc_updated_at, locale, path,
      subject_kind, ministry_assignment_id, fund_id, referenced_worker_ids, referenced_fund_ids, referenced_page_paths,
      reach, content_digest, body, screened_text,
      published_by, published_by_assignment_id, published_at
    )
    VALUES (
      p_tenant_id, v_intent.site_id, p_intent_id, 'page', v_intent.page_doc_id,
      v_intent.page_version_id, NULL, v_intent.locale, v_path,
      v_intent.subject_kind, v_intent.ministry_assignment_id, v_intent.fund_id, v_checked_workers, v_clean_page_funds, v_page_ref_paths,
      v_reach, p_content_digest, p_page_body,
      private.extract_release_screened_text(v_path, p_page_body),
      v_intent.requested_by, v_intent.assignment_id, v_now
    )
    RETURNING id INTO v_page_release_id;

    IF pg_catalog.cardinality(v_clean_media) > 0 THEN
      INSERT INTO public.media_uses (tenant_id, asset_id, release_id, created_by)
      SELECT p_tenant_id, u.a_id, v_page_release_id, v_intent.requested_by
        FROM pg_catalog.unnest(v_clean_media) AS u(a_id);
    END IF;

    SELECT h.id, h.head_revision
      INTO v_head
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.site_id = v_intent.site_id
       AND h.doc_kind = 'page'
       AND h.doc_id = v_intent.page_doc_id
       AND h.locale = v_intent.locale
       FOR UPDATE;
    IF FOUND THEN
      IF v_head.head_revision IS DISTINCT FROM v_intent.expected_page_head_revision THEN
        RAISE EXCEPTION 'Page head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      UPDATE public.site_release_heads
         SET path = v_path,
             release_id = v_page_release_id,
             status = 'live',
             withdrawal_cause = NULL,
             head_revision = head_revision + 1,
             updated_at = v_now
       WHERE id = v_head.id
      RETURNING head_revision INTO v_page_rev;
    ELSE
      IF v_intent.expected_page_head_revision <> 0 THEN
        RAISE EXCEPTION 'Page head changed while publishing'
          USING ERRCODE = '40001', HINT = 'head_cas_conflict';
      END IF;
      INSERT INTO public.site_release_heads (
        tenant_id, site_id, doc_kind, doc_id, locale, path,
        release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'page', v_intent.page_doc_id, v_intent.locale, v_path,
        v_page_release_id, 'live', 1, v_now
      )
      RETURNING head_revision INTO v_page_rev;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id,
    v_intent.requested_by,
    'site_release.published',
    'site',
    v_intent.site_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_intent.assignment_id,
      'intent_id', p_intent_id,
      'page_release_id', v_page_release_id,
      'navigation_release_id', v_nav_release_id,
      'reach', v_reach,
      'locale', v_intent.locale
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'intent_id', p_intent_id,
    'site_id', v_intent.site_id,
    'page_release_id', v_page_release_id,
    'navigation_release_id', v_nav_release_id,
    'page_head_revision', v_page_rev,
    'navigation_head_revision', v_nav_rev,
    'reach', v_reach,
    'path', v_path,
    'already_fulfilled', false
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.fail_abandoned_media_uploads(
  p_fencing_token UUID,
  p_limit INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.media_purge_runs%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 100), 500));
  v_abandoned INTEGER := 0;
  orphan_id UUID;
BEGIN
  v_run := private.require_active_media_purge_run(p_fencing_token);

  WITH candidates AS (
    SELECT a.id
      FROM public.media_assets AS a
     WHERE a.status = 'uploading'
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
$$;

ALTER FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) TO service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
