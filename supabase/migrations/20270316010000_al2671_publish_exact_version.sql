-- EXPAND-EXCEPTION: tenant_guard.request_site_publish, tenant_guard.fulfil_site_publish and their public wrappers are dropped and created again in one transaction, each with one more defaulted argument, because a second overload would leave PostgREST unable to choose between them; the running release calls all four by argument name, without the new one, and gets the answers it got before issue=AL-2671
-- AL-2671 / FR-12: a publish intent names the exact save of the page version
-- it publishes, and the release records it.
--
-- Payload keeps one autosave row for each draft and writes every later
-- autosave into that same row: the version id stays and only its updatedAt
-- moves. An intent that named the version id alone could therefore publish
-- text the publisher had not seen, and a release could not say which save it
-- holds. Navigation already carried its updatedAt; pages now do too.
--
--   * public.publish_intents.page_version_updated_at (new, nullable): the
--     updatedAt of the page version the publisher chose. NULL on every older
--     intent and on an intent from a build that does not send it. A check
--     refuses it without a page version.
--   * public.field_policies: the column's five rows, the same as
--     navigation_updated_at (docs/security/field-policies/manifest.json).
--   * request_site_publish: stores p_page_version_updated_at and refuses one
--     sent without a page version (22023).
--   * fulfil_site_publish: compares p_page_version_updated_at with the
--     intent's beside the four values it already compares, with IS DISTINCT
--     FROM, so a value against NULL differs too (22023, hint
--     intent_pair_mismatch), and writes the intent's value into
--     site_releases.doc_updated_at of the page release, where it wrote NULL.
--
-- Nothing else in the four functions changes: owners, grants, security,
-- volatility, search path and every other line stay as the live catalog had
-- them. No row is rewritten: a page release published before this file keeps
-- a NULL doc_updated_at, which readers take as "not recorded".
--
-- Mixed builds: one server opens and fulfils an intent in the same request,
-- so both calls come from one build. A build before this one names neither
-- argument: both sides are NULL and it publishes as before.
--
-- Locks: ACCESS EXCLUSIVE on public.publish_intents for a catalog change and
-- the check's scan. The table holds one row for each publish and is not in
-- LARGE_TABLES.
--
-- Recovery. This file cannot run twice: a run lost between its COMMIT and its
-- ledger row stops on the next run at its first DROP FUNCTION (42883),
-- because the old signature is gone, and changes nothing. This file has
-- committed when this read-only check is true: SELECT
-- to_regprocedure('tenant_guard.fulfil_site_publish(uuid,uuid,uuid,uuid,text,jsonb,uuid[],uuid[],uuid[],uuid,timestamptz,jsonb,text,uuid[],uuid[],text[],text[],timestamptz)')
-- IS NOT NULL. Then follow the steps of docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and this
-- file's version, 20270316010000, in place of the section's own.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb);
DROP FUNCTION public.fulfil_site_publish(uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[]);

ALTER TABLE public.publish_intents
  ADD COLUMN page_version_updated_at TIMESTAMPTZ,
  ADD CONSTRAINT publish_intents_page_version_updated_at_check
    CHECK (page_version_updated_at IS NULL OR page_version_id IS NOT NULL);

INSERT INTO public.field_policies (
  record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category
)
VALUES
  ('publish_intents', 'page_version_updated_at', 'mission_control', NULL, TRUE, FALSE, FALSE, 'internal'),
  ('publish_intents', 'page_version_updated_at', 'donor', NULL, FALSE, FALSE, FALSE, 'internal'),
  ('publish_intents', 'page_version_updated_at', 'missionary', NULL, FALSE, FALSE, FALSE, 'internal'),
  ('publish_intents', 'page_version_updated_at', 'public', NULL, FALSE, FALSE, FALSE, 'internal'),
  ('publish_intents', 'page_version_updated_at', 'export', NULL, FALSE, FALSE, FALSE, 'internal');

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb);
DROP FUNCTION tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[]);

CREATE FUNCTION tenant_guard.request_site_publish(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_page_version_id uuid, p_page_slug text, p_subject_kind text, p_ministry_assignment_id uuid, p_fund_id uuid, p_referenced_worker_ids uuid[], p_referenced_fund_ids uuid[], p_navigation_doc_id uuid, p_navigation_updated_at timestamp with time zone, p_reach text, p_locale text, p_navigation_referenced_worker_ids uuid[] DEFAULT '{}'::uuid[], p_navigation_referenced_fund_ids uuid[] DEFAULT '{}'::uuid[], p_page_referenced_page_paths text[] DEFAULT '{}'::text[], p_navigation_referenced_page_paths text[] DEFAULT '{}'::text[], p_page_body jsonb DEFAULT NULL::jsonb, p_navigation_body jsonb DEFAULT NULL::jsonb, p_page_version_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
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
    expires_at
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
$function$;

CREATE FUNCTION tenant_guard.fulfil_site_publish(p_tenant_id uuid, p_intent_id uuid, p_page_doc_id uuid, p_page_version_id uuid, p_page_slug text, p_page_body jsonb, p_page_media_asset_ids uuid[], p_page_referenced_worker_ids uuid[], p_page_referenced_fund_ids uuid[], p_navigation_doc_id uuid, p_navigation_updated_at timestamp with time zone, p_navigation_body jsonb, p_content_digest text, p_navigation_referenced_worker_ids uuid[] DEFAULT '{}'::uuid[], p_navigation_referenced_fund_ids uuid[] DEFAULT '{}'::uuid[], p_page_referenced_page_paths text[] DEFAULT '{}'::text[], p_navigation_referenced_page_paths text[] DEFAULT '{}'::text[], p_page_version_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
     OR v_intent.page_version_updated_at IS DISTINCT FROM p_page_version_updated_at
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
      v_intent.page_version_id, v_intent.page_version_updated_at, v_intent.locale, v_path,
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
$function$;

REVOKE ALL ON FUNCTION tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz)
  TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.request_site_publish(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_page_version_id uuid, p_page_slug text, p_subject_kind text, p_ministry_assignment_id uuid, p_fund_id uuid, p_referenced_worker_ids uuid[], p_referenced_fund_ids uuid[], p_navigation_doc_id uuid, p_navigation_updated_at timestamp with time zone, p_reach text, p_locale text, p_navigation_referenced_worker_ids uuid[] DEFAULT '{}'::uuid[], p_navigation_referenced_fund_ids uuid[] DEFAULT '{}'::uuid[], p_page_referenced_page_paths text[] DEFAULT '{}'::text[], p_navigation_referenced_page_paths text[] DEFAULT '{}'::text[], p_page_body jsonb DEFAULT NULL::jsonb, p_navigation_body jsonb DEFAULT NULL::jsonb, p_page_version_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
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
    p_page_body, p_navigation_body, p_page_version_updated_at
  );
$function$;

CREATE FUNCTION public.fulfil_site_publish(p_intent_id uuid, p_page_doc_id uuid, p_page_version_id uuid, p_page_slug text, p_page_body jsonb, p_page_media_asset_ids uuid[], p_page_referenced_worker_ids uuid[], p_page_referenced_fund_ids uuid[], p_navigation_doc_id uuid, p_navigation_updated_at timestamp with time zone, p_navigation_body jsonb, p_content_digest text, p_navigation_referenced_worker_ids uuid[] DEFAULT '{}'::uuid[], p_navigation_referenced_fund_ids uuid[] DEFAULT '{}'::uuid[], p_page_referenced_page_paths text[] DEFAULT '{}'::text[], p_navigation_referenced_page_paths text[] DEFAULT '{}'::text[], p_page_version_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    p_navigation_referenced_page_paths,
    p_page_version_updated_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamptz, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamptz)
  TO authenticated;
REVOKE ALL ON FUNCTION public.fulfil_site_publish(uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fulfil_site_publish(uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamptz, jsonb, text, uuid[], uuid[], text[], text[], timestamptz)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
