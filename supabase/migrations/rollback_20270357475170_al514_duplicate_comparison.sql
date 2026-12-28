-- Rollback for 20270357475170_al514_duplicate_comparison.sql.
-- Drops only the objects created by that migration and alters no earlier grants.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.crm_duplicate_pair(uuid, uuid);
DROP FUNCTION public.crm_duplicate_pairs(uuid, uuid, text[], text[], smallint, timestamptz, uuid, integer);
DROP INDEX public.crm_duplicate_pairs_open_order_idx;
DROP POLICY crm_duplicate_pairs_visible_only ON public.donor_merge_candidates;
DROP FUNCTION public.crm_duplicate_pair_visible(uuid);
DROP FUNCTION private.crm_visible_duplicate_pair(uuid, text, uuid, uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
