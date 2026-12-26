-- Rollback of the forward file of the same name (AL-2671, foundation review,
-- N4): private.sign_in_reserve, public.take_link_issuance and
-- public.trim_sign_in_windows remove the rows of every ended window again, as
-- before it, and the comment of public.trim_sign_in_windows is the earlier
-- text again. Their signature, result, owner, grants, security and search_path
-- stay the same.
--
-- It writes no row: a row the forward file kept is removed by the next call or
-- the next trim. Roll it back in either order with the application: each
-- release works with either database.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  before CONSTANT text := $old$
            WHERE o.window_start < v_window - INTERVAL '15 minutes'
            LIMIT 200
$old$;
  after CONSTANT text := $new$
            WHERE o.window_start < v_window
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
                  ) - INTERVAL '15 minutes'
              FOR UPDATE SKIP LOCKED
$old$;
  after CONSTANT text := $new$
                    TIMESTAMPTZ '2000-01-01 00:00:00+00'
                  )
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
  'Core''s sign-in limits (AL-2671 N4 PR 1): removes the rows of ended windows '
  'that no call holds, never waiting for one; the half-hourly dispatch '
  'recovery scan calls it.';

COMMIT;
