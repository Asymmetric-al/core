-- AL-2671 N6 tie-off, item 6: the staff session leaf is truly STABLE.
--
-- private.staff_session_is_current read clock_timestamp() and was marked
-- VOLATILE, while the three policy helpers that call it, and the forty-two
-- functions above them, are marked STABLE. It now reads statement_timestamp()
-- and is marked STABLE PARALLEL SAFE, so every mark from the leaf upward is
-- true. A session is judged at the start of the statement: a statement that
-- starts before the 60-minute or 12-hour instant and is still running at it
-- is answered as current, and the next statement is refused. How long a
-- statement may run is a hosted setting that this repository neither sets nor
-- checks: the statement timeout of the role that runs it. With one, the limits
-- move by at most that timeout; without one, by the statement's full run time.
-- The owner and grants are unchanged (CREATE OR REPLACE keeps them); the
-- catalog gate's rule pins the marks.
BEGIN;

CREATE OR REPLACE FUNCTION private.staff_session_is_current(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions s
    LEFT JOIN private.staff_sessions l ON l.session_id = s.id
    WHERE s.user_id = p_user_id AND s.id = p_session_id
      AND l.ended_at IS NULL
      AND statement_timestamp() < s.created_at + interval '12 hours'
      AND statement_timestamp() < coalesce(l.last_seen_at, s.created_at) + interval '60 minutes'
      AND (s.not_after IS NULL OR statement_timestamp() < s.not_after)
  );
$$;

COMMIT;
