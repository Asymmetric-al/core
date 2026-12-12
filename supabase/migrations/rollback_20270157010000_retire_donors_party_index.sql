-- Rollback for 20270157010000_retire_donors_party_index.sql
-- Restore the original lookup index before undoing the unique key.

DROP INDEX CONCURRENTLY IF EXISTS public.donors_tenant_party_idx;
CREATE INDEX CONCURRENTLY donors_tenant_party_idx
  ON public.donors (tenant_id, party_id) WHERE party_id IS NOT NULL;
