-- AL-1354. Restore the original set-returning function estimates.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER FUNCTION public.admit_public_request(text, text) ROWS 1000;
ALTER FUNCTION public.admit_public_request_v2(text, text) ROWS 1000;

COMMIT;
