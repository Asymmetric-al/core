-- Down for 20270357382100_al2671_fund_names.sql.
-- Restores the three fund commands as they were before that file and drops the
-- three functions it added. No row was written. The newer application shows
-- "could not be checked" in place of the list until it is rolled back too.

BEGIN;

SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_organization_fund(p_tenant_id uuid, p_legal_entity_id uuid, p_name text, p_restriction_class text, p_public_visibility text, p_public_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_name TEXT;
  v_name_visible_len INTEGER;
  v_restriction_class TEXT;
  v_public_visibility TEXT;
  v_public_note TEXT;
  v_entity_id UUID;
  v_entity_currency TEXT;
  v_entity_ids UUID[];
  v_entity_currencies TEXT[];
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_fund RECORD;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_name := private.normalize_fund_text(p_name);
  v_name_visible_len := pg_catalog.char_length(
    pg_catalog.regexp_replace(COALESCE(v_name, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
  );
  IF v_name IS NULL
     OR v_name_visible_len < 1
     OR pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'fund_name_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A non-blank fund name of 1 to 160 characters is required.';
  END IF;

  v_restriction_class := COALESCE(NULLIF(pg_catalog.btrim(p_restriction_class), ''), 'unrestricted');
  IF v_restriction_class NOT IN ('unrestricted', 'purpose_restricted') THEN
    RAISE EXCEPTION 'fund_restriction_class_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_public_visibility := COALESCE(NULLIF(pg_catalog.btrim(p_public_visibility), ''), 'hidden');
  IF v_public_visibility NOT IN ('listed', 'direct_link_only', 'hidden') THEN
    RAISE EXCEPTION 'fund_visibility_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_public_note := NULLIF(private.normalize_fund_text(p_public_note), '');
  IF v_public_note IS NOT NULL AND pg_catalog.char_length(v_public_note) > 500 THEN
    RAISE EXCEPTION 'fund_public_note_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A public note must be at most 500 characters.';
  END IF;

  IF p_legal_entity_id IS NOT NULL THEN
    SELECT le.id, le.currency
      INTO v_entity_id, v_entity_currency
      FROM public.legal_entities AS le
     WHERE le.tenant_id = v_ctx.tenant_id
       AND le.id = p_legal_entity_id
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'legal_entity_not_found'
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    SELECT pg_catalog.array_agg(e.id), pg_catalog.array_agg(e.currency)
      INTO v_entity_ids, v_entity_currencies
      FROM (
        SELECT le.id, le.currency
          FROM public.legal_entities AS le
         WHERE le.tenant_id = v_ctx.tenant_id
         ORDER BY le.id
           FOR SHARE
      ) AS e;
    IF COALESCE(pg_catalog.cardinality(v_entity_ids), 0) <> 1 THEN
      RAISE EXCEPTION 'legal_entity_required'
        USING ERRCODE = '22023';
    END IF;
    v_entity_id := v_entity_ids[1];
    v_entity_currency := v_entity_currencies[1];
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.funds (
    tenant_id,
    legal_entity_id,
    name,
    currency,
    fund_kind,
    public_visibility,
    restriction_class,
    public_note,
    is_active,
    created_at,
    updated_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_entity_id,
    v_name,
    v_entity_currency,
    'organization',
    v_public_visibility,
    v_restriction_class,
    v_public_note,
    true,
    v_now,
    v_now
  )
  RETURNING id,
            tenant_id,
            legal_entity_id,
            name,
            currency,
            fund_kind,
            public_visibility,
            restriction_class,
            public_note,
            is_active,
            shortcut_rank,
            created_at,
            updated_at
    INTO v_fund;

  v_after := pg_catalog.jsonb_build_object(
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_fund.name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', v_fund.restriction_class,
    'public_note', v_fund.public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank
  );

  v_payload := pg_catalog.jsonb_build_object(
    'legal_entity_id', v_entity_id,
    'name', v_name,
    'restriction_class', v_restriction_class,
    'public_visibility', v_public_visibility,
    'public_note', v_public_note
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.organization_fund.create',
    'fund',
    v_fund.id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    v_after
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'organization_fund_created',
    'fund',
    v_fund.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', v_fund.id,
      'before', NULL,
      'after', v_after
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_fund.name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', v_fund.restriction_class,
    'public_note', v_fund.public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank,
    'created_at', v_fund.created_at,
    'updated_at', v_fund.updated_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.update_organization_fund(p_tenant_id uuid, p_fund_id uuid, p_name text DEFAULT NULL::text, p_public_note text DEFAULT NULL::text, p_restriction_class text DEFAULT NULL::text, p_clear_public_note boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_name TEXT;
  v_name_visible_len INTEGER;
  v_public_note TEXT;
  v_update_note BOOLEAN;
  v_clear_note BOOLEAN;
  v_restriction_class TEXT;
  v_fund RECORD;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_before JSONB;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');
  v_update_note := false;
  v_clear_note := COALESCE(p_clear_public_note, false);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF p_fund_id IS NULL THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_name IS NOT NULL THEN
    v_name := private.normalize_fund_text(p_name);
    v_name_visible_len := pg_catalog.char_length(
      pg_catalog.regexp_replace(COALESCE(v_name, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
    );
    IF v_name IS NULL
       OR v_name_visible_len < 1
       OR pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160 THEN
      RAISE EXCEPTION 'fund_name_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A non-blank fund name of 1 to 160 characters is required.';
    END IF;
  END IF;

  IF v_clear_note THEN
    IF p_public_note IS NOT NULL
       AND NULLIF(private.normalize_fund_text(p_public_note), '') IS NOT NULL THEN
      RAISE EXCEPTION 'fund_public_note_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'Cannot provide a non-empty public note while clearing it.';
    END IF;
    v_update_note := true;
    v_public_note := NULL;
  ELSIF p_public_note IS NOT NULL THEN
    v_update_note := true;
    v_public_note := NULLIF(private.normalize_fund_text(p_public_note), '');
    IF v_public_note IS NOT NULL AND pg_catalog.char_length(v_public_note) > 500 THEN
      RAISE EXCEPTION 'fund_public_note_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A public note must be at most 500 characters.';
    END IF;
  END IF;

  IF p_restriction_class IS NOT NULL
     AND p_restriction_class NOT IN ('unrestricted', 'purpose_restricted') THEN
    RAISE EXCEPTION 'fund_restriction_class_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT f.id,
         f.tenant_id,
         f.legal_entity_id,
         f.name,
         f.currency,
         f.fund_kind,
         f.public_visibility,
         f.restriction_class,
         f.public_note,
         f.is_active,
         f.is_reserved_fee_cover,
         f.shortcut_rank,
         f.created_at,
         f.updated_at
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_fund.fund_kind IS DISTINCT FROM 'organization' OR v_fund.is_reserved_fee_cover THEN
    RAISE EXCEPTION 'fund_not_organization'
      USING ERRCODE = '23514';
  END IF;

  v_name := COALESCE(v_name, v_fund.name);
  v_public_note := CASE WHEN v_update_note THEN v_public_note ELSE v_fund.public_note END;
  v_restriction_class := COALESCE(p_restriction_class, v_fund.restriction_class);

  IF v_restriction_class IS DISTINCT FROM v_fund.restriction_class THEN
    IF private.fund_has_money_history(v_ctx.tenant_id, p_fund_id) THEN
      RAISE EXCEPTION 'This fund has received a gift. Close this fund and open another to use a different restriction class.'
        USING ERRCODE = '23514',
              HINT = 'fund_restriction_class_locked';
    END IF;
  END IF;

  IF v_name IS DISTINCT FROM v_fund.name
     AND (
       v_fund.restriction_class = 'purpose_restricted'
       OR v_restriction_class = 'purpose_restricted'
     ) THEN
    IF private.fund_has_money_history(v_ctx.tenant_id, p_fund_id) THEN
      RAISE EXCEPTION 'This fund has received a gift. Close this fund and open another to change what it is for.'
        USING ERRCODE = '23514',
              HINT = 'fund_purpose_name_locked';
    END IF;
  END IF;

  v_before := pg_catalog.jsonb_build_object(
    'name', v_fund.name,
    'public_note', v_fund.public_note,
    'restriction_class', v_fund.restriction_class
  );

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.funds AS f
     SET name = v_name,
         public_note = v_public_note,
         restriction_class = v_restriction_class,
         updated_at = v_now
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  v_after := pg_catalog.jsonb_build_object(
    'name', v_name,
    'public_note', v_public_note,
    'restriction_class', v_restriction_class
  );

  v_payload := pg_catalog.jsonb_build_object(
    'fund_id', p_fund_id,
    'name', v_name,
    'public_note', v_public_note,
    'restriction_class', v_restriction_class
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.organization_fund.update',
    'fund',
    p_fund_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object('before', v_before, 'after', v_after)
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'organization_fund_updated',
    'fund',
    p_fund_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'before', v_before,
      'after', v_after
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', v_fund.public_visibility,
    'restriction_class', v_restriction_class,
    'public_note', v_public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank,
    'created_at', v_fund.created_at,
    'updated_at', v_now
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.set_organization_fund_visibility(p_tenant_id uuid, p_fund_id uuid, p_public_visibility text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_reason_visible_len INTEGER;
  v_fund RECORD;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_before JSONB;
  v_after JSONB;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_settings');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF p_fund_id IS NULL THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_public_visibility IS NULL
     OR p_public_visibility NOT IN ('listed', 'direct_link_only', 'hidden') THEN
    RAISE EXCEPTION 'fund_visibility_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := NULLIF(private.normalize_fund_text(p_reason), '');
  IF v_reason IS NOT NULL AND pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'fund_visibility_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT f.id,
         f.tenant_id,
         f.legal_entity_id,
         f.name,
         f.currency,
         f.fund_kind,
         f.public_visibility,
         f.restriction_class,
         f.public_note,
         f.is_active,
         f.is_reserved_fee_cover,
         f.shortcut_rank,
         f.created_at,
         f.updated_at
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'fund_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_fund.fund_kind IS DISTINCT FROM 'organization' OR v_fund.is_reserved_fee_cover THEN
    RAISE EXCEPTION 'fund_not_organization'
      USING ERRCODE = '23514';
  END IF;

  IF v_fund.is_active IS NOT TRUE AND p_public_visibility <> 'hidden' THEN
    RAISE EXCEPTION 'closed_fund_cannot_be_exposed'
      USING ERRCODE = '23514';
  END IF;

  IF v_fund.public_visibility = 'listed' AND p_public_visibility = 'hidden' THEN
    v_reason_visible_len := pg_catalog.char_length(
      pg_catalog.regexp_replace(COALESCE(v_reason, ''), E'[\u200B\u200C\u200D\u2060\uFEFF]', '', 'g')
    );
    IF v_reason IS NULL OR v_reason_visible_len < 3 OR pg_catalog.char_length(v_reason) > 500 THEN
      RAISE EXCEPTION 'fund_visibility_reason_required'
        USING ERRCODE = '22023',
              DETAIL = 'A non-blank reason of 3 to 500 characters is required to hide a listed fund.';
    END IF;
  END IF;

  v_before := pg_catalog.jsonb_build_object(
    'public_visibility', v_fund.public_visibility,
    'is_active', v_fund.is_active
  );
  v_after := pg_catalog.jsonb_build_object(
    'public_visibility', p_public_visibility,
    'is_active', v_fund.is_active
  );

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.funds AS f
     SET public_visibility = p_public_visibility,
         updated_at = v_now
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.id = p_fund_id;

  v_payload := pg_catalog.jsonb_build_object(
    'fund_id', p_fund_id,
    'public_visibility', p_public_visibility,
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := CASE
    WHEN v_reason IS NOT NULL
    THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')), 'hex')
    ELSE NULL
  END;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.organization_fund.set_visibility',
    'fund',
    p_fund_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object('before', v_before, 'after', v_after)
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'organization_fund_visibility_changed',
    'fund',
    p_fund_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'before', v_before,
      'after', v_after,
      'reason', v_reason,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'id', v_fund.id,
    'legal_entity_id', v_fund.legal_entity_id,
    'name', v_fund.name,
    'currency', v_fund.currency,
    'fund_kind', v_fund.fund_kind,
    'public_visibility', p_public_visibility,
    'restriction_class', v_fund.restriction_class,
    'public_note', v_fund.public_note,
    'is_active', v_fund.is_active,
    'shortcut_rank', v_fund.shortcut_rank,
    'created_at', v_fund.created_at,
    'updated_at', v_now
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.fund_names_to_review();
DROP FUNCTION private.refuse_worker_name_in_fund(uuid, text, text);
DROP FUNCTION private.withheld_worker_names(uuid);

NOTIFY pgrst, 'reload schema';

COMMIT;
