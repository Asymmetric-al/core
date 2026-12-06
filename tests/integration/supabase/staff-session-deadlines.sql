-- AL-2671 N6 tie-off: public.check_staff_session with touch off writes
-- nothing, with touch on renews the stored last activity, and an active answer
-- names the two deadlines: the stored last activity plus 60 minutes, and the
-- earlier of the session's start plus 12 hours and the provider's own end,
-- with the time the function answered, so a page can keep the server's time.
-- A donor's answer names none.
BEGIN;
DO $$
DECLARE
  v_tenant uuid := gen_random_uuid();
  v_staff uuid := gen_random_uuid();
  v_donor uuid := gen_random_uuid();
  v_session uuid := gen_random_uuid();
  v_donor_session uuid := gen_random_uuid();
  v_started timestamptz := now() - interval '2 hours';
  v_seen timestamptz := now() - interval '10 minutes';
  v_row tid;
  v_after_row tid;
  v_after_seen timestamptz;
  v_ended timestamptz;
  r jsonb;
BEGIN
  INSERT INTO public.tenants (id, name, slug) VALUES (v_tenant, 'Deadlines', 'deadlines-' || v_tenant);
  INSERT INTO auth.users (id) VALUES (v_staff), (v_donor);
  INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin) VALUES
    (v_staff, v_tenant, 'staff', 'finance', true, false),
    (v_donor, v_tenant, 'donor', null, true, false);
  INSERT INTO auth.sessions (id, user_id, created_at) VALUES
    (v_session, v_staff, v_started), (v_donor_session, v_donor, v_started);
  INSERT INTO private.staff_sessions (session_id, last_seen_at) VALUES (v_session, v_seen);
  SELECT ctid INTO STRICT v_row FROM private.staff_sessions WHERE session_id = v_session;

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', v_staff, 'session_id', v_session, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.check_staff_session(NULL, false);
  RESET ROLE;
  SELECT ctid, last_seen_at, ended_at INTO STRICT v_after_row, v_after_seen, v_ended
    FROM private.staff_sessions WHERE session_id = v_session;
  IF r->>'state' IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'touch off: not active: %', r; END IF;
  IF v_after_row <> v_row OR v_after_seen <> v_seen OR v_ended IS NOT NULL THEN
    RAISE EXCEPTION 'touch off wrote the session record';
  END IF;
  IF (r->>'idle_ends_at')::timestamptz IS DISTINCT FROM v_seen + interval '60 minutes' THEN
    RAISE EXCEPTION 'touch off: idle_ends_at % is not the stored last activity plus 60 minutes', r->>'idle_ends_at';
  END IF;
  IF (r->>'ends_at')::timestamptz IS DISTINCT FROM v_started + interval '12 hours' THEN
    RAISE EXCEPTION 'touch off: ends_at % is not the start plus 12 hours', r->>'ends_at';
  END IF;
  IF (r->>'checked_at')::timestamptz IS NULL
     OR (r->>'checked_at')::timestamptz NOT BETWEEN now() AND clock_timestamp() THEN
    RAISE EXCEPTION 'touch off: checked_at % is not the time the function answered', r->>'checked_at';
  END IF;

  SET LOCAL ROLE authenticated;
  r := public.check_staff_session(v_tenant, true);
  RESET ROLE;
  SELECT ctid INTO STRICT v_after_row FROM private.staff_sessions WHERE session_id = v_session;
  IF r->>'state' IS DISTINCT FROM 'active' OR v_after_row <> v_row THEN
    RAISE EXCEPTION 'a check for one organization wrote the session record: %', r;
  END IF;

  SET LOCAL ROLE authenticated;
  r := public.check_staff_session(NULL, true);
  RESET ROLE;
  SELECT ctid, last_seen_at INTO STRICT v_after_row, v_after_seen
    FROM private.staff_sessions WHERE session_id = v_session;
  IF r->>'state' IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'touch on: not active: %', r; END IF;
  IF v_after_row = v_row OR v_after_seen <= v_seen THEN
    RAISE EXCEPTION 'touch on did not renew the stored last activity';
  END IF;
  IF (r->>'idle_ends_at')::timestamptz IS DISTINCT FROM v_after_seen + interval '60 minutes' THEN
    RAISE EXCEPTION 'touch on: idle_ends_at % is not the renewed last activity plus 60 minutes', r->>'idle_ends_at';
  END IF;
  IF (r->>'ends_at')::timestamptz IS DISTINCT FROM v_started + interval '12 hours' THEN
    RAISE EXCEPTION 'touch on moved ends_at to %', r->>'ends_at';
  END IF;
  IF (r->>'checked_at')::timestamptz IS DISTINCT FROM v_after_seen THEN
    RAISE EXCEPTION 'touch on: checked_at % is not the renewed last activity', r->>'checked_at';
  END IF;

  UPDATE auth.sessions SET not_after = v_started + interval '3 hours' WHERE id = v_session;
  SET LOCAL ROLE authenticated;
  r := public.check_staff_session(NULL, false);
  RESET ROLE;
  IF (r->>'ends_at')::timestamptz IS DISTINCT FROM v_started + interval '3 hours' THEN
    RAISE EXCEPTION 'ends_at % is not the provider''s earlier end', r->>'ends_at';
  END IF;

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', v_donor, 'session_id', v_donor_session, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  r := public.check_staff_session(NULL, true);
  RESET ROLE;
  IF r->>'state' IS DISTINCT FROM 'unrestricted' OR r ? 'idle_ends_at' OR r ? 'ends_at' OR r ? 'checked_at' THEN
    RAISE EXCEPTION 'a donor''s answer named a deadline: %', r;
  END IF;
  IF EXISTS (SELECT 1 FROM private.staff_sessions WHERE session_id = v_donor_session) THEN
    RAISE EXCEPTION 'a donor''s check wrote a staff session record';
  END IF;
END $$;
ROLLBACK;
