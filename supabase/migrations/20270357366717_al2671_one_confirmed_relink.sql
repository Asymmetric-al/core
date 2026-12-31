-- EXPAND-EXCEPTION: drops the two five-argument relink_staged_gift_donor functions and tenant_guard's six-argument one. The screens of the running release relink with the six-argument function in public, which keeps its name, arguments and grants and calls the new seven-argument command. The five-argument functions have one caller left, the route POST /api/admin/contributions/relink, and no screen, job, script, automation or database function calls that route. Until the new app is live, a request to it gets an error answer and writes nothing. Only the public function called tenant_guard's six-argument one. issue=AL-2671
-- AL-2671 (FR-223): one command gives a waiting gift another donor, and it asks
-- for the confirmation itself, as the other high-risk commands do.
--
-- openspec/contracts/contribution-operations.md ("High-Risk Contribution Actions
-- Require A Granular Capability And Reason") asks for a capability, a reason and
-- a confirmation before a donor relink.
--
-- 1. tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text, boolean)
--    is the command. It is the six-argument command of 20270175010000 with two
--    additions. After it knows the caller, and before it takes a lock or reads the
--    gift, it asks private.confirm_contribution_change for the reason and the
--    confirmation. And it reads the chosen donor under a share lock, after the
--    gift, and refuses an archived one (donor_archived). p_confirmed has no
--    default, so a call that leaves it out is a call of another function.
-- 2. public.relink_staged_gift_donor with the same seven arguments calls it. The
--    action route of the contribution screens,
--    POST /api/admin/contribution-operations/actions, uses this one.
-- 3. public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text)
--    stays for the release that runs while this file is applied: its action route
--    checks the confirmation and then calls it. It now calls the new command with
--    true, so there is one body. It goes in the release after this one.
--    tenant_guard's six-argument function has no caller then and is dropped here,
--    so that tenant_guard has no relink that takes no confirmation.
-- 4. Both five-argument functions are dropped, without CASCADE. The route that
--    called them leaves the app in the same change.
--
-- No row changes. Gifts that were relinked before keep their donor and history.
--
-- Grants: docs/security/function-execute-grants/al-2671-one-relink.md.
--
-- Locks: only on the functions. Each wait is at most five seconds.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at the first DROP FUNCTION (42883) and changes nothing. This file has
-- committed when this read-only check is true:
-- Check begins
--   SELECT pg_catalog.to_regprocedure('public.relink_staged_gift_donor(uuid,uuid,uuid,timestamptz,text)') IS NULL
--      AND pg_catalog.to_regprocedure('tenant_guard.relink_staged_gift_donor(uuid,uuid,uuid,timestamptz,text)') IS NULL
--      AND pg_catalog.to_regprocedure('tenant_guard.relink_staged_gift_donor(uuid,uuid,uuid,timestamptz,text,text)') IS NULL
--      AND pg_catalog.to_regprocedure('public.relink_staged_gift_donor(uuid,uuid,uuid,timestamptz,text,text,boolean)') IS NOT NULL;
-- Check ends
-- Down: rollback_20270357366717_al2671_one_confirmed_relink.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text);

CREATE FUNCTION tenant_guard.relink_staged_gift_donor(
  p_tenant_id uuid,
  p_staged_gift_id uuid,
  p_donor_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_source_surface text,
  p_confirmed boolean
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
  v_donor_status TEXT;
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

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_relink_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.confirm_contribution_change(p_reason, p_confirmed);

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

  SELECT pg_catalog.lower(
           pg_catalog.btrim(
             dn.status,
             E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
           )
         )
    INTO v_donor_status
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = p_donor_id
     FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_donor_status = 'archived' THEN
    RAISE EXCEPTION 'donor_archived'
      USING ERRCODE = '23514';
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
  text,
  boolean
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text,
  boolean
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.relink_staged_gift_donor(
  p_tenant_id uuid,
  p_staged_gift_id uuid,
  p_donor_id uuid,
  p_expected_updated_at timestamptz,
  p_reason text,
  p_source_surface text,
  p_confirmed boolean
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
    p_source_surface,
    p_confirmed
  );
$$;

ALTER FUNCTION public.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text,
  boolean
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text,
  boolean
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.relink_staged_gift_donor(
  uuid,
  uuid,
  uuid,
  timestamptz,
  text,
  text,
  boolean
) TO authenticated;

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
    p_source_surface,
    true
  );
$$;

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text);
RESET ROLE;

NOTIFY pgrst, 'reload schema';
COMMIT;
