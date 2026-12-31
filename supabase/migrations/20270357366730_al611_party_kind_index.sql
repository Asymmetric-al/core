-- AL-611. Recovery. A retry clears any interrupted build before rebuilding.
-- Down: rollback_20270357366730_al611_party_kind_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.crm_parties_kind_idx;
CREATE INDEX CONCURRENTLY crm_parties_kind_idx ON public.parties (tenant_id, party_kind, id);
