-- AL-2671 N6 tie-off: an active staff session answer names its two deadlines,
-- so the page can warn a person before the idle limit and the 12-hour limit.
-- idle_ends_at is the last activity this call leaves stored, plus 60 minutes.
-- ends_at is the earlier of the session's start plus 12 hours and the
-- provider's own end. checked_at is the time the function answered, so a
-- page can judge both by the server's clock, not the device's. Nothing else
-- changes: the same checks, the same writes, and CREATE OR REPLACE keeps the
-- function's owner and grants.
BEGIN;

CREATE OR REPLACE FUNCTION private.staff_session_state(p_user uuid, p_session uuid, p_tenant uuid, p_touch boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_started timestamptz;
  v_provider_end timestamptz;
  v_seen timestamptz;
  v_ended timestamptz;
  v_now timestamptz;
  v_staff boolean;
  v_proof text;
BEGIN
  IF p_user IS NULL OR p_session IS NULL THEN RETURN '{"state":"expired"}'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM authz.memberships m JOIN public.tenants t ON t.id = m.tenant_id
    WHERE m.user_id = p_user AND m.is_active AND m.revoked_at IS NULL AND m.role = 'staff' AND t.status = 'active'
  ) INTO v_staff;

  IF NOT v_staff AND NOT EXISTS (SELECT 1 FROM private.staff_sessions WHERE session_id = p_session) THEN
    RETURN jsonb_build_object('state', CASE WHEN p_tenant IS NULL THEN 'unrestricted' ELSE 'forbidden' END);
  END IF;

  SELECT s.created_at, s.not_after INTO v_started, v_provider_end
  FROM auth.sessions s WHERE s.id = p_session AND s.user_id = p_user FOR KEY SHARE OF s;
  IF v_started IS NULL THEN RETURN '{"state":"expired"}'; END IF;

  SELECT last_seen_at, ended_at INTO v_seen, v_ended
  FROM private.staff_sessions WHERE session_id = p_session FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO private.staff_sessions(session_id, last_seen_at) VALUES (p_session, v_started)
    ON CONFLICT DO NOTHING;
    SELECT last_seen_at, ended_at INTO STRICT v_seen, v_ended
    FROM private.staff_sessions WHERE session_id = p_session FOR UPDATE;
  END IF;
  v_now := clock_timestamp();
  IF v_ended IS NOT NULL OR v_now >= v_started + interval '12 hours'
     OR v_now >= v_seen + interval '60 minutes' OR v_now >= v_provider_end THEN
    IF v_ended IS NULL THEN
      UPDATE private.staff_sessions SET ended_at = v_now WHERE session_id = p_session;
    END IF;
    RETURN '{"state":"expired"}';
  END IF;

  IF p_tenant IS NOT NULL THEN
    PERFORM 1 FROM authz.memberships m JOIN public.tenants t ON t.id = m.tenant_id
    WHERE m.user_id = p_user AND m.tenant_id = p_tenant AND m.is_active AND m.revoked_at IS NULL AND m.role = 'staff'
      AND t.status = 'active' FOR SHARE OF m, t;
    IF NOT FOUND THEN RETURN '{"state":"forbidden"}'; END IF;
    SELECT method INTO v_proof FROM private.staff_session_proofs
    WHERE session_id = p_session AND tenant_id = p_tenant AND proved_at > v_now - interval '10 minutes';
  END IF;

  IF p_touch AND p_tenant IS NULL AND v_seen < statement_timestamp() THEN
    UPDATE private.staff_sessions SET last_seen_at = v_now WHERE session_id = p_session;
    v_seen := v_now;
  END IF;
  RETURN jsonb_build_object(
    'state', 'active', 'user_id', p_user, 'session_id', p_session, 'proof', v_proof,
    'idle_ends_at', v_seen + interval '60 minutes',
    'ends_at', least(v_started + interval '12 hours', v_provider_end),
    'checked_at', v_now);
END $$;

COMMIT;
