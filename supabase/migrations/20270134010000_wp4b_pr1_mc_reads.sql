-- AL-2677 WP4b PR 1: Mission Control reads, member care account_links join, and CRM notes (#2768)
--
-- Purpose:
--   1. Ensure a valid btree index exists on public.missionaries (tenant_id, created_at DESC, id DESC) (C5).
--   2. Add postgres-owned SECURITY DEFINER staff readers (SET search_path = '', authenticated only):
--      - public.current_tenant_shell() -> (id, name, slug) gated on admin.dashboard.access (W4b-R20)
--      - public.admin_missionary_directory_rows(integer, integer) -> 7 non-care columns via parties/account_links (W4b-R22, W4b-R23)
--      - public.staff_post_authors(uuid[]) -> (post_id, author_public_name, author_photo) via worker_public_name_for
--   3. Update public.member_care_directory_rows to resolve linked profiles via public.account_links
--      instead of joining missionaries.profile_id.
--   4. Grant authenticated SELECT on public.mission_control_attention_items behind an authz.staff_read() policy.
--   5. Revoke direct authenticated INSERT on public.crm_notes, drop crm_notes_tenant_insert,
--      and update tenant_guard.create_crm_note to share-lock the tenant via private.share_lock_tenant
--      before locking the membership and to match actor_user_id on idempotent replay (#2768).
--
-- Locks:
--   SET LOCAL lock_timeout = '5s' bounds waits on routine, policy, grant, and index metadata locks.
--   On public.missionaries, idx_missionaries_tenant_created_at_id already satisfies the C5 index
--   definition on develop, so no new index build is taken unless absent.
--
-- Check begins
-- SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS fn,
--        pg_get_userbyid(p.proowner) AS owner,
--        p.prosecdef
--   FROM pg_proc p
--   JOIN pg_namespace n ON n.oid = p.pronamespace
--  WHERE (n.nspname = 'public' AND p.proname IN (
--          'current_tenant_shell',
--          'admin_missionary_directory_rows',
--          'staff_post_authors',
--          'member_care_directory_rows'
--        ))
--     OR (n.nspname = 'tenant_guard' AND p.proname = 'create_crm_note')
--  ORDER BY 1;
-- Check ends
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP FUNCTION IF EXISTS public.staff_post_authors(UUID[]);
-- DROP FUNCTION IF EXISTS public.admin_missionary_directory_rows(INTEGER, INTEGER);
-- DROP FUNCTION IF EXISTS public.current_tenant_shell();
-- DROP POLICY IF EXISTS "mission control attention items staff select" ON public.mission_control_attention_items;
-- REVOKE SELECT ON TABLE public.mission_control_attention_items FROM authenticated;
-- DROP INDEX IF EXISTS public.idx_missionaries_tenant_created_desc;
-- CREATE OR REPLACE FUNCTION public.member_care_directory_rows(
--   p_tenant_id UUID,
--   p_personnel_id UUID DEFAULT NULL,
--   p_limit INTEGER DEFAULT 250
-- )
-- RETURNS TABLE (
--   id UUID,
--   location TEXT,
--   timezone TEXT,
--   health_status TEXT,
--   last_check_in TIMESTAMPTZ,
--   manual_attention BOOLEAN,
--   region TEXT,
--   mission_field TEXT,
--   health_signals JSONB,
--   birth_date DATE,
--   first_name TEXT,
--   last_name TEXT,
--   full_name TEXT,
--   display_name TEXT,
--   avatar_url TEXT,
--   total_count BIGINT
-- )
-- LANGUAGE plpgsql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $down_care$
-- DECLARE
--   v_current_tenant UUID;
--   v_has_care BOOLEAN;
--   v_limit INTEGER;
-- BEGIN
--   IF p_tenant_id IS NULL THEN RETURN; END IF;
--   BEGIN
--     v_current_tenant := authz.current_tenant_id();
--     v_has_care := authz.assignment_holds('care.access');
--   EXCEPTION WHEN invalid_text_representation THEN
--     RETURN;
--   END;
--   IF v_current_tenant IS DISTINCT FROM p_tenant_id OR v_has_care IS NOT TRUE THEN RETURN; END IF;
--   v_limit := LEAST(GREATEST(COALESCE(p_limit, 250), 1), 250);
--   RETURN QUERY
--     SELECT m.id, m.location, m.timezone, m.health_status, m.last_check_in, m.manual_attention,
--            m.region, m.mission_field, m.health_signals, m.birth_date,
--            p.first_name, p.last_name, p.full_name,
--            CASE WHEN p.id IS NULL THEN pa.display_name ELSE p.display_name END,
--            p.avatar_url,
--            pg_catalog.count(*) OVER ()::BIGINT AS total_count
--       FROM public.missionaries AS m
--       LEFT JOIN public.profiles AS p ON p.id = m.profile_id
--       LEFT JOIN public.parties AS pa ON pa.tenant_id = m.tenant_id AND pa.id = m.party_id
--      WHERE m.tenant_id = p_tenant_id
--        AND (p_personnel_id IS NULL OR m.id = p_personnel_id)
--      ORDER BY m.created_at DESC, m.id DESC
--      LIMIT v_limit;
-- END;
-- $down_care$;
-- ALTER FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER) TO authenticated;
-- GRANT INSERT ON TABLE public.crm_notes TO authenticated;
-- CREATE POLICY crm_notes_tenant_insert ON public.crm_notes FOR INSERT TO authenticated
--   WITH CHECK (
--     tenant_id = (SELECT authz.current_tenant_id())
--     AND (SELECT authz.assignment_is('staff'::authz.membership_role))
--     AND (visibility <> 'restricted' OR (SELECT authz.assignment_is_tenant_admin()))
--     AND author_profile_id IN (SELECT authz.caller_profile_ids())
--   );
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
-- CREATE OR REPLACE FUNCTION tenant_guard.create_crm_note(
--   p_tenant_id UUID, p_idempotency_key UUID, p_title TEXT, p_body TEXT, p_visibility TEXT,
--   p_linked_record_id TEXT, p_linked_record_type TEXT, p_linked_record_label TEXT, p_request_id UUID
-- ) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $down_note$
-- DECLARE
--   v_ctx tenant_guard.command_context;
--   v_key TEXT; v_title TEXT; v_body TEXT; v_linked_id TEXT; v_linked_label TEXT;
--   v_profile_id UUID; v_note public.crm_notes%ROWTYPE; v_log_id UUID;
--   v_live BOOLEAN; v_admin BOOLEAN; v_capable BOOLEAN;
-- BEGIN
--   v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
--   SELECT m.is_tenant_admin INTO v_admin FROM authz.memberships AS m
--    WHERE m.id = v_ctx.assignment_id AND m.user_id = v_ctx.actor_id AND m.tenant_id = v_ctx.tenant_id
--      AND m.is_active AND m.revoked_at IS NULL FOR SHARE;
--   v_live := FOUND;
--   IF v_live IS NOT TRUE THEN RAISE EXCEPTION 'tenant_guard: the selected assignment is no longer a live assignment of the caller in this tenant' USING ERRCODE = '42501'; END IF;
--   v_capable := 'admin.crm.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));
--   IF v_capable IS NOT TRUE THEN RAISE EXCEPTION 'tenant_guard: the selected assignment no longer holds admin.crm.manage' USING ERRCODE = '42501'; END IF;
--   IF p_visibility = 'restricted' AND v_admin IS NOT TRUE THEN RAISE EXCEPTION 'tenant_guard: a restricted CRM note needs the tenant-administrator flag' USING ERRCODE = '42501'; END IF;
--   v_key := p_idempotency_key::TEXT;
--   v_title := pg_catalog.regexp_replace(p_title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
--   v_body := pg_catalog.regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
--   v_linked_id := NULLIF(pg_catalog.regexp_replace(p_linked_record_id, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
--   v_linked_label := NULLIF(pg_catalog.regexp_replace(p_linked_record_label, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
--   IF v_key IS NULL OR COALESCE(pg_catalog.char_length(v_title), 0) NOT BETWEEN 1 AND 160 OR COALESCE(pg_catalog.char_length(v_body), 0) NOT BETWEEN 1 AND 10000 OR p_visibility IS NULL OR p_visibility NOT IN ('standard', 'restricted') OR COALESCE(p_linked_record_type IN ('donor_profile', 'missionary_profile', 'organization'), p_linked_record_type IS NULL) IS NOT TRUE OR COALESCE(pg_catalog.char_length(v_linked_id), 0) > 160 OR COALESCE(pg_catalog.char_length(v_linked_label), 0) > 160 THEN
--     RAISE EXCEPTION 'tenant_guard: the CRM note is not valid' USING ERRCODE = '22023';
--   END IF;
--   v_profile_id := private.caller_profile_id();
--   IF v_profile_id IS NULL THEN RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501'; END IF;
--   INSERT INTO public.crm_notes (tenant_id, title, body, visibility, linked_record_id, linked_record_type, linked_record_label, author_profile_id, idempotency_key)
--   VALUES (v_ctx.tenant_id, v_title, v_body, p_visibility, v_linked_id, p_linked_record_type, v_linked_label, v_profile_id, v_key)
--   ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING * INTO v_note;
--   IF FOUND THEN
--     INSERT INTO public.crm_command_logs (tenant_id, actor_user_id, actor_profile_id, request_id, action, resource_type, resource_id, idempotency_key, status)
--     VALUES (v_ctx.tenant_id, v_ctx.actor_id, v_profile_id, p_request_id::TEXT, 'crm.note.create', 'note', v_note.id::TEXT, v_key, 'succeeded') RETURNING id INTO v_log_id;
--     RETURN pg_catalog.jsonb_build_object('note', pg_catalog.to_jsonb(v_note), 'commandLogId', v_log_id, 'duplicate', false);
--   END IF;
--   SELECT n.* INTO v_note FROM public.crm_notes AS n WHERE n.tenant_id = v_ctx.tenant_id AND n.idempotency_key = v_key AND n.author_profile_id = v_profile_id AND n.title = v_title AND n.body = v_body AND n.visibility = p_visibility AND (n.visibility <> 'restricted' OR v_admin IS TRUE) AND n.linked_record_id IS NOT DISTINCT FROM v_linked_id AND n.linked_record_type IS NOT DISTINCT FROM p_linked_record_type AND n.linked_record_label IS NOT DISTINCT FROM v_linked_label;
--   IF FOUND THEN
--     SELECT l.id INTO v_log_id FROM public.crm_command_logs AS l WHERE l.tenant_id = v_ctx.tenant_id AND l.idempotency_key = v_key AND l.action = 'crm.note.create' AND l.resource_id = v_note.id::TEXT;
--   END IF;
--   IF v_log_id IS NULL THEN RAISE EXCEPTION 'tenant_guard: this submission key was used for another CRM note' USING ERRCODE = '23505'; END IF;
--   RETURN pg_catalog.jsonb_build_object('note', pg_catalog.to_jsonb(v_note), 'commandLogId', v_log_id, 'duplicate', true);
-- END;
-- $down_note$;
-- REVOKE ALL ON FUNCTION tenant_guard.create_crm_note(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
-- GRANT EXECUTE ON FUNCTION tenant_guard.create_crm_note(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID) TO authenticated;
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
-- COMMIT;
-- SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $ensure_index$
DECLARE
  v_matching_count INTEGER;
  v_conflict_def TEXT;
BEGIN
  SELECT pg_catalog.pg_get_indexdef(i.indexrelid)
    INTO v_conflict_def
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS ic ON ic.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = ic.relnamespace
   WHERE n.nspname = 'public'
     AND ic.relname = 'idx_missionaries_tenant_created_desc'
     AND (
       i.indrelid <> 'public.missionaries'::regclass
       OR NOT i.indisvalid
       OR pg_catalog.pg_get_indexdef(i.indexrelid) !~ 'USING btree \(tenant_id, created_at DESC, id DESC\)$'
     );

  IF v_conflict_def IS NOT NULL THEN
    RAISE EXCEPTION 'public.idx_missionaries_tenant_created_desc exists with an unexpected definition: %', v_conflict_def;
  END IF;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_matching_count
    FROM pg_catalog.pg_index AS i
   WHERE i.indrelid = 'public.missionaries'::regclass
     AND i.indisvalid
     AND NOT i.indisunique
     AND i.indpred IS NULL
     AND pg_catalog.pg_get_indexdef(i.indexrelid) ~ 'USING btree \(tenant_id, created_at DESC, id DESC\)$';

  IF v_matching_count = 0 THEN
    CREATE INDEX idx_missionaries_tenant_created_desc
      ON public.missionaries (tenant_id, created_at DESC, id DESC);
  END IF;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_matching_count
    FROM pg_catalog.pg_index AS i
   WHERE i.indrelid = 'public.missionaries'::regclass
     AND i.indisvalid
     AND NOT i.indisunique
     AND i.indpred IS NULL
     AND pg_catalog.pg_get_indexdef(i.indexrelid) ~ 'USING btree \(tenant_id, created_at DESC, id DESC\)$';

  IF v_matching_count <> 1 THEN
    RAISE EXCEPTION 'expected exactly one valid (tenant_id, created_at DESC, id DESC) index on public.missionaries, found %', v_matching_count;
  END IF;
END;
$ensure_index$;

CREATE OR REPLACE FUNCTION public.current_tenant_shell()
RETURNS TABLE (
  id UUID,
  name TEXT,
  slug TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.id, t.name, t.slug
    FROM public.tenants AS t
   WHERE t.id = authz.current_tenant_id()
     AND t.status = 'active'
     AND authz.assignment_holds('admin.dashboard.access');
$$;

ALTER FUNCTION public.current_tenant_shell() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.current_tenant_shell()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_tenant_shell() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_missionary_directory_rows(
  p_limit INTEGER DEFAULT NULL,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  location TEXT,
  mission_field TEXT,
  full_name TEXT,
  display_name TEXT,
  has_profile BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    m.id,
    m.tenant_id,
    m.location,
    m.mission_field,
    CASE
      WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT
      ELSE p.full_name
    END AS full_name,
    CASE
      WHEN pa.security_level IN ('restricted', 'high_risk') THEN private.worker_public_name_for(m.tenant_id, m.id)
      ELSE p.display_name
    END AS display_name,
    (p.id IS NOT NULL) AS has_profile
  FROM public.missionaries AS m
  JOIN public.parties AS pa
    ON pa.tenant_id = m.tenant_id
   AND pa.id = m.party_id
  LEFT JOIN LATERAL (
    SELECT pr.id, pr.full_name, pr.display_name
      FROM public.account_links AS al
      JOIN public.profiles AS pr
        ON pr.user_id = al.user_id
     WHERE al.tenant_id = m.tenant_id
       AND al.party_id = m.party_id
     ORDER BY al.created_at ASC, al.id ASC
     LIMIT 1
  ) AS p ON TRUE
  WHERE m.tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_holds('admin.dashboard.access'))
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT CASE
    WHEN p_limit IS NULL THEN 1000
    ELSE LEAST(GREATEST(p_limit, 1), 200)
  END
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$$;

ALTER FUNCTION public.admin_missionary_directory_rows(INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_missionary_directory_rows(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_missionary_directory_rows(INTEGER, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.staff_post_authors(
  p_post_ids UUID[]
)
RETURNS TABLE (
  post_id UUID,
  author_public_name TEXT,
  author_photo TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    p.id AS post_id,
    private.worker_public_name_for(
      p.tenant_id,
      COALESCE(
        p.ministry_assignment_id,
        private.assignment_for_profile(p.tenant_id, p.missionary_id)
      )
    ) AS author_public_name,
    (
      SELECT '/api/media/' || r.photo_asset_id::TEXT
        FROM private.approved_worker_profile(
          p.tenant_id,
          COALESCE(
            p.ministry_assignment_id,
            private.assignment_for_profile(p.tenant_id, p.missionary_id)
          )
        ) AS r
       WHERE r.photo_asset_id IS NOT NULL
       LIMIT 1
    ) AS author_photo
  FROM public.posts AS p
  WHERE p.tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
    AND p_post_ids IS NOT NULL
    AND p.id = ANY (p_post_ids);
$$;

ALTER FUNCTION public.staff_post_authors(UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_post_authors(UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_post_authors(UUID[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.member_care_directory_rows(
  p_tenant_id UUID,
  p_personnel_id UUID DEFAULT NULL,
  p_limit INTEGER DEFAULT 250
)
RETURNS TABLE (
  id UUID,
  location TEXT,
  timezone TEXT,
  health_status TEXT,
  last_check_in TIMESTAMPTZ,
  manual_attention BOOLEAN,
  region TEXT,
  mission_field TEXT,
  health_signals JSONB,
  birth_date DATE,
  first_name TEXT,
  last_name TEXT,
  full_name TEXT,
  display_name TEXT,
  avatar_url TEXT,
  total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_current_tenant UUID;
  v_has_care BOOLEAN;
  v_limit INTEGER;
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_current_tenant := authz.current_tenant_id();
    v_has_care := authz.assignment_holds('care.access');
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_current_tenant IS DISTINCT FROM p_tenant_id OR v_has_care IS NOT TRUE THEN
    RETURN;
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 250), 1), 250);

  RETURN QUERY
    SELECT
      m.id,
      m.location,
      m.timezone,
      m.health_status,
      m.last_check_in,
      m.manual_attention,
      m.region,
      m.mission_field,
      m.health_signals,
      m.birth_date,
      p.first_name,
      p.last_name,
      p.full_name,
      CASE WHEN p.id IS NULL THEN pa.display_name ELSE p.display_name END,
      p.avatar_url,
      pg_catalog.count(*) OVER ()::BIGINT AS total_count
    FROM public.missionaries AS m
    LEFT JOIN public.parties AS pa
      ON pa.tenant_id = m.tenant_id
     AND pa.id = m.party_id
    LEFT JOIN LATERAL (
      SELECT
        pr.id,
        pr.first_name,
        pr.last_name,
        pr.full_name,
        pr.display_name,
        pr.avatar_url
      FROM public.account_links AS al
      JOIN public.profiles AS pr
        ON pr.user_id = al.user_id
      WHERE al.tenant_id = m.tenant_id
        AND al.party_id = m.party_id
      ORDER BY al.created_at ASC, al.id ASC
      LIMIT 1
    ) AS p ON TRUE
    WHERE m.tenant_id = p_tenant_id
      AND (p_personnel_id IS NULL OR m.id = p_personnel_id)
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER) TO authenticated;

GRANT SELECT ON TABLE public.mission_control_attention_items TO authenticated;
DROP POLICY IF EXISTS "mission control attention items staff select" ON public.mission_control_attention_items;
CREATE POLICY "mission control attention items staff select"
  ON public.mission_control_attention_items
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

REVOKE INSERT ON TABLE public.crm_notes FROM authenticated;
DROP POLICY IF EXISTS crm_notes_tenant_insert ON public.crm_notes;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_crm_note(
  p_tenant_id UUID,
  p_idempotency_key UUID,
  p_title TEXT,
  p_body TEXT,
  p_visibility TEXT,
  p_linked_record_id TEXT,
  p_linked_record_type TEXT,
  p_linked_record_label TEXT,
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_key TEXT;
  v_title TEXT;
  v_body TEXT;
  v_linked_id TEXT;
  v_linked_label TEXT;
  v_profile_id UUID;
  v_note public.crm_notes%ROWTYPE;
  v_log_id UUID;
  v_live BOOLEAN;
  v_admin BOOLEAN;
  v_capable BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: the tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.is_tenant_admin
    INTO v_admin
    FROM authz.memberships AS m
   WHERE m.id = v_ctx.assignment_id
     AND m.user_id = v_ctx.actor_id
     AND m.tenant_id = v_ctx.tenant_id
     AND m.is_active
     AND m.revoked_at IS NULL
     FOR SHARE;
  v_live := FOUND;

  IF v_live IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment is no longer a live assignment of the caller in this tenant'
      USING ERRCODE = '42501';
  END IF;

  v_capable := 'admin.crm.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF v_capable IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment no longer holds admin.crm.manage'
      USING ERRCODE = '42501';
  END IF;

  IF p_visibility = 'restricted' AND v_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: a restricted CRM note needs the tenant-administrator flag'
      USING ERRCODE = '42501';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_title := pg_catalog.regexp_replace(p_title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_body := pg_catalog.regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_linked_id := NULLIF(pg_catalog.regexp_replace(p_linked_record_id, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  v_linked_label := NULLIF(pg_catalog.regexp_replace(p_linked_record_label, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');

  IF v_key IS NULL
     OR COALESCE(pg_catalog.char_length(v_title), 0) NOT BETWEEN 1 AND 160
     OR COALESCE(pg_catalog.char_length(v_body), 0) NOT BETWEEN 1 AND 10000
     OR p_visibility IS NULL
     OR p_visibility NOT IN ('standard', 'restricted')
     OR COALESCE(p_linked_record_type IN ('donor_profile', 'missionary_profile', 'organization'), p_linked_record_type IS NULL) IS NOT TRUE
     OR COALESCE(pg_catalog.char_length(v_linked_id), 0) > 160
     OR COALESCE(pg_catalog.char_length(v_linked_label), 0) > 160 THEN
    RAISE EXCEPTION 'tenant_guard: the CRM note is not valid'
      USING ERRCODE = '22023';
  END IF;

  v_profile_id := private.caller_profile_id();

  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.crm_notes (
    tenant_id,
    title,
    body,
    visibility,
    linked_record_id,
    linked_record_type,
    linked_record_label,
    author_profile_id,
    idempotency_key
  )
  VALUES (
    v_ctx.tenant_id,
    v_title,
    v_body,
    p_visibility,
    v_linked_id,
    p_linked_record_type,
    v_linked_label,
    v_profile_id,
    v_key
  )
  ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
  RETURNING * INTO v_note;

  IF FOUND THEN
    INSERT INTO public.crm_command_logs (
      tenant_id,
      actor_user_id,
      actor_profile_id,
      request_id,
      action,
      resource_type,
      resource_id,
      idempotency_key,
      status
    )
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      v_profile_id,
      p_request_id::TEXT,
      'crm.note.create',
      'note',
      v_note.id::TEXT,
      v_key,
      'succeeded'
    )
    RETURNING id INTO v_log_id;

    RETURN pg_catalog.jsonb_build_object(
      'note', pg_catalog.to_jsonb(v_note),
      'commandLogId', v_log_id,
      'duplicate', false
    );
  END IF;

  SELECT n.*
    INTO v_note
    FROM public.crm_notes AS n
   WHERE n.tenant_id = v_ctx.tenant_id
     AND n.idempotency_key = v_key
     AND n.author_profile_id = v_profile_id
     AND n.title = v_title
     AND n.body = v_body
     AND n.visibility = p_visibility
     AND (n.visibility <> 'restricted' OR v_admin IS TRUE)
     AND n.linked_record_id IS NOT DISTINCT FROM v_linked_id
     AND n.linked_record_type IS NOT DISTINCT FROM p_linked_record_type
     AND n.linked_record_label IS NOT DISTINCT FROM v_linked_label;

  IF FOUND THEN
    SELECT l.id
      INTO v_log_id
      FROM public.crm_command_logs AS l
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.actor_user_id = v_ctx.actor_id
       AND l.idempotency_key = v_key
       AND l.action = 'crm.note.create'
       AND l.resource_id = v_note.id::TEXT;
  END IF;

  IF v_log_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: this submission key was used for another CRM note'
      USING ERRCODE = '23505';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'note', pg_catalog.to_jsonb(v_note),
    'commandLogId', v_log_id,
    'duplicate', true
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_crm_note(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_crm_note(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
