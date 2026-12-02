-- AL-2680 (WP7 pull request 3, "Publish"): path normalization, worker safety
-- check, live-use media delete predicate, parties restriction withdrawal
-- trigger, Web Studio missionary/fund subject projections, and tenant_guard
-- publish / reach-default / withdraw / contain / delete_media_asset commands.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - SHARE ROW EXCLUSIVE on public.parties (CREATE TRIGGER parties_withdraw_site_releases)
--   - ACCESS SHARE on referenced tables (public.funds, public.media_uses,
--     public.ministry_profile_revisions, public.missionaries, public.parties,
--     public.posts, public.site_release_heads)
--   - Object locks on new functions and replaced tenant_guard.delete_media_asset
--
-- Recovery. Re-running fails at the first CREATE FUNCTION (42723) with no
-- partial change. This file has committed when this read-only check returns
-- true (false before it, never an error):
-- Check begins
--   SELECT to_regprocedure('public.request_site_publish(uuid,uuid,uuid,uuid,text,text,uuid,uuid,uuid[],uuid[],uuid,timestamp with time zone,text,text,uuid[],uuid[],text[],text[],jsonb,jsonb)') IS NOT NULL
--      AND to_regprocedure('public.fulfil_site_publish(uuid,uuid,uuid,text,jsonb,uuid[],uuid[],uuid[],uuid,timestamp with time zone,jsonb,text,uuid[],uuid[],text[],text[])') IS NOT NULL
--      AND to_regprocedure('public.withdraw_site_release(uuid,uuid,text,uuid,text,text)') IS NOT NULL
--      AND to_regprocedure('public.reveal_site_release(uuid,uuid,text)') IS NOT NULL
--      AND to_regprocedure('public.contain_media_asset(uuid,uuid,text)') IS NOT NULL
--      AND to_regprocedure('public.set_publication_reach_default(uuid,text,text)') IS NOT NULL
--      AND to_regprocedure('public.web_studio_missionary_subject(uuid,uuid)') IS NOT NULL
--      AND to_regprocedure('public.web_studio_fund_subject(uuid,uuid)') IS NOT NULL
--      AND to_regprocedure('public.web_studio_publish_hosts(uuid)') IS NOT NULL
--      AND to_regprocedure('public.web_studio_live_site_pages(uuid,uuid,text)') IS NOT NULL
--      AND to_regprocedure('public.web_studio_publish_hold(uuid,text,uuid)') IS NOT NULL
--      AND EXISTS (
--        SELECT 1 FROM pg_trigger
--         WHERE tgrelid = 'public.parties'::regclass
--           AND tgname = 'parties_withdraw_site_releases'
--           AND NOT tgisinternal
--      ) AS committed;
-- Check ends
--
-- Down (one transaction; run before 20261201010000's Down):
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.contain_media_asset(UUID, UUID, TEXT);
--   DROP FUNCTION public.reveal_site_release(UUID, UUID, TEXT);
--   DROP FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT);
--   DROP FUNCTION public.fulfil_site_publish(UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]);
--   DROP FUNCTION public.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB);
--   DROP FUNCTION public.set_publication_reach_default(UUID, TEXT, TEXT);
--   DROP FUNCTION public.web_studio_publish_hold(UUID, TEXT, UUID);
--   DROP FUNCTION public.web_studio_live_site_pages(UUID, UUID, TEXT);
--   DROP FUNCTION public.web_studio_publish_hosts(UUID);
--   DROP FUNCTION public.web_studio_fund_subject(UUID, UUID);
--   DROP FUNCTION public.web_studio_missionary_subject(UUID, UUID);
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.contain_media_asset(UUID, UUID, TEXT);
--   DROP FUNCTION tenant_guard.reveal_site_release(UUID, UUID, TEXT);
--   DROP FUNCTION tenant_guard.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT);
--   DROP FUNCTION tenant_guard.fulfil_site_publish(UUID, UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]);
--   DROP FUNCTION tenant_guard.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB);
--   DROP FUNCTION tenant_guard.set_publication_reach_default(UUID, TEXT, TEXT);
--   CREATE OR REPLACE FUNCTION tenant_guard.delete_media_asset(
--     p_tenant_id UUID,
--     p_asset_id UUID
--   )
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_ctx tenant_guard.command_context;
--     v_tenant_status TEXT;
--     v_member_user_id UUID;
--     v_member_tenant_id UUID;
--     v_member_active BOOLEAN;
--     v_member_revoked_at TIMESTAMPTZ;
--     v_member_found BOOLEAN;
--     v_asset_found BOOLEAN;
--     v_now TIMESTAMPTZ;
--     v_purge_after TIMESTAMPTZ;
--     v_existing_id UUID;
--     v_existing_status TEXT;
--     v_existing_deleted_at TIMESTAMPTZ;
--     v_existing_purge_after TIMESTAMPTZ;
--   BEGIN
--     v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.edit');
--     IF p_asset_id IS NULL THEN
--       RAISE EXCEPTION 'media_delete: asset id is required' USING ERRCODE = '22004';
--     END IF;
--     v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
--     SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
--       INTO v_member_user_id, v_member_tenant_id, v_member_active, v_member_revoked_at
--       FROM authz.memberships AS m
--      WHERE m.id = v_ctx.assignment_id
--        AND m.tenant_id = v_ctx.tenant_id
--        FOR SHARE;
--     v_member_found := FOUND;
--     SELECT a.id, a.status, a.deleted_at, a.purge_after
--       INTO v_existing_id, v_existing_status, v_existing_deleted_at, v_existing_purge_after
--       FROM public.media_assets AS a
--      WHERE a.id = p_asset_id
--        AND a.tenant_id = v_ctx.tenant_id
--        AND NOT EXISTS (
--          SELECT 1 FROM public.ministry_media_uploads AS upload
--           WHERE upload.tenant_id = a.tenant_id AND upload.asset_id = a.id
--        )
--        FOR UPDATE;
--     v_asset_found := FOUND;
--     IF v_tenant_status IS DISTINCT FROM 'active' THEN
--       RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
--     END IF;
--     IF NOT v_member_found
--        OR v_member_user_id IS DISTINCT FROM v_ctx.actor_id
--        OR v_member_tenant_id IS DISTINCT FROM v_ctx.tenant_id
--        OR NOT COALESCE(v_member_active, false)
--        OR v_member_revoked_at IS NOT NULL THEN
--       RAISE EXCEPTION 'tenant_guard: the selected assignment is not a live assignment of the caller in this tenant'
--         USING ERRCODE = '42501';
--     END IF;
--     IF NOT ('web_studio.edit' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
--       RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
--         USING ERRCODE = '42501';
--     END IF;
--     IF NOT v_asset_found THEN
--       RAISE EXCEPTION 'media_delete: media asset not found' USING ERRCODE = 'P0002';
--     END IF;
--     IF v_existing_status = 'deleted' THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'asset_id', v_existing_id,
--         'tenant_id', v_ctx.tenant_id,
--         'status', 'deleted',
--         'deleted_at', v_existing_deleted_at,
--         'purge_after', v_existing_purge_after,
--         'already_deleted', true
--       );
--     END IF;
--     v_now := pg_catalog.now();
--     v_purge_after := v_now + INTERVAL '35 days';
--     UPDATE public.media_assets AS a
--        SET status = 'deleted',
--            deleted_at = v_now,
--            purge_after = v_purge_after,
--            updated_at = v_now
--      WHERE a.id = p_asset_id
--        AND a.tenant_id = v_ctx.tenant_id;
--     RETURN pg_catalog.jsonb_build_object(
--       'asset_id', p_asset_id,
--       'tenant_id', v_ctx.tenant_id,
--       'status', 'deleted',
--       'deleted_at', v_now,
--       'purge_after', v_purge_after,
--       'already_deleted', false
--     );
--   END;
--   $$;
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   DROP TRIGGER parties_withdraw_site_releases ON public.parties;
--   DROP FUNCTION private.withdraw_restricted_site_releases();
--   DROP FUNCTION private.screen_publish_withheld_names(UUID, TEXT, JSONB, JSONB);
--   DROP FUNCTION private.extract_release_screened_text(TEXT, JSONB);
--   DROP FUNCTION private.withheld_folded_names_for_parties(UUID, UUID[]);
--   DROP FUNCTION private.fold_name_for_screening(TEXT);
--   DROP FUNCTION private.resolve_referenced_page_targets(UUID, UUID, TEXT, TEXT[]);
--   DROP FUNCTION private.extract_core_links_from_body(UUID, JSONB);
--   DROP FUNCTION private.is_core_publish_host(UUID, TEXT);
--   DROP FUNCTION private.media_asset_has_live_use(UUID, UUID);
--   DROP FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT);
--   DROP FUNCTION private.normalize_site_page_path(TEXT);
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 0. Every lock at once or none, never waiting while holding one.
DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.parties IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE private.party_restricted IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.ministry_profile_revisions IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.funds IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.account_links IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.missionaries IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.tenants IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.sites IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.site_domains IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.media_assets IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.media_uses IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.ministry_media_uploads IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.posts IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.publication_reach_defaults IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.publish_intents IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.site_releases IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.site_release_heads IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.audit_logs IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE authz.memberships IN ACCESS SHARE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp7_3_publish_commands_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this migration needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Start the release again: the migration runs again from the start.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

CREATE FUNCTION private.normalize_site_page_path(p_slug TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_segments TEXT[];
  v_seg TEXT;
  v_first TEXT;
  v_deeper BOOLEAN;
BEGIN
  IF p_slug IS NULL
     OR p_slug = ''
     OR pg_catalog.octet_length(p_slug) > 200 THEN
    RETURN NULL;
  END IF;
  IF p_slug = 'home' THEN
    RETURN '/' COLLATE "C";
  END IF;
  IF pg_catalog.left(p_slug, 1) = '/' OR pg_catalog.right(p_slug, 1) = '/' THEN
    RETURN NULL;
  END IF;
  v_segments := pg_catalog.string_to_array(p_slug, '/');
  IF pg_catalog.cardinality(v_segments) < 1 OR pg_catalog.cardinality(v_segments) > 10 THEN
    RETURN NULL;
  END IF;
  FOREACH v_seg IN ARRAY v_segments LOOP
    IF v_seg IS NULL
       OR pg_catalog.char_length(v_seg) < 1
       OR pg_catalog.char_length(v_seg) > 80
       OR (v_seg COLLATE "C") !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN
      RETURN NULL;
    END IF;
  END LOOP;
  v_first := v_segments[1];
  v_deeper := pg_catalog.cardinality(v_segments) > 1;
  IF v_first = ANY (ARRAY[
       '_next', 'admin', 'api', 'auth', 'checkout', 'cookies',
       'donor-dashboard', 'forgot-password', 'help', 'home', 'invite',
       'lang', 'login', 'maplibre', 'missionary', 'no-access',
       'privacy', 'register', 'sign', 'terms', 'web-studio'
     ])
     OR (v_first = 'give' AND v_deeper) THEN
    RETURN NULL;
  END IF;
  RETURN ('/' || p_slug) COLLATE "C";
END;
$$;
ALTER FUNCTION private.normalize_site_page_path(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.normalize_site_page_path(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.normalize_site_page_path(TEXT) TO tenant_guard;

CREATE FUNCTION private.is_core_publish_host(
  p_tenant_id UUID,
  p_host TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_host TEXT;
BEGIN
  IF p_host IS NULL OR pg_catalog.btrim(p_host) = '' THEN
    RETURN true;
  END IF;
  IF pg_catalog.octet_length(p_host) > 300 THEN
    RETURN false;
  END IF;
  v_host := pg_catalog.lower(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(p_host) COLLATE "C",
      '\.?(:[0-9]+)?$',
      ''
    )
  );
  IF v_host = '' THEN
    RETURN false;
  END IF;
  IF v_host = ANY (ARRAY[
    'asymmetric.al',
    'www.asymmetric.al',
    'admin.asymmetric.al',
    'donor.asymmetric.al',
    'missionary.asymmetric.al'
  ]) THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM public.site_domains AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.host = v_host
       AND d.state IN ('ready', 'active')
  );
END;
$$;
ALTER FUNCTION private.is_core_publish_host(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_core_publish_host(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_core_publish_host(UUID, TEXT) TO tenant_guard;

CREATE FUNCTION private.extract_core_links_from_body(
  p_tenant_id UUID,
  p_body JSONB
)
RETURNS TABLE (
  worker_ids UUID[],
  fund_ids UUID[],
  page_paths TEXT[]
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_workers UUID[] := '{}'::UUID[];
  v_funds UUID[] := '{}'::UUID[];
  v_paths TEXT[] := '{}'::TEXT[];
  v_href TEXT;
  v_after_scheme TEXT;
  v_authority TEXT;
  v_host TEXT;
  v_rest TEXT;
  v_no_frag TEXT;
  v_raw_path TEXT;
  v_raw_query TEXT;
  v_pair TEXT;
  v_eq_pos INTEGER;
  v_key TEXT;
  v_val TEXT;
  v_tok TEXT;
  v_segs TEXT[];
  v_clean_segs TEXT[];
  v_seg TEXT;
  v_slice TEXT[];
  v_slice_idx INTEGER;
  v_cand_id TEXT;
  v_page_segs TEXT[];
  v_page_path TEXT;
  v_uuid_re CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_locale_re CONSTANT TEXT := '^[a-z]{2}(-[a-z0-9]{2,8})?$';
BEGIN
  IF p_body IS NULL OR pg_catalog.jsonb_typeof(p_body) <> 'object' THEN
    RETURN QUERY SELECT '{}'::UUID[], '{}'::UUID[], '{}'::TEXT[];
    RETURN;
  END IF;

  FOR v_href IN
    WITH RECURSIVE nodes(val) AS (
      SELECT p_body
      UNION ALL
      SELECT CASE
        WHEN pg_catalog.jsonb_typeof(n.val) = 'object' THEN e.value
        WHEN pg_catalog.jsonb_typeof(n.val) = 'array' THEN a.elem
      END
      FROM nodes AS n
      LEFT JOIN LATERAL pg_catalog.jsonb_each(
        CASE WHEN pg_catalog.jsonb_typeof(n.val) = 'object' THEN n.val ELSE '{}'::JSONB END
      ) AS e(key, value) ON pg_catalog.jsonb_typeof(n.val) = 'object'
      LEFT JOIN LATERAL pg_catalog.jsonb_array_elements(
        CASE WHEN pg_catalog.jsonb_typeof(n.val) = 'array' THEN n.val ELSE '[]'::JSONB END
      ) AS a(elem) ON pg_catalog.jsonb_typeof(n.val) = 'array'
      WHERE pg_catalog.jsonb_typeof(n.val) IN ('object', 'array')
    )
    SELECT DISTINCT e.value
      FROM nodes AS n
      CROSS JOIN LATERAL pg_catalog.jsonb_each_text(n.val) AS e(key, value)
     WHERE pg_catalog.jsonb_typeof(n.val) = 'object'
       AND e.key IN ('primaryCtaHref', 'buttonHref', 'href', 'url')
       AND e.value IS NOT NULL
  LOOP
    v_href := pg_catalog.btrim(v_href);
    IF v_href = '' OR pg_catalog.left(v_href, 1) = '#' THEN
      CONTINUE;
    END IF;

    IF (v_href COLLATE "C") ~* '^https?://' THEN
      v_after_scheme := pg_catalog.regexp_replace(v_href, '^https?://', '', 'i');
      v_authority := pg_catalog.split_part(
        pg_catalog.split_part(
          pg_catalog.split_part(v_after_scheme, '/', 1),
          '?', 1
        ),
        '#', 1
      );
      v_host := pg_catalog.regexp_replace(v_authority, '^.*@', '');
      v_rest := pg_catalog.substr(v_after_scheme, pg_catalog.char_length(v_authority) + 1);
      IF v_rest = '' THEN
        v_rest := '/';
      END IF;
    ELSIF pg_catalog.left(v_href, 2) = '//' THEN
      v_after_scheme := pg_catalog.substr(v_href, 3);
      v_authority := pg_catalog.split_part(
        pg_catalog.split_part(
          pg_catalog.split_part(v_after_scheme, '/', 1),
          '?', 1
        ),
        '#', 1
      );
      v_host := pg_catalog.regexp_replace(v_authority, '^.*@', '');
      v_rest := pg_catalog.substr(v_after_scheme, pg_catalog.char_length(v_authority) + 1);
      IF v_rest = '' THEN
        v_rest := '/';
      END IF;
    ELSIF (v_href COLLATE "C") ~* '^[a-z][a-z0-9+.-]*:' THEN
      CONTINUE;
    ELSE
      v_host := NULL;
      v_rest := v_href;
    END IF;

    IF NOT private.is_core_publish_host(p_tenant_id, v_host) THEN
      CONTINUE;
    END IF;

    v_no_frag := pg_catalog.split_part(v_rest, '#', 1);
    v_raw_path := pg_catalog.split_part(v_no_frag, '?', 1);
    v_raw_query := CASE
      WHEN pg_catalog.strpos(v_no_frag, '?') > 0
        THEN pg_catalog.substr(v_no_frag, pg_catalog.strpos(v_no_frag, '?') + 1)
      ELSE ''
    END;

    IF v_raw_query <> '' THEN
      FOREACH v_pair IN ARRAY pg_catalog.string_to_array(v_raw_query, '&') LOOP
        v_eq_pos := pg_catalog.strpos(v_pair, '=');
        IF v_eq_pos <= 1 THEN
          CONTINUE;
        END IF;
        v_key := pg_catalog.lower(pg_catalog.btrim(pg_catalog.left(v_pair, v_eq_pos - 1)));
        v_val := pg_catalog.substr(v_pair, v_eq_pos + 1);
        v_val := pg_catalog.replace(v_val, '+', ' ');
        v_val := pg_catalog.regexp_replace(v_val, '%20', ' ', 'gi');
        v_val := pg_catalog.regexp_replace(v_val, '%2c', ',', 'gi');
        IF v_key = ANY (ARRAY[
          'missionary_id', 'workerid', 'missionaryid', 'worker_id',
          'assignmentid', 'assignment_id', 'ministry_assignment_id'
        ]) THEN
          FOREACH v_tok IN ARRAY pg_catalog.string_to_array(v_val, ',') LOOP
            v_tok := pg_catalog.lower(pg_catalog.btrim(v_tok));
            IF (v_tok COLLATE "C") ~ v_uuid_re THEN
              v_workers := v_workers || v_tok::UUID;
            END IF;
          END LOOP;
        ELSIF v_key = ANY (ARRAY['fund_id', 'fundid']) THEN
          FOREACH v_tok IN ARRAY pg_catalog.string_to_array(v_val, ',') LOOP
            v_tok := pg_catalog.lower(pg_catalog.btrim(v_tok));
            IF (v_tok COLLATE "C") ~ v_uuid_re THEN
              v_funds := v_funds || v_tok::UUID;
            END IF;
          END LOOP;
        END IF;
      END LOOP;
    END IF;

    v_clean_segs := '{}'::TEXT[];
    v_segs := pg_catalog.string_to_array(pg_catalog.btrim(v_raw_path, '/'), '/');
    IF v_segs IS NOT NULL THEN
      FOREACH v_seg IN ARRAY v_segs LOOP
        v_seg := pg_catalog.lower(
          pg_catalog.btrim(pg_catalog.regexp_replace(v_seg, '%20', ' ', 'gi'))
        );
        IF v_seg <> '' THEN
          v_clean_segs := v_clean_segs || v_seg;
        END IF;
      END LOOP;
    END IF;

    FOR v_slice_idx IN 1..3 LOOP
      IF v_slice_idx = 1 THEN
        v_slice := v_clean_segs;
      ELSIF v_slice_idx = 2 THEN
        IF pg_catalog.cardinality(v_clean_segs) >= 2
           AND ((v_clean_segs[1] COLLATE "C") ~ v_locale_re
                OR v_clean_segs[1] IN ('admin', 'missionary')) THEN
          v_slice := v_clean_segs[2:pg_catalog.cardinality(v_clean_segs)];
        ELSE
          CONTINUE;
        END IF;
      ELSE
        IF pg_catalog.cardinality(v_clean_segs) >= 3
           AND (
             ((v_clean_segs[1] COLLATE "C") ~ v_locale_re AND v_clean_segs[2] IN ('admin', 'missionary'))
             OR (v_clean_segs[1] IN ('admin', 'missionary') AND (v_clean_segs[2] COLLATE "C") ~ v_locale_re)
           ) THEN
          v_slice := v_clean_segs[3:pg_catalog.cardinality(v_clean_segs)];
        ELSE
          CONTINUE;
        END IF;
      END IF;

      IF pg_catalog.cardinality(v_slice) >= 2 THEN
        IF v_slice[1] IN ('workers', 'missionaries') THEN
          v_cand_id := v_slice[2];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] IN ('funds', 'projects') THEN
          v_cand_id := v_slice[2];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_funds := v_funds || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'care' AND v_slice[2] = 'directory' AND pg_catalog.cardinality(v_slice) >= 3 THEN
          v_cand_id := v_slice[3];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'api' AND v_slice[2] = 'missionaries' AND pg_catalog.cardinality(v_slice) >= 3 THEN
          v_cand_id := v_slice[3];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'api' AND v_slice[2] = 'admin' AND pg_catalog.cardinality(v_slice) >= 4
              AND v_slice[3] = 'workers' THEN
          v_cand_id := v_slice[4];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        ELSIF v_slice[1] = 'api' AND v_slice[2] = 'admin' AND pg_catalog.cardinality(v_slice) >= 5
              AND v_slice[3] = 'member-care' AND v_slice[4] = 'directory' THEN
          v_cand_id := v_slice[5];
          IF (v_cand_id COLLATE "C") ~ v_uuid_re THEN
            v_workers := v_workers || v_cand_id::UUID;
          END IF;
        END IF;
      END IF;
    END LOOP;

    v_page_segs := v_clean_segs;
    IF pg_catalog.cardinality(v_page_segs) >= 1
       AND (v_page_segs[1] COLLATE "C") ~ v_locale_re THEN
      v_page_segs := v_page_segs[2:pg_catalog.cardinality(v_page_segs)];
    END IF;
    IF pg_catalog.cardinality(v_page_segs) = 0
       OR (pg_catalog.cardinality(v_page_segs) = 1 AND v_page_segs[1] = 'home') THEN
      v_page_path := '/' COLLATE "C";
    ELSIF v_page_segs[1] NOT IN ('workers', 'missionaries', 'funds', 'projects', 'care') THEN
      v_page_path := private.normalize_site_page_path(
        pg_catalog.array_to_string(v_page_segs, '/')
      );
    ELSE
      v_page_path := NULL;
    END IF;
    IF v_page_path IS NOT NULL THEN
      v_paths := v_paths || v_page_path;
    END IF;
  END LOOP;

  RETURN QUERY
  SELECT
    COALESCE(
      (SELECT pg_catalog.array_agg(DISTINCT w ORDER BY w) FROM pg_catalog.unnest(v_workers) AS uw(w) WHERE w IS NOT NULL),
      '{}'::UUID[]
    ),
    COALESCE(
      (SELECT pg_catalog.array_agg(DISTINCT f ORDER BY f) FROM pg_catalog.unnest(v_funds) AS uf(f) WHERE f IS NOT NULL),
      '{}'::UUID[]
    ),
    COALESCE(
      (SELECT pg_catalog.array_agg(DISTINCT p ORDER BY p) FROM pg_catalog.unnest(v_paths) AS up(p) WHERE p IS NOT NULL),
      '{}'::TEXT[]
    );
END;
$$;
ALTER FUNCTION private.extract_core_links_from_body(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.extract_core_links_from_body(UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.extract_core_links_from_body(UUID, JSONB) TO tenant_guard;

CREATE FUNCTION private.resolve_referenced_page_targets(
  p_tenant_id UUID,
  p_site_id UUID,
  p_locale TEXT,
  p_paths TEXT[]
)
RETURNS TABLE (
  worker_ids UUID[],
  fund_ids UUID[]
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    COALESCE(
      pg_catalog.array_agg(DISTINCT r.ministry_assignment_id ORDER BY r.ministry_assignment_id)
        FILTER (WHERE r.ministry_assignment_id IS NOT NULL),
      '{}'::UUID[]
    ) AS worker_ids,
    COALESCE(
      pg_catalog.array_agg(DISTINCT r.fund_id ORDER BY r.fund_id)
        FILTER (WHERE r.fund_id IS NOT NULL),
      '{}'::UUID[]
    ) AS fund_ids
    FROM public.site_release_heads AS h
    JOIN public.site_releases AS r
      ON r.tenant_id = h.tenant_id
     AND r.id = h.release_id
   WHERE h.tenant_id = p_tenant_id
     AND h.site_id = p_site_id
     AND h.doc_kind = 'page'
     AND h.locale = p_locale
     AND h.status = 'live'
     AND h.path = ANY (COALESCE(p_paths, '{}'::TEXT[]));
$$;
ALTER FUNCTION private.resolve_referenced_page_targets(UUID, UUID, TEXT, TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.resolve_referenced_page_targets(UUID, UUID, TEXT, TEXT[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.resolve_referenced_page_targets(UUID, UUID, TEXT, TEXT[]) TO tenant_guard;

CREATE FUNCTION private.fold_name_for_screening(p_text TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v TEXT;
BEGIN
  IF p_text IS NULL THEN
    RETURN '';
  END IF;
  v := pg_catalog.regexp_replace(
    p_text,
    E'[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]+',
    '',
    'g'
  );
  v := normalize(v, NFKD);
  v := pg_catalog.regexp_replace(
    v,
    E'[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]+',
    '',
    'g'
  );
  v := pg_catalog.lower(v);
  v := pg_catalog.replace(v, 'ß', 'ss');
  v := pg_catalog.replace(v, 'æ', 'ae');
  v := pg_catalog.replace(v, 'œ', 'oe');
  v := pg_catalog.translate(v, 'øłđðþ', 'olddt');
  v := pg_catalog.regexp_replace(v, '[^[:alnum:]]+', ' ', 'g');
  RETURN pg_catalog.btrim(v);
END;
$$;
ALTER FUNCTION private.fold_name_for_screening(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.fold_name_for_screening(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.fold_name_for_screening(TEXT) TO tenant_guard;

CREATE FUNCTION private.web_address_segment_for_screening(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.left(
    pg_catalog.btrim(
      pg_catalog.regexp_replace(
        pg_catalog.lower(pg_catalog.btrim(COALESCE(p_text, ''))),
        '[^a-z0-9]+',
        '-',
        'g'
      ),
      '-'
    ),
    80
  );
$$;
ALTER FUNCTION private.web_address_segment_for_screening(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.web_address_segment_for_screening(TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.screened_address_lines(p_address TEXT)
RETURNS SETOF TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT ' ' || f.folded || ' '
    FROM (SELECT private.fold_name_for_screening(p_address) AS folded) AS f
   WHERE f.folded <> ''
  UNION
  SELECT '-' || s.seg || '-'
    FROM (
      SELECT private.web_address_segment_for_screening(raw_seg) AS seg
        FROM pg_catalog.regexp_split_to_table(
          pg_catalog.split_part(pg_catalog.split_part(COALESCE(p_address, ''), '#', 1), '?', 1),
          '/'
        ) AS raw_seg
    ) AS s
   WHERE s.seg <> '';
$$;
ALTER FUNCTION private.screened_address_lines(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.screened_address_lines(TEXT) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.withheld_folded_names_for_parties(
  p_tenant_id UUID,
  p_party_ids UUID[] DEFAULT NULL
)
RETURNS TEXT[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH target_workers AS (
    SELECT m.id AS worker_id,
           p.id AS party_id,
           m.profile_id,
           p.display_name,
           p.public_alias,
           p.do_not_publish,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.fold_name_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.web_address_segment_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias_slug
      FROM public.missionaries AS m
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE m.tenant_id = p_tenant_id
       AND (p_party_ids IS NULL OR p.id = ANY (p_party_ids))
       AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
  ),
  raw_names AS (
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.display_name AS raw_name
      FROM target_workers AS tw
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.public_alias AS raw_name
      FROM target_workers AS tw
     WHERE tw.do_not_publish IS TRUE
       AND tw.public_alias IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, pr.legal_name AS raw_name
      FROM target_workers AS tw
      JOIN private.party_restricted AS pr
        ON pr.tenant_id = p_tenant_id
       AND pr.party_id = tw.party_id
     WHERE pr.legal_name IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, prof_name.val AS raw_name
      FROM target_workers AS tw
      JOIN public.profiles AS prof
        ON prof.id = tw.profile_id
        OR EXISTS (
          SELECT 1
            FROM public.account_links AS al
           WHERE al.tenant_id = p_tenant_id
             AND al.party_id = tw.party_id
             AND al.user_id = prof.user_id
        )
      CROSS JOIN LATERAL (
        VALUES
          (prof.full_name),
          (prof.display_name),
          (CASE
             WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
              AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
               THEN pg_catalog.btrim(prof.first_name) || ' ' || pg_catalog.btrim(prof.last_name)
             ELSE NULL
           END),
          (CASE
             WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
              AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
               THEN pg_catalog.btrim(prof.last_name) || ', ' || pg_catalog.btrim(prof.first_name)
             ELSE NULL
           END)
      ) AS prof_name(val)
     WHERE prof_name.val IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, rev.display_name AS raw_name
      FROM target_workers AS tw
      JOIN public.ministry_profile_revisions AS rev
        ON rev.tenant_id = p_tenant_id
       AND rev.ministry_assignment_id = tw.worker_id
     WHERE rev.display_name IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, f.name AS raw_name
      FROM target_workers AS tw
      JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.missionary_id = tw.worker_id
       AND f.system_purpose IS NULL
     WHERE f.name IS NOT NULL
  ),
  folded_names AS (
    SELECT private.fold_name_for_screening(rn.raw_name) AS folded,
           private.web_address_segment_for_screening(rn.raw_name) AS addr_slug,
           rn.allowed_alias,
           rn.allowed_alias_slug
      FROM raw_names AS rn
     WHERE rn.raw_name IS NOT NULL
  ),
  patterns AS (
    SELECT ' ' || fn.folded || ' ' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
    UNION
    SELECT '-' || fn.addr_slug || '-' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND pg_catalog.strpos(fn.addr_slug, '-') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
       AND (fn.allowed_alias_slug IS NULL OR fn.addr_slug <> fn.allowed_alias_slug)
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT pt.pat ORDER BY pt.pat), '{}'::TEXT[])
    FROM patterns AS pt;
$$;
ALTER FUNCTION private.withheld_folded_names_for_parties(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withheld_folded_names_for_parties(UUID, UUID[]) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.lexical_inline_text(p_node JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_type TEXT;
  v_child JSONB;
  v_out TEXT := '';
BEGIN
  IF p_node IS NULL OR pg_catalog.jsonb_typeof(p_node) <> 'object' THEN
    RETURN '';
  END IF;
  v_type := COALESCE(p_node->>'type', '');
  IF v_type = 'text' THEN
    RETURN COALESCE(p_node->>'text', '');
  END IF;
  IF v_type IN ('linebreak', 'tab') THEN
    RETURN ' ';
  END IF;
  IF v_type IN (
    'root', 'paragraph', 'heading', 'list', 'listitem', 'quote',
    'horizontalrule', 'upload', 'relationship', 'table', 'tablerow',
    'tablecell', 'tableheader'
  ) THEN
    RETURN '';
  END IF;
  IF pg_catalog.jsonb_typeof(p_node->'children') = 'array' THEN
    FOR v_child IN
      SELECT t.elem
        FROM pg_catalog.jsonb_array_elements(p_node->'children') WITH ORDINALITY AS t(elem, idx)
       ORDER BY t.idx
    LOOP
      v_out := v_out || private.lexical_inline_text(v_child);
    END LOOP;
  END IF;
  RETURN v_out;
END;
$$;
ALTER FUNCTION private.lexical_inline_text(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lexical_inline_text(JSONB) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.walk_lexical_screened(p_node JSONB)
RETURNS TABLE (
  label_name TEXT,
  ord INTEGER,
  line TEXT
)
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_type TEXT;
  v_inline TEXT := '';
  v_folded TEXT;
  v_url TEXT;
  v_child JSONB;
BEGIN
  IF p_node IS NULL OR pg_catalog.jsonb_typeof(p_node) <> 'object' THEN
    RETURN;
  END IF;
  v_type := COALESCE(p_node->>'type', '');
  IF v_type = 'upload' THEN
    v_folded := private.fold_name_for_screening(p_node->>'alt');
    IF v_folded <> '' THEN
      label_name := 'image alt text';
      ord := 6;
      line := ' ' || v_folded || ' ';
      RETURN NEXT;
    END IF;
    RETURN;
  END IF;
  IF v_type IN ('link', 'autolink') THEN
    v_url := COALESCE(p_node->'fields'->>'url', p_node->>'url');
    IF NULLIF(v_url, '') IS NOT NULL THEN
      RETURN QUERY
        SELECT 'link address'::TEXT, 9::INTEGER, al.line
          FROM private.screened_address_lines(v_url) AS al(line);
    END IF;
  END IF;
  IF pg_catalog.jsonb_typeof(p_node->'children') = 'array' THEN
    IF v_type IN ('root', 'paragraph', 'heading', 'listitem', 'quote', 'tablecell', 'tableheader') THEN
      FOR v_child IN
        SELECT t.elem
          FROM pg_catalog.jsonb_array_elements(p_node->'children') WITH ORDINALITY AS t(elem, idx)
         ORDER BY t.idx
      LOOP
        v_inline := v_inline || private.lexical_inline_text(v_child);
      END LOOP;
      v_folded := private.fold_name_for_screening(v_inline);
      IF v_folded <> '' THEN
        label_name := 'page content';
        ord := 12;
        line := ' ' || v_folded || ' ';
        RETURN NEXT;
      END IF;
    END IF;
    FOR v_child IN
      SELECT t.elem
        FROM pg_catalog.jsonb_array_elements(p_node->'children') WITH ORDINALITY AS t(elem, idx)
       ORDER BY t.idx
    LOOP
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_lexical_screened(v_child) AS w;
    END LOOP;
  END IF;
END;
$$;
ALTER FUNCTION private.walk_lexical_screened(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.walk_lexical_screened(JSONB) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.walk_screened_json(
  p_label TEXT,
  p_ord INTEGER,
  p_key TEXT,
  p_val JSONB
)
RETURNS TABLE (
  label_name TEXT,
  ord INTEGER,
  line TEXT
)
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_type TEXT;
  v_folded TEXT;
  v_k TEXT;
  v_v JSONB;
  v_elem JSONB;
BEGIN
  IF p_val IS NULL THEN
    RETURN;
  END IF;
  v_type := pg_catalog.jsonb_typeof(p_val);
  IF v_type = 'string' THEN
    IF COALESCE(p_key, '') NOT IN (
      'schemaVersion', 'family', 'blockType', 'type', 'format',
      'linkType', 'relationTo', 'missionaryId', 'fundId',
      'mediaId', 'backgroundImageId', 'version',
      'openInNewTab', 'newTab', 'tag', 'listType', 'direction'
    ) THEN
      IF p_label IN ('page address', 'link address', 'navigation links') THEN
        RETURN QUERY
          SELECT p_label, p_ord, al.line
            FROM private.screened_address_lines(p_val #>> '{}') AS al(line);
      ELSE
        v_folded := private.fold_name_for_screening(p_val #>> '{}');
        IF v_folded <> '' THEN
          label_name := p_label;
          ord := p_ord;
          line := ' ' || v_folded || ' ';
          RETURN NEXT;
        END IF;
      END IF;
    END IF;
    RETURN;
  END IF;
  IF v_type = 'object' THEN
    FOR v_k, v_v IN SELECT e.key, e.value FROM pg_catalog.jsonb_each(p_val) AS e(key, value) LOOP
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_screened_json(p_label, p_ord, v_k, v_v) AS w;
    END LOOP;
  ELSIF v_type = 'array' THEN
    FOR v_elem IN SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_val) AS a(elem) LOOP
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_screened_json(p_label, p_ord, p_key, v_elem) AS w;
    END LOOP;
  END IF;
END;
$$;
ALTER FUNCTION private.walk_screened_json(TEXT, INTEGER, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.walk_screened_json(TEXT, INTEGER, TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.extract_screened_entries(
  p_doc_kind TEXT,
  p_path TEXT,
  p_body JSONB
)
RETURNS TABLE (
  label_name TEXT,
  ord INTEGER,
  line TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_folded TEXT;
  v_blk JSONB;
  v_k TEXT;
  v_v JSONB;
  v_lbl TEXT;
  v_ord INTEGER;
  v_nav JSONB;
BEGIN
  IF p_doc_kind = 'navigation' THEN
    IF p_body IS NULL OR pg_catalog.jsonb_typeof(p_body) <> 'object' THEN
      RETURN;
    END IF;
    IF p_body ? 'label' THEN
      v_folded := private.fold_name_for_screening(p_body->>'label');
      IF v_folded <> '' THEN
        label_name := 'navigation title';
        ord := 13;
        line := ' ' || v_folded || ' ';
        RETURN NEXT;
      END IF;
    END IF;
    IF pg_catalog.jsonb_typeof(p_body->'items') = 'array' THEN
      FOR v_nav IN SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_body->'items') AS a(elem) LOOP
        IF pg_catalog.jsonb_typeof(v_nav) = 'object' THEN
          IF v_nav ? 'label' THEN
            v_folded := private.fold_name_for_screening(v_nav->>'label');
            IF v_folded <> '' THEN
              label_name := 'navigation items';
              ord := 13;
              line := ' ' || v_folded || ' ';
              RETURN NEXT;
            END IF;
          END IF;
          IF v_nav ? 'href' THEN
            RETURN QUERY
              SELECT 'navigation links'::TEXT, 14::INTEGER, al.line
                FROM private.screened_address_lines(v_nav->>'href') AS al(line);
          END IF;
        END IF;
      END LOOP;
    END IF;
    RETURN;
  END IF;

  IF p_path IS NOT NULL THEN
    RETURN QUERY
      SELECT 'page address'::TEXT, 2::INTEGER, al.line
        FROM private.screened_address_lines(p_path) AS al(line);
  END IF;

  IF p_body IS NULL OR pg_catalog.jsonb_typeof(p_body) <> 'object' THEN
    RETURN;
  END IF;

  IF p_body ? 'title' THEN
    v_folded := private.fold_name_for_screening(p_body->>'title');
    IF v_folded <> '' THEN
      label_name := 'page title';
      ord := 1;
      line := ' ' || v_folded || ' ';
      RETURN NEXT;
    END IF;
  END IF;
  IF p_body ? 'slug' THEN
    RETURN QUERY
      SELECT 'page address'::TEXT, 2::INTEGER, al.line
        FROM private.screened_address_lines(p_body->>'slug') AS al(line);
  END IF;
  IF p_body ? 'path' THEN
    RETURN QUERY
      SELECT 'page address'::TEXT, 2::INTEGER, al.line
        FROM private.screened_address_lines(p_body->>'path') AS al(line);
  END IF;
  IF p_body ? 'summary' THEN
    v_folded := private.fold_name_for_screening(p_body->>'summary');
    IF v_folded <> '' THEN
      label_name := 'page summary';
      ord := 3;
      line := ' ' || v_folded || ' ';
      RETURN NEXT;
    END IF;
  END IF;
  IF p_body ? 'seoDescription' THEN
    v_folded := private.fold_name_for_screening(p_body->>'seoDescription');
    IF v_folded <> '' THEN
      label_name := 'search description';
      ord := 4;
      line := ' ' || v_folded || ' ';
      RETURN NEXT;
    END IF;
  END IF;

  IF pg_catalog.jsonb_typeof(p_body->'blocks') = 'array' THEN
    FOR v_blk IN SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_body->'blocks') AS a(elem) LOOP
      IF pg_catalog.jsonb_typeof(v_blk) <> 'object' THEN
        CONTINUE;
      END IF;
      FOR v_k, v_v IN SELECT e.key, e.value FROM pg_catalog.jsonb_each(v_blk) AS e(key, value) LOOP
        IF pg_catalog.jsonb_typeof(v_v) = 'object' AND (v_v ? 'root' OR v_v->>'type' = 'root') THEN
          RETURN QUERY
            SELECT w.label_name, w.ord, w.line
              FROM private.walk_lexical_screened(CASE WHEN v_v ? 'root' THEN v_v->'root' ELSE v_v END) AS w;
        ELSE
          v_lbl := CASE v_k
            WHEN 'eyebrow' THEN 'block heading'
            WHEN 'headline' THEN 'block heading'
            WHEN 'subheading' THEN 'block heading'
            WHEN 'heading' THEN 'block heading'
            WHEN 'title' THEN 'block heading'
            WHEN 'backgroundImageAlt' THEN 'image alt text'
            WHEN 'mediaAlt' THEN 'image alt text'
            WHEN 'mediaCaption' THEN 'image caption'
            WHEN 'primaryCtaLabel' THEN 'button label'
            WHEN 'buttonLabel' THEN 'button label'
            WHEN 'primaryCtaHref' THEN 'link address'
            WHEN 'buttonHref' THEN 'link address'
            WHEN 'href' THEN 'link address'
            WHEN 'url' THEN 'link address'
            WHEN 'quote' THEN 'testimonial'
            WHEN 'attribution' THEN 'testimonial'
            WHEN 'role' THEN 'testimonial'
            WHEN 'items' THEN CASE WHEN v_blk->>'blockType' = 'faq' THEN 'FAQ' ELSE 'page content' END
            ELSE 'page content'
          END;
          v_ord := CASE v_k
            WHEN 'eyebrow' THEN 5
            WHEN 'headline' THEN 5
            WHEN 'subheading' THEN 5
            WHEN 'heading' THEN 5
            WHEN 'title' THEN 5
            WHEN 'backgroundImageAlt' THEN 6
            WHEN 'mediaAlt' THEN 6
            WHEN 'mediaCaption' THEN 7
            WHEN 'primaryCtaLabel' THEN 8
            WHEN 'buttonLabel' THEN 8
            WHEN 'primaryCtaHref' THEN 9
            WHEN 'buttonHref' THEN 9
            WHEN 'href' THEN 9
            WHEN 'url' THEN 9
            WHEN 'quote' THEN 10
            WHEN 'attribution' THEN 10
            WHEN 'role' THEN 10
            WHEN 'items' THEN CASE WHEN v_blk->>'blockType' = 'faq' THEN 11 ELSE 12 END
            ELSE 12
          END;
          RETURN QUERY
            SELECT w.label_name, w.ord, w.line
              FROM private.walk_screened_json(v_lbl, v_ord, v_k, v_v) AS w;
        END IF;
      END LOOP;
    END LOOP;
  END IF;

  IF p_body ? 'content' THEN
    IF pg_catalog.jsonb_typeof(p_body->'content') = 'object'
       AND ((p_body->'content') ? 'root' OR p_body->'content'->>'type' = 'root') THEN
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_lexical_screened(
            CASE WHEN (p_body->'content') ? 'root' THEN p_body->'content'->'root' ELSE p_body->'content' END
          ) AS w;
    ELSE
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_screened_json('page content', 12, 'content', p_body->'content') AS w;
    END IF;
  END IF;

  FOR v_k, v_v IN SELECT e.key, e.value FROM pg_catalog.jsonb_each(p_body) AS e(key, value) LOOP
    IF v_k NOT IN (
      'title', 'slug', 'path', 'summary', 'seoDescription', 'blocks', 'content',
      'schemaVersion', 'family', 'missionaryId', 'fundId', 'legacyContentFallback'
    ) THEN
      RETURN QUERY
        SELECT w.label_name, w.ord, w.line
          FROM private.walk_screened_json('page content', 12, v_k, v_v) AS w;
    END IF;
  END LOOP;
END;
$$;
ALTER FUNCTION private.extract_screened_entries(TEXT, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.extract_screened_entries(TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.extract_release_screened_text(
  p_path TEXT,
  p_body JSONB
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    pg_catalog.string_agg(e.line, E'\n' ORDER BY e.line),
    ''
  )
    FROM (
      SELECT DISTINCT ent.line
        FROM private.extract_screened_entries(
               CASE
                 WHEN p_path IS NULL
                  AND p_body IS NOT NULL
                  AND p_body ? 'items'
                  AND NOT (p_body ? 'blocks')
                  AND NOT (p_body ? 'title')
                   THEN 'navigation'
                 ELSE 'page'
               END,
               p_path,
               p_body
             ) AS ent
       WHERE ent.line <> ''
    ) AS e;
$$;
ALTER FUNCTION private.extract_release_screened_text(TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.extract_release_screened_text(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.extract_release_screened_text(TEXT, JSONB) TO tenant_guard;

CREATE FUNCTION private.screen_publish_withheld_names(
  p_tenant_id UUID,
  p_page_slug TEXT,
  p_page_body JSONB,
  p_navigation_body JSONB
)
RETURNS TEXT[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_names TEXT[];
  v_fields TEXT[];
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN '{}'::TEXT[];
  END IF;

  v_names := private.withheld_folded_names_for_parties(p_tenant_id, NULL);
  IF pg_catalog.cardinality(v_names) = 0 THEN
    RETURN '{}'::TEXT[];
  END IF;

  WITH entries AS (
    SELECT ent.label_name, ent.ord, ent.line
      FROM private.extract_screened_entries('page', p_page_slug, p_page_body) AS ent
     WHERE p_page_slug IS NOT NULL OR p_page_body IS NOT NULL
    UNION ALL
    SELECT ent.label_name, ent.ord, ent.line
      FROM private.extract_screened_entries('navigation', NULL, p_navigation_body) AS ent
     WHERE p_navigation_body IS NOT NULL
  ),
  matched AS (
    SELECT DISTINCT e.label_name, e.ord
      FROM entries AS e
     WHERE EXISTS (
       SELECT 1
         FROM pg_catalog.unnest(v_names) AS u(pat)
        WHERE pg_catalog.strpos(e.line, u.pat) > 0
     )
  )
  SELECT COALESCE(pg_catalog.array_agg(m.label_name ORDER BY m.ord, m.label_name), '{}'::TEXT[])
    INTO v_fields
    FROM matched AS m;

  RETURN v_fields;
END;
$$;
ALTER FUNCTION private.screen_publish_withheld_names(UUID, TEXT, JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.screen_publish_withheld_names(UUID, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.screen_publish_withheld_names(UUID, TEXT, JSONB, JSONB) TO tenant_guard;

CREATE FUNCTION private.check_publish_worker_safety(
  p_tenant_id UUID,
  p_worker_ids UUID[],
  p_fund_ids UUID[],
  p_reach TEXT
)
RETURNS UUID[]
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_clean_funds UUID[];
  v_direct_workers UUID[];
  v_found_funds BIGINT;
  v_fund_workers UUID[];
  v_all_workers UUID[];
  v_found_workers BIGINT;
  v_missing_fund UUID;
  v_missing_worker UUID;
  v_no_party_worker UUID;
  v_ref_detail TEXT;
  v_party RECORD;
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
    INTO v_clean_funds
    FROM pg_catalog.unnest(COALESCE(p_fund_ids, '{}'::UUID[])) AS u(f_id)
   WHERE f_id IS NOT NULL;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w_id ORDER BY w_id), '{}'::UUID[])
    INTO v_direct_workers
    FROM pg_catalog.unnest(COALESCE(p_worker_ids, '{}'::UUID[])) AS u(w_id)
   WHERE w_id IS NOT NULL;

  IF pg_catalog.cardinality(v_clean_funds) > 0 THEN
    SELECT pg_catalog.count(*),
           COALESCE(pg_catalog.array_agg(DISTINCT f.missionary_id) FILTER (WHERE f.missionary_id IS NOT NULL), '{}'::UUID[])
      INTO v_found_funds, v_fund_workers
      FROM (
        SELECT f0.id, f0.missionary_id
          FROM public.funds AS f0
         WHERE f0.tenant_id = p_tenant_id
           AND f0.id = ANY (v_clean_funds)
           AND f0.system_purpose IS NULL
         ORDER BY f0.id
      ) AS f;
    IF v_found_funds <> pg_catalog.cardinality(v_clean_funds) THEN
      SELECT u.f_id
        INTO v_missing_fund
        FROM pg_catalog.unnest(v_clean_funds) AS u(f_id)
       WHERE NOT EXISTS (
         SELECT 1
           FROM public.funds AS f0
          WHERE f0.tenant_id = p_tenant_id
            AND f0.id = u.f_id
            AND f0.system_purpose IS NULL
       )
       ORDER BY u.f_id
       LIMIT 1;
      RAISE EXCEPTION 'Referenced fund is not available in this organization'
        USING ERRCODE = '42501',
              HINT = 'fund_unavailable',
              DETAIL = 'fund_id=' || v_missing_fund::TEXT;
    END IF;
  ELSE
    v_fund_workers := '{}'::UUID[];
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w_id ORDER BY w_id), '{}'::UUID[])
    INTO v_all_workers
    FROM pg_catalog.unnest(v_direct_workers || v_fund_workers) AS u(w_id)
   WHERE w_id IS NOT NULL;

  IF pg_catalog.cardinality(v_all_workers) = 0 THEN
    RETURN '{}'::UUID[];
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_found_workers
    FROM public.missionaries AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_all_workers);
  IF v_found_workers <> pg_catalog.cardinality(v_all_workers) THEN
    SELECT u.w_id
      INTO v_missing_worker
      FROM pg_catalog.unnest(v_all_workers) AS u(w_id)
     WHERE NOT EXISTS (
       SELECT 1
         FROM public.missionaries AS m0
        WHERE m0.tenant_id = p_tenant_id
          AND m0.id = u.w_id
     )
     ORDER BY u.w_id
     LIMIT 1;
    RAISE EXCEPTION 'Referenced missionary is not available in this organization'
      USING ERRCODE = '42501',
            HINT = 'worker_unavailable',
            DETAIL = 'worker_id=' || v_missing_worker::TEXT;
  END IF;

  FOR v_party IN
    SELECT p.id, p.security_level, p.security_level_source, p.do_not_publish
      FROM public.parties AS p
     WHERE p.tenant_id = p_tenant_id
       AND p.id IN (
         SELECT m.party_id
           FROM public.missionaries AS m
          WHERE m.tenant_id = p_tenant_id
            AND m.id = ANY (v_all_workers)
            AND m.party_id IS NOT NULL
       )
     ORDER BY p.id
       FOR SHARE
  LOOP
    IF v_party.do_not_publish IS TRUE
       OR v_party.security_level_source = 'unreviewed_default'
       OR (p_reach = 'listed' AND v_party.security_level IN ('restricted', 'high_risk')) THEN
      SELECT COALESCE(
        (
          SELECT 'worker_id=' || m.id::TEXT
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.party_id = v_party.id
             AND m.id = ANY (v_direct_workers)
           ORDER BY m.id
           LIMIT 1
        ),
        (
          SELECT 'fund_id=' || f.id::TEXT
            FROM public.funds AS f
            JOIN public.missionaries AS m
              ON m.tenant_id = f.tenant_id
             AND m.id = f.missionary_id
           WHERE f.tenant_id = p_tenant_id
             AND f.id = ANY (v_clean_funds)
             AND m.party_id = v_party.id
           ORDER BY f.id
           LIMIT 1
        ),
        (
          SELECT 'worker_id=' || m.id::TEXT
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.party_id = v_party.id
             AND m.id = ANY (v_all_workers)
           ORDER BY m.id
           LIMIT 1
        )
      ) INTO v_ref_detail;
    END IF;
    IF v_party.do_not_publish IS TRUE THEN
      RAISE EXCEPTION 'Cannot publish a worker marked do not publish'
        USING ERRCODE = '42501', HINT = 'worker_do_not_publish', DETAIL = v_ref_detail;
    END IF;
    IF v_party.security_level_source = 'unreviewed_default' THEN
      RAISE EXCEPTION 'Confirm or change the worker security level before publishing'
        USING ERRCODE = '42501', HINT = 'worker_unreviewed_security_level', DETAIL = v_ref_detail;
    END IF;
    IF p_reach = 'listed' AND v_party.security_level IN ('restricted', 'high_risk') THEN
      RAISE EXCEPTION 'Restricted and high-risk workers cannot be published as listed'
        USING ERRCODE = '42501', HINT = 'worker_listed_restricted', DETAIL = v_ref_detail;
    END IF;
  END LOOP;

  SELECT m.id
    INTO v_no_party_worker
    FROM public.missionaries AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_all_workers)
     AND m.party_id IS NULL
   ORDER BY m.id
   LIMIT 1;
  IF v_no_party_worker IS NOT NULL THEN
    RAISE EXCEPTION 'Referenced missionary has no safety record'
      USING ERRCODE = '42501',
            HINT = 'worker_no_party',
            DETAIL = 'worker_id=' || v_no_party_worker::TEXT;
  END IF;

  RETURN v_all_workers;
END;
$$;
ALTER FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.check_publish_worker_safety(UUID, UUID[], UUID[], TEXT) TO tenant_guard;

CREATE FUNCTION private.media_asset_has_live_use(p_tenant_id UUID, p_asset_id UUID)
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
         (u.post_id IS NOT NULL AND EXISTS (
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
ALTER FUNCTION private.media_asset_has_live_use(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.media_asset_has_live_use(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.media_asset_has_live_use(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.withdraw_site_releases_for_parties(
  p_tenant_id UUID,
  p_party_ids UUID[],
  p_include_structural BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_restricted_parties UUID[];
  v_workers UUID[];
  v_withheld_names TEXT[];
BEGIN
  IF p_tenant_id IS NULL OR p_party_ids IS NULL OR pg_catalog.cardinality(p_party_ids) = 0 THEN
    RETURN;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT p.id), '{}'::UUID[]),
         COALESCE(pg_catalog.array_agg(DISTINCT m.id), '{}'::UUID[])
    INTO v_restricted_parties, v_workers
    FROM public.parties AS p
    JOIN public.missionaries AS m
      ON m.tenant_id = p.tenant_id
     AND m.party_id = p.id
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
     AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'));

  IF pg_catalog.cardinality(v_workers) = 0 THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
  ) THEN
    RETURN;
  END IF;

  v_withheld_names := private.withheld_folded_names_for_parties(p_tenant_id, v_restricted_parties);
  IF NOT p_include_structural AND pg_catalog.cardinality(v_withheld_names) = 0 THEN
    RETURN;
  END IF;

  WITH direct_heads AS (
    SELECT h.id
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id
       AND h.status = 'live'
       AND (
         (p_include_structural AND r.referenced_worker_ids && v_workers)
         OR (
           pg_catalog.cardinality(v_withheld_names) > 0
           AND EXISTS (
             SELECT 1
               FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
              WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
           )
         )
       )
  ),
  linked_target_pages AS (
    SELECT h.site_id, h.locale, h.path
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id
       AND h.doc_kind = 'page'
       AND h.status = 'live'
       AND h.path IS NOT NULL
       AND (
         (
           p_include_structural
           AND (
             r.ministry_assignment_id = ANY (v_workers)
             OR (
               r.fund_id IS NOT NULL
               AND EXISTS (
                 SELECT 1
                   FROM public.funds AS f
                  WHERE f.tenant_id = p_tenant_id
                    AND f.id = r.fund_id
                    AND f.missionary_id = ANY (v_workers)
               )
             )
           )
         )
         OR (
           pg_catalog.cardinality(v_withheld_names) > 0
           AND EXISTS (
             SELECT 1
               FROM private.screened_address_lines(h.path) AS al(line)
               JOIN pg_catalog.unnest(v_withheld_names) AS wn(pat)
                 ON pg_catalog.strpos(al.line, wn.pat) > 0
           )
         )
       )
  ),
  withdrawn_heads AS (
    SELECT dh.id
      FROM direct_heads AS dh
    UNION
    SELECT h2.id
      FROM linked_target_pages AS ltp
      JOIN public.site_release_heads AS h2
        ON h2.tenant_id = p_tenant_id
       AND h2.site_id = ltp.site_id
       AND h2.locale = ltp.locale
       AND h2.status = 'live'
      JOIN public.site_releases AS r2
        ON r2.tenant_id = h2.tenant_id
       AND r2.id = h2.release_id
     WHERE ltp.path = ANY (r2.referenced_page_paths)
  )
  UPDATE public.site_release_heads AS h
     SET status = 'withdrawn',
         release_id = NULL,
         path = NULL,
         withdrawal_cause = 'worker_restriction',
         head_revision = h.head_revision + 1,
         updated_at = pg_catalog.now()
   WHERE h.id IN (SELECT w.id FROM withdrawn_heads AS w);

  UPDATE public.site_release_heads AS h
     SET path = NULL,
         updated_at = pg_catalog.now()
   WHERE h.tenant_id = p_tenant_id
     AND h.status = 'withdrawn'
     AND h.path IS NOT NULL
     AND (
       (
         pg_catalog.cardinality(v_withheld_names) > 0
         AND EXISTS (
           SELECT 1
             FROM private.screened_address_lines(h.path) AS al(line)
             JOIN pg_catalog.unnest(v_withheld_names) AS wn(pat)
               ON pg_catalog.strpos(al.line, wn.pat) > 0
         )
       )
       OR EXISTS (
         SELECT 1
           FROM public.site_releases AS r
          WHERE r.tenant_id = h.tenant_id
            AND r.site_id = h.site_id
            AND r.doc_kind = h.doc_kind
            AND r.doc_id = h.doc_id
            AND r.locale = h.locale
            AND (
              (p_include_structural AND r.referenced_worker_ids && v_workers)
              OR (
                pg_catalog.cardinality(v_withheld_names) > 0
                AND EXISTS (
                  SELECT 1
                    FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                   WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
                )
              )
            )
       )
     );
END;
$$;
ALTER FUNCTION private.withdraw_site_releases_for_parties(UUID, UUID[], BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_site_releases_for_parties(UUID, UUID[], BOOLEAN) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.withdraw_restricted_site_releases()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_escalated BOOLEAN;
BEGIN
  v_escalated :=
    (NEW.security_level = 'restricted' AND OLD.security_level NOT IN ('restricted', 'high_risk'))
    OR (NEW.security_level = 'high_risk' AND OLD.security_level IS DISTINCT FROM 'high_risk')
    OR (NEW.do_not_publish IS TRUE AND OLD.do_not_publish IS NOT TRUE);
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.id], v_escalated);
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.withdraw_restricted_site_releases() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_restricted_site_releases() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER parties_withdraw_site_releases
  AFTER UPDATE OF security_level, do_not_publish, display_name, public_alias ON public.parties
  FOR EACH ROW
  WHEN (
    (NEW.security_level = 'restricted' AND OLD.security_level NOT IN ('restricted', 'high_risk'))
    OR (NEW.security_level = 'high_risk' AND OLD.security_level IS DISTINCT FROM 'high_risk')
    OR (NEW.do_not_publish IS TRUE AND OLD.do_not_publish IS NOT TRUE)
    OR (
      (NEW.do_not_publish IS TRUE OR NEW.security_level IN ('restricted', 'high_risk'))
      AND (
        NEW.display_name IS DISTINCT FROM OLD.display_name
        OR NEW.public_alias IS DISTINCT FROM OLD.public_alias
      )
    )
  )
  EXECUTE FUNCTION private.withdraw_restricted_site_releases();

CREATE FUNCTION private.withdraw_site_releases_on_party_restricted()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.legal_name IS NOT DISTINCT FROM OLD.legal_name THEN
    RETURN NULL;
  END IF;
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.party_id], FALSE);
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.withdraw_site_releases_on_party_restricted() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_site_releases_on_party_restricted() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER party_restricted_withdraw_site_releases
  AFTER INSERT OR UPDATE OF legal_name ON private.party_restricted
  FOR EACH ROW
  WHEN (NEW.legal_name IS NOT NULL)
  EXECUTE FUNCTION private.withdraw_site_releases_on_party_restricted();

CREATE FUNCTION private.withdraw_site_releases_on_profile_name()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row RECORD;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.full_name IS NOT DISTINCT FROM OLD.full_name
     AND NEW.display_name IS NOT DISTINCT FROM OLD.display_name
     AND NEW.first_name IS NOT DISTINCT FROM OLD.first_name
     AND NEW.last_name IS NOT DISTINCT FROM OLD.last_name THEN
    RETURN NULL;
  END IF;
  FOR v_row IN
    SELECT tenant_id, pg_catalog.array_agg(DISTINCT party_id) AS party_ids
      FROM (
        SELECT m.tenant_id, m.party_id
          FROM public.missionaries AS m
          JOIN public.parties AS p
            ON p.tenant_id = m.tenant_id
           AND p.id = m.party_id
         WHERE m.profile_id = NEW.id
           AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
        UNION
        SELECT al.tenant_id, al.party_id
          FROM public.account_links AS al
          JOIN public.parties AS p
            ON p.tenant_id = al.tenant_id
           AND p.id = al.party_id
         WHERE NEW.user_id IS NOT NULL
           AND al.user_id = NEW.user_id
           AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
      ) AS matched
     GROUP BY tenant_id
  LOOP
    PERFORM private.withdraw_site_releases_for_parties(v_row.tenant_id, v_row.party_ids, FALSE);
  END LOOP;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.withdraw_site_releases_on_profile_name() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_site_releases_on_profile_name() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER profiles_withdraw_site_releases
  AFTER INSERT OR UPDATE OF full_name, display_name, first_name, last_name ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.withdraw_site_releases_on_profile_name();

CREATE FUNCTION private.withdraw_site_releases_on_profile_revision()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_party_id UUID;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.display_name IS NOT DISTINCT FROM OLD.display_name THEN
    RETURN NULL;
  END IF;
  SELECT m.party_id
    INTO v_party_id
    FROM public.missionaries AS m
   WHERE m.tenant_id = NEW.tenant_id
     AND m.id = NEW.ministry_assignment_id;
  IF v_party_id IS NOT NULL THEN
    PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[v_party_id], FALSE);
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.withdraw_site_releases_on_profile_revision() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_site_releases_on_profile_revision() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER ministry_profile_revisions_withdraw_site_releases
  AFTER INSERT OR UPDATE OF display_name ON public.ministry_profile_revisions
  FOR EACH ROW
  WHEN (NEW.display_name IS NOT NULL)
  EXECUTE FUNCTION private.withdraw_site_releases_on_profile_revision();

CREATE FUNCTION private.withdraw_site_releases_on_fund_name()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_party_id UUID;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.name IS NOT DISTINCT FROM OLD.name
     AND NEW.missionary_id IS NOT DISTINCT FROM OLD.missionary_id
     AND NEW.system_purpose IS NOT DISTINCT FROM OLD.system_purpose THEN
    RETURN NULL;
  END IF;
  SELECT m.party_id
    INTO v_party_id
    FROM public.missionaries AS m
   WHERE m.tenant_id = NEW.tenant_id
     AND m.id = NEW.missionary_id;
  IF v_party_id IS NOT NULL THEN
    PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[v_party_id], FALSE);
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.withdraw_site_releases_on_fund_name() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_site_releases_on_fund_name() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER funds_withdraw_site_releases
  AFTER INSERT OR UPDATE OF name, missionary_id, system_purpose ON public.funds
  FOR EACH ROW
  WHEN (NEW.missionary_id IS NOT NULL AND NEW.system_purpose IS NULL AND NEW.name IS NOT NULL)
  EXECUTE FUNCTION private.withdraw_site_releases_on_fund_name();

CREATE FUNCTION private.withdraw_site_releases_on_account_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NULL;
  END IF;
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.party_id], FALSE);
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.withdraw_site_releases_on_account_link() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_site_releases_on_account_link() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER account_links_withdraw_site_releases
  AFTER INSERT OR UPDATE OF party_id, user_id ON public.account_links
  FOR EACH ROW
  WHEN (NEW.party_id IS NOT NULL AND NEW.user_id IS NOT NULL)
  EXECUTE FUNCTION private.withdraw_site_releases_on_account_link();

CREATE FUNCTION private.withdraw_site_releases_on_missionary_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id
     AND NEW.profile_id IS NOT DISTINCT FROM OLD.profile_id THEN
    RETURN NULL;
  END IF;
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.party_id], FALSE);
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.withdraw_site_releases_on_missionary_link() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_site_releases_on_missionary_link() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER missionaries_withdraw_site_releases
  AFTER INSERT OR UPDATE OF party_id, profile_id ON public.missionaries
  FOR EACH ROW
  WHEN (NEW.party_id IS NOT NULL)
  EXECUTE FUNCTION private.withdraw_site_releases_on_missionary_link();

CREATE FUNCTION public.web_studio_missionary_subject(
  p_tenant_id UUID,
  p_missionary_id UUID
)
RETURNS TABLE (
  id UUID,
  public_name TEXT,
  security_level TEXT,
  security_level_source TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.id,
         private.worker_published_name(m.tenant_id, m.id) AS public_name,
         p.security_level,
         p.security_level_source
    FROM public.missionaries AS m
    JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_missionary_id
     AND p.do_not_publish IS FALSE
     AND p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit');
$$;
ALTER FUNCTION public.web_studio_missionary_subject(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_missionary_subject(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_missionary_subject(UUID, UUID) TO authenticated;

CREATE FUNCTION public.web_studio_fund_subject(
  p_tenant_id UUID,
  p_fund_id UUID
)
RETURNS TABLE (
  id UUID,
  public_name TEXT,
  public_description TEXT,
  is_active BOOLEAN,
  missionary_id UUID,
  worker_security_level TEXT,
  worker_security_level_source TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.id,
         CASE
           WHEN f.missionary_id IS NOT NULL
                AND p.security_level IN ('restricted', 'high_risk')
             THEN COALESCE(private.worker_published_name(f.tenant_id, f.missionary_id), 'Project')
           ELSE f.name
         END AS public_name,
         CASE
           WHEN f.missionary_id IS NOT NULL
                AND p.security_level IN ('restricted', 'high_risk')
             THEN NULL
           ELSE f.description
         END AS public_description,
         f.is_active,
         f.missionary_id,
         p.security_level AS worker_security_level,
         p.security_level_source AS worker_security_level_source
    FROM public.funds AS f
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = f.tenant_id
     AND m.id = f.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE f.tenant_id = p_tenant_id
     AND f.id = p_fund_id
     AND f.system_purpose IS NULL
     AND (f.missionary_id IS NULL OR (p.id IS NOT NULL AND p.do_not_publish IS FALSE))
     AND p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit');
$$;
ALTER FUNCTION public.web_studio_fund_subject(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_fund_subject(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_fund_subject(UUID, UUID) TO authenticated;

CREATE FUNCTION public.web_studio_publish_hosts(
  p_tenant_id UUID
)
RETURNS TABLE (
  host TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.host
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.state IN ('ready', 'active')
     AND p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit')
  UNION
  SELECT shared.host
    FROM pg_catalog.unnest(ARRAY[
      'asymmetric.al',
      'www.asymmetric.al',
      'admin.asymmetric.al',
      'donor.asymmetric.al',
      'missionary.asymmetric.al'
    ]) AS shared(host)
   WHERE p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit');
$$;
ALTER FUNCTION public.web_studio_publish_hosts(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_publish_hosts(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_publish_hosts(UUID) TO authenticated;

CREATE FUNCTION public.web_studio_live_site_pages(
  p_tenant_id UUID,
  p_site_id UUID,
  p_locale TEXT DEFAULT 'en'
)
RETURNS TABLE (
  doc_id UUID,
  path TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT h.doc_id, h.path
    FROM public.site_release_heads AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.site_id = p_site_id
     AND h.doc_kind = 'page'
     AND h.locale = COALESCE(NULLIF(pg_catalog.btrim(p_locale), ''), 'en')
     AND h.status = 'live'
     AND h.path IS NOT NULL
     AND p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit');
$$;
ALTER FUNCTION public.web_studio_live_site_pages(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_live_site_pages(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_live_site_pages(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.web_studio_publish_hold(
  p_tenant_id UUID,
  p_doc_kind TEXT,
  p_doc_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_doc_id IS NULL
     OR p_doc_kind IS NULL
     OR p_doc_kind NOT IN ('page', 'navigation')
     OR p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR NOT authz.staff_read() THEN
    RAISE EXCEPTION 'Caller is not authorized to check publication state for this organization'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.doc_kind = p_doc_kind
       AND h.doc_id = p_doc_id
       AND h.status = 'live'
  ) THEN
    RETURN 'live';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.publish_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.status = 'pending'
       AND i.expires_at > pg_catalog.now() - INTERVAL '30 seconds'
       AND (
         (p_doc_kind = 'page' AND i.page_doc_id = p_doc_id)
         OR (p_doc_kind = 'navigation' AND i.navigation_doc_id = p_doc_id)
       )
  ) THEN
    RETURN 'publishing';
  END IF;

  RETURN 'clear';
END;
$$;
ALTER FUNCTION public.web_studio_publish_hold(UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_publish_hold(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_publish_hold(UUID, TEXT, UUID) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_publication_reach_default(
  p_tenant_id UUID,
  p_default_reach TEXT,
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
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');
  IF p_default_reach IS NULL OR p_default_reach NOT IN ('listed', 'link_only') THEN
    RAISE EXCEPTION 'Unknown default reach' USING ERRCODE = '22023';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of at most 500 characters is required' USING ERRCODE = '22023';
  END IF;
  v_now := pg_catalog.now();
  INSERT INTO public.publication_reach_defaults (
    tenant_id, default_reach, reason, set_by, set_by_assignment_id, set_at
  )
  VALUES (
    v_ctx.tenant_id, p_default_reach, v_reason, v_ctx.actor_id, v_ctx.assignment_id, v_now
  )
  ON CONFLICT (tenant_id) DO UPDATE
    SET default_reach = EXCLUDED.default_reach,
        reason = EXCLUDED.reason,
        set_by = EXCLUDED.set_by,
        set_by_assignment_id = EXCLUDED.set_by_assignment_id,
        set_at = EXCLUDED.set_at;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'publication_reach_default.set',
    'tenant',
    v_ctx.tenant_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'default_reach', p_default_reach,
      'reason', v_reason
    )
  );
  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id,
    'default_reach', p_default_reach,
    'set_at', v_now
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.set_publication_reach_default(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_publication_reach_default(UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.request_site_publish(
  p_tenant_id UUID,
  p_site_id UUID,
  p_page_doc_id UUID,
  p_page_version_id UUID,
  p_page_slug TEXT,
  p_subject_kind TEXT,
  p_ministry_assignment_id UUID,
  p_fund_id UUID,
  p_referenced_worker_ids UUID[],
  p_referenced_fund_ids UUID[],
  p_navigation_doc_id UUID,
  p_navigation_updated_at TIMESTAMPTZ,
  p_reach TEXT,
  p_locale TEXT,
  p_navigation_referenced_worker_ids UUID[] DEFAULT '{}'::UUID[],
  p_navigation_referenced_fund_ids UUID[] DEFAULT '{}'::UUID[],
  p_page_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_navigation_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_page_body JSONB DEFAULT NULL,
  p_navigation_body JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_site_status TEXT;
  v_locale TEXT;
  v_org_default TEXT;
  v_resolved_reach TEXT;
  v_path TEXT;
  v_worker_ids UUID[];
  v_fund_ids UUID[];
  v_clean_page_funds UUID[];
  v_page_ref_paths TEXT[];
  v_page_path_targets RECORD;
  v_checked_workers UUID[];
  v_nav_worker_ids UUID[];
  v_nav_fund_ids UUID[];
  v_nav_clean_funds UUID[];
  v_nav_ref_paths TEXT[];
  v_nav_path_targets RECORD;
  v_nav_checked_workers UUID[];
  v_offending_fields TEXT[];
  v_expected_page_rev BIGINT;
  v_expected_nav_rev BIGINT;
  v_intent_id UUID;
  v_expires_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'web_studio.publish');

  IF p_site_id IS NULL THEN
    RAISE EXCEPTION 'Site is required' USING ERRCODE = '22023';
  END IF;

  SELECT s.status
    INTO v_site_status
    FROM public.sites AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = p_site_id
     FOR SHARE;
  IF NOT FOUND OR v_site_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Site is missing, foreign, or inactive'
      USING ERRCODE = '42501', HINT = 'site_unavailable';
  END IF;

  IF (p_page_doc_id IS NULL) <> (p_page_version_id IS NULL) THEN
    RAISE EXCEPTION 'Page document and version must be paired' USING ERRCODE = '22023';
  END IF;
  IF (p_navigation_doc_id IS NULL) <> (p_navigation_updated_at IS NULL) THEN
    RAISE EXCEPTION 'Navigation document and updatedAt must be paired' USING ERRCODE = '22023';
  END IF;
  IF p_page_doc_id IS NULL AND p_navigation_doc_id IS NULL THEN
    RAISE EXCEPTION 'Publish set must include a page, navigation, or both' USING ERRCODE = '22023';
  END IF;

  v_locale := COALESCE(NULLIF(pg_catalog.btrim(p_locale), ''), 'en');
  IF (v_locale COLLATE "C") !~ '^[a-z]{2}(-[a-z0-9]{2,8})*$' THEN
    RAISE EXCEPTION 'Invalid locale' USING ERRCODE = '22023';
  END IF;

  IF p_reach IS NOT NULL AND p_reach NOT IN ('listed', 'link_only') THEN
    RAISE EXCEPTION 'Unknown reach' USING ERRCODE = '22023';
  END IF;

  PERFORM p.id
    FROM public.parties AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.id IN (
       SELECT m.party_id
         FROM public.missionaries AS m
        WHERE m.tenant_id = v_ctx.tenant_id
          AND m.party_id IS NOT NULL
     )
   ORDER BY p.id
     FOR SHARE;

  IF p_navigation_doc_id IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_nav_ref_paths
      FROM pg_catalog.unnest(COALESCE(p_navigation_referenced_page_paths, '{}'::TEXT[])) AS u(p_item)
     WHERE p_item IS NOT NULL AND pg_catalog.btrim(p_item) <> '';
    SELECT t.worker_ids, t.fund_ids
      INTO v_nav_path_targets
      FROM private.resolve_referenced_page_targets(v_ctx.tenant_id, p_site_id, v_locale, v_nav_ref_paths) AS t;
    v_nav_worker_ids := COALESCE(p_navigation_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.worker_ids, '{}'::UUID[]);
    v_nav_fund_ids := COALESCE(p_navigation_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_nav_path_targets.fund_ids, '{}'::UUID[]);
  ELSE
    v_nav_ref_paths := '{}'::TEXT[];
    v_nav_worker_ids := '{}'::UUID[];
    v_nav_fund_ids := '{}'::UUID[];
  END IF;

  IF p_page_doc_id IS NOT NULL THEN
    IF p_reach IS NULL THEN
      SELECT d.default_reach
        INTO v_org_default
        FROM public.publication_reach_defaults AS d
       WHERE d.tenant_id = v_ctx.tenant_id;
      IF v_org_default IS NULL THEN
        RAISE EXCEPTION 'Choose a reach or set an organization default reach first'
          USING ERRCODE = '22023', HINT = 'reach_required';
      END IF;
      v_resolved_reach := v_org_default;
    ELSE
      v_resolved_reach := p_reach;
    END IF;

    v_path := private.normalize_site_page_path(p_page_slug);
    IF v_path IS NULL THEN
      RAISE EXCEPTION 'Page address is invalid or reserved'
        USING ERRCODE = '22023', HINT = 'invalid_page_path';
    END IF;

    IF p_subject_kind IS NULL OR p_subject_kind NOT IN ('standard', 'missionary', 'project') THEN
      RAISE EXCEPTION 'Unknown page family' USING ERRCODE = '22023';
    END IF;
    IF (p_subject_kind = 'missionary' AND (p_ministry_assignment_id IS NULL OR p_fund_id IS NOT NULL))
       OR (p_subject_kind = 'project' AND (p_fund_id IS NULL OR p_ministry_assignment_id IS NOT NULL))
       OR (p_subject_kind = 'standard' AND (p_ministry_assignment_id IS NOT NULL OR p_fund_id IS NOT NULL)) THEN
      RAISE EXCEPTION 'Page subject does not match its family' USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(pg_catalog.btrim(p_item)) ORDER BY pg_catalog.lower(pg_catalog.btrim(p_item))), '{}'::TEXT[])
      INTO v_page_ref_paths
      FROM pg_catalog.unnest(COALESCE(p_page_referenced_page_paths, '{}'::TEXT[])) AS u(p_item)
     WHERE p_item IS NOT NULL
       AND pg_catalog.btrim(p_item) <> ''
       AND pg_catalog.lower(pg_catalog.btrim(p_item)) <> v_path;
    SELECT t.worker_ids, t.fund_ids
      INTO v_page_path_targets
      FROM private.resolve_referenced_page_targets(v_ctx.tenant_id, p_site_id, v_locale, v_page_ref_paths) AS t;

    v_worker_ids := COALESCE(p_referenced_worker_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.worker_ids, '{}'::UUID[]);
    IF p_ministry_assignment_id IS NOT NULL THEN
      v_worker_ids := v_worker_ids || p_ministry_assignment_id;
    END IF;
    v_fund_ids := COALESCE(p_referenced_fund_ids, '{}'::UUID[])
      || COALESCE(v_page_path_targets.fund_ids, '{}'::UUID[]);
    IF p_fund_id IS NOT NULL THEN
      v_fund_ids := v_fund_ids || p_fund_id;
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_clean_page_funds
      FROM pg_catalog.unnest(v_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    IF p_navigation_doc_id IS NOT NULL AND v_path = ANY (v_nav_ref_paths) THEN
      v_nav_worker_ids := v_nav_worker_ids || v_worker_ids;
      v_nav_fund_ids := v_nav_fund_ids || v_clean_page_funds;
    END IF;

    IF p_navigation_doc_id IS NOT NULL THEN
      PERFORM p.id
        FROM public.parties AS p
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.id IN (
           SELECT m.party_id
             FROM public.missionaries AS m
            WHERE m.tenant_id = v_ctx.tenant_id
              AND m.party_id IS NOT NULL
              AND (
                m.id = ANY (v_worker_ids || v_nav_worker_ids)
                OR m.id IN (
                  SELECT f.missionary_id
                    FROM public.funds AS f
                   WHERE f.tenant_id = v_ctx.tenant_id
                     AND f.id = ANY (v_clean_page_funds || v_nav_fund_ids)
                     AND f.missionary_id IS NOT NULL
                )
              )
         )
       ORDER BY p.id
         FOR SHARE;
    END IF;

    v_checked_workers := private.check_publish_worker_safety(
      v_ctx.tenant_id,
      v_worker_ids,
      v_clean_page_funds,
      v_resolved_reach
    );

    IF pg_catalog.cardinality(v_checked_workers) > 0
       AND EXISTS (
         SELECT 1
           FROM public.missionaries AS m
           JOIN public.parties AS p
             ON p.tenant_id = m.tenant_id
            AND p.id = m.party_id
          WHERE m.tenant_id = v_ctx.tenant_id
            AND m.id = ANY (v_checked_workers)
            AND p.security_level IN ('restricted', 'high_risk')
       )
       AND EXISTS (
         SELECT 1
           FROM public.site_release_heads AS h
           JOIN public.site_releases AS r
             ON r.tenant_id = h.tenant_id
            AND r.id = h.release_id
          WHERE h.tenant_id = v_ctx.tenant_id
            AND h.site_id = p_site_id
            AND h.locale = v_locale
            AND h.status = 'live'
            AND r.reach = 'listed'
            AND v_path = ANY (r.referenced_page_paths)
            AND NOT (h.doc_kind = 'page' AND h.doc_id = p_page_doc_id)
       ) THEN
      RAISE EXCEPTION 'A live listed page or navigation already links to this address; update or withdraw it before publishing a restricted worker here'
        USING ERRCODE = '42501', HINT = 'worker_listed_restricted';
    END IF;

    SELECT COALESCE(
      (SELECT h.head_revision
         FROM public.site_release_heads AS h
        WHERE h.tenant_id = v_ctx.tenant_id
          AND h.site_id = p_site_id
          AND h.doc_kind = 'page'
          AND h.doc_id = p_page_doc_id
          AND h.locale = v_locale),
      0
    ) INTO v_expected_page_rev;
  ELSE
    v_resolved_reach := 'listed';
    v_path := NULL;
    v_checked_workers := '{}'::UUID[];
    v_clean_page_funds := '{}'::UUID[];
    v_page_ref_paths := '{}'::TEXT[];
    v_expected_page_rev := NULL;
  END IF;

  IF p_navigation_doc_id IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT f_id ORDER BY f_id), '{}'::UUID[])
      INTO v_nav_clean_funds
      FROM pg_catalog.unnest(v_nav_fund_ids) AS u(f_id)
     WHERE f_id IS NOT NULL;

    v_nav_checked_workers := private.check_publish_worker_safety(
      v_ctx.tenant_id,
      v_nav_worker_ids,
      v_nav_clean_funds,
      'listed'
    );

    SELECT COALESCE(
      (SELECT h.head_revision
         FROM public.site_release_heads AS h
        WHERE h.tenant_id = v_ctx.tenant_id
          AND h.site_id = p_site_id
          AND h.doc_kind = 'navigation'
          AND h.doc_id = p_navigation_doc_id
          AND h.locale = v_locale),
      0
    ) INTO v_expected_nav_rev;
  ELSE
    v_nav_checked_workers := '{}'::UUID[];
    v_nav_clean_funds := '{}'::UUID[];
    v_expected_nav_rev := NULL;
  END IF;

  v_offending_fields := private.screen_publish_withheld_names(
    v_ctx.tenant_id,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_page_slug ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_page_body ELSE NULL END,
    CASE WHEN p_navigation_doc_id IS NOT NULL THEN p_navigation_body ELSE NULL END
  );
  IF pg_catalog.cardinality(v_offending_fields) > 0 THEN
    RAISE EXCEPTION 'Cannot publish: withheld worker name found in %. Update those fields before publishing.',
      pg_catalog.array_to_string(v_offending_fields, ', ')
      USING ERRCODE = '42501', HINT = 'withheld_name_in_content';
  END IF;

  v_expires_at := pg_catalog.now() + INTERVAL '5 minutes';

  INSERT INTO public.publish_intents (
    tenant_id, site_id, requested_by, assignment_id,
    requested_reach, resolved_reach, locale,
    page_doc_id, page_version_id, page_path, expected_page_head_revision,
    subject_kind, ministry_assignment_id, fund_id,
    referenced_worker_ids, referenced_fund_ids, referenced_page_paths,
    navigation_doc_id, navigation_updated_at,
    navigation_referenced_worker_ids, navigation_referenced_fund_ids, navigation_referenced_page_paths,
    expected_nav_head_revision,
    expires_at
  )
  VALUES (
    v_ctx.tenant_id, p_site_id, v_ctx.actor_id, v_ctx.assignment_id,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_reach ELSE NULL END, v_resolved_reach, v_locale,
    p_page_doc_id, p_page_version_id, v_path, v_expected_page_rev,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_subject_kind ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_ministry_assignment_id ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_fund_id ELSE NULL END,
    v_checked_workers, v_clean_page_funds, v_page_ref_paths,
    p_navigation_doc_id, p_navigation_updated_at,
    v_nav_checked_workers, v_nav_clean_funds, v_nav_ref_paths,
    v_expected_nav_rev,
    v_expires_at
  )
  RETURNING id INTO v_intent_id;

  RETURN pg_catalog.jsonb_build_object(
    'intent_id', v_intent_id,
    'tenant_id', v_ctx.tenant_id,
    'site_id', p_site_id,
    'resolved_reach', v_resolved_reach,
    'locale', v_locale,
    'page_path', v_path,
    'expires_at', v_expires_at
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB) TO authenticated;

CREATE FUNCTION tenant_guard.fulfil_site_publish(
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
  IF v_intent.expires_at <= v_now THEN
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

  IF v_intent.navigation_doc_id IS NOT NULL THEN
    IF p_navigation_body IS NULL OR pg_catalog.jsonb_typeof(p_navigation_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Serialized navigation body is required' USING ERRCODE = '22023';
    END IF;
    SELECT l.worker_ids, l.fund_ids, l.page_paths
      INTO v_nav_body_links
      FROM private.extract_core_links_from_body(p_tenant_id, p_navigation_body) AS l;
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

    SELECT l.worker_ids, l.fund_ids, l.page_paths
      INTO v_page_body_links
      FROM private.extract_core_links_from_body(p_tenant_id, p_page_body) AS l;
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
      v_nav_worker_ids := v_nav_worker_ids || v_worker_ids;
      v_nav_fund_ids := v_nav_fund_ids || v_clean_page_funds;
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

    IF pg_catalog.cardinality(v_checked_workers) > 0
       AND EXISTS (
         SELECT 1
           FROM public.missionaries AS m
           JOIN public.parties AS p
             ON p.tenant_id = m.tenant_id
            AND p.id = m.party_id
          WHERE m.tenant_id = p_tenant_id
            AND m.id = ANY (v_checked_workers)
            AND p.security_level IN ('restricted', 'high_risk')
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
            AND v_path = ANY (r.referenced_page_paths)
            AND NOT (h.doc_kind = 'page' AND h.doc_id = v_intent.page_doc_id)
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
             AND a.status = 'ready'
             AND NOT EXISTS (
               SELECT 1
                 FROM public.ministry_media_uploads AS u
                WHERE u.tenant_id = a.tenant_id
                  AND u.asset_id = a.id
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
REVOKE ALL ON FUNCTION tenant_guard.fulfil_site_publish(UUID, UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.fulfil_site_publish(UUID, UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]) TO service_role;

CREATE FUNCTION tenant_guard.withdraw_site_release(
  p_tenant_id UUID,
  p_site_id UUID,
  p_doc_kind TEXT,
  p_doc_id UUID,
  p_locale TEXT,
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
  v_locale TEXT;
  v_head RECORD;
  v_now TIMESTAMPTZ;
  v_new_rev BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'web_studio.publish');

  IF p_site_id IS NULL OR p_doc_id IS NULL OR p_doc_kind NOT IN ('page', 'navigation') THEN
    RAISE EXCEPTION 'Site, document kind, and document ID are required' USING ERRCODE = '22023';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of at most 500 characters is required' USING ERRCODE = '22023';
  END IF;
  v_locale := COALESCE(NULLIF(pg_catalog.btrim(p_locale), ''), 'en');

  PERFORM 1
    FROM public.sites AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = p_site_id
     FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Site not found in this organization' USING ERRCODE = '42501';
  END IF;

  SELECT h.id, h.status, h.release_id, h.head_revision
    INTO v_head
    FROM public.site_release_heads AS h
   WHERE h.tenant_id = v_ctx.tenant_id
     AND h.site_id = p_site_id
     AND h.doc_kind = p_doc_kind
     AND h.doc_id = p_doc_id
     AND h.locale = v_locale
     FOR UPDATE;
  IF NOT FOUND OR v_head.status IS DISTINCT FROM 'live' THEN
    RAISE EXCEPTION 'No live release to withdraw' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.site_release_heads
     SET status = 'withdrawn',
         release_id = NULL,
         withdrawal_cause = 'manual',
         head_revision = head_revision + 1,
         updated_at = v_now
   WHERE id = v_head.id
  RETURNING head_revision INTO v_new_rev;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'site_release.withdrawn',
    'site_release_head',
    v_head.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'site_id', p_site_id,
      'doc_kind', p_doc_kind,
      'doc_id', p_doc_id,
      'locale', v_locale,
      'withdrawn_release_id', v_head.release_id,
      'head_revision', v_new_rev,
      'reason', v_reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'head_id', v_head.id,
    'withdrawn_release_id', v_head.release_id,
    'head_revision', v_new_rev,
    'status', 'withdrawn'
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.reveal_site_release(
  p_tenant_id UUID,
  p_release_id UUID,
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
  v_request_tenant_id UUID;
  v_reason TEXT;
  v_release RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'safety.restrict_publication');

  IF p_release_id IS NULL THEN
    RAISE EXCEPTION 'Release ID is required' USING ERRCODE = '22004';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of at most 500 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT r.id, r.site_id, r.doc_kind, r.doc_id, r.doc_version_id,
         r.doc_updated_at, r.locale, r.path, r.subject_kind,
         r.ministry_assignment_id, r.fund_id,
         r.referenced_worker_ids, r.referenced_fund_ids,
         r.referenced_page_paths, r.reach, r.body, r.published_at
    INTO v_release
    FROM public.site_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_release_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Site release not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'site_release.revealed',
    'site_release',
    v_release.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'reason', v_reason
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'release_id', v_release.id,
    'site_id', v_release.site_id,
    'doc_kind', v_release.doc_kind,
    'doc_id', v_release.doc_id,
    'doc_version_id', v_release.doc_version_id,
    'doc_updated_at', v_release.doc_updated_at,
    'locale', v_release.locale,
    'path', v_release.path,
    'subject_kind', v_release.subject_kind,
    'ministry_assignment_id', v_release.ministry_assignment_id,
    'fund_id', v_release.fund_id,
    'referenced_worker_ids', v_release.referenced_worker_ids,
    'referenced_fund_ids', v_release.referenced_fund_ids,
    'referenced_page_paths', v_release.referenced_page_paths,
    'reach', v_release.reach,
    'body', v_release.body,
    'published_at', v_release.published_at
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.reveal_site_release(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reveal_site_release(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.contain_media_asset(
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
REVOKE ALL ON FUNCTION tenant_guard.contain_media_asset(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.contain_media_asset(UUID, UUID, TEXT) TO authenticated;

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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_publication_reach_default(
  p_tenant_id UUID,
  p_default_reach TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_publication_reach_default(p_tenant_id, p_default_reach, p_reason);
$$;
ALTER FUNCTION public.set_publication_reach_default(UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_publication_reach_default(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_publication_reach_default(UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION public.request_site_publish(
  p_tenant_id UUID,
  p_site_id UUID,
  p_page_doc_id UUID,
  p_page_version_id UUID,
  p_page_slug TEXT,
  p_subject_kind TEXT,
  p_ministry_assignment_id UUID,
  p_fund_id UUID,
  p_referenced_worker_ids UUID[],
  p_referenced_fund_ids UUID[],
  p_navigation_doc_id UUID,
  p_navigation_updated_at TIMESTAMPTZ,
  p_reach TEXT,
  p_locale TEXT,
  p_navigation_referenced_worker_ids UUID[] DEFAULT '{}'::UUID[],
  p_navigation_referenced_fund_ids UUID[] DEFAULT '{}'::UUID[],
  p_page_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_navigation_referenced_page_paths TEXT[] DEFAULT '{}'::TEXT[],
  p_page_body JSONB DEFAULT NULL,
  p_navigation_body JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_site_publish(
    p_tenant_id, p_site_id, p_page_doc_id, p_page_version_id, p_page_slug,
    p_subject_kind, p_ministry_assignment_id, p_fund_id,
    p_referenced_worker_ids, p_referenced_fund_ids,
    p_navigation_doc_id, p_navigation_updated_at, p_reach, p_locale,
    p_navigation_referenced_worker_ids, p_navigation_referenced_fund_ids,
    p_page_referenced_page_paths, p_navigation_referenced_page_paths,
    p_page_body, p_navigation_body
  );
$$;
ALTER FUNCTION public.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_site_publish(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, UUID[], UUID[], UUID, TIMESTAMPTZ, TEXT, TEXT, UUID[], UUID[], TEXT[], TEXT[], JSONB, JSONB) TO authenticated;

CREATE FUNCTION public.fulfil_site_publish(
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
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_intent_org UUID;
BEGIN
  SELECT intent.tenant_id
    INTO v_intent_org
    FROM public.publish_intents AS intent
   WHERE intent.id = p_intent_id;
  IF v_intent_org IS NULL THEN
    RAISE EXCEPTION 'Publish intent not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN tenant_guard.fulfil_site_publish(
    v_intent_org,
    p_intent_id,
    p_page_doc_id,
    p_page_version_id,
    p_page_slug,
    p_page_body,
    p_page_media_asset_ids,
    p_page_referenced_worker_ids,
    p_page_referenced_fund_ids,
    p_navigation_doc_id,
    p_navigation_updated_at,
    p_navigation_body,
    p_content_digest,
    p_navigation_referenced_worker_ids,
    p_navigation_referenced_fund_ids,
    p_page_referenced_page_paths,
    p_navigation_referenced_page_paths
  );
END;
$$;
ALTER FUNCTION public.fulfil_site_publish(UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fulfil_site_publish(UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fulfil_site_publish(UUID, UUID, UUID, TEXT, JSONB, UUID[], UUID[], UUID[], UUID, TIMESTAMPTZ, JSONB, TEXT, UUID[], UUID[], TEXT[], TEXT[]) TO service_role;

CREATE FUNCTION public.withdraw_site_release(
  p_tenant_id UUID,
  p_site_id UUID,
  p_doc_kind TEXT,
  p_doc_id UUID,
  p_locale TEXT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.withdraw_site_release(
    p_tenant_id, p_site_id, p_doc_kind, p_doc_id, p_locale, p_reason
  );
$$;
ALTER FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_site_release(UUID, UUID, TEXT, UUID, TEXT, TEXT) TO authenticated;

CREATE FUNCTION public.reveal_site_release(
  p_tenant_id UUID,
  p_release_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.reveal_site_release(p_tenant_id, p_release_id, p_reason);
$$;
ALTER FUNCTION public.reveal_site_release(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reveal_site_release(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reveal_site_release(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.contain_media_asset(
  p_tenant_id UUID,
  p_asset_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.contain_media_asset(p_tenant_id, p_asset_id, p_reason);
$$;
ALTER FUNCTION public.contain_media_asset(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.contain_media_asset(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.contain_media_asset(UUID, UUID, TEXT) TO authenticated;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
