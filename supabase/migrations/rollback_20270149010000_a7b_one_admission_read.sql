BEGIN;

DROP FUNCTION public.admit_public_request_v2(text, text);

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
