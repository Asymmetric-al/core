-- Rollback of 20270357366717_al2671_one_confirmed_relink.sql (AL-2671).
-- Drops the two seven-argument functions and restores the older ones with their
-- text, owner, marks and grants: both five-argument functions as 20261130051200
-- made them, both six-argument functions as 20270175010000 made them. No row
-- changed on the way up, so none changes here. A gift that was relinked in between
-- keeps its donor, correction and history.
-- Roll the app back first: the present app calls the seven-argument function, and
-- without it a relink gets an error answer and writes nothing.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text, boolean);

CREATE FUNCTION tenant_guard.relink_staged_gift_donor(
  p_tenant_id uuid,
  p_staged_gift_id uuid,
  p_donor_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_source_surface text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_donation_id UUID;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_donor_exists BOOLEAN;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_correction_id UUID;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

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

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_relink_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_donor_id IS NULL
     OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'staged_gift_relink_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_surface IS NULL
     OR p_source_surface NOT IN ('contribution_hub', 'donor_crm_record') THEN
    RAISE EXCEPTION 'staged_gift_relink_source_surface_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM d.id
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  SELECT g.id, g.donation_id, g.donor_id, g.status, g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND pg.staged_gift_id = p_staged_gift_id
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status NOT IN ('received', 'needs_review') THEN
    RAISE EXCEPTION 'staged_gift_not_relinkable'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  SELECT true
    INTO v_donor_exists
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = p_donor_id;
  v_donor_exists := FOUND;

  IF v_donor_exists IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();
  v_correction_id := pg_catalog.gen_random_uuid();

  UPDATE public.donations AS d
     SET donor_id = p_donor_id,
         updated_at = v_now
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_gift.donation_id;

  UPDATE public.staged_gifts AS g
     SET donor_id = p_donor_id,
         donor_match_status = 'corrected',
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.contribution_corrections (
    id,
    tenant_id,
    donation_id,
    staged_gift_id,
    correction_type,
    status,
    reason,
    source_surface,
    actor_profile_id,
    before_summary,
    after_summary,
    applied_at
  )
  VALUES (
    v_correction_id,
    v_ctx.tenant_id,
    v_gift.donation_id,
    p_staged_gift_id,
    'donor_relink',
    'applied',
    v_reason,
    p_source_surface,
    v_profile_id,
    pg_catalog.jsonb_build_object('donorId', v_gift.donor_id),
    pg_catalog.jsonb_build_object('donorId', p_donor_id),
    v_now
  );

  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'donor_id', p_donor_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason,
    'source_surface', p_source_surface
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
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
    'contributions.staged_gift.relink_donor',
    'staged_gift',
    p_staged_gift_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'staged_gift_id', p_staged_gift_id,
      'from_donor_id', v_gift.donor_id,
      'donor_id', p_donor_id,
      'correction_id', v_correction_id
    )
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
    'staged_gift_donor_relinked',
    'staged_gift',
    p_staged_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from_donor_id', v_gift.donor_id,
      'to_donor_id', p_donor_id,
      'reason_sha256', v_reason_digest,
      'source_surface', p_source_surface,
      'correction_id', v_correction_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'donation_id', v_gift.donation_id,
    'from_donor_id', v_gift.donor_id,
    'donor_id', p_donor_id,
    'updated_at', v_now,
    'correction_id', v_correction_id
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text
) TO authenticated;

CREATE FUNCTION tenant_guard.relink_staged_gift_donor(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_donor_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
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
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_donation_id UUID;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_donor_exists BOOLEAN;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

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

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_relink_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_donor_id IS NULL
     OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'staged_gift_relink_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  PERFORM d.id
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  SELECT g.id, g.donation_id, g.donor_id, g.status, g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND pg.staged_gift_id = p_staged_gift_id
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status NOT IN ('received', 'needs_review') THEN
    RAISE EXCEPTION 'staged_gift_not_relinkable'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  SELECT true
    INTO v_donor_exists
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = p_donor_id;
  v_donor_exists := FOUND;

  IF v_donor_exists IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  UPDATE public.donations AS d
     SET donor_id = p_donor_id,
         updated_at = v_now
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_gift.donation_id;

  UPDATE public.staged_gifts AS g
     SET donor_id = p_donor_id,
         donor_match_status = 'corrected',
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'donor_id', p_donor_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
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
    'contributions.staged_gift.relink_donor',
    'staged_gift',
    p_staged_gift_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'staged_gift_id', p_staged_gift_id,
      'from_donor_id', v_gift.donor_id,
      'donor_id', p_donor_id
    )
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
    'staged_gift_donor_relinked',
    'staged_gift',
    p_staged_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'from_donor_id', v_gift.donor_id,
      'to_donor_id', p_donor_id,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'donation_id', v_gift.donation_id,
    'from_donor_id', v_gift.donor_id,
    'donor_id', p_donor_id,
    'updated_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.relink_staged_gift_donor(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_donor_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.relink_staged_gift_donor(
    p_tenant_id,
    p_staged_gift_id,
    p_donor_id,
    p_expected_updated_at,
    p_reason
  );
$$;

REVOKE ALL ON FUNCTION public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.relink_staged_gift_donor(
  p_tenant_id uuid,
  p_staged_gift_id uuid,
  p_donor_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_source_surface text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.relink_staged_gift_donor(
    p_tenant_id,
    p_staged_gift_id,
    p_donor_id,
    p_expected_updated_at,
    p_reason,
    p_source_surface
  );
$$;

DROP FUNCTION public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text, boolean);

NOTIFY pgrst, 'reload schema';
COMMIT;
