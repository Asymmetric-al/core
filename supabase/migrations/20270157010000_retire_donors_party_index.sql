-- AL-2671: retire the redundant lookup index without blocking donor writes.
-- The key has the same columns in the same order and party_id is NOT NULL,
-- so the old predicate excluded no rows. No constraint uses the old index.
-- Down: rollback_20270157010000_retire_donors_party_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.donors_tenant_party_idx;
