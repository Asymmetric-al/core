BEGIN;

CREATE TABLE private.staff_sessions (
  session_id uuid PRIMARY KEY REFERENCES auth.sessions(id) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL,
  ended_at timestamptz
);
CREATE TABLE private.staff_session_proofs (
  session_id uuid NOT NULL REFERENCES private.staff_sessions ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants ON DELETE RESTRICT,
  proved_at timestamptz NOT NULL,
  method text NOT NULL CHECK (method IN ('password')),
  PRIMARY KEY (session_id, tenant_id)
);
ALTER TABLE private.staff_sessions OWNER TO postgres;
ALTER TABLE private.staff_session_proofs OWNER TO postgres;
ALTER TABLE private.staff_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE private.staff_session_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_session_proofs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.staff_sessions, private.staff_session_proofs FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.staff_session_state(p_user uuid, p_session uuid, p_tenant uuid, p_touch boolean DEFAULT true)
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
  END IF;
  RETURN jsonb_build_object('state', 'active', 'user_id', p_user, 'session_id', p_session, 'proof', v_proof);
END $$;

CREATE FUNCTION private.staff_session_is_current(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions s
    LEFT JOIN private.staff_sessions l ON l.session_id = s.id
    WHERE s.user_id = p_user_id AND s.id = p_session_id
      AND l.ended_at IS NULL
      AND clock_timestamp() < s.created_at + interval '12 hours'
      AND clock_timestamp() < coalesce(l.last_seen_at, s.created_at) + interval '60 minutes'
      AND (s.not_after IS NULL OR clock_timestamp() < s.not_after)
  );
$$;

CREATE FUNCTION private.staff_proof_is_fresh(p_tenant_id uuid, p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.staff_session_is_current(p_user_id, p_session_id) AND EXISTS (
    SELECT 1 FROM private.staff_session_proofs p
    JOIN authz.memberships m ON m.tenant_id = p.tenant_id AND m.user_id = p_user_id
    JOIN public.tenants t ON t.id = m.tenant_id
    WHERE p.session_id = p_session_id AND p.tenant_id = p_tenant_id
      AND p.proved_at > clock_timestamp() - interval '10 minutes'
      AND m.is_active AND m.revoked_at IS NULL AND m.role = 'staff' AND t.status = 'active'
  );
$$;

ALTER FUNCTION private.staff_session_is_current(uuid,uuid) OWNER TO postgres;
ALTER FUNCTION private.staff_proof_is_fresh(uuid,uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_session_is_current(uuid,uuid), private.staff_proof_is_fresh(uuid,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.staff_session_is_current(uuid,uuid), private.staff_proof_is_fresh(uuid,uuid,uuid)
  TO tenant_guard;

CREATE FUNCTION public.check_staff_session(p_tenant_id uuid, p_touch boolean DEFAULT true)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.staff_session_state(auth.uid(), (auth.jwt()->>'session_id')::uuid, p_tenant_id, p_touch);
$$;

CREATE FUNCTION public.record_staff_proof(p_user_id uuid, p_session_id uuid, p_tenant_id uuid, p_method text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_method IS NULL OR p_method NOT IN ('password') THEN RETURN false; END IF;
  IF private.staff_session_state(p_user_id, p_session_id, p_tenant_id)->>'state' <> 'active' THEN RETURN false; END IF;
  INSERT INTO private.staff_session_proofs(session_id, tenant_id, proved_at, method)
  VALUES (p_session_id, p_tenant_id, clock_timestamp(), p_method)
  ON CONFLICT (session_id, tenant_id) DO UPDATE SET proved_at = EXCLUDED.proved_at, method = EXCLUDED.method;
  RETURN true;
END $$;

ALTER FUNCTION private.staff_session_state(uuid,uuid,uuid,boolean) OWNER TO postgres;
ALTER FUNCTION public.check_staff_session(uuid,boolean) OWNER TO postgres;
ALTER FUNCTION public.record_staff_proof(uuid,uuid,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_session_state(uuid,uuid,uuid,boolean), public.check_staff_session(uuid,boolean),
  public.record_staff_proof(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_staff_session(uuid,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_staff_proof(uuid,uuid,uuid,text) TO service_role;

COMMIT;
