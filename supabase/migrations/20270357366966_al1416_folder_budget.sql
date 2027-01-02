-- AL-1416. Record version 3 on new releases. Earlier receipts keep their versions.
-- Recovery. A second run sets the same default again. If the ledger entry is
-- missing, check the default before recording the migration.
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_attrdef d
--   JOIN pg_catalog.pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
--   WHERE d.adrelid = 'public.site_releases'::regclass AND a.attname = 'capacity_profile'
--     AND pg_catalog.pg_get_expr(d.adbin, d.adrelid) = '3');
-- Check ends
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.site_releases ALTER COLUMN capacity_profile SET DEFAULT 3;
COMMIT;
