-- AL-1354. An active host has one website and a live path has at most one
-- page. The default estimate of 1,000 hosts makes the planner scan every
-- head to join one host to one path, including when looking up an old URL.
-- Recovery. Safe to run again. Both statements set the same planner estimates.
-- Check begins
-- SELECT count(*) = 2 FROM pg_catalog.pg_proc
-- WHERE oid IN ('public.admit_public_request(text,text)'::regprocedure,
--               'public.admit_public_request_v2(text,text)'::regprocedure)
-- AND prorows = 1;
-- Check ends
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER FUNCTION public.admit_public_request(text, text) ROWS 1;
ALTER FUNCTION public.admit_public_request_v2(text, text) ROWS 1;

COMMIT;
