-- AL-2671 (foundation review, N4): ended sign-in and link-issuance windows are
-- removed one window later.
--
-- private.sign_in_reserve (the one body of public.take_sign_in_attempt and
-- public.reserve_sign_in_attempt), public.take_link_issuance and
-- public.trim_sign_in_windows count in fixed fifteen-minute windows and remove
-- the rows of ended windows. A call takes its window from now(), the start of
-- its transaction, and may count a moment after that window has ended. Each of
-- the three now removes only the rows of windows that ended at least one full
-- window ago (window_start before the current window minus fifteen minutes),
-- so the row a call counts in is still there when it counts. Inside a window
-- nothing changes: the same limits, the same answers.
--
-- A row lives up to fifteen minutes longer than before
-- (docs/security/sign-in-limits.md, "How long a row lives").
--
-- Each function is changed in place from the definition in force, so its
-- signature, result, owner, grants, security and search_path stay the same.
-- The file stops when the clean-up lines it replaces are not found exactly
-- once in a function; it does not compare the rest of the definition. The
-- comment of public.trim_sign_in_windows now names the new rule; the other two
-- comments stay. No table changes and no row is written. Either order with the
-- application: every release calls the same signatures and gets the same
-- answers.
--
-- Locks: catalog only.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT pg_catalog.count(*) = 3 AS committed
--   FROM pg_catalog.pg_proc
--  WHERE oid IN (
--          pg_catalog.to_regprocedure('private.sign_in_reserve(text,text,boolean)'),
--          pg_catalog.to_regprocedure('public.take_link_issuance(text,text)'),
--          pg_catalog.to_regprocedure('public.trim_sign_in_windows()'))
--    AND pg_catalog.strpos(prosrc, '- INTERVAL ''15 minutes''') > 0;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-sign-in-window-cleanup.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  before CONSTANT text := $old$
            WHERE o.window_start < v_window
            LIMIT 200
$old$;
  after CONSTANT text := $new$
            WHERE o.window_start < v_window - INTERVAL '15 minutes'
            LIMIT 200
$new$;
  target regprocedure;
  definition text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'private.sign_in_reserve(text,text,boolean)'::regprocedure,
    'public.take_link_issuance(text,text)'::regprocedure
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, before, after);
  END LOOP;
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.trim_sign_in_windows()'::regprocedure;
  before CONSTANT text := $old$
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                  )
              FOR UPDATE SKIP LOCKED
$old$;
  after CONSTANT text := $new$
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                  ) - INTERVAL '15 minutes'
              FOR UPDATE SKIP LOCKED
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

COMMENT ON FUNCTION public.trim_sign_in_windows() IS
  'Core''s sign-in limits (AL-2671 N4 PR 1): removes the rows of windows that '
  'ended at least fifteen minutes ago and that no call holds, never waiting '
  'for one; the half-hourly dispatch recovery scan calls it.';

COMMIT;
