-- AL-611. Recovery. A retry clears any interrupted build before rebuilding.
-- Down: rollback_20270357366731_al611_party_created_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.crm_parties_created_idx;
CREATE INDEX CONCURRENTLY crm_parties_created_idx ON public.parties (tenant_id, created_at, id);
