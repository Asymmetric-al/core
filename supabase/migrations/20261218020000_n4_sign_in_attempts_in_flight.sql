-- AL-2671 (N4 sign-in limits; review of pull request 2875): a clear never
-- forgets a sign-in attempt that is still with the provider.
--
-- private.sign_in_windows counted, in one number (hits), every attempt that
-- was refused and every attempt still waiting on the provider, because a
-- refused password made no call: its reservation was its count. An accepted
-- password (release_sign_in_attempt with cleared) and a password saved
-- through recovery (clear_sign_in_account) set that number to zero, so
-- guesses in flight at that moment were forgotten, and when they were
-- refused they counted for nothing.
--
-- 1. private.sign_in_windows gains in_flight: the attempts this build
--    reserved that are still with the provider. hits keeps the rest: the
--    refused passwords, and every attempt the older build reserved (that
--    build reports no refusal, so its reservation counts as refused from
--    the start). Both limits count the two together: not past 10 for the
--    account nor 30 for the address in a fixed fifteen-minute window.
-- 2. public.reserve_sign_in_attempt(account, address) reserves an attempt
--    in flight in both rows, in one statement under the rows' own locks,
--    the account's first, and answers the window it reserved in, or NULL
--    past either limit. A refused attempt reserves nothing, so a burst
--    never sends more than the limit to the provider.
-- 3. public.settle_sign_in_attempt(account, address, window, outcome) ends
--    a reservation in the window it was taken in and no other, however
--    late it comes, the account's row first: 'accepted' takes it out of
--    flight and sets the account's refused count in that window to zero,
--    so a success clears what was refused before it and nothing in flight;
--    'refused' moves it from in flight to refused, in both rows;
--    'provider_failed' (a 429 or 5xx, or no answer the route could read)
--    takes it out of flight. A lone accepted attempt leaves zero.
--    clear_sign_in_account keeps its body: it sets hits to zero, which no
--    longer holds this build's attempts in flight.
-- 4. public.take_sign_in_attempt, the older build's take, keeps its
--    signature and still reserves into hits, but refuses on hits and
--    in_flight together. private.sign_in_reserve is the one body both takes
--    run.
--
-- An attempt whose answer never arrives (the server died before it settled,
-- or its settlement could not reach the database) stays in flight and counts
-- until its window ends; no clear forgets it. The trim still removes only
-- the rows of ended windows that no call holds, never waiting for one.
--
-- Older build. Between the Migrate step and the deploy, and during an
-- app-only revert, the serving build calls take_sign_in_attempt,
-- release_sign_in_attempt and clear_sign_in_account as before. Those calls
-- read and write hits exactly as before and never touch in_flight. In a
-- window in which no attempt of this build is in flight, every answer and
-- every count is today's: nothing is looser and no sign-in that passes today
-- fails. Before the deploy no attempt of this build exists. While both builds
-- serve at once (the deploy's switch), and right after an app-only revert in
-- the middle of a window, an attempt this build left in flight counts against
-- the older build's take and survives the older build's clears until that
-- window ends: stricter than today for at most fifteen minutes, never looser.
-- The older build's own attempts count as refused from the start, and either
-- build's clear forgets them, as today.
--
-- All three new functions are owned by postgres with an empty search path,
-- name nothing in auth and take no organization. EXECUTE on the two public
-- functions goes to service_role alone; private.sign_in_reserve is a
-- SECURITY INVOKER body that no API role may execute. take_sign_in_attempt
-- keeps its owner and grants.
--
-- Locks: ADD COLUMN with a default and a check takes ACCESS EXCLUSIVE on
-- private.sign_in_windows and checks its rows (the current windows' and the
-- ended ones not yet trimmed); CREATE OR REPLACE takes take_sign_in_attempt's
-- object lock. lock_timeout = '5s' stops a run rather than let sign-ins
-- queue behind it.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first statement (ADD COLUMN in_flight, 42701), rolling
-- back. This file has committed when this read-only check is true: SELECT
-- to_regprocedure('public.settle_sign_in_attempt(text,text,timestamptz,text)')
-- IS NOT NULL. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20261218020000.
--
-- Down (only after the build that calls them is rolled back; in one
-- transaction): DROP FUNCTION public.settle_sign_in_attempt(text, text,
-- timestamptz, text), public.reserve_sign_in_attempt(text, text); CREATE OR
-- REPLACE public.take_sign_in_attempt with its text in
-- 20261127100000_n4_sign_in_limits.sql; DROP FUNCTION
-- private.sign_in_reserve(text, text, boolean); UPDATE
-- private.sign_in_windows SET hits = hits + in_flight, so attempts still in
-- flight keep counting; ALTER TABLE private.sign_in_windows DROP COLUMN
-- in_flight; restore the comments of 20261127100000; then NOTIFY pgrst,
-- 'reload schema'.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.sign_in_windows
  ADD COLUMN in_flight INTEGER NOT NULL DEFAULT 0
    CONSTRAINT sign_in_windows_in_flight_check CHECK (in_flight >= 0);

COMMENT ON COLUMN private.sign_in_windows.hits IS
  'Attempts counted as refused in the window: refused passwords, and every '
  'attempt the older build reserved. An accepted password and a recovery '
  'set it to zero.';
COMMENT ON COLUMN private.sign_in_windows.in_flight IS
  'Attempts this build reserved that are still with the provider. No clear '
  'changes it; a settlement takes each out, and one that never comes leaves '
  'it counted until the window ends.';

CREATE FUNCTION private.sign_in_reserve(
  p_account TEXT,
  p_address TEXT,
  p_in_flight BOOLEAN
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_account TEXT;
  v_address TEXT;
  v_window TIMESTAMPTZ;
  v_account_digest TEXT;
  v_address_digest TEXT;
  v_refused INTEGER;
  v_flight INTEGER;
  v_account_count INTEGER;
  v_address_count INTEGER;
BEGIN
  v_account := pg_catalog.btrim(p_account);
  IF (v_account <> '' AND pg_catalog.char_length(v_account) <= 320) IS NOT TRUE THEN
    RAISE EXCEPTION 'sign_in_account_required'
      USING ERRCODE = '22023',
            DETAIL = 'The limit counts by the account address in the provider''s normalisation.';
  END IF;
  v_address := pg_catalog.btrim(p_address);
  IF (v_address <> '' AND pg_catalog.char_length(v_address) <= 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'sign_in_address_required'
      USING ERRCODE = '22023',
            DETAIL = 'The limit counts by the client address the host platform sets.';
  END IF;
  IF p_in_flight IS NULL THEN
    RAISE EXCEPTION 'sign_in_reservation_kind_required' USING ERRCODE = '22023';
  END IF;
  v_refused := CASE WHEN p_in_flight THEN 0 ELSE 1 END;
  v_flight := CASE WHEN p_in_flight THEN 1 ELSE 0 END;

  v_window := pg_catalog.date_bin(
    INTERVAL '15 minutes',
    pg_catalog.now(),
    TIMESTAMPTZ '2000-01-01 00:00:00+00'
  );
  v_account_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_account, 'UTF8')), 'hex');
  v_address_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_address, 'UTF8')), 'hex');

  DELETE FROM private.sign_in_windows AS w
   WHERE (w.kind, w.key_digest, w.window_start) IN (
           SELECT o.kind, o.key_digest, o.window_start
             FROM private.sign_in_windows AS o
            WHERE o.window_start < v_window
            LIMIT 200
              FOR UPDATE SKIP LOCKED
         );

  WITH reserved AS (
    INSERT INTO private.sign_in_windows AS w (kind, key_digest, window_start, hits, in_flight)
    VALUES
      ('account', v_account_digest, v_window, v_refused, v_flight),
      ('address', v_address_digest, v_window, v_refused, v_flight)
    ON CONFLICT (kind, key_digest, window_start) DO UPDATE
      SET hits = w.hits + v_refused,
          in_flight = w.in_flight + v_flight
    RETURNING w.kind, w.hits + w.in_flight AS counted
  )
  SELECT pg_catalog.max(r.counted) FILTER (WHERE r.kind = 'account'),
         pg_catalog.max(r.counted) FILTER (WHERE r.kind = 'address')
    INTO v_account_count, v_address_count
    FROM reserved AS r;

  IF v_account_count <= 10 AND v_address_count <= 30 THEN
    RETURN v_window;
  END IF;

  UPDATE private.sign_in_windows AS w
     SET hits = w.hits - v_refused,
         in_flight = w.in_flight - v_flight
   WHERE w.kind = 'account' AND w.key_digest = v_account_digest
     AND w.window_start = v_window;
  UPDATE private.sign_in_windows AS w
     SET hits = w.hits - v_refused,
         in_flight = w.in_flight - v_flight
   WHERE w.kind = 'address' AND w.key_digest = v_address_digest
     AND w.window_start = v_window;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION private.sign_in_reserve(TEXT, TEXT, BOOLEAN) IS
  'Core''s sign-in limits (AL-2671 N4; review of pull request 2875): the one '
  'body of both takes. Reserves one attempt against the account and the '
  'client address under the rows'' locks, account first, in flight or as '
  'refused, and answers the window, or NULL past 10 for the account or 30 for '
  'the address counting refused and in flight together; a refusal reserves '
  'nothing.';

ALTER FUNCTION private.sign_in_reserve(TEXT, TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sign_in_reserve(TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.take_sign_in_attempt(p_account TEXT, p_address TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN private.sign_in_reserve(p_account, p_address, false);
END;
$$;

COMMENT ON FUNCTION public.take_sign_in_attempt(TEXT, TEXT) IS
  'Core''s sign-in limits (AL-2671 N4 PR 1), kept for the older build: '
  'reserves one password attempt counted as refused from the start, since '
  'that build reports no refusal, and answers its window, or NULL past 10 for '
  'the account or 30 for the address counting refused and in flight together. '
  'A refusal reserves nothing.';

CREATE FUNCTION public.reserve_sign_in_attempt(p_account TEXT, p_address TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN private.sign_in_reserve(p_account, p_address, true);
END;
$$;

COMMENT ON FUNCTION public.reserve_sign_in_attempt(TEXT, TEXT) IS
  'Core''s sign-in limits (AL-2671 N4; review of pull request 2875): reserves '
  'one attempt in flight against the account and the client address under '
  'the rows'' locks, account first, and answers the window it was reserved in '
  'when it may go to the provider (not past 10 for the account nor 30 for the '
  'address in a fifteen-minute window, refused and in flight together), or '
  'NULL. A refusal reserves nothing.';

ALTER FUNCTION public.reserve_sign_in_attempt(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reserve_sign_in_attempt(TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_sign_in_attempt(TEXT, TEXT) TO service_role;

CREATE FUNCTION public.settle_sign_in_attempt(
  p_account TEXT,
  p_address TEXT,
  p_window TIMESTAMPTZ,
  p_outcome TEXT
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account TEXT;
  v_address TEXT;
BEGIN
  v_account := pg_catalog.btrim(p_account);
  IF (v_account <> '' AND pg_catalog.char_length(v_account) <= 320) IS NOT TRUE THEN
    RAISE EXCEPTION 'sign_in_account_required'
      USING ERRCODE = '22023',
            DETAIL = 'The limit counts by the account address in the provider''s normalisation.';
  END IF;
  v_address := pg_catalog.btrim(p_address);
  IF (v_address <> '' AND pg_catalog.char_length(v_address) <= 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'sign_in_address_required'
      USING ERRCODE = '22023',
            DETAIL = 'The limit counts by the client address the host platform sets.';
  END IF;
  IF p_window IS NULL
     OR p_outcome IS NULL
     OR p_outcome NOT IN ('accepted', 'refused', 'provider_failed') THEN
    RAISE EXCEPTION 'sign_in_settlement_required' USING ERRCODE = '22023';
  END IF;

  UPDATE private.sign_in_windows AS w
     SET hits = CASE p_outcome
                  WHEN 'accepted' THEN 0
                  WHEN 'refused' THEN w.hits + LEAST(w.in_flight, 1)
                  ELSE w.hits
                END,
         in_flight = GREATEST(w.in_flight - 1, 0)
   WHERE w.kind = 'account'
     AND w.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_account, 'UTF8')), 'hex')
     AND w.window_start = p_window;
  UPDATE private.sign_in_windows AS w
     SET hits = CASE p_outcome
                  WHEN 'refused' THEN w.hits + LEAST(w.in_flight, 1)
                  ELSE w.hits
                END,
         in_flight = GREATEST(w.in_flight - 1, 0)
   WHERE w.kind = 'address'
     AND w.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_address, 'UTF8')), 'hex')
     AND w.window_start = p_window;
END;
$$;

COMMENT ON FUNCTION public.settle_sign_in_attempt(TEXT, TEXT, TIMESTAMPTZ, TEXT) IS
  'Core''s sign-in limits (AL-2671 N4; review of pull request 2875): ends a '
  'reservation in the window it was taken in and no other, account first. '
  'accepted takes it out of flight and sets the account''s refused count in '
  'that window to zero; refused moves it from in flight to refused in both '
  'rows; provider_failed takes it out of flight. Digests only.';

ALTER FUNCTION public.settle_sign_in_attempt(TEXT, TEXT, TIMESTAMPTZ, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_sign_in_attempt(TEXT, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.settle_sign_in_attempt(TEXT, TEXT, TIMESTAMPTZ, TEXT) TO service_role;

COMMENT ON FUNCTION public.release_sign_in_attempt(TEXT, TEXT, TIMESTAMPTZ, BOOLEAN) IS
  'Core''s sign-in limits (AL-2671 N4 PR 1), kept for the older build: gives '
  'back the reservation of an attempt that build took, in the window it was '
  'taken in and no other, account first; cleared sets the account''s refused '
  'count in that window to zero and leaves attempts in flight counted. '
  'Digests only.';

COMMENT ON FUNCTION public.clear_sign_in_account(TEXT) IS
  'Core''s sign-in limits (AL-2671 N4 PR 1; review of pull request 2875): '
  'sets an account''s refused count in the current window to zero after a '
  'password is saved through recovery, and leaves attempts in flight counted.';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
