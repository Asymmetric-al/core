-- EXPAND-EXCEPTION: replace both request signatures atomically with four trailing defaults so older callers still resolve unambiguously through PostgREST issue=AL-1351
-- One confirmation per tenant. The existing fulfilment command still owns activation.
-- publish_intents is outside LARGE_TABLES. Reapplying after a rollback retains receipts.
--
-- Recovery. A second run after commit fails at the old signature drop. Confirm
-- the check below before repairing a missing ledger row per docs/ops/release-job.md.
-- Check begins
-- SELECT to_regprocedure('public.read_site_publish_result(uuid, uuid, uuid, text, boolean)') IS NOT NULL;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz);

DO $columns$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'public.publish_intents'::regclass
      AND attname = 'request_key' AND NOT attisdropped
  ) THEN
    ALTER TABLE public.publish_intents
      ADD COLUMN request_key uuid,
      ADD COLUMN request_fingerprint text,
      ADD CONSTRAINT publish_confirmation_pair CHECK (
        (request_key IS NULL AND request_fingerprint IS NULL)
        OR (request_key IS NOT NULL AND request_fingerprint IS NOT NULL
            AND (request_fingerprint COLLATE "C") ~ '^[0-9a-f]{64}$')
      );
    CREATE UNIQUE INDEX publish_intents_tenant_request_key
      ON public.publish_intents (tenant_id, request_key) WHERE request_key IS NOT NULL;

    INSERT INTO public.field_policies
      (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
    SELECT 'publish_intents', field_key, surface, NULL, surface = 'mission_control', false, false, 'internal'
      FROM (VALUES ('request_key'), ('request_fingerprint')) AS keys(field_key)
      CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS surfaces(surface);
  END IF;
END;
$columns$;

-- The head clears release_id on withdrawal. Keep the audit table closed to the
-- command role and return only an exact manual withdrawal, never its reason.
CREATE FUNCTION private.site_withdrawal_receipt(
  p_tenant_id uuid, p_actor_id uuid, p_assignment_id uuid, p_head_id uuid, p_release_id uuid, p_reason text
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $receipt$
  SELECT pg_catalog.jsonb_build_object(
    'status', 'withdrawn', 'head_id', p_head_id, 'withdrawn_release_id', p_release_id,
    'already_withdrawn', true, 'head_revision', (a.details->>'head_revision')::bigint
  )
    FROM public.audit_logs AS a
   WHERE a.tenant_id = p_tenant_id AND a.tenant_id = (SELECT authz.current_tenant_id())
     AND a.resource_id = p_head_id::text AND a.resource_type = 'site_release_head'
     AND a.action = 'site_release.withdrawn' AND a.user_id = p_actor_id
     AND a.details->>'assignment_id' = p_assignment_id::text
     AND a.details->>'withdrawn_release_id' = p_release_id::text
     AND a.details ? 'reason' AND (p_reason IS NULL OR a.details->>'reason' = p_reason)
   LIMIT 1;
$receipt$;

REVOKE ALL ON FUNCTION private.site_withdrawal_receipt(uuid, uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.site_withdrawal_receipt(uuid, uuid, uuid, uuid, uuid, text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz);

CREATE OR REPLACE FUNCTION tenant_guard.request_site_publish(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_page_version_id uuid, p_page_slug text, p_subject_kind text, p_ministry_assignment_id uuid, p_fund_id uuid, p_referenced_worker_ids uuid[], p_referenced_fund_ids uuid[], p_navigation_doc_id uuid, p_navigation_updated_at timestamp with time zone, p_reach text, p_locale text, p_navigation_referenced_worker_ids uuid[] DEFAULT '{}'::uuid[], p_navigation_referenced_fund_ids uuid[] DEFAULT '{}'::uuid[], p_page_referenced_page_paths text[] DEFAULT '{}'::text[], p_navigation_referenced_page_paths text[] DEFAULT '{}'::text[], p_page_body jsonb DEFAULT NULL::jsonb, p_navigation_body jsonb DEFAULT NULL::jsonb, p_page_version_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone,
    p_request_key uuid DEFAULT NULL, p_request_fingerprint text DEFAULT NULL,
    p_expected_page_release_id uuid DEFAULT NULL, p_expected_navigation_release_id uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_unreadable TEXT[];
  v_expected_page_rev BIGINT;
  v_expected_nav_rev BIGINT;
  v_existing public.publish_intents%ROWTYPE;
  v_page_release UUID;
  v_menu_release UUID;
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

  IF (p_request_key IS NULL) <> (p_request_fingerprint IS NULL)
     OR (p_request_fingerprint COLLATE "C") !~ '^[0-9a-f]{64}$'
     OR (p_request_key IS NULL AND (p_expected_page_release_id IS NOT NULL OR p_expected_navigation_release_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'Invalid publish confirmation' USING ERRCODE = '22023';
  END IF;

  IF p_request_key IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('publish_request:' || v_ctx.tenant_id::text || ':' || p_request_key::text, 0)
    );
    SELECT i.* INTO v_existing
      FROM public.publish_intents AS i
     WHERE i.tenant_id = v_ctx.tenant_id AND i.request_key = p_request_key
       FOR SHARE;
    IF FOUND THEN
      IF v_existing.requested_by <> v_ctx.actor_id OR v_existing.assignment_id <> v_ctx.assignment_id
         OR v_existing.site_id <> p_site_id OR v_existing.request_fingerprint <> p_request_fingerprint THEN
        RAISE EXCEPTION 'This confirmation has already been used.'
          USING ERRCODE = '23505', HINT = 'request_key_used';
      END IF;
      IF v_existing.status <> 'fulfilled' AND v_existing.expires_at <= pg_catalog.clock_timestamp() THEN
        RAISE EXCEPTION 'Review the latest save and confirm publication again.'
          USING ERRCODE = '22023', HINT = 'intent_expired';
      END IF;
      RETURN pg_catalog.jsonb_build_object(
        'intent_id', v_existing.id, 'tenant_id', v_ctx.tenant_id, 'site_id', p_site_id,
        'resolved_reach', v_existing.resolved_reach, 'locale', v_existing.locale,
        'page_path', v_existing.page_path, 'expires_at', v_existing.expires_at,
        'already_fulfilled', v_existing.status = 'fulfilled'
      );
    END IF;
  END IF;

  IF (p_page_doc_id IS NULL) <> (p_page_version_id IS NULL) THEN
    RAISE EXCEPTION 'Page document and version must be paired' USING ERRCODE = '22023';
  END IF;
  IF p_page_version_id IS NULL AND p_page_version_updated_at IS NOT NULL THEN
    RAISE EXCEPTION 'Page version updatedAt needs a page version' USING ERRCODE = '22023';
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
      IF p_ministry_assignment_id IS NOT NULL THEN
        v_nav_worker_ids := v_nav_worker_ids || p_ministry_assignment_id;
      END IF;
      IF p_fund_id IS NOT NULL THEN
        v_nav_fund_ids := v_nav_fund_ids || p_fund_id;
      END IF;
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

    IF EXISTS (
         SELECT 1
           FROM public.missionaries AS m
           JOIN public.parties AS p
             ON p.tenant_id = m.tenant_id
            AND p.id = m.party_id
          WHERE m.tenant_id = v_ctx.tenant_id
            AND p.security_level IN ('restricted', 'high_risk')
            AND (
              m.id = p_ministry_assignment_id
              OR m.id IN (
                SELECT f.missionary_id
                  FROM public.funds AS f
                 WHERE f.tenant_id = v_ctx.tenant_id
                   AND f.id = p_fund_id
              )
            )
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
            AND NOT (h.doc_kind = 'page' AND h.doc_id = p_page_doc_id)
            AND NOT (h.doc_kind = 'navigation' AND h.doc_id IS NOT DISTINCT FROM p_navigation_doc_id)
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

    SELECT h.head_revision, h.release_id
      INTO v_expected_page_rev, v_page_release
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = v_ctx.tenant_id AND h.site_id = p_site_id
       AND h.doc_kind = 'page' AND h.doc_id = p_page_doc_id AND h.locale = v_locale;
    v_expected_page_rev := COALESCE(v_expected_page_rev, 0);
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

    SELECT h.head_revision, h.release_id
      INTO v_expected_nav_rev, v_menu_release
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = v_ctx.tenant_id AND h.site_id = p_site_id
       AND h.doc_kind = 'navigation' AND h.doc_id = p_navigation_doc_id AND h.locale = v_locale;
    v_expected_nav_rev := COALESCE(v_expected_nav_rev, 0);
  ELSE
    v_nav_checked_workers := '{}'::UUID[];
    v_nav_clean_funds := '{}'::UUID[];
    v_expected_nav_rev := NULL;
  END IF;

  IF p_page_doc_id IS NOT NULL THEN
    SELECT l.unreadable_links
      INTO v_unreadable
      FROM private.extract_core_links_from_body(v_ctx.tenant_id, p_page_body) AS l;
    IF pg_catalog.cardinality(v_unreadable) > 0 THEN
      RAISE EXCEPTION 'Cannot publish: the page links to %, an address Web Studio cannot read. Write it as https://name.example/path, with no user name, empty port or encoded character in the name.',
        v_unreadable[1]
        USING ERRCODE = '22023', HINT = 'link_unreadable';
    END IF;
  END IF;
  IF p_navigation_doc_id IS NOT NULL THEN
    SELECT l.unreadable_links
      INTO v_unreadable
      FROM private.extract_core_links_from_body(v_ctx.tenant_id, p_navigation_body) AS l;
    IF pg_catalog.cardinality(v_unreadable) > 0 THEN
      RAISE EXCEPTION 'Cannot publish: the menu links to %, an address Web Studio cannot read. Write it as https://name.example/path, with no user name, empty port or encoded character in the name.',
        v_unreadable[1]
        USING ERRCODE = '22023', HINT = 'link_unreadable';
    END IF;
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

  IF p_request_key IS NOT NULL AND (
    v_page_release IS DISTINCT FROM p_expected_page_release_id
    OR v_menu_release IS DISTINCT FROM p_expected_navigation_release_id
  ) THEN
    RAISE EXCEPTION 'The published version changed. Review it before publishing again.'
      USING ERRCODE = '40001', HINT = 'live_release_changed';
  END IF;

  v_expires_at := pg_catalog.now() + INTERVAL '5 minutes';

  INSERT INTO public.publish_intents (
    tenant_id, site_id, requested_by, assignment_id,
    requested_reach, resolved_reach, locale,
    page_doc_id, page_version_id, page_version_updated_at, page_path, expected_page_head_revision,
    subject_kind, ministry_assignment_id, fund_id,
    referenced_worker_ids, referenced_fund_ids, referenced_page_paths,
    navigation_doc_id, navigation_updated_at,
    navigation_referenced_worker_ids, navigation_referenced_fund_ids, navigation_referenced_page_paths,
    expected_nav_head_revision,
    expires_at, request_key, request_fingerprint
  )
  VALUES (
    v_ctx.tenant_id, p_site_id, v_ctx.actor_id, v_ctx.assignment_id,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_reach ELSE NULL END, v_resolved_reach, v_locale,
    p_page_doc_id, p_page_version_id, p_page_version_updated_at, v_path, v_expected_page_rev,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_subject_kind ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_ministry_assignment_id ELSE NULL END,
    CASE WHEN p_page_doc_id IS NOT NULL THEN p_fund_id ELSE NULL END,
    v_checked_workers, v_clean_page_funds, v_page_ref_paths,
    p_navigation_doc_id, p_navigation_updated_at,
    v_nav_checked_workers, v_nav_clean_funds, v_nav_ref_paths,
    v_expected_nav_rev,
    v_expires_at, p_request_key, p_request_fingerprint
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
  ) || CASE WHEN p_request_key IS NULL THEN '{}'::jsonb ELSE '{"already_fulfilled":false}'::jsonb END;
END;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz, uuid, text, uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.withdraw_site_release(p_tenant_id uuid, p_site_id uuid, p_doc_kind text, p_doc_id uuid, p_locale text, p_reason text, p_expected_release_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_locale TEXT;
  v_head RECORD;
  v_now TIMESTAMPTZ;
  v_new_rev BIGINT;
  v_receipt JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'web_studio.publish');

  IF p_expected_release_id IS NULL THEN
    RAISE EXCEPTION 'Name the live release you confirmed before withdrawing it'
      USING ERRCODE = '22023', HINT = 'expected_release_required';
  END IF;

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
  IF v_head.id IS NOT NULL AND v_head.release_id IS DISTINCT FROM p_expected_release_id THEN
    v_receipt := private.site_withdrawal_receipt(
      v_ctx.tenant_id, v_ctx.actor_id, v_ctx.assignment_id, v_head.id, p_expected_release_id, v_reason
    );
    IF v_receipt IS NOT NULL THEN
      RETURN v_receipt;
    END IF;
  END IF;
  IF v_head.id IS NULL OR v_head.status IS DISTINCT FROM 'live' THEN
    RAISE EXCEPTION 'No live release to withdraw' USING ERRCODE = 'P0002', HINT = 'live_release_changed';
  END IF;
  IF v_head.release_id IS DISTINCT FROM p_expected_release_id THEN
    RAISE EXCEPTION 'This document was published again since you looked. Review the newer version before withdrawing it.'
      USING ERRCODE = '40001', HINT = 'release_changed';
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
$function$;

CREATE FUNCTION tenant_guard.read_site_publish_result(
  p_tenant_id uuid, p_site_id uuid, p_request_key uuid, p_request_fingerprint text DEFAULT NULL,
  p_withdrawal boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s' AS $read$
DECLARE
  v_ctx tenant_guard.command_context;
  v_intent public.publish_intents%ROWTYPE;
  v_head record;
  v_receipt jsonb;
  v_page uuid;
  v_menu uuid;
  v_page_state text;
  v_menu_state text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'web_studio.publish');
  IF p_request_key IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.sites WHERE tenant_id = v_ctx.tenant_id AND id = p_site_id
      AND (p_withdrawal OR status = 'active')
  ) THEN
    RAISE EXCEPTION 'Cannot check this publication.' USING ERRCODE = '42501';
  END IF;

  IF p_withdrawal THEN
    SELECT h.id, h.head_revision INTO v_head
      FROM public.site_releases AS r
      JOIN public.site_release_heads AS h USING (tenant_id, site_id, doc_kind, doc_id, locale)
     WHERE r.tenant_id = v_ctx.tenant_id AND r.site_id = p_site_id AND r.id = p_request_key
       FOR SHARE OF h;
    IF FOUND THEN
      v_receipt := private.site_withdrawal_receipt(
        v_ctx.tenant_id, v_ctx.actor_id, v_ctx.assignment_id, v_head.id, p_request_key, NULL
      );
      IF v_receipt IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object(
          'status', 'withdrawn', 'withdrawnReleaseId', p_request_key,
          'replaced', v_head.head_revision > (v_receipt->>'head_revision')::bigint
        );
      END IF;
    END IF;
    RETURN '{"status":"not_withdrawn"}'::jsonb;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('publish_request:' || v_ctx.tenant_id::text || ':' || p_request_key::text, 0)
  );
  SELECT * INTO v_intent FROM public.publish_intents
   WHERE tenant_id = v_ctx.tenant_id AND request_key = p_request_key;
  IF NOT FOUND THEN
    RETURN '{"status":"not_published"}'::jsonb;
  END IF;
  IF v_intent.requested_by <> v_ctx.actor_id OR v_intent.assignment_id <> v_ctx.assignment_id
     OR v_intent.site_id <> p_site_id
     OR (p_request_fingerprint IS NOT NULL AND v_intent.request_fingerprint <> p_request_fingerprint) THEN
    IF p_request_fingerprint IS NOT NULL THEN
      RAISE EXCEPTION 'This confirmation has already been used.'
        USING ERRCODE = '23505', HINT = 'request_key_used';
    END IF;
    RETURN '{"status":"not_published"}'::jsonb;
  END IF;
  IF v_intent.status <> 'fulfilled' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('site_publish:' || p_site_id::text, 0)
    );
    SELECT * INTO STRICT v_intent FROM public.publish_intents
     WHERE tenant_id = v_ctx.tenant_id AND request_key = p_request_key;
    IF v_intent.status <> 'fulfilled' THEN
      IF v_intent.expires_at > pg_catalog.clock_timestamp() THEN
        RETURN '{"status":"pending"}'::jsonb;
      END IF;
      RETURN '{"status":"expired"}'::jsonb;
    END IF;
  END IF;

  FOR v_head IN
    SELECT r.doc_kind, r.id, h.status, h.release_id
      FROM public.site_releases AS r
      JOIN public.site_release_heads AS h USING (tenant_id, site_id, doc_kind, doc_id, locale)
     WHERE r.tenant_id = v_ctx.tenant_id AND r.site_id = p_site_id AND r.intent_id = v_intent.id
  LOOP
    IF v_head.doc_kind = 'page' THEN
      v_page := v_head.id;
      v_page_state := CASE WHEN v_head.status = 'withdrawn' THEN 'withdrawn'
                           WHEN v_head.release_id = v_page THEN 'current' ELSE 'replaced' END;
    ELSE
      v_menu := v_head.id;
      v_menu_state := CASE WHEN v_head.status = 'withdrawn' THEN 'withdrawn'
                           WHEN v_head.release_id = v_menu THEN 'current' ELSE 'replaced' END;
    END IF;
  END LOOP;
  IF (v_page IS NULL) <> (v_intent.page_doc_id IS NULL)
     OR (v_menu IS NULL) <> (v_intent.navigation_doc_id IS NULL) THEN
    RAISE EXCEPTION 'Incomplete publish receipt' USING ERRCODE = '55000';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'published', 'publishedAt', v_intent.fulfilled_at,
    'pageReleaseId', v_page, 'navigationReleaseId', v_menu,
    'pageState', v_page_state, 'navigationState', v_menu_state,
    'pageHeadRevision', v_intent.expected_page_head_revision + 1,
    'navigationHeadRevision', v_intent.expected_nav_head_revision + 1
  ) || CASE WHEN p_request_fingerprint IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(
    'intentId', v_intent.id, 'tenantId', v_ctx.tenant_id, 'siteId', p_site_id,
    'reach', v_intent.resolved_reach, 'path', v_intent.page_path, 'alreadyFulfilled', true
  ) END;
END;
$read$;

REVOKE ALL ON FUNCTION tenant_guard.read_site_publish_result(uuid, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_site_publish_result(uuid, uuid, uuid, text, boolean) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.request_site_publish(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_page_version_id uuid, p_page_slug text, p_subject_kind text, p_ministry_assignment_id uuid, p_fund_id uuid, p_referenced_worker_ids uuid[], p_referenced_fund_ids uuid[], p_navigation_doc_id uuid, p_navigation_updated_at timestamp with time zone, p_reach text, p_locale text, p_navigation_referenced_worker_ids uuid[] DEFAULT '{}'::uuid[], p_navigation_referenced_fund_ids uuid[] DEFAULT '{}'::uuid[], p_page_referenced_page_paths text[] DEFAULT '{}'::text[], p_navigation_referenced_page_paths text[] DEFAULT '{}'::text[], p_page_body jsonb DEFAULT NULL::jsonb, p_navigation_body jsonb DEFAULT NULL::jsonb, p_page_version_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone,
    p_request_key uuid DEFAULT NULL, p_request_fingerprint text DEFAULT NULL,
    p_expected_page_release_id uuid DEFAULT NULL, p_expected_navigation_release_id uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.request_site_publish(
    p_tenant_id, p_site_id, p_page_doc_id, p_page_version_id, p_page_slug,
    p_subject_kind, p_ministry_assignment_id, p_fund_id,
    p_referenced_worker_ids, p_referenced_fund_ids,
    p_navigation_doc_id, p_navigation_updated_at, p_reach, p_locale,
    p_navigation_referenced_worker_ids, p_navigation_referenced_fund_ids,
    p_page_referenced_page_paths, p_navigation_referenced_page_paths,
    p_page_body, p_navigation_body, p_page_version_updated_at,
    p_request_key, p_request_fingerprint, p_expected_page_release_id, p_expected_navigation_release_id
  );
$function$;

REVOKE ALL ON FUNCTION public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz, uuid, text, uuid, uuid) TO authenticated;

CREATE FUNCTION public.read_site_publish_result(
  p_tenant_id uuid, p_site_id uuid, p_request_key uuid, p_request_fingerprint text DEFAULT NULL,
  p_withdrawal boolean DEFAULT false
) RETURNS jsonb LANGUAGE sql SET search_path = '' AS $read$
  SELECT tenant_guard.read_site_publish_result(p_tenant_id, p_site_id, p_request_key, p_request_fingerprint, p_withdrawal);
$read$;

REVOKE ALL ON FUNCTION public.read_site_publish_result(uuid, uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_site_publish_result(uuid, uuid, uuid, text, boolean) TO authenticated;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
