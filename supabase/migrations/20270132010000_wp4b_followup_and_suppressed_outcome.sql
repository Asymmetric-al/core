-- AL-2678 / AL-2676: WP4b Member Care image custody follow-up + Train 10a T6.
--
-- Changes:
--   1. private.sync_care_image_uses():
--      - Case-insensitive XML/XPath extraction for <img>/<IMG>/<image>/<IMAGE>
--        elements and src/SRC attributes (rejecting duplicate mixed-case src
--        attributes and any srcset attribute on new care image elements).
--      - Treat JSON objects as TipTap documents only when top-level type = 'doc';
--        non-doc JSON objects and malformed JSON-looking strings fall through to
--        HTML/plain-text image validation.
--      - Fix the legacy non-XML HTML fallback src regex so first-attribute
--        <img src="..."> / <image src="..."> is extracted while data-src is ignored.
--      - Allow plain-text log_care_activity notes (member_care_activities rows
--        with title IS DISTINCT FROM 'Care thread update') to quote literal <img
--        text without tripping XML parsing, while continuing to reject real HTML
--        <img>/<image> tags carrying src/srcset attributes (quote-aware so quoted
--        '>' in alt=">" never terminates tag scanning). Re-create trigger
--        sync_care_images on public.member_care_activities to also fire on
--        UPDATE OF title.
--   2. public.fail_abandoned_media_uploads(uuid, integer, uuid):
--      - Supersede #3118's (20270129010000) 2-argument signature by adding
--        optional p_disposable_tenant_id UUID DEFAULT NULL (enforcing
--        private.is_disposable_environment(), ERRCODE 42501 when non-disposable)
--        and preserving all three sweeps — abandoned upload failure, care orphan
--        retirement, and donor-avatar orphan retirement — each scoped to
--        p_disposable_tenant_id when supplied so disposable test runs never
--        touch other tenants.
--   3. public.tenant_membership_invitations(uuid):
--      - Map email_send_logs status = 'bounced' with error_code = 'email.suppressed'
--        to 'suppressed' before the generic 'bounced' branch (Train 10a T6).
--
-- Locks acquired:
--   - SHARE ROW EXCLUSIVE on public.member_care_activities (DROP/CREATE TRIGGER
--     sync_care_images to cover UPDATE OF title).
--   - Routine catalog locks only on private.sync_care_image_uses(),
--     public.fail_abandoned_media_uploads, and
--     public.tenant_membership_invitations(uuid).
-- A lock or statement timeout rolls back the whole transaction.
--
-- Recovery:
--   SELECT
--     COALESCE(pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('private.sync_care_image_uses()')), '') LIKE '%translate(local-name()%"image"%'
--     AND COALESCE(pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('public.fail_abandoned_media_uploads(uuid,integer,uuid)')), '') LIKE '%donor_avatar_uploads%'
--     AND COALESCE(pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure('public.tenant_membership_invitations(uuid)')), '') LIKE '%email.suppressed%'
--     AND pg_catalog.to_regprocedure('public.fail_abandoned_media_uploads(uuid,integer,uuid)') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.fail_abandoned_media_uploads(uuid,integer)') IS NULL
--     AS committed;
--
-- Down (run inside a transaction only after rolling back application callers
-- that pass p_disposable_tenant_id to fail_abandoned_media_uploads):
--
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   SET LOCAL statement_timeout = '60s';
--
--   CREATE OR REPLACE FUNCTION private.sync_care_image_uses() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $down$
--   DECLARE
--     body text;
--     old_body text;
--     purpose text;
--     asset_id uuid;
--     ids uuid[];
--     doc jsonb;
--     old_doc jsonb;
--     markup xml;
--     old_markup xml;
--     old_srcs text[] := '{}';
--     unmatched_src text;
--     custody_pattern constant text := '^(?:/(?:admin|missionary))?/api/media/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?]variant=(?:w(?:320|960|1600))?)?$';
--   BEGIN
--     IF TG_TABLE_NAME='member_care_activities' THEN
--       body:=NEW.description; purpose:='care-thread';
--       IF TG_OP='UPDATE' THEN old_body:=OLD.description; END IF;
--     ELSE
--       body:=NEW.content; purpose:='care-note';
--       IF TG_OP='UPDATE' THEN old_body:=OLD.content; END IF;
--     END IF;
--     IF body IS JSON OBJECT THEN
--       doc:=body::jsonb;
--     ELSIF body ~* '<img(?:[[:space:]]|/|>)' AND pg_catalog.xml_is_well_formed_document('<care>' || body || '</care>') THEN
--       markup:=XMLPARSE(DOCUMENT '<care>' || body || '</care>');
--     ELSIF body ~* '<img(?:[[:space:]]|/|>)' THEN
--       RAISE invalid_parameter_value USING MESSAGE='Care image markup must be normalized before saving';
--     END IF;
--     IF TG_OP='UPDATE' AND old_body IS NOT NULL THEN
--       IF old_body IS JSON OBJECT THEN
--         old_doc:=old_body::jsonb;
--       ELSIF old_body ~* '<img(?:[[:space:]]|/|>)' AND pg_catalog.xml_is_well_formed_document('<care>' || old_body || '</care>') THEN
--         old_markup:=XMLPARSE(DOCUMENT '<care>' || old_body || '</care>');
--       END IF;
--       SELECT COALESCE(pg_catalog.array_agg(DISTINCT old_images.src) FILTER (WHERE old_images.src IS NOT NULL),'{}') INTO old_srcs
--       FROM (
--         WITH RECURSIVE nodes(node) AS (
--           SELECT old_doc WHERE old_doc->>'type'='doc'
--           UNION ALL
--           SELECT child FROM nodes CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
--             CASE WHEN pg_catalog.jsonb_typeof(node->'content')='array' THEN node->'content' ELSE '[]'::jsonb END
--           ) child
--         )
--         SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node->>'type'='image'
--         UNION ALL
--         SELECT ref.src FROM XMLTABLE('//*[local-name()="img"]' PASSING old_markup COLUMNS src text PATH '@src') AS ref
--         UNION ALL
--         SELECT COALESCE(m[1], m[2]) AS src
--         FROM pg_catalog.regexp_matches(
--           CASE WHEN old_doc IS NULL AND old_markup IS NULL AND old_body ~* '<img[[:space:]]' THEN old_body ELSE '' END,
--           '<img[[:space:]][^>]*[[:space:]]src[[:space:]]*=[[:space:]]*(?:"([^"]*)"|''([^'']*)'')',
--           'gi'
--         ) AS m
--       ) old_images;
--     END IF;
--     WITH RECURSIVE nodes(node) AS (
--       SELECT doc WHERE doc->>'type'='doc'
--       UNION ALL
--       SELECT child FROM nodes CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
--         CASE WHEN pg_catalog.jsonb_typeof(node->'content')='array' THEN node->'content' ELSE '[]'::jsonb END
--       ) child
--     ),
--     images AS (
--       SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node->>'type'='image'
--       UNION ALL
--       SELECT ref.src FROM XMLTABLE('//*[local-name()="img"]' PASSING markup COLUMNS src text PATH '@src') AS ref
--     )
--     SELECT images.src INTO unmatched_src
--     FROM images
--     WHERE COALESCE(images.src, '') !~* custody_pattern
--       AND (TG_OP = 'INSERT' OR images.src IS NULL OR NOT (images.src = ANY(old_srcs)))
--     LIMIT 1;
--     IF FOUND THEN
--       RAISE invalid_parameter_value USING MESSAGE='Care image address must use media custody';
--     END IF;
--     SELECT COALESCE(pg_catalog.array_agg(DISTINCT capture[1]::uuid ORDER BY capture[1]::uuid),'{}') INTO ids
--     FROM (
--       WITH RECURSIVE nodes(node) AS (
--         SELECT doc WHERE doc->>'type'='doc'
--         UNION ALL
--         SELECT child FROM nodes CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
--           CASE WHEN pg_catalog.jsonb_typeof(node->'content')='array' THEN node->'content' ELSE '[]'::jsonb END
--         ) child
--       )
--       SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node->>'type'='image'
--       UNION ALL
--       SELECT ref.src FROM XMLTABLE('//*[local-name()="img"]' PASSING markup COLUMNS src text PATH '@src') AS ref
--     ) images
--     CROSS JOIN LATERAL pg_catalog.regexp_matches(images.src, custody_pattern, 'i') capture;
--     IF purpose='care-thread' THEN
--       DELETE FROM public.media_uses u WHERE u.tenant_id=NEW.tenant_id AND u.care_activity_id=NEW.id AND NOT (u.asset_id=ANY(ids));
--     ELSE
--       DELETE FROM public.media_uses u WHERE u.tenant_id=NEW.tenant_id AND u.care_private_note_id=NEW.id AND NOT (u.asset_id=ANY(ids));
--     END IF;
--     FOREACH asset_id IN ARRAY ids LOOP
--       PERFORM 1 FROM public.media_assets a WHERE a.id=asset_id AND a.tenant_id=NEW.tenant_id
--          AND a.created_by=NEW.author_user_id AND a.care_purpose=purpose AND a.status='ready' FOR SHARE;
--       IF NOT FOUND THEN RAISE insufficient_privilege USING MESSAGE='Care image unavailable'; END IF;
--       INSERT INTO public.media_uses(tenant_id,asset_id,created_by,care_activity_id,care_private_note_id)
--       VALUES(NEW.tenant_id,asset_id,NEW.author_user_id,CASE WHEN purpose='care-thread' THEN NEW.id END,CASE WHEN purpose='care-note' THEN NEW.id END)
--       ON CONFLICT DO NOTHING;
--     END LOOP;
--     RETURN NEW;
--   END;
--   $down$;
--   ALTER FUNCTION private.sync_care_image_uses() OWNER TO postgres;
--   REVOKE ALL ON FUNCTION private.sync_care_image_uses() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
--
--   DROP TRIGGER sync_care_images ON public.member_care_activities;
--   CREATE TRIGGER sync_care_images AFTER INSERT OR UPDATE OF description,author_user_id,tenant_id ON public.member_care_activities
--   FOR EACH ROW EXECUTE FUNCTION private.sync_care_image_uses();
--
--   DROP FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER, UUID);
--   CREATE FUNCTION public.fail_abandoned_media_uploads(
--     p_fencing_token UUID,
--     p_limit INTEGER DEFAULT 100
--   )
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $down$
--   DECLARE
--     v_run public.media_purge_runs%ROWTYPE;
--     v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
--     v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 100), 500));
--     v_abandoned INTEGER := 0;
--     orphan_id UUID;
--   BEGIN
--     v_run := private.require_active_media_purge_run(p_fencing_token);
--     WITH candidates AS (
--       SELECT a.id
--         FROM public.media_assets AS a
--        WHERE a.status = 'uploading'
--          AND v_now > GREATEST(
--                a.created_at + INTERVAL '24 hours',
--                COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz)
--              )
--        ORDER BY a.created_at ASC, a.id ASC
--        LIMIT v_limit
--        FOR UPDATE SKIP LOCKED
--     ),
--     updated AS (
--       UPDATE public.media_assets AS a
--          SET status = 'failed',
--              failed_at = COALESCE(a.failed_at, v_now),
--              updated_at = v_now
--         FROM candidates AS c
--        WHERE a.id = c.id
--          AND a.status = 'uploading'
--          AND v_now > GREATEST(
--                a.created_at + INTERVAL '24 hours',
--                COALESCE(a.upload_token_expires_at, '-infinity'::timestamptz)
--              )
--       RETURNING a.id
--     )
--     SELECT pg_catalog.count(*)::integer INTO v_abandoned FROM updated;
--     FOR orphan_id IN
--       SELECT a.id FROM public.media_assets a WHERE a.care_purpose IS NOT NULL AND a.status='ready'
--         AND a.updated_at < v_now - INTERVAL '24 hours' AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id,a.id)
--         ORDER BY a.updated_at,a.id LIMIT v_limit FOR UPDATE SKIP LOCKED
--     LOOP
--       UPDATE public.media_assets a SET status='deleted',deleted_at=v_now,purge_after=v_now + INTERVAL '35 days',updated_at=v_now
--         WHERE a.id=orphan_id AND a.status='ready' AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id,a.id);
--     END LOOP;
--     FOR orphan_id IN
--       SELECT a.id
--         FROM public.media_assets AS a
--        WHERE a.status = 'ready'
--          AND a.updated_at < v_now - INTERVAL '24 hours'
--          AND EXISTS (
--            SELECT 1
--              FROM public.donor_avatar_uploads AS da
--             WHERE da.tenant_id = a.tenant_id
--               AND da.asset_id = a.id
--               AND NOT da.is_current
--          )
--          AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id)
--        ORDER BY a.updated_at, a.id
--        LIMIT v_limit
--        FOR UPDATE OF a SKIP LOCKED
--     LOOP
--       UPDATE public.media_assets AS a
--          SET status = 'deleted',
--              deleted_at = COALESCE(a.deleted_at, v_now),
--              purge_after = COALESCE(a.purge_after, v_now + INTERVAL '35 days'),
--              updated_at = v_now
--        WHERE a.id = orphan_id
--          AND a.status = 'ready'
--          AND EXISTS (
--            SELECT 1
--              FROM public.donor_avatar_uploads AS da
--             WHERE da.tenant_id = a.tenant_id
--               AND da.asset_id = a.id
--               AND NOT da.is_current
--          )
--          AND NOT private.media_asset_has_live_or_unknown_use(a.tenant_id, a.id);
--       IF FOUND THEN
--         UPDATE public.donor_avatar_uploads AS da
--            SET detached_at = COALESCE(da.detached_at, v_now)
--          WHERE da.asset_id = orphan_id
--            AND NOT da.is_current;
--       END IF;
--     END LOOP;
--     RETURN pg_catalog.jsonb_build_object('abandoned_count', v_abandoned);
--   END;
--   $down$;
--   ALTER FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) OWNER TO postgres;
--   REVOKE ALL ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
--   GRANT EXECUTE ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER) TO service_role;
--
--   CREATE OR REPLACE FUNCTION public.tenant_membership_invitations(p_tenant_id UUID)
--   RETURNS TABLE (
--     id UUID,
--     tenant_id UUID,
--     email TEXT,
--     role TEXT,
--     staff_role TEXT,
--     is_tenant_admin BOOLEAN,
--     purpose TEXT,
--     delivery_mode TEXT,
--     status TEXT,
--     expires_at TIMESTAMPTZ,
--     created_at TIMESTAMPTZ,
--     mail_delivery TEXT
--   )
--   LANGUAGE plpgsql
--   STABLE
--   PARALLEL UNSAFE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $down$
--   DECLARE
--     v_assignment UUID;
--   BEGIN
--     v_assignment := authz.caller_assignment(p_tenant_id, 'staff');
--     IF v_assignment IS NULL
--        OR NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_assignment))) THEN
--       RAISE EXCEPTION 'Forbidden: listing invitations requires people.manage_members in this tenant.'
--         USING ERRCODE = '42501';
--     END IF;
--     RETURN QUERY
--       SELECT
--         i.id, i.tenant_id, i.email, i.role::TEXT, i.staff_role::TEXT,
--         i.is_tenant_admin, i.purpose, i.delivery_mode, i.status,
--         i.expires_at, i.created_at,
--         CASE
--           WHEN r.id IS NULL THEN NULL
--           WHEN l.status IN ('sent','delivered') THEN 'sent'
--           WHEN l.status = 'bounced' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'bounce') THEN 'bounced'
--           WHEN l.status = 'complained' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'spam') THEN 'spam'
--           WHEN l.status = 'suppressed' AND l.error_code = 'do_not_contact' THEN 'do_not_contact'
--           WHEN l.status = 'suppressed' THEN 'suppressed'
--           WHEN l.status IN ('unknown','submitting') THEN 'uncertain'
--           WHEN l.status = 'not_sent' AND l.error_code = 'sender_missing' THEN 'sender_unready'
--           WHEN l.status IN ('failed','not_sent') THEN 'not_sent'
--           WHEN r.last_error_code = 'invitation_sender_unready' THEN 'sender_unready'
--           WHEN r.last_error_code = 'invitation_reissue_required' OR r.status = 'dead_letter' THEN 'not_sent'
--           ELSE 'waiting'
--         END
--       FROM public.membership_invitations AS i
--       LEFT JOIN public.workflow_dispatch_requests AS r
--         ON r.id = i.dispatch_id AND r.tenant_id = i.tenant_id AND r.subject_id = i.id::text
--         AND r.product_area = 'identity' AND r.subject_type = 'membership_invitation'
--         AND r.workflow_name = 'membership/invitation.requested'
--         AND i.status = 'issued' AND i.purpose = 'member_invite' AND i.delivery_mode = 'email'
--       LEFT JOIN public.email_send_logs AS l
--         ON l.tenant_id = r.tenant_id AND l.source_kind = 'auth_request' AND l.source_id = i.id
--         AND l.purpose = 'auth_invitation'
--         AND l.idempotency_key = 'auth/' || r.tenant_id::text || '/' || r.id::text || '/auth_invitation'
--       WHERE i.tenant_id = p_tenant_id
--       ORDER BY i.created_at DESC, i.id;
--   END;
--   $down$;
--   ALTER FUNCTION public.tenant_membership_invitations(UUID) OWNER TO postgres;
--   REVOKE ALL ON FUNCTION public.tenant_membership_invitations(UUID) FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION public.tenant_membership_invitations(UUID) TO authenticated;
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE OR REPLACE FUNCTION private.sync_care_image_uses()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  body text;
  old_body text;
  purpose text;
  is_plain_activity boolean;
  has_img_markup boolean;
  asset_id uuid;
  ids uuid[];
  candidate_doc jsonb;
  doc jsonb;
  old_doc jsonb;
  markup xml;
  old_markup xml;
  old_srcs text[] := '{}';
  unmatched_src text;
  custody_pattern constant text := '^(?:/(?:admin|missionary))?/api/media/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?]variant=(?:w(?:320|960|1600))?)?$';
  plain_activity_img_pattern constant text := '<(?:img|image)(?:[[:space:]]|/)+(?:(?:[^>"'']|"[^"]*"|''[^'']*'')*(?:[[:space:]/]|"[^"]*"|''[^'']*''))?(?:src|srcset)[[:space:]]*=';
  legacy_img_src_pattern constant text := '<(?:img|image)(?:[[:space:]]|/)+(?:[^[:space:]>=''"/]+(?:[[:space:]]*=[[:space:]]*(?:(?:"[^"]*"|''[^'']*'')[[:space:]/]*|[^[:space:]>"'']+[[:space:]/]+)|[[:space:]/]+))*src[[:space:]]*=[[:space:]]*(?:"([^"]*)"|''([^'']*)'')';
BEGIN
  IF TG_TABLE_NAME = 'member_care_activities' THEN
    body := NEW.description;
    purpose := 'care-thread';
    is_plain_activity := NEW.title IS DISTINCT FROM 'Care thread update';
    IF TG_OP = 'UPDATE' THEN old_body := OLD.description; END IF;
  ELSE
    body := NEW.content;
    purpose := 'care-note';
    is_plain_activity := false;
    IF TG_OP = 'UPDATE' THEN old_body := OLD.content; END IF;
  END IF;

  IF body IS JSON OBJECT THEN
    candidate_doc := body::jsonb;
    IF pg_catalog.jsonb_typeof(candidate_doc -> 'type') = 'string'
       AND candidate_doc ->> 'type' = 'doc' THEN
      doc := candidate_doc;
    END IF;
  END IF;

  IF doc IS NULL THEN
    has_img_markup := CASE
      WHEN is_plain_activity THEN body ~* plain_activity_img_pattern
      ELSE body ~* '<(?:img|image)(?:[[:space:]]|/|>)'
    END;
    IF has_img_markup AND pg_catalog.xml_is_well_formed_document('<care>' || body || '</care>') THEN
      markup := XMLPARSE(DOCUMENT '<care>' || body || '</care>');
    ELSIF has_img_markup THEN
      RAISE invalid_parameter_value USING MESSAGE = 'Care image markup must be normalized before saving';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND old_body IS NOT NULL THEN
    IF old_body IS JSON OBJECT THEN
      candidate_doc := old_body::jsonb;
      IF pg_catalog.jsonb_typeof(candidate_doc -> 'type') = 'string'
         AND candidate_doc ->> 'type' = 'doc' THEN
        old_doc := candidate_doc;
      END IF;
    END IF;
    IF old_doc IS NULL
       AND old_body ~* '<(?:img|image)(?:[[:space:]]|/|>)'
       AND pg_catalog.xml_is_well_formed_document('<care>' || old_body || '</care>') THEN
      old_markup := XMLPARSE(DOCUMENT '<care>' || old_body || '</care>');
    END IF;
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT old_images.src) FILTER (WHERE old_images.src IS NOT NULL), '{}')
      INTO old_srcs
    FROM (
      WITH RECURSIVE nodes(node) AS (
        SELECT old_doc WHERE old_doc IS NOT NULL
        UNION ALL
        SELECT child
        FROM nodes
        CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
          CASE WHEN pg_catalog.jsonb_typeof(node -> 'content') = 'array' THEN node -> 'content' ELSE '[]'::jsonb END
        ) child
      )
      SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node ->> 'type' = 'image'
      UNION ALL
      SELECT CASE WHEN ref.src_count = 1 THEN ref.src ELSE NULL END AS src
      FROM XMLTABLE(
        '//*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="img" or translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="image"]'
        PASSING old_markup
        COLUMNS
          src text PATH '(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="src"])[1]',
          src_count integer PATH 'count(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="src"])'
      ) AS ref
      UNION ALL
      SELECT COALESCE(m[1], m[2]) AS src
      FROM pg_catalog.regexp_matches(
        CASE WHEN old_doc IS NULL AND old_markup IS NULL AND old_body ~* '<(?:img|image)(?:[[:space:]]|/)' THEN old_body ELSE '' END,
        legacy_img_src_pattern,
        'gi'
      ) AS m
    ) old_images;
  END IF;

  WITH RECURSIVE nodes(node) AS (
    SELECT doc WHERE doc IS NOT NULL
    UNION ALL
    SELECT child
    FROM nodes
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
      CASE WHEN pg_catalog.jsonb_typeof(node -> 'content') = 'array' THEN node -> 'content' ELSE '[]'::jsonb END
    ) child
  ),
  images AS (
    SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node ->> 'type' = 'image'
    UNION ALL
    SELECT CASE WHEN ref.src_count = 1 AND ref.srcset_count = 0 THEN ref.src ELSE NULL END AS src
    FROM XMLTABLE(
      '//*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="img" or translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="image"]'
      PASSING markup
      COLUMNS
        src text PATH '(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="src"])[1]',
        src_count integer PATH 'count(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="src"])',
        srcset_count integer PATH 'count(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="srcset"])'
    ) AS ref
  )
  SELECT images.src INTO unmatched_src
  FROM images
  WHERE COALESCE(images.src, '') !~* custody_pattern
    AND (TG_OP = 'INSERT' OR images.src IS NULL OR NOT (images.src = ANY(old_srcs)))
  LIMIT 1;

  IF FOUND THEN
    RAISE invalid_parameter_value USING MESSAGE = 'Care image address must use media custody';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT capture[1]::uuid ORDER BY capture[1]::uuid), '{}')
    INTO ids
  FROM (
    WITH RECURSIVE nodes(node) AS (
      SELECT doc WHERE doc IS NOT NULL
      UNION ALL
      SELECT child
      FROM nodes
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        CASE WHEN pg_catalog.jsonb_typeof(node -> 'content') = 'array' THEN node -> 'content' ELSE '[]'::jsonb END
      ) child
    )
    SELECT node #>> '{attrs,src}' AS src FROM nodes WHERE node ->> 'type' = 'image'
    UNION ALL
    SELECT CASE WHEN ref.src_count = 1 AND ref.srcset_count = 0 THEN ref.src ELSE NULL END AS src
    FROM XMLTABLE(
      '//*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="img" or translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="image"]'
      PASSING markup
      COLUMNS
        src text PATH '(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="src"])[1]',
        src_count integer PATH 'count(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="src"])',
        srcset_count integer PATH 'count(@*[translate(local-name(),"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="srcset"])'
    ) AS ref
  ) images
  CROSS JOIN LATERAL pg_catalog.regexp_matches(images.src, custody_pattern, 'i') capture;

  IF purpose = 'care-thread' THEN
    DELETE FROM public.media_uses u
     WHERE u.tenant_id = NEW.tenant_id
       AND u.care_activity_id = NEW.id
       AND NOT (u.asset_id = ANY(ids));
  ELSE
    DELETE FROM public.media_uses u
     WHERE u.tenant_id = NEW.tenant_id
       AND u.care_private_note_id = NEW.id
       AND NOT (u.asset_id = ANY(ids));
  END IF;

  FOREACH asset_id IN ARRAY ids LOOP
    PERFORM 1
      FROM public.media_assets a
     WHERE a.id = asset_id
       AND a.tenant_id = NEW.tenant_id
       AND a.created_by = NEW.author_user_id
       AND a.care_purpose = purpose
       AND a.status = 'ready'
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE insufficient_privilege USING MESSAGE = 'Care image unavailable';
    END IF;
    INSERT INTO public.media_uses(tenant_id, asset_id, created_by, care_activity_id, care_private_note_id)
    VALUES (
      NEW.tenant_id,
      asset_id,
      NEW.author_user_id,
      CASE WHEN purpose = 'care-thread' THEN NEW.id END,
      CASE WHEN purpose = 'care-note' THEN NEW.id END
    )
    ON CONFLICT DO NOTHING;
  END LOOP;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.sync_care_image_uses() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_care_image_uses() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DROP TRIGGER sync_care_images ON public.member_care_activities;
CREATE TRIGGER sync_care_images
  AFTER INSERT OR UPDATE OF description, title, author_user_id, tenant_id
  ON public.member_care_activities
  FOR EACH ROW EXECUTE FUNCTION private.sync_care_image_uses();

DROP FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER);
CREATE FUNCTION public.fail_abandoned_media_uploads(
  p_fencing_token UUID,
  p_limit INTEGER DEFAULT 100,
  p_disposable_tenant_id UUID DEFAULT NULL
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
$$;

ALTER FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER, UUID) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.fail_abandoned_media_uploads(UUID, INTEGER, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.tenant_membership_invitations(p_tenant_id UUID)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  email TEXT,
  role TEXT,
  staff_role TEXT,
  is_tenant_admin BOOLEAN,
  purpose TEXT,
  delivery_mode TEXT,
  status TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  mail_delivery TEXT
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_assignment UUID;
BEGIN
  v_assignment := authz.caller_assignment(p_tenant_id, 'staff');
  IF v_assignment IS NULL
     OR NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_assignment))) THEN
    RAISE EXCEPTION 'Forbidden: listing invitations requires people.manage_members in this tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT
      i.id,
      i.tenant_id,
      i.email,
      i.role::TEXT,
      i.staff_role::TEXT,
      i.is_tenant_admin,
      i.purpose,
      i.delivery_mode,
      i.status,
      i.expires_at,
      i.created_at,
      CASE
        WHEN r.id IS NULL THEN NULL
        WHEN l.status IN ('sent','delivered') THEN 'sent'
        WHEN l.status = 'bounced' AND l.error_code = 'email.suppressed' THEN 'suppressed'
        WHEN l.status = 'bounced' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'bounce') THEN 'bounced'
        WHEN l.status = 'complained' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'spam') THEN 'spam'
        WHEN l.status = 'suppressed' AND l.error_code = 'do_not_contact' THEN 'do_not_contact'
        WHEN l.status = 'suppressed' THEN 'suppressed'
        WHEN l.status IN ('unknown','submitting') THEN 'uncertain'
        WHEN l.status = 'not_sent' AND l.error_code = 'sender_missing' THEN 'sender_unready'
        WHEN l.status IN ('failed','not_sent') THEN 'not_sent'
        WHEN r.last_error_code = 'invitation_sender_unready' THEN 'sender_unready'
        WHEN r.last_error_code = 'invitation_reissue_required' OR r.status = 'dead_letter' THEN 'not_sent'
        ELSE 'waiting'
      END
    FROM public.membership_invitations AS i
    LEFT JOIN public.workflow_dispatch_requests AS r
      ON r.id = i.dispatch_id AND r.tenant_id = i.tenant_id AND r.subject_id = i.id::text
      AND r.product_area = 'identity' AND r.subject_type = 'membership_invitation'
      AND r.workflow_name = 'membership/invitation.requested'
      AND i.status = 'issued' AND i.purpose = 'member_invite' AND i.delivery_mode = 'email'
    LEFT JOIN public.email_send_logs AS l
      ON l.tenant_id = r.tenant_id AND l.source_kind = 'auth_request' AND l.source_id = i.id
      AND l.purpose = 'auth_invitation'
      AND l.idempotency_key = 'auth/' || r.tenant_id::text || '/' || r.id::text || '/auth_invitation'
    WHERE i.tenant_id = p_tenant_id
    ORDER BY i.created_at DESC, i.id;
END;
$$;

COMMENT ON FUNCTION public.tenant_membership_invitations(UUID) IS
  'Non-secret listing of membership invitations for a tenant, callable only by '
  'a live staff assignment holding people.manage_members in an active tenant '
  '(AL-2676 WP3c, R6, Train 10a T6). Never exposes selector or verifier_digest.';

ALTER FUNCTION public.tenant_membership_invitations(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.tenant_membership_invitations(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tenant_membership_invitations(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
