-- AL-611. Remove the new API routes before withdrawing these readers.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.crm_party_facets(uuid, text, text);
DROP FUNCTION IF EXISTS public.crm_party_rows(uuid, text, boolean);
DROP FUNCTION IF EXISTS authz.staff_named_merges(uuid);
DROP FUNCTION IF EXISTS authz.staff_party_phone(text, text, text);
NOTIFY pgrst, 'reload schema';
COMMIT;
