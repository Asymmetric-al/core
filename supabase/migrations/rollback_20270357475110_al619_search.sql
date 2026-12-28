-- AL-619. Roll back the client and drop the three concurrent indexes first.
-- Keep pg_trgm and btree_gin. We cannot tell which extensions predated this release.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.search_crm_records(uuid,text,integer,uuid[]);
DROP FUNCTION IF EXISTS authz.crm_search_ids(uuid,text,integer,uuid[]);
DROP FUNCTION IF EXISTS private.crm_search_candidates(uuid,text,text[],text,integer,uuid[]);
DROP FUNCTION IF EXISTS authz.crm_search_name_keys(text);
DROP FUNCTION IF EXISTS authz.crm_search_pairs(text);
DROP FUNCTION IF EXISTS authz.crm_search_fold(text);
REVOKE EXECUTE ON FUNCTION authz.staff_party_name(text,text,text) FROM service_role;
REVOKE EXECUTE ON FUNCTION authz.staff_party_phone(text,text,text) FROM tenant_guard, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
