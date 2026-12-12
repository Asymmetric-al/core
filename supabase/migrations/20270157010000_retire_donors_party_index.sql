-- EXPAND-EXCEPTION: The attached key covers the same non-null (tenant_id, party_id) pairs. No writer or constraint depends on the old nonunique index. issue=AL-2671
-- Down: rollback_20270157010000_retire_donors_party_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.donors_tenant_party_idx;
