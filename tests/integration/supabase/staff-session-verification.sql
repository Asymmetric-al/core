\set ON_ERROR_STOP on
BEGIN;

SELECT gen_random_uuid() AS staff, gen_random_uuid() AS donor,
       gen_random_uuid() AS s1, gen_random_uuid() AS s2, gen_random_uuid() AS ds,
       gen_random_uuid() AS ta, gen_random_uuid() AS tb \gset

INSERT INTO public.tenants(id, name, slug) VALUES
  (:'ta', 'Ledger A', 'ledger-' || :'ta'), (:'tb', 'Ledger B', 'ledger-' || :'tb');
INSERT INTO auth.users(id) VALUES (:'staff'), (:'donor');
INSERT INTO authz.memberships(user_id, tenant_id, role, staff_role, is_active)
VALUES (:'staff', :'ta', 'staff', 'finance', true),
       (:'staff', :'tb', 'staff', 'finance', true),
       (:'donor', :'ta', 'donor', null, true);
INSERT INTO auth.sessions(id, user_id, created_at) VALUES
  (:'s1', :'staff', now()), (:'s2', :'staff', now()), (:'ds', :'donor', now() - interval '13 hours');

CREATE FUNCTION pg_temp.check_result(actual boolean, description text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM true THEN RAISE EXCEPTION '%', description; END IF;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.check_result(boolean,text) TO anon, authenticated, service_role, tenant_guard;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'staff', 'session_id', :'s1')::text, true) IS NOT NULL;
SELECT pg_temp.check_result(public.check_staff_session(:'ta')->>'state' = 'active', 'staff admitted');
SELECT pg_temp.check_result(public.check_staff_session(:'ta')->>'proof' IS NULL, 'fresh proof required');
RESET ROLE;

DO $$
DECLARE
  before_touch timestamptz;
  after_touch timestamptz;
  sid uuid := current_setting('request.jwt.claims')::jsonb->>'session_id';
BEGIN
  UPDATE private.staff_sessions SET last_seen_at = statement_timestamp() - interval '1 millisecond'
    WHERE session_id = sid RETURNING last_seen_at INTO before_touch;
  PERFORM public.check_staff_session(NULL);
  SELECT last_seen_at INTO STRICT after_touch FROM private.staff_sessions WHERE session_id = sid;
  IF after_touch <= before_touch THEN RAISE EXCEPTION 'last activity lost within a second'; END IF;
END $$;


SAVEPOINT idle_poll_series;
DO $$
DECLARE
  sid uuid := current_setting('request.jwt.claims')::jsonb->>'session_id';
  state text;
BEGIN
  FOR half_minute IN 1..122 LOOP
    UPDATE private.staff_sessions SET last_seen_at=last_seen_at-interval '30 seconds' WHERE session_id=sid;
    state := public.check_staff_session(NULL,false)->>'state';
    PERFORM pg_temp.check_result(state = CASE WHEN half_minute < 120 THEN 'active' ELSE 'expired' END,'background poll never extends the idle deadline');
  END LOOP;
  PERFORM pg_temp.check_result((SELECT ended_at IS NOT NULL FROM private.staff_sessions WHERE session_id=sid),'idle polling session ended');
END $$;
ROLLBACK TO idle_poll_series;
UPDATE private.staff_sessions SET last_seen_at = clock_timestamp()-interval '59 minutes' WHERE session_id=:'s1';
SELECT pg_temp.check_result(public.check_staff_session(NULL)->>'state'='active','ordinary request at 59 minutes passes');
SELECT pg_temp.check_result(last_seen_at > clock_timestamp()-interval '1 minute','ordinary request renews activity') FROM private.staff_sessions WHERE session_id=:'s1';
SET LOCAL ROLE service_role;
SELECT pg_temp.check_result(public.record_staff_proof(:'staff', :'s1', :'ta', 'password'), 'server records proof');
RESET ROLE;

SET LOCAL ROLE tenant_guard;
SELECT pg_temp.check_result(private.staff_session_is_current(:'staff', :'s1'), 'human command owner can check session');
SELECT pg_temp.check_result(private.staff_proof_is_fresh(:'ta', :'staff', :'s1'), 'human command owner can check proof');
SELECT pg_temp.check_result(NOT private.staff_proof_is_fresh(:'tb', :'staff', :'s1'), 'proof does not follow the person across organizations');
SELECT pg_temp.check_result(NOT private.staff_session_is_current(:'donor', :'s1'), 'session belongs to its person');
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result(public.check_staff_session(:'ta')->>'proof' = 'password', 'fresh password admitted');
SELECT pg_temp.check_result(public.check_staff_session(:'tb')->>'proof' IS NULL, 'different organization refused');
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'staff', 'session_id', :'s2')::text, true) IS NOT NULL;
SELECT pg_temp.check_result(public.check_staff_session(:'ta')->>'proof' IS NULL, 'another session has no proof');
RESET ROLE;

UPDATE private.staff_session_proofs SET proved_at = clock_timestamp() - interval '10 minutes 1 second' WHERE session_id = :'s1';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'staff', 'session_id', :'s1')::text, true) IS NOT NULL;
SELECT pg_temp.check_result(public.check_staff_session(:'ta')->>'proof' IS NULL, 'proof expired');
RESET ROLE;

UPDATE authz.memberships SET is_active = false WHERE user_id = :'staff' AND tenant_id = :'ta' AND role = 'staff';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result(public.check_staff_session(:'ta')->>'state' = 'forbidden', 'membership removed');
RESET ROLE;

UPDATE auth.sessions SET created_at = now() - interval '11 hours 59 minutes' WHERE id = :'s1';
UPDATE private.staff_sessions SET last_seen_at = now() - interval '49 minutes' WHERE session_id = :'s1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result(public.check_staff_session(null)->>'state' = 'active', 'active at 11h59m');
RESET ROLE;
UPDATE auth.sessions SET created_at = now() - interval '12 hours' WHERE id = :'s1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result(public.check_staff_session(null) = '{"state":"expired","reason":"time_limit"}', 'absolute cutoff');
RESET ROLE;

UPDATE private.staff_sessions SET last_seen_at = now() - interval '60 minutes' WHERE session_id = :'s2';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'staff', 'session_id', :'s2')::text, true) IS NOT NULL;
SELECT pg_temp.check_result(public.check_staff_session(null) = '{"state":"expired","reason":"time_limit"}', 'idle cutoff');
RESET ROLE;

UPDATE private.staff_sessions SET ended_at = null, last_seen_at = now() - interval '10 minutes' WHERE session_id = :'s2';
UPDATE auth.sessions SET not_after = now() - interval '1 minute' WHERE id = :'s2';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result(public.check_staff_session(null) = '{"state":"expired"}', 'the sign-in service''s own end is not Core''s limit');
RESET ROLE;
UPDATE private.staff_sessions SET ended_at = now() - interval '30 minutes', last_seen_at = now() - interval '80 minutes' WHERE session_id = :'s2';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result(public.check_staff_session(null) = '{"state":"expired"}', 'a limit that passes after the end does not become its reason');
RESET ROLE;
DELETE FROM auth.sessions WHERE id = :'s2';
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result(public.check_staff_session(null) = '{"state":"expired"}', 'a session that is gone names no reason');
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', :'donor', 'session_id', :'ds')::text, true) IS NOT NULL;
SELECT pg_temp.check_result(public.check_staff_session(null)->>'state' = 'unrestricted', 'donor-only session survives');
RESET ROLE;

SELECT pg_temp.check_result(NOT has_table_privilege(r, t, 'INSERT, UPDATE, DELETE, TRUNCATE'), 'ledger writes denied')
FROM unnest(ARRAY['anon','authenticated']) AS r
CROSS JOIN unnest(ARRAY['private.staff_sessions','private.staff_session_proofs']) AS t;
SELECT pg_temp.check_result(NOT has_function_privilege('authenticated',
  'public.record_staff_proof(uuid,uuid,uuid,text)', 'EXECUTE'), 'only Core records proof');

SELECT pg_temp.check_result(NOT has_function_privilege(r, f, 'EXECUTE'), 'SQL predicates stay inside the command boundary')
FROM unnest(ARRAY['anon','authenticated','service_role']) AS r
CROSS JOIN unnest(ARRAY['private.staff_session_is_current(uuid,uuid)','private.staff_proof_is_fresh(uuid,uuid,uuid)']) AS f;

SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN
    INSERT INTO private.staff_sessions(session_id, last_seen_at) VALUES (gen_random_uuid(), now());
    RAISE EXCEPTION 'unexpected anon ledger write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    INSERT INTO private.staff_sessions(session_id, last_seen_at) VALUES (gen_random_uuid(), now());
    RAISE EXCEPTION 'unexpected authenticated ledger write';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

ROLLBACK;
