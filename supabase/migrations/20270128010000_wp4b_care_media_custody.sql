-- AL-2678. Member Care image custody. Forward only: revert consumers in a follow-up
-- migration while preserving care references and their private bytes.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.media_assets ADD COLUMN care_purpose text
  CHECK (care_purpose IN ('care-thread','care-note'));
ALTER TABLE public.media_uses ADD COLUMN care_activity_id uuid, ADD COLUMN care_private_note_id uuid;
CREATE UNIQUE INDEX member_care_activities_tenant_id_id ON public.member_care_activities(tenant_id,id);
CREATE UNIQUE INDEX member_care_private_notes_tenant_id_id ON public.member_care_private_notes(tenant_id,id);
ALTER TABLE public.media_uses
  ADD FOREIGN KEY (tenant_id,care_activity_id) REFERENCES public.member_care_activities(tenant_id,id) ON DELETE CASCADE,
  ADD FOREIGN KEY (tenant_id,care_private_note_id) REFERENCES public.member_care_private_notes(tenant_id,id) ON DELETE CASCADE,
  DROP CONSTRAINT media_use_subject,
  ADD CONSTRAINT media_use_subject CHECK (
    (post_id IS NOT NULL) = (content_version IS NOT NULL)
    AND pg_catalog.num_nonnulls(post_id,profile_revision_id,release_id,care_activity_id,care_private_note_id)=1
  );
CREATE UNIQUE INDEX media_uses_care_activity ON public.media_uses(tenant_id,care_activity_id,asset_id) WHERE care_activity_id IS NOT NULL;
CREATE UNIQUE INDEX media_uses_care_note ON public.media_uses(tenant_id,care_private_note_id,asset_id) WHERE care_private_note_id IS NOT NULL;

-- The broad authenticated metadata reads (including Web Studio) do not expose care.
CREATE POLICY exclude_care_assets ON public.media_assets AS RESTRICTIVE FOR SELECT TO authenticated USING (tenant_id = (SELECT authz.current_tenant_id()) AND care_purpose IS NULL);
CREATE POLICY exclude_care_uses ON public.media_uses AS RESTRICTIVE FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND care_activity_id IS NULL AND care_private_note_id IS NULL);

INSERT INTO public.field_policies(record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT record_type,field_key,surface,false,false,false,'care'::public.field_sensitivity_category
FROM (VALUES ('media_assets','care_purpose'),('media_uses','care_activity_id'),('media_uses','care_private_note_id')) AS f(record_type,field_key)
CROSS JOIN pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS surface;

GRANT INSERT (care_purpose) ON public.media_assets TO tenant_guard;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
CREATE FUNCTION tenant_guard.start_care_media_upload(p_tenant_id uuid,p_purpose text,p_byte_size bigint,p_mime_type text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  ctx tenant_guard.command_context;
  asset_id uuid;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  IF p_tenant_id IS DISTINCT FROM authz.request_tenant_id() THEN
    RAISE insufficient_privilege USING MESSAGE='Care tenant mismatch';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx,'care.access');
  IF NOT EXISTS (SELECT 1 FROM authz.memberships m WHERE m.id=ctx.assignment_id AND m.user_id=ctx.actor_id
      AND m.tenant_id=ctx.tenant_id AND m.role='staff' AND m.staff_role='member_care') THEN
    RAISE insufficient_privilege USING MESSAGE='Member Care assignment required';
  END IF;
  IF p_purpose IS NULL OR p_purpose NOT IN ('care-thread','care-note') OR p_byte_size IS NULL OR
     p_byte_size NOT BETWEEN 1 AND 4000000 OR p_mime_type IS NULL OR p_mime_type NOT IN ('image/jpeg','image/png','image/webp') THEN
    RAISE invalid_parameter_value USING MESSAGE='Invalid care image';
  END IF;
  asset_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.media_assets(id,tenant_id,status,declared_byte_size,declared_mime_type,created_by,care_purpose)
  VALUES(asset_id,ctx.tenant_id,'uploading',p_byte_size,p_mime_type,ctx.actor_id,p_purpose);
  RETURN asset_id;
END;
$$;
CREATE FUNCTION public.start_care_media_upload(p_tenant_id uuid,p_purpose text,p_byte_size bigint,p_mime_type text)
RETURNS uuid LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
  SELECT tenant_guard.start_care_media_upload(p_tenant_id,p_purpose,p_byte_size,p_mime_type);
$$;
REVOKE ALL ON FUNCTION tenant_guard.start_care_media_upload(uuid,text,bigint,text),public.start_care_media_upload(uuid,text,bigint,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_care_media_upload(uuid,text,bigint,text),public.start_care_media_upload(uuid,text,bigint,text) TO authenticated;
ALTER FUNCTION tenant_guard.start_care_media_upload(uuid,text,bigint,text) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- NULL is a different lane. A care upload awaiting attachment can be previewed only by its author.
CREATE FUNCTION private.care_image_access(p_asset_id uuid,p_finalizing boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN a.care_purpose IS NULL THEN NULL ELSE
   a.tenant_id = (SELECT authz.current_tenant_id()) AND t.status='active'
   AND (SELECT authz.assignment_is('staff',ARRAY['member_care']::authz.staff_role[]))
   AND (SELECT authz.assignment_holds('care.access'))
   AND CASE WHEN p_finalizing THEN a.status IN ('uploading','ready') AND a.created_by=(SELECT auth.uid())
            ELSE a.status='ready' AND (
               a.created_by=(SELECT auth.uid()) OR
               (a.care_purpose='care-thread' AND EXISTS (
                 SELECT 1 FROM public.media_uses u WHERE u.tenant_id=a.tenant_id AND u.asset_id=a.id AND u.care_activity_id IS NOT NULL))
            ) END END
 FROM public.media_assets a JOIN public.tenants t ON t.id=a.tenant_id WHERE a.id=p_asset_id;
$$;
CREATE FUNCTION public.admit_care_media_finalize(p_asset_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT COALESCE(private.care_image_access(p_asset_id,true),false);
$$;
ALTER FUNCTION private.care_image_access(uuid,boolean) OWNER TO postgres;
ALTER FUNCTION public.admit_care_media_finalize(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.care_image_access(uuid,boolean) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION public.admit_care_media_finalize(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admit_care_media_finalize(uuid) TO authenticated;

-- Bind real image nodes, using the owner and tenant from the parent. The asset lock
-- serializes this operation with the orphan sweeper. A failed attachment aborts the parent write.
CREATE FUNCTION private.sync_care_image_uses() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  body text;
  old_body text;
  purpose text;
  asset_id uuid;
  ids uuid[];
  doc jsonb;
  old_doc jsonb;
  markup xml;
  old_markup xml;
  old_srcs text[] := '{}';
  unmatched_src text;
  custody_pattern constant text := '^(?:/(?:admin|missionary))?/api/media/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?]variant=(?:w(?:320|960|1600))?)?$';
BEGIN
  IF TG_TABLE_NAME='member_care_activities' THEN
    body:=NEW.description; purpose:='care-thread';
    IF TG_OP='UPDATE' THEN old_body:=OLD.description; END IF;
  ELSE
    body:=NEW.content; purpose:='care-note';
    IF TG_OP='UPDATE' THEN old_body:=OLD.content; END IF;
  END IF;
  IF body IS JSON OBJECT THEN
    doc:=body::jsonb;
  ELSIF body ~* '<img(?:[[:space:]]|/|>)' AND pg_catalog.xml_is_well_formed_document('<care>' || body || '</care>') THEN
    markup:=XMLPARSE(DOCUMENT '<care>' || body || '</care>');
  ELSIF body ~* '<img(?:[[:space:]]|/|>)' THEN
    RAISE invalid_parameter_value USING MESSAGE='Care image markup must be normalized before saving';
  END IF;
  IF TG_OP='UPDATE' AND old_body IS NOT NULL THEN
    IF old_body IS JSON OBJECT THEN
      old_doc:=old_body::jsonb;
    ELSIF old_body ~* '<img(?:[[:space:]]|/|>)' AND pg_catalog.xml_is_well_formed_document('<care>' || old_body || '</care>') THEN
      old_markup:=XMLPARSE(DOCUMENT '<care>' || old_body || '</care>');
    END IF;
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT old_images.src) FILTER (WHERE old_images.src IS NOT NULL),'{}') INTO old_srcs
    FROM (
      WITH RECURSIVE nodes(node) AS (
        SELECT old_doc WHERE old_doc->>'type'='doc'
        UNION ALL
        SELECT child FROM nodes CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
          CASE WHEN pg_catalog.jsonb_typeof(node->'content')='array' THEN node->'content' ELSE '[]'::jsonb END
        ) child
      )
      SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node->>'type'='image'
      UNION ALL
      SELECT ref.src FROM XMLTABLE('//*[local-name()="img"]' PASSING old_markup COLUMNS src text PATH '@src') AS ref
      UNION ALL
      SELECT COALESCE(m[1], m[2]) AS src
      FROM pg_catalog.regexp_matches(
        CASE WHEN old_doc IS NULL AND old_markup IS NULL AND old_body ~* '<img[[:space:]]' THEN old_body ELSE '' END,
        '<img[[:space:]][^>]*[[:space:]]src[[:space:]]*=[[:space:]]*(?:"([^"]*)"|''([^'']*)'')',
        'gi'
      ) AS m
    ) old_images;
  END IF;
  WITH RECURSIVE nodes(node) AS (
    SELECT doc WHERE doc->>'type'='doc'
    UNION ALL
    SELECT child FROM nodes CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
      CASE WHEN pg_catalog.jsonb_typeof(node->'content')='array' THEN node->'content' ELSE '[]'::jsonb END
    ) child
  ),
  images AS (
    SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node->>'type'='image'
    UNION ALL
    SELECT ref.src FROM XMLTABLE('//*[local-name()="img"]' PASSING markup COLUMNS src text PATH '@src') AS ref
  )
  SELECT images.src INTO unmatched_src
  FROM images
  WHERE COALESCE(images.src, '') !~* custody_pattern
    AND (TG_OP = 'INSERT' OR images.src IS NULL OR NOT (images.src = ANY(old_srcs)))
  LIMIT 1;
  IF FOUND THEN
    RAISE invalid_parameter_value USING MESSAGE='Care image address must use media custody';
  END IF;
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT capture[1]::uuid ORDER BY capture[1]::uuid),'{}') INTO ids
  FROM (
    WITH RECURSIVE nodes(node) AS (
      SELECT doc WHERE doc->>'type'='doc'
      UNION ALL
      SELECT child FROM nodes CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        CASE WHEN pg_catalog.jsonb_typeof(node->'content')='array' THEN node->'content' ELSE '[]'::jsonb END
      ) child
    )
    SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node->>'type'='image'
    UNION ALL
    SELECT ref.src FROM XMLTABLE('//*[local-name()="img"]' PASSING markup COLUMNS src text PATH '@src') AS ref
  ) images
  CROSS JOIN LATERAL pg_catalog.regexp_matches(images.src, custody_pattern, 'i') capture;
  IF purpose='care-thread' THEN
    DELETE FROM public.media_uses u WHERE u.tenant_id=NEW.tenant_id AND u.care_activity_id=NEW.id AND NOT (u.asset_id=ANY(ids));
  ELSE
    DELETE FROM public.media_uses u WHERE u.tenant_id=NEW.tenant_id AND u.care_private_note_id=NEW.id AND NOT (u.asset_id=ANY(ids));
  END IF;
  FOREACH asset_id IN ARRAY ids LOOP
    PERFORM 1 FROM public.media_assets a WHERE a.id=asset_id AND a.tenant_id=NEW.tenant_id
       AND a.created_by=NEW.author_user_id AND a.care_purpose=purpose AND a.status='ready' FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege USING MESSAGE='Care image unavailable'; END IF;
    INSERT INTO public.media_uses(tenant_id,asset_id,created_by,care_activity_id,care_private_note_id)
    VALUES(NEW.tenant_id,asset_id,NEW.author_user_id,CASE WHEN purpose='care-thread' THEN NEW.id END,CASE WHEN purpose='care-note' THEN NEW.id END)
    ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.sync_care_image_uses() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER sync_care_images AFTER INSERT OR UPDATE OF description,author_user_id,tenant_id ON public.member_care_activities
FOR EACH ROW EXECUTE FUNCTION private.sync_care_image_uses();
CREATE TRIGGER sync_care_images AFTER INSERT OR UPDATE OF content,author_user_id,tenant_id ON public.member_care_private_notes
FOR EACH ROW EXECUTE FUNCTION private.sync_care_image_uses();

-- All three CMS commands lock assets as tenant_guard. A restrictive SELECT policy
-- removes care rows from the publish, contain and delete candidates before any side effect.
CREATE POLICY care_excluded_from_cms_commands ON public.media_assets AS RESTRICTIVE
FOR SELECT TO tenant_guard USING (care_purpose IS NULL);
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
   ORDER BY m.id
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.resolve_signed_in_media_tenant(p_asset_id UUID)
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
$$;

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
     AND private.care_image_access(p_asset_id, false) IS TRUE;
$$;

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
         u.care_activity_id IS NOT NULL OR u.care_private_note_id IS NOT NULL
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
       )
  );
$$;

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
         AND u.care_activity_id IS NULL AND u.care_private_note_id IS NULL
         AND u.post_id IS NULL
         AND u.profile_revision_id IS NULL
         AND u.release_id IS NULL
    );
$$;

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

  -- Lock before checking live uses in a fresh statement. A competing parent
  -- either commits its attachment first or observes the retired asset.
  FOR orphan_id IN
    SELECT a.id FROM public.media_assets a WHERE a.care_purpose IS NOT NULL AND a.status='ready'
      AND a.updated_at < v_now - INTERVAL '24 hours' AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id,a.id)
      ORDER BY a.updated_at,a.id LIMIT v_limit FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.media_assets a SET status='deleted',deleted_at=v_now,purge_after=v_now + INTERVAL '35 days',updated_at=v_now
      WHERE a.id=orphan_id AND a.status='ready' AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id,a.id);
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('abandoned_count', v_abandoned);
END;
$$;
COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
