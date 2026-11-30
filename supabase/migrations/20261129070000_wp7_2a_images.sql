-- WP7 pull request 2a, "Images" (AL-2680): a missionary's update images
-- come into media custody and are served only to those who may read the
-- update that uses them.
--
-- 1. public.ministry_media_uploads marks an asset a missionary started
--    through the own-ministry lane: the asset, the caller's own ministry
--    and the login that started it. Only tenant_guard.start_own_media_upload
--    writes it. It is what tells a ministry upload from Web Studio's.
-- 2. public.media_uses is append-only: one row for each image an update
--    names, at the content version that was approved. Only an approval
--    (tenant_guard.review_ministry_update) and a submit whose own write
--    approves it (tenant_guard.submit_ministry_update or
--    tenant_guard.save_ministry_update under the automatic policy) write one, through private.record_media_uses, and only for
--    ready ministry uploads of the update's ministry started by its
--    author. Nothing updates or deletes a row (no grant allows it), except
--    that a deleted update takes its uses with it.
-- 3. The own-ministry lane gains two commands (Q2; begin_human_command
--    (<tenant>, NULL), a live missionary assignment, the caller's own
--    ministry only, no owner, assignment, Party or profile argument):
--    tenant_guard.start_own_media_upload records created_by and the
--    upload's ministry; tenant_guard.admit_own_media_finalize refuses
--    (42501), before the storage module writes anything, unless the caller
--    started that upload for their own ministry and it is uploading or
--    ready.
-- 4. tenant_guard.save_ministry_update and tenant_guard.submit_ministry_update refuse (22023) an update that
--    names an image that is not a ready upload the caller started for
--    their own ministry; under the automatic policy it writes the uses of
--    the update it approved. tenant_guard.review_ministry_update writes the
--    uses on an approval. Both keep every other answer.
-- 5. Liveness is one predicate, authz.media_use_is_live: a use is live
--    while the caller's own read of the update (row security on posts)
--    returns it published, approved, not withheld and at the use's
--    version. public.resolve_signed_in_media_access, run on the caller's
--    token in the asset's organization, serves an image to a caller with a
--    live use of it, to its uploader (a live missionary assignment, their
--    own ministry), and to a caller holding updates.review whose own read
--    returns an update of that ministry that names it.
--    public.resolve_signed_in_media_tenant names the asset's organization
--    to a caller with a live assignment there, so the media route can
--    resolve the caller's assignment before it asks.
-- 6. public.resolve_staff_media_access keeps to Web Studio's assets: a
--    ministry upload is not served through it.
-- 7. public.post_comment_authors becomes an invoker over
--    authz.post_comment_author_names, which keeps develop's naming rules
--    and answers for a published, approved, not withheld public or
--    partners-only update; the wrapper answers only when the caller's own
--    read returns the update, so whoever may read an approved
--    partners-only update reads its commenters' names and nobody else does
--    (issue 2850, item 12).
--
-- The helpers a signed-in caller reaches live in authz: authenticated holds
-- USAGE there and not in private, and PostgREST does not serve authz.
--
-- Locks. lock_timeout stops a run rather than queue it. The foreign keys
-- take SHARE ROW EXCLUSIVE on public.tenants, public.media_assets,
-- public.missionaries and public.posts while they are added; the function
-- replacements take their object locks. No table is rewritten.
--
-- What the running build does: nothing calls the new commands or
-- resolvers, the replaced commands answer it as before (an update naming
-- no custody image is unchanged), and post_comment_authors answers it as
-- before for public updates.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first CREATE TABLE (42P07), rolling back. This file has
-- committed when this read-only check is true:
-- SELECT to_regclass('public.media_uses') IS NOT NULL. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row
-- is missing", with this check and this file's version, 20261129070000.
--
-- Down, only after the build that calls the commands and resolvers is
-- rolled back, in one transaction: restore public.post_comment_authors as
-- 20261127070000 creates it (its text, comment, owner and grant), then DROP
-- FUNCTION authz.post_comment_author_names; restore
-- public.resolve_staff_media_access as 20261123020000 creates it; restore
-- tenant_guard.review_ministry_update as 20261127070000 creates it; GRANT
-- CREATE ON SCHEMA tenant_guard TO tenant_guard, SET LOCAL ROLE
-- tenant_guard, restore tenant_guard.delete_media_asset from 20261123020000,
-- then tenant_guard.save_ministry_update from 20261129060000
-- and tenant_guard.submit_ministry_update as
-- 20261127070000 creates it, RESET ROLE, REVOKE CREATE ON SCHEMA
-- tenant_guard FROM tenant_guard; DROP the public wrappers
-- public.start_own_media_upload and public.admit_own_media_finalize, the
-- commands tenant_guard.start_own_media_upload and
-- tenant_guard.admit_own_media_finalize, public.resolve_signed_in_media_access,
-- public.resolve_signed_in_media_tenant, authz.media_in_readable_update,
-- authz.media_asset_candidates, authz.media_use_is_live,
-- private.record_media_uses, private.require_own_update_media and
-- private.retained_update_media, private.approved_update_audience, and
-- authz.ministry_update_asset_ids; DELETE FROM public.field_policies WHERE
-- record_type IN ('media_uses', 'ministry_media_uploads') AND tenant_id IS
-- NULL; DROP TABLE public.media_uses, then public.ministry_media_uploads;
-- then NOTIFY pgrst, 'reload schema'. Assets uploaded stay in
-- public.media_assets.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Ministry uploads.
CREATE TABLE public.ministry_media_uploads (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  asset_id UUID NOT NULL,
  ministry_assignment_id UUID NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT ministry_media_uploads_pkey PRIMARY KEY (tenant_id, asset_id),
  CONSTRAINT ministry_media_uploads_asset_fkey
    FOREIGN KEY (tenant_id, asset_id)
    REFERENCES public.media_assets (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT ministry_media_uploads_assignment_fkey
    FOREIGN KEY (tenant_id, ministry_assignment_id)
    REFERENCES public.missionaries (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE public.ministry_media_uploads OWNER TO postgres;
ALTER TABLE public.ministry_media_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ministry_media_uploads FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE public.ministry_media_uploads IS
  'WP7 PR 2a (AL-2680): an asset a missionary started through the own-ministry lane, with the ministry it was started for and its uploader. Written only by tenant_guard.start_own_media_upload.';

REVOKE ALL ON TABLE public.ministry_media_uploads FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ministry_media_uploads TO authenticated;
GRANT SELECT, INSERT ON TABLE public.ministry_media_uploads TO tenant_guard;
GRANT SELECT ON TABLE public.ministry_media_uploads TO service_role;

CREATE POLICY ministry_media_uploads_staff_read
  ON public.ministry_media_uploads
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.ministry_media_uploads
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

-- 2. Media uses.
CREATE TABLE public.media_uses (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  asset_id UUID NOT NULL,
  post_id UUID NOT NULL,
  content_version INTEGER NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT media_uses_asset_fkey
    FOREIGN KEY (tenant_id, asset_id)
    REFERENCES public.media_assets (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT media_uses_post_fkey
    FOREIGN KEY (tenant_id, post_id)
    REFERENCES public.posts (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT media_uses_once
    UNIQUE (tenant_id, asset_id, post_id, content_version)
);

CREATE INDEX media_uses_asset_idx ON public.media_uses (tenant_id, asset_id);

ALTER TABLE public.media_uses OWNER TO postgres;
ALTER TABLE public.media_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media_uses FORCE ROW LEVEL SECURITY;

COMMENT ON TABLE public.media_uses IS
  'WP7 PR 2a (AL-2680): append-only uses of an image by an approved update, at the approved content version. Written only by an approval or an automatic submit (private.record_media_uses); never updated or deleted.';

REVOKE ALL ON TABLE public.media_uses FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.media_uses TO authenticated;
GRANT SELECT, INSERT ON TABLE public.media_uses TO tenant_guard;

CREATE POLICY media_uses_staff_read
  ON public.media_uses
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.media_uses
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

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
    ('ministry_media_uploads', 'tenant_id', 'internal'),
    ('ministry_media_uploads', 'asset_id', 'internal'),
    ('ministry_media_uploads', 'ministry_assignment_id', 'internal'),
    ('ministry_media_uploads', 'created_by', 'internal'),
    ('ministry_media_uploads', 'created_at', 'internal'),
    ('media_uses', 'id', 'internal'),
    ('media_uses', 'tenant_id', 'internal'),
    ('media_uses', 'asset_id', 'internal'),
    ('media_uses', 'post_id', 'internal'),
    ('media_uses', 'content_version', 'internal'),
    ('media_uses', 'created_by', 'internal'),
    ('media_uses', 'created_at', 'internal')
) AS fields (record_type, field_key, category)
CROSS JOIN pg_catalog.unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS surface;

-- 3. The images an update names: custody addresses in its text's image
-- nodes and its media items, as the server's normalizer stores them.
CREATE FUNCTION authz.ministry_update_asset_ids(p_content TEXT, p_media JSONB)
RETURNS UUID[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  WITH addresses(value) AS (
    SELECT src #>> '{}'
      FROM pg_catalog.jsonb_path_query(
        CASE WHEN p_content IS JSON OBJECT THEN p_content::JSONB END,
        'strict $.**.src', '{}', true
      ) AS src
    UNION ALL
    SELECT item ->> 'url'
      FROM pg_catalog.jsonb_array_elements(
        CASE WHEN pg_catalog.jsonb_typeof(p_media) = 'array' THEN p_media ELSE '[]'::JSONB END
      ) AS item
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT capture[1]::UUID), '{}'::UUID[])
    FROM addresses
    CROSS JOIN LATERAL pg_catalog.regexp_matches(
      value, '^(?:/(?:admin|missionary))?/api/media/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?]variant=w(?:320|960|1600))?$', 'i'
    ) AS capture;
$$;

ALTER FUNCTION authz.ministry_update_asset_ids(TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.ministry_update_asset_ids(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.ministry_update_asset_ids(TEXT, JSONB) TO authenticated, tenant_guard;

CREATE FUNCTION private.retained_update_media(
  p_tenant_id UUID, p_ministry_id UUID, p_actor_id UUID, p_post_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH locked AS (
    SELECT post.media FROM public.posts AS post
     WHERE post.id = p_post_id AND post.tenant_id = p_tenant_id
       AND post.ministry_assignment_id = p_ministry_id AND post.author_user_id = p_actor_id
       FOR UPDATE
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(item ORDER BY ord), '[]'::JSONB)
    FROM locked
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
      CASE WHEN pg_catalog.jsonb_typeof(locked.media) = 'array' THEN locked.media ELSE '[]'::JSONB END
    ) WITH ORDINALITY AS entries(item, ord)
   WHERE item ->> 'type' = 'image'
     AND pg_catalog.cardinality(authz.ministry_update_asset_ids(NULL, pg_catalog.jsonb_build_array(item))) > 0;
$$;

ALTER FUNCTION private.retained_update_media(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retained_update_media(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.retained_update_media(UUID, UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.require_own_update_media(
  p_tenant_id UUID,
  p_ministry_assignment_id UUID,
  p_actor_id UUID,
  p_content TEXT,
  p_media JSONB
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(authz.ministry_update_asset_ids(p_content, p_media)) AS named(asset_id)
     WHERE NOT EXISTS (
       SELECT 1
         FROM public.ministry_media_uploads AS upload
         JOIN public.media_assets AS asset
           ON asset.tenant_id = upload.tenant_id
          AND asset.id = upload.asset_id
          AND asset.status = 'ready'
        WHERE upload.tenant_id = p_tenant_id
          AND upload.asset_id = named.asset_id
          AND upload.ministry_assignment_id = p_ministry_assignment_id
          AND upload.created_by = p_actor_id
     )
  ) THEN
    RAISE EXCEPTION 'An image in this update is not one of your own'
      USING ERRCODE = '22023';
  END IF;
END;
$$;

ALTER FUNCTION private.require_own_update_media(UUID, UUID, UUID, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.require_own_update_media(UUID, UUID, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.require_own_update_media(UUID, UUID, UUID, TEXT, JSONB) TO tenant_guard;

CREATE FUNCTION private.record_media_uses(
  p_tenant_id UUID,
  p_post_id UUID,
  p_actor_id UUID
)
RETURNS VOID
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  INSERT INTO public.media_uses (tenant_id, asset_id, post_id, content_version, created_by)
  SELECT post.tenant_id, upload.asset_id, post.id, post.content_version, p_actor_id
    FROM public.posts AS post
    JOIN public.ministry_media_uploads AS upload
      ON upload.tenant_id = post.tenant_id
     AND upload.ministry_assignment_id = post.ministry_assignment_id
     AND upload.created_by = post.author_user_id
     AND upload.asset_id = ANY (authz.ministry_update_asset_ids(post.content, post.media))
    JOIN public.media_assets AS asset
      ON asset.tenant_id = upload.tenant_id
     AND asset.id = upload.asset_id
     AND asset.status = 'ready'
   WHERE post.tenant_id = p_tenant_id
     AND post.id = p_post_id
     AND post.status = 'published'
     AND post.review_state = 'approved'
  ON CONFLICT ON CONSTRAINT media_uses_once DO NOTHING;
$$;

ALTER FUNCTION private.record_media_uses(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_media_uses(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.record_media_uses(UUID, UUID, UUID) TO tenant_guard;

-- 4. Liveness and the signed-in resolver.
CREATE FUNCTION authz.media_use_is_live(
  p_tenant_id UUID,
  p_post_id UUID,
  p_content_version INTEGER
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.posts AS post
     WHERE post.tenant_id = p_tenant_id
       AND post.id = p_post_id
       AND post.status = 'published'
       AND post.review_state = 'approved'
       AND NOT post.worker_withheld
       AND post.content_version = p_content_version
  );
$$;

COMMENT ON FUNCTION authz.media_use_is_live(UUID, UUID, INTEGER) IS
  'WP7 PR 2a (AL-2680): the one liveness predicate of a media use. Invoker: the caller''s own read of the update decides. Live while the update is published, approved, not withheld and at the use''s content version.';
ALTER FUNCTION authz.media_use_is_live(UUID, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.media_use_is_live(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.media_use_is_live(UUID, UUID, INTEGER) TO authenticated;

CREATE FUNCTION authz.media_in_readable_update(
  p_tenant_id UUID,
  p_ministry_assignment_id UUID,
  p_asset_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.posts AS post
     WHERE post.tenant_id = p_tenant_id
       AND post.ministry_assignment_id = p_ministry_assignment_id
       AND post.status IN ('published', 'hidden', 'flagged')
       AND p_asset_id = ANY (authz.ministry_update_asset_ids(post.content, post.media))
  );
$$;

ALTER FUNCTION authz.media_in_readable_update(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.media_in_readable_update(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.media_in_readable_update(UUID, UUID, UUID) TO authenticated;

CREATE FUNCTION private.approved_update_audience(post public.posts)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT post.tenant_id = (SELECT authz.current_tenant_id())
     AND post.status = 'published' AND post.review_state = 'approved' AND NOT post.worker_withheld
     AND (
       post.visibility = 'public'
       OR (post.author_user_id = (SELECT auth.uid()) AND (SELECT authz.assignment_is('missionary')))
       OR (SELECT authz.assignment_holds('updates.review'))
       OR (
         post.visibility = 'partners_only' AND (SELECT authz.assignment_is('donor'))
         AND EXISTS (
           SELECT 1 FROM public.follows AS follow
           JOIN public.donors AS donor ON donor.tenant_id = follow.tenant_id AND donor.id = follow.donor_id
           JOIN public.account_links AS link ON link.tenant_id = donor.tenant_id AND link.party_id = donor.party_id
           WHERE follow.tenant_id = post.tenant_id AND follow.ministry_assignment_id = post.ministry_assignment_id
             AND follow.status = 'approved' AND link.user_id = (SELECT auth.uid())
         )
       )
     );
$$;

ALTER FUNCTION private.approved_update_audience(public.posts) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.approved_update_audience(public.posts) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION authz.media_asset_candidates(p_asset_id UUID)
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
         AND upload.ministry_assignment_id IN (SELECT authz.caller_missionary_ids()) AS own_pending
    ) AS ownership
   WHERE p_asset_id IS NOT NULL
     AND upload.asset_id = p_asset_id
     AND upload.tenant_id = (SELECT authz.current_tenant_id())
     AND (
       ownership.own_pending
       OR ((SELECT authz.assignment_holds('updates.review'))
           AND authz.media_in_readable_update(upload.tenant_id, upload.ministry_assignment_id, p_asset_id))
     );
$$;

COMMENT ON FUNCTION authz.media_asset_candidates(UUID) IS
  'WP7 PR 2a (AL-2680): what may make a ready asset of an active organization servable: its uses, and its ministry upload with whether the caller is its uploader holding a live missionary assignment in their own ministry. Each candidate is scoped to the request tenant and its reader, uploader or reviewer.';
ALTER FUNCTION authz.media_asset_candidates(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.media_asset_candidates(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.media_asset_candidates(UUID) TO authenticated;

CREATE FUNCTION public.resolve_signed_in_media_tenant(p_asset_id UUID)
RETURNS TABLE (tenant_id UUID, reviewer_assignment_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT asset.tenant_id, (
    SELECT m.id FROM authz.memberships AS m
     WHERE m.tenant_id = asset.tenant_id AND m.user_id = (SELECT auth.uid())
       AND m.is_active AND m.revoked_at IS NULL AND m.role = 'staff'
       AND 'updates.review' = ANY (authz.assignment_capabilities(m.id))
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
     );
$$;

COMMENT ON FUNCTION public.resolve_signed_in_media_tenant(UUID) IS
  'WP7 PR 2a (AL-2680): the organization of a ready asset, named only to a caller with a live assignment there, so /api/media/[assetId] can resolve the caller''s assignment before it asks resolve_signed_in_media_access. Zero rows otherwise. EXECUTE for authenticated only.';
ALTER FUNCTION public.resolve_signed_in_media_tenant(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resolve_signed_in_media_tenant(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_signed_in_media_tenant(UUID) TO authenticated;

CREATE FUNCTION public.resolve_signed_in_media_access(p_asset_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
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
               AND authz.media_in_readable_update(
                 candidate.tenant_id,
                 candidate.ministry_assignment_id,
                 p_asset_id
               )
             )
           ),
           false
         )
    FROM authz.media_asset_candidates(p_asset_id) AS candidate
   WHERE candidate.tenant_id = (SELECT authz.current_tenant_id());
$$;

COMMENT ON FUNCTION public.resolve_signed_in_media_access(UUID) IS
  'WP7 PR 2a (AL-2680): whether the request''s assignment may see a ministry image: a live use the caller''s own read returns, the uploader''s own image, or, holding updates.review, an update of that ministry the caller''s read returns that names it. Invoker; answers false outside the request''s organization.';
ALTER FUNCTION public.resolve_signed_in_media_access(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resolve_signed_in_media_access(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_signed_in_media_access(UUID) TO authenticated;

-- 5. The staff path keeps to Web Studio's assets.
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
     AND a.status = 'ready'
     AND 'web_studio.edit' = ANY (authz.assignment_capabilities(m.id))
     AND NOT EXISTS (
       SELECT 1
         FROM public.ministry_media_uploads AS upload
        WHERE upload.tenant_id = a.tenant_id
          AND upload.asset_id = a.id
     )
   ORDER BY m.id
   LIMIT 1;
$$;

COMMENT ON FUNCTION public.resolve_staff_media_access(UUID) IS
  'Silent staff admission lookup for /api/media/[assetId] (AL-2679, WP6 part 1, ruling W6-R4). Returns (tenant_id, assignment_id) for a ready Web Studio asset in an active tenant when the signed-in caller holds a live staff assignment with web_studio.edit; returns zero rows otherwise. Since AL-2680 (WP7 PR 2a) a ministry upload is not served through it. EXECUTE for authenticated only.';

-- 6. The two upload commands of the own-ministry lane.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

CREATE FUNCTION tenant_guard.start_own_media_upload(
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
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_asset_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF p_byte_size IS NULL OR p_byte_size <= 0 OR p_byte_size > 15728640 THEN
    RAISE EXCEPTION 'media_upload: declared byte size must be between 1 and 15728640 bytes'
      USING ERRCODE = '22023';
  END IF;
  IF p_mime_type IS NULL OR p_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'media_upload: mime type must be image/jpeg, image/png, or image/webp'
      USING ERRCODE = '22023';
  END IF;
  v_asset_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.media_assets (
    id, tenant_id, status, declared_byte_size, declared_mime_type, created_by
  )
  VALUES (
    v_asset_id, v_ctx.tenant_id, 'uploading', p_byte_size, p_mime_type, v_ctx.actor_id
  );
  INSERT INTO public.ministry_media_uploads (
    tenant_id, asset_id, ministry_assignment_id, created_by
  )
  VALUES (v_ctx.tenant_id, v_asset_id, v_ministry, v_ctx.actor_id);
  RETURN pg_catalog.jsonb_build_object(
    'asset_id', v_asset_id,
    'tenant_id', v_ctx.tenant_id,
    'status', 'uploading',
    'declared_byte_size', p_byte_size,
    'declared_mime_type', p_mime_type
  );
END;
$$;

CREATE FUNCTION tenant_guard.admit_own_media_finalize(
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
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  PERFORM 1
     FROM public.ministry_media_uploads AS upload
     JOIN public.media_assets AS asset
       ON asset.tenant_id = upload.tenant_id
      AND asset.id = upload.asset_id
      AND asset.status IN ('uploading', 'ready')
    WHERE upload.tenant_id = v_ctx.tenant_id
      AND upload.asset_id = p_asset_id
      AND upload.ministry_assignment_id = v_ministry
      AND upload.created_by = v_ctx.actor_id
      FOR SHARE OF asset;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: the upload is not the caller''s own'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_own_media_upload(UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_own_media_upload(UUID, BIGINT, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.admit_own_media_finalize(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.admit_own_media_finalize(UUID, UUID) TO authenticated;
ALTER FUNCTION tenant_guard.start_own_media_upload(UUID, BIGINT, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.admit_own_media_finalize(UUID, UUID) OWNER TO tenant_guard;

-- 7. Submit, replaced as its owner: the images it names are the caller's
-- own, and under the automatic policy it writes the uses of what it
-- approved.
SET LOCAL ROLE tenant_guard;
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
     AND NOT EXISTS (
       SELECT 1 FROM public.ministry_media_uploads AS upload
        WHERE upload.tenant_id = a.tenant_id AND upload.asset_id = a.id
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

CREATE OR REPLACE FUNCTION tenant_guard.submit_ministry_update(
  p_tenant_id UUID,
  p_post_id UUID,
  p_title TEXT,
  p_content TEXT,
  p_media JSONB,
  p_visibility TEXT,
  p_post_type TEXT,
  p_publish BOOLEAN,
  p_expected_updated_at TIMESTAMPTZ,
  p_expected_draft BOOLEAN
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_worker RECORD;
  v_post UUID;
  v_state TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF p_visibility IS NULL OR p_visibility NOT IN ('public', 'partners_only') THEN
    RAISE EXCEPTION 'Unknown visibility' USING ERRCODE = '22023';
  END IF;
  IF p_media IS NOT NULL AND pg_catalog.jsonb_typeof(p_media) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Media must be a list' USING ERRCODE = '22023';
  END IF;
  SELECT worker.profile_id, worker.party_id
    INTO v_worker
    FROM public.missionaries AS worker
   WHERE worker.tenant_id = v_ctx.tenant_id
     AND worker.id = v_ministry;
  PERFORM 1
    FROM public.parties AS party
   WHERE party.tenant_id = v_ctx.tenant_id
     AND party.id = v_worker.party_id
     FOR SHARE;
  IF v_worker.profile_id IS NULL
     OR (
       SELECT pg_catalog.count(*)
         FROM public.missionaries AS other
        WHERE other.tenant_id = v_ctx.tenant_id
          AND other.profile_id = v_worker.profile_id
     ) <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s worker record is not linked to their sign-in'
      USING ERRCODE = '42501', HINT = 'worker_not_linked';
  END IF;
  IF p_post_id IS NOT NULL AND p_media IS NULL THEN
    p_media := private.retained_update_media(v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_post_id);
  END IF;
  PERFORM private.require_own_update_media(
    v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_content, p_media
  );
  IF p_post_id IS NULL THEN
    INSERT INTO public.posts (
      tenant_id, missionary_id, ministry_assignment_id, author_user_id, title, content,
      media, visibility, post_type, status
    )
    VALUES (
      v_ctx.tenant_id, v_worker.profile_id, v_ministry, v_ctx.actor_id, p_title, p_content,
      COALESCE(p_media, '[]'::JSONB), p_visibility, COALESCE(p_post_type, 'Update'),
      CASE WHEN p_publish THEN 'published' ELSE 'draft' END
    )
    RETURNING id, review_state INTO v_post, v_state;
  ELSE
    UPDATE public.posts AS post
       SET title = p_title,
           content = p_content,
           media = p_media,
           image_url = NULL,
           visibility = p_visibility,
           post_type = COALESCE(p_post_type, post.post_type),
           status = CASE WHEN p_publish THEN 'published' ELSE 'draft' END,
           updated_at = pg_catalog.now()
     WHERE post.id = p_post_id
       AND post.tenant_id = v_ctx.tenant_id
       AND post.ministry_assignment_id = v_ministry
       AND post.author_user_id = v_ctx.actor_id
       AND (p_expected_updated_at IS NULL OR post.updated_at = p_expected_updated_at)
       AND (p_expected_draft IS NOT TRUE OR post.status = 'draft')
    RETURNING post.id, post.review_state INTO v_post, v_state;
    IF v_post IS NULL THEN
      PERFORM 1
        FROM public.posts AS post
       WHERE post.id = p_post_id
         AND post.tenant_id = v_ctx.tenant_id
         AND post.ministry_assignment_id = v_ministry
         AND post.author_user_id = v_ctx.actor_id;
      IF FOUND THEN
        RAISE EXCEPTION 'Post changed since it was loaded' USING ERRCODE = '40001';
      END IF;
      RAISE EXCEPTION 'tenant_guard: the update is not the caller''s own'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_state = 'approved' THEN
    PERFORM private.record_media_uses(v_ctx.tenant_id, v_post, v_ctx.actor_id);
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'ministry_update.submit',
    'post',
    v_post::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'ministry_assignment_id', v_ministry,
      'review_state', v_state,
      'published', COALESCE(p_publish, false)
    )
  );
  RETURN v_post;
END;
$$;
CREATE OR REPLACE FUNCTION tenant_guard.save_ministry_update(
  p_tenant_id UUID,
  p_post_id UUID,
  p_title TEXT,
  p_content TEXT,
  p_media JSONB,
  p_visibility TEXT,
  p_post_type TEXT,
  p_publish BOOLEAN,
  p_expected_updated_at TIMESTAMPTZ,
  p_expected_draft BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_worker RECORD;
  v_post UUID;
  v_state TEXT;
  v_revision TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF p_visibility IS NULL OR p_visibility NOT IN ('public', 'partners_only') THEN
    RAISE EXCEPTION 'Unknown visibility' USING ERRCODE = '22023';
  END IF;
  IF p_media IS NOT NULL AND pg_catalog.jsonb_typeof(p_media) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Media must be a list' USING ERRCODE = '22023';
  END IF;
  SELECT worker.profile_id, worker.party_id
    INTO v_worker
    FROM public.missionaries AS worker
   WHERE worker.tenant_id = v_ctx.tenant_id
     AND worker.id = v_ministry;
  PERFORM 1
    FROM public.parties AS party
   WHERE party.tenant_id = v_ctx.tenant_id
     AND party.id = v_worker.party_id
     FOR SHARE;
  IF v_worker.profile_id IS NULL
     OR (
       SELECT pg_catalog.count(*)
         FROM public.missionaries AS other
        WHERE other.tenant_id = v_ctx.tenant_id
          AND other.profile_id = v_worker.profile_id
     ) <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s worker record is not linked to their sign-in'
      USING ERRCODE = '42501', HINT = 'worker_not_linked';
  END IF;
  IF p_post_id IS NOT NULL AND p_media IS NULL THEN
    p_media := private.retained_update_media(v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_post_id);
  END IF;
  PERFORM private.require_own_update_media(
    v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_content, p_media
  );
  IF p_post_id IS NULL THEN
    INSERT INTO public.posts (
      tenant_id, missionary_id, ministry_assignment_id, author_user_id, title, content,
      media, visibility, post_type, status
    )
    VALUES (
      v_ctx.tenant_id, v_worker.profile_id, v_ministry, v_ctx.actor_id, p_title, p_content,
      COALESCE(p_media, '[]'::JSONB), p_visibility, COALESCE(p_post_type, 'Update'),
      CASE WHEN p_publish THEN 'published' ELSE 'draft' END
    )
    RETURNING id, review_state, updated_at INTO v_post, v_state, v_revision;
  ELSE
    UPDATE public.posts AS post
       SET title = p_title,
           content = p_content,
           media = p_media,
           image_url = NULL,
           visibility = p_visibility,
           post_type = COALESCE(p_post_type, post.post_type),
           status = CASE WHEN p_publish THEN 'published' ELSE 'draft' END,
           updated_at = pg_catalog.now()
     WHERE post.id = p_post_id
       AND post.tenant_id = v_ctx.tenant_id
       AND post.ministry_assignment_id = v_ministry
       AND post.author_user_id = v_ctx.actor_id
       AND (p_expected_updated_at IS NULL OR post.updated_at = p_expected_updated_at)
       AND (p_expected_draft IS NOT TRUE OR post.status = 'draft')
    RETURNING post.id, post.review_state, post.updated_at INTO v_post, v_state, v_revision;
    IF v_post IS NULL THEN
      PERFORM 1
        FROM public.posts AS post
       WHERE post.id = p_post_id
         AND post.tenant_id = v_ctx.tenant_id
         AND post.ministry_assignment_id = v_ministry
         AND post.author_user_id = v_ctx.actor_id;
      IF FOUND THEN
        RAISE EXCEPTION 'Post changed since it was loaded' USING ERRCODE = '40001';
      END IF;
      RAISE EXCEPTION 'tenant_guard: the update is not the caller''s own'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_state = 'approved' THEN
    PERFORM private.record_media_uses(v_ctx.tenant_id, v_post, v_ctx.actor_id);
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'ministry_update.submit',
    'post',
    v_post::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'ministry_assignment_id', v_ministry,
      'review_state', v_state,
      'published', COALESCE(p_publish, false)
    )
  );
  RETURN pg_catalog.jsonb_build_object('id', v_post, 'revision', v_revision);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- 8. An approval writes the uses of what it approved.
CREATE OR REPLACE FUNCTION tenant_guard.review_ministry_update(
  p_ctx tenant_guard.command_context,
  p_post_id UUID,
  p_decision TEXT,
  p_version INTEGER,
  p_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_reason TEXT;
  v_ministry UUID;
  v_post RECORD;
  v_withheld BOOLEAN;
BEGIN
  PERFORM tenant_guard.lock_live_assignment(p_ctx, 'updates.review');
  v_reason := private.normalize_safety_text(p_reason);
  IF p_decision IN ('rejected', 'withdrawn') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  SELECT post.ministry_assignment_id
    INTO v_ministry
    FROM public.posts AS post
   WHERE post.id = p_post_id
     AND post.tenant_id = p_ctx.tenant_id;
  IF v_ministry IS NOT NULL THEN
    SELECT party.security_level IN ('restricted', 'high_risk') OR party.do_not_publish
      INTO v_withheld
      FROM public.missionaries AS worker
      JOIN public.parties AS party
        ON party.tenant_id = worker.tenant_id
       AND party.id = worker.party_id
     WHERE worker.tenant_id = p_ctx.tenant_id
       AND worker.id = v_ministry
       FOR SHARE OF party;
  END IF;
  SELECT post.id, post.review_state, post.status, post.author_user_id,
         post.ministry_assignment_id, post.content_version
    INTO v_post
    FROM public.posts AS post
   WHERE post.id = p_post_id
     AND post.tenant_id = p_ctx.tenant_id
     FOR UPDATE;
  IF NOT FOUND
     OR v_post.ministry_assignment_id IS DISTINCT FROM v_ministry
     OR v_post.status IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION 'tenant_guard: no such update in this tenant' USING ERRCODE = '42501';
  END IF;
  IF p_decision = 'approved' THEN
    IF v_post.author_user_id IS NOT DISTINCT FROM p_ctx.actor_id OR v_post.author_user_id IS NULL THEN
      RAISE EXCEPTION 'tenant_guard: an update is approved by a person other than its author'
        USING ERRCODE = '42501';
    END IF;
    IF v_post.review_state IS DISTINCT FROM 'submitted' THEN
      RAISE EXCEPTION 'Only a submitted update can be approved' USING ERRCODE = '22023';
    END IF;
    IF v_withheld THEN
      RAISE EXCEPTION 'The worker''s updates are withheld while they are restricted'
        USING ERRCODE = '22023';
    END IF;
  ELSIF p_decision = 'rejected' THEN
    IF v_post.review_state IS DISTINCT FROM 'submitted' THEN
      RAISE EXCEPTION 'Only a submitted update can be rejected' USING ERRCODE = '22023';
    END IF;
  ELSIF p_decision = 'withdrawn' THEN
    IF v_post.review_state = 'withdrawn' THEN
      RAISE EXCEPTION 'The update is already withdrawn' USING ERRCODE = '22023';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown decision' USING ERRCODE = '22023';
  END IF;
  IF p_decision IN ('approved', 'rejected') AND v_post.content_version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'The update changed since it was read' USING ERRCODE = '22023';
  END IF;
  UPDATE public.posts AS post
     SET review_state = p_decision,
         reviewed_by = p_ctx.actor_id,
         reviewed_by_assignment_id = p_ctx.assignment_id,
         reviewed_at = pg_catalog.now(),
         review_reason = v_reason
   WHERE post.id = v_post.id;
  IF p_decision = 'approved' THEN
    PERFORM private.record_media_uses(p_ctx.tenant_id, v_post.id, p_ctx.actor_id);
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_ctx.tenant_id,
    p_ctx.actor_id,
    'ministry_update.' || p_decision,
    'post',
    v_post.id::TEXT,
    pg_catalog.jsonb_build_object('assignment_id', p_ctx.assignment_id, 'reason', v_reason)
  );
END;
$$;

-- 9. The public wrappers of the upload commands.
CREATE FUNCTION public.start_own_media_upload(
  p_tenant_id UUID,
  p_byte_size BIGINT,
  p_mime_type TEXT
)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_own_media_upload(p_tenant_id, p_byte_size, p_mime_type);
$$;

CREATE FUNCTION public.admit_own_media_finalize(p_tenant_id UUID, p_asset_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.admit_own_media_finalize(p_tenant_id, p_asset_id);
$$;

ALTER FUNCTION public.start_own_media_upload(UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_own_media_upload(UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_own_media_upload(UUID, BIGINT, TEXT) TO authenticated;
ALTER FUNCTION public.admit_own_media_finalize(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admit_own_media_finalize(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_own_media_finalize(UUID, UUID) TO authenticated;

-- 10. Commenters' names (issue 2850, item 12).
CREATE FUNCTION authz.post_comment_author_names(p_post_id UUID)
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

COMMENT ON FUNCTION authz.post_comment_author_names(UUID) IS
  'The naming rules of public.post_comment_authors (AL-2675 JB11, AL-2678 r2a, AL-2680) for a published, approved, not withheld public or partners-only post of the request''s organization. The helper checks the approved update audience before reading commenters (WP7 PR 2a, issue 2850 item 12).';
ALTER FUNCTION authz.post_comment_author_names(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.post_comment_author_names(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.post_comment_author_names(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.post_comment_authors(p_post_id UUID)
RETURNS TABLE(user_id UUID, display_name TEXT, avatar_url TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT names.user_id, names.display_name, names.avatar_url
    FROM authz.post_comment_author_names(p_post_id) AS names
   WHERE EXISTS (
     SELECT 1
       FROM public.posts AS post
      WHERE post.id = p_post_id
        AND post.tenant_id = (SELECT authz.current_tenant_id())
        AND post.status = 'published'
        AND post.review_state = 'approved'
        AND NOT post.worker_withheld
   )
   ORDER BY names.user_id;
$$;

COMMENT ON FUNCTION public.post_comment_authors(UUID) IS
  'One row for each person who commented on a published, approved, not withheld post of the request''s organization that the caller''s own read returns (public, or partners-only to a follower, its author and a reviewer): the display name and the avatar by the rules of authz.post_comment_author_names, given only to a caller with a live membership in the post''s organization (AL-2675 JB11, AL-2678 r2a). Since AL-2680 WP7 PR 2a (issue 2850 item 12) it is an invoker, so whoever may read an approved partners-only update reads its commenters'' names and nobody else does.';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
