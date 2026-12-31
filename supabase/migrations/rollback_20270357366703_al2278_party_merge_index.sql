-- AL-2278. Recovery. A repeat succeeds even if the column has already gone.
DROP INDEX CONCURRENTLY IF EXISTS public.parties_merged_into_idx;
