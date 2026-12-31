-- AL-619. Safe to retry. Run before dropping the three search indexes.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER INDEX IF EXISTS public.crm_search_party_name_idx ALTER COLUMN 2 SET STATISTICS -1;
ALTER INDEX IF EXISTS public.crm_search_party_name_idx ALTER COLUMN 3 SET STATISTICS -1;
ALTER INDEX IF EXISTS public.crm_search_party_name_idx ALTER COLUMN 4 SET STATISTICS -1;
ALTER INDEX IF EXISTS public.crm_search_donor_email_idx ALTER COLUMN 2 SET STATISTICS -1;
ALTER INDEX IF EXISTS public.crm_search_donor_email_idx ALTER COLUMN 3 SET STATISTICS -1;
ALTER INDEX IF EXISTS public.crm_search_donor_phone_idx ALTER COLUMN 2 SET STATISTICS -1;
ALTER INDEX IF EXISTS public.crm_search_donor_phone_idx ALTER COLUMN 3 SET STATISTICS -1;
COMMIT;
