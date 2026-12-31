-- AL-619. Keep term statistics of other tenants out of the three search indexes.
-- Check that no stale term statistics were collected before this migration: SELECT count(*) FROM pg_stats WHERE tablename IN ('crm_search_party_name_idx', 'crm_search_donor_email_idx', 'crm_search_donor_phone_idx') AND attname <> 'tenant_id'; must be 0.
-- Otherwise drop and build that index again by repeating its own migration, then run this file again.
-- Recovery. This transaction can be run again. Check for a completed run with
-- SELECT count(*) = 7 FROM pg_attribute WHERE attrelid IN ('public.crm_search_party_name_idx'::regclass, 'public.crm_search_donor_email_idx'::regclass, 'public.crm_search_donor_phone_idx'::regclass) AND attnum > 1 AND attstattarget = 0;
-- Down: rollback_20270357366763_al619_search_statistics.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER INDEX public.crm_search_party_name_idx ALTER COLUMN 2 SET STATISTICS 0;
ALTER INDEX public.crm_search_party_name_idx ALTER COLUMN 3 SET STATISTICS 0;
ALTER INDEX public.crm_search_party_name_idx ALTER COLUMN 4 SET STATISTICS 0;
ALTER INDEX public.crm_search_donor_email_idx ALTER COLUMN 2 SET STATISTICS 0;
ALTER INDEX public.crm_search_donor_email_idx ALTER COLUMN 3 SET STATISTICS 0;
ALTER INDEX public.crm_search_donor_phone_idx ALTER COLUMN 2 SET STATISTICS 0;
ALTER INDEX public.crm_search_donor_phone_idx ALTER COLUMN 3 SET STATISTICS 0;
COMMIT;
