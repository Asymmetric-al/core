-- AL-2278. Recovery. Clear any interrupted build before retrying.
-- Down: rollback_20270357472010_al2278_party_merge_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.parties_merged_into_idx;
CREATE INDEX CONCURRENTLY parties_merged_into_idx ON public.parties (tenant_id, merged_into_party_id)
  WHERE merged_into_party_id IS NOT NULL;
